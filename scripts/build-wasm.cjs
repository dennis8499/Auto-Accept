const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const target = 'wasm32-unknown-unknown';
const manifest = path.join(root, 'crates', 'terminal-core', 'Cargo.toml');
const cache = path.join(root, '.cache', 'rust-target');
const output = path.join(process.argv[2] ?? path.join(root, 'out'), 'wasm');
const bindgenVersion = '0.2.130';

function run(program, args, capture = false) {
  const result = spawnSync(program, args, {
    cwd: root, stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    encoding: 'utf8', windowsHide: true,
  });
  if (result.error?.code === 'ENOENT') throw new Error('找不到 ' + program + '。請依 README 安裝 Rust 與 wasm-bindgen CLI。');
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(program + ' 執行失敗（' + (result.status ?? result.signal) + '）。');
  return result.stdout;
}

function writeNotices() {
  const metadata = JSON.parse(run('cargo', [
    'metadata', '--locked', '--manifest-path', manifest, '--format-version', '1', '--filter-platform', target,
  ], true));
  const notices = [];
  for (const crate of metadata.packages.filter(item => item.source !== null)) {
    const directory = path.dirname(crate.manifest_path);
    const names = fs.readdirSync(directory).filter(name => /^(?:LICENSE|COPYRIGHT|NOTICE)(?:[._-]|$)/i.test(name));
    if (crate.license_file && !names.includes(crate.license_file)) names.push(crate.license_file);
    notices.push(crate.name + ' ' + crate.version + ' (' + (crate.license || 'see license') + ')');
    for (const name of names.sort()) notices.push(name + '\n' + fs.readFileSync(path.join(directory, name), 'utf8').trim());
  }
  const rustDocs = path.join(run('rustc', ['--print', 'sysroot'], true).trim(), 'share', 'doc', 'rust');
  const rustCopyright = path.join(rustDocs, 'COPYRIGHT-library.html');
  if (fs.existsSync(rustCopyright)) {
    fs.copyFileSync(rustCopyright, path.join(output, 'COPYRIGHT-library.html'));
    fs.cpSync(path.join(rustDocs, 'licenses'), path.join(output, 'licenses'), { recursive: true });
  }
  fs.writeFileSync(path.join(output, 'THIRD_PARTY_NOTICES.txt'), notices.join('\n\n') + '\n', 'utf8');
}

try {
  const version = run('wasm-bindgen', ['--version'], true).trim();
  if (version !== 'wasm-bindgen ' + bindgenVersion) {
    throw new Error('建置需要 wasm-bindgen CLI ' + bindgenVersion + '，目前為 ' + version + '。');
  }
  run('cargo', ['build', '--locked', '--release', '--manifest-path', manifest, '--target', target, '--target-dir', cache]);
  run('wasm-bindgen', [
    '--target', 'nodejs', '--no-typescript', '--remove-name-section', '--out-dir', output, '--out-name', 'terminal_core',
    path.join(cache, target, 'release', 'terminal_core.wasm'),
  ]);
  writeNotices();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
