import { win32 } from 'node:path';
import type { ApprovalKind } from './approvalPrompt';

export type JsonObject = Record<string, unknown>;
export type RequestId = string | number;
export type AppServerStatus = 'ready' | 'source_unverified' | 'protocol_unverified';

export function asObject(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : undefined;
}

export function asId(value: unknown): RequestId | undefined {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  return undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function parseObject(line: Buffer): JsonObject | undefined {
  try { return asObject(JSON.parse(line.toString('utf8'))); }
  catch { return undefined; }
}

export function localPath(value: unknown): string | undefined {
  const name = asString(value);
  if (!name || name.includes('\0') || !/^[a-z]:[\\/]/i.test(name)) return undefined;
  return win32.normalize(name);
}

export function chatInitializeRequest(message: JsonObject): RequestId | undefined {
  const client = asObject(asObject(message.params)?.clientInfo);
  if (message.method === 'initialize' && asString(client?.name)) return asId(message.id);
  return undefined;
}

export function chatInitializeResult(message: JsonObject, requestId: RequestId): { codexHome?: string } | undefined {
  if (message.method !== undefined || message.id !== requestId || message.error != null) return undefined;
  const result = asObject(message.result);
  if (!result || !asString(result.userAgent)) return undefined;
  if ([result.platformFamily, result.platformOs].some(platform => platform != null && platform !== 'windows')) return undefined;
  const codexHome = localPath(result.codexHome);
  if (result.codexHome != null && !codexHome) return undefined;
  return { codexHome };
}

function knownFields(object: JsonObject, fields: string[]): boolean {
  return Object.keys(object).every(key => fields.includes(key));
}

// Only ignore presentation metadata. New constraints or permission shapes must
// remain visible to the official client until their semantics are understood.
function compatibleFields(params: JsonObject, fields: readonly string[]): boolean {
  return Object.entries(params).every(([key, value]) => {
    if (fields.includes(key)) return true;
    if (['title', 'description', 'displayLabel', 'displayName'].includes(key)) return value == null || typeof value === 'string';
    if (['startedAtMs', 'createdAtMs'].includes(key)) return value == null || Number.isSafeInteger(value);
    return false;
  });
}

const APPROVAL_SCOPE_FIELDS = ['threadId', 'turnId', 'itemId', 'environmentId', 'reason'];
const COMMAND_APPROVAL_FIELDS = [...APPROVAL_SCOPE_FIELDS, 'additionalPermissions', 'approvalId', 'availableDecisions',
  'command', 'commandActions', 'cwd', 'kind', 'networkApprovalContext', 'proposedExecpolicyAmendment',
  'proposedNetworkPolicyAmendments'];
const FILE_APPROVAL_FIELDS = [...APPROVAL_SCOPE_FIELDS, 'grantRoot'];
const PERMISSIONS_APPROVAL_FIELDS = [...APPROVAL_SCOPE_FIELDS, 'cwd', 'permissions'];
const MCP_APPROVAL_FIELDS = ['threadId', 'turnId', 'environmentId', 'serverName', 'mode', 'message', 'requestedSchema', '_meta'];

function requestedPermissions(value: unknown): JsonObject | undefined {
  const request = asObject(value);
  if (!request || !knownFields(request, ['network', 'fileSystem'])) return undefined;
  const granted: JsonObject = {};
  if (request.network != null) {
    const network = asObject(request.network);
    if (!network || !knownFields(network, ['enabled']) || network.enabled !== true) return undefined;
    granted.network = network;
  }
  if (request.fileSystem != null) {
    const fileSystem = asObject(request.fileSystem);
    if (!fileSystem || !knownFields(fileSystem, ['read', 'write', 'entries', 'globScanMaxDepth'])) return undefined;
    const validPaths = (paths: unknown) => paths == null || (Array.isArray(paths) && paths.every(localPath));
    if (!validPaths(fileSystem.read) || !validPaths(fileSystem.write) || fileSystem.globScanMaxDepth != null) {
      return undefined;
    }
    if (fileSystem.entries != null) {
      if (!Array.isArray(fileSystem.entries) || !fileSystem.entries.every(value => {
        const entry = asObject(value);
        const path = asObject(entry?.path);
        return entry && knownFields(entry, ['access', 'path']) && (entry.access === 'read' || entry.access === 'write')
          && path && knownFields(path, ['type', 'path']) && path.type === 'path' && localPath(path.path);
      })) return undefined;
    }
    if ([fileSystem.entries, fileSystem.read, fileSystem.write].some(paths => Array.isArray(paths) && paths.length > 0)) {
      granted.fileSystem = fileSystem;
    }
  }
  return Object.keys(granted).length ? granted : undefined;
}

export const CHAT_SKIP_REASONS = {
  turn_unverified: '無法驗證核准所屬的回合或工作目錄。',
  reviewer_not_user: 'Codex 未確認這筆核准由使用者審核。',
  nonlocal_environment: '無法確認這筆請求在本機環境執行。',
  requires_user_confirmation: '這筆核准需要本人確認。',
  unsupported_request: '無法辨識核准格式，請在 Codex 側邊欄處理。',
  missing_single_accept: '指令沒有提供可確認的單次同意選項。',
  unsupported_permissions: '無法確認要求的權限範圍。',
  audit_too_large: '操作內容超出核准紀錄大小限制。',
  unsupported_mcp_request: '這筆 MCP 請求的格式不支援自動核准。',
  workspace_unverified: '無法確認這筆請求屬於此視窗的工作區。',
  tool_not_allowlisted: '此工具未列入 codexAutoAccept.chat.allowedMcpTools。',
  preset_unverified: '無法確認此回合正在使用建議的唯讀 MCP 工具。',
} as const;

export type ChatSkipReason = keyof typeof CHAT_SKIP_REASONS;

export interface ChatSkip {
  kind: ApprovalKind | 'unknown';
  reasonCode: ChatSkipReason;
  mcpTool?: string;
}

export interface ChatSkipDiagnostic extends ChatSkip {
  cwd?: string;
}

export function isChatSkipReason(value: unknown): value is ChatSkipReason {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(CHAT_SKIP_REASONS, value);
}

export function isMcpToolKey(value: unknown): value is string {
  return typeof value === 'string' && /^[\w.-]+\/[\w.-]+$/.test(value);
}

interface McpTool {
  server: string;
  tool: string;
}

type McpToolRequest = { tool: McpTool; presetEligible: boolean; reasonCode?: never }
  | { tool?: McpTool; presetEligible?: never; reasonCode: ChatSkipReason };

function mcpToolRequest(params: JsonObject): McpToolRequest {
  const meta = asObject(params._meta);
  if (params.mode !== 'form' || meta?.codex_approval_kind !== 'mcp_tool_call') {
    return { reasonCode: 'unsupported_mcp_request' };
  }
  const server = asString(params.serverName);
  const name = asString(meta.tool_name);
  const tool = server && name && isMcpToolKey(server + '/' + name) ? { server, tool: name } : undefined;
  const annotations = asObject(meta.tool_annotations);
  const guardFlags = [meta.codex_requires_user_input, meta.codex_sensitive_action, meta.codex_strict_auto_review,
    annotations?.destructiveHint];
  if (guardFlags.some(flag => flag != null && flag !== false)) return { tool, reasonCode: 'requires_user_confirmation' };
  if (meta.approvals_reviewer != null && meta.approvals_reviewer !== 'user') {
    return { tool, reasonCode: 'reviewer_not_user' };
  }
  const schema = asObject(params.requestedSchema);
  const properties = asObject(schema?.properties);
  if (!compatibleFields(params, MCP_APPROVAL_FIELDS) || (meta.tool_annotations != null && !annotations) || schema?.type !== 'object'
    || !properties || Object.keys(properties).length
    || !knownFields(schema, ['type', 'properties', 'required', 'additionalProperties'])
    || (schema.required != null && (!Array.isArray(schema.required) || schema.required.length !== 0))
    || (schema.additionalProperties != null && schema.additionalProperties !== false) || !tool) {
    return { tool, reasonCode: 'unsupported_mcp_request' };
  }
  return { tool, presetEligible: annotations?.readOnlyHint == null || annotations.readOnlyHint === true };
}

interface Scope {
  cwd?: string;
  local?: boolean;
  reviewer?: string;
}

interface Turn {
  scope: Scope;
  changes: Map<string, unknown[]>;
  commands: Map<string, { command: string; cwd: string }>;
}

interface SettingsChange {
  expected: Scope;
  unchanged?: Scope;
  scope?: Scope | null;
}

interface ClientRequest {
  method: string;
  threadId?: string;
  params?: JsonObject;
  settingsChange?: SettingsChange;
  scope?: Scope;
  previousScope?: Scope;
  turnId?: string;
}

export interface ChatApproval {
  requestId: RequestId;
  threadId: string;
  turnId: string;
  cwd: string;
  kind: ApprovalKind;
  content: string;
  result: JsonObject;
  mcpTool?: string;
  mcpPresetEligible?: boolean;
}

function turnKey(threadId: string, turnId: string): string {
  return JSON.stringify([threadId, turnId]);
}

const THREAD_OPEN = ['thread/start', 'thread/resume', 'thread/fork'];

/** Tracks approvals on one App Server stdio connection. IDE and server IDs are separate. */
export class ChatApprovals {
  private readonly threads = new Map<string, Scope>();
  private readonly settingsChanges = new Map<string, SettingsChange>();
  private readonly turns = new Map<string, Turn>();
  private readonly calls = new Map<RequestId, ClientRequest>();
  private readonly pending = new Map<RequestId, ChatApproval>();
  private readonly answered = new Set<RequestId>();
  private tracking = true;

  constructor(private readonly defaultLocal: () => boolean,
    private readonly onSkipped: (diagnostic: ChatSkipDiagnostic) => void = () => {},
    private readonly onReviewChanged: (automatic: boolean) => void = () => {}) {}

  get hasAutoReview(): boolean {
    for (const { scope } of this.turns.values()) {
      if (scope.reviewer === 'autoReview' || scope.reviewer === 'auto_review') return true;
    }
    return false;
  }

  observeClient(message: JsonObject): boolean {
    const id = asId(message.id);
    if (id === undefined) return true;
    const method = asString(message.method);
    if (!method) {
      if (!('result' in message || 'error' in message)) return true;
      if (this.answered.has(id)) return false;
      if (this.pending.has(id)) this.finish(id);
      return true;
    }
    if (!this.tracking) return true;
    const params = asObject(message.params);
    const threadId = asString(params?.threadId);
    const pendingSettings = threadId ? this.settingsChanges.get(threadId) : undefined;
    if (method === 'turn/start' && threadId) {
      this.calls.set(id, { method, threadId, params, settingsChange: pendingSettings,
        previousScope: pendingSettings ? pendingSettings.scope ?? undefined : this.threads.get(threadId) });
    } else if (THREAD_OPEN.includes(method)) {
      this.calls.set(id, { method });
    } else if (method === 'thread/settings/update' && threadId) {
      // The confirmation can arrive after the IDE submits its next turn.
      const current = pendingSettings ? pendingSettings.scope : this.threads.get(threadId);
      const expected = this.updateScope({}, params);
      const sameReviewer = current && expected.reviewer === current.reviewer && expected.reviewer !== undefined
        && Object.keys(params ?? {}).every(key => key === 'threadId' || key === 'approvalsReviewer');
      const settingsChange: SettingsChange = { expected, unchanged: sameReviewer ? current : undefined };
      this.settingsChanges.set(threadId, settingsChange);
      this.calls.set(id, { method, threadId, settingsChange });
      this.threads.delete(threadId);
    } else if (['turn/settings/update', 'turn/interrupt'].includes(method) && threadId) {
      const turnId = asString(params?.turnId);
      if (turnId) this.endTurn(threadId, turnId, false);
      else this.endThreadTurns(threadId, false);
    } else if (['thread/archive', 'thread/delete', 'thread/unsubscribe'].includes(method) && threadId) {
      this.closeThread(threadId, false);
    }
    return true;
  }

  observeServer(message: JsonObject): ChatApproval | undefined {
    if (!this.tracking) return undefined;
    const method = asString(message.method);
    const id = asId(message.id);
    if (!method) {
      if (id !== undefined) this.observeResult(id, asObject(message.result));
      return undefined;
    }
    const params = asObject(message.params);
    if (!params) {
      if (id !== undefined && method.endsWith('/requestApproval')) {
        this.onSkipped({ kind: 'unknown', reasonCode: 'unsupported_request' });
      }
      return undefined;
    }
    const threadId = asString(params.threadId);
    const turnId = asString(params.turnId);
    if (id !== undefined) return this.observeRequest(method, id, params, threadId, turnId);
    const thread = asObject(params.thread);
    if (method === 'thread/started' && thread) {
      const key = asString(thread.id);
      if (key) this.threads.set(key, this.updateScope(this.threads.get(key) ?? {}, thread));
    } else if (method === 'thread/settings/updated' && threadId) {
      const settings = asObject(params.threadSettings);
      if (settings) {
        const scope = this.updateScope({}, settings);
        const change = this.settingsChanges.get(threadId);
        if (change) {
          const { cwd, local, reviewer } = change.expected;
          const matches = (!cwd || cwd.toLowerCase() === scope.cwd?.toLowerCase())
            && (local === undefined || local === scope.local) && (!reviewer || reviewer === scope.reviewer);
          change.scope = matches ? scope : null;
        }
        this.threads.set(threadId, scope);
      }
    } else if (method === 'turn/started' && threadId) {
      const key = asString(asObject(params.turn)?.id);
      const starting = [...this.calls.values()].filter(call => call.method === 'turn/start' && call.threadId === threadId);
      if (key && starting.length === 1) this.observeTurnStarted(starting[0], threadId, key);
    } else if (['turn/completed', 'turn/aborted'].includes(method) && threadId) {
      const key = asString(asObject(params.turn)?.id) ?? turnId;
      if (key) this.endTurn(threadId, key);
    } else if (['thread/closed', 'thread/archived', 'thread/deleted'].includes(method) && threadId) {
      this.closeThread(threadId);
    } else if (method === 'serverRequest/resolved') {
      const requestId = asId(params.requestId);
      if (requestId !== undefined && this.pending.has(requestId)) this.finish(requestId);
    } else if ((method === 'item/started' || method === 'item/completed') && threadId && turnId) {
      const item = asObject(params.item);
      const itemId = asString(item?.id);
      const turn = this.turns.get(turnKey(threadId, turnId));
      if (turn && itemId) {
        turn.commands.delete(itemId);
        turn.changes.delete(itemId);
        if (method === 'item/started' && item?.type === 'fileChange' && Array.isArray(item.changes)) {
          turn.changes.set(itemId, item.changes);
        } else if (method === 'item/started' && item?.type === 'commandExecution') {
          const command = asString(item.command);
          const cwd = localPath(item.cwd);
          if (command && cwd) turn.commands.set(itemId, { command, cwd });
        }
      }
    }
    return undefined;
  }

  candidates(): Iterable<ChatApproval> {
    return this.pending.values();
  }

  claim(approval: ChatApproval): boolean {
    if (this.pending.get(approval.requestId) !== approval) return false;
    this.finish(approval.requestId);
    return true;
  }

  stopTracking(): void {
    this.tracking = false;
    this.pending.clear();
    this.threads.clear();
    this.settingsChanges.clear();
    this.turns.clear();
    this.calls.clear();
  }

  private updateScope(current: Scope, fields: JsonObject | undefined): Scope {
    const environments = fields?.environments;
    let local = current.local;
    let cwd = fields?.cwd != null ? localPath(fields.cwd) : current.cwd;
    if (environments != null) {
      const environment = Array.isArray(environments) && environments.length === 1 ? asObject(environments[0]) : undefined;
      local = environment?.environmentId === 'local';
      if (environment?.cwd != null) {
        const environmentCwd = localPath(environment.cwd);
        if (!cwd || !environmentCwd || cwd.toLowerCase() !== environmentCwd.toLowerCase()) cwd = undefined;
      }
    }
    const reviewer = fields?.approvalsReviewer != null ? asString(fields.approvalsReviewer) : current.reviewer;
    return { cwd, local, reviewer };
  }

  private observeResult(id: RequestId, result: JsonObject | undefined): void {
    const call = this.calls.get(id);
    this.calls.delete(id);
    if (!call) return;
    if (call.method === 'thread/settings/update' && call.threadId && call.settingsChange) {
      const change = call.settingsChange;
      const latest = this.settingsChanges.get(call.threadId) === change;
      if (!result) {
        change.scope = null;
        if (latest) {
          this.settingsChanges.delete(call.threadId);
          this.threads.delete(call.threadId);
        }
      } else if (change.scope === undefined && change.unchanged) {
        // App Server does not notify subscribers when a setting is unchanged.
        change.scope = change.unchanged;
        if (latest) this.threads.set(call.threadId, change.unchanged);
      }
      return;
    }
    if (!result) return;
    if (THREAD_OPEN.includes(call.method)) {
      const thread = asObject(result.thread);
      const threadId = asString(thread?.id);
      if (threadId) {
        const scope = this.updateScope({}, thread);
        this.threads.set(threadId, this.updateScope(scope, result));
      }
    } else if (call.method === 'turn/start' && call.threadId) {
      const turn = asObject(result.turn);
      const turnId = asString(turn?.id);
      if (turnId && turn?.status === 'inProgress') {
        this.observeTurnStarted(call, call.threadId, turnId);
        if (call.turnId === turnId && call.scope && this.threads.get(call.threadId) === call.previousScope) {
          this.threads.set(call.threadId, call.scope);
          if (this.settingsChanges.get(call.threadId) === call.settingsChange) this.settingsChanges.delete(call.threadId);
        }
      }
    }
  }

  private observeTurnStarted(call: ClientRequest, threadId: string, turnId: string): void {
    if (call.turnId !== undefined) return;
    call.turnId = turnId;
    const confirmed = call.previousScope ?? call.settingsChange?.scope;
    if (!confirmed) return;
    call.previousScope = confirmed;
    call.scope = this.updateScope(confirmed, call.params);
    this.startTurn(threadId, turnId, call.scope);
  }

  private startTurn(threadId: string, turnId: string, scope: Scope): void {
    const key = turnKey(threadId, turnId);
    if (this.turns.has(key)) return;
    const previous = this.hasAutoReview;
    this.turns.set(key, { scope, changes: new Map(), commands: new Map() });
    if (previous !== this.hasAutoReview) this.onReviewChanged(!previous);
  }

  private endTurn(threadId: string, turnId: string, resolved = true): void {
    const previous = this.hasAutoReview;
    this.turns.delete(turnKey(threadId, turnId));
    if (previous !== this.hasAutoReview) this.onReviewChanged(!previous);
    for (const [id, approval] of this.pending) {
      if (approval.threadId !== threadId || approval.turnId !== turnId) continue;
      // An IDE request can fail while its original approval card is still live.
      if (resolved) this.finish(id);
      else this.pending.delete(id);
    }
    for (const [id, call] of this.calls) {
      if (call.threadId === threadId && call.turnId === turnId) this.calls.delete(id);
    }
  }

  private endThreadTurns(threadId: string, resolved = true): void {
    for (const key of this.turns.keys()) {
      const [thread, turn] = JSON.parse(key) as [string, string];
      if (thread === threadId) this.endTurn(thread, turn, resolved);
    }
    for (const [id, call] of this.calls) {
      if (call.threadId === threadId && call.method === 'turn/start') this.calls.delete(id);
    }
  }

  private closeThread(threadId: string, resolved = true): void {
    this.endThreadTurns(threadId, resolved);
    this.threads.delete(threadId);
    this.settingsChanges.delete(threadId);
    for (const [id, call] of this.calls) {
      if (call.threadId === threadId) this.calls.delete(id);
    }
  }

  private finish(id: RequestId): void {
    this.pending.delete(id);
    this.answered.add(id);
  }

  private observeRequest(method: string, requestId: RequestId, params: JsonObject,
    threadId: string | undefined, turnId: string | undefined): ChatApproval | undefined {
    if (this.answered.has(requestId) || this.pending.has(requestId)) return undefined;
    const isMcp = method === 'mcpServer/elicitation/request';
    if (!isMcp && !method.endsWith('/requestApproval')) return undefined;
    const type: ChatSkip['kind'] = isMcp ? 'mcp'
      : method === 'item/fileChange/requestApproval' ? 'edit'
      : method === 'item/permissions/requestApproval' ? 'permissions'
      : method === 'item/commandExecution/requestApproval'
        ? params.networkApprovalContext != null ? 'network' : params.kind === 'writeStdin' ? 'input' : 'command'
        : 'unknown';
    const skip = (reasonCode: ChatSkipReason, tool?: string, cwd?: string) => {
      this.onSkipped(tool ? { kind: type, reasonCode, cwd, mcpTool: tool } : { kind: type, reasonCode });
      return undefined;
    };
    const turn = threadId && turnId ? this.turns.get(turnKey(threadId, turnId)) : undefined;
    if (!threadId || !turnId || !turn?.scope.cwd) return skip('turn_unverified');
    const { cwd, local, reviewer } = turn.scope;
    const verifiedLocal = local !== false && (params.environmentId != null
      ? params.environmentId === 'local'
      : (local ?? this.defaultLocal()));
    const mcp = isMcp && verifiedLocal ? mcpToolRequest(params) : undefined;
    const mcpTool = mcp?.tool && mcp.tool.server + '/' + mcp.tool.tool;
    const skipReason = reviewer !== 'user' ? 'reviewer_not_user'
      : !verifiedLocal ? 'nonlocal_environment' : mcp?.reasonCode;
    if (skipReason) return skip(skipReason, mcpTool, cwd);
    if (params.confirmationRequired === true || params.kind === 'humanCommand') return skip('requires_user_confirmation');
    const itemId = asString(params.itemId);
    let kind: ApprovalKind;
    let result: JsonObject = { decision: 'accept' };
    let content: JsonObject;
    const reason = asString(params.reason);
    if (mcp?.tool) {
      kind = 'mcp';
      result = { action: 'accept', content: null };
      content = { ...mcp.tool };
    } else if (!itemId) {
      return skip('unsupported_request');
    } else if (method === 'item/commandExecution/requestApproval') {
      if (!compatibleFields(params, COMMAND_APPROVAL_FIELDS)) return skip('unsupported_request');
      const started = turn.commands.get(itemId);
      const commandKind = params.kind ?? (started && 'command');
      if (commandKind !== 'command' && commandKind !== 'writeStdin') return skip('unsupported_request');
      if (!Array.isArray(params.availableDecisions) || !params.availableDecisions.includes('accept')) {
        return skip('missing_single_accept');
      }
      if (params.networkApprovalContext != null) {
        const network = asObject(params.networkApprovalContext);
        if (commandKind !== 'command' || !asString(network?.host) || !asString(network?.protocol)) return skip('unsupported_request');
        kind = 'network';
        content = { reason, host: network?.host, protocol: network?.protocol };
      } else {
        const fallback = commandKind === 'command' ? started : undefined;
        const command = asString(params.command ?? fallback?.command);
        const actionCwd = localPath(params.cwd ?? fallback?.cwd);
        if (!command || !actionCwd) return skip('unsupported_request');
        if (fallback && (params.kind == null || params.command == null || params.cwd == null)
          && (command !== fallback.command || actionCwd.toLowerCase() !== fallback.cwd.toLowerCase())) return skip('unsupported_request');
        kind = commandKind === 'command' ? 'command' : 'input';
        content = { reason, command, cwd: actionCwd, additionalPermissions: params.additionalPermissions };
      }
    } else if (method === 'item/fileChange/requestApproval') {
      if (!compatibleFields(params, FILE_APPROVAL_FIELDS)) return skip('unsupported_request');
      kind = 'edit';
      content = { reason, changes: turn.changes.get(itemId) };
    } else if (method === 'item/permissions/requestApproval') {
      if (!compatibleFields(params, PERMISSIONS_APPROVAL_FIELDS)) return skip('unsupported_request');
      const permissions = requestedPermissions(params.permissions);
      if (!permissions || !localPath(params.cwd)) return skip('unsupported_permissions');
      kind = 'permissions';
      result = { permissions, scope: 'turn' };
      content = { reason, permissions };
    } else {
      return skip('unsupported_request');
    }
    const approval = { requestId, threadId, turnId, cwd, kind, content: JSON.stringify(content), result,
      mcpTool, mcpPresetEligible: mcp?.presetEligible };
    this.pending.set(requestId, approval);
    return approval;
  }
}
