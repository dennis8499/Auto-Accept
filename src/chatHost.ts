import { createServer, Server, Socket } from 'node:net';
import { realpathSync } from 'node:fs';
import * as path from 'node:path';
import { equalPath } from './chatInstall';
import { ChatPeer, authenticateChatPeer, chatPipe } from './chatIpc';
import { McpServerInventory, readMcpInventory } from './chatMcp';
import { AppServerStatus, asId, isChatSkipReason, isMcpToolKey, JsonObject, localPath, ChatSkip } from './chatProtocol';
import type { ApprovalKind } from './approvalPrompt';

export interface ChatAudit {
  requestId: number | string;
  threadId: string;
  turnId: string;
  kind: ApprovalKind;
  content: string;
}

const APPROVAL_KINDS: ApprovalKind[] = ['command', 'edit', 'network', 'input', 'permissions', 'mcp'];

interface PeerInventory {
  requestId: number;
  timer?: ReturnType<typeof setTimeout>;
  done: () => void;
  settled: Promise<void>;
  servers?: McpServerInventory[];
  readyDuringScan?: Set<string>;
  retryOnReady: boolean;
}

interface McpPresetCheck {
  ticket: number;
  key: string;
  cwd: string;
  expires: number;
}

interface ReadyPeer {
  generation: number;
  automaticReview?: boolean;
  inventory?: PeerInventory;
  unavailableServers?: Set<string>;
  presetCheck?: McpPresetCheck;
}

export function workspaceContains(roots: readonly string[], cwd: string): boolean {
  const directory = localPath(cwd);
  if (!directory) return false;
  try {
    const realDirectory = realpathSync.native(directory);
    return roots.some(root => {
      if (!localPath(root)) return false;
      try {
        const relative = path.relative(realpathSync.native(root), realDirectory);
        return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
      } catch { return false; }
    });
  } catch { return false; }
}

export class ChatHost {
  private readonly server: Server;
  private readonly sockets = new Set<Socket>();
  private readonly peers = new Map<ChatPeer, ReadyPeer>();
  private readonly sessionIssues = new Map<ChatPeer, Exclude<AppServerStatus, 'ready'>>();
  private inventoryRequestId = 0;
  private inventoryRevision = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private enabled = false;
  private committed = false;
  private closed = false;
  private lastSkipReason?: ChatSkip['reasonCode'];

  constructor(secret: string, pid: number, private codexExecutable: string,
    private readonly workspaceIncludes: (cwd: string) => boolean,
    private readonly onChange: () => void, private readonly onAudit: (message: ChatAudit) => void,
    onError: () => void, private readonly allowsMcpTool:
      (tool: string, cwd: string, verified?: boolean) => boolean | 'verify' = () => false,
    private readonly onSkipped: (diagnostic: ChatSkip) => void = () => {},
    private readonly onMcpInvalidated: () => void = () => {},
    private readonly onMcpConfigChanged: () => void = () => {}) {
    this.server = createServer(socket => {
      if (this.closed) return socket.destroy();
      this.sockets.add(socket);
      socket.once('close', () => this.sockets.delete(socket));
      const peer = new ChatPeer(socket);
      peer.onClose(() => {
        const hadIssue = this.sessionIssues.delete(peer);
        const connected = this.dropPeer(peer);
        if (this.closed) return;
        if (connected) this.setEnabled(false);
        else if (hadIssue) this.onChange();
      });
      authenticateChatPeer(peer, secret, 'host', () => {
        const timeout = setTimeout(() => peer.close(), 2000);
        timeout.unref();
        peer.onClose(() => clearTimeout(timeout));
        peer.receive = message => {
          clearTimeout(timeout);
          this.receiveAppServer(peer, message);
        };
      });
    });
    this.server.on('error', () => {
      this.dispose();
      onError();
    });
    this.server.listen(chatPipe(pid));
  }

  get connected(): boolean { return this.peers.size > 0; }
  get active(): boolean { return this.committed; }
  get hasAutoReview(): boolean { return [...this.peers.values()].some(peer => peer.automaticReview); }
  get lastSkip(): ChatSkip['reasonCode'] | undefined { return this.lastSkipReason; }
  get changing(): boolean { return [...this.peers.values()].some(state => state.generation !== this.generation); }
  get sessionIssue(): Exclude<AppServerStatus, 'ready'> | undefined { return this.sessionIssues.values().next().value; }
  get scanningMcp(): boolean { return [...this.peers.values()].some(state => state.inventory?.timer !== undefined); }
  get mcpInventoryRevision(): number { return this.inventoryRevision; }
  get mcpInventories(): ReadonlyArray<readonly McpServerInventory[]> {
    const inventories = [...this.peers.values()].flatMap(({ inventory, unavailableServers }) =>
      inventory?.servers ? [{ requestId: inventory.requestId, servers: inventory.servers, unavailableServers }] : []);
    // The menu uses the first reported non-ready state for each server.
    return inventories.sort((first, second) => first.requestId - second.requestId)
      .map(({ servers, unavailableServers }) => servers.map(server => unavailableServers?.has(server.name)
        ? { ...server, state: 'unavailable' } : server));
  }

