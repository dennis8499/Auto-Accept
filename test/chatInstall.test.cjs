const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { BRIDGE_REVISION, CLI_SETTING, LAUNCHER, bundledCodex, configureChat, missingBridge, ownedBridge, relayBackend,
  restoreChat, updateManagedChat } = require('../out/chatInstall');

function fixture(t, initial = {}, version = '91.0.2') {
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
  for (const name of [LAUNCHER, LAUNCHER + '.config', 'chatInstall.js', 'chatIpc.js', 'chatProtocol.js', 'chatRelay.js']) {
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
  return { official, addBundle, settings, state, writes, configure, storage, build, code,
    update: canUpdate => updateManagedChat(settings, storage, build, code, official.directory, canUpdate),
    restore: () => restoreChat(settings, storage) };
}

const windows = { skip: process.platform !== 'win32' };
test('Chat configures an official bundle with an unfamiliar version', windows, async t => {
  const f = fixture(t, {}, '99.2030.1');
  const installation = await f.configure();
  assert.equal(f.state.cli, installation.launcher);
  assert.equal(installation.codexPath, f.official.executable);
});

test('Chat validates the bundle independently of missing or nonstandard version metadata', windows, async t => {
  const f = fixture(t);
  const manifest = path.join(f.official.directory, 'package.json');
  for (const version of [undefined, null, 17, 'future-channel']) {
    fs.writeFileSync(manifest, JSON.stringify({ publisher: 'openai', name: 'chatgpt', version }));
    assert.equal((await f.configure()).codexPath, f.official.executable);
    assert.equal(bundledCodex(f.official.directory).version, typeof version === 'string' ? version : undefined);
  }
  assert.equal(f.writes.length, 2);
  fs.writeFileSync(manifest, JSON.stringify({ publisher: 'other', name: 'chatgpt' }));
  assert.equal(bundledCodex(f.official.directory), undefined);
  await assert.rejects(f.configure, /官方擴充套件/);
});

test('Chat repairs an orphaned settings path after storage disappears and preserves Sync settings', windows, async t => {
  const f = fixture(t, { sync: ['editor.fontSize', CLI_SETTING] });
  const first = await f.configure();
  const oldDirectory = path.dirname(first.launcher);
  assert.equal(path.dirname(oldDirectory), f.storage);
  for (const file of fs.readdirSync(oldDirectory)) fs.unlinkSync(path.join(oldDirectory, file));
  fs.rmdirSync(oldDirectory);
  fs.rmdirSync(f.storage);
  assert.equal(ownedBridge(f.storage, f.state.cli), undefined);
  assert.equal(missingBridge(f.storage, f.state.cli), true);
  const repaired = await f.configure();
  assert.notEqual(repaired.launcher, first.launcher);
  assert.ok(ownedBridge(f.storage, f.state.cli));
  assert.equal(await f.restore(), true);
  assert.equal(f.state.cli, undefined);
  assert.deepEqual(f.state.sync, ['editor.fontSize', CLI_SETTING]);
});

test('Chat can restore a lost manifest without claiming an unrelated CLI', windows, async t => {
  const f = fixture(t);
  const installed = await f.configure();
  const directory = path.dirname(installed.launcher);
  const manifest = path.join(directory, 'bridge.json');
  fs.writeFileSync(manifest, '{corrupt');
  await assert.rejects(f.configure, /chatgpt\.cliExecutable/);
  fs.unlinkSync(manifest);
  assert.equal(await f.restore(), true);
  assert.equal(f.state.cli, undefined);
  assert.deepEqual(f.state.sync, [CLI_SETTING]);
  fs.unlinkSync(path.join(directory, 'chatRelay.js'));
  for (const custom of [installed.launcher, path.join(f.storage, 'other', LAUNCHER),
    path.join(f.storage, 'v1-abc123', 'other.exe'), path.join(f.storage, '..', 'v1-abc123', LAUNCHER),
    f.storage + '\\user\\..\\v1-abc123\\' + LAUNCHER]) {
    f.state.cli = custom;
    assert.equal(await f.restore(), false);
    await assert.rejects(f.configure, /chatgpt\.cliExecutable/);
    assert.equal(f.state.cli, custom);
  }
});

test('Chat finds a uniquely registered replacement when the bundle drops off PATH', windows, async t => {
  const f = fixture(t);
  const install = await f.configure();
  fs.unlinkSync(f.official.executable);
  const updated = f.addBundle('future');
  const registration = { identifier: { id: 'openai.chatgpt' }, relativeLocation: path.basename(updated.directory) };
  const registry = path.join(install.extensionsRoot, 'extensions.json');
  fs.writeFileSync(registry, JSON.stringify([registration]));
  assert.deepEqual(relayBackend(install, undefined), { executable: updated.executable, fromBundle: true });
  for (const rows of [[registration, registration], [{ ...registration, relativeLocation: '..' }], []]) {
    fs.writeFileSync(registry, JSON.stringify(rows));
    assert.equal(relayBackend(install, undefined), undefined);
  }
});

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

test('Chat replaces a stale file even when the bridge revision is current', windows, async t => {
  const f = fixture(t, { sync: ['editor.fontSize'] });
  const first = await f.configure();
  fs.writeFileSync(path.join(path.dirname(first.launcher), 'chatProtocol.js'), 'old relay contents');
  const repaired = await f.update();
  assert.notEqual(repaired.launcher, first.launcher);
  assert.equal(repaired.bridgeRevision, BRIDGE_REVISION);
  assert.equal(fs.readFileSync(path.join(path.dirname(repaired.launcher), 'chatProtocol.js'), 'utf8'), 'test resource');
  assert.deepEqual(f.state.sync, ['editor.fontSize', CLI_SETTING]);
  assert.equal(await f.restore(), true);
  assert.equal(f.state.cli, undefined);
  assert.deepEqual(f.state.sync, ['editor.fontSize']);
});

test('Automatic updates never install over an unmanaged path or after cancellation', windows, async t => {
  const f = fixture(t, { cli: 'C:\\custom\\codex.exe' });
  assert.equal(await f.update(), undefined);
  assert.deepEqual(f.writes, []);
  f.state.cli = undefined;
  const initial = await f.configure();
  fs.writeFileSync(path.join(path.dirname(initial.launcher), 'chatProtocol.js'), 'old relay contents');
  const before = f.writes.length;
  assert.equal(await f.update(() => false), undefined);
  assert.equal(f.state.cli, initial.launcher);
  assert.equal(f.writes.length, before);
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

test('Chat repairs a missing launcher configuration and can restore its settings', windows, async t => {
  const f = fixture(t);
  const installed = await f.configure();
  fs.unlinkSync(installed.launcher + '.config');
  const repaired = await f.configure();
  assert.notEqual(repaired.launcher, installed.launcher);
  assert.ok(fs.existsSync(repaired.launcher + '.config'));
  assert.equal(await f.restore(), true);
  assert.equal(f.state.cli, undefined);
});

test('Chat replaces an older relay even when the official Codex version is unchanged', windows, async t => {
  for (const [name, bridgeRevision] of [
    ['Unversioned relay', undefined], ['Revision 3 relay', 3], ['Revision 4 relay', 4], ['Revision 5 relay', 5], ['Revision 6 relay', 6],
    ['Revision 7 relay', 7], ['Revision 8 relay', 8], ['Revision 9 relay', 9],
  ]) {
    await t.test(name, async testContext => {
      const f = fixture(testContext, { cli: null, sync: ['editor.fontSize'] });
      const installed = await f.configure();
      const manifest = path.join(path.dirname(installed.launcher), 'bridge.json');
      fs.writeFileSync(manifest, JSON.stringify({ ...installed, bridgeRevision, ideVersion: '91.0.2' }));
      fs.writeFileSync(path.join(path.dirname(installed.launcher), 'chatProtocol.js'), 'outdated relay');

      const repaired = await f.configure();
      assert.notEqual(repaired.launcher, installed.launcher);
      assert.equal(repaired.bridgeRevision, BRIDGE_REVISION);
      assert.equal(repaired.ideVersion, installed.ideVersion);
      assert.equal(fs.readFileSync(path.join(path.dirname(repaired.launcher), 'chatProtocol.js'), 'utf8'), 'test resource');
      assert.equal(fs.readFileSync(repaired.launcher + '.config', 'utf8'), 'test resource');
      assert.equal(await f.restore(), true);
      assert.equal(f.state.cli, null);
      assert.deepEqual(f.state.sync, ['editor.fontSize']);
    });
  }
});

test('Chat discovers a bundled executable in the launcher path and uses the saved fallback in pass through mode', windows, async t => {
  const f = fixture(t);
  const installation = await f.configure();
  assert.deepEqual(relayBackend(installation, 'C:\\different;' + f.official.bin), {
    executable: f.official.executable, fromBundle: true,
  });
  const other = fixture(t);
  for (const launchPath of ['C:\\different', other.official.bin]) {
    assert.deepEqual(relayBackend(installation, launchPath), { executable: installation.codexPath, fromBundle: false });
  }
});

test('Chat reuses the same launcher after an official bundle update and restores the original settings', windows, async t => {
  const f = fixture(t, { cli: null, sync: ['editor.fontSize'] });
  const installed = await f.configure();
  const updated = f.addBundle('99.2030.1');
  fs.unlinkSync(f.official.executable);
  assert.deepEqual(relayBackend(installed, updated.bin), { executable: updated.executable, fromBundle: true });
  assert.equal(relayBackend(installed, 'C:\\different'), undefined);
  assert.equal((await f.configure(updated.directory)).launcher, installed.launcher);
  assert.equal(f.writes.length, 2);
  assert.deepEqual(f.state.sync, ['editor.fontSize', CLI_SETTING]);
  assert.equal(await f.restore(), true);
  assert.equal(f.state.cli, null);
  assert.deepEqual(f.state.sync, ['editor.fontSize']);
});
