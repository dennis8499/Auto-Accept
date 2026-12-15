const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createConnection } = require('node:net');
const { Readable, Writable } = require('node:stream');
const { setTimeout: delay } = require('node:timers/promises');
const { ChatApprovals, chatInitializeRequest, chatInitializeResult } = require('../out/chatProtocol');
const { ChatHost, workspaceContains } = require('../out/chatHost');
const { ChatPeer, authenticateChatPeer, chatPipe, MAX_FRAME_BYTES } = require('../out/chatIpc');
const { openMcpMenu } = require('../out/chatMcpMenu');
const { RelayApprovals, forwardLines } = require('../out/chatRelay');

const cwd = 'C:\\fixture\\專案';
const threadId = 'thread-1';
const turnId = 'turn-1';
const commandMethod = 'item/commandExecution/requestApproval';
const codexExecutable = 'C:\\fixture\\extensions\\official\\bin\\windows-x86_64\\codex.exe';

function startTurn(tracker, { clientId = 8, id = turnId, ...options } = {}) {
  tracker.observeClient({ id: clientId, method: 'turn/start', params: { threadId, ...options } });
  tracker.observeServer({ method: 'turn/started', params: { threadId, turn: { id, status: 'inProgress' } } });
  tracker.observeServer({ id: clientId, result: { turn: { id, status: 'inProgress' } } });
}

function tracker({ reviewer = 'user', environments = [{ environmentId: 'local', cwd }], defaultLocal = true,
  onSkipped, onReviewChanged } = {}) {
  const current = new ChatApprovals(() => defaultLocal, onSkipped, onReviewChanged);
  current.observeClient({ id: 6, method: 'thread/start', params: { cwd } });
  current.observeServer({ id: 6, result: {
    thread: { id: threadId, cwd, environments }, cwd, approvalsReviewer: reviewer,
  } });
  startTurn(current);
  return current;
}

function request(method = commandMethod, id = 17, extra = {}) {
  const args = method === commandMethod ? {
    kind: 'command', command: "Write-Output '批准'", cwd, reason: 'Fixture command',
    availableDecisions: ['accept', 'acceptForSession', 'decline'],
  } : {};
  return { id, method, params: { threadId, turnId, itemId: 'item-1', ...args, ...extra } };
}

function mcpRequest(id = 30, extra = {}) {
  return { id, method: 'mcpServer/elicitation/request', params: {
    threadId, turnId, serverName: 'binding', mode: 'form',
    message: 'Allow the binding MCP server to run tool "binlog_evaluations"?',
    _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: 'binlog_evaluations',
      persist: ['session', 'always'], tool_params: { input: 'ignored argument' } },
    requestedSchema: { type: 'object', properties: {} }, ...extra,
  } };
}

test('Chat recognizes a matching App Server handshake with independent client and server versions', () => {
  const initialize = { method: 'initialize', id: 'fixture-init',
    params: { clientInfo: { name: 'codex_vscode', title: 'Fixture editor', version: '99.2030.1' } } };
  const result = { userAgent: 'fixture/108.7.40-dev', platformFamily: 'windows', platformOs: 'windows', codexHome: cwd };
  const id = chatInitializeRequest(initialize);
  assert.equal(id, initialize.id);
  assert.deepEqual(chatInitializeResult({ id, result }, id), { codexHome: cwd });
  assert.deepEqual(chatInitializeResult({ id, result: { userAgent: result.userAgent } }, id), { codexHome: undefined });
  assert.equal(chatInitializeRequest({ ...initialize, params: {} }), undefined);
  assert.equal(chatInitializeRequest({ ...initialize, params: { clientInfo: { name: 'codex_vscode' } } }), id);
  assert.equal(chatInitializeResult({ id: 'unrelated', result }, id), undefined);
  assert.equal(chatInitializeResult({ id, result, error: { code: -32600 } }, id), undefined);
  assert.equal(chatInitializeResult({ id, result: { ...result, platformOs: 'linux' } }, id), undefined);
  assert.equal(chatInitializeResult({ id, result: { ...result, codexHome: '/remote/codex' } }, id), undefined);
  assert.equal(chatInitializeResult({ id, result: {} }, id), undefined);
});

test('Chat classifies each supported approval and retains its actual operation', () => {
  const current = tracker();
  const changes = [{ path: cwd + '\\測試.txt', diff: '+example' }];
  current.observeServer({ method: 'item/started', params: { threadId, turnId, item: {
    id: 'item-1', type: 'fileChange', changes,
  } } });
  const permissions = {
    network: { enabled: true },
    fileSystem: {
      read: null, write: [cwd],
      entries: [{ path: { type: 'path', path: cwd }, access: 'write' }],
    },
  };
  const scenarios = [
    [request(), 'command', { command: "Write-Output '批准'", cwd, reason: 'Fixture command' }],
    [request(commandMethod, 18, { kind: 'writeStdin', command: 'write_stdin --session-id 4 hi' }), 'input',
      { command: 'write_stdin --session-id 4 hi', cwd, reason: 'Fixture command' }],
    [request(commandMethod, 19, { command: null, cwd: null, networkApprovalContext: { host: 'example.invalid', protocol: 'https' } }),
      'network', { host: 'example.invalid', protocol: 'https', reason: 'Fixture command' }],
    [request('item/fileChange/requestApproval', 20, { grantRoot: cwd }), 'edit', { changes }],
    [request('item/permissions/requestApproval', 21, { permissions, cwd }), 'permissions', { permissions }],
  ];
  for (const [frame, kind, expected] of scenarios) {
    const approval = current.observeServer(frame);
    assert.equal(approval.kind, kind);
    assert.equal(approval.cwd, cwd);
    assert.deepEqual(JSON.parse(approval.content), expected);
    assert.deepEqual(approval.result, kind === 'permissions' ? { permissions, scope: 'turn' } : { decision: 'accept' });
  }
});

