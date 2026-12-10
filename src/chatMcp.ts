import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { MAX_FRAME_BYTES } from './chatIpc';
import { asObject, isMcpToolKey, JsonObject } from './chatProtocol';

const BINLOG_PLUGIN = 'dotnet-msbuild@dotnet-agent-skills';
const BINLOG_ARGS = ['dnx', 'Microsoft.AITools.BinlogMcp', '--yes', '--prerelease'];
const BINLOG_QUERIES = [
  'binlog_overview', 'binlog_errors', 'binlog_warnings', 'binlog_evaluations',
  'binlog_projects', 'binlog_properties', 'binlog_diagnose',
];
const MANUAL_SERVERS = new Set(['node_repl', 'cua_repl', 'rea', 'codex_app', 'browser']);
const INVENTORY_TIMEOUT = 30_000;

export interface ConfiguredMcpServer {
  name: string;
  enabled: boolean;
  needsLogin: boolean;
  binlogTransport: boolean;
}

type McpServerState = 'ready' | 'pending' | 'login' | 'disabled' | 'unavailable';
const SERVER_STATES: readonly McpServerState[] = ['ready', 'pending', 'login', 'disabled', 'unavailable'];

export interface McpToolInfo {
  name: string;
  selectable: boolean;
}

export interface McpServerInventory {
  name: string;
  state: McpServerState;
  binlogPlugin: boolean;
  runtimeConnected: boolean;
  tools: McpToolInfo[];
}

function mcpName(value: unknown): value is string {
  return typeof value === 'string' && isMcpToolKey(value + '/tool');
}

function needsLogin(value: unknown): boolean {
  return value === 'notLoggedIn' || value === 'not_logged_in';
}

export function readConfiguredMcpServers(value: unknown): ConfiguredMcpServer[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result: ConfiguredMcpServer[] = [];
  for (const entry of value) {
    const row = asObject(entry);
    if (!row || !mcpName(row.name) || typeof row.enabled !== 'boolean') continue;
    const transport = asObject(row.transport);
    const args = transport?.args;
    const env = asObject(transport?.env);
    const binlogTransport = row.name === 'binlog' && transport?.type === 'stdio' && transport.command === 'dotnet'
      && Array.isArray(args) && args.length === BINLOG_ARGS.length
      && BINLOG_ARGS.every((arg, index) => args[index] === arg)
      && (transport.env == null || (env !== undefined && Object.keys(env).length === 0))
      && (transport.env_vars == null || (Array.isArray(transport.env_vars) && transport.env_vars.length === 0))
      && transport.cwd == null;
    result.push({ name: row.name, enabled: row.enabled, needsLogin: needsLogin(row.auth_status), binlogTransport });
  }
  return result;
}

export function scanConfiguredMcp(executable: string, cwd: string, signal: AbortSignal): Promise<ConfiguredMcpServer[] | undefined> {
  return new Promise(resolve => {
    try {
      execFile(executable, ['mcp', 'list', '--json'], {
        cwd, signal, windowsHide: true, timeout: 10_000, maxBuffer: MAX_FRAME_BYTES, encoding: 'utf8',
      }, (error, stdout) => {
        if (error) return resolve(undefined);
        try { resolve(readConfiguredMcpServers(JSON.parse(stdout))); }
        catch { resolve(undefined); }
      });
    } catch { resolve(undefined); }
  });
}

function readLiveServer(value: unknown): McpServerInventory | undefined {
  const row = asObject(value);
  if (!row || !mcpName(row.name)) return undefined;
  const tools = asObject(row.tools);
  const runtime = row.runtimeStatus;
  const connected = runtime === 'connected' || (runtime == null && asObject(row.serverCapabilities) !== undefined);
  const remote = row.environmentId != null && row.environmentId !== 'local';
  let state: McpServerState;
  if (runtime === 'disabled') state = 'disabled';
  else if (needsLogin(row.authStatus) || runtime === 'authenticationRequired') state = 'login';
  else if (row.toolsError != null || runtime === 'failed' || runtime === 'cancelled' || remote) state = 'unavailable';
  else if (tools && (connected || (runtime === undefined && Object.keys(tools).length > 0))) state = 'ready';
  else state = 'pending';

  const binlogPlugin = state === 'ready' && connected && row.name === 'binlog'
    && row.pluginId === BINLOG_PLUGIN && row.httpOrigin == null;
  const entries = new Map<string, McpToolInfo>();
  for (const entry of Object.values(tools ?? {})) {
    const tool = asObject(entry);
    if (!tool || !mcpName(tool.name)) continue;
    const annotations = asObject(tool.annotations);
    const meta = asObject(tool._meta);
    const requiresManual = (tool.annotations != null && !annotations) || (tool._meta != null && !meta)
      || [annotations?.destructiveHint, meta?.codex_requires_user_input,
        meta?.codex_sensitive_action, meta?.codex_strict_auto_review].some(flag => flag != null && flag !== false);
    const knownQuery = binlogPlugin && BINLOG_QUERIES.includes(tool.name);
    const knownOperation = row.name === 'binlog' && ['binlog_extract', 'stop', 'stop_instance'].includes(tool.name);
    const selectable = !entries.has(tool.name) && state === 'ready' && !requiresManual && !knownOperation
      && !MANUAL_SERVERS.has(row.name.toLowerCase())
      && (annotations?.readOnlyHint === true || (knownQuery && annotations?.readOnlyHint == null));
    entries.set(tool.name, { name: tool.name, selectable });
  }
  return { name: row.name, state, binlogPlugin, runtimeConnected: runtime === 'connected', tools: [...entries.values()] };
}