  async refreshMcpInventory(): Promise<void> {
    const requests = [...this.peers.keys()].map(peer => this.requestInventory(peer));
    this.onChange();
    await Promise.all(requests);
  }

  async waitForMcpInventory(): Promise<void> {
    while (this.scanningMcp) {
      await Promise.all([...this.peers.values()].map(state => state.inventory?.settled));
    }
  }

  toggle(): void {
    if (this.connected && !this.changing) this.setEnabled(!this.enabled);
  }

  disarm(): void {
    if (this.enabled || this.committed) this.setEnabled(false);
  }

  setCodexExecutable(executable: string): void {
    if (equalPath(executable, this.codexExecutable)) return;
    this.codexExecutable = executable;
    for (const peer of this.peers.keys()) {
      this.dropPeer(peer);
      peer.close();
    }
    for (const peer of this.sessionIssues.keys()) peer.close();
    this.sessionIssues.clear();
    this.setEnabled(false);
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    for (const state of this.peers.values()) this.clearInventory(state);
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    this.peers.clear();
    this.sessionIssues.clear();
    this.server.close();
  }

  private addPeer(peer: ChatPeer): void {
    if (this.closed) return peer.close();
    this.peers.set(peer, { generation: -1 });
    peer.receive = message => this.receive(peer, message);
    void this.requestInventory(peer);
    this.setEnabled(false);
  }

  private dropPeer(peer: ChatPeer): boolean {
    const state = this.peers.get(peer);
    if (!state) return false;
    this.clearInventory(state);
    return this.peers.delete(peer);
  }

  private receiveAppServer(peer: ChatPeer, message: JsonObject): void {
    if (this.closed || message.type !== 'appServer') return peer.close();
    const executable = localPath(message.executable);
    if (message.status === 'ready' && executable && equalPath(executable, this.codexExecutable)) {
      if (!this.peers.has(peer)) this.addPeer(peer);
      return;
    }
    const reason = message.status === 'source_unverified' || !executable || !equalPath(executable, this.codexExecutable)
      ? 'source_unverified' : 'protocol_unverified';
    this.sessionIssues.set(peer, reason);
    peer.receive = () => {};
    if (this.dropPeer(peer)) this.setEnabled(false);
    else this.onChange();
  }

  private requestInventory(peer: ChatPeer, retryOnReady = true): Promise<void> {
    const state = this.peers.get(peer);
    if (!state) return Promise.resolve();
    this.clearInventory(state);
    const requestId = ++this.inventoryRequestId;
    this.inventoryRevision++;
    let done = () => {};
    const settled = new Promise<void>(resolve => { done = resolve; });
    const inventory: PeerInventory = { requestId, done, settled, retryOnReady };
    inventory.timer = setTimeout(() => {
      if (state.inventory !== inventory) return;
      const retry = retryOnReady && inventory.readyDuringScan?.size;
      this.clearInventory(state);
      if (retry) void this.requestInventory(peer, false);
      this.onChange();
    }, 31_000);
    inventory.timer.unref();
    state.inventory = inventory;
    peer.send({ type: 'mcpInventoryRequest', requestId });
    return settled;
  }

  private clearInventory(state: ReadyPeer): void {
    const inventory = state.inventory;
    if (!inventory) return;
    clearTimeout(inventory.timer);
    state.inventory = undefined;
    this.inventoryRevision++;
    inventory.done();
  }

