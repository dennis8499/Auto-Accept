const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { AutoAcceptSession } = require('../out/autoAcceptSession');
const { Clock, approval, frame } = require('./helpers.cjs');

function emitter() {
  const listeners = new Set();
  return {
    event(callback) { listeners.add(callback); return { dispose: () => listeners.delete(callback) }; },
    fire(event) { for (const callback of listeners) callback(event); },
  };
}

function execution(command = 'codex', readError) {
  const queue = [];
  let waiter;
  let ended = false;
  return {
    commandLine: { value: command },
    reads: 0,
    read() {
      this.reads++;
      if (readError) throw readError;
      return {
        [Symbol.asyncIterator]() { return this; },
        next() {
          if (queue.length) return Promise.resolve({ value: queue.shift(), done: false });
          if (ended) return Promise.resolve({ done: true });
          return new Promise((resolve, reject) => { waiter = { resolve, reject }; });
        },
        return() { return Promise.resolve({ done: true }); },
      };
    },
    write(value) {
      if (waiter) { const pending = waiter; waiter = undefined; pending.resolve({ value, done: false }); }
      else queue.push(value);
    },
    finish() {
      ended = true;
      if (waiter) { const pending = waiter; waiter = undefined; pending.resolve({ done: true }); }
    },
    fail(error) {
      ended = true;
      if (waiter) { const pending = waiter; waiter = undefined; pending.reject(error); }
    },
  };
}

function terminal(name, integrated = true) {
  return {
    name, shellIntegration: integrated ? {} : undefined, sends: [],
    sendText(...args) { this.sends.push(args); },
  };
}

