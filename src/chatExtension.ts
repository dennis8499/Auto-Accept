import * as path from 'node:path';
import type * as VSCode from 'vscode';
import { AuditLog } from './auditLog';
import { ChatHost, workspaceContains } from './chatHost';
import { bridgeMatches, bundledCodex, ChatInstall, ChatSettings, chatSettingsConflict, CLI_SETTING,
  configureChat, ownedBridge, restoreChat } from './chatInstall';
import { chatVersions, localPath, MCP_SKIP_REASONS } from './chatProtocol';

const MCP_TOOLS_SETTING = 'chat.allowedMcpTools';

export interface ChatStatus {
  label: string;
  detail: string;
  active: boolean;
  canRestore: boolean;
  action?: 'extensions' | 'configure' | 'reload' | 'toggle';
}

interface ChatSetup extends Omit<ChatStatus, 'active'> {
  officialDirectory?: string;
  version?: string;
  installation?: ChatInstall;
}

export interface ChatControls extends VSCode.Disposable {
  getStatus(): ChatStatus;
}

export function activateChat(vscode: typeof VSCode, context: VSCode.ExtensionContext, audit: AuditLog,
  onChange: () => void): ChatControls | undefined {
  if (process.platform !== 'win32' || process.arch !== 'x64' || !localPath(context.globalStorageUri?.fsPath)
    || vscode.env.uiKind !== vscode.UIKind.Desktop || vscode.env.remoteName) return undefined;
  const root = path.join(context.globalStorageUri.fsPath, 'chat');
  const settings: ChatSettings = {
    readCli: () => vscode.workspace.getConfiguration('chatgpt').inspect('cliExecutable')?.globalValue,
    readSyncExclusions: () => vscode.workspace.getConfiguration('settingsSync').inspect<string[]>('ignoredSettings')?.globalValue,
    writeCli: async value => vscode.workspace.getConfiguration('chatgpt')
      .update('cliExecutable', value, vscode.ConfigurationTarget.Global),
    writeSyncExclusions: async value => vscode.workspace.getConfiguration('settingsSync')
      .update('ignoredSettings', value, vscode.ConfigurationTarget.Global),
  };
  let host: ChatHost | undefined;
  let hostLauncher: string | undefined;
  let connectionError: string | undefined;
  let setup: ChatSetup;

  function workspaceIssue(): string | undefined {
    if (vscode.workspace.getConfiguration('chatgpt').get('runCodexInWindowsSubsystemForLinux')) {
      return 'Chat 自動核准需要在 Windows 本機執行 Codex。';
    }
    if (!vscode.workspace.workspaceFolders?.some(folder => folder.uri.scheme === 'file')) {
      return '請開啟本機工作區資料夾。';
    }
    if (!vscode.workspace.isTrusted) return '請在受信任的工作區使用 Chat 自動核准。';
    return undefined;
  }

  function workspaceIncludes(cwd: string): boolean {
    if (workspaceIssue() || settings.readCli() !== hostLauncher) return false;
    const roots = vscode.workspace.workspaceFolders?.filter(folder => folder.uri.scheme === 'file')
      .map(folder => folder.uri.fsPath) ?? [];
    return workspaceContains(roots, cwd);
  }

  function allowsMcpTool(tool: string): boolean {
    const configured = vscode.workspace.getConfiguration('codexAutoAccept').inspect<unknown>(MCP_TOOLS_SETTING)?.globalValue;
    return Array.isArray(configured) && configured.includes(tool);
  }

  function inspectSetup(): ChatSetup {
    const cli = settings.readCli();
    const owned = ownedBridge(root, cli);
    const canRestore = !!owned;
    const extension = vscode.extensions.getExtension('openai.chatgpt');
    if (!extension) {
      return { label: '找不到', detail: '目前視窗找不到已啟用的官方 Codex 擴充套件（openai.chatgpt）。',
        action: 'extensions', canRestore };
    }
    const version = extension.packageJSON.version;
    if (!chatVersions(version)) {
      const detected = typeof version === 'string' ? '官方 Codex ' + version : '偵測到官方 Codex';
      return { label: '版本不相容', detail: detected + '。請使用官方側邊欄手動核准。', canRestore };
    }
    const detected = '官方 Codex ' + version + '。';
    const problem = workspaceIssue();
    if (problem) return { label: '不可用', detail: detected + problem, canRestore };
    const bundled = bundledCodex(extension.extensionPath);
    if (!bundled || bundled.version !== version) {
      return { label: '找不到執行檔', detail: detected + '請檢查官方擴充套件內附的 Windows x64 Codex。', canRestore };
    }
    const sync = settings.readSyncExclusions();
    const conflict = chatSettingsConflict(cli, owned, sync);
    if (conflict) return { label: '設定衝突', detail: detected + conflict, canRestore };
    const ready = owned && sync?.includes(CLI_SETTING) && bridgeMatches(owned, bundled, process.execPath);
    const available = { officialDirectory: extension.extensionPath, version, canRestore };
    if (ready) {
      return { ...available, installation: owned, label: '等連線', action: 'reload',
        detail: detected + '等待此視窗的官方 Codex Chat 連線。請開啟 Codex 側邊欄，或重新載入 VS Code。' };
    }
    return { ...available, label: owned ? '需修復' : '未設定', action: 'configure',
      detail: detected + (owned ? '請更新本機轉接器設定。' : '請設定 Codex Chat 自動核准。') };
  }

  function getStatus(): ChatStatus {
    const { label, detail, action, canRestore, version } = setup;
    const active = host?.active === true;
    if (host?.connected) {
      const detected = '官方 Codex ' + version + '。';
      return host.changing
        ? { label: '切換中', detail: detected + '正在更新此視窗的 Chat 開關。', active, canRestore }
        : { label: active ? 'ON' : 'OFF', detail: detected + (active ? '此視窗會自動送出單次同意。' : '此視窗使用手動核准。'),
          action: 'toggle', active, canRestore };
    }
    if (setup.installation && connectionError) {
      return { label: '連線失敗', detail: connectionError, action: 'reload', active, canRestore };
    }
    return { label, detail, action, active, canRestore };
  }

  function refresh(): void {
    setup = inspectSetup();
    const installation = setup.installation;
    if (installation?.launcher !== hostLauncher) {
      host?.dispose();
      host = undefined;
      hostLauncher = installation?.launcher;
      connectionError = undefined;
      if (installation) {
        host = new ChatHost(installation.secret, process.pid, workspaceIncludes, onChange,
          message => audit.write('approval.sent', undefined, { source: 'chat', ...message }), () => {
            if (hostLauncher !== installation.launcher) return;
            host = undefined;
            hostLauncher = undefined;
            connectionError = '本機轉接器連線失敗。請重新載入 VS Code 或還原 Codex Chat 設定。';
            audit.write('watch.error', undefined, { source: 'chat', reason: connectionError }, 'warn');
            onChange();
          }, allowsMcpTool, diagnostic => audit.write('approval.skipped', undefined, {
            source: 'chat', kind: 'mcp', ...diagnostic, reason: MCP_SKIP_REASONS[diagnostic.reasonCode],
          }));
      }
    }
    onChange();
  }

  function offerReload(text: string): void {
    void vscode.window.showInformationMessage(text, '重新載入').then(action => {
      if (action === '重新載入') return vscode.commands.executeCommand('workbench.action.reloadWindow');
    });
  }

  const registrations = [
    vscode.commands.registerCommand('codexAutoAccept.configureChat', async () => {
      refresh();
      if (!setup.officialDirectory) {
        void vscode.window.showInformationMessage(setup.detail);
        return;
      }
      try {
        await configureChat(settings, root, context.asAbsolutePath('out'), process.execPath, setup.officialDirectory);
        refresh();
        if (!host?.connected) offerReload('Codex Chat 自動核准已設定。重新載入 VS Code 後可從狀態列選單切換。');
      } catch (error) {
        void vscode.window.showWarningMessage('Codex Chat 設定失敗：' + (error instanceof Error ? error.message : String(error)));
      }
    }),
    vscode.commands.registerCommand('codexAutoAccept.restoreChat', async () => {
      try {
        if (await restoreChat(settings, root)) {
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
      refresh();
      if (host?.connected) {
        host.toggle();
      } else {
        const status = getStatus();
        if (status.action === 'configure') {
          const action = await vscode.window.showInformationMessage(status.detail, '開啟設定');
          if (action === '開啟設定') await vscode.commands.executeCommand('codexAutoAccept.configureChat');
        } else if (status.action === 'reload') offerReload(status.detail);
        else void vscode.window.showInformationMessage(status.detail);
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => { host?.disarm(); refresh(); }),
    vscode.workspace.onDidGrantWorkspaceTrust(refresh),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('codexAutoAccept.' + MCP_TOOLS_SETTING)) host?.disarm();
      if (event.affectsConfiguration(CLI_SETTING) || event.affectsConfiguration('settingsSync.ignoredSettings')
        || event.affectsConfiguration('chatgpt.runCodexInWindowsSubsystemForLinux')) refresh();
    }),
    vscode.extensions.onDidChange(refresh),
  ];
  refresh();
  return {
    getStatus,
    dispose() {
      host?.dispose();
      for (const item of registrations) item.dispose();
    },
  };
}
