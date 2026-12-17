// Warcraft Recorder no site:
// 1. Pasta local: lê os pares `.json` + `.mp4`/`.mkv` direto do computador via File System
//    Access API (com o handle guardado no IndexedDB em Chrome/Edge) ou `webkitdirectory` na
//    sessão (Firefox/Safari), tocando os vídeos localmente via `URL.createObjectURL`.
// 2. Nuvem da guilda: consulta `/user/affiliations` e `/guild/:guild/video` usando o proxy CORS
//    (Cloudflare Worker em produção via `VITE_WCR_CLOUD_API`, ou `/__wcr_cloud/api` no `dev:web`).

import type { WcrCloudConfig, WcrScan, WcrVideo } from '../lib/api';
import { messagesOf } from '../i18n';
import { webMsg } from './web.i18n';
import { idbDel, idbGet, idbSet, lsGet, lsSet } from './store';

const m = () => messagesOf(webMsg);

const HANDLE_KEY = 'wcr-dir-handle';
const WEB_VIDEO_PREFIX = 'web-wcr:';
const CLOUD_CACHE_MS = 60_000;
const CLOUD_TIMEOUT_MS = 30_000;

interface DirHandle extends FileSystemDirectoryHandle {
  queryPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
  requestPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
}

type PickerWindow = Window & {
  showDirectoryPicker?: (opts?: { id?: string; mode?: 'read' | 'readwrite' }) => Promise<DirHandle>;
};

type FileSource = File | FileSystemFileHandle;

// ---------------------------------------------------------------- pasta local

/** Navegador suporta File System Access API (lembra a pasta entre sessões via IndexedDB). */
export function wcrSupportsPersistentFolder(): boolean {
  return typeof window !== 'undefined' && typeof (window as PickerWindow).showDirectoryPicker === 'function';
}

let activeHandle: DirHandle | null = null;
let sessionDirName: string | null = null;
let sessionFiles: Map<string, File> | null = null;
const videoSources = new Map<string, FileSource>();
const objectUrls = new Map<string, string>();

function clearVideoCache() {
  for (const url of objectUrls.values()) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      /* ok */
    }
  }
  objectUrls.clear();
  videoSources.clear();
}

/** Interpreta o `.json` de metadados do Warcraft Recorder (mesmos campos de `src-tauri/src/wcr.rs`). */
export function parseLocalMetadata(raw: string, videoPath: string): WcrVideo | null {
  let v: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    v = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof v.encounterID !== 'number' || !Number.isFinite(v.encounterID)) return null;
  if (typeof v.start !== 'number' || !Number.isFinite(v.start)) return null;
  const playerObj = v.player && typeof v.player === 'object' ? (v.player as Record<string, unknown>) : null;
  return {
    videoPath,
    encounterId: Math.trunc(v.encounterID),
    difficultyId: typeof v.difficultyID === 'number' && Number.isFinite(v.difficultyID) ? Math.trunc(v.difficultyID) : null,
    startMs: Math.trunc(v.start),
    durationS: typeof v.duration === 'number' && Number.isFinite(v.duration) ? v.duration : 0,
    result: typeof v.result === 'boolean' ? v.result : false,
    bossPercent: typeof v.bossPercent === 'number' && Number.isFinite(v.bossPercent) ? v.bossPercent : null,
    player: typeof playerObj?._name === 'string' ? playerObj._name : null,
    cloud: false,
  };
}

function splitExt(relPath: string): { stem: string; ext: string } | null {
  const dot = relPath.lastIndexOf('.');
  const slash = relPath.lastIndexOf('/');
  if (dot <= slash + 1) return null;
  return { stem: relPath.slice(0, dot), ext: relPath.slice(dot + 1).toLowerCase() };
}

async function readText(src: FileSource): Promise<string> {
  const file = src instanceof File ? src : await src.getFile();
  return file.text();
}