function host(t, options = {}) {
  const clock = new Clock();
  const lines = [];
  const logs = [];
  const channels = [];
  let throwLogs = false;
  const warnings = [];
  const information = [];
  const invokedCommands = [];
  const created = [];
  const statusItems = [];
  const quickPicks = [];
  const commands = new Map();
  const events = Object.fromEntries([
    'active', 'close', 'start', 'end', 'integration', 'extensions', 'configuration', 'workspace', 'trust',
  ].map(name => [name, emitter()]));
  const status = { show() {}, dispose() {} };
  const a = terminal('A');
  const window = {
    activeTerminal: a,
    createOutputChannel(name, options) {
      channels.push({ name, log: options?.log });
      let disposed = false;
      const write = (level, line) => {
        if (throwLogs || disposed) throw new Error('log channel unavailable');
        lines.push(line);
        logs.push({ level, record: JSON.parse(line) });
      };
      return {
        info: line => write('info', line), warn: line => write('warn', line), error: line => write('error', line),
        dispose() { disposed = true; },
      };
    },
    createStatusBarItem(id) { statusItems.push(id); return status; },
    showQuickPick(items, pickerOptions) {
      return new Promise(choose => { quickPicks.push({ items, pickerOptions, choose }); });
    },
    showInformationMessage(text, ...actions) {
      return new Promise(choose => {
        information.push({ text, actions, choose });
      });
    },
    showWarningMessage: text => warnings.push(text),
    activeTextEditor: options.editorFolder ? { document: { uri: { scheme: 'file', path: '/editor/file.ts' } } } : undefined,
    createTerminal(creationOptions) {
      if (options.createError) throw options.createError;
      const value = terminal(creationOptions.name, false);
      value.creationOptions = creationOptions;
      value.show = () => {
        if (options.showError) throw options.showError;
        window.activeTerminal = value;
        events.active.fire(value);
      };
      value.dispose = () => { value.disposed = true; events.close.fire(value); };
      created.push(value);
      return value;
    },
    onDidChangeActiveTerminal: events.active.event,
    onDidCloseTerminal: events.close.event,
    onDidStartTerminalShellExecution: events.start.event,
    onDidEndTerminalShellExecution: events.end.event,
    onDidChangeTerminalShellIntegration: events.integration.event,
  };
  const vscode = {
    window, StatusBarAlignment: { Right: 1 }, ThemeColor: class { constructor(id) { this.id = id; } },
    env: { uiKind: 1 }, UIKind: { Desktop: 1 }, ConfigurationTarget: { Global: 1 },
    TerminalExitReason: { Unknown: 0, Shutdown: 1, Process: 2, User: 3, Extension: 4 },
    extensions: {
      getExtension: id => id === 'openai.chatgpt' ? options.chatSetup?.extension : undefined,
      onDidChange: events.extensions.event,
    },
    workspace: {
      isTrusted: true, workspaceFolders: options.folders, getWorkspaceFolder: () => options.editorFolder,
      onDidChangeWorkspaceFolders: events.workspace.event, onDidGrantWorkspaceTrust: events.trust.event,
      onDidChangeConfiguration: events.configuration.event,
      getConfiguration: section => ({
        get: () => undefined,
        inspect: key => ({ globalValue: options.chatSetup?.settings[`${section}.${key}`] }),
      }),
    },
    commands: {
      registerCommand(name, callback) { commands.set(name, callback); return { dispose: () => commands.delete(name) }; },
      async executeCommand(...args) {
        invokedCommands.push(args);
        if (options.commandError) throw options.commandError;
        return commands.get(args[0])?.(...args.slice(1));
      },
    },
  };
  const exports = {};
  const compiled = path.resolve(__dirname, '../out/extension.js');
  vm.runInNewContext(fs.readFileSync(compiled, 'utf8'), {
    exports,
    require(id) {
      if (id.startsWith('node:')) return require(id);
      if (id === 'vscode') return vscode;
      if (id === './autoAcceptSession') return {
        AutoAcceptSession: class extends AutoAcceptSession {
          constructor(send, report) {
            if (options.sessionError) throw options.sessionError;
            super(send, report, clock.scheduler);
          }
        },
      };
      if (id === './chatExtension' && options.connectedChat) return {
        activateChat(api, _context, _audit, change) {
          let active = false;
          const toggle = api.commands.registerCommand('codexAutoAccept.toggleChat', () => { active = !active; change(); });
          return {
            getStatus: () => ({ label: active ? 'ON' : 'OFF', detail: 'Chat 已連線。', active, canRestore: true, action: 'toggle' }),
            dispose: () => toggle.dispose(),
          };
        },
      };
      return require(path.resolve(__dirname, '../out', id));
    },
    process: { platform: options.platform ?? 'win32', env: { SystemRoot: 'C:\\Windows' } },
    setTimeout: clock.scheduler.set,
    clearTimeout: clock.scheduler.clear,
  }, { filename: compiled });
  const context = {
    subscriptions: [],
    asAbsolutePath: relative => path.join('C:\\extension space & %LITERAL% ! ^ (中文)', relative),
    globalStorageUri: options.chatSetup && { scheme: 'vscode-userdata', fsPath: options.chatSetup.storage },
  };
  exports.activate(context);
  t.after(() => exports.deactivate());
  return {
    a, clock, lines, logs, channels, warnings, information, invokedCommands, created, events, status, window, statusItems, quickPicks,
    records: event => logs.map(log => log.record).filter(record => !event || record.event === event),
    failLogs: () => { throwLogs = true; },
    toggle: () => commands.get('codexAutoAccept.toggle')(),
    recoverChat: () => commands.get('codexAutoAccept.recoverChat')(),
    openMenu: () => commands.get(status.command)(),
    startCmd: () => commands.get('codexAutoAccept.startCmd')(),
    start: (value, target = a) => events.start.fire({ terminal: target, execution: value }),
    end: (value, target = a, exitCode = 0) => events.end.fire({ terminal: target, execution: value, exitCode }),
    deactivate: () => exports.deactivate(),
    reactivate: () => exports.activate(context),
  };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test('Terminal parser preserves Unicode audit content after a split synchronized frame', async t => {
  const h = host(t);
  const current = execution();
  const action = 'echo "中文 🧪 e\u0301 \ud800"';
  const output = frame(approval('command', action));
  const split = output.lastIndexOf('\x1b[?2026l') + 4;
  h.start(current);
  h.toggle();
  current.write(output.slice(0, split));
  await settle();
  h.clock.advance(200);
  assert.deepEqual(h.a.sends, []);

  current.write(output.slice(split));
  await settle();
  h.clock.advance(120);
  assert.deepEqual(h.a.sends, [['y', false]]);
  assert.deepEqual(h.records('approval.sent').map(record => record.content), [
    '  Would you like to run the following command?\n\n  Reason: requested operation\n\n  $ ' + action,
  ]);
  current.finish();
});

test('A terminal initialization failure disables the terminal and leaves Chat usable', async t => {
  const h = host(t, { connectedChat: true, sessionError: new Error('test initialization failure') });
  const current = execution();
  h.toggle();
  assert.match(h.status.text, /CLI 等待.* · Chat OFF$/);
  h.start(current);
  assert.match(h.status.text, /CLI OFF · Chat OFF$/);
  assert.match(h.records('watch.error')[0].reason, /終端監看初始化失敗.*test initialization failure/);
  assert.equal(h.records('watch.error').length, 1);
  assert.equal(h.records('session.started').length, 0);
  assert.deepEqual(h.a.sends, []);

  const open = h.openMenu();
  const menu = h.quickPicks.at(-1);
  menu.choose(menu.items[1]);
  await open;
  assert.match(h.status.text, /CLI OFF · Chat ON$/);
});

test('A parser failure during delayed confirmation cancels input and disposes the screen', async t => {
  const { TerminalScreen } = require('../out/terminalScreen');
  const original = TerminalScreen.prototype.inspect;
  let trap = false;
  t.mock.method(TerminalScreen.prototype, 'inspect', function () {
    if (trap) throw new Error('test parser failure');
    return original.call(this);
  });
  const release = t.mock.method(TerminalScreen.prototype, 'dispose');
  const h = host(t);
  const current = execution();
  h.start(current);
  h.toggle();
  current.write(frame(approval()));
  await settle();
  h.clock.advance(119);
  trap = true;
  h.clock.advance(1);

  assert.match(h.status.text, /CLI OFF/);
  assert.match(h.records('watch.error')[0].reason, /終端解析失敗.*test parser failure/);
  assert.equal(h.records('watch.error').length, 1);
  assert.equal(h.records('session.stopped').length, 1);
  assert.equal(release.mock.callCount(), 1);
  h.clock.advance(300);
  assert.deepEqual(h.a.sends, []);
  assert.equal(h.records('approval.sent').length, 0);
  current.finish();
});

test('A terminal parser limit stops processing later frames in the same chunk', async t => {
  const h = host(t);
  const current = execution();
  h.start(current);
  h.toggle();
  current.write(frame('x'.repeat(4097)) + frame(approval()));
  await settle();
  h.clock.advance(300);
  assert.match(h.status.text, /CLI OFF/);
  assert.deepEqual(h.records('watch.error').map(record => record.reason), ['終端單行內容超過解析上限']);
  assert.deepEqual(h.a.sends, []);
  current.finish();
});

test('One status bar menu switches the current CLI terminal and Chat independently', async t => {
  const h = host(t, { connectedChat: true });
  const session = execution();
  h.start(session);
  assert.deepEqual(h.statusItems, ['codexAutoAccept.status']);
  assert.equal(h.status.command, 'codexAutoAccept.openMenu');
  assert.match(h.status.text, /CLI OFF · Chat OFF$/);

  const openChat = h.openMenu();
  const chatMenu = h.quickPicks.at(-1);
  assert.deepEqual(Array.from(chatMenu.items, item => item.label), [
    'Codex CLI', 'Codex Chat', '以 CMD 啟動 Codex', '復原 Codex Chat…',
  ]);
  chatMenu.choose(chatMenu.items[1]);
  await openChat;
  assert.match(h.status.text, /CLI OFF · Chat ON$/);
  assert.equal(h.records('autoAccept.enabled').length, 0);

  const openCli = h.openMenu();
  const cliMenu = h.quickPicks.at(-1);
  cliMenu.choose(cliMenu.items[0]);
  await openCli;
  assert.match(h.status.text, /CLI ON · Chat ON$/);
  assert.deepEqual(h.invokedCommands, [['codexAutoAccept.toggleChat']]);
  assert.equal(h.records('autoAccept.enabled').length, 1);
  session.finish();
});

test('Chat recovery offers repair and official restore without acting until selected', async t => {
  const h = host(t, { connectedChat: true });
  const repair = h.recoverChat();
  let recovery = h.quickPicks.at(-1);
  assert.deepEqual(Array.from(recovery.items, item => item.label), [
    '修復 Auto-Accept', '還原官方 Codex Chat',
  ]);
  recovery.choose(recovery.items[0]);
  await repair;
  assert.deepEqual(h.invokedCommands, [['codexAutoAccept.configureChat']]);

  const restore = h.recoverChat();
  recovery = h.quickPicks.at(-1);
  recovery.choose(recovery.items[1]);
  await restore;
  assert.deepEqual(h.invokedCommands, [
    ['codexAutoAccept.configureChat'], ['codexAutoAccept.restoreChat'],
  ]);

  const cancel = h.recoverChat();
  recovery = h.quickPicks.at(-1);
  recovery.choose(undefined);
  await cancel;
  assert.equal(h.invokedCommands.length, 2);
});

test('Canceling the status menu or switching terminals before selection leaves both modes OFF', async t => {
  const h = host(t, { connectedChat: true });
  const canceled = h.openMenu();
  h.quickPicks.at(-1).choose(undefined);
  await canceled;
  assert.match(h.status.text, /CLI OFF · Chat OFF$/);
  assert.equal(h.records('autoAccept.enabled').length, 0);
  assert.deepEqual(h.invokedCommands, []);

  const stale = h.openMenu();
  const menu = h.quickPicks.at(-1);
  const b = terminal('B');
  h.window.activeTerminal = b;
  h.events.active.fire(b);
  menu.choose(menu.items[0]);
  await stale;
  assert.match(h.status.text, /CLI OFF · Chat OFF$/);
  assert.match(h.information.at(-1).text, /終端狀態已變更/);
  assert.equal(h.records('autoAccept.enabled').length, 0);
  assert.deepEqual(h.invokedCommands, []);
});

test('The Chat menu updates when the official extension or CLI settings change', {
  skip: process.platform !== 'win32' || process.arch !== 'x64',
}, async t => {
  const scratch = fs.realpathSync.native(os.tmpdir());
  const base = fs.mkdtempSync(path.join(scratch, 'auto-accept-menu-'));
  t.after(() => {
    if (path.dirname(fs.realpathSync.native(base)) === scratch) fs.rmSync(base, { recursive: true, force: true });
  });
  const extensionPath = path.join(base, 'openai.chatgpt');
  const version = '91.0.2';
  const bin = path.join(extensionPath, 'bin', 'windows-x86_64');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'codex.exe'), '');
  fs.writeFileSync(path.join(extensionPath, 'package.json'), JSON.stringify({
    publisher: 'openai', name: 'chatgpt', version,
  }));
  const chatSetup = { storage: path.join(base, 'storage'), settings: {} };
  const h = host(t, { chatSetup, folders: [{ uri: { scheme: 'file', fsPath: base } }] });
  assert.match(h.status.text, /Chat 找不到$/);
  const missing = h.openMenu();
  const menu = h.quickPicks.at(-1);
  assert.match(menu.items[1].description, /找不到.*查看擴充套件/);
  menu.choose(menu.items[1]);
  await missing;
  assert.deepEqual(h.invokedCommands, [['workbench.extensions.search', '@id:openai.chatgpt']]);

  chatSetup.extension = { packageJSON: { version }, extensionPath };
  h.events.extensions.fire();
  assert.match(h.status.text, /Chat 未設定$/);
  assert.ok(h.status.tooltip.includes(version));

  chatSetup.settings['chatgpt.cliExecutable'] = 'C:\\custom\\codex.exe';
  h.events.configuration.fire({ affectsConfiguration: key => key === 'chatgpt.cliExecutable' });
  assert.match(h.status.text, /Chat 設定衝突$/);
  assert.match(h.status.tooltip, /chatgpt\.cliExecutable/);

  chatSetup.settings['chatgpt.cliExecutable'] = path.join(chatSetup.storage, 'chat', 'v1-2Su2FM', 'chat-launcher.exe');
  h.events.configuration.fire({ affectsConfiguration: key => key === 'chatgpt.cliExecutable' });
  assert.match(h.status.text, /Chat 更新中$/);
  for (let attempt = 0; attempt < 100 && !h.status.text.endsWith('Chat 更新失敗'); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.match(h.status.text, /Chat 更新失敗$/);
  const repair = h.openMenu();
  const actions = h.quickPicks.at(-1);
  assert.match(actions.items[1].description, /復原選項/);
  actions.choose(actions.items[1]);
  await settle();
  const recovery = h.quickPicks.at(-1);
  assert.deepEqual(Array.from(recovery.items, item => item.label), [
    '修復 Auto-Accept', '還原官方 Codex Chat',
  ]);
  recovery.choose(undefined);
  await repair;

  chatSetup.settings['chatgpt.cliExecutable'] = undefined;
  fs.unlinkSync(path.join(bin, 'codex.exe'));
  h.events.extensions.fire();
  assert.match(h.status.text, /Chat 找不到執行檔$/);
});

