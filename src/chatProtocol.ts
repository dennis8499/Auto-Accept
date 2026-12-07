import { win32 } from 'node:path';
import type { ApprovalKind } from './approvalPrompt';

export const LEGACY_IDE_VERSION = '26.1123.101703';
export const CURRENT_IDE_VERSION = '26.1201.41126';
const APP_SERVER_VERSIONS = new Map([
  [LEGACY_IDE_VERSION, '0.173.0-alpha.4.1'],
  [CURRENT_IDE_VERSION, '0.174.0-alpha.17'],
]);

export function chatVersions(ide: unknown): { ide: string; appServer: string } | undefined {
  if (typeof ide !== 'string') return undefined;
  const appServer = APP_SERVER_VERSIONS.get(ide);
  return appServer ? { ide, appServer } : undefined;
}

export type JsonObject = Record<string, unknown>;
export type RequestId = string | number;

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

function knownFields(object: JsonObject, fields: string[]): boolean {
  return Object.keys(object).every(key => fields.includes(key));
}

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

function mcpToolRequest(params: JsonObject): { server: string; tool: string } | undefined {
  const meta = asObject(params._meta);
  if (params.mode !== 'form' || meta?.codex_approval_kind !== 'mcp_tool_call') return undefined;
  const guardFlags = [meta.codex_requires_user_input, meta.codex_sensitive_action, meta.codex_strict_auto_review,
    asObject(meta.tool_annotations)?.destructiveHint];
  if (guardFlags.some(flag => flag != null && flag !== false)
    || (meta.approvals_reviewer != null && meta.approvals_reviewer !== 'user')
    || (meta.tool_annotations != null && !asObject(meta.tool_annotations))) return undefined;
  const schema = asObject(params.requestedSchema);
  const properties = asObject(schema?.properties);
  if (schema?.type !== 'object' || !properties || Object.keys(properties).length
    || !knownFields(schema, ['type', 'properties', 'required', 'additionalProperties'])
    || (schema.required != null && (!Array.isArray(schema.required) || schema.required.length !== 0))
    || (schema.additionalProperties != null && schema.additionalProperties !== false)) return undefined;
  const server = asString(params.serverName);
  const tool = asString(meta.tool_name);
  const name = /^[\w.-]+$/;
  return server && tool && name.test(server) && name.test(tool) ? { server, tool } : undefined;
}

interface Scope {
  cwd?: string;
  local?: boolean;
  reviewer?: string;
}

interface Turn {
  scope: Scope;
  changes: Map<string, unknown[]>;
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

  constructor(private readonly defaultLocal: () => boolean) {}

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
    if (!params) return undefined;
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
    } else if (method === 'item/started' && threadId && turnId) {
      const item = asObject(params.item);
      const itemId = asString(item?.id);
      if (item?.type === 'fileChange' && itemId && Array.isArray(item.changes)) {
        this.turns.get(turnKey(threadId, turnId))?.changes.set(itemId, item.changes);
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
    if (!this.turns.has(key)) this.turns.set(key, { scope, changes: new Map() });
  }

  private endTurn(threadId: string, turnId: string, resolved = true): void {
    this.turns.delete(turnKey(threadId, turnId));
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
    if (!threadId || !turnId || this.answered.has(requestId) || this.pending.has(requestId)) return undefined;
    const turn = this.turns.get(turnKey(threadId, turnId));
    const cwd = turn?.scope.cwd;
    if (!cwd || turn?.scope.reviewer !== 'user' || turn.scope.local === false) return undefined;
    if (params.environmentId != null ? params.environmentId !== 'local' : !(turn.scope.local ?? this.defaultLocal())) {
      return undefined;
    }
    const itemId = asString(params.itemId);
    let kind: ApprovalKind;
    let result: JsonObject = { decision: 'accept' };
    let content: JsonObject;
    let mcpTool: string | undefined;
    const reason = asString(params.reason);
    if (method === 'mcpServer/elicitation/request') {
      const tool = mcpToolRequest(params);
      if (!tool) return undefined;
      kind = 'mcp';
      mcpTool = tool.server + '/' + tool.tool;
      result = { action: 'accept', content: null };
      content = tool;
    } else if (!itemId) {
      return undefined;
    } else if (method === 'item/commandExecution/requestApproval') {
      if (params.kind !== 'command' && params.kind !== 'writeStdin') return undefined;
      if (!Array.isArray(params.availableDecisions) || !params.availableDecisions.includes('accept')) return undefined;
      if (params.networkApprovalContext != null) {
        const network = asObject(params.networkApprovalContext);
        if (params.kind !== 'command' || !asString(network?.host) || !asString(network?.protocol)) return undefined;
        kind = 'network';
        content = { reason, host: network?.host, protocol: network?.protocol };
      } else {
        const command = asString(params.command);
        const actionCwd = localPath(params.cwd);
        if (!command || !actionCwd) return undefined;
        kind = params.kind === 'command' ? 'command' : 'input';
        content = { reason, command, cwd: actionCwd, additionalPermissions: params.additionalPermissions };
      }
    } else if (method === 'item/fileChange/requestApproval') {
      kind = 'edit';
      content = { reason, changes: turn.changes.get(itemId) };
    } else if (method === 'item/permissions/requestApproval') {
      const permissions = requestedPermissions(params.permissions);
      if (!permissions || !localPath(params.cwd)) return undefined;
      kind = 'permissions';
      result = { permissions, scope: 'turn' };
      content = { reason, permissions };
    } else {
      return undefined;
    }
    const approval = { requestId, threadId, turnId, cwd, kind, content: JSON.stringify(content), result, mcpTool };
    this.pending.set(requestId, approval);
    return approval;
  }
}