test('Chat forwards managed checkpoints user input MCP and unknown permission profiles', () => {
  const current = tracker();
  for (const message of [
    request(commandMethod, 17, { kind: 'humanCommand' }),
    request(commandMethod, 18, { kind: 'future' }),
    request(commandMethod, 19, { availableDecisions: ['acceptForSession', 'decline'] }),
    request('item/tool/requestUserInput'),
    request('mcpServer/elicitation/request'),
    request('item/permissions/requestApproval', 20, { cwd, permissions: { network: { enabled: true, unknown: true } } }),
    request('item/permissions/requestApproval', 21, { cwd, permissions: { fileSystem: { entries: [
      { path: { type: 'globPattern', pattern: '**/*' }, access: 'write' },
    ] } } }),
  ]) {
    assert.equal(current.observeServer(message), undefined);
  }
  assert.equal(tracker({ reviewer: 'autoReview' }).observeServer(request()), undefined);
});

test('Chat tolerates display metadata but leaves unknown conditions and malformed data manual', () => {
  const current = tracker();
  const extra = { displayLabel: '本次同意', title: 'New UI', description: null, createdAtMs: 123 };
  assert.equal(current.observeServer(request(commandMethod, 21, extra)).kind, 'command');
  assert.equal(current.observeServer(request('item/fileChange/requestApproval', 22, extra)).kind, 'edit');
  assert.equal(current.observeServer(request('item/permissions/requestApproval', 23, { ...extra, cwd,
    permissions: { network: { enabled: true } } })).kind, 'permissions');
  assert.equal(current.observeServer(mcpRequest(24, extra)).kind, 'mcp');
  assert.equal(current.observeServer(request(commandMethod, 25, { displayLabel: { requiresConfirmation: true } })), undefined);
  assert.equal(current.observeServer(request(commandMethod, 26, { futureCondition: true })), undefined);
});

test('Chat only supplements a command from a matching live item in the same turn', () => {
  const current = tracker();
  const item = { type: 'commandExecution', id: 'item-1', command: 'Write-Output ok', cwd };
  const sparse = { kind: undefined, command: undefined, cwd: undefined };
  const started = { method: 'item/started', params: { threadId, turnId, item } };
  assert.equal(current.observeServer(request(commandMethod, 10, sparse)), undefined);
  current.observeServer(started);
  assert.equal(current.observeServer(request(commandMethod, 11, { ...sparse, itemId: 'other' })), undefined);
  assert.equal(current.observeServer(request(commandMethod, 12, { ...sparse, command: 'different' })), undefined);
  assert.equal(current.observeServer(request(commandMethod, 13, { ...sparse, kind: 'humanCommand' })), undefined);
  assert.equal(current.observeServer(request(commandMethod, 14, { ...sparse, availableDecisions: undefined })), undefined);
  const approval = current.observeServer(request(commandMethod, 15, sparse));
  assert.equal(approval.kind, 'command');
  assert.equal(JSON.parse(approval.content).command, item.command);
  current.observeServer({ ...started, method: 'item/completed' });
  assert.equal(current.observeServer(request(commandMethod, 16, sparse)), undefined);
});

test('Chat reports why each unsupported approval is manual, without recording the operation', () => {
  const skipped = [];
  const current = tracker({ onSkipped: entry => skipped.push(entry) });
  const cases = [
    [request(commandMethod, 1, { turnId: 'other' }), 'command', 'turn_unverified'],
    [request(commandMethod, 2, { availableDecisions: ['acceptForSession'] }), 'command', 'missing_single_accept'],
    [request(commandMethod, 3, { kind: 'writeStdin', environmentId: 'remote' }), 'input', 'nonlocal_environment'],
    [request(commandMethod, 4, { networkApprovalContext: { host: 'example.invalid' } }), 'network', 'unsupported_request'],
    [request('item/fileChange/requestApproval', 5, { confirmationRequired: true }), 'edit', 'requires_user_confirmation'],
    [request('item/permissions/requestApproval', 6, { permissions: { newGrant: true } }), 'permissions', 'unsupported_permissions'],
    [request('item/other/requestApproval', 7), 'unknown', 'unsupported_request'],
  ];
  for (const [frame, kind, reasonCode] of cases) {
    assert.equal(current.observeServer(frame), undefined);
    assert.deepEqual(skipped.pop(), { kind, reasonCode });
    assert.equal(current.observeClient({ id: frame.id, result: {} }), true);
  }
  assert.deepEqual([...current.candidates()], []);
});

test('Chat reports concurrent automatic reviews until the last reviewed turn ends', () => {
  const skipped = [], states = [];
  const current = tracker({ reviewer: 'autoReview', onSkipped: d => skipped.push(d), onReviewChanged: s => states.push(s) });
  assert.equal(current.hasAutoReview, true);
  assert.equal(current.observeServer(request()), undefined);
  assert.deepEqual(skipped, [{ kind: 'command', reasonCode: 'reviewer_not_user' }]);
  startTurn(current, { clientId: 9, id: 'next', approvalsReviewer: 'auto_review' });
  current.observeServer({ method: 'turn/completed', params: { threadId, turnId } });
  assert.equal(current.hasAutoReview, true);
  current.observeServer({ method: 'turn/completed', params: { threadId, turnId: 'next' } });
  assert.deepEqual(states, [true, false]);
  assert.equal(current.hasAutoReview, false);
});

test('Chat leaves approval requests with unfamiliar fields available for manual approval', () => {
  const current = tracker();
  for (const message of [
    request(commandMethod, 25, { confirmationRequired: true }),
    request('item/fileChange/requestApproval', 26, { confirmationRequired: true }),
    request('item/permissions/requestApproval', 27, { cwd, permissions: { network: { enabled: true } }, confirmationRequired: true }),
    mcpRequest(28, { confirmationRequired: true }),
  ]) {
    assert.equal(current.observeServer(message), undefined);
    assert.equal(current.observeClient({ id: message.id, result: {} }), true);
  }
});