test('CMD command creates a transient Windows terminal with an unexpanded launcher path and defaults OFF', t => {
  const h = host(t);
  h.startCmd();
  assert.equal(h.created.length, 1);
  const [cmd] = h.created;
  assert.equal(cmd.creationOptions.name, 'Codex (CMD)');
  assert.equal(cmd.creationOptions.shellPath, 'C:\\Windows\\System32\\cmd.exe');
  assert.equal(cmd.creationOptions.shellArgs, '/d /s /v:off /c ""%CODEX_AUTO_ACCEPT_CMD_LAUNCHER%""');
  assert.equal(cmd.creationOptions.env.CODEX_AUTO_ACCEPT_CMD_LAUNCHER,
    path.join('C:\\extension space & %LITERAL% ! ^ (中文)', 'resources/cmd-launcher.cmd'));
  assert.equal(cmd.creationOptions.cwd, require('node:os').homedir());
  assert.equal(cmd.creationOptions.isTransient, true);
  assert.match(h.status.tooltip, /^Codex CLI · OFF\n/);
  assert.equal(h.records('autoAccept.enabled').length, 0);
  h.toggle();
  assert.match(h.status.tooltip, /^Codex CLI · 等待 Codex\n/);
  assert.match(h.status.tooltip, /CMD 啟動器/);
  assert.equal(h.information.length, 0);
});

