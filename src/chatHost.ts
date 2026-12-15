import { createServer, Server, Socket } from 'node:net';
import { realpathSync } from 'node:fs';
import * as path from 'node:path';
import { BRIDGE_REVISION, equalPath } from './chatInstall';
import { ChatPeer, authenticateChatPeer, chatPipe } from './chatIpc';
import { AppServerStatus, asId, isChatSkipDetail, isChatSkipReason, JsonObject, localPath, ChatSkip } from './chatProtocol';
import type { ApprovalKind } from './approvalPrompt';

export interface ChatAudit {
  requestId: number | string;
  threadId: string;
  turnId: string;
  kind: ApprovalKind;
  content: string;
}

const APPROVAL_KINDS: ApprovalKind[] = ['command', 'edit', 'network', 'input', 'permissions'];

interface ReadyPeer {
  generation: number;
  automaticReview?: boolean;
}

type SessionIssue = Exclude<AppServerStatus, 'ready'> | 'bridge_unverified';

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
  private readonly sessionIssues = new Map<ChatPeer, SessionIssue>();
  private timer?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private enabled = false;
  private committed = false;
  private closed = false;
  private lastSkipReason?: ChatSkip['reasonCode'];

  constructor(secret: string, pid: number, private codexExecutable: string,
    private readonly workspaceIncludes: (cwd: string) => boolean,
    private readonly onChange: () => void, private readonly onAudit: (message: ChatAudit) => void,
    onError: () => void, private readonly onSkipped: (diagnostic: ChatSkip) => void = () => {}) {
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

  get connected(): boolean { return this.peers.size > 0 && this.sessionIssues.size === 0; }
  get active(): boolean { return this.committed; }
  get hasAutoReview(): boolean { return [...this.peers.values()].some(peer => peer.automaticReview); }
  get lastSkip(): ChatSkip['reasonCode'] | undefined { return this.lastSkipReason; }
  get changing(): boolean { return [...this.peers.values()].some(state => state.generation !== this.generation); }
  get sessionIssue(): SessionIssue | undefined { return this.sessionIssues.values().next().value; }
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
    this.setEnabled(false);
  }

  private dropPeer(peer: ChatPeer): boolean {
    return this.peers.delete(peer);
  }

  private receiveAppServer(peer: ChatPeer, message: JsonObject): void {
    if (this.closed || message.type !== 'appServer') return peer.close();
    const executable = localPath(message.executable);
    if (message.status === 'ready' && executable && equalPath(executable, this.codexExecutable)
      && message.bridgeRevision === BRIDGE_REVISION) {
      if (!this.peers.has(peer)) this.addPeer(peer);
      return;
    }
    const reason = message.status === 'source_unverified' || !executable || !equalPath(executable, this.codexExecutable)
      ? 'source_unverified' : message.status === 'ready' && message.bridgeRevision !== BRIDGE_REVISION
        ? 'bridge_unverified' : 'protocol_unverified';
    this.sessionIssues.set(peer, reason);
    peer.receive = () => {};
    if (this.dropPeer(peer) || this.peers.size > 0) this.setEnabled(false);
    else this.onChange();
  }

  private setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.lastSkipReason = undefined;
    this.generation++;
    clearTimeout(this.timer);
    for (const [peer, state] of this.peers) {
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
    } else if (message.type === 'permit' && typeof message.ticket === 'number') {
      const allowed = armed && typeof message.cwd === 'string' && this.workspaceIncludes(message.cwd);
      peer.send({ type: 'permit', generation: message.generation, ticket: message.ticket, allowed });
      if (armed && !allowed && APPROVAL_KINDS.includes(message.kind as ApprovalKind)) {
        this.recordSkip({ kind: message.kind as ApprovalKind, reasonCode: 'workspace_unverified' });
      }
    } else if (message.type === 'review' && armed && typeof message.automatic === 'boolean') {
      state.automaticReview = message.automatic;
      this.onChange();
    } else if (message.type === 'skipped' && armed && isChatSkipReason(message.reasonCode)) {
      if (message.kind !== 'unknown' && !APPROVAL_KINDS.includes(message.kind as ApprovalKind)) return;
      const kind = message.kind as ChatSkip['kind'];
      const detailCode = message.reasonCode === 'unsupported_request' && isChatSkipDetail(message.detailCode)
        ? message.detailCode : undefined;
      this.recordSkip(detailCode ? { kind, reasonCode: message.reasonCode, detailCode }
        : { kind, reasonCode: message.reasonCode });
    } else if (message.type === 'sent') {
      const { requestId, threadId, turnId, kind, content } = message;
      if (asId(requestId) !== undefined && typeof threadId === 'string' && typeof turnId === 'string'
        && APPROVAL_KINDS.includes(kind as ApprovalKind) && typeof content === 'string') {
        this.onAudit({ requestId: requestId as number | string, threadId, turnId, kind: kind as ApprovalKind, content });
      }
    }
  }

}
