import { loadTerminalCore, utf16, type TerminalEngine, type TerminalObservation } from './terminalCore';

export interface ScreenSnapshot {
  lines: string[];
  complete: boolean;
  frame: number;
  issue?: string;
}

export class TerminalScreen {
  private engine: TerminalEngine | undefined = new (loadTerminalCore().TerminalEngine)();

  write(chunk: string, onFrame?: () => void): void {
    this.engine?.beginChunk(utf16(chunk));
    // The Rust call returns before the callback can inspect or dispose the engine.
    while (this.engine?.advanceFrame()) onFrame?.();
  }

  snapshot(): ScreenSnapshot { return this.liveEngine.snapshot(); }

  inspect(): TerminalObservation { return this.liveEngine.inspect(); }

  dispose(): void {
    const engine = this.engine;
    this.engine = undefined;
    engine?.free();
  }

  private get liveEngine(): TerminalEngine {
    if (!this.engine) throw new Error('Terminal screen is disposed');
    return this.engine;
  }
}
