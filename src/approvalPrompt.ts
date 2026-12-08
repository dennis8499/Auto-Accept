import type { ScreenSnapshot } from './terminalScreen';
import { loadTerminalCore, utf16 } from './terminalCore';

export type ApprovalKind = 'command' | 'edit' | 'network' | 'input' | 'permissions' | 'mcp';
export interface ApprovalPrompt { kind: ApprovalKind; fingerprint: string; content: string }
export interface ApprovalDetection {
  state: 'approval' | 'partial' | 'other';
  prompt?: ApprovalPrompt;
  reason?: string;
  fingerprint?: string;
}

export function detectApproval(snapshot: ScreenSnapshot): ApprovalDetection {
  const lines = snapshot.complete ? snapshot.lines.map(utf16) : [];
  return loadTerminalCore().detectApproval(lines, snapshot.complete, snapshot.issue);
}