/** Casa arquivos `.json` com seus `.mp4`/`.mkv` irmãos (mesma pasta e base de nome). */
export async function scanEntries(entries: Map<string, FileSource>): Promise<WcrVideo[]> {
  clearVideoCache();
  const byStemLower = new Map<string, { relPath: string; src: FileSource; ext: string }>();
  const jsons: { relPath: string; stemLower: string; src: FileSource }[] = [];

  for (const [relPath, src] of entries) {
    const parts = splitExt(relPath);
    if (!parts) continue;
    const stemLower = parts.stem.toLowerCase();
    if (parts.ext === 'json') {
      jsons.push({ relPath, stemLower, src });
    } else if (parts.ext === 'mp4' || parts.ext === 'mkv') {
      const existing = byStemLower.get(stemLower);
      // prefere mp4 quando ambos existem (como wcr.rs)
      if (!existing || (existing.ext !== 'mp4' && parts.ext === 'mp4')) {
        byStemLower.set(stemLower, { relPath, src, ext: parts.ext });
      }
    }
  }

  const out: WcrVideo[] = [];
  for (const item of jsons) {
    const media = byStemLower.get(item.stemLower);
    if (!media) continue;
    const raw = await readText(item.src).catch(() => null);
    if (!raw) continue;
    const videoPath = `${WEB_VIDEO_PREFIX}${media.relPath}`;
    const parsed = parseLocalMetadata(raw, videoPath);
    if (!parsed) continue;
    videoSources.set(videoPath, media.src);
    out.push(parsed);
  }
  out.sort((a, b) => a.startMs - b.startMs);
  return out;
}

/** Lê arquivos na raiz da pasta e um nível de subpastas (como `scan_dir` em `wcr.rs`). */
async function collectFromHandle(root: DirHandle): Promise<Map<string, FileSource>> {
  const out = new Map<string, FileSource>();
  const subdirs: { name: string; handle: DirHandle }[] = [];
  for await (const [name, handle] of root.entries()) {
    if (handle.kind === 'file') {
      out.set(name, handle as FileSystemFileHandle);
    } else if (handle.kind === 'directory') {
      subdirs.push({ name, handle: handle as DirHandle });
    }
  }
  for (const sub of subdirs) {
    try {
      for await (const [name, handle] of sub.handle.entries()) {
        if (handle.kind === 'file') {
          out.set(`${sub.name}/${name}`, handle as FileSystemFileHandle);
        }
      }
    } catch {
      /* subpasta inacessível: segue */
    }
  }
  return out;
}

function chooseDirectoryFallback(): Promise<{ name: string; files: Map<string, File> } | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.setAttribute('webkitdirectory', '');
    input.onchange = () => {
      const list = Array.from(input.files ?? []);
      if (!list.length) return resolve(null);
      const firstRel = list[0].webkitRelativePath || list[0].name;
      const rootName = firstRel.split('/')[0] || 'WarcraftRecorder';
      const files = new Map<string, File>();
      for (const f of list) {
        const rel = f.webkitRelativePath || f.name;
        const segments = rel.split('/');
        // raiz + 1 nível de subpasta (segments = [root, file] ou [root, sub, file])
        if (segments.length < 2 || segments.length > 3) continue;
        files.set(segments.slice(1).join('/'), f);
      }
      resolve({ name: rootName, files });
    };
    input.oncancel = () => resolve(null);
    input.click();
  });
}

async function savedHandle(): Promise<DirHandle | null> {
  if (activeHandle) return activeHandle;
  try {
    activeHandle = (await idbGet<DirHandle>(HANDLE_KEY)) ?? null;
    return activeHandle;
  } catch {
    return null;
  }
}

export async function wcrGetDir(): Promise<string | null> {
  if (sessionDirName) return sessionDirName;
  return (await savedHandle())?.name ?? null;
}

/** True quando há pasta salva no IndexedDB mas o navegador ainda pede clique para liberar leitura. */
export async function wcrNeedsPermission(): Promise<boolean> {
  if (sessionDirName && sessionFiles) return false;
  const handle = await savedHandle();
  if (!handle?.queryPermission) return false;
  const perm = await handle.queryPermission({ mode: 'read' }).catch(() => 'prompt' as const);
  return perm !== 'granted';
}

export async function wcrSetDir(dir: string | null): Promise<void> {
  if (dir && dir.trim()) return;
  activeHandle = null;
  sessionDirName = null;
  sessionFiles = null;
  clearVideoCache();
  await idbDel(HANDLE_KEY).catch(() => {});
}

