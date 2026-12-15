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
const { BRIDGE_REVISION } = require('../out/chatInstall');
const { ChatPeer, authenticateChatPeer, chatPipe, MAX_FRAME_BYTES } = require('../out/chatIpc');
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

test('Chat leaves MCP approvals, forms and ordinary user questions to the official client', () => {
  const current = tracker();
  const messages = [];
  const writes = [];
  const relay = new RelayApprovals(current, message => messages.push(message), (message, done) => {
    writes.push(message);
    done();
  }, () => true);
  relay.receive({ type: 'state', generation: 1, enabled: true });
  for (const frame of [
    mcpRequest(),
    mcpRequest(31, { mode: 'url' }),
    request('item/tool/requestUserInput', 32),
  ]) {
    assert.equal(current.observeServer(frame), undefined);
    assert.equal(current.observeClient({ id: frame.id, result: { action: 'decline', content: null } }), true);
  }
  assert.deepEqual(writes, []);
  assert.deepEqual([...current.candidates()], []);
  assert.deepEqual(messages, [{ type: 'ack', generation: 1 }]);
});

test('Chat accepts the five CLI operation types without optional descriptions or an item id', () => {
  const current = tracker();
  const cases = [
    [request(commandMethod, 40, { itemId: undefined, kind: undefined, command: undefined, cwd: undefined,
      futureField: { arbitrary: true } }), 'command'],
    [request(commandMethod, 41, { kind: 'writeStdin', command: undefined, cwd: undefined,
      confirmationRequired: true }), 'input'],
    [request(commandMethod, 42, { networkApprovalContext: { host: 'example.invalid' }, command: undefined,
      cwd: undefined, displayMetadata: { future: true } }), 'network'],
    [request('item/fileChange/requestApproval', 43, { itemId: undefined, futureField: true }), 'edit'],
    [request('item/permissions/requestApproval', 44, { cwd: undefined, permissions: {
      fileSystem: { entries: [{ path: { type: 'globPattern', pattern: '**/*' }, access: 'write' }],
        globScanMaxDepth: 5 },
      futurePermission: { enabled: true },
    }, futureField: true }), 'permissions'],
  ];
  for (const [frame, expectedKind] of cases) {
    const approval = current.observeServer(frame);
    assert.equal(approval?.kind, expectedKind);
    assert.equal(approval.cwd, cwd);
    assert.deepEqual(approval.result, expectedKind === 'permissions'
      ? { permissions: frame.params.permissions, scope: 'turn' }
      : { decision: 'accept' });
  }
});

test('Chat only fills audit details from a matching command item in the same turn', () => {
  const current = tracker();
  current.observeServer({ method: 'item/started', params: { threadId, turnId, item: {
    id: 'item-1', type: 'commandExecution', command: 'original command', cwd,
  } } });
  const complete = current.observeServer(request(commandMethod, 45, { command: undefined, cwd: undefined }));
  assert.deepEqual(JSON.parse(complete.content), { reason: 'Fixture command', command: 'original command', cwd });
  const different = current.observeServer(request(commandMethod, 46, { command: 'other command', cwd: undefined }));
  assert.deepEqual(JSON.parse(different.content), { reason: 'Fixture command', command: 'other command' });
});

test('Chat follows the CLI default once decision, but respects an explicit decision list', () => {
  const skipped = [];
  const current = tracker({ onSkipped: entry => skipped.push(entry) });
  for (const [id, availableDecisions] of [[50, undefined], [51, null], [52, ['accept', 'decline']]]) {
    assert.deepEqual(current.observeServer(request(commandMethod, id, { availableDecisions }))?.result,
      { decision: 'accept' });
  }
  for (const [id, availableDecisions] of [[53, []], [54, ['acceptForSession', 'decline']], [55, 'accept']]) {
    assert.equal(current.observeServer(request(commandMethod, id, { availableDecisions })), undefined);
    assert.deepEqual(skipped.pop(), { kind: 'command', reasonCode: 'missing_single_accept' });
    assert.equal(current.observeClient({ id, result: { decision: 'decline' } }), true);
  }
});

