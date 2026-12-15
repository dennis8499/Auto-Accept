const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:net');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const assert = require('node:assert/strict');
const { auditFiles, stageExtension, vscodeExecutable, withIntegrationRun } = require('./integration-run.cjs');
const { startProvider, writeProviderConfig } = require('../test/fixtures/chat-provider.cjs');
const { version: autoAcceptVersion } = require('../package.json');

const repo = path.resolve(__dirname, '..');
const run = promisify(execFile);

const STARTUP_TIMEOUT = 300_000;
const SIDEBAR_TIMEOUT = 180_000;

async function poll(check, description, timeout = 90_000, signal) {
  const limit = performance.now() + timeout;
  do {
    signal.throwIfAborted();
    const value = await check();
    if (value) return value;
    await delay(60, undefined, { signal });
  } while (performance.now() < limit);
  throw Error((typeof description === 'function' ? description() : description) + ' (timeout ' + timeout + 'ms)');
}

function json(filename) {
  try { return JSON.parse(fs.readFileSync(filename, 'utf8')); }
  catch { return undefined; }
}

function installedOfficial(bundledCodex) {
  const root = path.join(os.homedir(), '.vscode', 'extensions');
  const registered = json(path.join(root, 'extensions.json'));
  if (!Array.isArray(registered)) return undefined;
  for (const extension of registered) {
    const id = extension?.identifier?.id;
    const directory = extension?.relativeLocation;
    if (typeof id === 'string' && id.toLowerCase() === 'openai.chatgpt'
      && typeof directory === 'string' && path.basename(directory) === directory && directory !== '.' && directory !== '..') {
      const candidate = path.join(root, directory);
      if (bundledCodex(candidate)) return candidate;
    }
  }
  return undefined;
}

async function openInspector(port, until, signal) {
  const version = await until(async () => {
    try { return await (await fetch('http://127.0.0.1:' + port + '/json/version', { signal })).json(); }
    catch { return undefined; }
  }, 'VS Code inspector did not start');
  const socket = new WebSocket(version.webSocketDebuggerUrl);
  await once(socket, 'open', { signal });
  const requests = new Map();
  let id = 0;
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    const pending = requests.get(message.id);
    if (!pending) return;
    requests.delete(message.id);
    clearTimeout(pending.timeout);
    if (message.error) pending.reject(Error(message.error.message));
    else pending.resolve(message.result);
  });
  return {
    close: () => socket.close(),
    send(method, params, sessionId) {
      const requestId = ++id;
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          requests.delete(requestId);
          reject(Error(method + ' did not respond'));
        }, 20000);
        requests.set(requestId, { resolve, reject, timeout });
        socket.send(JSON.stringify({ id: requestId, method, params, sessionId }));
      });
    },
  };
}

async function inspect(inspector, sessionId, expression) {
  const outcome = await inspector.send('Runtime.evaluate', { expression, returnByValue: true }, sessionId);
  if (outcome.exceptionDetails) throw Error(outcome.exceptionDetails.exception?.description ?? 'Webview evaluation failed');
  return outcome.result.value;
}

function sidebar(inspector, sessionId, expression) {
  return inspect(inspector, sessionId,
    '(() => {const doc=document.getElementById("active-frame")?.contentDocument;if(!doc?.body)return;'
    + expression + '})()');
}

const editorSelector = '[contenteditable="true"],textarea';
const allowButton = '[...doc.querySelectorAll("button")].find(button=>button.innerText.trim()==="Allow once")';
const statusItems = '[...document.querySelectorAll(".statusbar-item")].filter(item=>item.innerText.includes("Auto-Accept"))';

async function openStatusMenu(inspector, target) {
  assert.equal(await inspect(inspector, target.workbench, `(${statusItems}).length`), 1);
  assert.equal(await inspect(inspector, target.workbench, `(() => {
    const item = (${statusItems})[0]?.querySelector('.statusbar-item-label');
    if (!item) return false;
    item.click();
    return true;
  })()`), true);
}

async function enableChatFromStatusMenu(inspector, target, until) {
  await openStatusMenu(inspector, target);
  await until(() => inspect(inspector, target.workbench, `(() => {
    const rows = [...document.querySelectorAll('.quick-input-widget .monaco-list-row')];
    const cli = rows.find(row => row.innerText.includes('Codex CLI'));
    const chat = rows.find(row => row.innerText.includes('Codex Chat') && row.innerText.includes('OFF'));
    if (!cli || !chat) return false;
    chat.click();
    return true;
  })()`), 'Status menu did not show both CLI and Chat controls');
}

