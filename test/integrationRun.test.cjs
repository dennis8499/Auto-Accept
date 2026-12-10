const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { waitForExit, withIntegrationRun } = require('../scripts/integration-run.cjs');

function fixture(t) {
  const temp = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(temp, 'auto-accept-run-test-'));
  t.after(() => {
    assert.equal(path.relative(temp, path.dirname(fs.realpathSync.native(root))), '');
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  return { root, reports: path.join(root, '.cache', 'integration', 'runs', 'cmd') };
}

test('parallel integration runs remove their scratch directories and retain one completed report', async t => {
  const { root, reports } = fixture(t);
  const directories = [];
  async function run(label) {
    await withIntegrationRun(root, 'cmd', async ({ base, evidence, logs }) => {
      directories.push(base);
      fs.writeFileSync(path.join(base, 'profile-data'), label);
      fs.writeFileSync(path.join(evidence, 'results.txt'), label);
      fs.mkdirSync(logs, { recursive: true });
      fs.writeFileSync(path.join(logs, 'Codex Auto-Accept.log'), 'audit for ' + label);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(fs.readFileSync(path.join(base, 'profile-data'), 'utf8'), label);
    });
  }
  await Promise.all([run('first'), run('second')]);
  assert.equal(new Set(directories).size, 2);
  for (const base of directories) assert.equal(fs.existsSync(base), false);
  const completed = fs.readdirSync(reports);
  assert.equal(completed.length, 1);
  assert.match(completed[0], /-passed$/);
  const report = path.join(reports, completed[0]);
  const result = fs.readFileSync(path.join(report, 'results.txt'), 'utf8');
  assert.ok(['first', 'second'].includes(result));
  assert.equal(fs.readFileSync(path.join(report, 'audit', 'Codex Auto-Accept.log'), 'utf8'), 'audit for ' + result);
  assert.equal(fs.existsSync(path.join(report, 'profile-data')), false);
});

test('a host startup failure retains the diagnostic and removes the test scratch directory', async t => {
  const { root, reports } = fixture(t);
  let scratch;
  await assert.rejects(withIntegrationRun(root, 'cmd', async ({ base, launch, signal }) => {
    scratch = base;
    const child = launch(path.join(base, 'missing-test-host'), [], process.env);
    await waitForExit(child.exited, signal);
  }), { code: 'ENOENT' });
  assert.equal(fs.existsSync(scratch), false);
  const completed = fs.readdirSync(reports);
  assert.equal(completed.length, 1);
  assert.match(completed[0], /-failed$/);
  assert.match(fs.readFileSync(path.join(reports, completed[0], 'error.txt'), 'utf8'), /ENOENT/);
});

test('a locked scratch directory is reported as a failure without replacing the last pass', async t => {
  const { root, reports } = fixture(t);
  await withIntegrationRun(root, 'cmd', async () => {});
  const previousPass = fs.readdirSync(reports)[0];
  const remove = fs.rmSync;
  let scratch;
  const locked = t.mock.method(fs, 'rmSync', (directory, options) => {
    if (directory === scratch) throw Object.assign(new Error('simulated sharing violation'), { code: 'EBUSY' });
    return remove(directory, options);
  });
  try {
    await assert.rejects(withIntegrationRun(root, 'cmd', async ({ base }) => { scratch = base; }), { code: 'EBUSY' });
    assert.ok(fs.existsSync(path.join(reports, previousPass)));
    const failed = fs.readdirSync(reports).find(name => name.endsWith('-failed'));
    assert.match(fs.readFileSync(path.join(reports, failed, 'error.txt'), 'utf8'), /simulated sharing violation/);
  } finally {
    locked.mock.restore();
    if (scratch) {
      assert.equal(path.relative(fs.realpathSync.native(os.tmpdir()), path.dirname(fs.realpathSync.native(scratch))), '');
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }
});

test('a report publication failure leaves the staged integration logs readable', async t => {
  const { root, reports } = fixture(t);
  const rename = fs.renameSync;
  const locked = t.mock.method(fs, 'renameSync', (source, destination) => {
    if (path.basename(source).startsWith('.publishing-')) {
      throw Object.assign(new Error('simulated report lock'), { code: 'EBUSY' });
    }
    return rename(source, destination);
  });
  let scratch;
  try {
    await assert.rejects(withIntegrationRun(root, 'cmd', async ({ base, evidence }) => {
      scratch = base;
      fs.writeFileSync(path.join(evidence, 'results.txt'), 'completed test');
    }), { code: 'EBUSY' });
    assert.equal(fs.existsSync(scratch), false);
    const [staged] = fs.readdirSync(reports);
    assert.match(staged, /^\.publishing-/);
    assert.equal(fs.readFileSync(path.join(reports, staged, 'results.txt'), 'utf8'), 'completed test');
  } finally {
    locked.mock.restore();
  }
});

test('interrupting a running test host records the interruption and removes the scratch directory', t => {
  const { root, reports } = fixture(t);
  const helper = require.resolve('../scripts/integration-run.cjs');
  const child = spawnSync(process.execPath, ['-e', [
    'const { waitForExit, withIntegrationRun } = require(process.argv[1]);',
    'withIntegrationRun(process.argv[2], "cmd", async ({ base, launch, signal }) => {',
    '  console.log("SCRATCH=" + base);',
    '  const host = launch(process.execPath, ["-e", "setTimeout(() => {}, 8000)"], process.env);',
    '  setImmediate(() => process.emit("SIGINT"));',
    '  await waitForExit(host.exited, signal);',
    '}).catch(() => { process.exitCode = 1; });',
  ].join('\n'), helper, root], { windowsHide: true, encoding: 'utf8', timeout: 15000 });
  assert.ifError(child.error);
  assert.equal(child.status, 1, child.stderr);
  const base = /^SCRATCH=(.+)$/m.exec(child.stdout)?.[1]?.trim();
  assert.ok(base, child.stdout);
  assert.equal(fs.existsSync(base), false);
  const completed = fs.readdirSync(reports);
  assert.equal(completed.length, 1);
  assert.match(completed[0], /-failed$/);
  assert.match(fs.readFileSync(path.join(reports, completed[0], 'error.txt'), 'utf8'), /Integration run interrupted/);
});