test('CMD working directory prefers the active editor workspace then the first workspace', t => {
  const first = { uri: { fsPath: 'C:\\first' } };
  const editorFolder = { uri: { fsPath: 'C:\\second' } };
  const withEditor = host(t, { folders: [first, editorFolder], editorFolder });
  withEditor.startCmd();
  assert.equal(withEditor.created[0].creationOptions.cwd, editorFolder.uri);
  const noEditor = host(t, { folders: [first, editorFolder] });
  noEditor.startCmd();
  assert.equal(noEditor.created[0].creationOptions.cwd, first.uri);
});

test('CMD launch rejects non-Windows hosts and reports createTerminal failures', t => {
  const nonWindows = host(t, { platform: 'linux' });
  nonWindows.startCmd();
  assert.equal(nonWindows.created.length, 0);
  assert.match(nonWindows.information[0].text, /Windows 擴充套件主機/);
  assert.equal(nonWindows.clock.tasks.size, 0);
  const failed = host(t, { createError: new Error('shell missing') });
  failed.startCmd();
  assert.match(failed.warnings[0], /CMD 終端啟動失敗.*shell missing/);
  assert.equal(failed.records('watch.error').length, 1);
  assert.equal(failed.clock.tasks.size, 0);
  const hidden = host(t, { showError: new Error('cannot show') });
  hidden.startCmd();
  assert.match(hidden.warnings[0], /cannot show/);
  assert.equal(hidden.created[0].disposed, true);
  assert.equal(hidden.clock.tasks.size, 0);
});

test('CMD startup timeout disables approval while a recognized session cancels its timer', async t => {
  const stalled = host(t);
  stalled.startCmd();
  stalled.toggle();
  stalled.clock.advance(15000);
  assert.match(stalled.status.tooltip, /^Codex CLI · OFF\n/);
  assert.match(stalled.warnings[0], /CMD 啟動器未能接上/);
  assert.equal(stalled.clock.tasks.size, 0);
  stalled.created[0].exitStatus = { code: 1, reason: 2 };
  stalled.events.close.fire(stalled.created[0]);
  assert.equal(stalled.warnings.length, 1);
  assert.equal(stalled.records('watch.error').length, 1);

  const h = host(t);
  h.startCmd();
  const cmd = h.created[0];
  const running = execution();
  h.start(running, cmd);
  assert.equal(h.clock.tasks.size, 0);
  running.write(frame(approval()));
  await settle();
  h.clock.advance(200);
  assert.equal(cmd.sends.length, 0);
  h.toggle();
  h.clock.advance(120);
  assert.deepEqual(cmd.sends, [['y', false]]);
  h.clock.advance(15000);
  assert.equal(h.warnings.length, 0);
});

