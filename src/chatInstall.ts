import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import * as path from 'node:path';
import { asObject, JsonObject } from './chatProtocol';

const BRIDGE_MANIFEST = 'bridge.json';
export const BRIDGE_REVISION = 10;
export const LAUNCHER = 'chat-launcher.exe';
export const CLI_SETTING = 'chatgpt.cliExecutable';
const BRIDGE_FILES = [LAUNCHER, LAUNCHER + '.config', 'chatRelay.js', 'chatProtocol.js', 'chatIpc.js', 'chatInstall.js'];

export interface ChatInstall {
  launcher: string;
  secret: string;
  codePath: string;
  codexPath: string;
  extensionsRoot: string;
  bridgeRevision?: number;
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
  if (data.bridgeRevision !== undefined && !Number.isSafeInteger(data.bridgeRevision)) return undefined;
  if (data.previousCli !== null && data.previousCli !== undefined) return undefined;
  if (typeof data.addedSyncExclusion !== 'boolean' || typeof data.previousSyncUnset !== 'boolean') return undefined;
  return data as unknown as ChatInstall;
}

export function equalPath(first: string, second: string): boolean {
  return path.normalize(first).toLowerCase() === path.normalize(second).toLowerCase();
}

export function ownedBridge(root: string, value: unknown): ChatInstall | undefined {
  if (typeof value !== 'string' || !path.isAbsolute(value)) return undefined;
  if (path.basename(value).toLowerCase() !== LAUNCHER || !equalPath(root, path.dirname(path.dirname(value)))) return undefined;
  const installation = readBridge(path.dirname(value));
  return installation && equalPath(value, installation.launcher) ? installation : undefined;
}

