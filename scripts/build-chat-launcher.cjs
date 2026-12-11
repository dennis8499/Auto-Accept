const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const output = path.resolve(process.argv[2] ?? path.join(root, 'out'));
const cache = path.join(root, '.cache', 'chat-launcher');
fs.mkdirSync(cache, { recursive: true });
const parent = fs.realpathSync.native(cache);
const relative = path.relative(fs.realpathSync.native(root), parent);
assert.ok(relative && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep),
  'Build cache must remain inside the workspace');
const staging = fs.mkdtempSync(path.join(parent, 'build-'));
try {
  const intermediate = path.join(staging, 'obj') + path.sep;
  const build = path.join(staging, 'bin');
  const result = spawnSync('dotnet', [
    'build', path.join(root, 'src', 'chatLauncher.csproj'), '--configuration', 'Release', '--output', build,
    '--nologo', '-p:BaseIntermediateOutputPath=' + intermediate, '-p:MSBuildProjectExtensionsPath=' + intermediate,
  ], { cwd: root, stdio: 'inherit', windowsHide: true, env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1' } });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = result.status ?? 1;
  else {
    fs.mkdirSync(output, { recursive: true });
    for (const name of ['chat-launcher.exe', 'chat-launcher.exe.config']) {
      fs.copyFileSync(path.join(build, name), path.join(output, name));
    }
  }
} finally {
  assert.equal(path.dirname(fs.realpathSync.native(staging)), parent, 'Build staging must remain in its cache directory');
  fs.rmSync(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