test('Chat prepares a one-time Allow for a native MCP tool approval', () => {
  const current = tracker();
  const approval = current.observeServer(mcpRequest());
  assert.equal(approval?.kind, 'mcp');
  assert.equal(approval.mcpTool, 'binding/binlog_evaluations');
  assert.equal(approval.cwd, cwd);
  assert.deepEqual(approval.result, { action: 'accept', content: null });
  assert.deepEqual(JSON.parse(approval.content), { server: 'binding', tool: 'binlog_evaluations' });
});

test('Chat reports why MCP requests remain available for manual input', () => {
  const meta = mcpRequest().params._meta;
  const tool = { cwd, mcpTool: 'binding/binlog_evaluations' };
  const reasons = [
    [{ turnId: null }, {}, { reasonCode: 'turn_unverified' }],
    [{ turnId: 'unknown' }, {}, { reasonCode: 'turn_unverified' }],
    [{}, { reviewer: 'autoReview' }, { reasonCode: 'reviewer_not_user', ...tool }],
    [{ environmentId: 'remote' }, {}, { reasonCode: 'nonlocal_environment' }],
    [{}, { environments: [], defaultLocal: true }, { reasonCode: 'nonlocal_environment' }],
    [{ mode: 'url', url: 'https://example.invalid/' }, {}, { reasonCode: 'unsupported_mcp_request' }],
    [{ _meta: {} }, {}, { reasonCode: 'unsupported_mcp_request' }],
    [{ _meta: { ...meta, tool_name: 'invalid/tool' } }, {}, { reasonCode: 'unsupported_mcp_request' }],
    [{ _meta: { ...meta, approvals_reviewer: 'auto_review' } }, {}, { reasonCode: 'reviewer_not_user', ...tool }],
    [{ requestedSchema: { type: 'object', properties: { value: { type: 'string' } } } }, {},
      { reasonCode: 'unsupported_mcp_request', ...tool }],
    ...[
      { codex_requires_user_input: true }, { codex_sensitive_action: true }, { codex_strict_auto_review: true },
      { tool_annotations: { destructiveHint: true } },
    ].map(flags => [{ _meta: { ...meta, ...flags } }, {}, { reasonCode: 'requires_user_confirmation', ...tool }]),
  ];
  for (const [extra, options, expected] of reasons) {
    const skipped = [];
    const current = tracker({ ...options, onSkipped: reason => skipped.push(reason) });
    const frame = mcpRequest(30, extra);
    assert.equal(current.observeServer(frame), undefined);
    assert.deepEqual(skipped, [{ kind: 'mcp', ...expected }]);
    assert.equal(current.observeClient({ id: 30, result: { action: 'decline', content: null } }), true);
  }
  const skipped = [];
  const current = tracker({ onSkipped: reason => skipped.push(reason) });
  assert.equal(current.observeServer(request('item/tool/requestUserInput')), undefined);
  assert.equal(current.observeServer(mcpRequest())?.mcpTool, tool.mcpTool);
  assert.equal(current.observeServer(mcpRequest()), undefined);
  assert.deepEqual(skipped, []);
});

test('Chat takes a confirmed workspace snapshot for each active turn', () => {
  const current = tracker();
  const outside = 'C:\\fixture\\專案-other';
  current.observeClient({ id: 19, method: 'thread/settings/update', params: { threadId, cwd: outside } });
  current.observeServer({ method: 'thread/settings/updated', params: { threadId, threadSettings: {
    cwd: outside, approvalsReviewer: 'user', environments: [{ environmentId: 'local', cwd: outside }],
  } } });
  startTurn(current, { clientId: 9, id: 'turn-2' });
  assert.equal(current.observeServer(request()).cwd, cwd);
  assert.equal(current.observeServer(request(commandMethod, 18, { turnId: 'turn-2' })).cwd, outside);
  startTurn(current, { clientId: 10, id: 'turn-3', environments: [{ environmentId: 'remote' }] });
  assert.equal(current.observeServer(request(commandMethod, 19, { turnId: 'turn-3' })), undefined);
  assert.equal(tracker({ environments: null, defaultLocal: false }).observeServer(request()), undefined);
});

function confirmReviewer(current, reviewer) {
  current.observeServer({ method: 'thread/settings/updated', params: { threadId, threadSettings: {
    cwd, approvalsReviewer: reviewer, environments: [{ environmentId: 'local', cwd }],
  } } });
}

test('Chat accepts a queued turn after its approval settings are confirmed', () => {
  const current = tracker({ reviewer: 'auto_review' });
  current.observeClient({ id: 19, method: 'thread/settings/update', params: { threadId, approvalsReviewer: 'user' } });
  current.observeClient({ id: 20, method: 'turn/start', params: { threadId } });
  current.observeServer({ id: 19, result: {} });
  confirmReviewer(current, 'user');
  const turn = { id: 'turn-2', status: 'inProgress' };
  current.observeServer({ id: 20, result: { turn } });
  current.observeServer({ method: 'turn/started', params: { threadId, turn } });

  const approval = current.observeServer(request(commandMethod, 21, { turnId: turn.id }));
  assert.equal(approval?.cwd, cwd);
  assert.deepEqual(approval.result, { decision: 'accept' });
  assert.equal(current.observeServer(request(commandMethod, 22)), undefined);
});