async function findView(inspector, name, until, exclude = new Set()) {
  const getTargets = async () => (await inspector.send('Target.getTargets')).targetInfos;
  const page = await until(async () => (await getTargets())
    .find(target => target.type === 'page' && target.title.includes(name)), 'Workbench did not appear: ' + name, SIDEBAR_TIMEOUT);
  const workbench = (await inspector.send('Target.attachToTarget', { targetId: page.targetId, flatten: true })).sessionId;
  const sessions = new Map();
  let stage = 'waiting for the Codex webview';
  const view = await until(async () => {
    const targets = (await getTargets()).filter(target => target.type === 'iframe'
      && target.url.includes('extensionId=openai.chatgpt') && !exclude.has(target.targetId));
    for (const target of targets) {
      try {
        stage = 'attaching to the Codex webview';
        let session = sessions.get(target.targetId);
        if (!session) {
          session = (await inspector.send('Target.attachToTarget', { targetId: target.targetId, flatten: true })).sessionId;
          sessions.set(target.targetId, session);
        }
        const editor = await sidebar(inspector, session, 'return !!doc.querySelector(' + JSON.stringify(editorSelector) + ');');
        if (editor) return session;
        stage = editor === false ? 'waiting for the editor in the loaded frame' : 'waiting for the active frame';
      } catch { /* The sidebar can replace its frame while opening a new chat. */ }
    }
    return undefined;
  }, () => 'Official Codex composer did not appear in ' + name + ' while ' + stage, SIDEBAR_TIMEOUT);
  return { view, workbench, page: page.targetId };
}

async function sendPrompt(inspector, target, label, until) {
  await inspector.send('Target.activateTarget', { targetId: target.page });
  const prompt = 'chat-smoke-' + label;
  assert.equal(await sidebar(inspector, target.view,
    'const editor=doc.querySelector(' + JSON.stringify(editorSelector) + ');'
    + 'editor.focus();if(editor.tagName==="TEXTAREA")editor.select();else doc.getSelection().selectAllChildren(editor);'
    + 'doc.execCommand("insertText",false,' + JSON.stringify(prompt) + ');'
    + 'return (editor.value??editor.textContent).trim();'), prompt);
  // The editor can render before the window has loaded its local Codex configuration.
  await until(() => sidebar(inspector, target.view, `
    const send = doc.querySelector('button[aria-label="Send"]:not(:disabled):not([aria-disabled="true"])');
    if (!send) return false;
    send.click();
    return true;
  `), 'The Codex composer did not become ready to submit: ' + label);
}

async function findLauncherTree(window, installation) {
  const script = [
    '$root = Get-CimInstance Win32_Process -Filter "ParentProcessId = ' + Number(window.pid) + ' AND Name = \'chat-launcher.exe\'"',
    '$root | ForEach-Object {',
    '  $launcher = $_',
    '  $relay = @(Get-CimInstance Win32_Process -Filter ("ParentProcessId = " + $launcher.ProcessId) |',
    "    Where-Object { $_.CreationDate -ge $launcher.CreationDate -and $_.CommandLine -match 'chatRelay\\.js(?:\"|\\s|$)' })",
    '  $child = $relay | ForEach-Object {',
    '    $parent = $_',
    '    Get-CimInstance Win32_Process -Filter ("ParentProcessId = " + $parent.ProcessId + " AND Name = \'codex.exe\'") |',
    "      Where-Object { $_.CreationDate -ge $parent.CreationDate -and $_.CommandLine -match '\\bapp-server\\b' }",
    '  }',
    '  [pscustomobject]@{ path = $launcher.ExecutablePath; launcher = $launcher.ProcessId; relay = @($relay.ProcessId); codex = @($child.ProcessId) }',
    '} | ConvertTo-Json -Compress',
  ].join('\n');
  try {
    const { stdout } = await run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 15000 });
    if (!stdout.trim()) return undefined;
    const values = JSON.parse(stdout);
    return [values].flat().find(value => value.path?.toLowerCase() === installation.toLowerCase()
      && value.relay.length > 0 && value.codex.length > 0);
  } catch (error) {
    if (error.killed && error.signal === 'SIGTERM') return undefined;
    throw error;
  }
}

