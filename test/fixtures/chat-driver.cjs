const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');

const commands = {
  configure: 'codexAutoAccept.configureChat',
  toggle: 'codexAutoAccept.toggleChat',
  restore: 'codexAutoAccept.restoreChat',
  sidebar: 'chatgpt.openSidebar',
  newChat: 'chatgpt.newChat',
};

async function activate(context) {
  const directory = process.env.CODEX_AUTO_ACCEPT_CHAT_TEST_ROOT;
  if (!directory) return;
  const extension = vscode.extensions.getExtension('local-codex.codex-auto-accept');
  if (!extension) throw Error('Auto-Accept extension not installed in the test profile');
  await extension.activate();
  const prefix = path.join(directory, 'window-' + process.pid);
  const run = setInterval(async () => {
    if (!fs.existsSync(prefix + '.request')) return;
    const { action, id, value } = JSON.parse(fs.readFileSync(prefix + '.request', 'utf8'));
    fs.unlinkSync(prefix + '.request');
    const result = { id };
    try {
      if (commands[action]) await vscode.commands.executeCommand(commands[action]);
      const config = vscode.workspace.getConfiguration();
      if (action === 'setAllowedMcpTools') {
        await config.update('codexAutoAccept.chat.allowedMcpTools', value, vscode.ConfigurationTarget.Global);
      }
      result.cliExecutable = config.inspect('chatgpt.cliExecutable')?.globalValue;
      result.ignoredSettings = config.get('settingsSync.ignoredSettings');
    } catch (error) {
      result.error = String(error);
    }
    fs.writeFileSync(prefix + '.response', JSON.stringify(result));
    if (action === 'reload') void vscode.commands.executeCommand('workbench.action.reloadWindow');
    if (action === 'close') void vscode.commands.executeCommand('workbench.action.closeWindow');
    if (action === 'quit') void vscode.commands.executeCommand('workbench.action.quit');
  }, 35);
  context.subscriptions.push({ dispose: () => clearInterval(run) });
  fs.writeFileSync(prefix + '.json', JSON.stringify({
    pid: process.pid, workspace: vscode.workspace.workspaceFile?.fsPath, version: vscode.version,
    storageScheme: context.globalStorageUri.scheme,
  }));
}

module.exports = { activate };
