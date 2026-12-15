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

export const CHAT_SKIP_REASONS = {
  turn_unverified: '無法驗證核准所屬的回合或工作目錄。',
  nonlocal_environment: '無法確認這筆請求在本機環境執行。',
  unsupported_request: '無法辨識核准格式，請在 Codex 側邊欄處理。',
  missing_single_accept: '指令沒有提供可確認的單次同意選項。',
  unsupported_permissions: '無法確認要求的權限範圍。',
  audit_too_large: '操作內容超出核准紀錄大小限制。',
  workspace_unverified: '無法確認這筆請求屬於此視窗的工作區。',
} as const;

export type ChatSkipReason = keyof typeof CHAT_SKIP_REASONS;

export const CHAT_SKIP_DETAILS = ['missing_params', 'unsupported_method', 'invalid_command_kind',
  'invalid_network_context'] as const;
export type ChatSkipDetail = typeof CHAT_SKIP_DETAILS[number];

export interface ChatSkip {
  kind: ApprovalKind | 'unknown';
  reasonCode: ChatSkipReason;
  detailCode?: ChatSkipDetail;
}

export type ChatSkipDiagnostic = ChatSkip;

export function isChatSkipReason(value: unknown): value is ChatSkipReason {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(CHAT_SKIP_REASONS, value);
}

export function isChatSkipDetail(value: unknown): value is ChatSkipDetail {
  return typeof value === 'string' && (CHAT_SKIP_DETAILS as readonly string[]).includes(value);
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
  stableScope?: Scope;
  previousScope?: Scope;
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
        previousScope: pendingSettings
          ? pendingSettings.scope === undefined ? pendingSettings.stableScope : pendingSettings.scope ?? undefined
          : this.threads.get(threadId) });
    } else if (THREAD_OPEN.includes(method)) {
      this.calls.set(id, { method });
    } else if (method === 'thread/settings/update' && threadId) {
      // The confirmation can arrive after the IDE submits its next turn.
      const current = pendingSettings
        ? pendingSettings.scope === undefined ? pendingSettings.stableScope : pendingSettings.scope ?? undefined
        : this.threads.get(threadId);
      const expected = this.updateScope({}, params);
      const reviewerOnly = Object.keys(params ?? {}).every(key => key === 'threadId' || key === 'approvalsReviewer');
      const sameReviewer = current && expected.reviewer === current.reviewer && expected.reviewer !== undefined
        && reviewerOnly;
      // A reviewer-only change cannot alter the confirmed working directory or environment.
      const stableScope = current && reviewerOnly ? { ...current, reviewer: sameReviewer ? current.reviewer : undefined } : undefined;
      const settingsChange: SettingsChange = { expected, unchanged: sameReviewer ? current : undefined,
        stableScope, previousScope: reviewerOnly ? current : undefined };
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
        this.onSkipped({ kind: 'unknown', reasonCode: 'unsupported_request', detailCode: 'missing_params' });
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
        const change = this.settingsChanges.get(threadId);
        const scope = this.updateScope(change?.stableScope ?? {}, settings);
        if (change) {
          const { cwd, local, reviewer } = change.expected;
          const matches = (!cwd || cwd.toLowerCase() === scope.cwd?.toLowerCase())
            && (local === undefined || local === scope.local)
            && (change.stableScope
              ? change.stableScope.cwd?.toLowerCase() === scope.cwd?.toLowerCase() && change.stableScope.local === scope.local
              : !reviewer || reviewer === scope.reviewer);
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
          if (change.previousScope) this.threads.set(call.threadId, change.previousScope);
          else this.threads.delete(call.threadId);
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
    const confirmed = call.settingsChange?.scope === null ? undefined
      : call.settingsChange?.scope ?? call.previousScope;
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
    if (!method.endsWith('/requestApproval')) return undefined;
    const type: ChatSkip['kind'] = method === 'item/fileChange/requestApproval' ? 'edit'
      : method === 'item/permissions/requestApproval' ? 'permissions'
      : method === 'item/commandExecution/requestApproval'
        ? params.kind === 'writeStdin' ? 'input' : params.networkApprovalContext != null ? 'network' : 'command'
        : 'unknown';
    const skip = (reasonCode: ChatSkipReason, detailCode?: ChatSkipDetail) => {
      this.onSkipped(detailCode ? { kind: type, reasonCode, detailCode } : { kind: type, reasonCode });
      return undefined;
    };
    const turn = threadId && turnId ? this.turns.get(turnKey(threadId, turnId)) : undefined;
    if (!threadId || !turnId || !turn?.scope.cwd) return skip('turn_unverified');
    const { cwd, local } = turn.scope;
    const verifiedLocal = local !== false && (params.environmentId != null
      ? params.environmentId === 'local'
      : (local ?? this.defaultLocal()));
    if (!verifiedLocal) return skip('nonlocal_environment');
    const itemId = asString(params.itemId);
    let kind: ApprovalKind;
    let result: JsonObject = { decision: 'accept' };
    let content: JsonObject;
    const reason = asString(params.reason);
    if (method === 'item/commandExecution/requestApproval') {
      const started = itemId ? turn.commands.get(itemId) : undefined;
      const commandKind = params.kind ?? 'command';
      // The method identifies a command execution approval; future string kinds
      // need not change its one-time decision or the verified workspace scope.
      if (typeof commandKind !== 'string' || !commandKind.trim()) return skip('unsupported_request', 'invalid_command_kind');
      // The CLI's legacy default includes the one-time accept when this field is absent.
      if (params.availableDecisions != null &&
        (!Array.isArray(params.availableDecisions) || !params.availableDecisions.includes('accept'))) {
        return skip('missing_single_accept');
      }
      if (params.networkApprovalContext != null && commandKind !== 'writeStdin') {
        const network = asObject(params.networkApprovalContext);
        if (!network) return skip('unsupported_request', 'invalid_network_context');
        kind = 'network';
        content = { reason, host: network.host, protocol: network.protocol };
      } else {
        const fallback = commandKind !== 'writeStdin' ? started : undefined;
        const suppliedCommand = asString(params.command);
        const suppliedCwd = asString(params.cwd);
        const matchesFallback = fallback && (params.command == null || suppliedCommand === fallback.command)
          && (params.cwd == null || localPath(suppliedCwd)?.toLowerCase() === fallback.cwd.toLowerCase());
        const command = suppliedCommand ?? (params.command == null && matchesFallback ? fallback.command : undefined);
        const actionCwd = suppliedCwd ?? (params.cwd == null && matchesFallback ? fallback.cwd : undefined);
        kind = commandKind === 'writeStdin' ? 'input' : 'command';
        content = { reason, command, cwd: actionCwd, additionalPermissions: params.additionalPermissions };
      }
    } else if (method === 'item/fileChange/requestApproval') {
      kind = 'edit';
      content = { reason, changes: itemId ? turn.changes.get(itemId) : undefined };
    } else if (method === 'item/permissions/requestApproval') {
      const permissions = asObject(params.permissions);
      if (!permissions || !Object.values(permissions).some(value => value != null)) return skip('unsupported_permissions');
      kind = 'permissions';
      result = { permissions, scope: 'turn' };
      content = { reason, permissions };
    } else {
      return skip('unsupported_request', 'unsupported_method');
    }
    const approval = { requestId, threadId, turnId, cwd, kind, content: JSON.stringify(content), result };
    this.pending.set(requestId, approval);
    return approval;
  }
}
