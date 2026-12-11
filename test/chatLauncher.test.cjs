const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const windows = { skip: process.platform !== 'win32' || process.arch !== 'x64' };

function fixture(t) {
  const scratch = fs.realpathSync.native(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(scratch, 'chat-launcher 中文 % & '));
  t.after(() => {
    if (path.dirname(fs.realpathSync.native(directory)) === scratch) fs.rmSync(directory, { recursive: true, force: true });
  });
  for (const file of ['chat-launcher.exe', 'chat-launcher.exe.config']) {
    fs.copyFileSync(path.join(__dirname, '..', 'out', file), path.join(directory, file));
  }
  return { directory, launcher: path.join(directory, 'chat-launcher.exe') };
}

test('Chat launcher forwards arguments and streams without a dotnet SDK on PATH', windows, t => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.directory, 'bridge.json'), JSON.stringify({
    codePath: process.env.CODEX_AUTO_ACCEPT_VSCODE || process.execPath, codexPath: process.execPath,
  }));
  fs.writeFileSync(path.join(f.directory, 'chatRelay.js'), `
    const chunks = [];
    process.stdin.on('data', chunk => chunks.push(chunk));
    process.stdin.on('end', () => {
      process.stdout.write(JSON.stringify({
        args: process.argv.slice(2), input: Buffer.concat(chunks).toString('utf8'),
        launcher: Number(process.env.CODEX_AUTO_ACCEPT_CHAT_LAUNCHER_PID),
        host: Number(process.env.CODEX_AUTO_ACCEPT_CHAT_HOST_PID), parent: process.ppid,
      }));
      process.stderr.write('relay stderr');
      process.exitCode = 37;
    });
  `);
  const args = ['app-server', '中文 space', 'quote"and\\slashes\\', '%test% & !'];
  const result = spawnSync(f.launcher, args, {
    input: 'input 中文\n', encoding: 'utf8', windowsHide: true, timeout: 15000,
    env: { ...process.env, PATH: path.join(process.env.SystemRoot || 'C:\\Windows', 'System32') },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 37, result.stderr);
  assert.equal(result.stderr, 'relay stderr');
  const forwarded = JSON.parse(result.stdout);
  assert.deepEqual(forwarded.args, args);
  assert.equal(forwarded.input, 'input 中文\n');
  assert.equal(forwarded.launcher, forwarded.parent);
  assert.equal(forwarded.host, process.pid);
});

test('Chat launcher falls back to the configured executable when its relay is missing', windows, t => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.directory, 'bridge.json'), JSON.stringify({
    codePath: path.join(f.directory, 'missing-code.exe'), codexPath: process.execPath,
  }));
  const result = spawnSync(f.launcher, ['-e', 'process.stdout.write("fallback");process.exitCode=19'], {
    encoding: 'utf8', windowsHide: true, timeout: 15000,
    env: { ...process.env, PATH: path.join(process.env.SystemRoot || 'C:\\Windows', 'System32') },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 19, result.stderr);
  assert.equal(result.stdout, 'fallback');
});
