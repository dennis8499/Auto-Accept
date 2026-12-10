const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { inflateRawSync } = require('node:zlib');

const root = path.resolve(__dirname, '..');
const localManifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const artifact = process.argv[2] ?? path.join(root, 'codex-auto-accept-' + localManifest.version + '.vsix');
const bytes = fs.readFileSync(artifact);
let end = bytes.length - 22;
while (end >= Math.max(0, bytes.length - 65557) && bytes.readUInt32LE(end) !== 0x06054b50) end--;
assert.ok(end >= 0, 'ZIP central directory must exist');
const count = bytes.readUInt16LE(end + 10);
let position = bytes.readUInt32LE(end + 16);
const files = new Map();
for (let index = 0; index < count; index++) {
  assert.equal(bytes.readUInt32LE(position), 0x02014b50, 'central entry signature');
  const method = bytes.readUInt16LE(position + 10);
  const compressedSize = bytes.readUInt32LE(position + 20);
  const size = bytes.readUInt32LE(position + 24);
  const nameLength = bytes.readUInt16LE(position + 28);
  const extraLength = bytes.readUInt16LE(position + 30);
  const commentLength = bytes.readUInt16LE(position + 32);
  const local = bytes.readUInt32LE(position + 42);
  const name = bytes.subarray(position + 46, position + 46 + nameLength).toString('utf8');
  assert.equal(bytes.readUInt32LE(local), 0x04034b50, 'local entry signature');
  const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
  const compressed = bytes.subarray(start, start + compressedSize);
  const content = method === 8 ? inflateRawSync(compressed) : compressed;
  assert.ok(method === 0 || method === 8, 'supported compression method');
  assert.equal(content.length, size, 'uncompressed size of ' + name);
  files.set(name, content);
  position += 46 + nameLength + extraLength + commentLength;
}
const manifest = JSON.parse(files.get('extension/package.json').toString('utf8'));
assert.equal(manifest.name, 'codex-auto-accept');
assert.equal(manifest.version, localManifest.version);
assert.equal(manifest.publisher, 'local-codex');
assert.equal(manifest.displayName, 'Codex Auto-Accept');
assert.deepEqual(manifest.contributes.commands, localManifest.contributes.commands);
assert.deepEqual(manifest.contributes.configuration, localManifest.contributes.configuration);
assert.deepEqual(manifest.contributes.commands.map(command => command.command), [
  'codexAutoAccept.openMenu', 'codexAutoAccept.toggle', 'codexAutoAccept.startCmd', 'codexAutoAccept.configureChat',
  'codexAutoAccept.restoreChat', 'codexAutoAccept.toggleChat', 'codexAutoAccept.manageMcpTools',
]);
for (const name of [
  'extension', 'codexCommand', 'terminalScreen', 'terminalCore', 'approvalPrompt', 'autoAcceptSession', 'auditLog',
  'chatExtension', 'chatHost', 'chatInstall', 'chatIpc', 'chatMcp', 'chatMcpMenu', 'chatProtocol', 'chatRelay',
]) {
  assert.ok(files.has('extension/out/' + name + '.js'), 'compiled ' + name);
  assert.ok(files.get('extension/out/' + name + '.js').equals(fs.readFileSync(path.join(root, 'out', name + '.js'))),
    'packaged module matches the local build: ' + name);
}
for (const name of ['terminal_core.js', 'terminal_core_bg.wasm', 'THIRD_PARTY_NOTICES.txt']) {
  assert.ok(files.get('extension/out/wasm/' + name)?.equals(fs.readFileSync(path.join(root, 'out', 'wasm', name))),
    'packaged WASM artifact matches the local build: ' + name);
}
assert.ok(WebAssembly.validate(files.get('extension/out/wasm/terminal_core_bg.wasm')), 'WASM module validates');
assert.ok(files.get('extension/readme.md').toString('utf8').includes('PowerShell 7'));
assert.ok(files.get('extension/readme.md').toString('utf8').includes('等待 Codex'));
assert.ok(files.get('extension/readme.md').toString('utf8').includes('codexAutoAccept.startCmd'));
assert.ok(files.get('extension/readme.md').toString('utf8').includes('codexAutoAccept.configureChat'));
if (process.platform === 'win32' && process.arch === 'x64') {
  const launcher = files.get('extension/out/chat-launcher.exe');
  assert.ok(launcher?.equals(fs.readFileSync(path.join(root, 'out', 'chat-launcher.exe'))), 'packaged Chat launcher matches the build');
  assert.equal(launcher.subarray(0, 2).toString('ascii'), 'MZ');
}
assert.ok(files.has('extension/resources/cmd-launcher.cmd'), 'CMD launcher resource');
assert.ok(files.get('extension/resources/cmd-launcher.cmd').equals(
  fs.readFileSync(path.join(root, 'resources', 'cmd-launcher.cmd'))), 'packaged CMD launcher matches local resource');
assert.ok(files.has('extension/UPSTREAM.md'));
assert.equal(files.get('extension/LICENSE.txt').toString('utf8').replace(/\r\n/g, '\n'),
  fs.readFileSync(path.join(root, 'LICENSE'), 'utf8').replace(/\r\n/g, '\n'));
for (const name of files.keys()) {
  assert.ok(!/^extension\/(?:src|crates|test|scripts|node_modules|\.cache|\.vscode-test|out\/test)\//.test(name), 'no development files: ' + name);
  assert.notEqual(name, 'extension/rust-toolchain.toml', 'no Rust toolchain configuration');
  assert.ok(!name.endsWith('.map'), 'no source maps: ' + name);
}
const vsixManifest = files.get('extension.vsixmanifest').toString('utf8');
assert.ok(vsixManifest.includes('local-codex'));
console.log('VSIX verified: ' + manifest.publisher + '.' + manifest.name + '@' + manifest.version);
console.log([...files.keys()].sort().join('\n'));
