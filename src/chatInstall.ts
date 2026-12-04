import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import * as path from 'node:path';
import { asObject, IDE_VERSION, JsonObject } from './chatProtocol';

const BRIDGE_MANIFEST = 'bridge.json';
export const LAUNCHER = 'chat-launcher.exe';
export const CLI_SETTING = 'chatgpt.cliExecutable';
const BRIDGE_FILES = [LAUNCHER, 'chatRelay.js', 'chatProtocol.js', 'chatIpc.js', 'chatInstall.js'];

export interface ChatInstall {
  launcher: string;
  secret: string;
  codePath: string;
  codexPath: string;
  extensionsRoot: string;
  previousCli: null | undefined;
  addedSyncExclusion: boolean;
  previousSyncUnset: boolean;
}

export interface ChatSettings {
  readCli(): unknown;
  readSyncExclusions(): string[] | undefined;
  writeCli(value: string | null | undefined): Promise<void>;
  writeSyncExclusions(value: string[] | undefined): Promise<void>;
}

function readObject(filename: string): JsonObject | undefined {
  try { return asObject(JSON.parse(readFileSync(filename, 'utf8'))); }
  catch { return undefined; }
}

export function readBridge(directory: string): ChatInstall | undefined {
  const data = readObject(path.join(directory, BRIDGE_MANIFEST));
  if (typeof data?.secret !== 'string' || !/^[0-9a-f]{64}$/.test(data.secret)) return undefined;
  for (const name of ['launcher', 'codePath', 'codexPath', 'extensionsRoot']) {
    const value = data[name];
    if (typeof value !== 'string' || !path.isAbsolute(value)) return undefined;
  }
  if (data.previousCli !== null && data.previousCli !== undefined) return undefined;
  if (typeof data.addedSyncExclusion !== 'boolean' || typeof data.previousSyncUnset !== 'boolean') return undefined;
  return data as unknown as ChatInstall;
}

function equalPath(first: string, second: string): boolean {
  return path.normalize(first).toLowerCase() === path.normalize(second).toLowerCase();
}

export function ownedBridge(root: string, value: unknown): ChatInstall | undefined {
  if (typeof value !== 'string' || !path.isAbsolute(value)) return undefined;
  if (path.basename(value).toLowerCase() !== LAUNCHER || !equalPath(root, path.dirname(path.dirname(value)))) return undefined;
  const installation = readBridge(path.dirname(value));
  return installation && equalPath(value, installation.launcher) ? installation : undefined;
}

interface BundledCodex {
  executable: string;
  version: string;
  extensionsRoot: string;
}

export function bundledCodex(extensionDirectory: string): BundledCodex | undefined {
  try {
    const root = realpathSync.native(extensionDirectory);
    const manifest = readObject(path.join(root, 'package.json'));
    const exe = path.join(root, 'bin', 'windows-x86_64', 'codex.exe');
    if (manifest?.publisher !== 'openai' || manifest.name !== 'chatgpt' || typeof manifest.version !== 'string'
      || !equalPath(exe, realpathSync.native(exe))) return undefined;
    return { executable: exe, version: manifest.version, extensionsRoot: path.dirname(root) };
  } catch {
    return undefined;
  }
}

export function relayBackend(installation: ChatInstall, inheritedPath: string | undefined):
  { executable: string; compatible: boolean } | undefined {
  const last = inheritedPath?.split(path.delimiter).pop();
  if (last && path.isAbsolute(last)) {
    const root = path.dirname(path.dirname(last));
    const bundled = bundledCodex(root);
    if (bundled && equalPath(bundled.extensionsRoot, installation.extensionsRoot)
      && equalPath(last, path.dirname(bundled.executable))) {
      return { executable: bundled.executable, compatible: bundled.version === IDE_VERSION };
    }
  }
  if (existsSync(installation.codexPath)) return { executable: installation.codexPath, compatible: false };
  return undefined;
}

