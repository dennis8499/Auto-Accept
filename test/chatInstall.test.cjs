const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CLI_SETTING, LAUNCHER, configureChat, ownedBridge, relayBackend, restoreChat } = require('../out/chatInstall');
const { CURRENT_IDE_VERSION, LEGACY_IDE_VERSION } = require('../out/chatProtocol');

function fixture(t, initial = {}, version = CURRENT_IDE_VERSION) {
  const scratch = fs.realpathSync.native(os.tmpdir());
  const base = fs.mkdtempSync(path.join(scratch, 'auto-accept-settings-'));
  t.after(() => {
    if (path.dirname(fs.realpathSync.native(base)) === scratch) fs.rmSync(base, { recursive: true, force: true });
  });
  const root = path.join(base, 'extensions');
  function addBundle(ideVersion) {
    const directory = path.join(root, 'openai.chatgpt-' + ideVersion);
    const bin = path.join(directory, 'bin', 'windows-x86_64');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'codex.exe'), '');
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
      publisher: 'openai', name: 'chatgpt', version: ideVersion,
    }));
    return { directory, bin, executable: path.join(bin, 'codex.exe') };
  }
  const official = addBundle(version);
  const storage = path.join(base, 'profile', 'chat');
  const build = path.join(base, 'build');
  const code = path.join(base, 'Code.exe');
  fs.mkdirSync(build);
  for (const name of [LAUNCHER, 'chatInstall.js', 'chatIpc.js', 'chatProtocol.js', 'chatRelay.js']) {
    fs.writeFileSync(path.join(build, name), 'test resource');
  }
  fs.writeFileSync(code, '');
  const state = { ...initial };
  const writes = [];
  const settings = {
    readCli: () => state.cli,
    readSyncExclusions: () => state.sync,
    writeCli: async cli => { writes.push(['cli', cli]); state.cli = cli; },
    writeSyncExclusions: async sync => { writes.push(['sync', sync]); state.sync = sync; },
  };
  const configure = (directory = official.directory) => configureChat(settings, storage, build, code, directory);
  return { official, addBundle, settings, state, writes, configure, storage, restore: () => restoreChat(settings, storage) };
}

const windows = { skip: process.platform !== 'win32' };
test('Chat setup excludes the path from Sync before installing and restores the exact original value', windows, async t => {
  const f = fixture(t, { cli: null, sync: ['editor.fontSize'] });
  const installed = await f.configure();
  assert.deepEqual(f.writes, [
    ['sync', ['editor.fontSize', CLI_SETTING]], ['cli', installed.launcher],
  ]);
  assert.equal(ownedBridge(f.storage, f.state.cli).launcher, installed.launcher);
  assert.deepEqual(await f.configure(), installed);
  assert.equal(f.writes.length, 2);
  f.state.sync.push('terminal.integrated.fontFamily');
  assert.equal(await f.restore(), true);
  assert.equal(f.state.cli, null);
  assert.deepEqual(f.state.sync, ['editor.fontSize', 'terminal.integrated.fontFamily']);
  assert.deepEqual(f.writes.slice(-2), [['cli', null], ['sync', f.state.sync]]);
});

test('Chat setup preserves user owned paths and Sync exclusions', windows, async t => {
  const f = fixture(t, { cli: 'C:\\custom\\codex.exe', sync: [CLI_SETTING] });
  await assert.rejects(f.configure, /chatgpt\.cliExecutable/);
  assert.deepEqual(f.writes, []);
  f.state.cli = undefined;
  await f.configure();
  assert.equal(await f.restore(), true);
  assert.equal(f.state.cli, undefined);
  assert.deepEqual(f.state.sync, [CLI_SETTING]);
  assert.deepEqual(f.writes.map(([key]) => key), ['cli', 'cli']);
  await f.configure();
  f.state.cli = 'C:\\another\\codex.exe';
  assert.equal(await f.restore(), false);
  assert.equal(f.state.cli, 'C:\\another\\codex.exe');
});

test('Chat settings rollback a partial setup and serialize concurrent installs', windows, async t => {
  const f = fixture(t);
  const originalWrite = f.settings.writeCli;
  f.settings.writeCli = async value => {
    await originalWrite(value);
    if (value) throw Error('simulated settings interruption');
  };
  await assert.rejects(f.configure, /simulated settings interruption/);
  assert.equal(f.state.cli, undefined);
  assert.equal(f.state.sync, undefined);
  f.settings.writeCli = originalWrite;
  const results = await Promise.allSettled([f.configure(), f.configure()]);
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(results.filter(item => item.status === 'rejected').length, 1);
  assert.ok(ownedBridge(f.storage, f.state.cli));
});