test('Chat keeps a newer settings confirmation out of an earlier queued turn', () => {
  const current = tracker();
  current.observeClient({ id: 19, method: 'thread/settings/update', params: { threadId, approvalsReviewer: 'auto_review' } });
  current.observeClient({ id: 20, method: 'turn/start', params: { threadId } });
  current.observeClient({ id: 21, method: 'thread/settings/update', params: { threadId, approvalsReviewer: 'user' } });
  current.observeClient({ id: 22, method: 'turn/start', params: { threadId } });
  confirmReviewer(current, 'auto_review');
  current.observeServer({ id: 19, result: {} });
  confirmReviewer(current, 'user');
  current.observeServer({ id: 21, result: {} });

  current.observeServer({ id: 20, result: { turn: { id: 'turn-2', status: 'inProgress' } } });
  current.observeServer({ id: 22, result: { turn: { id: 'turn-3', status: 'inProgress' } } });
  assert.equal(current.observeServer(request(commandMethod, 23, { turnId: 'turn-2' })), undefined);
  assert.deepEqual(current.observeServer(request(commandMethod, 24, { turnId: 'turn-3' }))?.result, { decision: 'accept' });
});

test('Chat accepts the latest settings when an earlier update leaves the reviewer unchanged', () => {
  const current = tracker({ reviewer: 'auto_review' });
  current.observeClient({ id: 19, method: 'thread/settings/update', params: { threadId, approvalsReviewer: 'auto_review' } });
  current.observeClient({ id: 20, method: 'thread/settings/update', params: { threadId, approvalsReviewer: 'user' } });
  current.observeClient({ id: 21, method: 'turn/start', params: { threadId } });
  current.observeServer({ id: 19, result: {} });
  confirmReviewer(current, 'user');
  current.observeServer({ id: 20, result: {} });
  current.observeServer({ id: 21, result: { turn: { id: 'turn-2', status: 'inProgress' } } });

  assert.deepEqual(current.observeServer(request(commandMethod, 22, { turnId: 'turn-2' }))?.result, { decision: 'accept' });
});

test('Chat retains the known reviewer when the server accepts an unchanged setting', () => {
  const current = tracker();
  current.observeClient({ id: 19, method: 'thread/settings/update', params: { threadId, approvalsReviewer: 'user' } });
  current.observeClient({ id: 20, method: 'turn/start', params: { threadId } });
  current.observeServer({ id: 19, result: {} });
  current.observeServer({ id: 20, result: { turn: { id: 'turn-2', status: 'inProgress' } } });

  assert.deepEqual(current.observeServer(request(commandMethod, 21, { turnId: 'turn-2' }))?.result, { decision: 'accept' });
});

test('Chat does not use an earlier confirmation for a different pending reviewer', () => {
  const current = tracker({ reviewer: 'auto_review' });
  current.observeClient({ id: 19, method: 'thread/settings/update', params: { threadId, approvalsReviewer: 'user' } });
  current.observeClient({ id: 20, method: 'thread/settings/update', params: { threadId, approvalsReviewer: 'auto_review' } });
  current.observeClient({ id: 21, method: 'turn/start', params: { threadId } });
  confirmReviewer(current, 'user');
  current.observeServer({ id: 19, result: {} });
  current.observeServer({ id: 21, result: { turn: { id: 'turn-2', status: 'inProgress' } } });

  assert.equal(current.observeServer(request(commandMethod, 22, { turnId: 'turn-2' })), undefined);
});

test('Chat keeps a turn manual when settings are confirmed after it starts', () => {
  const current = tracker({ reviewer: 'auto_review' });
  current.observeClient({ id: 19, method: 'thread/settings/update', params: { threadId, approvalsReviewer: 'user' } });
  current.observeClient({ id: 20, method: 'turn/start', params: { threadId } });
  const turn = { id: 'turn-2', status: 'inProgress' };
  current.observeServer({ method: 'turn/started', params: { threadId, turn } });
  confirmReviewer(current, 'user');
  current.observeServer({ id: 19, result: {} });
  current.observeServer({ id: 20, result: { turn } });

  assert.equal(current.observeServer(request(commandMethod, 21, { turnId: turn.id })), undefined);
  startTurn(current, { clientId: 22, id: 'turn-3' });
  assert.deepEqual(current.observeServer(request(commandMethod, 23, { turnId: 'turn-3' }))?.result, { decision: 'accept' });
});

test('Chat can use the next confirmed approval setting after a rejected update', () => {
  const current = tracker({ reviewer: 'auto_review' });
  current.observeClient({ id: 19, method: 'thread/settings/update', params: { threadId, approvalsReviewer: 'user' } });
  current.observeServer({ id: 19, error: { code: -32000, message: 'Setting was rejected' } });
  startTurn(current, { clientId: 20, id: 'turn-2' });
  assert.equal(current.observeServer(request(commandMethod, 21, { turnId: 'turn-2' })), undefined);

  current.observeClient({ id: 22, method: 'thread/settings/update', params: { threadId, approvalsReviewer: 'user' } });
  current.observeClient({ id: 23, method: 'turn/start', params: { threadId } });
  current.observeServer({ id: 22, result: {} });
  confirmReviewer(current, 'user');
  current.observeServer({ id: 23, result: { turn: { id: 'turn-3', status: 'inProgress' } } });
  assert.deepEqual(current.observeServer(request(commandMethod, 24, { turnId: 'turn-3' }))?.result, { decision: 'accept' });
});

test('Chat claims each server request once without swallowing an IDE request with the same ID', () => {
  const current = tracker();
  const approval = current.observeServer(request());
  assert.equal(current.claim(approval), true);
  assert.equal(current.claim(approval), false);
  assert.equal(current.observeServer(request()), undefined);
  current.observeServer({ method: 'serverRequest/resolved', params: { requestId: 17, threadId } });
  assert.equal(current.observeClient({ id: 17, result: { decision: 'decline' } }), false);
  assert.equal(current.observeClient({ id: 17, method: 'thread/read', params: { threadId } }), true);
  assert.equal(current.observeClient({ id: '17', result: {} }), true);
});