export async function wcrVideos(): Promise<WcrScan> {
  if (sessionDirName && sessionFiles) {
    const videos = await scanEntries(sessionFiles);
    return {
      dir: sessionDirName,
      source: 'settings',
      videos,
      warning: videos.length ? null : m().wcrNoVideos,
    };
  }
  const handle = await savedHandle();
  if (!handle) {
    return { dir: null, source: 'none', videos: [], warning: null };
  }
  const perm = handle.queryPermission ? await handle.queryPermission({ mode: 'read' }).catch(() => 'prompt' as const) : 'granted';
  if (perm !== 'granted') {
    return {
      dir: handle.name,
      source: 'settings',
      videos: [],
      warning: null,
      needsPermission: true,
    };
  }
  try {
    const entries = await collectFromHandle(handle);
    const videos = await scanEntries(entries);
    return {
      dir: handle.name,
      source: 'settings',
      videos,
      warning: videos.length ? null : m().wcrNoVideos,
    };
  } catch {
    return {
      dir: handle.name,
      source: 'settings',
      videos: [],
      warning: m().wcrFolderMissing,
    };
  }
}

/** Pede novamente permissão de leitura ao navegador para a pasta lembrada no IndexedDB. */
export async function wcrGrantDir(): Promise<WcrScan> {
  const handle = await savedHandle();
  if (!handle) return { dir: null, source: 'none', videos: [], warning: null };
  const perm = handle.requestPermission ? await handle.requestPermission({ mode: 'read' }).catch(() => 'denied' as const) : 'granted';
  if (perm !== 'granted') {
    return {
      dir: handle.name,
      source: 'settings',
      videos: [],
      warning: m().wcrPermissionDenied,
      needsPermission: true,
    };
  }
  return wcrVideos();
}

/** Abre o seletor de pasta do navegador e lê os vídeos encontrados. null = usuário cancelou. */
export async function wcrPickDir(): Promise<WcrScan | null> {
  if (wcrSupportsPersistentFolder()) {
    try {
      const handle = await (window as PickerWindow).showDirectoryPicker!({ id: 'wcr-videos', mode: 'read' });
      activeHandle = handle;
      sessionDirName = null;
      sessionFiles = null;
      await idbSet(HANDLE_KEY, handle).catch(() => {});
      return wcrVideos();
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return null;
      throw e;
    }
  }
  const picked = await chooseDirectoryFallback();
  if (!picked) return null;
  activeHandle = null;
  await idbDel(HANDLE_KEY).catch(() => {});
  sessionDirName = picked.name;
  sessionFiles = picked.files;
  return wcrVideos();
}

/** URL `blob:` para tocar um vídeo local no `<video>`. */
export async function webVideoSrc(path: string): Promise<string> {
  const existing = objectUrls.get(path);
  if (existing) return existing;
  const src = videoSources.get(path);
  if (!src) return '';
  const file = src instanceof File ? src : await src.getFile();
  const url = URL.createObjectURL(file);
  objectUrls.set(path, url);
  return url;
}

// ---------------------------------------------------------------- nuvem do Warcraft Recorder

interface SavedCloud {
  user: string;
  guild: string;
}

let cloudCache: { at: number; videos: WcrVideo[] } | null = null;

export function resetWcrCloudCache() {
  cloudCache = null;
}

/** Base da API da nuvem no site: `VITE_WCR_CLOUD_API`, proxy do Vite em dev ou null (sem proxy). */
export function resolveCloudApiBase(override?: string): string | null {
  const raw = (override ?? (import.meta.env.VITE_WCR_CLOUD_API as string | undefined) ?? '').trim();
  if (raw) {
    const clean = raw.replace(/\/+$/, '').replace(/\/api$/, '');
    return `${clean}/api`;
  }
  if (import.meta.env.DEV) return '/__wcr_cloud/api';
  return null;
}

function encodeBasic(user: string, pass: string): string {
  const bytes = new TextEncoder().encode(`${user}:${pass}`);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return `Basic ${btoa(binary)}`;
}

async function cloudGet(path: string, user: string, pass: string, fetchFn: typeof fetch, apiBase?: string): Promise<unknown> {
  const base = resolveCloudApiBase(apiBase);
  if (!base) throw m().wcrCloudProxyMissing;
  let res: Response;
  try {
    res = await fetchFn(`${base}${path}`, {
      method: 'GET',
      headers: {
        Authorization: encodeBasic(user, pass),
        Accept: 'application/json',
      },
      signal: typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(CLOUD_TIMEOUT_MS) : undefined,
    });
  } catch (e) {
    throw m().wcrCloudOffline(e instanceof Error ? e.message : String(e));
  }
  if (res.status === 401) throw m().wcrCloudAuth;
  if (res.status === 403) throw m().wcrCloudForbidden;
  if (!res.ok) throw m().wcrCloudStatus(res.status);
  return res.json();
}