// A deleted globalStorage folder can leave the application setting behind.
// Only a generated path in this profile can be repaired without a manifest.
export function missingBridge(root: string, value: unknown): boolean {
  if (typeof value !== 'string' || !path.isAbsolute(value) || /(?:^|[\\/])\.\.?(?:[\\/]|$)/.test(value)) return false;
  const directory = path.dirname(value);
  if (path.basename(value).toLowerCase() !== LAUNCHER || !equalPath(path.dirname(directory), root)
    || !/^v1-[A-Za-z0-9]{6}$/.test(path.basename(directory))) return false;
  try {
    for (const entry of [root, directory, value]) {
      if (lstatSync(entry, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
    }
    if (lstatSync(path.join(directory, BRIDGE_MANIFEST), { throwIfNoEntry: false })) return false;
    return !existsSync(value) || ['chatRelay.js', 'chatInstall.js', LAUNCHER + '.config']
      .every(file => existsSync(path.join(directory, file)));
  } catch { return false; }
}

interface BundledCodex {
  executable: string;
  version?: string;
  extensionsRoot: string;
}

export function bundledCodex(extensionDirectory: string): BundledCodex | undefined {
  try {
    const root = realpathSync.native(extensionDirectory);
    const manifest = readObject(path.join(root, 'package.json'));
    const exe = path.join(root, 'bin', 'windows-x86_64', 'codex.exe');
    if (manifest?.publisher !== 'openai' || manifest.name !== 'chatgpt'
      || !equalPath(exe, realpathSync.native(exe)) || !lstatSync(exe).isFile()) return undefined;
    return { executable: exe, version: typeof manifest.version === 'string' ? manifest.version : undefined,
      extensionsRoot: path.dirname(root) };
  } catch {
    return undefined;
  }
}

export function bridgeMatches(installation: ChatInstall, bundled: BundledCodex, codePath: string,
  buildDirectory: string): boolean {
  if (installation.bridgeRevision !== BRIDGE_REVISION || !equalPath(installation.extensionsRoot, bundled.extensionsRoot)
    || !equalPath(installation.codePath, codePath)) return false;
  try {
    return BRIDGE_FILES.every(file => readFileSync(path.join(path.dirname(installation.launcher), file))
      .equals(readFileSync(path.join(buildDirectory, file))));
  } catch { return false; }
}

export function relayBackend(installation: ChatInstall, inheritedPath: string | undefined):
  { executable: string; fromBundle: boolean } | undefined {
  // The IDE appends its bundled CLI directory to PATH.
  for (const directory of inheritedPath?.split(path.delimiter).reverse() ?? []) {
    if (!path.isAbsolute(directory)) continue;
    const root = path.dirname(path.dirname(directory));
    if (!equalPath(path.dirname(root), installation.extensionsRoot)) continue;
    const bundled = bundledCodex(root);
    if (bundled && equalPath(bundled.extensionsRoot, installation.extensionsRoot)
      && equalPath(directory, path.dirname(bundled.executable))) {
      return { executable: bundled.executable, fromBundle: true };
    }
  }
  // The active extension can move on upgrade. Use a unique registered bundle
  // when the IDE no longer appends its binary directory to PATH. The host
  // independently checks this executable against the active VS Code extension.
  try {
    const entries = JSON.parse(readFileSync(path.join(installation.extensionsRoot, 'extensions.json'), 'utf8'));
    if (Array.isArray(entries)) {
      const registered = entries.filter(entry => entry?.identifier?.id === 'openai.chatgpt');
      if (registered.length === 1) {
        const name = registered[0].relativeLocation;
        if (typeof name === 'string' && path.basename(name) === name && name !== '.' && name !== '..') {
          const bundle = bundledCodex(path.join(installation.extensionsRoot, name));
          if (bundle && equalPath(bundle.extensionsRoot, installation.extensionsRoot)) {
            return { executable: bundle.executable, fromBundle: true };
          }
        }
      }
    }
  } catch { /* A profile without a usable registry can still run in pass-through mode. */ }
  const saved = bundledCodex(path.resolve(installation.codexPath, '../../..'));
  if (saved && equalPath(saved.extensionsRoot, installation.extensionsRoot) && equalPath(saved.executable, installation.codexPath)) {
    return { executable: saved.executable, fromBundle: false };
  }
  return undefined;
}

export function chatSettingsConflict(cli: unknown, managed: boolean,
  syncExclusions: readonly string[] | undefined): string | undefined {
  if (!managed && cli !== undefined && cli !== null) {
    return '已有自訂 Codex CLI 路徑，請先在 VS Code 使用者設定中檢查 chatgpt.cliExecutable。';
  }
  if (syncExclusions?.includes('-' + CLI_SETTING)) {
    return '目前的 Settings Sync 設定要求同步 Codex CLI 路徑。請檢查 settingsSync.ignoredSettings。';
  }
  return undefined;
}

export class ChatSettingsBusy extends Error {
  constructor() { super('另一個視窗正在設定或還原 Codex Chat。'); }
}

async function withSettingsLock<T>(root: string, action: () => Promise<T>): Promise<T> {
  const key = createHash('sha256').update(path.resolve(root).toLowerCase()).digest('hex').slice(0, 24);
  const address = '\\\\.\\pipe\\codex-auto-accept-chat-settings-' + key;
  const lock = createServer(socket => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    lock.once('error', (error: NodeJS.ErrnoException) => reject(error.code === 'EADDRINUSE'
      ? new ChatSettingsBusy() : error));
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
  const installation = await installChat(settings, root, buildDirectory, codePath, officialDirectory, false);
  if (!installation) throw new Error('Codex Chat 設定已變更。');
  return installation;
}

/** Update only an existing managed path, including a recognized orphaned installation. */
export async function updateManagedChat(settings: ChatSettings, root: string, buildDirectory: string,
  codePath: string, officialDirectory: string, canUpdate: () => boolean = () => true): Promise<ChatInstall | undefined> {
  return installChat(settings, root, buildDirectory, codePath, officialDirectory, true, canUpdate);
}

async function installChat(settings: ChatSettings, root: string, buildDirectory: string,
  codePath: string, officialDirectory: string, managedOnly: boolean,
  canUpdate: () => boolean = () => true): Promise<ChatInstall | undefined> {
  return withSettingsLock(root, async () => {
    const currentCli = settings.readCli();
    const owned = ownedBridge(root, currentCli);
    const previousSync = settings.readSyncExclusions();
    const managed = !!owned || missingBridge(root, currentCli);
    if (managedOnly && (!managed || !canUpdate())) return undefined;
    const conflict = chatSettingsConflict(currentCli, managed, previousSync);
    if (conflict) throw new Error(conflict);
    const bundled = bundledCodex(officialDirectory);
    if (!bundled || !existsSync(codePath)) {
      throw new Error('找不到 VS Code Desktop 或官方擴充套件內附的 Windows x64 Codex。');
    }
    if (owned && previousSync?.includes(CLI_SETTING) && bridgeMatches(owned, bundled, codePath, buildDirectory)) return owned;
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
      bridgeRevision: BRIDGE_REVISION,
      previousCli,
      addedSyncExclusion: needsSyncWrite || owned?.addedSyncExclusion === true,
      previousSyncUnset: needsSyncWrite ? previousSync === undefined : owned?.previousSyncUnset === true,
    };
    for (const file of BRIDGE_FILES) copyFileSync(path.join(buildDirectory, file), path.join(directory, file));
    writeFileSync(path.join(directory, BRIDGE_MANIFEST), JSON.stringify(installation), { flag: 'wx', mode: 0o600 });
    if (!bridgeMatches(installation, bundled, codePath, buildDirectory)) throw new Error('本機轉接器檔案驗證失敗。');
    if (managedOnly && !canUpdate()) return undefined;
    try {
      if (needsSyncWrite) await settings.writeSyncExclusions([...(previousSync ?? []), CLI_SETTING]);
      if ((managedOnly && !canUpdate()) || !settings.readSyncExclusions()?.includes(CLI_SETTING)
        || settings.readCli() !== currentCli) {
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
    const cli = settings.readCli();
    const owned = ownedBridge(root, cli);
    if (!owned && !missingBridge(root, cli)) return false;
    await settings.writeCli(owned?.previousCli);
    // Without the manifest the Sync exclusion could belong to the user.
    if (!owned) return true;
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