test('CMD closes without an end marker cancel pending input and record the process exit code', async t => {
  const h = host(t);
  h.startCmd();
  const cmd = h.created[0];
  h.toggle();
  const running = execution();
  h.start(running, cmd);
  running.write(frame(approval()));
  await settle();
  h.clock.advance(60);
  cmd.exitStatus = { code: 7, reason: 2 };
  h.events.close.fire(cmd);
  h.clock.advance(20000);
  assert.equal(cmd.sends.length, 0);
  assert.match(h.status.tooltip, /^Codex CLI · OFF\n/);
  assert.equal(h.clock.tasks.size, 0);
  assert.equal(h.records('session.stopped').at(-1).exitCode, 7);
  assert.equal(h.records('terminal.closed').at(-1).exitCode, 7);
  assert.equal(h.warnings.length, 0);
});

test('missing Codex and early CMD process failures report actionable errors; user close stays quiet', t => {
  for (const [code, reason, warning] of [[9009, 2, /找不到可執行的 Codex/], [1, 2, /結束碼 1/], [1, 0, /結束碼 1/], [undefined, 3, undefined]]) {
    const h = host(t);
    h.startCmd();
    h.toggle();
    const cmd = h.created[0];
    cmd.exitStatus = { code, reason };
    h.events.close.fire(cmd);
    h.clock.advance(20000);
    assert.equal(h.clock.tasks.size, 0);
    assert.match(h.status.tooltip, /^Codex CLI · OFF\n/);
    assert.equal(h.warnings.length, warning ? 1 : 0);
    if (warning) assert.match(h.warnings[0], warning);
  }
});

test('deactivation cancels CMD startup timers without reviving auto-approval', t => {
  const h = host(t);
  h.startCmd();
  h.toggle();
  h.deactivate();
  h.clock.advance(20000);
  assert.equal(h.clock.tasks.size, 0);
  assert.equal(h.warnings.length, 0);
  assert.equal(h.created[0].sends.length, 0);
});

test('ON requires a watched execution; arming an existing terminal shows restart guidance', async t => {
  const h = host(t);
  assert.match(h.status.tooltip, /^Codex CLI · OFF\n/);
  h.toggle();
  assert.match(h.status.tooltip, /^Codex CLI · 等待 Codex\n/);
  assert.match(h.status.tooltip, /重新執行 codex/);
  assert.match(h.lines.at(-1), /等待下一個可監看/);
  const running = execution();
  h.start(running);
  assert.match(h.status.tooltip, /^Codex CLI · ON\n/);
  running.write(frame(approval()));
  await settle();
  h.clock.advance(120);
  assert.deepEqual(h.a.sends, [['y', false]]);
  h.end(running);
  assert.match(h.status.tooltip, /^Codex CLI · 等待 Codex\n/);
});

test('waiting for shell integration precedes waiting for Codex', t => {
  const h = host(t);
  h.a.shellIntegration = undefined;
  h.toggle();
  assert.match(h.status.tooltip, /^Codex CLI · 等待 Shell Integration\n/);
  assert.match(h.status.tooltip, /Shell Integration/);
  h.clock.advance(1000);
  assert.deepEqual(h.a.sends, []);
  h.a.shellIntegration = {};
  h.events.integration.fire({ terminal: h.a });
  const count = h.lines.length;
  for (let index = 0; index < 5; index++) h.events.integration.fire({ terminal: h.a });
  assert.equal(h.lines.length, count);
  assert.match(h.status.tooltip, /^Codex CLI · 等待 Codex\n/);
});

test('the Windows profile picker leaves the new terminal OFF until explicitly armed', async t => {
  const h = host(t);
  h.a.shellIntegration = undefined;
  h.toggle();
  const [notification] = h.information;
  assert.match(notification.text, /PowerShell 7/);
  assert.deepEqual(notification.actions, ['選擇終端設定檔']);
  notification.choose(notification.actions[0]);
  await settle();
  assert.deepEqual(h.invokedCommands, [['workbench.action.terminal.newWithProfile']]);

  const replacement = terminal('PowerShell 7');
  h.window.activeTerminal = replacement;
  h.events.active.fire(replacement);
  assert.match(h.status.tooltip, /^Codex CLI · OFF\n/);
  const running = execution();
  h.start(running, replacement);
  running.write(frame(approval()));
  await settle();
  h.clock.advance(120);
  assert.deepEqual(replacement.sends, []);

  h.toggle();
  assert.match(h.status.tooltip, /^Codex CLI · ON\n/);
  h.clock.advance(120);
  assert.deepEqual(replacement.sends, [['y', false]]);
  assert.deepEqual(h.a.sends, []);
  running.finish();
});

test('dismissing the recovery notification keeps the terminal waiting', async t => {
  const h = host(t);
  h.a.shellIntegration = undefined;
  h.toggle();
  h.information[0].choose(undefined);
  await settle();
  assert.deepEqual(h.invokedCommands, []);
  assert.match(h.status.tooltip, /^Codex CLI · 等待 Shell Integration\n/);
  assert.deepEqual(h.a.sends, []);
});

