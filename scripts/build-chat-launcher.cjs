const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

if (process.platform === 'win32' && process.arch === 'x64') {
  const compiler = ['Framework64', 'Framework'].map(directory =>
    path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', directory, 'v4.0.30319', 'csc.exe'))
    .find(candidate => fs.existsSync(candidate));
  if (!compiler) throw new Error('The Windows .NET Framework compiler is required to build the Chat launcher.');
  const root = path.resolve(__dirname, '..');
  const output = path.join(process.argv[2] ?? path.join(root, 'out'), 'chat-launcher.exe');
  const result = spawnSync(compiler, [
    '/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/r:System.Web.Extensions.dll',
    '/out:' + output, path.join(root, 'src', 'chatLauncher.cs'),
  ], { stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = result.status ?? 1;
}
