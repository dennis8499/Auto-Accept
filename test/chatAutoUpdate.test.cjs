const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { CLI_SETTING, configureChat } = require('../out/chatInstall');

test('Two windows update a stale managed bridge once and both remain OFF',
  { skip: process.platform !== 'win32' || process.arch !== 'x64' }, async t => {
    const scratch = fs.realpathSync.native(os.tmpdir());
    const base = fs.mkdtempSync(path.join(scratch, 'chat-auto-update-'));
    const controls = [];
    t.after(() => {
      for (const item of controls) item.dispose();
      if (path.dirname(fs.realpathSync.native(base)) === scratch) fs.rmSync(base, { recursive: true, force: true });
    });
    const official = path.join(base, 'extensions', 'openai.chatgpt');
    fs.mkdirSync(path.join(official, 'bin', 'windows-x86_64'), { recursive: true });
    fs.writeFileSync(path.join(official, 'bin', 'windows-x86_64', 'codex.exe'), 'fixture');
    fs.writeFileSync(path.join(official, 'package.json'), JSON.stringify({ publisher: 'openai', name: 'chatgpt' }));
    const storage = path.join(base, 'storage');
    const root = path.join(storage, 'chat');
    const build = path.resolve(__dirname, '../out');
    const state = { cli: undefined, sync: undefined };
    const listeners = new Set();
    const writes = [];
    const changed = key => { for (const listener of listeners) listener({ affectsConfiguration: value => value === key }); };
    const settings = {
      readCli: () => state.cli,
      readSyncExclusions: () => state.sync,
      async writeCli(value) { state.cli = value; writes.push('cli'); changed(CLI_SETTING); },
      async writeSyncExclusions(value) { state.sync = value; writes.push('sync'); changed('settingsSync.ignoredSettings'); },
    };
    const original = await configureChat(settings, root, build, process.execPath, official);
    fs.writeFileSync(path.join(path.dirname(original.launcher), 'chatProtocol.js'), 'stale fixture');
    writes.length = 0;

    const listenersFor = () => ({ event: callback => { listeners.add(callback); return { dispose: () => listeners.delete(callback) }; } });
    const unused = () => ({ dispose() {} });
    const registered = new Map();
    const vscode = {
      env: { uiKind: 1 }, UIKind: { Desktop: 1 }, ConfigurationTarget: { Global: 1 },
      extensions: { getExtension: () => ({ extensionPath: official, isActive: false }), onDidChange: unused },
      window: { showInformationMessage: async () => undefined, showWarningMessage: () => undefined },
      commands: {
        registerCommand(name, callback) { registered.set(name, callback); return { dispose() {} }; },
        executeCommand: async () => undefined,
      },
      workspace: {
        workspaceFolders: [{ uri: { scheme: 'file', fsPath: base } }], isTrusted: true,
        onDidChangeWorkspaceFolders: unused, onDidGrantWorkspaceTrust: unused, onDidChangeConfiguration: listenersFor().event,
        getConfiguration: section => ({
          get: () => undefined,
          inspect: key => ({ globalValue: section === 'chatgpt' && key === 'cliExecutable' ? state.cli : state.sync }),
          update: async (key, value) => section === 'chatgpt' ? settings.writeCli(value) : settings.writeSyncExclusions(value),
        }),
      },
    };
    class FakeHost {
      connected = false; active = false; changing = false; hasAutoReview = false;
      dispose() {} disarm() {} setCodexExecutable() {} toggle() {}
    }
    const filename = path.resolve(__dirname, '../out/chatExtension.js');
    const exports = {};
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      exports, process, setTimeout, clearTimeout,
      require(id) {
        if (id === './chatHost') return { ChatHost: FakeHost, workspaceContains: () => true };
        return id.startsWith('.') ? require(path.resolve(__dirname, '../out', id)) : require(id);
      },
    }, { filename });
    const context = { globalStorageUri: { fsPath: storage }, asAbsolutePath: () => build };
    controls.push(exports.activateChat(vscode, context, { write() {} }, () => {}));
    controls.push(exports.activateChat(vscode, context, { write() {} }, () => {}));
    for (let attempt = 0; attempt < 200 && (state.cli === original.launcher
      || controls.some(item => item.getStatus().label === '更新中')); attempt++) await delay(10);
    assert.notEqual(state.cli, original.launcher);
    assert.deepEqual(writes, ['cli']);
    assert.deepEqual(controls.map(item => item.getStatus().label), ['等連線', '等連線']);
    assert.ok(controls.every(item => item.getStatus().active === false));
    assert.deepEqual(fs.readFileSync(path.join(path.dirname(state.cli), 'chatProtocol.js')),
      fs.readFileSync(path.join(build, 'chatProtocol.js')));

    writes.length = 0;
    state.cli = 'C:\\custom\\codex.exe';
    changed(CLI_SETTING);
    await delay(30);
    assert.deepEqual(writes, []);
    assert.ok(controls.every(item => item.getStatus().label === '設定衝突'));
    state.cli = original.launcher;
    vscode.workspace.isTrusted = false;
    changed(CLI_SETTING);
    await delay(30);
    assert.deepEqual(writes, []);
    assert.ok(controls.every(item => item.getStatus().label === '不可用'));
  });
