import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Socket } from 'node:net';
import { JsonObject, parseObject } from './chatProtocol';

export const MAX_FRAME_BYTES = 8 * 1024 * 1024;

export function chatPipe(pid: number): string {
  return '\\\\.\\pipe\\codex-auto-accept-chat-' + pid;
}

export class ChatPeer {
  receive: (message: JsonObject) => void = () => {};
  private buffer: Buffer = Buffer.alloc(0);

  constructor(private readonly socket: Socket) {
    this.socket.on('error', () => this.close());
    this.socket.on('data', (chunk: Buffer) => {
      this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
      let newline = this.buffer.indexOf(10);
      while (newline >= 0) {
        if (newline > MAX_FRAME_BYTES) return this.close();
        const message = parseObject(this.buffer.subarray(0, newline));
        this.buffer = this.buffer.subarray(newline + 1);
        if (!message) return this.close();
        this.receive(message);
        if (this.socket.destroyed) return;
        newline = this.buffer.indexOf(10);
      }
      if (this.buffer.length > MAX_FRAME_BYTES) this.close();
    });
  }

  send(message: JsonObject): void {
    if (!this.socket.destroyed && !this.socket.writableEnded) this.socket.write(JSON.stringify(message) + '\n');
  }

  onClose(listener: () => void): void {
    this.socket.once('close', listener);
  }

  close(): void {
    this.socket.destroy();
  }
}

function challenge(): string {
  return randomBytes(32).toString('hex');
}

function isChallenge(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

function proof(secret: string, role: string, relay: string, host: string): string {
  return createHmac('sha256', Buffer.from(secret, 'hex')).update([role, relay, host].join(':')).digest('hex');
}

function hasProof(actual: unknown, expected: string): boolean {
  return isChallenge(actual) && timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex'));
}

export function authenticateChatPeer(peer: ChatPeer, secret: string, role: 'host' | 'relay',
  authenticated: () => void): void {
  const timeout = setTimeout(() => peer.close(), 2000);
  timeout.unref();
  peer.onClose(() => clearTimeout(timeout));
  const ready = () => {
    clearTimeout(timeout);
    authenticated();
  };
  if (role === 'host') {
    peer.receive = hello => {
      if (hello.type !== 'hello' || !isChallenge(hello.nonce)) return peer.close();
      const relay = hello.nonce;
      const host = challenge();
      peer.receive = response => {
        if (response.type !== 'authenticate' || !hasProof(response.proof, proof(secret, 'relay', relay, host))) {
          return peer.close();
        }
        ready();
      };
      peer.send({ type: 'challenge', nonce: host, proof: proof(secret, 'host', relay, host) });
    };
  } else {
    const relay = challenge();
    peer.receive = response => {
      const host = response.nonce;
      if (response.type !== 'challenge' || !isChallenge(host)
        || !hasProof(response.proof, proof(secret, 'host', relay, host))) return peer.close();
      peer.send({ type: 'authenticate', proof: proof(secret, 'relay', relay, host) });
      ready();
    };
    peer.send({ type: 'hello', nonce: relay });
  }
}
