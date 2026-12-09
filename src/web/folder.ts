// Pasta de logs do WoW no site (Chrome/Edge, File System Access API; docs/designs/web-logs-folder.md).
// A pessoa escolhe a pasta `Logs` uma vez; o acesso (FileSystemDirectoryHandle) fica no IndexedDB e,
// com "Permitir em todas as visitas" do Chrome, a lista aparece direto nas próximas visitas. Sem
// essa permissão, o navegador exige um clique para pedir de novo (`allowFolder`).
//
// Firefox não tem a API de pastas: a pasta entra arrastada para a página (`setDroppedFolder`), só
// na memória da aba. Relida a cada chamada (`createReader` novo), ela entrega o arquivo com o tamanho
// atual e vê logs novos, o que o ao vivo precisa (teste no Firefox em 09/12; o arquivo arrastado
// sozinho e o <input webkitdirectory> ficam congelados no tamanho do momento).
//
// O "caminho" de cada log é o nome do arquivo, como num log aberto à mão: o mesmo log aberto
// pelos dois jeitos cai na mesma entrada do histórico. Nada sai do PC: o site só lê a pasta.

import { LOG_FOLDER_EVENT as FOLDER_EVENT, type LogPeek, type LogsScan, type LogFile } from '../lib/api';
import { messagesOf } from '../i18n';
import { webMsg } from './web.i18n';
import { idbGet, idbSet } from './store';

/** O pedaço da API de pastas que o site usa (e que os testes imitam). */
export interface FileEntry {
  kind: 'file';
  name: string;
  getFile(): Promise<File>;
}
export interface DirEntry {
  kind: 'directory';
  name: string;
  values(): AsyncIterable<FileEntry | DirEntry>;
  queryPermission?(o: { mode: 'read' }): Promise<PermissionState>;
  requestPermission?(o: { mode: 'read' }): Promise<PermissionState>;
}
type DirectoryPicker = (o: { id?: string; mode?: 'read' }) => Promise<DirEntry>;

const FOLDER = 'log-folder';
const PEEK = 'log-peek:';
const READ = { mode: 'read' as const };

/** Peek guardado: vale enquanto o arquivo tiver o mesmo tamanho e a mesma data. */
interface SavedPeek {
  size: number;
  modifiedMs: number;
  peek: LogPeek;
}

