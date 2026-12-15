import { realpathSync } from 'node:fs';
import * as path from 'node:path';
import type * as VSCode from 'vscode';
import { AuditLog } from './auditLog';
import { ChatHost, workspaceContains } from './chatHost';
import { bridgeMatches, bundledCodex, ChatInstall, ChatSettings, chatSettingsConflict, CLI_SETTING,
  configureChat, missingBridge, ownedBridge, restoreChat } from './chatInstall';
import { isMcpToolKey, localPath, CHAT_SKIP_REASONS } from './chatProtocol';
import { ConfiguredMcpServer, configuredBinlogPreset, isBinlogPresetTool, scanConfiguredMcp } from './chatMcp';
import { openMcpMenu } from './chatMcpMenu';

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
  executable?: string;
  installation?: ChatInstall;
}

export interface ChatControls extends VSCode.Disposable {
  getStatus(): ChatStatus;
  manageMcpTools(): Promise<void>;
}

interface ConfiguredMcpScan {
  executable: string;
  cwd: string;
  controller: AbortController;
  pending: boolean;
  done: Promise<void>;
  servers?: ConfiguredMcpServer[];
}

function canonicalDirectory(value: unknown): string | undefined {
  const directory = localPath(value);
  if (directory) {
    try { return realpathSync.native(directory); }
    catch { return undefined; }
  }
  return undefined;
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
  let configuredScan: ConfiguredMcpScan | undefined;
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

  function savedMcpTools(): string[] | undefined {
    const configured = vscode.workspace.getConfiguration('codexAutoAccept').inspect<unknown>(MCP_TOOLS_SETTING)?.globalValue;
    if (configured === undefined) return undefined;
    return Array.isArray(configured) ? [...new Set(configured.filter(isMcpToolKey))] : [];
  }

  function allowsMcpTool(tool: string, cwd: string, verified?: boolean): boolean | 'verify' {
    const saved = savedMcpTools();
    if (saved !== undefined) return saved.includes(tool);
    const scope = configuredScan;
    const directory = canonicalDirectory(cwd);
    if (!scope?.servers || directory?.toLowerCase() !== scope.cwd.toLowerCase()
      || !isBinlogPresetTool(tool) || !configuredBinlogPreset(scope.servers)) return false;
    return verified ?? 'verify';
  }

  function clearConfiguredScan(): void {
    configuredScan?.controller.abort();
    configuredScan = undefined;
  }

  async function scanMcp(force = false): Promise<void> {
    const official = vscode.extensions.getExtension('openai.chatgpt');
    const bundle = official && bundledCodex(official.extensionPath);
    const folder = vscode.workspace.workspaceFolders?.find(item => item.uri.scheme === 'file');
    const cwd = !workspaceIssue() && canonicalDirectory(folder?.uri.fsPath);
    if (disposed || !bundle || !cwd) {
      clearConfiguredScan();
      return;
    }
    if (!force && configuredScan?.executable === bundle.executable && configuredScan.cwd === cwd) return configuredScan.done;
    configuredScan?.controller.abort();
    const controller = new AbortController();
    const scan: ConfiguredMcpScan = { executable: bundle.executable, cwd, controller, pending: true, done: Promise.resolve() };
    configuredScan = scan;
    scan.done = scanConfiguredMcp(bundle.executable, cwd, controller.signal).then(servers => {
      if (configuredScan !== scan || disposed) return;
      scan.servers = servers;
      scan.pending = false;
    });
    return scan.done;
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
    const ready = owned && sync?.includes(CLI_SETTING) && bridgeMatches(owned, bundle, process.execPath);
    const available = { officialDirectory: extension.extensionPath, version, executable: bundle.executable, canRestore };
    if (missing) {
      return { ...available, label: '需修復', action: 'configure',
        detail: detected + '本機轉接器設定檔已遺失。選擇修復設定以重建，或還原為官方預設啟動方式。' };
    }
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
      const detected = version ? '官方 Codex ' + version + '。' : '已連線至官方 Codex。';
      const review = active && host.hasAutoReview;
      const skipped = active && host.lastSkip ? ' 上次略過原因為' + CHAT_SKIP_REASONS[host.lastSkip] : '';
      const monitoring = review ? '此視窗有回合由 Codex 自動審查。外掛只接手交給使用者的合格核准。'
        : '正在監看此視窗的單次核准。';
      return host.changing
        ? { label: '切換中', detail: detected + '正在更新此視窗的 Chat 開關。', active, canRestore }
        : { label: review ? 'ON（官方審查中）' : active ? 'ON' : 'OFF',
          detail: detected + (active ? monitoring + skipped : '此視窗由 Codex 處理核准。'),
          action: 'toggle', active, canRestore };
    }
    if (setup.installation && connectionError) {
      return { label: '連線失敗', detail: connectionError, action: 'reload', active, canRestore };
    }
    if (host?.sessionIssue) {
      const source = host.sessionIssue === 'source_unverified';
      return { label: source ? '來源待確認' : '協定待確認', active, canRestore, action: 'reload',
        detail: source ? '無法核對目前使用的官方 Codex 執行檔。請重新載入視窗，並從官方側邊欄處理待核准操作。'
          : '無法確認目前 App Server 的握手格式。請從官方側邊欄處理待核准操作。' };
    }
    return { label, detail, action, active, canRestore };
  }

  function refresh(): void {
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
          }, allowsMcpTool, diagnostic => audit.write('approval.skipped', undefined, {
            source: 'chat', ...diagnostic, reason: CHAT_SKIP_REASONS[diagnostic.reasonCode],
          }), clearConfiguredScan, () => { void scanMcp(true); });
      }
    } else if (executable) host?.setCodexExecutable(executable);
    void scanMcp();
    onChange();
  }

  async function manageMcpTools(): Promise<void> {
    refresh();
    try {
      await openMcpMenu(vscode, () => ({
        scope: configuredScan,
        connection: host,
        revision: host?.mcpInventoryRevision,
        configured: configuredScan?.servers ?? [],
        inventories: host?.mcpInventories ?? [],
        scanning: !!configuredScan?.pending || !!host?.scanningMcp,
        saved: savedMcpTools(),
        detail: configuredScan && !configuredScan.pending && !configuredScan.servers
          ? 'MCP 設定盤點失敗或逾時。可重新掃描。' + (!host?.connected ? setup.detail : '')
          : !host?.connected ? setup.detail : host.mcpInventories.length ? '選擇要自動核准的 MCP 工具'
            : '工具盤點失敗或逾時。可重新掃描。',
      }), async () => {
        await Promise.all([scanMcp(true), host?.refreshMcpInventory()]);
      }, async keys => {
        if (disposed) return;
        host?.disarm();
        await vscode.workspace.getConfiguration('codexAutoAccept')
          .update(MCP_TOOLS_SETTING, keys, vscode.ConfigurationTarget.Global);
      }, async () => {
        await Promise.all([configuredScan?.done, host?.waitForMcpInventory()]);
      });
    } catch {
      void vscode.window.showWarningMessage('MCP 自動核准清單儲存失敗。請檢查 VS Code 使用者設定。');
    }
  }

  function offerReload(text: string): void {
    void vscode.window.showInformationMessage(text, '重新載入').then(action => {
      if (action === '重新載入') return vscode.commands.executeCommand('workbench.action.reloadWindow');
    });
  }

  const registrations = [
    vscode.commands.registerCommand('codexAutoAccept.manageMcpTools', manageMcpTools),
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
    vscode.workspace.onDidChangeWorkspaceFolders(() => { host?.disarm(); refresh(); void host?.refreshMcpInventory(); }),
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
    manageMcpTools,
    dispose() {
      disposed = true;
      clearConfiguredScan();
      host?.dispose();
      for (const item of registrations) item.dispose();
    },
  };
}