function running(pid) {
  try { process.kill(pid, 0); return true; }
  catch { return false; }
}

function auditRecords(logs, event = 'approval.sent') {
  return auditFiles(logs).flatMap(filename => {
    return fs.readFileSync(filename, 'utf8').split('\n').flatMap(line => {
      const begin = line.indexOf('{');
      if (begin < 0) return [];
      const value = JSON.parse(line.slice(begin));
      return value.event === event && value.source === 'chat' ? [value] : [];
    });
  });
}

withIntegrationRun(repo, 'chat', async ({ base, evidence, logs, signal, launch }) => {
  assert.equal(process.platform, 'win32');
  const code = vscodeExecutable();
  const until = (check, description, timeout) => poll(check, description, timeout, signal);
  const data = path.join(base, 'vscode');
  const exts = path.join(base, 'extensions');
  const tested = path.join(exts, 'local-codex.codex-auto-accept-' + autoAcceptVersion);
  stageExtension(repo, tested, process.argv.includes('--build'));
  const { bundledCodex } = require(path.join(tested, 'out', 'chatInstall.js'));
  const official = process.env.CODEX_AUTO_ACCEPT_CODEX_IDE?.trim() || installedOfficial(bundledCodex);
  const bundle = official && bundledCodex(official);
  assert.ok(bundle, 'Set CODEX_AUTO_ACCEPT_CODEX_IDE to an installed official extension directory');
  const codexState = path.join(base, 'codex');
  const folder = path.join(base, 'workspace');
  const workspace = name => path.join(base, name + '.code-workspace');
  const userSettings = path.join(data, 'User', 'settings.json');
  const staleLauncher = path.join(data, 'User', 'globalStorage', 'local-codex.codex-auto-accept', 'chat',
    'v1-test01', 'chat-launcher.exe');
  fs.mkdirSync(path.dirname(userSettings), { recursive: true });
  fs.mkdirSync(folder);
  for (const name of ['Chat Integration One', 'Chat Integration Two']) {
    fs.writeFileSync(workspace(name), JSON.stringify({ folders: [{ path: folder }] }));
  }
  fs.writeFileSync(userSettings, JSON.stringify({
    'security.workspace.trust.enabled': false,
    'workbench.startupEditor': 'none',
    'workbench.welcomePage.walkthroughs.openOnInstall': false,
    'telemetry.telemetryLevel': 'off',
    'chatgpt.localeOverride': 'en',
    'chatgpt.cliExecutable': staleLauncher,
    'git.openRepositoryInParentFolders': 'never',
    'settingsSync.ignoredSettings': ['editor.fontSize'],
    'codexAutoAccept.chat.allowedMcpTools': ['binding/binlog_evaluations'],
    'extensions.autoUpdate': 'off',
    'extensions.autoCheckUpdates': false,
    'update.mode': 'none',
  }));
  fs.cpSync(official, path.join(exts, path.basename(official)), { recursive: true });
  const driver = path.join(exts, 'local-test.chat-driver-0.0.1');
  fs.mkdirSync(driver);
  fs.copyFileSync(path.join(repo, 'test', 'fixtures', 'chat-driver.cjs'), path.join(driver, 'driver.cjs'));
  fs.writeFileSync(path.join(driver, 'package.json'), JSON.stringify({
    name: 'chat-driver', publisher: 'local-test', version: '0.0.1', engines: { vscode: '^1.93.0' },
    activationEvents: ['onStartupFinished'], main: './driver.cjs',
  }));
  const results = path.join(evidence, 'results.txt');
  fs.writeFileSync(results, 'Official Codex ' + bundle.version + '\n');
  function pass(name) {
    const line = 'PASS ' + name;
    fs.appendFileSync(results, line + '\n');
    console.log(line);
  }
  let provider;
  let primary;
  let inspector;
  let first;
  let callId = 0;
  try {
    provider = await startProvider();
    writeProviderConfig(codexState, provider.url, { mcp: true });
    const portServer = createServer();
    await once(portServer.listen(0, '127.0.0.1'), 'listening');
    const port = portServer.address().port;
    await new Promise(resolve => portServer.close(resolve));
    const standardFlags = [
      '--user-data-dir=' + data, '--extensions-dir=' + exts, '--shared-data-dir=' + path.join(base, 'shared'),
      '--disable-gpu', '--disable-updates', '--skip-welcome',
      '--disable-telemetry', '--disable-crash-reporter', '--new-window',
      ...(process.env.CODEX_AUTO_ACCEPT_TEST_NO_SANDBOX === '1' ? ['--no-sandbox', '--disable-gpu-sandbox'] : []),
      '--proxy-server=' + provider.proxy, '--proxy-bypass-list=127.0.0.1;localhost',
    ];
    const env = {
      ...process.env,
      CODEX_HOME: codexState,
      CODEX_AUTO_ACCEPT_CHAT_TEST_ROOT: base,
      HTTP_PROXY: provider.proxy,
      HTTPS_PROXY: provider.proxy,
      ALL_PROXY: provider.proxy,
      NO_PROXY: '127.0.0.1,localhost',
    };
    for (const key of ['OPENAI_API_KEY', 'CODEX_API_KEY', 'CHATGPT_AUTH_TOKEN', 'CODEX_EXEC_SERVER_URL']) delete env[key];
    const openWindow = (name, inspect = false) => launch(code, [
      ...standardFlags, ...(inspect ? ['--remote-debugging-port=' + port, '--remote-debugging-address=127.0.0.1'] : []),
      workspace(name),
    ], env);
    primary = openWindow('Chat Integration One', true);
    function windows() {
      return fs.readdirSync(base).filter(name => /^window-\d+\.json$/.test(name)).map(name => json(path.join(base, name))).filter(Boolean);
    }
    async function perform(window, action) {
      const prefix = path.join(base, 'window-' + window.pid);
      const id = ++callId;
      fs.writeFileSync(prefix + '.tmp', JSON.stringify({ id, action }));
      fs.renameSync(prefix + '.tmp', prefix + '.request');
      const result = await until(() => {
        const reply = json(prefix + '.response');
        return reply?.id === id ? reply : undefined;
      }, 'Workbench command did not finish: ' + action);
      assert.equal(result.error, undefined);
      return result;
    }
    console.log('Chat integration with official Codex', bundle.version);
    first = await until(async () => {
      const { child, exited } = primary;
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) {
        const exit = await exited;
        throw exit.error ?? Error('Chat integration host exited with ' + (exit.code ?? exit.signal));
      }
      return windows().find(window =>
        window.workspace?.toLowerCase() === workspace('Chat Integration One').toLowerCase());
    }, 'First isolated extension host did not start', STARTUP_TIMEOUT);
    assert.equal(fs.existsSync(staleLauncher), false);
    let configured = await until(async () => {
      const result = await perform(first, 'inspect');
      return result.cliExecutable && result.cliExecutable.toLowerCase() !== staleLauncher.toLowerCase()
        && fs.existsSync(result.cliExecutable) ? result : undefined;
    }, 'The missing managed bridge was not updated automatically');
    assert.ok(configured.cliExecutable?.endsWith('chat-launcher.exe'), 'automatic update installed the launcher');
    assert.notEqual(configured.cliExecutable.toLowerCase(), staleLauncher.toLowerCase());
    assert.ok(fs.existsSync(configured.cliExecutable));
    assert.ok(fs.existsSync(path.join(path.dirname(configured.cliExecutable), 'bridge.json')));
    assert.deepEqual(configured.ignoredSettings, ['editor.fontSize', 'chatgpt.cliExecutable']);
    pass('chat-automatically-repairs-missing-managed-bridge');
    inspector = await openInspector(port, until, signal);
    async function reloadFirst(previousLauncher) {
      const before = new Set(windows().map(window => window.pid));
      const existingTargets = new Set((await inspector.send('Target.getTargets')).targetInfos.map(target => target.targetId));
      await perform(first, 'reload');
      first = await until(() => windows().find(window => !before.has(window.pid)
        && window.workspace?.toLowerCase() === workspace('Chat Integration One').toLowerCase()),
      'Configured VS Code window did not reload', STARTUP_TIMEOUT);
      if (previousLauncher) {
        configured = await until(async () => {
          const result = await perform(first, 'inspect');
          return result.cliExecutable && result.cliExecutable.toLowerCase() !== previousLauncher.toLowerCase()
            && fs.existsSync(result.cliExecutable) ? result : undefined;
        }, 'The modified bridge was not updated automatically');
        // The official extension may already have started against the old
        // launcher before our update; the user can reload without losing work.
        return reloadFirst();
      }
      await perform(first, 'sidebar');
      await perform(first, 'newChat');
      return findView(inspector, 'Chat Integration One', until, existingTargets);
    }
    const previousLauncher = configured.cliExecutable;
    fs.writeFileSync(path.join(path.dirname(previousLauncher), 'chatProtocol.js'), 'outdated protocol fixture');
    let view = await reloadFirst(previousLauncher);
    assert.deepEqual(fs.readFileSync(path.join(path.dirname(configured.cliExecutable), 'chatProtocol.js')),
      fs.readFileSync(path.join(tested, 'out', 'chatProtocol.js')));
    pass('chat-automatically-replaces-modified-current-revision-bridge');
    const worked = label => provider.requests.some(item => item.label === label && JSON.stringify(item.output)
      ?.includes('chat-executed-' + label));
    const visibleApproval = target => sidebar(inspector, target.view, 'return !!(' + allowButton + ');');
    const state = (target, label) => inspect(inspector, target.workbench,
      `(${statusItems})[0]?.innerText.includes(${JSON.stringify('Chat ' + label)})`);
    async function pending(target, label) {
      await sendPrompt(inspector, target, label, until);
      await until(() => visibleApproval(target), 'The native approval prompt did not render: ' + label);
      assert.equal(worked(label), false);
    }
    async function acceptManually(target, label) {
      assert.equal(await sidebar(inspector, target.view, 'const button=' + allowButton + ';if(!button)return false;'
        + 'button.click();return true;'), true);
      await until(() => worked(label), 'Manual approval did not execute: ' + label);
    }
    await pending(view, 'one');
    assert.ok(await state(view, 'OFF'));
    await enableChatFromStatusMenu(inspector, view, until);
    await until(() => state(view, 'ON'), 'Window could not switch Chat ON');
    assert.ok(await inspect(inspector, view.workbench, `(${statusItems})[0]?.innerText.includes('CLI 無終端')`));
    await until(() => worked('one'), 'The enabled Codex Chat window did not approve');
    await until(async () => !(await visibleApproval(view)), 'The accepted approval card did not disappear');
    pass('chat-off-to-on-answers-native-pending-approval');

    await sendPrompt(inspector, view, 'already-on', until);
    await until(() => worked('already-on'), 'Chat ON did not automatically approve the next command');
    await until(async () => !(await visibleApproval(view)), 'The Chat ON approval card did not disappear');
    pass('chat-on-automatically-approves-command-and-clears-card');

    await sendPrompt(inspector, view, 'mcp', until);
    await until(() => sidebar(inspector, view.view, `
      return doc.body.textContent.includes('binlog_evaluations') && [...doc.querySelectorAll('button')].some(button =>
        ['Allow', 'Allow once'].includes(button.innerText.trim()) && !button.disabled && button.getClientRects().length > 0);
    `), 'The native MCP approval card was not available for manual approval');
    await delay(350, undefined, { signal });
    assert.deepEqual(provider.mcpCalls, []);
    assert.deepEqual(json(userSettings)['codexAutoAccept.chat.allowedMcpTools'], ['binding/binlog_evaluations']);
    assert.equal(await sidebar(inspector, view.view, `
      const button = [...doc.querySelectorAll('button')].find(item =>
        ['Allow', 'Allow once'].includes(item.innerText.trim()) && !item.disabled && item.getClientRects().length > 0);
      if (!button) return false;
      button.click();
      return true;
    `), true);
    await until(() => worked('mcp'), 'Manual MCP approval did not complete');
    assert.deepEqual(provider.mcpCalls, ['binlog_evaluations']);
    pass('chat-preserves-legacy-setting-and-leaves-mcp-manual');

    view = await reloadFirst();
    await pending(view, 'relaunched');
    assert.ok(await state(view, 'OFF'));
    pass('chat-reload-of-enabled-window-starts-off');
    await perform(first, 'toggle');
    await until(() => worked('relaunched'), 'The re-enabled Chat window did not approve');

    const existing = new Set((await inspector.send('Target.getTargets')).targetInfos.map(target => target.targetId));
    openWindow('Chat Integration Two');
    const second = await until(() => windows().find(window =>
      window.workspace?.toLowerCase() === workspace('Chat Integration Two').toLowerCase()),
      'Second isolated extension host did not start', STARTUP_TIMEOUT);
    await perform(second, 'sidebar');
    const other = await findView(inspector, 'Chat Integration Two', until, existing);
    await until(() => state(other, 'OFF'), 'The second window did not connect with Chat OFF');
    await pending(other, 'two');
    await acceptManually(other, 'two');
    pass('chat-two-windows-sharing-workspace-keep-separate-approval-state');

    const liveLauncher = configured.cliExecutable;
    fs.writeFileSync(path.join(path.dirname(liveLauncher), 'chatProtocol.js'), 'outdated live protocol fixture');
    await perform(first, 'toggle');
    configured = await until(async () => {
      const result = await perform(first, 'inspect');
      return result.cliExecutable && result.cliExecutable.toLowerCase() !== liveLauncher.toLowerCase()
        && fs.existsSync(result.cliExecutable) ? result : undefined;
    }, 'An active stale bridge was not updated');
    await until(async () => {
      if (await state(other, '連線失敗')) throw Error('The second window could not rebind after a bridge update');
      return await state(other, '等連線') || await state(other, 'OFF');
    }, 'The second window did not disarm after the bridge update');
    assert.equal(await state(view, 'ON'), false);
    pass('chat-live-bridge-update-disarms-both-windows');

    view = await reloadFirst();
    await until(() => state(view, 'OFF'), 'The updated window did not start OFF');
    await perform(first, 'toggle');
    await until(() => state(view, 'ON'), 'The updated window did not reconnect');
    await sendPrompt(inspector, view, 'hot-updated', until);
    await until(() => worked('hot-updated'), 'The updated bridge did not approve the next command');
    await until(async () => !(await visibleApproval(view)), 'The updated approval card did not disappear');
    pass('chat-live-update-reconnects-and-approves-after-reload');

    const tree = await until(() => findLauncherTree(first, configured.cliExecutable),
      'The isolated launcher process was not found');
    assert.equal(tree.relay.length, 1);
    assert.equal(tree.codex.length, 1);
    assert.ok(running(tree.relay[0]) && running(tree.codex[0]));
    process.kill(tree.launcher);
    await until(() => ![tree.launcher, ...tree.relay, ...tree.codex].some(running),
      'The launcher or its App Server survived termination');
    await until(async () => await state(view, '等連線') || await state(view, 'OFF'),
      'The window stayed ON after process termination');
    pass('chat-killed-launcher-stops-its-relay-and-app-server');

    const restored = await perform(first, 'restore');
    assert.equal(restored.cliExecutable, undefined);
    assert.deepEqual(restored.ignoredSettings, ['editor.fontSize']);
    await perform(second, 'close');
    await until(async () => !(await inspector.send('Target.getTargets')).targetInfos.some(target =>
      target.type === 'page' && target.title.includes('Chat Integration Two')), 'Second window did not close');
    view = await reloadFirst();
    await pending(view, 'restored');
    await acceptManually(view, 'restored');
    const entries = await until(() => {
      const records = auditRecords(logs);
      return records.length >= 4 ? records : undefined;
    }, 'The native Chat audit record was not persisted');
    assert.equal(entries.length, 4);
    for (const label of ['one', 'already-on', 'relaunched', 'hot-updated']) {
      assert.equal(entries.filter(record => record.kind === 'command'
        && record.content.includes('chat-executed-' + label)).length, 1);
    }
    assert.equal(entries.some(record => record.kind === 'mcp'), false);
    assert.deepEqual(json(userSettings)['codexAutoAccept.chat.allowedMcpTools'], ['binding/binlog_evaluations']);
    assert.deepEqual(provider.mcpCalls, ['binlog_evaluations']);
    pass('chat-restore-and-one-native-audit-entry-per-auto-approval');
  } finally {
    inspector?.close();
    if (first && primary?.child.exitCode === null && primary.child.signalCode === null) {
      const prefix = path.join(base, 'window-' + first.pid);
      try { fs.writeFileSync(prefix + '.request', JSON.stringify({ id: ++callId, action: 'quit' })); }
      catch { /* The integration runner can terminate this isolated process tree. */ }
      await Promise.race([primary.exited, delay(15000, undefined, { ref: false })]);
    }
    provider?.dispose();
  }
}).catch(error => { console.error(error); process.exitCode = 1; });