test('Chat setup repairs a removed Sync exclusion and still restores the original path', windows, async t => {
  const f = fixture(t, { cli: null, sync: ['editor.fontSize', CLI_SETTING] });
  const installed = await f.configure();
  f.state.sync = ['editor.fontSize', 'editor.lineNumbers'];
  const repaired = await f.configure();
  assert.notEqual(repaired.launcher, installed.launcher);
  assert.equal(f.state.cli, repaired.launcher);
  assert.deepEqual(f.state.sync, ['editor.fontSize', 'editor.lineNumbers', CLI_SETTING]);
  assert.equal(await f.restore(), true);
  assert.equal(f.state.cli, null);
  assert.deepEqual(f.state.sync, ['editor.fontSize', 'editor.lineNumbers']);
});

test('Chat restore removes its original Sync exclusion after rebuilding a missing launcher', windows, async t => {
  const f = fixture(t);
  const installed = await f.configure();
  fs.unlinkSync(installed.launcher);
  const repaired = await f.configure();
  assert.notEqual(repaired.launcher, installed.launcher);
  assert.deepEqual(f.state.sync, [CLI_SETTING]);
  assert.equal(await f.restore(), true);
  assert.equal(f.state.cli, undefined);
  assert.equal(f.state.sync, undefined);
});

test('Chat replaces an older relay even when the official Codex version is unchanged', windows, async t => {
  for (const [name, bridgeRevision] of [['Unversioned relay', undefined], ['Revision 3 relay', 3]]) {
    await t.test(name, async testContext => {
      const f = fixture(testContext, { cli: null, sync: ['editor.fontSize'] });
      const installed = await f.configure();
      const manifest = path.join(path.dirname(installed.launcher), 'bridge.json');
      fs.writeFileSync(manifest, JSON.stringify({ ...installed, bridgeRevision }));
      fs.writeFileSync(path.join(path.dirname(installed.launcher), 'chatProtocol.js'), 'outdated relay');

      const repaired = await f.configure();
      assert.notEqual(repaired.launcher, installed.launcher);
      assert.equal(repaired.bridgeRevision, 4);
      assert.equal(repaired.ideVersion, installed.ideVersion);
      assert.equal(fs.readFileSync(path.join(path.dirname(repaired.launcher), 'chatProtocol.js'), 'utf8'), 'test resource');
      assert.equal(await f.restore(), true);
      assert.equal(f.state.cli, null);
      assert.deepEqual(f.state.sync, ['editor.fontSize']);
    });
  }
});

test('Chat launches the verified bundled binary and leaves an unrecognized executable in pass through mode', windows, async t => {
  const f = fixture(t);
  const installation = await f.configure();
  assert.deepEqual(relayBackend(installation, 'C:\\different;' + f.official.bin), {
    executable: f.official.executable, versions: { ide: CURRENT_IDE_VERSION, appServer: '0.174.0-alpha.17' },
  });
  assert.deepEqual(relayBackend(installation, 'C:\\different'), {
    executable: installation.codexPath,
  });
  const future = f.addBundle('99.0.0');
  assert.deepEqual(relayBackend(installation, future.bin), { executable: future.executable });
  await assert.rejects(() => f.configure(future.directory), /支援的 VS Code/);
  assert.equal(f.state.cli, installation.launcher);
  assert.equal(f.writes.length, 2);
});

test('Chat repairs a legacy bridge for the upgraded Codex and restores the original settings', windows, async t => {
  const f = fixture(t, { cli: null, sync: ['editor.fontSize'] }, LEGACY_IDE_VERSION);
  const original = await f.configure();
  const manifest = path.join(path.dirname(original.launcher), 'bridge.json');
  const { ideVersion, ...legacy } = original;
  assert.equal(ideVersion, LEGACY_IDE_VERSION);
  fs.writeFileSync(manifest, JSON.stringify(legacy));

  assert.equal((await f.configure()).launcher, original.launcher);
  assert.deepEqual(relayBackend(ownedBridge(f.storage, f.state.cli), f.official.bin), {
    executable: f.official.executable, versions: { ide: LEGACY_IDE_VERSION, appServer: '0.173.0-alpha.4.1' },
  });

  const updated = f.addBundle(CURRENT_IDE_VERSION);
  assert.deepEqual(relayBackend(ownedBridge(f.storage, f.state.cli), updated.bin), { executable: updated.executable });
  const repaired = await f.configure(updated.directory);
  assert.notEqual(repaired.launcher, original.launcher);
  assert.equal(repaired.codexPath, updated.executable);
  assert.equal(repaired.ideVersion, CURRENT_IDE_VERSION);
  assert.equal(f.state.cli, repaired.launcher);
  assert.deepEqual(f.state.sync, ['editor.fontSize', CLI_SETTING]);
  assert.equal(await f.restore(), true);
  assert.equal(f.state.cli, null);
  assert.deepEqual(f.state.sync, ['editor.fontSize']);
});
