import type { ApprovalDetection, ApprovalPrompt } from './approvalPrompt';
import { TerminalScreen } from './terminalScreen';
import type { TerminalObservation } from './terminalCore';

export interface Scheduler {
  set(callback: () => void, delay: number): unknown;
  clear(handle: unknown): void;
}
export type SessionEvent =
  | { type: 'accepted'; kind: ApprovalPrompt['kind']; content: string }
  | { type: 'unsupported'; reason: string }
  | { type: 'error'; reason: string; kind?: ApprovalPrompt['kind']; content?: string };
const defaultScheduler: Scheduler = {
  set: (callback, delay) => setTimeout(callback, delay),
  clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
};
const CONFIRM_DELAY_MS = 120;
const RESOLVED_DELAY_MS = 180;

export class AutoAcceptSession {
  private readonly screen = new TerminalScreen();
  private armed = false;
  private disposed = false;
  private handled?: string;
  private pending?: { fingerprint: string; handle: unknown };
  private diagnostic?: { key: string; handle: unknown };
  private absence?: unknown;
  private lastDiagnostic?: string;
  private failure?: string;
  private lastFrame = 0;

  constructor(
    private readonly send: () => void | boolean,
    private readonly report: (event: SessionEvent) => void = () => {},
    private readonly scheduler: Scheduler = defaultScheduler,
  ) {}

  get blockedReason(): string | undefined { return this.failure; }

  write(chunk: string): void {
    if (this.disposed) return;
    // Several completed frames may arrive in one chunk; retain their resolutions.
    let endedOnFrame: boolean;
    try {
      endedOnFrame = this.screen.write(chunk, () => this.evaluate());
    } catch (error) {
      this.fail('終端 WASM 執行失敗：' + String(error));
      return;
    }
    if (!endedOnFrame) this.evaluate();
  }

  setArmed(armed: boolean): void {
    if (this.disposed) return;
    this.armed = armed;
    if (!armed) {
      this.cancelPending();
      this.cancelDiagnostic();
    }
    this.evaluate();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.armed = false;
    this.cancelPending();
    this.cancelDiagnostic();
    this.cancelAbsence();
    try { this.screen.dispose(); } catch (error) {
      // A trapped call can prevent the binding from releasing the Rust object.
      this.failure ??= '釋放終端 WASM 失敗：' + String(error);
    }
  }

  private inspect(): TerminalObservation | undefined {
    if (this.disposed) return undefined;
    let observation: TerminalObservation;
    try {
      observation = this.screen.inspect();
    } catch (error) {
      this.fail('終端 WASM 執行失敗：' + String(error));
      return undefined;
    }
    if (observation.issue) {
      this.fail(observation.issue);
      return undefined;
    }
    return observation;
  }

  private evaluate(): void {
    const snapshot = this.inspect();
    if (!snapshot?.complete) return;
    const completedFrame = snapshot.frame !== this.lastFrame;
    this.lastFrame = snapshot.frame;
    const detection = snapshot.detection;
    if (detection.prompt) {
      this.cancelDiagnostic();
      this.lastDiagnostic = undefined;
      this.cancelAbsence();
      const prompt = detection.prompt;
      if (this.pending && this.pending.fingerprint !== prompt.fingerprint) this.cancelPending();
      if (!this.armed || this.handled === prompt.fingerprint || this.pending) return;
      const handle = this.scheduler.set(() => this.confirm(prompt), CONFIRM_DELAY_MS);
      this.pending = { fingerprint: prompt.fingerprint, handle };
    } else {
      this.cancelPending();
      // A blank or partially rebuilt frame cannot resolve an existing approval.
      if (detection.state === 'other' && snapshot.hasText) {
        // Codex's completed synchronized frame is authoritative, even when the
        // next identical approval arrives before the unsynchronized grace period.
        if (completedFrame) {
          this.handled = undefined;
          if (!detection.reason) this.lastDiagnostic = undefined;
        }
        if (this.absence === undefined) this.absence = this.scheduler.set(() => {
          this.absence = undefined;
          const current = this.inspect();
          if (current?.complete && current.detection.state === 'other') {
            this.handled = undefined;
            if (!current.detection.reason) this.lastDiagnostic = undefined;
          }
        }, RESOLVED_DELAY_MS);
      } else if (detection.state === 'partial') this.cancelAbsence();
      this.reportDiagnostic(detection);
    }
  }

  private reportDiagnostic(detection: ApprovalDetection): void {
    if (!this.armed || !detection.reason) { this.cancelDiagnostic(); return; }
    const key = `${detection.reason}:${detection.fingerprint ?? ''}`;
    if (key === this.lastDiagnostic) { this.cancelDiagnostic(); return; }
    if (this.diagnostic?.key === key) return;
    this.cancelDiagnostic();
    const handle = this.scheduler.set(() => {
      this.diagnostic = undefined;
      if (!this.armed) return;
      const snapshot = this.inspect();
      if (!snapshot?.complete) return;
      const current = snapshot.detection;
      if (!current.reason || `${current.reason}:${current.fingerprint ?? ''}` !== key) { this.evaluate(); return; }
      this.lastDiagnostic = key;
      this.report({ type: 'unsupported', reason: current.reason });
    }, CONFIRM_DELAY_MS);
    this.diagnostic = { key, handle };
  }

  private confirm(expected: ApprovalPrompt): void {
    this.pending = undefined;
    if (!this.armed || this.handled === expected.fingerprint) return;
    const snapshot = this.inspect();
    if (!snapshot?.complete) return;
    const current = snapshot.detection.prompt;
    if (current?.fingerprint !== expected.fingerprint) { this.evaluate(); return; }
    // Latch before sending; synchronous repaint or send failure must never retry.
    this.handled = expected.fingerprint;
    try {
      if (this.send() === false) return;
    } catch (error) {
      this.fail(`送出核准失敗：${String(error)}`, current);
      return;
    }
    this.report({ type: 'accepted', kind: current.kind, content: current.content });
  }

  private fail(reason: string, prompt?: ApprovalPrompt): void {
    if (this.disposed) return;
    this.failure = reason;
    this.dispose();
    this.report({ type: 'error', reason, kind: prompt?.kind, content: prompt?.content });
  }

  private cancelPending(): void {
    if (this.pending) this.scheduler.clear(this.pending.handle);
    this.pending = undefined;
  }

  private cancelAbsence(): void {
    if (this.absence !== undefined) this.scheduler.clear(this.absence);
    this.absence = undefined;
  }

  private cancelDiagnostic(): void {
    if (this.diagnostic) this.scheduler.clear(this.diagnostic.handle);
    this.diagnostic = undefined;
  }
}
