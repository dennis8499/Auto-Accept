export type ApprovalKind = 'command' | 'edit' | 'network' | 'input' | 'permissions' | 'mcp';
export interface ApprovalPrompt { kind: ApprovalKind; fingerprint: string; content: string }
export interface ApprovalDetection {
  state: 'approval' | 'partial' | 'other';
  prompt?: ApprovalPrompt;
  reason?: string;
  fingerprint?: string;
}
