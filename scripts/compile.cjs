const { spawnSync } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const output = path.resolve(process.argv[2] ?? path.join(root, 'out'));
for (const args of [
  [path.join(__dirname, 'build-wasm.cjs'), output],
  [require.resolve('typescript/bin/tsc'), '-p', root, '--outDir', output],
  [path.join(__dirname, 'build-chat-launcher.cjs'), output],
]) {
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
    break;
  }
}
