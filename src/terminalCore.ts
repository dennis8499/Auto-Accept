import type { ApprovalDetection } from './approvalPrompt';
import type { ScreenSnapshot } from './terminalScreen';

export interface TerminalObservation extends Omit<ScreenSnapshot, 'lines'> {
  detection: ApprovalDetection;
  hasText: boolean;
}