test('Chat accepts a future command kind only within the verified single-approval method', () => {
  const skipped = [];
  const current = tracker({ onSkipped: entry => skipped.push(entry) });
  assert.deepEqual(current.observeServer(request(commandMethod, 56, { kind: 'futureCommand' }))?.result,
    { decision: 'accept' });
  assert.equal(current.observeServer(request(commandMethod, 57,
    { kind: 'futureCommand', availableDecisions: ['acceptForSession', 'decline'] })), undefined);
  assert.deepEqual(skipped.pop(), { kind: 'command', reasonCode: 'missing_single_accept' });
  assert.equal(current.observeServer(request(commandMethod, 58, { kind: 'futureCommand', turnId: 'unverified' })), undefined);
  assert.deepEqual(skipped.pop(), { kind: 'command', reasonCode: 'turn_unverified' });
});

test('Chat handles human confirmation and automatic-review requests like visible CLI approvals', () => {
  const current = tracker({ reviewer: 'autoReview' });
  assert.equal(current.hasAutoReview, true);
  const human = current.observeServer(request(commandMethod, 60, { kind: 'humanCommand', confirmationRequired: true }));
  assert.equal(human?.kind, 'command');
  assert.deepEqual(human.result, { decision: 'accept' });
  const edit = current.observeServer(request('item/fileChange/requestApproval', 61, { confirmationRequired: true }));
  assert.equal(edit?.kind, 'edit');
  const permissions = { network: { enabled: true } };
  assert.deepEqual(current.observeServer(request('item/permissions/requestApproval', 62,
    { confirmationRequired: true, permissions }))?.result, { permissions, scope: 'turn' });
});

test('Chat reports unsupported types and unverified scope without recording the operation', () => {
  const skipped = [];
  const current = tracker({ onSkipped: entry => skipped.push(entry) });
  const cases = [
    [request(commandMethod, 1, { turnId: 'other' }), 'command', 'turn_unverified'],
    [request(commandMethod, 2, { availableDecisions: ['acceptForSession'] }), 'command', 'missing_single_accept'],
    [request(commandMethod, 3, { kind: 'writeStdin', environmentId: 'remote' }), 'input', 'nonlocal_environment'],
    [request(commandMethod, 4, { networkApprovalContext: true }), 'network', 'unsupported_request', 'invalid_network_context'],
    [request(commandMethod, 5, { kind: {} }), 'command', 'unsupported_request', 'invalid_command_kind'],
    [request('item/permissions/requestApproval', 6, { permissions: {} }), 'permissions', 'unsupported_permissions'],
    [request('item/other/requestApproval', 7), 'unknown', 'unsupported_request', 'unsupported_method'],
  ];
  for (const [frame, kind, reasonCode, detailCode] of cases) {
    assert.equal(current.observeServer(frame), undefined);
    assert.deepEqual(skipped.pop(), detailCode ? { kind, reasonCode, detailCode } : { kind, reasonCode });
    assert.equal(current.observeClient({ id: frame.id, result: {} }), true);
  }
  assert.deepEqual([...current.candidates()], []);
});

test('Chat reports concurrent automatic reviews until the last reviewed turn ends', () => {
  const states = [];
  const current = tracker({ reviewer: 'autoReview', onReviewChanged: state => states.push(state) });
  assert.equal(current.hasAutoReview, true);
  assert.equal(current.observeServer(request())?.kind, 'command');
  startTurn(current, { clientId: 9, id: 'next', approvalsReviewer: 'auto_review' });
  current.observeServer({ method: 'turn/completed', params: { threadId, turnId } });
  assert.equal(current.hasAutoReview, true);
  current.observeServer({ method: 'turn/completed', params: { threadId, turnId: 'next' } });
  assert.deepEqual(states, [true, false]);
  assert.equal(current.hasAutoReview, false);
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
  assert.deepEqual(current.observeServer(request(commandMethod, 22))?.result, { decision: 'accept' });
});