test('Chat suppresses late duplicate replies after recognizing an invalid protocol frame', () => {
  const current = tracker();
  const answered = current.observeServer(request());
  const pending = current.observeServer(request(commandMethod, 18));
  assert.equal(current.claim(answered), true);
  current.stopTracking();
  assert.equal(current.observeClient({ id: answered.requestId, result: { decision: 'accept' } }), false);
  assert.equal(current.claim(pending), false);
  assert.equal(current.observeClient({ id: pending.requestId, result: { decision: 'decline' } }), true);
});

test('Chat cancels pending writes when manual replies or turn resolution arrive first', () => {
  const current = tracker();
  const manual = current.observeServer(request());
  const resolved = current.observeServer(request(commandMethod, 18));
  const cancelled = current.observeServer(request(commandMethod, 19));
  assert.equal(current.observeClient({ id: 17, result: { decision: 'decline' } }), true);
  current.observeServer({ method: 'serverRequest/resolved', params: { requestId: 18, threadId } });
  current.observeServer({ method: 'turn/completed', params: { threadId, turn: { id: turnId } } });
  for (const approval of [manual, resolved, cancelled]) assert.equal(current.claim(approval), false);
  assert.deepEqual([...current.candidates()], []);
});

test('Chat preserves a manual reply after a turn update or failed interrupt invalidates auto acceptance', () => {
  for (const method of ['turn/settings/update', 'turn/interrupt', 'thread/unsubscribe']) {
    const current = tracker();
    const pending = current.observeServer(request());
    current.observeClient({ id: 17, method, params: { threadId, turnId } });
    current.observeServer({ id: 17, error: { code: -32000, message: 'simulated client request error' } });
    assert.equal(current.claim(pending), false);
    assert.equal(current.observeClient({ id: 17, result: { decision: 'decline' } }), true);
  }
});

test('Chat revokes delayed permits on OFF and considers still pending requests on ON', () => {
  const current = tracker();
  const messages = [];
  const writes = [];
  const relay = new RelayApprovals(current, message => messages.push(message), (message, done) => {
    writes.push(message);
    done();
  }, () => true);
  relay.consider(current.observeServer(request()));
  assert.deepEqual(messages, []);
  relay.receive({ type: 'state', generation: 1, enabled: true });
  const first = messages.at(-1);
  relay.receive({ type: 'state', generation: 2, enabled: false });
  relay.receive({ ...first, allowed: true });
  assert.deepEqual(writes, []);
  assert.deepEqual(messages.at(-1), { type: 'ack', generation: 2 });
  relay.receive({ type: 'state', generation: 3, enabled: true });
  const latest = { ...messages.at(-1), allowed: true };
  relay.receive(latest);
  relay.receive(latest);
  assert.deepEqual(writes, [{ id: 17, result: { decision: 'accept' } }]);
  assert.equal(messages.filter(message => message.type === 'sent').length, 1);
});

test('Chat rejects a sibling workspace path and leaves its pending request available for manual approval',
  { skip: process.platform !== 'win32' }, t => {
    const scratch = fs.realpathSync.native(os.tmpdir());
    const parent = fs.mkdtempSync(path.join(scratch, 'chat-scope-'));
    t.after(() => {
      if (path.dirname(fs.realpathSync.native(parent)) === scratch) fs.rmSync(parent, { recursive: true, force: true });
    });
    const open = path.join(parent, 'workspace');
    const inside = path.join(open, 'child');
    const sibling = path.join(parent, 'workspace-other');
    fs.mkdirSync(inside, { recursive: true });
    fs.mkdirSync(sibling);
    assert.equal(workspaceContains([open], inside), true);
    assert.equal(workspaceContains([open], sibling), false);

    const current = tracker();
    startTurn(current, { clientId: 9, id: 'turn-outside', cwd: sibling });
    const pending = current.observeServer(request(commandMethod, 18, { turnId: 'turn-outside' }));
    const messages = [];
    const relay = new RelayApprovals(current, message => messages.push(message),
      () => assert.fail('outside approval was sent'), () => true);
    relay.receive({ type: 'state', generation: 1, enabled: true });
    const permit = messages.find(message => message.type === 'permit');
    assert.equal(permit.cwd, pending.cwd);
    relay.receive({ ...permit, allowed: workspaceContains([open], permit.cwd) });
    assert.equal(current.observeClient({ id: 18, result: { decision: 'accept' } }), true);
    assert.deepEqual([...current.candidates()], []);
  });

test('Chat preserves split Unicode bytes and transparently forwards oversized data', async () => {
  const first = Buffer.from('{"text":"測試"}\r\n');
  const oversized = Buffer.alloc(MAX_FRAME_BYTES + 1, 97);
  const partial = Buffer.from('final');
  const seen = [];
  const output = [];
  let bypassed = 0;
  const source = Readable.from([first.subarray(0, 11), first.subarray(11), oversized, Buffer.from('\n'), partial]);
  const destination = new Writable({ write(chunk, encoding, callback) { output.push(chunk); callback(); } });
  await forwardLines(source, destination, line => { seen.push(line); return true; }, () => bypassed++);
  assert.deepEqual(Buffer.concat(output), Buffer.concat([first, oversized, Buffer.from('\n'), partial]));
  assert.deepEqual(seen, [first]);
  assert.equal(bypassed, 1);
});

test('Chat leaves a file approval manual if its audit record would exceed the pipe limit', () => {
  const current = tracker();
  const delivered = [];
  const relay = new RelayApprovals(current, message => delivered.push(message),
    () => assert.fail('sent approval without space for its audit record'), () => true);
  relay.receive({ type: 'state', generation: 1, enabled: true });
  const change = { method: 'item/started', params: { threadId, turnId, item: {
    id: 'item-1', type: 'fileChange', changes: [{ diff: '\\'.repeat(2200000) }],
  } } };
  assert.ok(Buffer.byteLength(JSON.stringify(change)) < MAX_FRAME_BYTES);
  current.observeServer(change);
  relay.consider(current.observeServer(request('item/fileChange/requestApproval')));
  assert.deepEqual(delivered, [{ type: 'ack', generation: 1 },
    { type: 'skipped', generation: 1, kind: 'edit', reasonCode: 'audit_too_large', cwd: undefined, mcpTool: undefined }]);
  assert.equal(current.observeClient({ id: 17, result: { decision: 'accept' } }), true);
});

