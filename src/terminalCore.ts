import type { ApprovalDetection } from './approvalPrompt';
import type { ScreenSnapshot } from './terminalScreen';

export interface TerminalObservation extends Omit<ScreenSnapshot, 'lines'> {
  detection: ApprovalDetection;
  hasText: boolean;
}

export interface TerminalEngine {
  beginChunk(chunk: Uint16Array): void;
  /** A completed frame returns whether it ended the chunk. */
  advanceFrame(): boolean | undefined;
  snapshot(): ScreenSnapshot;
  inspect(): TerminalObservation;
  free(): void;
}

interface TerminalCore {
  TerminalEngine: new () => TerminalEngine;
  detectApproval(lines: Uint16Array[], complete: boolean, issue?: string): ApprovalDetection;
}

export function loadTerminalCore(): TerminalCore {
  // Load on first use so a failed WASM load affects only terminal monitoring.
  return require('./wasm/terminal_core.js') as TerminalCore;
}

export function utf16(text: string): Uint16Array {
  const units = new Uint16Array(text.length);
  for (let index = 0; index < text.length; index++) units[index] = text.charCodeAt(index);
  return units;
}