const picker = () => (typeof window === 'undefined' ? undefined : (window as unknown as { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker);

/** O navegador escolhe pastas? (Chrome e Edge; Firefox e Safari não.) */
export const folderSupported = () => !!picker();

/** O mesmo filtro do app (`logs.rs`): WoWCombatLog*, Archive-WoWCombatLog* e Split-*. */
export function isCombatLog(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.endsWith('.txt') && (lower.includes('combatlog') || lower.startsWith('split-'));
}


/** O pedaço da API de entradas (`webkitGetAsEntry`) que o site usa. */
export interface DropFileEntry {
  isFile: true;
  isDirectory: false;
  name: string;
  file(ok: (f: File) => void, fail: (e: unknown) => void): void;
}
export interface DropDirEntry {
  isFile: false;
  isDirectory: true;
  name: string;
  createReader(): { readEntries(ok: (batch: (DropFileEntry | DropDirEntry)[]) => void, fail: (e: unknown) => void): void };
}

/** A pasta arrastada vista como a do seletor: cada `values()` lê as entradas de novo. */
export function droppedDir(entry: DropDirEntry): DirEntry {
  return {
    kind: 'directory',
    name: entry.name,
    async *values() {
      const reader = entry.createReader();
      for (;;) {
        // readEntries entrega em lotes (100 no Chrome); lote vazio = acabou
        const batch = await new Promise<(DropFileEntry | DropDirEntry)[]>((ok, fail) => reader.readEntries(ok, fail));
        if (!batch.length) return;
        for (const e of batch) {
          if (e.isDirectory) yield droppedDir(e);
          else {
            const f = e;
            yield { kind: 'file', name: f.name, getFile: () => new Promise<File>((ok, fail) => f.file(ok, fail)) };
          }
        }
      }
    },
  };
}

/** Avisa as telas que a pasta mudou. */
function folderChanged() {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') window.dispatchEvent(new Event(FOLDER_EVENT));
}

/** Pasta arrastada nesta aba (some ao recarregar). Vale antes da guardada. */
let dropped: DirEntry | null = null;

/** O navegador entrega pastas arrastadas? (Firefox, Chrome, Edge, Safari) */
export const folderDropSupported = () => typeof DataTransferItem !== 'undefined' && 'webkitGetAsEntry' in DataTransferItem.prototype;

/** Usa a pasta arrastada para a página. Devolve o nome dela. */
export function setDroppedFolder(entry: DropDirEntry | DirEntry): string {
  dropped = 'kind' in entry ? entry : droppedDir(entry);
  folderChanged();
  return dropped.name;
}

/** Só para os testes: esquece a pasta arrastada. */
export function forgetDroppedFolder() {
  dropped = null;
}

const savedFolder = async () => dropped ?? (await idbGet<DirEntry>(FOLDER).catch(() => undefined));

async function access(dir: DirEntry): Promise<PermissionState> {
  return (await dir.queryPermission?.(READ)) ?? 'granted';
}

/** A pasta guardada, só se o navegador já deixa ler (sem pedir nada). */
async function grantedFolder(): Promise<DirEntry | null> {
  const dir = await savedFolder();
  return dir && (await access(dir).catch(() => 'denied')) === 'granted' ? dir : null;
}

/** Seletor de pasta do navegador (precisa de um clique). Devolve o nome da pasta; null = cancelou. */
export async function chooseFolder(): Promise<string | null> {
  const pick = picker();
  if (!pick) throw messagesOf(webMsg).noFolders;
  let dir: DirEntry;
  try {
    // `id`: o seletor volta na mesma pasta da última vez
    dir = await pick({ id: 'wow-logs', mode: 'read' });
  } catch (e) {
    if ((e as DOMException)?.name === 'AbortError') return null;
    throw e instanceof Error ? e.message : String(e);
  }
  await idbSet(FOLDER, dir);
  dropped = null;
  folderChanged();
  return dir.name;
}

/** Pede de novo a permissão da pasta guardada (dentro de um clique). true = liberada. */
export async function allowFolder(): Promise<boolean> {
  const dir = await savedFolder();
  if (!dir) return false;
  return ((await dir.requestPermission?.(READ)) ?? 'granted') === 'granted';
}

/** Nome da pasta escolhida (o "caminho" que o app mostraria); null = nenhuma. */
export const folderName = async () => (await savedFolder())?.name ?? null;

interface Listed {
  entry: FileEntry;
  folder: string | null;
  file: File;
}

/** Combat logs da pasta e das subpastas diretas (ex.: warcraftlogsarchive), do mais novo. */
async function listLogs(dir: DirEntry): Promise<Listed[]> {
  const out: Listed[] = [];
  const subdirs: DirEntry[] = [];
  const add = async (entry: FileEntry, folder: string | null) => {
    if (!isCombatLog(entry.name)) return;
    const file = await entry.getFile().catch(() => null);
    if (file) out.push({ entry, folder, file });
  };
  for await (const e of dir.values()) {
    if (e.kind === 'directory') subdirs.push(e);
    else await add(e, null);
  }
  for (const sub of subdirs) {
    try {
      for await (const e of sub.values()) if (e.kind === 'file') await add(e, sub.name);
    } catch {
      // subpasta sem acesso: fica de fora
    }
  }
  return out.sort((a, b) => b.file.lastModified - a.file.lastModified);
}

/** Peek guardado ainda vale? (mesmo arquivo; índice antigo sem o início de cada pull = ler de novo) */
const fresh = (s: SavedPeek | undefined, file: File) =>
  !!s && s.size === file.size && s.modifiedMs === file.lastModified && s.peek.encounters.every((e) => (e.starts?.length ?? 0) === e.pulls);

/** A lista da Nova análise: o mesmo `LogsScan` do app, com os logs da pasta escolhida. */
export async function folderScan(): Promise<LogsScan> {
  const none: LogsScan = { dir: null, source: 'none', files: [], warning: null };
  if (!dropped && !folderSupported()) return none;
  const dir = await savedFolder();
  if (!dir) return none;
  const state = await access(dir).catch(() => 'denied' as const);
  // o navegador quer um clique para liberar de novo: a tela mostra "Continuar com a pasta"
  if (state !== 'granted') return { dir: dir.name, source: 'settings', files: [], warning: null, access: 'prompt' };
  const m = messagesOf(webMsg);
  let listed: Listed[];
  try {
    listed = await listLogs(dir);
  } catch {
    return { dir: dir.name, source: 'settings', files: [], warning: m.folderGone };
  }
  const files: LogFile[] = await Promise.all(
    listed.map(async ({ entry, folder, file }) => {
      const saved = await idbGet<SavedPeek>(PEEK + entry.name).catch(() => undefined);
      return { path: entry.name, name: entry.name, size: file.size, modifiedMs: file.lastModified, folder, peek: fresh(saved, file) ? saved!.peek : null };
    }),
  );
  const warning = !files.length ? m.noLogs : dir.name.toLowerCase() !== 'logs' ? m.notLogsFolder(dir.name) : null;
  return { dir: dir.name, source: 'settings', files, warning };
}

/** O log `name` da pasta, lido agora (um `File` novo: o de antes não vê o que o WoW escreveu depois). */
export async function folderFile(name: string): Promise<File | null> {
  const dir = await grantedFolder();
  if (!dir) return null;
  try {
    const hit = (await listLogs(dir)).find((l) => l.entry.name === name);
    return hit?.file ?? null;
  } catch {
    return null;
  }
}

/** O log que o WoW está escrevendo: o WoWCombatLog*.txt mais novo da pasta (sem subpastas). */
export async function newestLiveLog(): Promise<File | null> {
  const dir = await grantedFolder();
  if (!dir) return null;
  const logs = await listLogs(dir).catch(() => [] as Listed[]);
  return logs.find((l) => l.folder == null && l.entry.name.toLowerCase().startsWith('wowcombatlog'))?.file ?? null;
}

/** Os encontros de um log da pasta: do cache, se o arquivo não mudou; senão lê no worker e guarda. */
export async function peekLog(name: string): Promise<LogPeek> {
  const file = await folderFile(name);
  if (!file) throw messagesOf(webMsg).reopenFile(name);
  const saved = await idbGet<SavedPeek>(PEEK + name).catch(() => undefined);
  if (fresh(saved, file)) return saved!.peek;
  // o motor só entra no build do site (o do app não leva o WASM)
  if (import.meta.env.VITE_TARGET !== 'web') throw messagesOf(webMsg).appOnly;
  const { call } = await import('./engine');
  const peek = JSON.parse(await call<string>('peekFile', [file])) as LogPeek;
  await idbSet(PEEK + name, { size: file.size, modifiedMs: file.lastModified, peek } satisfies SavedPeek).catch(() => {});
  return peek;
}

/** Nomes dos logs da pasta (para o histórico saber que dá para reler sem abrir de novo). */
export async function folderLogNames(): Promise<string[]> {
  const dir = await grantedFolder();
  if (!dir) return [];
  return (await listLogs(dir).catch(() => [] as Listed[])).map((l) => l.entry.name);
}

/**
 * O Advanced Combat Logging no log mais novo da pasta: a linha `COMBAT_LOG_VERSION` do começo do
 * arquivo traz `ADVANCED_LOG_ENABLED,1` (a mesma regra do núcleo, `lib.rs`). Lê só 4 KB.
 */
export async function newestLogAcl(): Promise<'on' | 'off' | 'unknown'> {
  const file = await newestLiveLog().catch(() => null);
  if (!file) return 'unknown';
  return advancedLogging(await file.slice(0, 4096).text());
}

/** `on`/`off` pela linha `COMBAT_LOG_VERSION`; sem a linha, `unknown`. */
export function advancedLogging(head: string): 'on' | 'off' | 'unknown' {
  const line = head.split('\n').find((l) => l.includes('COMBAT_LOG_VERSION'));
  if (!line) return 'unknown';
  const f = line.slice(line.indexOf('COMBAT_LOG_VERSION')).trim().split(',');
  const i = f.indexOf('ADVANCED_LOG_ENABLED');
  return i >= 0 && f[i + 1] === '1' ? 'on' : 'off';
}