async function waitUntil(check) {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (check()) return;
    await delay(10);
  }
  assert.fail('Chat state did not converge');
}

test('Chat verifies the active bundle and starts OFF again after an executable update',
  { skip: process.platform !== 'win32' }, async t => {
    const secret = 'ed'.repeat(32);
    const pid = process.pid + 1001100;
    const audits = [];
    const host = new ChatHost(secret, pid, codexExecutable, directory => directory === cwd,
      () => {}, entry => audits.push(entry), () => assert.fail('Test pipe did not start'));
    t.after(() => host.dispose());

    function attach(executable, status = 'ready') {
      const socket = createConnection(chatPipe(pid));
      const peer = new ChatPeer(socket);
      const current = tracker();
      const writes = [];
      const control = new RelayApprovals(current, message => peer.send(message), (reply, done) => {
        writes.push(reply);
        done();
      }, () => true);
      const closed = new Promise(resolve => peer.onClose(resolve));
      peer.onClose(() => control.close());
      t.after(() => peer.close());
      socket.once('connect', () => authenticateChatPeer(peer, secret, 'relay', () => {
        peer.receive = message => {
          if (message.type === 'mcpInventoryRequest') {
            peer.send({ type: 'mcpInventoryResult', requestId: message.requestId });
          } else control.receive(message);
        };
        peer.send({ type: 'appServer', executable, status });
      }));
      return { peer, writes, closed, propose: id => control.consider(current.observeServer(request(commandMethod, id))) };
    }

    const mismatched = attach('C:\\different\\codex.exe');
    await waitUntil(() => host.sessionIssue === 'source_unverified');
    host.toggle();
    assert.equal(host.active, false);
    assert.equal(host.connected, false);
    mismatched.peer.close();
    await mismatched.closed;

    const incompatible = attach(codexExecutable, 'protocol_unverified');
    await waitUntil(() => host.sessionIssue === 'protocol_unverified');
    assert.equal(host.connected, false);
    incompatible.peer.close();
    await incompatible.closed;

    const original = attach(codexExecutable);
    await waitUntil(() => host.connected && !host.changing && !host.scanningMcp);
    assert.deepEqual(host.mcpInventories, []);
    assert.equal(host.active, false);
    host.toggle();
    await waitUntil(() => host.active);
    original.propose(17);
    await waitUntil(() => audits.length === 1);
    assert.deepEqual(original.writes, [{ id: 17, result: { decision: 'accept' } }]);

    const updatedExecutable = codexExecutable.replace('official', 'updated-official');
    host.setCodexExecutable(updatedExecutable);
    assert.equal(host.active, false);
    assert.equal(host.connected, false);
    original.propose(18);
    await original.closed;
    assert.equal(original.writes.length, 1);

    const updated = attach(updatedExecutable);
    await waitUntil(() => host.connected && !host.changing);
    updated.propose(19);
    assert.equal(host.active, false);
    assert.deepEqual(updated.writes, []);
    host.toggle();
    await waitUntil(() => audits.length === 2);
    assert.deepEqual(updated.writes, [{ id: 19, result: { decision: 'accept' } }]);
  });

