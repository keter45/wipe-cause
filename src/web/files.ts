// Logs abertos no site. O navegador não dá caminho de arquivo: o "caminho" é o nome do arquivo
// (o mesmo log reaberto cai na mesma entrada do histórico) e o `File` fica guardado enquanto a
// página está aberta, para reanalisar e para o replay.
//
// No Chrome e no Edge o log aberto pelo seletor ou arrastado também guarda o acesso ao arquivo
// (FileSystemFileHandle) no IndexedDB: depois de recarregar a página, o replay e o Reanalisar
// releem o mesmo arquivo do PC, com a permissão do navegador (um clique, ou nenhum se a pessoa
// escolheu "permitir em todas as visitas"). No Firefox e no Safari continua como antes: reabrir.

import { messagesOf } from '../i18n';
import { webMsg } from './web.i18n';
import { idbDel, idbGet, idbKeys, idbSet } from './store';
import { folderFile, folderLogNames } from './folder';

/** O que o Chrome/Edge têm e o lib.dom do TypeScript ainda não descreve. */
interface PermissionedHandle extends FileSystemFileHandle {
  queryPermission?: (o: { mode: 'read' }) => Promise<PermissionState>;
  requestPermission?: (o: { mode: 'read' }) => Promise<PermissionState>;
}
type OpenFilePicker = (o: { id?: string; types?: { description: string; accept: Record<string, string[]> }[] }) => Promise<FileSystemFileHandle[]>;

/** Acesso guardado: o handle e o tamanho do log quando foi analisado (menor depois = outro arquivo). */
interface Saved {
  handle: PermissionedHandle;
  size: number;
}

const HANDLE = 'log-handle:';
const handleKey = (path: string) => `${HANDLE}${path}`;

const opened = new Map<string, File>();

/** Guarda o log aberto; com `handle`, guarda também o acesso a ele para depois de recarregar. */
export function rememberFile(file: File, handle?: FileSystemFileHandle | null): string {
  opened.set(file.name, file);
  if (handle) void idbSet(handleKey(file.name), { handle, size: file.size } satisfies Saved).catch((e) => console.warn('log handle', e));
  return file.name;
}

export const openedFile = (path: string) => opened.get(path) ?? null;

/** Logs que dá para reler: abertos nesta página ou com o acesso guardado. */
export async function reopenableLogs(): Promise<Set<string>> {
  const saved = await idbKeys(HANDLE).catch(() => [] as string[]);
  const folder = await folderLogNames().catch(() => [] as string[]);
  return new Set([...opened.keys(), ...saved.map((k) => k.slice(HANDLE.length)), ...folder]);
}

/** Esquece o acesso guardado a um log (a análise dele saiu do histórico). */
export const forgetFile = (path: string) => idbDel(handleKey(path)).catch(() => {});

/**
 * O log para reler: o da pasta de logs escolhida, o aberto nesta página ou, pelo acesso guardado,
 * o arquivo do PC. `null` =
 * não há como (Firefox/Safari, arquivo apagado ou trocado, permissão negada): abrir de novo.
 * Sem um clique recente na página o navegador não pede a permissão: aí avisa para clicar.
 */
export async function reopenFile(path: string): Promise<File | null> {
  // na pasta de logs escolhida: lido agora (o log da raid em andamento cresce a cada pull)
  const inFolder = await folderFile(path).catch(() => null);
  if (inFolder) return inFolder;
  const mem = opened.get(path);
  if (mem) return mem;
  const saved = await idbGet<Saved>(handleKey(path)).catch(() => undefined);
  if (!saved?.handle?.getFile) return null;
  const mode = { mode: 'read' as const };
  let state = (await saved.handle.queryPermission?.(mode)) ?? 'granted';
  if (state === 'prompt') {
    try {
      state = (await saved.handle.requestPermission?.(mode)) ?? 'denied';
    } catch {
      throw messagesOf(webMsg).allowAccess(path);
    }
  }
  if (state !== 'granted') return null;
  let file: File;
  try {
    file = await saved.handle.getFile();
  } catch {
    // o arquivo saiu do lugar ou foi apagado
    await forgetFile(path);
    return null;
  }
  if (file.size < saved.size) return null;
  opened.set(path, file);
  return file;
}

/** Diálogo de abrir arquivo do navegador; no Chrome/Edge, com o acesso ao arquivo para guardar. */
export async function chooseFile(): Promise<{ file: File; handle: FileSystemFileHandle | null } | null> {
  const picker = (window as unknown as { showOpenFilePicker?: OpenFilePicker }).showOpenFilePicker;
  if (picker) {
    try {
      // `id`: o seletor volta na pasta do último log aberto (a Logs do WoW)
      const [handle] = await picker({ id: 'combat-log', types: [{ description: 'Combat log', accept: { 'text/plain': ['.txt'] } }] });
      return handle ? { file: await handle.getFile(), handle } : null;
    } catch (e) {
      if ((e as DOMException)?.name === 'AbortError') return null;
      // bloqueado (ex.: dentro de um iframe): cai no seletor comum
    }
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.txt,text/plain';
    input.onchange = () => {
      const file = input.files?.[0];
      resolve(file ? { file, handle: null } : null);
    };
    input.oncancel = () => resolve(null);
    input.click();
  });
}

