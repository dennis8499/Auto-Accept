import * as path from 'node:path';
import type * as VSCode from 'vscode';
import { AuditLog } from './auditLog';
import { ChatHost, workspaceContains } from './chatHost';
import { ChatSettings, CLI_SETTING, configureChat, ownedBridge, restoreChat } from './chatInstall';
import { IDE_VERSION, localPath } from './chatProtocol';

export function activateChat(vscode: typeof VSCode, context: VSCode.ExtensionContext, audit: AuditLog): VSCode.Disposable | undefined {
  if (process.platform !== 'win32' || process.arch !== 'x64' || !localPath(context.globalStorageUri?.fsPath)
    || vscode.env.uiKind !== vscode.UIKind.Desktop || vscode.env.remoteName) return undefined;
  const root = path.join(context.globalStorageUri.fsPath, 'chat');
  const official = () => vscode.extensions.getExtension('openai.chatgpt');
  const settings: ChatSettings = {
    readCli: () => vscode.workspace.getConfiguration('chatgpt').inspect('cliExecutable')?.globalValue,
    readSyncExclusions: () => vscode.workspace.getConfiguration('settingsSync').inspect<string[]>('ignoredSettings')?.globalValue,
    writeCli: async value => vscode.workspace.getConfiguration('chatgpt')
      .update('cliExecutable', value, vscode.ConfigurationTarget.Global),
    writeSyncExclusions: async value => vscode.workspace.getConfiguration('settingsSync')
      .update('ignoredSettings', value, vscode.ConfigurationTarget.Global),
  };
  const status = vscode.window.createStatusBarItem('codexAutoAccept.chat', vscode.StatusBarAlignment.Right, 99);
  status.name = 'Codex Chat Auto-Accept';
  status.command = 'codexAutoAccept.toggleChat';
  let host: ChatHost | undefined;
  let hostLauncher: string | undefined;
  let note: string | undefined;

  function supportedWindow(): boolean {
    return vscode.workspace.isTrusted && !!vscode.workspace.workspaceFolders?.some(folder => folder.uri.scheme === 'file')
      && !vscode.workspace.getConfiguration('chatgpt').get('runCodexInWindowsSubsystemForLinux');
  }

  function workspaceIncludes(cwd: string): boolean {
    if (!supportedWindow() || settings.readCli() !== hostLauncher) return false;
    const roots = vscode.workspace.workspaceFolders?.filter(folder => folder.uri.scheme === 'file')
      .map(folder => folder.uri.fsPath) ?? [];
    return workspaceContains(roots, cwd);
  }

  function updateStatus(): void {
    if (!official() && !hostLauncher && !ownedBridge(root, settings.readCli())) {
      status.hide();
      return;
    }
    const configured = !!ownedBridge(root, settings.readCli());
    const active = host?.active === true;
    const state = !configured ? '未設定' : host?.changing ? '切換中' : active ? 'ON' : 'OFF';
    status.text = (active ? '$(zap) ' : '$(comment-discussion) ') + 'Codex Chat Auto-Accept: ' + state;
    status.tooltip = note ?? (!configured ? '點擊可開啟 Codex Chat 設定指令。'
      : !host?.connected ? '等待此視窗的官方 Codex Chat 連線。設定後請重新載入 VS Code。'
        : active ? '此視窗的本機工作區對話會自動送出單次同意。點擊關閉。'
          : '點擊開啟此視窗的 Codex Chat 單次核准。');
    status.backgroundColor = active ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
    status.show();
  }

  function refresh(): void {
    const configured = ownedBridge(root, settings.readCli());
    const installation = supportedWindow() && official()?.packageJSON.version === IDE_VERSION
      && settings.readSyncExclusions()?.includes(CLI_SETTING) ? configured : undefined;
    if (installation?.launcher !== hostLauncher) {
      host?.dispose();
      host = undefined;
      hostLauncher = installation?.launcher;
      if (installation) {
        host = new ChatHost(installation.secret, process.pid, workspaceIncludes, updateStatus,
          message => audit.write('approval.sent', undefined, { source: 'chat', ...message }), () => {
            host = undefined;
            hostLauncher = undefined;
            note = '本機轉接器連線失敗。請重新載入 VS Code 或還原 Codex Chat 設定。';
            audit.write('watch.error', undefined, { source: 'chat', reason: note }, 'warn');
            updateStatus();
          });
      }
    }
    updateStatus();
  }

  function offerReload(text: string): void {
    void vscode.window.showInformationMessage(text, '重新載入').then(action => {
      if (action === '重新載入') return vscode.commands.executeCommand('workbench.action.reloadWindow');
    });
  }

  const registrations = [
    status,
    vscode.commands.registerCommand('codexAutoAccept.configureChat', async () => {
      const extension = official();
      if (!extension || !supportedWindow()) {
        void vscode.window.showInformationMessage('請在受信任的 Windows 本機工作區安裝並開啟官方 Codex 擴充套件。');
        return;
      }
      try {
        await configureChat(settings, root, context.asAbsolutePath('out'), process.execPath, extension.extensionPath);
        note = undefined;
        refresh();
        if (!host?.connected) offerReload('Codex Chat 自動核准已設定。重新載入 VS Code 後可使用狀態列開關。');
      } catch (error) {
        void vscode.window.showWarningMessage('Codex Chat 設定失敗：' + (error instanceof Error ? error.message : String(error)));
      }
    }),
    vscode.commands.registerCommand('codexAutoAccept.restoreChat', async () => {
      try {
        if (await restoreChat(settings, root)) {
          note = undefined;
          refresh();
          offerReload('已還原 Codex CLI 路徑。請重新載入 VS Code。');
        } else {
          void vscode.window.showInformationMessage('目前的 Codex CLI 路徑不屬於 Codex Auto-Accept。');
        }
      } catch (error) {
        void vscode.window.showWarningMessage('Codex Chat 還原失敗：' + (error instanceof Error ? error.message : String(error)));
      }
    }),
    vscode.commands.registerCommand('codexAutoAccept.toggleChat', async () => {
      if (host?.connected) {
        host.toggle();
      } else if (!ownedBridge(root, settings.readCli())) {
        const action = await vscode.window.showInformationMessage('請先設定 Codex Chat 自動核准。', '開啟設定');
        if (action === '開啟設定') await vscode.commands.executeCommand('codexAutoAccept.configureChat');
      } else {
        void vscode.window.showInformationMessage('等待支援的本機 Codex Chat 連線。請重新載入 VS Code。');
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => { host?.disarm(); refresh(); }),
    vscode.workspace.onDidGrantWorkspaceTrust(refresh),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration(CLI_SETTING) || event.affectsConfiguration('settingsSync.ignoredSettings')
        || event.affectsConfiguration('chatgpt.runCodexInWindowsSubsystemForLinux')) refresh();
    }),
    vscode.extensions.onDidChange(refresh),
  ];
  refresh();
  return {
    dispose() {
      host?.dispose();
      for (const item of registrations) item.dispose();
    },
  };
}
