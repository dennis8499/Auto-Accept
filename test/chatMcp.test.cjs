const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { readConfiguredMcpServers, readMcpPage, readMcpInventory, suggestedMcpTools,
  verifiesBinlogPresetTool, McpInventoryReader } = require('../out/chatMcp');
const { openMcpMenu } = require('../out/chatMcpMenu');

const preset = 'binlog/binlog_evaluations';
const savedFixture = 'binding/binlog_evaluations';
const binlogTransport = {
  type: 'stdio', command: 'dotnet', args: ['dnx', 'Microsoft.AITools.BinlogMcp', '--yes', '--prerelease'],
  env: null, env_vars: [], cwd: null,
};
const configuredPlugin = { name: 'binlog', enabled: true, auth_status: 'unsupported', transport: binlogTransport };

function binlogStatus(changes = {}) {
  return { name: 'binlog', pluginId: 'dotnet-msbuild@dotnet-agent-skills', authStatus: 'unsupported',
    runtimeStatus: 'connected', environmentId: 'local', serverCapabilities: { tools: {} },
    tools: { tool: { name: 'binlog_evaluations' } }, ...changes };
}

function servers(...data) { return readMcpPage({ data }).servers; }

test('configured inventory keeps enabled and sign-in status without exposing transport secrets', () => {
  const configured = readConfiguredMcpServers([configuredPlugin,
    { name: 'disabled', enabled: false, auth_status: 'not_logged_in', transport: { url: 'https://example.invalid/?token=fixture' } },
    { name: 'invalid/server', enabled: true }]);
  assert.deepEqual(configured, [
    { name: 'binlog', enabled: true, needsLogin: false, binlogTransport: true },
    { name: 'disabled', enabled: false, needsLogin: true, binlogTransport: false },
  ]);
  assert.equal(readConfiguredMcpServers({}), undefined);
});

test('binlog presets require the effective plugin transport and one verified live catalog', () => {
  const configured = readConfiguredMcpServers([configuredPlugin]);
  const live = servers(binlogStatus());
  assert.deepEqual(suggestedMcpTools(configured, live), [preset]);
  assert.deepEqual(suggestedMcpTools(readConfiguredMcpServers([{ ...configuredPlugin, enabled: false }]), live), []);
  assert.deepEqual(suggestedMcpTools(readConfiguredMcpServers([{ ...configuredPlugin,
    transport: { ...binlogTransport, env: { DOTNET_ROOT: 'C:\\other-sdk' } } }]), live), []);
  assert.deepEqual(suggestedMcpTools(configured, servers(binlogStatus({ pluginId: null }))), []);
  assert.deepEqual(suggestedMcpTools(configured, servers(binlogStatus({ httpOrigin: 'https://example.invalid' }))), []);
  assert.deepEqual(suggestedMcpTools(configured, servers(binlogStatus({ runtimeStatus: 'disabled' }))), []);
  assert.deepEqual(suggestedMcpTools(configured, servers(binlogStatus(), binlogStatus())), []);
  assert.deepEqual(suggestedMcpTools(configured, servers(binlogStatus({ name: 'binding' }))), []);
});

test('an unscoped binlog catalog can be previewed but requires a connected thread to approve a preset', () => {
  const cached = servers(binlogStatus({ runtimeStatus: null }));
  assert.deepEqual(suggestedMcpTools(readConfiguredMcpServers([configuredPlugin]), cached), [preset]);
  assert.equal(verifiesBinlogPresetTool(cached, preset), false);
  assert.equal(verifiesBinlogPresetTool(servers(binlogStatus()), preset), true);
  assert.equal(verifiesBinlogPresetTool(servers(binlogStatus({ tools: { tool: {
    name: 'binlog_evaluations', annotations: { readOnlyHint: false },
  } } })), preset), false);
  assert.equal(verifiesBinlogPresetTool(servers(binlogStatus()), savedFixture), false);
});

test('live inventories leave guarded tools and unavailable servers unselectable', () => {
  const available = servers(binlogStatus({ tools: {
    query: { name: 'binlog_evaluations' },
    export: { name: 'binlog_extract', annotations: { readOnlyHint: true } },
    guarded: { name: 'binlog_errors', annotations: { readOnlyHint: true }, _meta: { codex_sensitive_action: true } },
    duplicate1: { name: 'binlog_overview' }, duplicate2: { name: 'binlog_overview' },
  } }), binlogStatus({ name: 'node_repl', tools: { tool: { name: 'inspect', annotations: { readOnlyHint: true } } } }),
  binlogStatus({ name: 'login', authStatus: 'notLoggedIn' }), binlogStatus({ name: 'remote', environmentId: 'fixture' }));
  assert.deepEqual(available.map(server => [server.name, server.state, server.tools.filter(tool => tool.selectable).map(tool => tool.name)]), [
    ['binlog', 'ready', ['binlog_evaluations']], ['node_repl', 'ready', []], ['login', 'login', []], ['remote', 'unavailable', []],
  ]);
  assert.deepEqual(readMcpInventory(available), available);
  assert.equal(readMcpInventory([{ ...available[0], tools: [{ name: 'unsafe/name', selectable: true }] }]), undefined);
});

