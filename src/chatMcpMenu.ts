import type * as VSCode from 'vscode';
import { ConfiguredMcpServer, McpServerInventory, suggestedMcpTools } from './chatMcp';

export interface McpMenuSnapshot {
  scope?: object;
  connection?: object;
  revision?: number;
  detail: string;
  scanning: boolean;
  configured: readonly ConfiguredMcpServer[];
  inventories: ReadonlyArray<readonly McpServerInventory[]>;
  saved?: readonly string[];
}

const SERVER_LABELS = {
  ready: '已連線', pending: '待確認', login: '待登入', disabled: '已停用', unavailable: '不可用',
};

function choices(snapshot: McpMenuSnapshot): { available: Set<string>; suggested: string[]; servers: VSCode.QuickPickItem[] } {
  const reports = snapshot.inventories.flat();
  const names = [...new Set([...snapshot.configured, ...reports].map(server => server.name))].sort();
  const available = new Set<string>();
  const servers = names.map(name => {
    const configured = snapshot.configured.find(server => server.name === name);
    const live = reports.filter(server => server.name === name);
    const ready = live.length > 0 && live.every(server => server.state === 'ready');
    if (ready && configured?.enabled !== false) {
      for (const tool of live[0].tools) {
        if (tool.selectable && live.every(server => server.tools.some(entry => entry.name === tool.name && entry.selectable))) {
          available.add(name + '/' + tool.name);
        }
      }
    }
    const state = configured?.enabled === false ? 'disabled' : ready ? 'ready'
      : live.find(server => server.state !== 'ready')?.state ?? (configured?.needsLogin ? 'login' : 'pending');
    const known = new Set(live.flatMap(server => server.tools.map(tool => tool.name)));
    const selectable = [...known].filter(tool => available.has(name + '/' + tool)).length;
    return { label: name, description: SERVER_LABELS[state], detail: known.size
      ? `可選 ${selectable} 項 · ${known.size - selectable} 項由官方核准` : undefined };
  });
  const candidates = snapshot.inventories.map(inventory => suggestedMcpTools(snapshot.configured, inventory));
  const suggested = (candidates[0] ?? []).filter(key => available.has(key) && candidates.every(list => list.includes(key)));
  return { available, suggested, servers };
}

export async function openMcpMenu(vscode: typeof VSCode, read: () => McpMenuSnapshot,
  refresh: () => Promise<void>, save: (keys: string[]) => Promise<void>, waitForScan: () => Promise<void>): Promise<void> {
  type Action = VSCode.QuickPickItem & { action?: 'select' | 'suggest' | 'manual' | 'refresh' };
  function menuItems({ suggested, servers }: ReturnType<typeof choices>): Action[] {
    const actions: Action[] = [{ label: '選擇並儲存工具', action: 'select' }];
    if (suggested.length) actions.push({ label: '加入建議的唯讀工具', description: `${suggested.length} 項`, action: 'suggest' });
    return [...actions, { label: '所有 MCP 工具改為手動核准', action: 'manual' },
      { label: '重新掃描', action: 'refresh' }, ...servers];
  }
  for (;;) {
    let snapshot = read();
    let options = choices(snapshot);
    const items = snapshot.scanning ? waitForScan().then(() => {
      snapshot = read();
      options = choices(snapshot);
      return menuItems(options);
    }) : menuItems(options);
    const picked = await vscode.window.showQuickPick(items, {
      title: '管理 MCP 自動核准', placeHolder: snapshot.scanning ? '選擇要自動核准的 MCP 工具' : snapshot.detail,
    });
    if (!picked?.action) return;
    if (picked.action === 'refresh') {
      await refresh();
      continue;
    }

    let selected: string[];
    const { available, suggested } = options;
    if (picked.action === 'manual') {
      selected = [];
    } else if (picked.action === 'suggest') {
      selected = [...new Set([...(snapshot.saved ?? []), ...suggested])];
    } else {
      const initial = new Set(snapshot.saved ?? suggested);
      const items = [...new Set([...available, ...(snapshot.saved ?? [])])].sort().map(key => ({
        label: key, picked: initial.has(key),
        description: suggested.includes(key) ? '建議允許' : available.has(key) ? '可選' : '已儲存 · 待核實',
      }));
      if (!items.length) {
        void vscode.window.showInformationMessage('目前沒有可選的 MCP 工具。' + snapshot.detail);
        return;
      }
      const tools = await vscode.window.showQuickPick(items, {
        canPickMany: true, title: '選擇 MCP 自動核准工具', placeHolder: '按 Enter 儲存使用者清單',
      });
      if (tools === undefined) return;
      selected = tools.map(tool => tool.label);
    }

    const current = read();
    const currentChoices = choices(current);
    const changed = JSON.stringify(snapshot.saved) !== JSON.stringify(current.saved)
      || (picked.action !== 'manual' && (snapshot.scope !== current.scope || snapshot.connection !== current.connection
        || snapshot.revision !== current.revision));
    if (changed || selected.some(key => !current.saved?.includes(key) && (picked.action === 'suggest'
      ? !currentChoices.suggested.includes(key) : !currentChoices.available.has(key)))) {
      void vscode.window.showInformationMessage('MCP 工具或使用者設定已變更，請重新開啟選單。');
      return;
    }
    await save(selected);
    return;
  }
}