test('MCP default approval requires a current ticket from the same live peer and workspace',
  { skip: process.platform !== 'win32' }, async t => {
    const secret = 'df'.repeat(32);
    const pid = process.pid + 1001000;
    const key = 'binlog/binlog_evaluations';
    const inventory = [{ name: 'binlog', state: 'ready', binlogPlugin: true, runtimeConnected: false,
      tools: [{ name: 'binlog_evaluations', selectable: true }] }];
    const host = new ChatHost(secret, pid, codexExecutable, directory => directory === cwd, () => {}, () => {},
      () => assert.fail('Test pipe did not start'), (tool, _directory, verified) => tool === key ? (verified ?? 'verify') : false);
    t.after(() => host.dispose());

    function attach() {
      const socket = createConnection(chatPipe(pid));
      const peer = new ChatPeer(socket);
      const requests = [];
      const permits = [];
      const checks = [];
      let generation;
      socket.on('connect', () => authenticateChatPeer(peer, secret, 'relay', () => {
        peer.receive = message => {
          if (message.type === 'state') {
            generation = message.generation;
            peer.send({ type: 'ack', generation });
          } else if (message.type === 'mcpInventoryRequest') requests.push(message.requestId);
          else if (message.type === 'permit') permits.push(message.allowed);
          else if (message.type === 'verifyMcpPreset') checks.push(message.ticket);
        };
        peer.send({ type: 'appServer', executable: codexExecutable, status: 'ready' });
      }));
      t.after(() => peer.close());
      return { peer, requests, permits, checks,
        propose: (ticket, directory = cwd) => peer.send({ type: 'mcpPermit', generation, ticket,
          cwd: directory, mcpTool: key, mcpPresetEligible: true }),
        prove: (ticket, verified) => peer.send({ type: 'mcpPresetResult', generation, ticket, verified }),
      };
    }

    const first = attach();
    await waitUntil(() => first.requests.length === 1);
    const second = attach();
    await waitUntil(() => second.requests.length === 1 && !host.changing);
    first.peer.send({ type: 'mcpInventoryResult', requestId: first.requests[0], servers: inventory });
    await waitUntil(() => host.mcpInventories.length === 1);
    first.propose(1);
    await waitUntil(() => first.permits.length === 1);
    assert.deepEqual(first.permits, [false]);

    host.toggle();
    await waitUntil(() => host.active);
    first.propose(2);
    await waitUntil(() => first.checks.length === 1);
    assert.deepEqual(first.permits, [false]);
    second.prove(2, true);
    first.prove(2, false);
    await waitUntil(() => first.permits.length === 2);
    assert.deepEqual(first.permits, [false, false]);
    assert.deepEqual(second.permits, []);

    first.propose(3);
    await waitUntil(() => first.checks.length === 2);
    first.prove(3, true);
    await waitUntil(() => first.permits.length === 3);
    assert.deepEqual(first.permits, [false, false, true]);

    first.propose(4);
    await waitUntil(() => first.checks.length === 3);
    first.peer.send({ type: 'mcpInventoryInvalidated' });
    first.peer.send({ type: 'mcpInventoryResult', requestId: first.requests[0], servers: inventory });
    first.prove(4, true);
    first.propose(5, cwd + '-other');
    await waitUntil(() => first.permits.length === 4);
    assert.deepEqual(first.permits, [false, false, true, false]);
    assert.deepEqual(first.checks, [2, 3, 4]);
    assert.deepEqual(host.mcpInventories, []);

    first.peer.send({ type: 'mcpConfigChanged' });
    await waitUntil(() => first.requests.length === 2);
    first.peer.send({ type: 'mcpInventoryResult', requestId: first.requests[1], servers: inventory });
    await waitUntil(() => host.mcpInventories.length === 1);
    const revision = host.mcpInventoryRevision;
    first.peer.send({ type: 'mcpRuntimeChanged', name: 'binlog', ready: false });
    await waitUntil(() => host.mcpInventories[0][0].state === 'unavailable');
    assert.ok(host.mcpInventoryRevision > revision);
    first.peer.send({ type: 'mcpRuntimeChanged', name: 'binlog', ready: true });
    await waitUntil(() => first.requests.length === 3);
    first.peer.send({ type: 'mcpRuntimeChanged', name: 'binlog', ready: true });
    first.peer.send({ type: 'mcpInventoryResult', requestId: first.requests[2],
      servers: [{ ...inventory[0], state: 'pending' }] });
    await waitUntil(() => first.requests.length === 4);
    first.peer.send({ type: 'mcpInventoryResult', requestId: first.requests[3], servers: inventory });
    await waitUntil(() => host.mcpInventories[0]?.[0]?.state === 'ready');

    second.peer.send({ type: 'mcpInventoryResult', requestId: second.requests[0],
      servers: [{ ...inventory[0], state: 'login' }] });
    first.peer.send({ type: 'mcpRuntimeChanged', name: 'binlog', ready: false });
    await waitUntil(() => host.mcpInventories.length === 2 &&
      host.mcpInventories.some(servers => servers[0].state === 'unavailable'));
    const menu = { window: { showQuickPick: async items => {
      assert.equal(items.find(item => item.label === 'binlog')?.description, '待登入');
    } } };
    await openMcpMenu(menu, () => ({ configured: [], inventories: host.mcpInventories, scanning: false, detail: '' }),
      async () => {}, async () => {}, async () => {});
  });

test('the relay binds preset validation to a native approval and cancels pending permits on MCP changes', () => {
  const current = tracker();
  const delivered = [];
  const replies = [];
  let check;
  const relay = new RelayApprovals(current, message => delivered.push(message), (reply, done) => {
    replies.push(reply);
    done();
  }, () => true, (approval, done) => { check = { approval, done }; });
  const generation = 1;
  relay.receive({ type: 'state', generation, enabled: true });
  const request = mcpRequest(30, { serverName: 'binlog' });
  relay.consider(current.observeServer(request));
  const { ticket } = delivered.at(-1);
  relay.receive({ type: 'verifyMcpPreset', generation, ticket });
  assert.equal(check.approval.threadId, threadId);
  assert.equal(check.approval.mcpTool, 'binlog/binlog_evaluations');
  relay.invalidateMcpPermits();
  check.done(true);
  relay.receive({ type: 'permit', generation, ticket, allowed: true });
  assert.deepEqual(replies, []);
  assert.equal(delivered.some(message => message.type === 'mcpPresetResult'), false);
  assert.equal(current.observeClient({ id: 30, result: { action: 'accept', content: null } }), true);

  const guarded = mcpRequest(32, { ...request.params, _meta: { ...request.params._meta,
    tool_annotations: { readOnlyHint: false } } });
  relay.consider(current.observeServer(guarded));
  const proposal = delivered.at(-1);
  assert.equal(proposal.mcpPresetEligible, false);
  check = undefined;
  relay.receive({ type: 'verifyMcpPreset', generation, ticket: proposal.ticket });
  assert.equal(check, undefined);
  relay.receive({ type: 'permit', generation, ticket: proposal.ticket, allowed: true });
  assert.deepEqual(replies, [{ id: 32, result: { action: 'accept', content: null } }]);

  relay.consider(current.observeServer(mcpRequest(33, request.params)));
  const next = delivered.at(-1).ticket;
  relay.receive({ type: 'verifyMcpPreset', generation, ticket: next });
  check.done(true);
  assert.deepEqual(delivered.at(-1), { type: 'mcpPresetResult', generation, ticket: next, verified: true });
  const grant = { type: 'permit', generation, ticket: next, allowed: true };
  relay.receive(grant);
  relay.receive(grant);
  assert.deepEqual(replies.map(reply => reply.id), [32, 33]);
});