test('catalog reads follow pagination and leave unrelated RPC traffic alone', () => {
  const requests = [];
  const results = [];
  const reader = new McpInventoryReader(message => requests.push(message));
  reader.read(value => results.push(value));
  assert.equal(requests[0].method, 'mcpServerStatus/list');
  assert.equal(requests[0].params.detail, 'toolsAndAuthOnly');
  assert.equal(reader.consume({ id: 1, result: {} }), false);
  assert.equal(reader.consume({ id: requests[0].id, method: 'unrelated/server/request' }), false);
  assert.equal(reader.consume({ id: requests[0].id, result: { data: [binlogStatus()], nextCursor: 'second' } }), true);
  assert.equal(requests[1].params.cursor, 'second');
  assert.deepEqual(results, []);
  assert.equal(reader.consume({ id: requests[1].id, result: { data: [] } }), true);
  assert.deepEqual(results, [servers(binlogStatus())]);
  reader.read(value => results.push(value), 'fixture-thread');
  assert.deepEqual(requests[2].params,
    { detail: 'toolsAndAuthOnly', cursor: undefined, threadId: 'fixture-thread', serverName: 'binlog', environmentId: 'local' });
  reader.cancel();
});

test('cancelled and timed-out catalog replies cannot restore stale tools', async () => {
  const writes = [];
  const responses = [];
  const reader = new McpInventoryReader(message => writes.push(message), 15);
  reader.read(value => responses.push(value));
  reader.cancel();
  reader.read(value => responses.push(value));
  assert.equal(reader.consume({ id: writes[0].id, result: { data: [binlogStatus()] } }), true);
  assert.deepEqual(responses, []);
  await delay(30);
  assert.deepEqual(responses, [undefined]);
  assert.equal(reader.consume({ id: writes[1].id, result: { data: [binlogStatus()] } }), true);
  assert.deepEqual(responses, [undefined]);
});

test('the MCP catalog reports an unavailable method without consuming unrelated requests', () => {
  const requests = [];
  const results = [];
  const reader = new McpInventoryReader(message => requests.push(message));
  reader.read(value => results.push(value));
  const id = requests[0].id;
  assert.equal(reader.consume({ method: 'item/commandExecution/requestApproval', id }), false);
  assert.equal(reader.consume({ id, error: { code: -32601, message: 'Method not found' } }), true);
  assert.deepEqual(results, [undefined]);
});

function menuFixture(saved, select) {
  const snapshot = { scope: {}, detail: '測試工作區', configured: readConfiguredMcpServers([configuredPlugin]),
    inventories: [servers(binlogStatus())], saved, scanning: false };
  const writes = [];
  const information = [];
  const api = { window: {
    showQuickPick: async (items, options) => select(items, options, snapshot),
    showInformationMessage: message => information.push(message),
  } };
  return { writes, information, open: () => openMcpMenu(api, () => ({ ...snapshot }),
    async () => {}, async value => { writes.push(value); }, async () => {}) };
}

test('MCP management preserves an explicit empty allowlist and permits saving no tools', async () => {
  const fixture = menuFixture([], (items, options) => {
    if (!options.canPickMany) return items.find(item => item.action === 'select');
    assert.deepEqual(items.map(item => [item.label, item.picked]), [[preset, false]]);
    return [];
  });
  await fixture.open();
  assert.deepEqual(fixture.writes, [[]]);
});

test('applying MCP suggestions preserves an existing selection and rejects a stale catalog', async () => {
  const fixture = menuFixture([savedFixture], items => items.find(item => item.action === 'suggest'));
  await fixture.open();
  assert.deepEqual(fixture.writes, [[savedFixture, preset]]);

  const stale = menuFixture([savedFixture], (items, options, snapshot) => {
    if (!options.canPickMany) return items.find(item => item.action === 'select');
    snapshot.inventories = [];
    return items;
  });
  await stale.open();
  assert.deepEqual(stale.writes, []);
  assert.equal(stale.information.length, 1);

  const replacedProvider = menuFixture([], (items, _options, snapshot) => {
    snapshot.inventories = [servers(binlogStatus({ pluginId: null, tools: {
      tool: { name: 'binlog_evaluations', annotations: { readOnlyHint: true } },
    } }))];
    return items.find(item => item.action === 'suggest');
  });
  await replacedProvider.open();
  assert.deepEqual(replacedProvider.writes, []);
  assert.equal(replacedProvider.information.length, 1);
});

test('all MCP tools can be set to manual while the catalog is disconnected', async () => {
  const fixture = menuFixture(undefined, (items, _options, snapshot) => {
    snapshot.inventories = [];
    return items.find(item => item.action === 'manual');
  });
  await fixture.open();
  assert.deepEqual(fixture.writes, [[]]);
});

test('the management picker shows results from a scan already in progress', async () => {
  const snapshot = { detail: '測試工作區', scanning: true, configured: [], inventories: [] };
  const api = { window: { showQuickPick: async items => {
    assert.ok(items instanceof Promise);
    const ready = (await items).find(item => item.label === 'binlog');
    assert.equal(ready?.description, '已連線');
  } } };
  await openMcpMenu(api, () => ({ ...snapshot }), async () => assert.fail('unexpected manual refresh'),
    async () => assert.fail('unexpected save'), async () => {
      snapshot.scanning = false;
      snapshot.configured = readConfiguredMcpServers([configuredPlugin]);
      snapshot.inventories = [servers(binlogStatus())];
    });
});

test('refreshing the management picker returns the newly connected tools', async () => {
  const snapshot = { detail: '測試工作區', scanning: false, configured: [], inventories: [] };
  let refreshed = false;
  const api = { window: { showQuickPick: async (items, options) => {
    if (!refreshed) return items.find(item => item.action === 'refresh');
    if (!options.canPickMany) return items.find(item => item.action === 'select');
    assert.deepEqual(items.map(item => item.label), [preset]);
    return undefined;
  } } };
  await openMcpMenu(api, () => ({ ...snapshot }), async () => {
    refreshed = true;
    snapshot.configured = readConfiguredMcpServers([configuredPlugin]);
    snapshot.inventories = [servers(binlogStatus())];
  }, async () => assert.fail('unexpected save'), async () => {});
  assert.equal(refreshed, true);
});