async function fetchGuilds(user: string, pass: string, fetchFn: typeof fetch, apiBase?: string): Promise<string[]> {
  const data = await cloudGet('/user/affiliations', user, pass, fetchFn, apiBase);
  if (!Array.isArray(data)) return [];
  return data
    .map((item) => (item && typeof item === 'object' ? (item as Record<string, unknown>).guildName : null))
    .filter((name): name is string => typeof name === 'string' && name.length > 0);
}

/** Converte um item de `/guild/:guild/video` no mesmo formato de `wcr_cloud.rs`. */
export function parseCloudVideo(item: unknown): WcrVideo | null {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const v = item as Record<string, unknown>;
  if (typeof v.signedVideoKey !== 'string' || !v.signedVideoKey) return null;
  if (typeof v.encounterID !== 'number' || !Number.isFinite(v.encounterID)) return null;
  if (typeof v.start !== 'number' || !Number.isFinite(v.start)) return null;
  const playerObj = v.player && typeof v.player === 'object' ? (v.player as Record<string, unknown>) : null;
  return {
    videoPath: v.signedVideoKey,
    encounterId: Math.trunc(v.encounterID),
    difficultyId: typeof v.difficultyID === 'number' && Number.isFinite(v.difficultyID) ? Math.trunc(v.difficultyID) : null,
    startMs: Math.trunc(v.start),
    durationS: typeof v.duration === 'number' && Number.isFinite(v.duration) ? v.duration : 0,
    result: typeof v.result === 'boolean' ? v.result : false,
    bossPercent: typeof v.bossPercent === 'number' && Number.isFinite(v.bossPercent) ? v.bossPercent : null,
    player: typeof playerObj?._name === 'string' ? playerObj._name : null,
    cloud: true,
  };
}

export function wcrCloudGetConfig(): WcrCloudConfig {
  const saved = lsGet<SavedCloud>('wcr-cloud');
  const pass = lsGet<string>('wcr-cloud-pass');
  return {
    configured: Boolean(saved?.user && saved?.guild && pass),
    user: saved?.user ?? null,
    guild: saved?.guild ?? null,
  };
}

export async function wcrCloudSetConfig(
  userInput: string,
  passInput: string,
  guildInput: string,
  fetchFn: typeof fetch = fetch,
  apiBase?: string,
): Promise<string[]> {
  const user = userInput.trim();
  const guild = guildInput.trim();
  cloudCache = null;

  if (!user) {
    lsSet('wcr-cloud', null);
    lsSet('wcr-cloud-pass', null);
    return [];
  }

  const pass = passInput || lsGet<string>('wcr-cloud-pass') || '';
  if (!pass) throw m().wcrCloudPassRequired;

  const available = await fetchGuilds(user, pass, fetchFn, apiBase);
  const chosen = !guild && available.length === 1 ? available[0] : guild;
  if (!chosen) return available;

  const matched = available.find((g) => g.toLowerCase() === chosen.toLowerCase());
  if (!matched) throw m().wcrCloudGuildNotFound(chosen, available);

  lsSet('wcr-cloud-pass', pass);
  lsSet('wcr-cloud', { user, guild: matched } satisfies SavedCloud);
  return available;
}

export async function wcrCloudVideos(fetchFn: typeof fetch = fetch, apiBase?: string): Promise<WcrVideo[]> {
  if (cloudCache && Date.now() - cloudCache.at < CLOUD_CACHE_MS) {
    return cloudCache.videos;
  }
  const saved = lsGet<SavedCloud>('wcr-cloud');
  const pass = lsGet<string>('wcr-cloud-pass');
  if (!saved?.user || !saved?.guild || !pass) return [];

  const data = await cloudGet(`/guild/${encodeURIComponent(saved.guild)}/video`, saved.user, pass, fetchFn, apiBase);
  const videos = (Array.isArray(data) ? data : []).map(parseCloudVideo).filter((v): v is WcrVideo => v !== null);
  videos.sort((a, b) => a.startMs - b.startMs);
  cloudCache = { at: Date.now(), videos };
  return videos;
}