test('same-name terminals keep distinct recovery notifications after one closes', async t => {
  const h = host(t);
  const first = terminal('PowerShell 7', false);
  const second = terminal(first.name, false);

  h.window.activeTerminal = first;
  h.toggle();
  const [firstEnabled] = h.records('autoAccept.enabled');
  const firstLabel = new RegExp('終端 #' + firstEnabled.terminalId + '\\b');
  assert.match(h.status.tooltip, firstLabel);

  h.window.activeTerminal = second;
  h.toggle();
  const [, secondEnabled] = h.records('autoAccept.enabled');
  const secondLabel = new RegExp('終端 #' + secondEnabled.terminalId + '\\b');
  assert.notEqual(firstEnabled.terminalId, secondEnabled.terminalId);
  assert.match(h.status.tooltip, secondLabel);
  const [firstNotice, secondNotice] = h.information;
  assert.notEqual(firstNotice.text, secondNotice.text);
  assert.match(firstNotice.text, firstLabel);
  assert.match(secondNotice.text, secondLabel);

  h.events.close.fire(second);
  h.window.activeTerminal = first;
  h.events.active.fire(first);
  assert.match(h.status.tooltip, firstLabel);
  secondNotice.choose(secondNotice.actions[0]);
  await settle();
  assert.deepEqual(h.invokedCommands, []);
  firstNotice.choose(firstNotice.actions[0]);
  await settle();
  assert.deepEqual(h.invokedCommands, [['workbench.action.terminal.newWithProfile']]);

  h.clock.advance(1000);
  assert.deepEqual(first.sends, []);
  assert.deepEqual(second.sends, []);
  h.toggle();
  h.toggle();
  assert.equal(h.records('autoAccept.enabled').at(-1).terminalId, firstEnabled.terminalId);
  assert.equal(h.information.at(-1).text, firstNotice.text);
});

for (const [reason, invalidate] of [
  ['terminal close', h => h.events.close.fire(h.a)],
  ['disarming', h => h.toggle()],
  ['extension deactivation', h => h.deactivate()],
]) {
  test('the recovery notification becomes inactive after ' + reason, async t => {
    const h = host(t);
    h.a.shellIntegration = undefined;
    h.toggle();
    const [notification] = h.information;
    assert.deepEqual(notification.actions, ['選擇終端設定檔']);
    invalidate(h);
    notification.choose(notification.actions[0]);
    await settle();
    assert.deepEqual(h.invokedCommands, []);
    assert.deepEqual(h.a.sends, []);
  });
}

test('a failed profile picker gives terminal dropdown guidance', async t => {
  const h = host(t, { commandError: new Error('picker unavailable') });
  h.a.shellIntegration = undefined;
  h.toggle();
  const [notification] = h.information;
  notification.choose(notification.actions[0]);
  await settle();
  assert.deepEqual(h.invokedCommands, [['workbench.action.terminal.newWithProfile']]);
  assert.equal(h.warnings.length, 1);
  assert.match(h.warnings[0], /終端下拉選單.*PowerShell 7/);
  assert.match(h.status.tooltip, /^Codex CLI · 等待 Shell Integration\n/);
  assert.deepEqual(h.a.sends, []);
});

test('non-Windows terminals wait for shell integration without the profile picker', t => {
  const h = host(t, { platform: 'linux' });
  h.a.shellIntegration = undefined;
  h.toggle();
  assert.match(h.status.tooltip, /^Codex CLI · 等待 Shell Integration\n/);
  assert.match(h.information[0].text, /Shell Integration/);
  assert.deepEqual(h.information[0].actions, []);
});

test('duplicate execution starts preserve pending input and never reread or resend', async t => {
  const h = host(t);
  h.toggle();
  const running = execution();
  h.start(running);
  running.write(frame(approval()));
  await settle();
  h.clock.advance(60);
  running.commandLine.value = '';
  h.start(running);
  h.clock.advance(60);
  assert.equal(running.reads, 1);
  assert.equal(h.a.sends.length, 1);
  h.start(running);
  running.write(frame(approval()));
  await settle();
  h.clock.advance(500);
  assert.equal(h.a.sends.length, 1);
  assert.match(h.status.tooltip, /^Codex CLI · ON\n/);
});

test('replacement by a non-Codex command cancels stale input and visibly waits', async t => {
  const h = host(t);
  h.toggle();
  const running = execution();
  h.start(running);
  running.write(frame(approval()));
  await settle();
  h.clock.advance(60);
  const shellCommand = execution('git status');
  h.start(shellCommand);
  h.clock.advance(1000);
  assert.equal(h.a.sends.length, 0);
  assert.equal(shellCommand.reads, 0);
  assert.match(h.status.tooltip, /^Codex CLI · 等待 Codex\n/);
  assert.ok(h.lines.some(line => line.includes('監看已被另一個指令取代')));
  assert.match(h.status.tooltip, /不是可辨識的 Codex/);
  assert.ok(!h.lines.some(line => line.includes('git status')));
});

test('a new Codex execution survives stale end events and errors from its predecessor', async t => {
  const h = host(t);
  h.toggle();
  const old = execution();
  h.start(old);
  old.write(frame(approval()));
  await settle();
  h.clock.advance(60);
  const current = execution('codex resume --last');
  h.start(current);
  h.end(old);
  old.fail(new Error('old stream failed'));
  current.write(frame(approval('command', 'node --version')));
  await settle();
  h.clock.advance(120);
  assert.deepEqual(h.a.sends, [['y', false]]);
  assert.match(h.status.tooltip, /^Codex CLI · ON\n/);
  assert.equal(h.warnings.length, 0);
  assert.equal(h.records('watch.error').length, 0);
  assert.equal(h.records('approval.sent').length, 1);
});

test('stream completion cancels pending input even before a shell end event arrives', async t => {
  const h = host(t);
  h.toggle();
  const running = execution();
  h.start(running);
  running.write(frame(approval()));
  await settle();
  running.finish();
  await settle();
  h.clock.advance(1000);
  assert.equal(h.a.sends.length, 0);
  h.end(running);
  assert.equal(h.records('session.stopped').length, 1);
  assert.match(h.status.tooltip, /^Codex CLI · 等待 Codex\n/);
  assert.match(h.lines.at(-1), /輸出串流已結束/);
});

