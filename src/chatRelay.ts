import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { createConnection } from 'node:net';
import * as path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { BRIDGE_REVISION, readBridge, relayBackend } from './chatInstall';
import { authenticateChatPeer, chatPipe, ChatPeer, MAX_FRAME_BYTES } from './chatIpc';
import { AppServerStatus, ChatApproval, ChatApprovals, chatInitializeRequest, chatInitializeResult,
  JsonObject, ChatSkipDiagnostic, parseObject, RequestId } from './chatProtocol';

const HOST_PID = 'CODEX_AUTO_ACCEPT_CHAT_HOST_PID';
const LAUNCHER_PID = 'CODEX_AUTO_ACCEPT_CHAT_LAUNCHER_PID';
/** Keep the original bytes, including malformed, oversized and incomplete lines. */
export async function forwardLines(source: Readable, destination: Writable,
  inspect: (line: Buffer) => boolean, unsafe: () => void): Promise<void> {
  let buffered: Buffer[] = [];
  let bytes = 0;
  let oversized = false;
  const forward = async (buffer: Buffer) => {
    if (!destination.write(buffer)) await once(destination, 'drain');
  };
  for await (const chunk of source) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    let offset = 0;
    while (offset < data.length) {
      const newline = data.indexOf(10, offset);
      const end = newline < 0 ? data.length : newline + 1;
      const segment = data.subarray(offset, end);
      offset = end;
      if (!oversized && bytes + segment.length > MAX_FRAME_BYTES) {
        unsafe();
        for (const previous of buffered) await forward(previous);
        buffered = [];
        bytes = 0;
        oversized = true;
      }
      if (oversized) {
        await forward(segment);
        if (newline >= 0) oversized = false;
      } else if (newline >= 0) {
        const frame = buffered.length > 0 ? Buffer.concat([...buffered, segment], bytes + segment.length) : segment;
        buffered = [];
        bytes = 0;
        if (inspect(frame)) await forward(frame);
      } else {
        buffered.push(segment);
        bytes += segment.length;
      }
    }
  }
  for (const partial of buffered) await forward(partial);
}

export class RelayApprovals {
  private generation = -1;
  private enabled = false;
  private nextTicket = 1;
  private readonly waiting = new Map<number, { approval: ChatApproval; audit: JsonObject }>();
  private sent = new WeakSet<ChatApproval>();

  constructor(private readonly approvals: ChatApprovals, private readonly send: (message: JsonObject) => void,
    private readonly writeReply: (message: JsonObject, written: () => void) => void,
    private readonly canWrite: () => boolean) {}

  receive(message: JsonObject): void {
    if (message.type === 'state' && typeof message.generation === 'number'
      && message.generation > this.generation && typeof message.enabled === 'boolean') {
      this.generation = message.generation;
      this.enabled = message.enabled;
      this.waiting.clear();
      this.sent = new WeakSet<ChatApproval>();
      this.send({ type: 'ack', generation: this.generation });
      if (this.enabled && this.approvals.hasAutoReview) this.reportReview(true);
      for (const approval of this.approvals.candidates()) this.consider(approval);
      return;
    }
    const { ticket, generation } = message;
    if (!this.enabled || generation !== this.generation || typeof ticket !== 'number') return;
    const waiting = this.waiting.get(ticket);
    if (!waiting) return;
    if (message.type === 'permit') {
      this.waiting.delete(ticket);
      if (message.allowed !== true || !this.canWrite() || !this.approvals.claim(waiting.approval)) return;
      const { requestId, result } = waiting.approval;
      this.writeReply({ id: requestId, result }, () => this.send(waiting.audit));
    }
  }

  consider(approval: ChatApproval): void {
    if (!this.enabled || this.sent.has(approval) || !this.canWrite()) return;
    this.sent.add(approval);
    const { requestId, threadId, turnId, kind, content } = approval;
    const audit = { type: 'sent', requestId, threadId, turnId, kind, content };
    // A record can grow after the operation details are escaped again for the pipe.
    if (Buffer.byteLength(JSON.stringify(audit)) > MAX_FRAME_BYTES) {
      this.reportSkip({ kind, reasonCode: 'audit_too_large' });
      return;
    }
    const ticket = this.nextTicket++;
    this.waiting.set(ticket, { approval, audit });
    this.send({ type: 'permit', generation: this.generation, ticket, kind, cwd: approval.cwd });
  }

  reportReview(automatic: boolean): void {
    if (this.enabled && this.canWrite()) this.send({ type: 'review', generation: this.generation, automatic });
  }

  reportSkip(diagnostic: ChatSkipDiagnostic): void {
    if (!this.enabled || !this.canWrite()) return;
    this.send({ type: 'skipped', generation: this.generation, ...diagnostic });
  }

  close(): void {
    this.enabled = false;
    this.waiting.clear();
  }
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch { return false; }
}