  private setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.lastSkipReason = undefined;
    this.generation++;
    clearTimeout(this.timer);
    for (const [peer, state] of this.peers) {
      state.presetCheck = undefined;
      state.automaticReview = false;
      peer.send({ type: 'state', generation: this.generation, enabled });
    }
    if (this.connected) {
      this.timer = setTimeout(() => {
        for (const [peer, state] of this.peers) {
          if (state.generation !== this.generation) peer.close();
        }
      }, 1500);
      this.timer.unref();
    } else {
      this.committed = false;
    }
    this.onChange();
  }

  private recordSkip(diagnostic: ChatSkip): void {
    this.lastSkipReason = diagnostic.reasonCode;
    this.onSkipped(diagnostic);
    this.onChange();
  }

  private receive(peer: ChatPeer, message: JsonObject): void {
    const state = this.peers.get(peer);
    if (this.closed || !state) return;
    const armed = this.enabled && message.generation === this.generation && state.generation === this.generation;
    if (message.type === 'appServer') {
      this.receiveAppServer(peer, message);
    } else if (message.type === 'ack' && message.generation === this.generation) {
      state.generation = this.generation;
      if (!this.changing) {
        clearTimeout(this.timer);
        this.committed = this.enabled;
        this.onChange();
      }
    } else if (message.type === 'mcpInventoryResult') {
      const inventory = state.inventory;
      if (!inventory?.timer || message.requestId !== inventory.requestId) return;
      clearTimeout(inventory.timer);
      inventory.timer = undefined;
      inventory.servers = readMcpInventory(message.servers);
      this.inventoryRevision++;
      inventory.done();
      if (inventory.retryOnReady && [...(inventory.readyDuringScan ?? [])].some(name =>
        !inventory.servers?.some(server => server.name === name && server.state === 'ready'))) {
        void this.requestInventory(peer, false);
      }
      this.onChange();
    } else if (message.type === 'mcpInventoryInvalidated') {
      this.clearInventory(state);
      state.unavailableServers = undefined;
      state.presetCheck = undefined;
      this.onMcpInvalidated();
      this.onChange();
    } else if (message.type === 'mcpConfigChanged') {
      this.onMcpConfigChanged();
      void this.requestInventory(peer);
      this.onChange();
    } else if (message.type === 'mcpRuntimeChanged') {
      const { name, ready } = message;
      if (typeof name === 'string' && isMcpToolKey(name + '/tool') && typeof ready === 'boolean') {
        this.updateMcpRuntime(peer, state, name, ready);
      }
    } else if (message.type === 'permit' && typeof message.ticket === 'number') {
      const allowed = armed && typeof message.cwd === 'string' && this.workspaceIncludes(message.cwd);
      peer.send({ type: 'permit', generation: message.generation, ticket: message.ticket, allowed });
      if (armed && !allowed && APPROVAL_KINDS.includes(message.kind as ApprovalKind)) {
        this.recordSkip({ kind: message.kind as ApprovalKind, reasonCode: 'workspace_unverified' });
      }
    } else if (message.type === 'mcpPermit' || message.type === 'mcpPresetResult') {
      this.receiveMcpPermit(peer, state, message, armed);
    } else if (message.type === 'review' && armed && typeof message.automatic === 'boolean') {
      state.automaticReview = message.automatic;
      this.onChange();
    } else if (message.type === 'skipped' && armed && isChatSkipReason(message.reasonCode)) {
      if (message.kind !== 'unknown' && !APPROVAL_KINDS.includes(message.kind as ApprovalKind)) return;
      const kind = message.kind as ChatSkip['kind'];
      const { reasonCode, cwd, mcpTool } = message;
      const canIdentify = kind === 'mcp' && isMcpToolKey(mcpTool) && typeof cwd === 'string' && this.workspaceIncludes(cwd);
      this.recordSkip(canIdentify ? { kind, reasonCode, mcpTool } : { kind, reasonCode });
    } else if (message.type === 'sent') {
      const { requestId, threadId, turnId, kind, content } = message;
      if (asId(requestId) !== undefined && typeof threadId === 'string' && typeof turnId === 'string'
        && APPROVAL_KINDS.includes(kind as ApprovalKind) && typeof content === 'string') {
        this.onAudit({ requestId: requestId as number | string, threadId, turnId, kind: kind as ApprovalKind, content });
      }
    }
  }

  private updateMcpRuntime(peer: ChatPeer, state: ReadyPeer, name: string, ready: boolean): void {
    const inventory = state.inventory;
    if (ready) {
      const wasUnavailable = state.unavailableServers?.delete(name);
      if (inventory?.timer) {
        (inventory.readyDuringScan ??= new Set()).add(name);
      } else if (wasUnavailable || !inventory?.servers?.some(server => server.name === name && server.state === 'ready')) {
        void this.requestInventory(peer);
      }
    } else {
      (state.unavailableServers ??= new Set()).add(name);
      inventory?.readyDuringScan?.delete(name);
      if (name === 'binlog') state.presetCheck = undefined;
    }
    this.inventoryRevision++;
    this.onChange();
  }

  private receiveMcpPermit(peer: ChatPeer, state: ReadyPeer, message: JsonObject, armed: boolean): void {
    const { generation, ticket } = message;
    if (typeof ticket !== 'number' || !Number.isSafeInteger(ticket)) return;
    let cwd = message.cwd;
    let key = message.mcpTool;
    let verified = message.mcpPresetEligible === true ? undefined : false;
    const pending = state.presetCheck;
    const isResult = message.type === 'mcpPresetResult';
    if (isResult) {
      if (!armed || pending?.ticket !== ticket) return;
      state.presetCheck = undefined;
      ({ cwd, key } = pending);
      verified = message.verified === true && pending.expires > performance.now();
    }
    const inWorkspace = armed && typeof cwd === 'string' && this.workspaceIncludes(cwd);
    const decision = inWorkspace && typeof cwd === 'string' && isMcpToolKey(key)
      ? this.allowsMcpTool(key, cwd, verified) : false;
    if (decision === 'verify' && verified === undefined && typeof cwd === 'string' && isMcpToolKey(key)
      && (!pending || pending.expires <= performance.now())) {
      state.presetCheck = { ticket, key, cwd, expires: performance.now() + 6000 };
      peer.send({ type: 'verifyMcpPreset', generation, ticket });
      return;
    }
    peer.send({ type: 'permit', generation, ticket, allowed: decision === true });
    if (armed && decision !== true && isMcpToolKey(key)) {
      this.recordSkip(!inWorkspace ? { kind: 'mcp', reasonCode: 'workspace_unverified' }
        : { kind: 'mcp', reasonCode: isResult || decision === 'verify' ? 'preset_unverified' : 'tool_not_allowlisted', mcpTool: key });
    }
  }
}
