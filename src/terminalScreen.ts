import { loadTerminalCore, utf16, type TerminalEngine, type TerminalObservation } from './terminalCore';

export interface ScreenSnapshot {
  lines: string[];
  complete: boolean;
  frame: number;
  issue?: string;
}

export class TerminalScreen {
  private engine: TerminalEngine | undefined = new (loadTerminalCore().TerminalEngine)();

  /** Return whether the chunk ended on a completed synchronized frame. */
  write(chunk: string, onFrame?: () => void): boolean {
    this.engine?.beginChunk(utf16(chunk));
    // The Rust call returns before the callback can inspect or dispose the engine.
    while (this.engine) {
      const chunkEnded = this.engine.advanceFrame();
      if (chunkEnded === undefined) break;
      onFrame?.();
      if (chunkEnded) return true;
    }
    return false;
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
