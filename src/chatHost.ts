import { createServer, Server, Socket } from 'node:net';
import { realpathSync } from 'node:fs';
import * as path from 'node:path';
import { ChatPeer, authenticateChatPeer, chatPipe } from './chatIpc';
import { asId, isMcpSkipReason, isMcpToolKey, JsonObject, localPath, McpSkip } from './chatProtocol';
import type { ApprovalKind } from './approvalPrompt';

export interface ChatAudit {
  requestId: number | string;
  threadId: string;
  turnId: string;
  kind: ApprovalKind;
  content: string;
}

const APPROVAL_KINDS: ApprovalKind[] = ['command', 'edit', 'network', 'input', 'permissions', 'mcp'];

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
  private timer?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private enabled = false;
  private committed = false;
  private closed = false;

  constructor(secret: string, pid: number, private readonly workspaceIncludes: (cwd: string) => boolean,
    private readonly onChange: () => void, private readonly onAudit: (message: ChatAudit) => void,
    onError: () => void, private readonly allowsMcpTool: (tool: string) => boolean = () => false,
    private readonly onMcpSkipped: (diagnostic: McpSkip) => void = () => {}) {
    this.server = createServer(socket => {
      if (this.closed) return socket.destroy();
      this.sockets.add(socket);
      socket.once('close', () => this.sockets.delete(socket));
      const peer = new ChatPeer(socket);
      authenticateChatPeer(peer, secret, 'host', () => this.addPeer(peer));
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

  toggle(): void {
    if (this.connected && !this.changing) this.setEnabled(!this.enabled);
  }

  disarm(): void {
    if (this.enabled || this.committed) this.setEnabled(false);
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    this.peers.clear();
    this.server.close();
  }

  private addPeer(peer: ChatPeer): void {
    if (this.closed) return peer.close();
    this.peers.set(peer, -1);
    peer.receive = message => this.receive(peer, message);
    peer.onClose(() => {
      if (!this.peers.delete(peer) || this.closed) return;
      this.setEnabled(false);
    });
    this.setEnabled(false);
  }

  private setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.generation++;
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
    if (message.type === 'ack' && message.generation === this.generation) {
      this.peers.set(peer, this.generation);
      if (!this.changing) {
        clearTimeout(this.timer);
        this.committed = this.enabled;
        this.onChange();
      }
    } else if ((message.type === 'permit' || message.type === 'mcpPermit') && typeof message.ticket === 'number') {
      const inWorkspace = armed && typeof message.cwd === 'string' && this.workspaceIncludes(message.cwd);
      const allowed = inWorkspace
        && (message.type === 'permit' || (typeof message.mcpTool === 'string' && this.allowsMcpTool(message.mcpTool)));
      peer.send({ type: 'permit', generation: message.generation, ticket: message.ticket, allowed });
      if (armed && !allowed && message.type === 'mcpPermit' && isMcpToolKey(message.mcpTool)) {
        this.onMcpSkipped(inWorkspace ? { reasonCode: 'tool_not_allowlisted', mcpTool: message.mcpTool }
          : { reasonCode: 'workspace_unverified' });
      }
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
}