export function readMcpPage(value: unknown): { servers: McpServerInventory[]; cursor?: string } | undefined {
  const page = asObject(value);
  if (!Array.isArray(page?.data)) return undefined;
  const cursor = page.nextCursor;
  if (cursor != null && typeof cursor !== 'string') return undefined;
  return { servers: page.data.flatMap(entry => readLiveServer(entry) ?? []), cursor: cursor || undefined };
}

export function readMcpInventory(value: unknown): McpServerInventory[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const servers: McpServerInventory[] = [];
  for (const entry of value) {
    const server = asObject(entry);
    if (!server || !mcpName(server.name) || !SERVER_STATES.includes(server.state as McpServerState)
      || typeof server.binlogPlugin !== 'boolean' || typeof server.runtimeConnected !== 'boolean' || !Array.isArray(server.tools)) return undefined;
    const tools: McpToolInfo[] = [];
    for (const entry of server.tools) {
      const tool = asObject(entry);
      if (!tool || !mcpName(tool.name) || typeof tool.selectable !== 'boolean') return undefined;
      tools.push({ name: tool.name, selectable: tool.selectable });
    }
    servers.push({ name: server.name, state: server.state as McpServerState,
      binlogPlugin: server.binlogPlugin, runtimeConnected: server.runtimeConnected, tools });
  }
  return servers;
}

export function configuredBinlogPreset(configured: readonly ConfiguredMcpServer[]): boolean {
  const candidates = configured.filter(server => server.name === 'binlog');
  return candidates.length === 1 && candidates[0].enabled && !candidates[0].needsLogin && candidates[0].binlogTransport;
}

function binlogInventory(available: readonly McpServerInventory[]): McpServerInventory | undefined {
  const servers = available.filter(server => server.name === 'binlog');
  if (servers.length === 1 && servers[0].state === 'ready' && servers[0].binlogPlugin) return servers[0];
  return undefined;
}

export function isBinlogPresetTool(key: string): boolean {
  return key.startsWith('binlog/') && BINLOG_QUERIES.includes(key.slice('binlog/'.length));
}

export function verifiesBinlogPresetTool(available: readonly McpServerInventory[], key: string): boolean {
  const server = binlogInventory(available);
  return !!server?.runtimeConnected && isBinlogPresetTool(key)
    && server.tools.some(tool => key === 'binlog/' + tool.name && tool.selectable);
}

export function suggestedMcpTools(configured: readonly ConfiguredMcpServer[], available: readonly McpServerInventory[]): string[] {
  const server = configuredBinlogPreset(configured) ? binlogInventory(available) : undefined;
  if (!server) return [];
  return BINLOG_QUERIES.filter(name => server.tools.some(tool => tool.name === name && tool.selectable))
    .map(name => 'binlog/' + name);
}

interface PendingInventory {
  id: string;
  timer: ReturnType<typeof setTimeout>;
  servers: McpServerInventory[];
  cursors: Set<string>;
  threadId?: string;
  complete: (servers?: McpServerInventory[]) => void;
}

/** Owns only the read-only catalog requests sent by this relay. */
export class McpInventoryReader {
  private readonly prefix = 'codex-auto-accept-mcp-' + randomUUID() + '-';
  private sequence = 0;
  private pending?: PendingInventory;

  constructor(private readonly write: (message: JsonObject) => void, private readonly timeout = INVENTORY_TIMEOUT) {}

  get busy(): boolean { return this.pending !== undefined; }

  read(complete: (servers?: McpServerInventory[]) => void, threadId?: string): void {
    this.cancel();
    const timer = setTimeout(() => this.finish(), this.timeout);
    timer.unref();
    this.pending = { id: '', timer, servers: [], cursors: new Set(), threadId, complete };
    this.requestPage(this.pending);
  }

  consume(message: JsonObject): boolean {
    const id = message.id;
    if (message.method !== undefined || typeof id !== 'string' || !id.startsWith(this.prefix)) return false;
    const sequence = Number(id.slice(this.prefix.length));
    if (!Number.isSafeInteger(sequence) || sequence < 1 || sequence > this.sequence || id !== this.prefix + sequence) return false;
    const pending = this.pending;
    if (!pending || pending.id !== id) return true;
    const page = message.error != null ? undefined : readMcpPage(message.result);
    if (!page) this.finish();
    else {
      pending.servers.push(...page.servers);
      if (!page.cursor) this.finish(pending.servers);
      else if (pending.cursors.size >= 32 || pending.cursors.has(page.cursor)) this.finish();
      else {
        pending.cursors.add(page.cursor);
        this.requestPage(pending, page.cursor);
      }
    }
    return true;
  }

  cancel(): void {
    clearTimeout(this.pending?.timer);
    this.pending = undefined;
  }

  private requestPage(pending: PendingInventory, cursor?: string): void {
    pending.id = this.prefix + ++this.sequence;
    const scope = pending.threadId === undefined ? {} : {
      threadId: pending.threadId, serverName: 'binlog', environmentId: 'local',
    };
    this.write({ id: pending.id, method: 'mcpServerStatus/list', params: { detail: 'toolsAndAuthOnly', cursor, ...scope } });
  }

  private finish(servers?: McpServerInventory[]): void {
    const pending = this.pending;
    this.cancel();
    pending?.complete(servers);
  }
}
