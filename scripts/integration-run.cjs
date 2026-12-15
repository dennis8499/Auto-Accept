const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

function vscodeExecutable() {
  let filename = process.env.CODEX_AUTO_ACCEPT_VSCODE?.trim();
  if (!filename && process.platform === 'win32') {
    filename = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
      'Programs', 'Microsoft VS Code', 'Code.exe');
  }
  if (process.platform === 'win32' && filename && path.basename(filename).toLowerCase() === 'code.cmd') {
    filename = path.resolve(path.dirname(filename), '..', 'Code.exe');
  }
  assert.ok(filename && fs.statSync(filename, { throwIfNoEntry: false })?.isFile(),
    'Set CODEX_AUTO_ACCEPT_VSCODE to an installed VS Code executable' + (filename ? ' (' + filename + ')' : ''));
  return path.resolve(filename);
}

function stageExtension(root, target, build) {
  fs.mkdirSync(target, { recursive: true });
  fs.copyFileSync(path.join(root, 'package.json'), path.join(target, 'package.json'));
  fs.cpSync(path.join(root, 'resources'), path.join(target, 'resources'), { recursive: true });
  const output = path.join(target, 'out');
  if (build) {
    const result = spawnSync(process.execPath, [path.join(__dirname, 'compile.cjs'), output], { stdio: 'inherit', windowsHide: true });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, 'Integration extension build failed');
  } else {
    fs.cpSync(path.join(root, 'out'), output, { recursive: true });
  }
}

function removeDirectory(parent, directory) {
  let resolved;
  try { resolved = fs.realpathSync.native(directory); }
  catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  assert.equal(path.relative(parent, path.dirname(resolved)), '',
    'Refusing to remove a directory outside its test parent: ' + directory);
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 });
}

function auditFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const filename = path.join(directory, entry.name);
    if (entry.isDirectory()) return auditFiles(filename);
    return entry.isFile() && entry.name.endsWith('Codex Auto-Accept.log') ? [filename] : [];
  });
}

function retainEvidence(root, suite, temp, base, evidence, errors, processesStopped) {
  const target = path.join(root, '.cache', 'integration', 'runs', suite);
  fs.mkdirSync(target, { recursive: true });
  const parent = fs.realpathSync.native(target);
  const staging = fs.mkdtempSync(path.join(parent, '.publishing-'));
  let outcome;
  let completed;
  let copied = false;
  try {
    fs.cpSync(evidence, staging, { recursive: true });
    copied = true;
    if (processesStopped) {
      try { removeDirectory(temp, base); }
      catch (error) { errors.push(error); }
    }
    outcome = errors.length ? 'failed' : 'passed';
    if (errors.length) {
      const details = errors.map(error => error.stack ?? String(error));
      if (fs.existsSync(base)) details.push('Remaining test scratch directory: ' + base);
      fs.writeFileSync(path.join(staging, 'error.txt'), details.join('\n\n') + '\n');
    }
    completed = path.join(parent, Date.now() + '-' + path.basename(base) + '-' + outcome);
    fs.renameSync(staging, completed);
  } finally {
    if (!copied) removeDirectory(parent, staging);
    else if (fs.existsSync(staging)) console.error('Integration evidence remains in:', staging);
  }
  const completedName = new RegExp('^\\d{13}-codex-auto-accept-[A-Za-z0-9]+-' + outcome + '$');
  const recent = fs.readdirSync(parent, { withFileTypes: true }).filter(entry => entry.isDirectory() && completedName.test(entry.name));
  recent.sort((first, second) => second.name.localeCompare(first.name));
  for (const { name } of recent.slice(1)) {
    try { removeDirectory(parent, path.join(parent, name)); }
    catch (error) { console.error('Could not prune old integration evidence:', error.message); }
  }
  return completed;
}

async function stopProcess({ child, exited }) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') {
    const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
    spawnSync(taskkill, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 20000 });
  }
  child.kill();
  await Promise.race([exited, delay(30000, undefined, { ref: false })]);
  assert.ok(child.exitCode !== null || child.signalCode !== null, 'Test host did not exit: ' + child.pid);
}

async function waitForExit(exited, signal) {
  signal.throwIfAborted();
  let cancel;
  const interrupted = new Promise((_, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
  });
  try {
    const result = await Promise.race([exited, interrupted]);
    if (result.error) throw result.error;
    return result;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

async function withIntegrationRun(root, suite, execute) {
  assert.match(suite, /^[a-z][a-z0-9-]*$/);
  const temp = fs.realpathSync.native(os.tmpdir());
  const base = fs.mkdtempSync(path.join(temp, 'codex-auto-accept-'));
  const evidence = path.join(base, 'evidence');
  const logs = path.join(base, 'vscode', 'logs');
  const controller = new AbortController();
  const { signal } = controller;
  const abort = () => controller.abort(new Error('Integration run interrupted'));
  const processes = [];
  function launch(executable, args, env) {
    signal.throwIfAborted();
    const { ELECTRON_RUN_AS_NODE, ...cleanEnv } = env;
    const output = fs.openSync(path.join(evidence, 'host.log'), 'a');
    try {
      const child = spawn(executable, args, { env: cleanEnv, windowsHide: true, stdio: ['ignore', output, output] });
      const exited = new Promise(resolve => {
        child.once('error', error => resolve({ error }));
        child.once('exit', (code, signal) => resolve({ code, signal }));
      });
      const launched = { child, exited };
      processes.push(launched);
      return launched;
    } finally {
      fs.closeSync(output);
    }
  }

  const errors = [];
  process.on('SIGINT', abort);
  process.on('SIGTERM', abort);
  try {
    fs.mkdirSync(evidence);
    await execute({ base, evidence, logs, signal, launch });
    signal.throwIfAborted();
  } catch (error) {
    errors.push(error);
  }
  try {
    const stopped = await Promise.allSettled(processes.map(stopProcess));
    for (const result of stopped) if (result.status === 'rejected') errors.push(result.reason);
    for (const source of auditFiles(logs)) {
      const destination = path.join(evidence, 'audit', path.relative(logs, source));
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.copyFileSync(source, destination);
    }
    const report = retainEvidence(root, suite, temp, base, evidence, errors, stopped.every(result => result.status === 'fulfilled'));
    console.log('Integration evidence:', report);
  } catch (error) {
    errors.push(error);
  } finally {
    process.off('SIGINT', abort);
    process.off('SIGTERM', abort);
  }
  if (fs.existsSync(base)) console.error('Test scratch directory could not be removed:', base);
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors, 'Integration run and cleanup failed');
}

module.exports = { auditFiles, stageExtension, vscodeExecutable, waitForExit, withIntegrationRun };