test('matching shell end and terminal close events cancel pending approvals', async t => {
  for (const stop of ['end', 'close']) {
    const h = host(t);
    h.toggle();
    const running = execution();
    h.start(running);
    running.write(frame(approval()));
    await settle();
    if (stop === 'end') h.end(running);
    else h.events.close.fire(h.a);
    h.clock.advance(1000);
    assert.equal(h.a.sends.length, 0);
    assert.match(h.status.tooltip, stop === 'end' ? /^Codex CLI · 等待 Codex\n/ : /^Codex CLI · OFF\n/);
  }
});

test('synchronous and asynchronous read failures turn OFF and cannot appear ON when rearmed', async t => {
  for (const managedCmd of [false, true]) {
    for (const sync of [true, false]) {
      const h = host(t);
      if (managedCmd) h.startCmd();
      const target = managedCmd ? h.created[0] : h.a;
      h.toggle();
      const running = execution('codex', sync ? new Error('read failed') : undefined);
      h.start(running, target);
      if (!sync) { running.fail(new Error('stream failed')); await settle(); }
      assert.match(h.status.tooltip, /^Codex CLI · OFF\n/);
      assert.equal(h.warnings.length, 1);
      h.toggle();
      assert.match(h.status.tooltip, /^Codex CLI · 等待 Codex\n/);
      h.start(running, target);
      assert.equal(running.reads, 1);
      assert.equal(h.clock.tasks.size, 0);
    }
  }
});

test('send failures turn OFF, dispose the failed session and do not retry', async t => {
  for (const managedCmd of [false, true]) {
    const h = host(t);
    if (managedCmd) h.startCmd();
    const target = managedCmd ? h.created[0] : h.a;
    target.sendText = () => { throw new Error('terminal closed'); };
    h.toggle();
    const running = execution();
    h.start(running, target);
    running.write(frame(approval()));
    await settle();
    h.clock.advance(120);
    assert.match(h.status.tooltip, /^Codex CLI · OFF\n/);
    assert.equal(h.warnings.length, 1);
    const [failure] = h.records('watch.error');
    assert.equal(failure.kind, 'command');
    assert.ok(failure.content.includes('$ echo hello'));
    assert.equal(h.records('approval.sent').length, 0);
    assert.equal(h.clock.tasks.size, 0);
    h.toggle();
    running.write(frame(approval()));
    await settle();
    h.clock.advance(1000);
    assert.equal(h.warnings.length, 1);
    assert.match(h.status.tooltip, /^Codex CLI · 等待 Codex\n/);
  }
});

test('native audit messages are single-line JSON with current operation content for all five kinds', async t => {
  const h = host(t);
  h.a.name = 'Terminal "A"\\path\nsecond\u2028third\u2029fourth';
  h.toggle();
  const running = execution();
  h.start(running);
  const detail = '  detail: "quoted" \\path\r\n      continued\u2028separator';
  for (const kind of ['command', 'edit', 'network', 'input', 'permissions']) {
    running.write(frame(approval(kind, 'echo "hello"', detail)));
    await settle();
    h.clock.advance(120);
  }
  assert.deepEqual(h.channels, [{ name: 'Codex Auto-Accept', log: true }]);
  const sent = h.records('approval.sent');
  assert.equal(sent.length, 5);
  assert.equal(h.a.sends.length, 5);
  assert.deepEqual(sent.map(record => record.kind), ['command', 'edit', 'network', 'input', 'permissions']);
  for (const record of sent) {
    assert.equal(record.terminalName, h.a.name);
    assert.equal(record.timestamp, new Date(record.timestamp).toISOString());
    assert.match(record.runId, /^[0-9a-f-]{36}$/);
    assert.ok(record.content.includes(detail.replace(/\r\n/g, '\n')));
    assert.ok(record.content.includes('Reason: requested operation'));
    assert.ok(!record.content.includes('Yes, proceed'));
    assert.ok(!record.content.includes('Press enter to confirm'));
  }
  assert.equal(new Set(sent.map(record => record.terminalId)).size, 1);
  assert.equal(new Set(sent.map(record => record.sessionId)).size, 1);
  assert.equal(new Set(h.records().map(record => record.runId)).size, 1);
  assert.ok(h.lines.every(line => !/[\r\n\u2028\u2029]/.test(line)));
  assert.ok(h.logs.every(log => log.level === 'info'));
});

test('spaced command titles send one y and retain the original review write content in audit JSON', async t => {
  const h = host(t);
  h.toggle();
  const running = execution();
  h.start(running);
  const reason = 'Do you want to allow writing the second fixed read batch into the owned review context?';
  const card = approval('command', 'Set-Content -LiteralPath "...."')
    .replace('  Reason: requested operation', '  Environment: local\r\n  Reason: ' + reason);
  running.write(frame(card));
  await settle();
  h.clock.advance(60);
  running.write(frame(card.replace('command?', 'command ?')));
  await settle();
  h.clock.advance(60);

  assert.deepEqual(h.a.sends, [['y', false]]);
  const [record] = h.records('approval.sent');
  assert.equal(h.records('approval.sent').length, 1);
  assert.equal(record.kind, 'command');
  assert.equal(record.content, [
    '  Would you like to run the following command ?', '',
    '  Environment: local', '  Reason: ' + reason, '',
    '  $ Set-Content -LiteralPath "...."',
  ].join('\n'));
  assert.equal(h.records('approval.skipped').length, 0);
});

