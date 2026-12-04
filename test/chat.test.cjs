const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createConnection } = require('node:net');
const { Readable, Writable } = require('node:stream');
const { setTimeout: delay } = require('node:timers/promises');
const { ChatApprovals } = require('../out/chatProtocol');
const { ChatHost, workspaceContains } = require('../out/chatHost');
const { ChatPeer, authenticateChatPeer, chatPipe, MAX_FRAME_BYTES } = require('../out/chatIpc');
const { RelayApprovals, forwardLines } = require('../out/chatRelay');

const cwd = 'C:\\fixture\\專案';
const threadId = 'thread-1';
const turnId = 'turn-1';
const commandMethod = 'item/commandExecution/requestApproval';

function startTurn(tracker, { clientId = 8, id = turnId, ...options } = {}) {
  tracker.observeClient({ id: clientId, method: 'turn/start', params: { threadId, ...options } });
  tracker.observeServer({ method: 'turn/started', params: { threadId, turn: { id, status: 'inProgress' } } });
  tracker.observeServer({ id: clientId, result: { turn: { id, status: 'inProgress' } } });
}

function tracker({ reviewer = 'user', environments = [{ environmentId: 'local', cwd }], defaultLocal = true } = {}) {
  const current = new ChatApprovals(() => defaultLocal);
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
  assert.deepEqual(delivered, [{ type: 'ack', generation: 1 }]);
  assert.equal(current.observeClient({ id: 17, result: { decision: 'accept' } }), true);
});

async function waitUntil(check) {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (check()) return;
    await delay(10);
  }
  assert.fail('Chat state did not converge');
}

test('Chat authenticates each window separately and disarms when its relay disconnects',
  { skip: process.platform !== 'win32' }, async t => {
    const secret = 'ba'.repeat(32);
    const firstPid = process.pid + 1000000;
    const secondPid = firstPid + 1;
    const seen = [];
    const audited = [];
    const window = pid => new ChatHost(secret, pid, requested => requested === cwd,
      () => {}, audit => audited.push({ pid, ...audit }), () => seen.push('listener error'));
    const first = window(firstPid);
    const second = window(secondPid);
    t.after(() => { first.dispose(); second.dispose(); });

    const attach = (pid, token) => {
      const socket = createConnection(chatPipe(pid));
      const peer = new ChatPeer(socket);
      const current = tracker();
      const writes = [];
      const controller = new RelayApprovals(current, message => peer.send(message), (message, done) => {
        writes.push(message);
        done();
      }, () => true);
      socket.on('connect', () => authenticateChatPeer(peer, token, 'relay', () => {
        peer.receive = message => controller.receive(message);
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
    assert.equal(audited[0].threadId, threadId);
    a.peer.close();
    await waitUntil(() => !first.connected && !first.active);
    assert.deepEqual(seen, []);
  });
