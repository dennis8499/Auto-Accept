import * as vscode from 'vscode';
import * as path from 'node:path';
import { homedir } from 'node:os';
import { AutoAcceptSession, type SessionEvent } from './autoAcceptSession';
import { identifyCodexCommand } from './codexCommand';
import { AuditDetails, AuditLog } from './auditLog';
import { activateChat, ChatControls, ChatStatus } from './chatExtension';

interface WatchedExecution {
  id: number;
  execution: vscode.TerminalShellExecution;
  session: AutoAcceptSession;
}

interface CmdLaunch {
  started: boolean;
  failureReported?: boolean;
  startupTimer?: ReturnType<typeof setTimeout>;
}

interface TerminalState {
  terminal: vscode.Terminal;
  armed: boolean;
  watched?: WatchedExecution;
  lastExecution?: vscode.TerminalShellExecution;
  integrated?: boolean;
  note?: string;
  cmd?: CmdLaunch;
}

interface MenuItem extends vscode.QuickPickItem {
  run?: () => void | Thenable<unknown>;
}

const CMD_STARTUP_TIMEOUT_MS = 15000;

let cleanup: (() => void) | undefined;

export function activate(context: vscode.ExtensionContext): void {
  cleanup?.();
  const output = vscode.window.createOutputChannel('Codex Auto-Accept', { log: true });
  const audit = new AuditLog(output);
  const status = vscode.window.createStatusBarItem('codexAutoAccept.status', vscode.StatusBarAlignment.Right, 100);
  const terminals = new Map<vscode.Terminal, TerminalState>();
  const subscriptions: vscode.Disposable[] = [output, status];
  const available = typeof vscode.window.onDidStartTerminalShellExecution === 'function';
  let disposed = false;
  let nextSessionId = 1;
  let chat: ChatControls | undefined;
  const unavailableChat: ChatStatus = { label: '不可用', active: false, canRestore: false,
    detail: 'Codex Chat 自動核准需要 Windows x64 的本機 VS Code 視窗。' };
  try {
    chat = activateChat(vscode, context, audit, updateStatus);
    if (chat) subscriptions.unshift(chat);
  } catch (error) {
    audit.write('watch.error', undefined, { source: 'chat', reason: String(error) }, 'warn');
    unavailableChat.detail = 'Codex Chat 初始化失敗。請查看 Codex Auto-Accept 輸出。';
  }

  function terminalState(terminal: vscode.Terminal): TerminalState {
    let state = terminals.get(terminal);
    if (!state) {
      state = { terminal, armed: false };
      terminals.set(terminal, state);
    }
    return state;
  }

  function cliStatus(terminal: vscode.Terminal | undefined): { label: string; detail: string; armed: boolean } {
    if (!terminal) return { label: '無終端', detail: '沒有目前使用中的終端。', armed: false };
    if (!available) return { label: '不可用', detail: '此 VS Code 不支援 Terminal Shell Integration API。', armed: false };
    const state = terminals.get(terminal);
    const armed = state?.armed ?? false;
    const watching = !!state?.watched;
    const cmd = !!state?.cmd;
    const waitingForIntegration = !cmd && !terminal.shellIntegration;
    const label = !armed ? 'OFF' : watching ? 'ON' : waitingForIntegration ? '等待 Shell Integration' : '等待 Codex';
    const note = state?.note ?? (terminal.shellIntegration
      ? '等待可辨識的 Codex 互動指令。'
      : '尚未啟用 Shell Integration，無法讀取提示。');
    const waiting = cmd
      ? '等待 CMD 啟動器接上 Codex 輸出；若啟動失敗，請重新執行「以 CMD 啟動 Codex」。'
      : waitingForIntegration ? '等 Shell Integration 就緒後再執行 codex。'
      : '尚未接上 Codex 輸出；請結束目前工作階段，在 Shell Integration 啟用後重新執行 codex。';
    const terminalLabel = process.platform === 'win32' && armed && !watching && waitingForIntegration
      ? `終端 #${audit.getTerminalId(terminal)}（${terminal.name}）`
      : '終端：' + terminal.name;
    const detail = terminalLabel + '\n' + note + '\n'
      + (armed ? watching ? '正在監看，僅送出單次核准。' : waiting : '此終端使用手動核准。');
    return { label, detail, armed };
  }

  function chatStatus(): ChatStatus {
    return chat?.getStatus() ?? unavailableChat;
  }

  async function recoverChat(): Promise<void> {
    const current = chatStatus();
    if (!current.canRestore) {
      void vscode.window.showInformationMessage(current.detail);
      return;
    }
    const actions: MenuItem[] = [
      { label: '修復 Auto-Accept', description: '重建此設定檔遺失的轉接器；重新載入後自動核准維持 OFF。',
        run: () => vscode.commands.executeCommand('codexAutoAccept.configureChat') },
      { label: '還原官方 Codex Chat', description: '移除受管理的啟動器覆寫，改用官方擴充套件內附的 Codex。',
        run: () => vscode.commands.executeCommand('codexAutoAccept.restoreChat') },
    ];
    const selection = await vscode.window.showQuickPick(actions, {
      title: '復原 Codex Chat 啟動方式', placeHolder: current.detail,
    });
    if (disposed || !selection) return;
    if (!chatStatus().canRestore) {
      void vscode.window.showInformationMessage('Chat 狀態已變更，請重新開啟復原選單。');
      return;
    }
    await selection.run?.();
  }

  function updateStatus(): void {
    if (disposed) return;
    const cli = cliStatus(vscode.window.activeTerminal);
    const codexChat = chatStatus();
    const armed = cli.armed || codexChat.active;
    const cliLabel = cli.label.startsWith('等待') ? '等待' : cli.label;
    status.text = (armed ? '$(zap) ' : '$(circle-large-outline) ')
      + `Codex Auto-Accept · CLI ${cliLabel} · Chat ${codexChat.label}`;
    status.tooltip = `Codex CLI · ${cli.label}\n${cli.detail}\n\nCodex Chat · ${codexChat.label}\n${codexChat.detail}`;
    status.backgroundColor = armed ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
  }

  async function openMenu(): Promise<void> {
    const terminal = vscode.window.activeTerminal;
    const cli = cliStatus(terminal);
    const codexChat = chatStatus();
    const cliItem: MenuItem = { label: 'Codex CLI', description: cli.label, detail: cli.detail.replace(/\n/g, ' · ') };
    if (terminal && available) {
      cliItem.description += cli.armed ? ' · 關閉自動核准' : ' · 開啟自動核准';
      cliItem.run = () => {
        if (vscode.window.activeTerminal === terminal && (terminals.get(terminal)?.armed ?? false) === cli.armed) toggle();
        else void vscode.window.showInformationMessage('終端狀態已變更，請重新開啟 Codex Auto-Accept 選單。');
      };
    }
    const chatActions = {
      extensions: { label: '查看擴充套件', command: 'workbench.extensions.search', args: ['@id:openai.chatgpt'] },
      configure: { label: codexChat.canRestore ? '修復設定' : '開始設定', command: 'codexAutoAccept.configureChat' },
      recover: { label: '復原選項', command: 'codexAutoAccept.recoverChat' },
      reload: { label: '重新載入視窗', command: 'workbench.action.reloadWindow' },
      toggle: { label: codexChat.active ? '關閉自動核准' : '開啟自動核准', command: 'codexAutoAccept.toggleChat' },
    };
    const chatAction = codexChat.action && chatActions[codexChat.action];
    const chatItem: MenuItem = { label: 'Codex Chat', description: codexChat.label, detail: codexChat.detail };
    if (chatAction) {
      chatItem.description += ' · ' + chatAction.label;
      chatItem.run = () => {
        const current = chatStatus();
        if (current.action === codexChat.action && current.label === codexChat.label && current.detail === codexChat.detail) {
          const args = 'args' in chatAction ? chatAction.args : [];
          return vscode.commands.executeCommand(chatAction.command, ...args);
        }
        void vscode.window.showInformationMessage('Chat 狀態已變更，請重新開啟 Codex Auto-Accept 選單。');
      };
    }
    const items = [cliItem, chatItem];
    if (process.platform === 'win32' && available) items.push({ label: '以 CMD 啟動 Codex', run: startCmd });
    if (codexChat.canRestore && codexChat.action !== 'recover') items.push({ label: '復原 Codex Chat…',
      run: () => vscode.commands.executeCommand('codexAutoAccept.recoverChat') });
    const selection = await vscode.window.showQuickPick(items, { title: 'Codex Auto-Accept' });
    if (!disposed) await selection?.run?.();
  }

  function setNote(state: TerminalState, reason: string): void {
    if (state.note === reason) return;
    state.note = reason;
    if (state.armed) audit.write('diagnostic', state.terminal, { sessionId: state.watched?.id, reason });
  }

  function stopWatching(state: TerminalState, reason: string, exitCode?: number): void {
    state.note = reason;
    const record = state.watched;
    if (!record) return;
    record.session.dispose();
    state.watched = undefined;
    audit.write('session.stopped', state.terminal, { sessionId: record.id, reason, exitCode });
  }

  function disableTerminal(state: TerminalState, reason?: string, sessionId = state.watched?.id): void {
    if (!state.armed) return;
    state.armed = false;
    audit.write('autoAccept.disabled', state.terminal, { sessionId, reason });
  }

  function clearCmdStartup(launch: CmdLaunch | undefined): void {
    if (launch?.startupTimer !== undefined) {
      clearTimeout(launch.startupTimer);
      launch.startupTimer = undefined;
    }
  }

  function failWatching(state: TerminalState, reason: string, details: AuditDetails = {}): void {
    const launch = state.cmd;
    clearCmdStartup(launch);
    if (launch) launch.failureReported = true;
    const sessionId = state.watched?.id ?? details.sessionId;
    audit.write('watch.error', state.terminal, { ...details, sessionId, reason }, 'error');
    stopWatching(state, reason);
    disableTerminal(state, reason, sessionId);
    updateStatus();
    void vscode.window.showWarningMessage('Codex Auto-Accept：' + reason + '；已關閉此終端的自動核准。');
  }

  function startCmd(): void {
    if (disposed) return;
    if (process.platform !== 'win32') {
      void vscode.window.showInformationMessage('Codex Auto-Accept：以 CMD 啟動 Codex 需要 Windows 擴充套件主機。');
      return;
    }
    if (!available) {
      void vscode.window.showWarningMessage('Codex Auto-Accept：此 VS Code 不支援 Terminal Shell Integration API。');
      return;
    }
    let createdState: TerminalState | undefined;
    try {
      const editor = vscode.window.activeTextEditor;
      const folder = (editor && vscode.workspace.getWorkspaceFolder(editor.document.uri))
        ?? vscode.workspace.workspaceFolders?.[0];
      const terminal = vscode.window.createTerminal({
        name: 'Codex (CMD)',
        shellPath: path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe'),
        shellArgs: '/d /s /v:off /c ""%CODEX_AUTO_ACCEPT_CMD_LAUNCHER%""',
        env: { CODEX_AUTO_ACCEPT_CMD_LAUNCHER: context.asAbsolutePath('resources/cmd-launcher.cmd') },
        cwd: folder?.uri ?? homedir(),
        isTransient: true,
      });
      const state = terminalState(terminal);
      createdState = state;
      const launch: CmdLaunch = { started: false };
      state.cmd = launch;
      launch.startupTimer = setTimeout(() => {
        launch.startupTimer = undefined;
        if (!disposed && terminals.get(terminal)?.cmd === launch && !launch.started) {
          failWatching(state, 'CMD 啟動器未能接上 Codex 輸出，請重新執行「以 CMD 啟動 Codex」。');
        }
      }, CMD_STARTUP_TIMEOUT_MS);
      state.note = '正在以 CMD 啟動 Codex，自動核准預設 OFF。';
      audit.write('diagnostic', terminal, { reason: '已建立專用 CMD 終端，自動核准預設 OFF。' });
      terminal.show();
    } catch (error) {
      const reason = 'CMD 終端啟動失敗：' + String(error);
      if (createdState) {
        clearCmdStartup(createdState.cmd);
        createdState.cmd = undefined;
        createdState.note = undefined;
        try { createdState.terminal.dispose(); } catch { /* Keep the original startup error. */ }
      }
      audit.write('watch.error', createdState?.terminal, { reason }, 'error');
      void vscode.window.showWarningMessage('Codex Auto-Accept：' + reason);
    }
  }

  async function offerTerminalProfile(state: TerminalState): Promise<void> {
    const action = '選擇終端設定檔';
    try {
      const selected = await vscode.window.showInformationMessage(
        `終端 #${audit.getTerminalId(state.terminal)} 的 Shell Integration 尚未就緒。若持續等待，可選擇標準的 PowerShell 7 終端。`, action,
      );
      if (selected !== action || disposed || !state.armed) return;
      await vscode.commands.executeCommand('workbench.action.terminal.newWithProfile');
    } catch {
      if (!disposed && state.armed) {
        void vscode.window.showWarningMessage('無法開啟終端設定檔選擇器。請從終端下拉選單選擇 PowerShell 7。');
      }
    }
  }

  function toggle(): void {
    const terminal = vscode.window.activeTerminal;
    if (!terminal) {
      audit.write('autoAccept.unavailable', undefined, { reason: '沒有目前使用中的終端。' }, 'warn');
      void vscode.window.showInformationMessage('Codex Auto-Accept：沒有目前使用中的終端。');
      return;
    }
    if (!available) {
      audit.write('autoAccept.unavailable', terminal, { reason: '此 VS Code 不支援 Terminal Shell Integration API。' }, 'warn');
      void vscode.window.showWarningMessage('Codex Auto-Accept：此 VS Code 不支援 Terminal Shell Integration API。');
      return;
    }
    const state = terminalState(terminal);
    const record = state.watched;
    if (state.armed) {
      disableTerminal(state);
    } else {
      state.armed = true;
      audit.write('autoAccept.enabled', terminal, { sessionId: record?.id });
      if (record) {
        state.note = '正在觀察 Codex 工作階段。';
      } else if (state.cmd) {
        setNote(state, '等待 CMD 啟動器接上 Codex 輸出。');
      } else if (!terminal.shellIntegration) {
        setNote(state, '目前終端尚未提供 Shell Integration。');
        if (process.platform === 'win32') void offerTerminalProfile(state);
        else void vscode.window.showInformationMessage('Shell Integration 尚未就緒。請在整合就緒後執行 codex。');
      } else {
        setNote(state, '等待下一個可監看的 Codex 指令；請結束目前工作階段後重新執行 codex。');
      }
    }
    record?.session.setArmed(state.armed);
    updateStatus();
  }

  function watch(terminal: vscode.Terminal, execution: vscode.TerminalShellExecution): void {
    if (disposed) return;
    const state = terminalState(terminal);
    if (state.lastExecution === execution) return;
    state.lastExecution = execution;
    if (state.watched) {
      stopWatching(state, 'Codex 監看已被另一個指令取代，已取消待送出的核准。');
    }
    const command = identifyCodexCommand(execution.commandLine.value);
    if (!command) {
      setNote(state, execution.commandLine.value
        ? '目前指令不是可辨識的 Codex 互動指令；等待下一個 Codex 工作階段，請重新執行 codex。'
        : 'Shell Integration 尚未提供指令名稱；等待下一個 Codex 工作階段，請重新執行 codex。');
      updateStatus();
      return;
    }

    const cmdLaunch = state.cmd;
    if (cmdLaunch) {
      cmdLaunch.started = true;
      clearCmdStartup(cmdLaunch);
    }

    // read() must be called synchronously in the start event, before any await.
    const sessionId = nextSessionId++;
    let stream: AsyncIterable<string>;
    try {
      stream = execution.read();
    } catch (error) {
      failWatching(state, '終端輸出讀取失敗，請重新執行 codex：' + String(error), { sessionId });
      return;
    }
    let record: WatchedExecution;
    const send = () => {
      if (disposed || state.watched !== record || !state.armed) return false;
      terminal.sendText('y', false);
    };
    const report = (event: SessionEvent) => {
      if (disposed || state.watched !== record) return;
      if (event.type === 'error') {
        failWatching(state, event.reason, { kind: event.kind, content: event.content });
        return;
      }
      if (event.type === 'accepted') {
        audit.write('approval.sent', terminal, { sessionId: record.id, kind: event.kind, content: event.content });
        state.note = '已送出單次核准，等待下一個操作。';
      } else {
        // The session deduplicates per prompt, including later identical reasons.
        state.note = event.reason;
        audit.write('approval.skipped', terminal, { sessionId: record.id, reason: event.reason }, 'warn');
      }
      updateStatus();
    };
    let session: AutoAcceptSession;
    try {
      session = new AutoAcceptSession(send, report);
    } catch (error) {
      failWatching(state, '終端監看初始化失敗：' + String(error), { sessionId });
      return;
    }
    record = { id: sessionId, execution, session };
    state.watched = record;
    state.note = '正在觀察 Codex ' + command.mode + ' 工作階段。';
    audit.write('session.started', terminal, { sessionId, launcher: command.launcher, mode: command.mode });
    session.setArmed(state.armed);
    updateStatus();

    void (async () => {
      try {
        for await (const chunk of stream) {
          if (disposed || state.watched !== record) break;
          session.write(chunk);
        }
        if (!disposed && state.watched === record) {
          stopWatching(state, 'Codex 終端輸出串流已結束，等待下一個工作階段；請重新執行 codex。');
          updateStatus();
        }
      } catch (error) {
        if (!disposed && state.watched === record) {
          failWatching(state, '終端輸出讀取失敗，請重新執行 codex：' + String(error));
        }
      }
    })();
  }

  status.name = 'Codex Auto-Accept';
  status.command = 'codexAutoAccept.openMenu';
  status.show();
  subscriptions.push(vscode.commands.registerCommand('codexAutoAccept.openMenu', openMenu));
  subscriptions.push(vscode.commands.registerCommand('codexAutoAccept.recoverChat', recoverChat));
  subscriptions.push(vscode.commands.registerCommand('codexAutoAccept.toggle', toggle));
  subscriptions.push(vscode.commands.registerCommand('codexAutoAccept.startCmd', startCmd));
  subscriptions.push(vscode.window.onDidChangeActiveTerminal(updateStatus));
  subscriptions.push(vscode.window.onDidCloseTerminal(terminal => {
    const state = terminals.get(terminal);
    const launch = state?.cmd;
    clearCmdStartup(launch);
    const exitCode = terminal.exitStatus?.code;
    const exitReason = terminal.exitStatus?.reason;
    if (state && launch && !launch.started && !launch.failureReported &&
      (exitReason === vscode.TerminalExitReason.Process || exitReason === vscode.TerminalExitReason.Unknown)) {
      const reason = exitCode === 9009
        ? '找不到可執行的 Codex，請確認 codex.exe 或 codex.cmd 已加入 CMD 的 PATH。'
        : 'CMD 啟動器在接上 Codex 輸出前已結束' + (exitCode === undefined ? '。' : '（結束碼 ' + exitCode + '）。');
      failWatching(state, reason, { exitCode });
    }
    const sessionId = state?.watched?.id;
    const reason = '終端已關閉，已取消待送出的核准。';
    if (state) {
      stopWatching(state, reason, exitCode);
      disableTerminal(state, reason, sessionId);
      terminals.delete(terminal);
    }
    audit.write('terminal.closed', terminal, { sessionId, reason, exitCode });
    updateStatus();
  }));
  if (available) {
    subscriptions.push(vscode.window.onDidStartTerminalShellExecution(event => watch(event.terminal, event.execution)));
    subscriptions.push(vscode.window.onDidEndTerminalShellExecution(event => {
      const state = terminals.get(event.terminal);
      if (state?.watched?.execution !== event.execution) return;
      const reason = event.exitCode === undefined
        ? 'Codex 監看已中斷，已取消待送出的核准；請重新執行 codex。'
        : 'Codex 指令已結束，等待下一個可監看的工作階段；請重新執行 codex。';
      stopWatching(state, reason, event.exitCode);
      updateStatus();
    }));
  } else {
    audit.write('diagnostic', undefined, { reason: '此 VS Code 不支援 Terminal Shell Integration API。' }, 'warn');
    void vscode.window.showWarningMessage('Codex Auto-Accept：請使用支援 Terminal Shell Integration API 的 VS Code。');
  }
  subscriptions.push(vscode.window.onDidChangeTerminalShellIntegration(({ terminal }) => {
    const state = terminalState(terminal);
    if (!state.integrated) {
      state.integrated = true;
      audit.write('shellIntegration.ready', terminal, { sessionId: state.watched?.id });
      if (!state.watched) {
        state.note = state.cmd
          ? 'CMD 啟動器已接上，等待 Codex 工作階段。'
          : 'Shell Integration 已啟用，等待 Codex 工作階段；請重新執行 codex。';
      }
    }
    updateStatus();
  }));

  cleanup = () => {
    if (disposed) return;
    disposed = true;
    const reason = '擴充套件已停用，已取消待送出的核准。';
    for (const state of terminals.values()) stopWatching(state, reason);
    for (const state of terminals.values()) {
      disableTerminal(state, reason);
      clearCmdStartup(state.cmd);
    }
    terminals.clear();
    audit.write('extension.stopped', undefined, { reason });
    for (const subscription of subscriptions) subscription.dispose();
  };
  context.subscriptions.push({ dispose: cleanup });
  audit.write('extension.started', undefined, { reason: 'Codex Auto-Accept 已啟動；各終端預設 OFF。' });
  updateStatus();
}

export function deactivate(): void {
  cleanup?.();
  cleanup = undefined;
}