test('same-name terminals and consecutive executions have distinct audit identities', t => {
  const h = host(t);
  const first = execution();
  h.toggle();
  h.start(first);
  h.end(first, h.a, 7);
  h.end(first, h.a, 7);
  const second = execution('codex resume --last');
  h.start(second);
  const b = terminal(h.a.name);
  h.window.activeTerminal = b;
  h.toggle();
  h.start(execution(), b);
  const started = h.records('session.started');
  assert.equal(started.length, 3);
  assert.equal(new Set(started.map(record => record.sessionId)).size, 3);
  assert.equal(started[0].terminalId, started[1].terminalId);
  assert.notEqual(started[0].terminalId, started[2].terminalId);
  assert.equal(started[0].terminalName, started[2].terminalName);
  assert.equal(started[1].mode, 'resume');
  const [stopped] = h.records('session.stopped');
  assert.equal(h.records('session.stopped').length, 1);
  assert.equal(stopped.sessionId, started[0].sessionId);
  assert.equal(stopped.exitCode, 7);
  h.toggle();
  assert.equal(h.records('autoAccept.disabled').at(-1).terminalId, started[2].terminalId);
});

test('repaints log one approval, while a later resolved identical operation logs again', async t => {
  const h = host(t);
  h.toggle();
  const running = execution();
  h.start(running);
  for (let index = 0; index < 4; index++) {
    running.write(frame(approval()));
    await settle();
    h.clock.advance(200);
  }
  assert.equal(h.records('approval.sent').length, 1);
  running.write(frame('Working...') + frame(approval()));
  await settle();
  h.clock.advance(120);
  assert.equal(h.records('approval.sent').length, 2);
  assert.equal(h.a.sends.length, 2);
});

test('unsupported cards log one warning per request and read errors log at error level', async t => {
  const h = host(t);
  h.toggle();
  const running = execution();
  h.start(running);
  for (let index = 0; index < 3; index++) {
    running.write(frame(approval().replace('proceed (y)', 'proceed (q)')));
    await settle();
    h.clock.advance(200);
  }
  const skipped = h.logs.filter(log => log.record.event === 'approval.skipped');
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].level, 'warn');
  assert.match(skipped[0].record.reason, /快捷鍵未知/);
  running.fail(new Error('read failed'));
  await settle();
  const failure = h.logs.find(log => log.record.event === 'watch.error');
  assert.equal(failure.level, 'error');
  assert.equal(failure.record.sessionId, skipped[0].record.sessionId);
  assert.equal(h.records('autoAccept.disabled').length, 1);
  assert.equal(h.records('approval.sent').length, 0);
});

test('log channel failures do not change successful sends or retry failed sends', async t => {
  for (const sendFails of [false, true]) {
    const h = host(t);
    h.toggle();
    const running = execution();
    h.start(running);
    h.failLogs();
    if (sendFails) h.a.sendText = () => { throw new Error('send failed'); };
    running.write(frame(approval()));
    await settle();
    h.clock.advance(120);
    running.write(frame(approval()));
    await settle();
    h.clock.advance(1000);
    assert.equal(h.a.sends.length, sendFails ? 0 : 1);
    assert.equal(h.warnings.length, sendFails ? 1 : 0);
    assert.match(h.status.tooltip, sendFails ? /^Codex CLI · OFF\n/ : /^Codex CLI · ON\n/);
  }
});

test('deactivation stops each session once and reactivation creates a new audit run', t => {
  const h = host(t);
  h.toggle();
  const running = execution();
  h.start(running);
  h.reactivate();
  assert.equal(h.records('session.stopped').length, 1);
  assert.match(h.records('session.stopped')[0].reason, /擴充套件已停用/);
  assert.equal(h.records('extension.stopped').length, 1);
  const starts = h.records('extension.started');
  assert.equal(starts.length, 2);
  assert.notEqual(starts[0].runId, starts[1].runId);
  const before = h.lines.length;
  h.end(running);
  assert.equal(h.lines.length, before);
  h.deactivate();
  h.deactivate();
  assert.equal(h.records('extension.stopped').length, 2);
});

test('terminal switching preserves independent OFF, waiting and ON states', async t => {
  const h = host(t);
  h.toggle();
  const running = execution();
  h.start(running);
  const b = terminal('B');
  h.window.activeTerminal = b;
  h.events.active.fire(b);
  assert.match(h.status.tooltip, /^Codex CLI · OFF\n/);
  h.toggle();
  assert.match(h.status.tooltip, /^Codex CLI · 等待 Codex\n/);
  h.window.activeTerminal = h.a;
  h.events.active.fire(h.a);
  assert.match(h.status.tooltip, /^Codex CLI · ON\n/);
  h.toggle();
  running.write(frame(approval()));
  await settle();
  h.clock.advance(1000);
  assert.equal(h.a.sends.length, 0);
});

test('deactivation disposes sessions and cancels both approval and diagnostic timers', async t => {
  for (const text of [approval(), 'Would you like to run the following command?']) {
    const h = host(t);
    h.toggle();
    const running = execution();
    h.start(running);
    running.write(frame(text));
    await settle();
    h.deactivate();
    h.clock.advance(1000);
    assert.equal(h.clock.tasks.size, 0);
    assert.equal(h.a.sends.length, 0);
    assert.ok(!h.lines.some(line => line.includes('核准確認提示')));
  }
});