async function withSettingsLock<T>(root: string, action: () => Promise<T>): Promise<T> {
  const key = createHash('sha256').update(path.resolve(root).toLowerCase()).digest('hex').slice(0, 24);
  const address = '\\\\.\\pipe\\codex-auto-accept-chat-settings-' + key;
  const lock = createServer(socket => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    lock.once('error', (error: NodeJS.ErrnoException) => reject(error.code === 'EADDRINUSE'
      ? new Error('另一個視窗正在設定或還原 Codex Chat。') : error));
    lock.listen(address, resolve);
  });
  try { return await action(); }
  finally { await new Promise<void>(resolve => lock.close(() => resolve())); }
}

async function removeOwnedExclusion(settings: ChatSettings, installation: ChatInstall): Promise<void> {
  if (!installation.addedSyncExclusion) return;
  const list = settings.readSyncExclusions();
  if (!list?.includes(CLI_SETTING)) return;
  const remaining = list.filter(value => value !== CLI_SETTING);
  await settings.writeSyncExclusions(remaining.length || !installation.previousSyncUnset ? remaining : undefined);
}

export async function configureChat(settings: ChatSettings, root: string, buildDirectory: string,
  codePath: string, officialDirectory: string): Promise<ChatInstall> {
  return withSettingsLock(root, async () => {
    const currentCli = settings.readCli();
    const owned = ownedBridge(root, currentCli);
    if (!owned && currentCli !== undefined && currentCli !== null) {
      throw new Error('已有自訂 Codex CLI 路徑，請先在 VS Code 使用者設定中檢查 chatgpt.cliExecutable。');
    }
    const previousSync = settings.readSyncExclusions();
    if (previousSync?.includes('-' + CLI_SETTING)) {
      throw new Error('目前的 Settings Sync 設定要求同步 Codex CLI 路徑。');
    }
    if (owned && existsSync(owned.launcher) && previousSync?.includes(CLI_SETTING)) return owned;
    const bundled = bundledCodex(officialDirectory);
    if (bundled?.version !== IDE_VERSION || !existsSync(codePath)) {
      throw new Error('請使用支援的 VS Code Desktop 與 Codex 擴充套件版本。');
    }
    const previousCli = owned ? owned.previousCli : currentCli === null ? null : undefined;
    mkdirSync(root, { recursive: true });
    const directory = mkdtempSync(path.join(root, 'v1-'));
    const needsSyncWrite = !previousSync?.includes(CLI_SETTING);
    const installation: ChatInstall = {
      launcher: path.join(directory, LAUNCHER),
      secret: randomBytes(32).toString('hex'),
      codePath,
      codexPath: bundled.executable,
      extensionsRoot: bundled.extensionsRoot,
      previousCli,
      addedSyncExclusion: needsSyncWrite || owned?.addedSyncExclusion === true,
      previousSyncUnset: needsSyncWrite ? previousSync === undefined : owned?.previousSyncUnset === true,
    };
    for (const file of BRIDGE_FILES) copyFileSync(path.join(buildDirectory, file), path.join(directory, file));
    writeFileSync(path.join(directory, BRIDGE_MANIFEST), JSON.stringify(installation), { flag: 'wx', mode: 0o600 });
    try {
      if (needsSyncWrite) await settings.writeSyncExclusions([...(previousSync ?? []), CLI_SETTING]);
      if (!settings.readSyncExclusions()?.includes(CLI_SETTING) || settings.readCli() !== currentCli) {
        throw new Error('安裝期間 VS Code 設定已變更，請重新執行設定指令。');
      }
      await settings.writeCli(installation.launcher);
      if (settings.readCli() !== installation.launcher) throw new Error('VS Code 未套用轉接器路徑。');
      return installation;
    } catch (error) {
      if (settings.readCli() === installation.launcher) {
        await settings.writeCli(typeof currentCli === 'string' ? currentCli : previousCli);
      }
      if (needsSyncWrite) await removeOwnedExclusion(settings, installation);
      throw error;
    }
  });
}

export async function restoreChat(settings: ChatSettings, root: string): Promise<boolean> {
  return withSettingsLock(root, async () => {
    const owned = ownedBridge(root, settings.readCli());
    if (!owned) return false;
    await settings.writeCli(owned.previousCli);
    try {
      await removeOwnedExclusion(settings, owned);
    } catch (error) {
      if (settings.readCli() === owned.previousCli && settings.readSyncExclusions()?.includes(CLI_SETTING)) {
        await settings.writeCli(owned.launcher);
      }
      throw error;
    }
    return true;
  });
}