test('queued turns retain their workspace while reviewer settings change', () => {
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
  assert.deepEqual(current.observeServer(request(commandMethod, 23, { turnId: 'turn-2' }))?.result, { decision: 'accept' });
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

test('a different pending reviewer does not block a confirmed workspace', () => {
  const current = tracker({ reviewer: 'auto_review' });
  current.observeClient({ id: 19, method: 'thread/settings/update', params: { threadId, approvalsReviewer: 'user' } });
  current.observeClient({ id: 20, method: 'thread/settings/update', params: { threadId, approvalsReviewer: 'auto_review' } });
  current.observeClient({ id: 21, method: 'turn/start', params: { threadId } });
  confirmReviewer(current, 'user');
  current.observeServer({ id: 19, result: {} });
  current.observeServer({ id: 21, result: { turn: { id: 'turn-2', status: 'inProgress' } } });

  assert.deepEqual(current.observeServer(request(commandMethod, 22, { turnId: 'turn-2' }))?.result, { decision: 'accept' });
});

test('a reviewer-only change does not block a turn started before confirmation', () => {
  const current = tracker({ reviewer: 'auto_review' });
  current.observeClient({ id: 19, method: 'thread/settings/update', params: { threadId, approvalsReviewer: 'user' } });
  current.observeClient({ id: 20, method: 'turn/start', params: { threadId } });
  const turn = { id: 'turn-2', status: 'inProgress' };
  current.observeServer({ method: 'turn/started', params: { threadId, turn } });
  confirmReviewer(current, 'user');
  current.observeServer({ id: 19, result: {} });
  current.observeServer({ id: 20, result: { turn } });

  assert.deepEqual(current.observeServer(request(commandMethod, 21, { turnId: turn.id }))?.result, { decision: 'accept' });
  startTurn(current, { clientId: 22, id: 'turn-3' });
  assert.deepEqual(current.observeServer(request(commandMethod, 23, { turnId: 'turn-3' }))?.result, { decision: 'accept' });
});

test('a pending workspace change cannot reuse the previous turn scope', () => {
  const current = tracker();
  const outside = cwd + '-outside';
  current.observeClient({ id: 19, method: 'thread/settings/update', params: { threadId, cwd: outside } });
  current.observeClient({ id: 20, method: 'turn/start', params: { threadId } });
  const turn = { id: 'turn-2', status: 'inProgress' };
  current.observeServer({ method: 'turn/started', params: { threadId, turn } });
  current.observeServer({ method: 'thread/settings/updated', params: { threadId, threadSettings: {
    cwd: outside, approvalsReviewer: 'user', environments: [{ environmentId: 'local', cwd: outside }],
  } } });
  current.observeServer({ id: 19, result: {} });
  current.observeServer({ id: 20, result: { turn } });
  assert.equal(current.observeServer(request(commandMethod, 21, { turnId: turn.id })), undefined);
});

test('an unexpected workspace change during a reviewer update invalidates the queued turn', () => {
  const current = tracker();
  const outside = cwd + '-outside';
  current.observeClient({ id: 19, method: 'thread/settings/update', params: { threadId, approvalsReviewer: 'auto_review' } });
  current.observeClient({ id: 20, method: 'turn/start', params: { threadId } });
  current.observeServer({ method: 'thread/settings/updated', params: { threadId, threadSettings: {
    cwd: outside, approvalsReviewer: 'auto_review', environments: [{ environmentId: 'local', cwd: outside }],
  } } });
  current.observeServer({ id: 20, result: { turn: { id: 'turn-2', status: 'inProgress' } } });
  assert.equal(current.observeServer(request(commandMethod, 21, { turnId: 'turn-2' })), undefined);
});

test('a rejected reviewer-only update preserves the confirmed workspace', () => {
  const current = tracker({ reviewer: 'auto_review' });
  current.observeClient({ id: 19, method: 'thread/settings/update', params: { threadId, approvalsReviewer: 'user' } });
  current.observeServer({ id: 19, error: { code: -32000, message: 'Setting was rejected' } });
  startTurn(current, { clientId: 20, id: 'turn-2' });
  assert.deepEqual(current.observeServer(request(commandMethod, 21, { turnId: 'turn-2' }))?.result, { decision: 'accept' });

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
    { type: 'skipped', generation: 1, kind: 'edit', reasonCode: 'audit_too_large' }]);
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
        peer.receive = message => control.receive(message);
        peer.send({ type: 'appServer', executable, status, bridgeRevision: BRIDGE_REVISION });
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

    const oldSocket = createConnection(chatPipe(pid));
    const oldPeer = new ChatPeer(oldSocket);
    const oldClosed = new Promise(resolve => oldPeer.onClose(resolve));
    oldSocket.once('connect', () => authenticateChatPeer(oldPeer, secret, 'relay', () => {
      oldPeer.send({ type: 'appServer', executable: codexExecutable, status: 'ready', bridgeRevision: BRIDGE_REVISION - 1 });
    }));
    await waitUntil(() => host.sessionIssue === 'bridge_unverified');
    host.toggle();
    assert.equal(host.active, false);
    assert.equal(host.connected, false);
    oldPeer.close();
    await oldClosed;

    const original = attach(codexExecutable);
    await waitUntil(() => host.connected && !host.changing);
    assert.equal(host.active, false);
    host.toggle();
    await waitUntil(() => host.active);
    original.propose(17);
    await waitUntil(() => audits.length === 1);
    assert.deepEqual(original.writes, [{ id: 17, result: { decision: 'accept' } }]);

    const staleSocket = createConnection(chatPipe(pid));
    const stalePeer = new ChatPeer(staleSocket);
    const staleClosed = new Promise(resolve => stalePeer.onClose(resolve));
    staleSocket.once('connect', () => authenticateChatPeer(stalePeer, secret, 'relay', () => {
      stalePeer.send({ type: 'appServer', executable: codexExecutable, status: 'ready' });
    }));
    await waitUntil(() => host.sessionIssue === 'bridge_unverified');
    assert.equal(host.active, false);
    assert.equal(host.connected, false);
    stalePeer.close();
    await staleClosed;
    await waitUntil(() => host.connected && !host.changing);
    assert.equal(host.active, false);
    host.toggle();
    await waitUntil(() => host.active);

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

test('Chat isolates windows, forwards MCP requests and handles visible automatic-review approvals',
  { skip: process.platform !== 'win32' }, async t => {
    const secret = 'ba'.repeat(32);
    const firstPid = process.pid + 1000000;
    const secondPid = firstPid + 1;
    const seen = [];
    const audited = [];
    const skipped = [];
    const window = pid => new ChatHost(secret, pid, codexExecutable, requested => requested === cwd,
      () => {}, audit => audited.push({ pid, ...audit }), () => seen.push('listener error'),
      record => skipped.push({ pid, ...record }));
    const first = window(firstPid);
    const second = window(secondPid);
    t.after(() => { first.dispose(); second.dispose(); });

    const attach = (pid, token) => {
      const socket = createConnection(chatPipe(pid));
      const peer = new ChatPeer(socket);
      const current = tracker({ onSkipped: diagnostic => controller.reportSkip(diagnostic),
        onReviewChanged: automatic => controller.reportReview(automatic) });
      const writes = [];
      const controller = new RelayApprovals(current, message => peer.send(message), (message, done) => {
        writes.push(message);
        done();
      }, () => true);
      socket.on('connect', () => authenticateChatPeer(peer, token, 'relay', () => {
        peer.receive = message => controller.receive(message);
        peer.send({ type: 'appServer', executable: codexExecutable, status: 'ready', bridgeRevision: BRIDGE_REVISION });
      }));
      peer.onClose(() => controller.close());
      t.after(() => peer.close());
      return { peer, writes, controller, current };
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

    a.current.observeServer(request(commandMethod, 31,
      { kind: { private: 'do-not-log' }, command: 'private command', reason: 'private reason' }));
    await waitUntil(() => skipped.length === 1);
    assert.deepEqual(skipped[0], { pid: firstPid, kind: 'command', reasonCode: 'unsupported_request',
      detailCode: 'invalid_command_kind' });
    assert.doesNotMatch(JSON.stringify(skipped[0]), /private|do-not-log/);

    const mcp = mcpRequest(30);
    assert.equal(a.current.observeServer(mcp), undefined);
    assert.equal(a.current.observeClient({ id: 30, result: { action: 'accept', content: null } }), true);
    assert.equal(a.writes.length, 1);
    assert.equal(audited.length, 1);

    startTurn(a.current, { clientId: 9, id: 'auto', approvalsReviewer: 'autoReview' });
    await waitUntil(() => first.hasAutoReview);
    assert.equal(second.hasAutoReview, false);
    a.controller.consider(a.current.observeServer(request(commandMethod, 33,
      { turnId: 'auto', kind: 'humanCommand', confirmationRequired: true })));
    await waitUntil(() => audited.length === 2);
    assert.deepEqual(a.writes.at(-1), { id: 33, result: { decision: 'accept' } });
    a.current.observeServer({ method: 'turn/completed', params: { threadId, turnId: 'auto' } });
    await waitUntil(() => !first.hasAutoReview);

    startTurn(a.current, { clientId: 10, id: 'sibling-turn', cwd: cwd + '-sibling' });
    a.controller.consider(a.current.observeServer(request(commandMethod, 34, { turnId: 'sibling-turn' })));
    await waitUntil(() => first.lastSkip === 'workspace_unverified');
    assert.deepEqual(skipped.at(-1), { pid: firstPid, kind: 'command', reasonCode: 'workspace_unverified' });
    assert.equal(a.current.observeClient({ id: 34, result: { decision: 'decline' } }), true);
    assert.equal(a.writes.length, 2);

    a.peer.close();
    await waitUntil(() => !first.connected && !first.active);
    assert.deepEqual(seen, []);
  });
