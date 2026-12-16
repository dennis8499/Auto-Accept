const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');

exports.run = async () => {
  const installed = vscode.extensions.getExtension('local-codex.codex-auto-accept');
  assert.ok(installed, 'the VSIX must be installed in the isolated extension directory');
  await installed.activate();
  const commands = await vscode.commands.getCommands(true);
  assert.ok(commands.includes('codexAutoAccept.toggle'));
  assert.ok(commands.includes('codexAutoAccept.configureChat'));
  assert.ok(commands.includes('codexAutoAccept.recoverChat'));
  for (const file of ['chat-launcher.exe', 'chat-launcher.exe.config']) {
    assert.ok(fs.existsSync(path.join(installed.extensionPath, 'out', file)), file + ' must be packaged');
  }
  const { TerminalScreen } = require(path.join(installed.extensionPath, 'out', 'terminalScreen.js'));
  const screen = new TerminalScreen();
  try {
    screen.write('\x1b[?2026h\x1b[2J\x1b[H\r\n  Would you like to run the following command?\r\n' +
      '  $ echo packaged\r\n› 1. Yes, proceed (y)\r\n  2. Yes, and do not ask again for this session (a)\r\n' +
      '  3. No, and tell Codex what to do differently (esc)\r\n  Press enter to confirm or esc to cancel\r\n\x1b[?2026l');
    assert.equal(screen.inspect().detection.prompt?.kind, 'command');
  } finally { screen.dispose(); }
  console.log('PASS packaged VSIX activation and terminal approval');
};
