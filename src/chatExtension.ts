import * as path from 'node:path';
import type * as VSCode from 'vscode';
import { AuditLog } from './auditLog';
import { ChatHost, workspaceContains } from './chatHost';
import { bridgeMatches, bundledCodex, ChatInstall, ChatSettings, ChatSettingsBusy, chatSettingsConflict, CLI_SETTING,
  configureChat, missingBridge, ownedBridge, restoreChat, updateManagedChat } from './chatInstall';
import { localPath, CHAT_SKIP_REASONS } from './chatProtocol';

export interface ChatStatus {
  label: string;
  detail: string;
  active: boolean;
  canRestore: boolean;
  action?: 'extensions' | 'configure' | 'recover' | 'reload' | 'toggle';
}

interface ChatSetup extends Omit<ChatStatus, 'active'> {
  officialDirectory?: string;
  version?: string;
  executable?: string;
  installation?: ChatInstall;
  managedUpdate?: boolean;
}

export interface ChatControls extends VSCode.Disposable {
  getStatus(): ChatStatus;
}

export function activateChat(vscode: typeof VSCode, context: VSCode.ExtensionContext, audit: AuditLog,
  onChange: () => void): ChatControls | undefined {
  if (process.platform !== 'win32' || process.arch !== 'x64' || !localPath(context.globalStorageUri?.fsPath)
    || vscode.env.uiKind !== vscode.UIKind.Desktop || vscode.env.remoteName) return undefined;
  const root = path.join(context.globalStorageUri.fsPath, 'chat');
  const buildDirectory = context.asAbsolutePath('out');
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
  let updating: Promise<void> | undefined;
  let updateTimer: ReturnType<typeof setTimeout> | undefined;
  let reloadTimer: ReturnType<typeof setTimeout> | undefined;
  let updateError: string | undefined;
  let busyAttempts = 0;
  let suppressUpdate = false;
  let disposed = false;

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
    if (workspaceIssue() || settings.readCli() !== hostLauncher
      || vscode.extensions.getExtension('openai.chatgpt')?.extensionPath !== setup?.officialDirectory) return false;
    const roots = vscode.workspace.workspaceFolders?.filter(folder => folder.uri.scheme === 'file')
      .map(folder => folder.uri.fsPath) ?? [];
    return workspaceContains(roots, cwd);
  }

  function inspectSetup(): ChatSetup {
    const cli = settings.readCli();
    const owned = ownedBridge(root, cli);
    const missing = !owned && missingBridge(root, cli);
    const canRestore = !!owned || missing;
    const extension = vscode.extensions.getExtension('openai.chatgpt');
    if (!extension) {
      return { label: '找不到', detail: '目前視窗找不到已啟用的官方 Codex 擴充套件（openai.chatgpt）。',
        action: 'extensions', canRestore };
    }
    const bundle = bundledCodex(extension.extensionPath);
    const version = bundle?.version;
    const detected = version ? '官方 Codex ' + version + '。' : '已偵測到官方 Codex。';
    const problem = workspaceIssue();
    if (problem) return { label: '不可用', detail: detected + problem, canRestore };
    if (!bundle) {
      return { label: '找不到執行檔', detail: detected + '請檢查官方擴充套件內附的 Windows x64 Codex。', canRestore };
    }
    const sync = settings.readSyncExclusions();
    const conflict = chatSettingsConflict(cli, canRestore, sync);
    if (conflict) return { label: '設定衝突', detail: detected + conflict, canRestore };
    const ready = owned && sync?.includes(CLI_SETTING) && bridgeMatches(owned, bundle, process.execPath, buildDirectory);
    const available = { officialDirectory: extension.extensionPath, version, executable: bundle.executable, canRestore };
    if (missing) {
      return { ...available, label: '需修復', action: 'recover', managedUpdate: true,
        detail: detected + '本機轉接器設定檔已遺失。可重建 Auto-Accept 轉接器，或還原官方啟動方式。' };
    }
    if (ready) {
      return { ...available, installation: owned, label: '等連線', action: 'reload',
        detail: detected + '等待此視窗的官方 Codex Chat 連線。請開啟 Codex 側邊欄，或重新載入 VS Code。' };
    }
    return { ...available, label: owned ? '需修復' : '未設定', action: owned ? 'recover' : 'configure', managedUpdate: !!owned,
      detail: detected + (owned ? '請更新本機轉接器設定。' : '請設定 Codex Chat 自動核准。') };
  }

  function getStatus(): ChatStatus {
    const { label, detail, action, canRestore, version } = setup;
    const active = host?.active === true;
    if (setup.managedUpdate && (updating || updateTimer)) {
      return { label: '更新中', detail: '正在更新此設定檔的 Codex Chat 轉接器。', active: false, canRestore };
    }
    if (setup.managedUpdate && updateError) {
      return { label: '更新失敗', detail: updateError, action: 'recover', active: false, canRestore };
    }
    if (host?.sessionIssue) {
      const issue = host.sessionIssue;
      return { label: issue === 'source_unverified' ? '來源待確認' : issue === 'bridge_unverified' ? '需重新載入' : '協定待確認',
        active: false, canRestore, action: 'reload',
        detail: issue === 'source_unverified' ? '無法核對目前使用的官方 Codex 執行檔。請重新載入視窗。'
          : issue === 'bridge_unverified' ? '目前 Chat 程序使用舊版轉接器。請重新載入視窗後再開啟自動核准。'
            : '無法確認目前 App Server 的握手格式。請從官方側邊欄處理待核准操作。' };
    }
    if (host?.connected) {
      const detected = version ? '官方 Codex ' + version + '。' : '已連線至官方 Codex。';
      const review = active && host.hasAutoReview;
      const skipped = active && host.lastSkip ? ' 上次略過原因為' + CHAT_SKIP_REASONS[host.lastSkip] : '';
      const monitoring = review ? '此視窗有回合由 Codex 自動審查。外掛會處理送到此視窗的合格核准。'
        : '正在監看此視窗的單次核准。';
      return host.changing
        ? { label: '切換中', detail: detected + '正在更新此視窗的 Chat 開關。', active, canRestore }
        : { label: review ? 'ON（官方審查中）' : active ? 'ON' : 'OFF',
          detail: detected + (active ? monitoring + skipped : '此視窗由 Codex 處理核准。'),
          action: 'toggle', active, canRestore };
    }
    if (setup.installation && connectionError) {
      return { label: '連線失敗', detail: connectionError, action: 'recover', active, canRestore };
    }
    return { label, detail, action, active, canRestore };
  }

  function scheduleManagedUpdate(): void {
    if (disposed || suppressUpdate || updating || updateTimer || updateError || !setup.managedUpdate
      || !setup.officialDirectory) return;
    const officialDirectory = setup.officialDirectory;
    const previous = settings.readCli();
    updating = updateManagedChat(settings, root, buildDirectory, process.execPath, officialDirectory,
      () => !disposed && !suppressUpdate && !workspaceIssue()
        && vscode.extensions.getExtension('openai.chatgpt')?.extensionPath === officialDirectory).then(installation => {
      busyAttempts = 0;
      updating = undefined;
      if (disposed) return;
      refresh();
      if (installation && installation.launcher !== previous && !suppressUpdate) {
        clearTimeout(reloadTimer);
        reloadTimer = setTimeout(() => {
          reloadTimer = undefined;
          if (!disposed && !suppressUpdate && !host?.connected && settings.readCli() === installation.launcher
            && vscode.extensions.getExtension('openai.chatgpt')?.isActive) {
            offerReload('Codex Chat 轉接器已自動更新。請重新載入視窗後，再開啟 Chat 自動核准。');
          }
        }, 2000);
        reloadTimer.unref();
      }
    }, error => {
      updating = undefined;
      if (disposed || suppressUpdate) return;
      if (error instanceof ChatSettingsBusy && busyAttempts++ < 8) {
        updateTimer = setTimeout(() => { updateTimer = undefined; refresh(); }, 250);
        updateTimer.unref();
      } else {
        updateError = 'Codex Chat 轉接器無法自動更新。請選擇修復設定，或還原 Codex Chat 設定。';
        audit.write('watch.error', undefined, { source: 'chat', reason: updateError }, 'warn');
      }
      onChange();
    });
  }

  function refresh(): void {
    if (disposed) return;
    setup = inspectSetup();
    const { installation, executable } = setup;
    if (installation?.launcher !== hostLauncher) {
      host?.dispose();
      host = undefined;
      hostLauncher = installation?.launcher;
      connectionError = undefined;
      if (installation && executable) {
        host = new ChatHost(installation.secret, process.pid, executable, workspaceIncludes, onChange,
          message => audit.write('approval.sent', undefined, { source: 'chat', ...message }), () => {
            if (hostLauncher !== installation.launcher) return;
            host = undefined;
            hostLauncher = undefined;
            connectionError = '本機轉接器連線失敗。請重新載入 VS Code 或還原 Codex Chat 設定。';
            audit.write('watch.error', undefined, { source: 'chat', reason: connectionError }, 'warn');
            onChange();
          }, diagnostic => audit.write('approval.skipped', undefined, {
            source: 'chat', ...diagnostic, reason: CHAT_SKIP_REASONS[diagnostic.reasonCode],
          }));
      }
    } else if (executable) host?.setCodexExecutable(executable);
    if (!setup.managedUpdate) {
      clearTimeout(updateTimer);
      updateTimer = undefined;
      updateError = undefined;
      busyAttempts = 0;
    } else scheduleManagedUpdate();
    onChange();
  }

  function offerReload(text: string): void {
    void vscode.window.showInformationMessage(text, '重新載入').then(action => {
      if (action === '重新載入') return vscode.commands.executeCommand('workbench.action.reloadWindow');
    });
  }

  const registrations = [
    vscode.commands.registerCommand('codexAutoAccept.configureChat', async () => {
      suppressUpdate = true;
      clearTimeout(updateTimer);
      updateTimer = undefined;
      try {
        if (updating) await updating;
        updateError = undefined;
        refresh();
        if (!setup.officialDirectory) {
          void vscode.window.showInformationMessage(setup.detail);
          return;
        }
        await configureChat(settings, root, buildDirectory, process.execPath, setup.officialDirectory);
        refresh();
        if (!host?.connected) offerReload('Codex Chat 自動核准已設定。重新載入 VS Code 後可從狀態列選單切換。');
      } catch (error) {
        void vscode.window.showWarningMessage('Codex Chat 設定失敗：' + (error instanceof Error ? error.message : String(error)));
      } finally {
        suppressUpdate = false;
        refresh();
      }
    }),
    vscode.commands.registerCommand('codexAutoAccept.restoreChat', async () => {
      suppressUpdate = true;
      clearTimeout(updateTimer);
      updateTimer = undefined;
      try {
        if (updating) await updating;
        if (await restoreChat(settings, root)) {
          offerReload('已還原 Codex CLI 路徑。請重新載入 VS Code。');
        } else {
          void vscode.window.showInformationMessage('目前的 Codex CLI 路徑不屬於 Codex Auto-Accept。');
        }
      } catch (error) {
        void vscode.window.showWarningMessage('Codex Chat 還原失敗：' + (error instanceof Error ? error.message : String(error)));
      } finally {
        suppressUpdate = false;
        updateError = undefined;
        refresh();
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
        } else if (status.action === 'recover') await vscode.commands.executeCommand('codexAutoAccept.recoverChat');
        else if (status.action === 'reload') offerReload(status.detail);
        else void vscode.window.showInformationMessage(status.detail);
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
    getStatus,
    dispose() {
      disposed = true;
      clearTimeout(updateTimer);
      clearTimeout(reloadTimer);
      host?.dispose();
      for (const item of registrations) item.dispose();
    },
  };
}
