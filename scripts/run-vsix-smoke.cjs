const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { vscodeExecutable, waitForExit, withIntegrationRun } = require('./integration-run.cjs');

const root = path.resolve(__dirname, '..');
const manifest = require('../package.json');
const artifact = path.join(root, `${manifest.name}-${manifest.version}.vsix`);

withIntegrationRun(root, 'vsix', async ({ base, evidence, launch, signal }) => {
  assert.equal(process.platform, 'win32', 'The VSIX installation smoke test requires Windows');
  const code = vscodeExecutable();
  const installRoot = path.dirname(code);
  const candidates = [path.join(installRoot, 'resources', 'app', 'out', 'cli.js'),
    ...fs.readdirSync(installRoot).map(name => path.join(installRoot, name, 'resources', 'app', 'out', 'cli.js'))];
  const cli = candidates.find(filename => fs.existsSync(filename));
  assert.ok(cli, 'VS Code CLI was not found next to its executable');
  const extensions = path.join(base, 'extensions');
  const profile = path.join(base, 'profile');
  const shared = path.join(base, 'shared');
  const driver = path.join(base, 'driver');
  const workspace = path.join(base, 'workspace');
  fs.mkdirSync(driver);
  fs.mkdirSync(workspace);
  fs.mkdirSync(path.join(profile, 'User'), { recursive: true });
  fs.writeFileSync(path.join(profile, 'User', 'settings.json'), JSON.stringify({
    'security.workspace.trust.enabled': false, 'extensions.autoUpdate': 'off',
    'extensions.autoCheckUpdates': false, 'telemetry.telemetryLevel': 'off', 'update.mode': 'none',
  }));
  const profileArgs = ['--user-data-dir=' + profile, '--extensions-dir=' + extensions, '--shared-data-dir=' + shared];
  const install = spawnSync(code, [cli, ...profileArgs, '--install-extension', artifact, '--force'], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, encoding: 'utf8', timeout: 40000,
  });
  fs.writeFileSync(path.join(evidence, 'install.log'), (install.stdout ?? '') + (install.stderr ?? ''));
  if (install.error) throw install.error;
  assert.equal(install.status, 0, install.stderr);
  fs.writeFileSync(path.join(driver, 'package.json'), JSON.stringify({
    name: 'auto-accept-vsix-check', publisher: 'local-test', version: '0.0.1', engines: { vscode: '^1.93.0' },
  }));
  const test = path.join(driver, 'check.cjs');
  fs.copyFileSync(path.join(root, 'test', 'fixtures', 'vsix-check.cjs'), test);
  const system = process.env.SystemRoot || 'C:\\Windows';
  const env = { ...process.env, PATH: [path.join(system, 'System32'), system].join(path.delimiter) };
  const execution = launch(code, [
    workspace, ...profileArgs, '--new-window', '--disable-updates', '--disable-gpu', '--skip-welcome',
    '--no-sandbox', '--disable-gpu-sandbox',
    '--extensionDevelopmentPath=' + driver, '--extensionTestsPath=' + test,
  ], env);
  let timeout;
  const deadline = new Promise((_, reject) => {
    timeout = setTimeout(() => reject(new Error('VSIX smoke test host timed out')), 90000);
  });
  let result;
  try { result = await Promise.race([waitForExit(execution.exited, signal), deadline]); }
  finally { clearTimeout(timeout); }
  assert.equal(result.code, 0, 'VSIX smoke test host exited with ' + (result.code ?? result.signal));
  const log = fs.readFileSync(path.join(evidence, 'host.log'), 'utf8');
  assert.ok(log.includes('PASS packaged VSIX activation and terminal approval'), 'installed-extension test must run');
  console.log('PASS packaged VSIX activation and terminal approval with Node and SDK absent from PATH');
}).catch(error => { console.error(error); process.exitCode = 1; });
