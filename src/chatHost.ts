import { createServer, Server, Socket } from 'node:net';
import { realpathSync } from 'node:fs';
import * as path from 'node:path';
import { equalPath } from './chatInstall';
import { ChatPeer, authenticateChatPeer, chatPipe } from './chatIpc';
import { McpServerInventory, readMcpInventory } from './chatMcp';
import { AppServerStatus, asId, isMcpSkipReason, isMcpToolKey, JsonObject, localPath, McpSkip } from './chatProtocol';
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
  private readonly peers = new Map<ChatPeer, number>();
  private readonly sessionIssues = new Map<ChatPeer, Exclude<AppServerStatus, 'ready'>>();
  private readonly inventories = new Map<ChatPeer, PeerInventory>();
  private readonly unavailableMcpServers = new Map<ChatPeer, Set<string>>();
  private readonly mcpPresetChecks = new Map<ChatPeer, McpPresetCheck>();
  private inventoryRequestId = 0;
  private inventoryRevision = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private enabled = false;
  private committed = false;
  private closed = false;

  constructor(secret: string, pid: number, private codexExecutable: string,
    private readonly workspaceIncludes: (cwd: string) => boolean,
    private readonly onChange: () => void, private readonly onAudit: (message: ChatAudit) => void,
    onError: () => void, private readonly allowsMcpTool:
      (tool: string, cwd: string, verified?: boolean) => boolean | 'verify' = () => false,
    private readonly onMcpSkipped: (diagnostic: McpSkip) => void = () => {},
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
  get changing(): boolean { return [...this.peers.values()].some(generation => generation !== this.generation); }
  get sessionIssue(): Exclude<AppServerStatus, 'ready'> | undefined { return this.sessionIssues.values().next().value; }
  get scanningMcp(): boolean { return [...this.inventories.values()].some(inventory => inventory.timer !== undefined); }
  get mcpInventoryRevision(): number { return this.inventoryRevision; }
  get mcpInventories(): ReadonlyArray<readonly McpServerInventory[]> {
    return [...this.inventories].flatMap(([peer, inventory]) => {
      const unavailable = this.unavailableMcpServers.get(peer);
      return inventory.servers ? [inventory.servers.map(server => unavailable?.has(server.name)
        ? { ...server, state: 'unavailable' } : server)] : [];
    });
  }

  async refreshMcpInventory(): Promise<void> {
    const requests = [...this.peers.keys()].map(peer => this.requestInventory(peer));
    this.onChange();
    await Promise.all(requests);
  }

  async waitForMcpInventory(): Promise<void> {
    while (this.scanningMcp) {
      await Promise.all([...this.inventories.values()].map(inventory => inventory.settled));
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
    for (const peer of this.inventories.keys()) this.clearInventory(peer);
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    this.peers.clear();
    this.sessionIssues.clear();
    this.unavailableMcpServers.clear();
    this.mcpPresetChecks.clear();
    this.server.close();
  }

  private addPeer(peer: ChatPeer): void {
    if (this.closed) return peer.close();
    this.peers.set(peer, -1);
    peer.receive = message => this.receive(peer, message);
    void this.requestInventory(peer);
    this.setEnabled(false);
  }

  private dropPeer(peer: ChatPeer): boolean {
    this.clearInventory(peer);
    this.unavailableMcpServers.delete(peer);
    this.mcpPresetChecks.delete(peer);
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
    this.clearInventory(peer);
    const requestId = ++this.inventoryRequestId;
    this.inventoryRevision++;
    let done = () => {};
    const settled = new Promise<void>(resolve => { done = resolve; });
    const timer = setTimeout(() => {
      const retry = retryOnReady && this.inventories.get(peer)?.readyDuringScan?.size;
      this.clearInventory(peer);
      if (retry) void this.requestInventory(peer, false);
      this.onChange();
    }, 31_000);
    timer.unref();
    this.inventories.set(peer, { requestId, timer, done, settled, retryOnReady });
    peer.send({ type: 'mcpInventoryRequest', requestId });
    return settled;
  }

  private clearInventory(peer: ChatPeer): void {
    const inventory = this.inventories.get(peer);
    if (!inventory) return;
    clearTimeout(inventory.timer);
    this.inventories.delete(peer);
    this.inventoryRevision++;
    inventory.done();
  }

  private setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.generation++;
    this.mcpPresetChecks.clear();
    clearTimeout(this.timer);
    for (const peer of this.peers.keys()) {
      peer.send({ type: 'state', generation: this.generation, enabled });
    }
    if (this.connected) {
      this.timer = setTimeout(() => {
        for (const [peer, generation] of this.peers) {
          if (generation !== this.generation) peer.close();
        }
      }, 1500);
      this.timer.unref();
    } else {
      this.committed = false;
    }
    this.onChange();
  }

  private receive(peer: ChatPeer, message: JsonObject): void {
    if (this.closed || !this.peers.has(peer)) return;
    const armed = this.enabled && message.generation === this.generation && this.peers.get(peer) === this.generation;
    if (message.type === 'appServer') {
      this.receiveAppServer(peer, message);
    } else if (message.type === 'ack' && message.generation === this.generation) {
      this.peers.set(peer, this.generation);
      if (!this.changing) {
        clearTimeout(this.timer);
        this.committed = this.enabled;
        this.onChange();
      }
    } else if (message.type === 'mcpInventoryResult') {
      const inventory = this.inventories.get(peer);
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
      this.clearInventory(peer);
      this.unavailableMcpServers.delete(peer);
      this.mcpPresetChecks.delete(peer);
      this.onMcpInvalidated();
      this.onChange();
    } else if (message.type === 'mcpConfigChanged') {
      this.onMcpConfigChanged();
      void this.requestInventory(peer);
      this.onChange();
    } else if (message.type === 'mcpRuntimeChanged') {
      const { name, ready } = message;
      if (typeof name === 'string' && isMcpToolKey(name + '/tool') && typeof ready === 'boolean') {
        this.updateMcpRuntime(peer, name, ready);
      }
    } else if (message.type === 'permit' && typeof message.ticket === 'number') {
      const allowed = armed && typeof message.cwd === 'string' && this.workspaceIncludes(message.cwd);
      peer.send({ type: 'permit', generation: message.generation, ticket: message.ticket, allowed });
    } else if (message.type === 'mcpPermit' || message.type === 'mcpPresetResult') {
      this.receiveMcpPermit(peer, message, armed);
    } else if (message.type === 'mcpSkipped' && armed && isMcpSkipReason(message.reasonCode)) {
      const { reasonCode, cwd, mcpTool } = message;
      const canIdentify = isMcpToolKey(mcpTool) && typeof cwd === 'string' && this.workspaceIncludes(cwd);
      this.onMcpSkipped(canIdentify ? { reasonCode, mcpTool } : { reasonCode });
    } else if (message.type === 'sent') {
      const { requestId, threadId, turnId, kind, content } = message;
      if (asId(requestId) !== undefined && typeof threadId === 'string' && typeof turnId === 'string'
        && APPROVAL_KINDS.includes(kind as ApprovalKind) && typeof content === 'string') {
        this.onAudit({ requestId: requestId as number | string, threadId, turnId, kind: kind as ApprovalKind, content });
      }
    }
  }

  private updateMcpRuntime(peer: ChatPeer, name: string, ready: boolean): void {
    const unavailable = this.unavailableMcpServers.get(peer) ?? new Set<string>();
    const inventory = this.inventories.get(peer);
    if (ready) {
      const wasUnavailable = unavailable.delete(name);
      if (inventory?.timer) {
        (inventory.readyDuringScan ??= new Set()).add(name);
      } else if (wasUnavailable || !inventory?.servers?.some(server => server.name === name && server.state === 'ready')) {
        void this.requestInventory(peer);
      }
    } else {
      unavailable.add(name);
      this.unavailableMcpServers.set(peer, unavailable);
      inventory?.readyDuringScan?.delete(name);
      if (name === 'binlog') this.mcpPresetChecks.delete(peer);
    }
    this.inventoryRevision++;
    this.onChange();
  }

  private receiveMcpPermit(peer: ChatPeer, message: JsonObject, armed: boolean): void {
    const { generation, ticket } = message;
    if (typeof ticket !== 'number' || !Number.isSafeInteger(ticket)) return;
    let cwd = message.cwd;
    let key = message.mcpTool;
    let verified = message.mcpPresetEligible === true ? undefined : false;
    const pending = this.mcpPresetChecks.get(peer);
    const isResult = message.type === 'mcpPresetResult';
    if (isResult) {
      if (!armed || pending?.ticket !== ticket) return;
      this.mcpPresetChecks.delete(peer);
      ({ cwd, key } = pending);
      verified = message.verified === true && pending.expires > performance.now();
    }
    const inWorkspace = armed && typeof cwd === 'string' && this.workspaceIncludes(cwd);
    const decision = inWorkspace && typeof cwd === 'string' && isMcpToolKey(key)
      ? this.allowsMcpTool(key, cwd, verified) : false;
    if (decision === 'verify' && verified === undefined && typeof cwd === 'string' && isMcpToolKey(key)
      && (!pending || pending.expires <= performance.now())) {
      this.mcpPresetChecks.set(peer, { ticket, key, cwd, expires: performance.now() + 6000 });
      peer.send({ type: 'verifyMcpPreset', generation, ticket });
      return;
    }
    peer.send({ type: 'permit', generation, ticket, allowed: decision === true });
    if (armed && decision !== true && isMcpToolKey(key)) {
      this.onMcpSkipped(!inWorkspace ? { reasonCode: 'workspace_unverified' }
        : { reasonCode: isResult || decision === 'verify' ? 'preset_unverified' : 'tool_not_allowlisted', mcpTool: key });
    }
  }
}