function relay(): void {
  const installation = readBridge(__dirname);
  const backend = installation && relayBackend(installation, process.env.PATH);
  if (!installation || !backend) {
    process.stderr.write('Codex Auto-Accept: bundled Codex executable unavailable. Restore the Codex Chat setting.\n');
    process.exitCode = 1;
    return;
  }
  const args = process.argv.slice(2);
  const hostPid = Number(process.env[HOST_PID]);
  const launcherPid = Number(process.env[LAUNCHER_PID]);
  const hasLauncher = Number.isSafeInteger(launcherPid) && launcherPid > 0 && launcherPid === process.ppid;
  const env = { ...process.env };
  delete env[HOST_PID];
  delete env[LAUNCHER_PID];
  delete env.ELECTRON_RUN_AS_NODE;
  const codex = spawn(backend.executable, args, { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });

  let peer: ChatPeer | undefined;
  let authenticatedPeer: ChatPeer | undefined;
  let control: RelayApprovals | undefined;
  let reconnect: ReturnType<typeof setTimeout> | undefined;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  let watcher: ReturnType<typeof setInterval> | undefined;
  let stopping = false;
  const ideServer = hasLauncher && Number.isSafeInteger(hostPid) && hostPid > 0
    && env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE === 'codex_vscode' && args.includes('app-server');
  let status: AppServerStatus | undefined = backend.fromBundle ? undefined : 'source_unverified';
  let initId: RequestId | undefined;
  let defaultLocal = false;
  const approvals = new ChatApprovals(() => defaultLocal, diagnostic => control?.reportSkip(diagnostic),
    automatic => control?.reportReview(automatic));
  const canConnect = () => ideServer && status !== undefined && !stopping && alive(launcherPid) && codex.stdin.writable;
  const canWrite = () => status === 'ready' && canConnect();
  const announce = () => authenticatedPeer?.send({ type: 'appServer', executable: backend.executable,
    status, bridgeRevision: BRIDGE_REVISION });
  const clearApprovals = () => {
    control?.close();
    control = undefined;
  };
  const disconnect = () => {
    clearTimeout(reconnect);
    clearApprovals();
    peer?.close();
    peer = undefined;
    authenticatedPeer = undefined;
  };
  const stop = () => {
    if (stopping) return;
    stopping = true;
    disconnect();
    approvals.stopTracking();
    process.stdin.destroy();
    clearInterval(watcher);
    codex.stdin.end();
    killTimer = setTimeout(() => codex.kill(), 2000);
    killTimer.unref();
  };
  const unsafe = () => {
    if (!ideServer || status === 'source_unverified' || status === 'protocol_unverified') return;
    status = 'protocol_unverified';
    clearApprovals();
    approvals.stopTracking();
    if (authenticatedPeer) announce();
    else connect();
  };
  const connect = () => {
    if (!canConnect() || peer) return;
    const socket = createConnection(chatPipe(hostPid));
    const connection = new ChatPeer(socket);
    peer = connection;
    connection.onClose(() => {
      if (peer !== connection) return;
      disconnect();
      if (canWrite()) {
        reconnect = setTimeout(connect, 500);
        reconnect.unref();
      }
    });
    socket.once('connect', () => authenticateChatPeer(connection, installation.secret, 'relay', () => {
      if (peer !== connection) return;
      authenticatedPeer = connection;
      if (!canWrite()) {
        connection.receive = () => {};
        announce();
        return;
      }
      const active = new RelayApprovals(approvals, message => connection.send(message), (message, done) => {
        codex.stdin.write(JSON.stringify(message) + '\n', error => {
          if (error) stop();
          else done();
        });
      }, canWrite);
      control = active;
      connection.receive = message => active.receive(message);
      announce();
    }));
  };

  const fromIde = (line: Buffer): boolean => {
    const message = parseObject(line);
    if (!message) {
      unsafe();
      return true;
    }
    if (ideServer && message.method === 'initialize' && (status === undefined || status === 'ready')) {
      const id = chatInitializeRequest(message);
      if (id === undefined || initId !== undefined) unsafe();
      else initId = id;
    }
    // Keep suppressing late replies to auto-answered requests even after tracking stops.
    return status === undefined || status === 'source_unverified' || approvals.observeClient(message);
  };

  const fromCodex = (line: Buffer): boolean => {
    const message = parseObject(line);
    if (!message) {
      unsafe();
      return true;
    }
    if (ideServer && status === undefined && initId !== undefined && message.id === initId && message.method === undefined) {
      const initialized = chatInitializeResult(message, initId);
      if (initialized) {
        defaultLocal = initialized.codexHome !== undefined && !env.CODEX_EXEC_SERVER_URL?.trim()
          && !existsSync(path.join(initialized.codexHome, 'environments.toml'));
        status = 'ready';
        connect();
      } else unsafe();
    }
    if (status === 'ready') {
      const approval = approvals.observeServer(message);
      if (approval) control?.consider(approval);
    }
    return true;
  };

  if (hasLauncher) {
    watcher = setInterval(() => { if (!alive(launcherPid)) stop(); }, 500);
    watcher.unref();
  }
  codex.stderr.pipe(process.stderr, { end: false });
  codex.stdin.on('error', stop);
  process.stdout.on('error', stop);
  process.stderr.on('error', stop);
  codex.once('error', error => {
    process.stderr.write('Codex Auto-Accept: App Server could not start (' + error.name + ').\n');
    stop();
  });
  codex.once('close', code => {
    clearTimeout(killTimer);
    clearInterval(watcher);
    disconnect();
    process.stdin.destroy();
    process.exitCode = code ?? 1;
  });
  void forwardLines(process.stdin, codex.stdin, fromIde, unsafe).then(stop, stop);
  void forwardLines(codex.stdout, process.stdout, fromCodex, unsafe).catch(stop);
  if (status === 'source_unverified') connect();
}

if (require.main === module) relay();