test('Chat authenticates windows separately and reports MCP skips in the armed window',
  { skip: process.platform !== 'win32' }, async t => {
    const secret = 'ba'.repeat(32);
    const firstPid = process.pid + 1000000;
    const secondPid = firstPid + 1;
    const seen = [];
    const audited = [];
    const skipped = [];
    const window = pid => new ChatHost(secret, pid, codexExecutable, requested => requested === cwd,
      () => {}, audit => audited.push({ pid, ...audit }), () => seen.push('listener error'),
      name => name === 'binding/binlog_evaluations', record => skipped.push({ pid, ...record }));
    const first = window(firstPid);
    const second = window(secondPid);
    t.after(() => { first.dispose(); second.dispose(); });

    const attach = (pid, token) => {
      const socket = createConnection(chatPipe(pid));
      const peer = new ChatPeer(socket);
      const current = tracker({ onSkipped: diagnostic => controller.reportSkip(diagnostic),
        onReviewChanged: automatic => controller.reportReview(automatic) });
      const writes = [];
      let generation;
      const controller = new RelayApprovals(current, message => peer.send(message), (message, done) => {
        writes.push(message);
        done();
      }, () => true);
      socket.on('connect', () => authenticateChatPeer(peer, token, 'relay', () => {
        peer.receive = message => {
          if (message.type === 'state') generation = message.generation;
          controller.receive(message);
        };
        peer.send({ type: 'appServer', executable: codexExecutable, status: 'ready' });
      }));
      peer.onClose(() => controller.close());
      t.after(() => peer.close());
      return { peer, writes, controller, current, get generation() { return generation; } };
    };
    const rejected = attach(firstPid, 'fa'.repeat(32));
    await new Promise(resolve => rejected.peer.onClose(resolve));
    assert.equal(first.connected, false);
    const a = attach(firstPid, secret);
    const b = attach(secondPid, secret);
    await waitUntil(() => first.connected && second.connected && !first.changing && !second.changing);
    first.toggle();
    await waitUntil(() => first.active);
    a.controller.consider(a.current.observeServer(request()));
    b.controller.consider(b.current.observeServer(request()));
    await waitUntil(() => audited.length === 1);
    assert.deepEqual(a.writes, [{ id: 17, result: { decision: 'accept' } }]);
    assert.deepEqual(b.writes, []);
    assert.equal(audited[0].pid, firstPid);
    assert.equal(audited[0].threadId, threadId);

    const explicit = mcpRequest(28, { _meta: { ...mcpRequest().params._meta, codex_requires_user_input: true } });
    assert.equal(a.current.observeServer(explicit), undefined);
    assert.equal(b.current.observeServer(explicit), undefined);
    const skippedFrame = { type: 'skipped', kind: 'mcp', reasonCode: 'requires_user_confirmation', cwd,
      mcpTool: 'binding/ignore_tool' };
    b.peer.send({ ...skippedFrame, generation: b.generation });
    a.peer.send({ ...skippedFrame, generation: a.generation - 1 });
    a.peer.send({ ...skippedFrame, generation: a.generation, reasonCode: 'unknown' });

    startTurn(a.current, { clientId: 9, id: 'sibling-turn', cwd: cwd + '-sibling' });
    assert.equal(a.current.observeServer(mcpRequest(31, { ...explicit.params, turnId: 'sibling-turn' })), undefined);
    a.controller.consider(a.current.observeServer(mcpRequest(32, { turnId: 'sibling-turn' })));

    const longTool = 'binding/' + 'x'.repeat(Math.floor(MAX_FRAME_BYTES / 2));
    a.controller.reportSkip({ kind: 'mcp', reasonCode: 'unsupported_mcp_request', cwd: 'C:\\' + 'x'.repeat(MAX_FRAME_BYTES / 2),
      mcpTool: longTool });

    const otherTool = mcpRequest(29, { _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: 'other_tool' } });
    a.controller.consider(a.current.observeServer(otherTool));
    a.controller.consider(a.current.observeServer(mcpRequest()));
    await waitUntil(() => audited.length === 2);
    assert.deepEqual(a.writes.slice(1), [{ id: 30, result: { action: 'accept', content: null } }]);
    assert.deepEqual(b.writes, []);
    assert.equal(audited[1].kind, 'mcp');
    assert.deepEqual(skipped, [
      { pid: firstPid, reasonCode: 'requires_user_confirmation', mcpTool: 'binding/binlog_evaluations' },
      { pid: firstPid, reasonCode: 'requires_user_confirmation' },
      { pid: firstPid, reasonCode: 'workspace_unverified' },
      { pid: firstPid, reasonCode: 'unsupported_mcp_request' },
      { pid: firstPid, reasonCode: 'tool_not_allowlisted', mcpTool: 'binding/other_tool' },
    ].map(entry => ({ kind: 'mcp', ...entry })));
    startTurn(a.current, { clientId: 10, id: 'auto', approvalsReviewer: 'autoReview' });
    await waitUntil(() => first.hasAutoReview);
    assert.equal(second.hasAutoReview, false);
    a.current.observeServer(request(commandMethod, 33, { turnId: 'auto' }));
    await waitUntil(() => first.lastSkip === 'reviewer_not_user');
    assert.deepEqual(skipped.at(-1), { pid: firstPid, kind: 'command', reasonCode: 'reviewer_not_user' });
    a.current.observeServer({ method: 'turn/completed', params: { threadId, turnId: 'auto' } });
    await waitUntil(() => !first.hasAutoReview);
    a.controller.consider(a.current.observeServer(request(commandMethod, 34, { turnId: 'sibling-turn' })));
    await waitUntil(() => first.lastSkip === 'workspace_unverified');
    assert.deepEqual(skipped.at(-1), { pid: firstPid, kind: 'command', reasonCode: 'workspace_unverified' });
    assert.equal(a.current.observeClient({ id: 28, result: { action: 'decline', content: null } }), true);
    assert.equal(a.current.observeClient({ id: 32, result: { action: 'decline', content: null } }), true);
    assert.equal(a.current.observeClient({ id: 29, result: { action: 'decline', content: null } }), true);

    a.peer.close();
    await waitUntil(() => !first.connected && !first.active);
    assert.deepEqual(seen, []);
  });
