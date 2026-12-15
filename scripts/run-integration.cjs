const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { stageExtension, vscodeExecutable, waitForExit, withIntegrationRun } = require('./integration-run.cjs');
const { approval, frame, FOOTER } = require('../test/helpers.cjs');
const { startProvider, writeProviderConfig } = require('../test/fixtures/chat-provider.cjs');

const root = path.resolve(__dirname, '..');
const suite = process.env.CODEX_AUTO_ACCEPT_SUITE || (process.platform === 'win32' ? 'all' : 'powershell');
assert.ok(['all', 'powershell', 'cmd', 'cli'].includes(suite), 'CODEX_AUTO_ACCEPT_SUITE must be all, powershell, cmd, or cli');
if (suite === 'cli') assert.ok(process.env.CODEX_AUTO_ACCEPT_LOCAL_CLI, 'The cli suite requires CODEX_AUTO_ACCEPT_LOCAL_CLI');

function prepareRun(base, evidence) {
  const workspace = path.join(base, 'workspace space & %UNEXPANDED_TEST% ! ^ (中文)');
  const specialRoot = path.join(base, 'fixture space & %UNEXPANDED_TEST% ! ^ (中文)');
  const cmdBin = process.env.CODEX_AUTO_ACCEPT_CMD_TEST_BIN || path.join(specialRoot, 'cmd');
  const exeBin = path.join(specialRoot, 'exe');
  const emptyBin = path.join(specialRoot, 'empty');
  const pwsh = process.env.CODEX_AUTO_ACCEPT_PWSH || path.join(root, '.cache', 'pwsh', 'portable', 'pwsh.exe');
  const cmdFixture = path.join(specialRoot, 'codex.ps1');
  const extensionRoot = path.join(base, 'extension space & %UNEXPANDED_TEST% ! ^ (中文)');
  fs.mkdirSync(specialRoot, { recursive: true });
  for (const directory of [exeBin, emptyBin]) fs.mkdirSync(directory, { recursive: true });
  if (!process.env.CODEX_AUTO_ACCEPT_CMD_TEST_BIN) fs.mkdirSync(cmdBin, { recursive: true });
  const fixture = fs.readFileSync(path.join(root, 'test', 'fixtures', 'codex.ps1'), 'utf8')
      // ConPTY in VS Code 1.93 coalesces adjacent frames before exposing terminal data.
      // Let the real terminal render each resolution; unit tests retain the coalesced case.
      .replace('[Console]::Write($prefix + $prompt)', `if ($prefix) { [Console]::Write($prefix); Start-Sleep -Milliseconds 250 }
      [Console]::Write($prompt)
      if ($Scenario -eq 'redraw') { [Console]::Write($prompt + $prompt) }`)
      .replace('$responses.Add($response)', `$responses.Add($response)
      if ($Scenario -eq 'redraw') {
          Start-Sleep -Milliseconds 300
          while ([Console]::KeyAvailable) { $responses.Add([string][Console]::ReadKey($true).KeyChar) }
      }`);
  fs.writeFileSync(cmdFixture, fixture + `
  if ($env:CODEX_AUTO_ACCEPT_TEST_RESULT) {
  @{ id = $TestId; response = ($responses -join ''); cwd = (Get-Location).Path } |
      ConvertTo-Json -Compress | Set-Content -LiteralPath $env:CODEX_AUTO_ACCEPT_TEST_RESULT -Encoding UTF8
  }
  `, 'utf8');
  if (suite === 'all' || suite === 'cmd') {
    assert.equal(process.platform, 'win32', 'The CMD integration suite requires Windows');
    assert.ok(fs.existsSync(pwsh), 'PowerShell fixture executable must exist: ' + pwsh);
    if (!process.env.CODEX_AUTO_ACCEPT_CMD_TEST_BIN) fs.writeFileSync(path.join(cmdBin, 'codex.cmd'), [
      '@echo off', 'setlocal DisableDelayedExpansion',
      '"%CODEX_AUTO_ACCEPT_TEST_PWSH%" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%CODEX_AUTO_ACCEPT_TEST_FIXTURE%" -Scenario "%CODEX_AUTO_ACCEPT_TEST_SCENARIO%" -TestId "%CODEX_AUTO_ACCEPT_TEST_ID%" -TimeoutMs "%CODEX_AUTO_ACCEPT_TEST_TIMEOUT%"',
      'exit /b %errorlevel%',
    ].join('\r\n'), 'ascii');
    const source = path.join(specialRoot, 'CodexFixture.cs');
    fs.writeFileSync(source, `using System;
  using System.Diagnostics;
  public static class CodexFixture {
      private static string Env(string name) { return Environment.GetEnvironmentVariable("CODEX_AUTO_ACCEPT_TEST_" + name); }
      private static string Quote(string value) { return "\\\"" + value + "\\\""; }
      public static int Main(string[] args) {
          if (args.Length != 0) return 42;
          var start = new ProcessStartInfo(Env("PWSH"), "-NoLogo -NoProfile -ExecutionPolicy Bypass -File " + Quote(Env("FIXTURE")) +
              " -Scenario " + Quote(Env("SCENARIO")) + " -TestId " + Quote(Env("ID")) + " -TimeoutMs " + Quote(Env("TIMEOUT")));
          start.UseShellExecute = false;
          using (var child = Process.Start(start)) { child.WaitForExit(); return child.ExitCode; }
      }
  }`, 'utf8');
    const project = path.join(specialRoot, 'CodexFixture.csproj');
    fs.writeFileSync(project, `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup>
      <TargetFramework>net472</TargetFramework><OutputType>Exe</OutputType><AssemblyName>codex</AssemblyName>
      <EnableDefaultCompileItems>false</EnableDefaultCompileItems>
      </PropertyGroup><ItemGroup><Compile Include="CodexFixture.cs" /></ItemGroup></Project>`, 'utf8');
    const intermediate = path.join(specialRoot, 'obj') + path.sep;
    const compile = spawnSync('dotnet', [
      'build', project, '--configuration', 'Release', '--output', exeBin, '--nologo',
      '-p:BaseIntermediateOutputPath=' + intermediate, '-p:MSBuildProjectExtensionsPath=' + intermediate,
    ], { windowsHide: true, encoding: 'utf8', env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1' } });
    if (compile.error || compile.status !== 0) throw new Error('Cannot compile executable CMD fixture: ' + (compile.error || compile.stdout + compile.stderr));
  }
  // Exercise the real extension command with the extension/launcher itself in a hostile path.
  stageExtension(root, extensionRoot, process.argv.includes('--build'));
  fs.mkdirSync(path.join(workspace, '.vscode'), { recursive: true });
  fs.writeFileSync(path.join(workspace, '.vscode', 'settings.json'), JSON.stringify({
    'terminal.integrated.shellIntegration.enabled': true,
    'terminal.integrated.enablePersistentSessions': false,
    'workbench.startupEditor': 'none',
  }, null, 2));
  fs.writeFileSync(path.join(evidence, 'prompts.json'), JSON.stringify({
    command: frame(approval('command')),
    edit: frame(approval('edit')),
    network: frame(approval('network')),
    input: frame(approval('input')),
    permissions: frame(approval('permissions')),
    question: frame('Question 1/1 (1 unanswered)\r\nChoose an option.\r\n› 1. Yes\r\n  2. No\r\ntab to add notes | enter to submit answer | esc to interrupt'),
    mcp: frame('example needs your approval.\r\n› 1. Yes, provide the requested info (y)\r\n  2. No, but continue without it (n)\r\n' + FOOTER),
    unknown: frame(approval().replace('proceed (y)', 'proceed (q)')),
    reason: frame(approval('command', 'Write-Output ok').replace('requested operation', 'This command needs your approval')),
    program: frame(approval('command', 'node -e "console.log(\'```\')"')),
    git: frame(approval('command', 'git commit -m "Question 1/1"').replace('requested operation', 'Inspect Yes, provide the requested info text')),
    incomplete: frame(approval().replace('  3. No, and tell Codex what to do differently (esc)', '')),
    history: frame(approval() + '\r\nQuestion 1/1 (1 unanswered)\r\n› 1. Yes, proceed (y)\r\n  2. No\r\nenter to submit answer'),
    historyMenu: frame(approval() + '\r\nWould you like to continue the discussion?\r\n› 1. Yes, proceed (y)\r\n  2. No, and tell Codex what to do differently (esc)\r\n' + FOOTER),
    sequence: [
      frame(approval('command', 'Write-Output "needs your approval"')),
      frame(approval('command', 'node -e "console.log(\'```\')"')),
      frame(approval('command', 'git status')),
      frame(approval('command', 'git status')),
    ],
    redraw: frame(approval('command', 'deduplicate repeated redraws')),
    working: frame('Working...'),
  }));
  return { workspace, extensionRoot, cmdBin, exeBin, emptyBin, cmdFixture, pwsh };
}

withIntegrationRun(root, suite, async ({ base, evidence, logs, signal, launch }) => {
  const code = vscodeExecutable();
  const { workspace, extensionRoot, cmdBin, exeBin, emptyBin, cmdFixture, pwsh } = prepareRun(base, evidence);
  const env = {
    ...process.env,
    CODEX_AUTO_ACCEPT_ROOT: root,
    CODEX_AUTO_ACCEPT_TEST_DIR: evidence,
    CODEX_AUTO_ACCEPT_SUITE: suite,
    CODEX_AUTO_ACCEPT_CMD_TEST_BIN: cmdBin,
    CODEX_AUTO_ACCEPT_CMD_EXE_BIN: exeBin,
    CODEX_AUTO_ACCEPT_CMD_EMPTY_BIN: emptyBin,
    CODEX_AUTO_ACCEPT_TEST_FIXTURE: cmdFixture,
    CODEX_AUTO_ACCEPT_TEST_PWSH: pwsh,
    CODEX_AUTO_ACCEPT_LOG_ROOT: logs,
    CODEX_AUTO_ACCEPT_PWSH: pwsh,
  };
  let provider;
  let exit;
  try {
    if (suite !== 'cmd' && env.CODEX_AUTO_ACCEPT_LOCAL_CLI) {
      assert.ok(!env.CODEX_AUTO_ACCEPT_LIVE_CLI, 'Run the local and signed-in CLI tests separately');
      const cwd = path.join(base, 'cli-workspace');
      fs.mkdirSync(cwd);
      provider = await startProvider();
      env.CODEX_HOME = path.join(base, 'codex');
      for (const key of ['OPENAI_API_KEY', 'CODEX_API_KEY', 'CHATGPT_AUTH_TOKEN', 'CODEX_EXEC_SERVER_URL']) delete env[key];
      Object.assign(env, { HTTP_PROXY: provider.proxy, HTTPS_PROXY: provider.proxy, ALL_PROXY: provider.proxy,
        NO_PROXY: '127.0.0.1,localhost' });
      writeProviderConfig(env.CODEX_HOME, provider.url);
      fs.appendFileSync(path.join(env.CODEX_HOME, 'config.toml'),
        '\n[projects.' + JSON.stringify(cwd) + ']\ntrust_level = "trusted"\n');
    }
    const execution = launch(code, [
      workspace, '--new-window', '--disable-extensions', '--disable-gpu',
      '--no-sandbox', '--disable-gpu-sandbox', '--disable-updates', '--skip-welcome', '--skip-release-notes',
      '--no-cached-data', '--disable-workspace-trust',
      '--user-data-dir=' + path.join(base, 'vscode'), '--extensions-dir=' + path.join(base, 'extensions'),
      '--shared-data-dir=' + path.join(base, 'shared'),
      '--extensionDevelopmentPath=' + extensionRoot,
      '--extensionTestsPath=' + path.join(extensionRoot, 'out', 'test', 'integration.js'),
    ], env);
    exit = await waitForExit(execution.exited, signal);
    if (provider && exit.code === 0) {
      assert.equal(provider.requests.filter(request => request.label === 'cli'
        && JSON.stringify(request.output)?.includes('chat-executed-cli')).length, 1,
        'The local Responses fixture must receive the actual CLI tool output once');
    }
  } finally { provider?.dispose(); }
  const results = path.join(evidence, 'results.txt');
  if (fs.existsSync(results)) process.stdout.write(fs.readFileSync(results, 'utf8'));
  const pointer = path.join(evidence, 'audit-log-path.txt');
  const auditFile = fs.existsSync(pointer) ? fs.readFileSync(pointer, 'utf8').trim() : undefined;
  if (auditFile) fs.writeFileSync(pointer, path.join('audit', path.relative(logs, auditFile)) + '\n');
  assert.equal(exit.code, 0, 'Terminal integration host exited with ' + (exit.code ?? exit.signal));
  assert.ok(auditFile && fs.readFileSync(auditFile, 'utf8').includes('"event":"approval.sent"'),
    'native audit file must remain readable after the development host exits');
  fs.appendFileSync(results, 'PASS native-log-retained-after-exit\n');
  console.log('PASS native-log-retained-after-exit');
}).catch(error => { console.error(error); process.exitCode = 1; });
