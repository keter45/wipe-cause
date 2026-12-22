import { inDesktop, inViewer, inWeb, invoke, listen } from './backend';
import { open } from '@tauri-apps/plugin-dialog';
import type { LogReport, Pull } from '../types';
import { KEYS, ls } from './storage';

export { inDesktop, inViewer, inWeb };
/**
 * Há backend: o app (Tauri), o site (o núcleo em WASM no navegador) ou o app de quem compartilhou
 * (link de visualização). Sem ele é o desenvolvimento da UI no navegador, com dados de exemplo.
 */
export const hasBackend = inDesktop || inWeb || inViewer;
/** Link de visualização: dá para ver tudo, mas nada que analise, salve ou envie. */
export const readOnly = inViewer;
/** Pode analisar, salvar e configurar (o app ou o site). */
export const canEdit = hasBackend && !readOnly;

/** Escolhe um combat log. No site o "caminho" é o nome do arquivo (o navegador guarda o arquivo). */
export async function pickLogFile(): Promise<string | null> {
  if (import.meta.env.VITE_TARGET === 'web') {
    const { chooseFile, rememberFile } = await import('../web/files');
    const picked = await chooseFile();
    return picked ? rememberFile(picked.file, picked.handle) : null;
  }
  const picked = await open({
    multiple: false,
    directory: false,
    title: 'Abrir combat log',
    filters: [{ name: 'Combat log', extensions: ['txt'] }],
  });
  return typeof picked === 'string' ? picked : null;
}

/**
 * Site: um log arrastado para a página vira um "caminho" para analisar. Chamar dentro do evento
 * `drop` (com ele): no Chrome/Edge o acesso ao arquivo, guardado para depois de recarregar, só
 * sai ali, antes de qualquer `await`.
 */
export async function rememberDroppedFile(file: File, e?: DragEvent): Promise<string | null> {
  if (import.meta.env.VITE_TARGET !== 'web') return null;
  const item = [...(e?.dataTransfer?.items ?? [])].find((i) => i.kind === 'file') as
    | (DataTransferItem & { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> })
    | undefined;
  const handle = item?.getAsFileSystemHandle?.().catch(() => null) ?? Promise.resolve(null);
  const { rememberFile } = await import('../web/files');
  const h = await handle;
  return rememberFile(file, h?.kind === 'file' ? (h as FileSystemFileHandle) : null);
}

/**
 * Replay completo de um pull: o app relê só ele no log. No navegador (desenvolvimento da UI),
 * `?fight=/samples/x.json` carrega um gerado com `wipe-cli fight`.
 */
export async function loadFight(pull: Pull): Promise<Pull> {
  if (!hasBackend) {
    const url = import.meta.env.DEV ? new URLSearchParams(window.location.search).get('fight') : null;
    if (!url) throw new Error('missing ?fight= sample');
    return (await fetch(url)).json();
  }
  // pull do Warcraft Logs (`wcl:<código>`, offset = fight): horários no fuso de quem vê, como na análise
  const tzHours = -new Date().getTimezoneOffset() / 60;
  return invoke<Pull>('fight_replay', { path: pull.logFile, offset: pull.logOffset, tzHours });
}

export async function analyzeLog(path: string, deathCutoff: number, onProgress: (fraction: number) => void): Promise<LogReport> {
  const unlisten = await listen<{ read: number; total: number }>('analyze-progress', (e) => {
    if (e.payload.total > 0) onProgress(e.payload.read / e.payload.total);
  });
  try {
    // o Warcraft Logs guarda os horários em UTC: mostra no fuso de quem vê
    const tzHours = -new Date().getTimezoneOffset() / 60;
    return await invoke<LogReport>('analyze_log', { path, deathCutoff, tzHours });
  } finally {
    unlisten();
  }
}

/** Fora do Tauri: carrega um relatório gerado por `wipe-cli analyze --json`. */
export async function readReportFile(file: File): Promise<LogReport> {
  return JSON.parse(await file.text()) as LogReport;
}

export const lastFile = (): string | null => ls.get(KEYS.lastFile);
export const rememberFile = (path: string) => ls.set(KEYS.lastFile, path);

// ---------------------------------------------------------------------------
// Links externos e link do report do Warcraft Logs

/** Abre no navegador padrão (no app) ou numa aba nova (no navegador). */
export async function openExternal(url: string) {
  if (inDesktop) {
    const { openUrl } = await import('@tauri-apps/plugin-opener');
    await openUrl(url);
  } else {
    window.open(url, '_blank', 'noopener');
  }
}

/** "Caminho" de uma análise feita a partir do Warcraft Logs (no lugar do arquivo de log). */
export const WCL_SOURCE = 'wcl:';
/** Código do report quando a análise veio do Warcraft Logs. */
export const wclSourceCodes = (file: string): string[] => (file.startsWith(WCL_SOURCE) ? file.slice(WCL_SOURCE.length).split(',').filter(Boolean) : []);
/** Report principal (o mais completo) quando a análise veio do Warcraft Logs. */
export const wclSourceCode = (file: string): string | null => wclSourceCodes(file)[0] ?? null;
/** Nome curto da fonte: o arquivo de log ou o(s) report(s) do Warcraft Logs. */
export function sourceName(file: string): string {
  const codes = wclSourceCodes(file);
  if (codes.length) return `Warcraft Logs · ${codes[0]}${codes.length > 1 ? ` +${codes.length - 1}` : ''}`;
  return file.split(/[\\/]/).pop() ?? file;
}
/** Código do report a partir do link colado (ou do próprio código). */
export function parseWclCode(input: string): string | null {
  const s = input.trim();
  const after = s.includes('/reports/') ? s.split('/reports/')[1] : s;
  const code = after.match(/^[A-Za-z0-9]+/)?.[0] ?? '';
  return code.length >= 8 ? code : null;
}

/** Link do report do WCL lembrado por arquivo de log (análise do WCL: o próprio report). */
export function savedWclLink(logFile: string): string {
  const code = wclSourceCode(logFile);
  if (code) return `https://www.warcraftlogs.com/reports/${code}`;
  return ls.get(KEYS.wclLink + logFile) ?? '';
}
export const saveWclLink = (logFile: string, link: string) => ls.set(KEYS.wclLink + logFile, link);

/**
 * Como o link do report chegou: achado sozinho no Warcraft Logs (de quem é e quantos pulls batem),
 * "off" = o usuário tirou o link (não procurar de novo), null = colado à mão ou nenhum.
 */
export type WclAuto = { owner: string; matched: number } | 'off' | null;
export function savedWclAuto(logFile: string): WclAuto {
  const key = KEYS.wclAuto + logFile;
  return ls.get(key) === 'off' ? 'off' : ls.getJson<WclAuto>(key);
}
export const saveWclAuto = (logFile: string, auto: WclAuto) => ls.set(KEYS.wclAuto + logFile, auto == null ? null : auto === 'off' ? 'off' : JSON.stringify(auto));

// ---------------------------------------------------------------------------
// Warcraft Recorder (vídeos locais)

export interface WcrVideo {
  videoPath: string;
  encounterId: number;
  difficultyId: number | null;
  startMs: number;
  durationS: number;
  result: boolean;
  bossPercent: number | null;
  /** dono do POV */
  player: string | null;
  /** veio da nuvem do Recorder (`videoPath` é um link assinado) */
  cloud?: boolean;
}

export interface WcrScan {
  dir: string | null;
  source: 'settings' | 'recorder' | 'none';
  videos: WcrVideo[];
  warning: string | null;
  /** no site: pasta lembrada no navegador aguardando clique para liberar leitura */
  needsPermission?: boolean;
}

export const wcrVideos = () => invoke<WcrScan>('wcr_videos');
/** No site: abre o seletor de pasta do navegador e lê os vídeos. */
export const wcrPickDir = () => invoke<WcrScan | null>('wcr_pick_dir');
/** No site: pede novamente permissão de leitura ao navegador para a pasta lembrada. */
export const wcrGrantDir = () => invoke<WcrScan>('wcr_grant_dir');
/** No site: indica se a pasta lembrada precisa de confirmação de leitura do navegador. */
export const wcrNeedsPermission = () => (inWeb && !inViewer ? invoke<boolean>('wcr_needs_permission') : Promise.resolve(false));

/** Nuvem do Warcraft Recorder: conta (usuário + guilda; a senha fica no cofre) e os vídeos da guilda. */
export interface WcrCloudConfig {
  configured: boolean;
  user: string | null;
  guild: string | null;
}
export const wcrCloudGetConfig = () => (hasBackend ? invoke<WcrCloudConfig>('wcr_cloud_get_config') : Promise.resolve<WcrCloudConfig>({ configured: false, user: null, guild: null }));
/** Devolve as guildas da conta (para escolher quando a guilda veio vazia). Usuário vazio desconecta. */
export const wcrCloudSetConfig = (user: string, pass: string, guild: string) => invoke<string[]>('wcr_cloud_set_config', { user, pass, guild });
export const wcrCloudVideos = () => (hasBackend ? invoke<WcrVideo[]>('wcr_cloud_videos') : Promise.resolve<WcrVideo[]>([]));
/** Pasta cadastrada pelo usuário (null = detecção automática). Fica no settings.json do app. */
export const wcrGetDir = () => invoke<string | null>('wcr_get_dir');
export const wcrSetDir = (dir: string | null) => invoke<void>('wcr_set_dir', { dir });
/** Pasta configurada no próprio Warcraft Recorder, se instalado. */
export const wcrDetectDir = () => invoke<string | null>('wcr_detect_dir');

export async function videoSrc(path: string): Promise<string> {
  if (/^https:\/\//.test(path)) return path; // nuvem do Warcraft Recorder: link assinado
  if (import.meta.env.VITE_TARGET === 'web') {
    const { webVideoSrc } = await import('../web/wcr');
    return webVideoSrc(path);
  }
  if (!inDesktop) return `/__video?path=${encodeURIComponent(path)}`; // dev no navegador (vite.config.ts)
  const { convertFileSrc } = await import('@tauri-apps/api/core');
  return convertFileSrc(path);
}

export async function pickFolder(title: string): Promise<string | null> {
  const picked = await open({ directory: true, multiple: false, title });
  return typeof picked === 'string' ? picked : null;
}

/** Versões anteriores guardavam a pasta no localStorage: passa para o settings.json uma vez. */
export async function migrateWcrDir() {
  if (!inDesktop) return;
  try {
    const old = ls.get(KEYS.wcrDirOld);
    if (old && !(await wcrGetDir())) await wcrSetDir(old);
    ls.remove(KEYS.wcrDirOld);
  } catch {
    /* sem storage */
  }
}

// ---------------------------------------------------------------------------
// Pasta de logs do WoW (lista de combat logs para escolher)

export interface EncounterPeek {
  encounterId: number;
  name: string;
  difficultyId: number;
  difficultyName: string;
  /** masmorra (M+, delve…); índice antigo não tem */
  dungeon?: boolean;
  pulls: number;
  kills: number;
  /** início (epoch ms) de cada pull contado */
  starts?: number[];
  /** GUID de quem esteve nos pulls deste boss (raid); índice antigo não tem */
  players?: string[];
}

export interface LogPeek {
  firstMs: number | null;
  lastMs: number | null;
  encounters: EncounterPeek[];
  /** GUID de quem esteve nos pulls de raid do log */
  players?: string[];
}

export interface LogFile {
  path: string;
  name: string;
  size: number;
  modifiedMs: number;
  /** subpasta (ex.: warcraftlogsarchive) */
  folder: string | null;
  /** encontros do log; null = ainda não lidos (pedir com logsPeek) */
  peek: LogPeek | null;
}

export interface LogsScan {
  dir: string | null;
  source: 'settings' | 'detected' | 'none';
  files: LogFile[];
  warning: string | null;
  /** site: a pasta está guardada, mas o navegador quer um clique para liberar a leitura de novo */
  access?: 'prompt';
}

/** Site no Chrome/Edge: o seletor de pasta do navegador (File System Access API), guardado entre visitas. */
export const logFolderPick = inWeb && typeof window !== 'undefined' && 'showDirectoryPicker' in window;

/** Site: a pasta de logs funciona, pelo seletor ou arrastada para a página (Firefox). */
export const logFolderSupported = logFolderPick || (inWeb && typeof DataTransferItem !== 'undefined' && 'webkitGetAsEntry' in DataTransferItem.prototype);

/** Site: o Advanced Combat Logging no log mais novo da pasta (`unknown` = sem log). */
export async function logsAcl(): Promise<'on' | 'off' | 'unknown'> {
  if (!inWeb) return 'unknown';
  return invoke<'on' | 'off' | 'unknown'>('logs_acl').catch(() => 'unknown' as const);
}

/** Evento da janela quando a pasta de logs do site muda: as telas recarregam a lista. */
export const LOG_FOLDER_EVENT = 'wipe-log-folder';

/**
 * Site: a pasta arrastada para a página, se o que veio é uma pasta. Chamar dentro do evento `drop`,
 * antes de qualquer `await` (depois o navegador esvazia o `dataTransfer`). Devolve o nome; null =
 * não é pasta.
 */
export function rememberDroppedFolder(e: DragEvent): Promise<string> | null {
  if (import.meta.env.VITE_TARGET !== 'web') return null;
  const entry = [...(e.dataTransfer?.items ?? [])]
    .map((i) => (i.kind === 'file' ? (i.webkitGetAsEntry?.() ?? null) : null))
    .find((x) => x?.isDirectory);
  if (!entry) return null;
  return import('../web/folder').then((m) => m.setDroppedFolder(entry as unknown as Parameters<typeof m.setDroppedFolder>[0]));
}

/** Site: o seletor de pasta do navegador. Devolve o nome da pasta; null = cancelou. */
export async function chooseLogFolder(): Promise<string | null> {
  if (import.meta.env.VITE_TARGET !== 'web') return null;
  return (await import('../web/folder')).chooseFolder();
}

/** Site: pede de novo a leitura da pasta guardada (precisa de um clique). */
export async function allowLogFolder(): Promise<boolean> {
  if (import.meta.env.VITE_TARGET !== 'web') return false;
  return (await import('../web/folder')).allowFolder();
}

/** Dev no navegador: `?demoLogs=1` mostra uma pasta de exemplo (só visual). */
const demoLogs = (): LogsScan | null => {
  if (!import.meta.env.DEV || !new URLSearchParams(window.location.search).has('demoLogs')) return null;
  const ids: Record<string, number> = { 'The Twin Fangs': 3421, 'The Coiled Altar': 3429, 'Nymrissa Wavecaller': 3379, Sszorak: 3420, 'Entombed Sentinels': 3445, 'Vashnik the Malignant': 3455, Azhemoth: 3540 };
  const enc = (name: string, pulls: number, kills: number, d = 'Mythic', id = 16): EncounterPeek => ({ encounterId: ids[name] ?? 0, name, difficultyId: id, difficultyName: d, pulls, kills });
  const h = 3_600_000;
  const now = Date.now();
  return {
    dir: 'A:\\World of Warcraft\\_retail_\\Logs',
    source: 'detected',
    warning: null,
    files: [
      { path: 'demo-28', name: 'WoWCombatLog-092826_204129.txt', size: 818e6, modifiedMs: now - 5 * 60_000, folder: null, peek: { firstMs: now - 2.5 * h, lastMs: now - 0.1 * h, encounters: [enc('The Twin Fangs', 12, 1), enc('The Coiled Altar', 11, 0)] } },
      { path: 'demo-27', name: 'WoWCombatLog-092726_145511.txt', size: 7.7e6, modifiedMs: now - 30 * h, folder: null, peek: { firstMs: null, lastMs: null, encounters: [] } },
      { path: 'demo-26', name: 'WoWCombatLog-092626_130731.txt', size: 221e6, modifiedMs: now - 52 * h, folder: null, peek: null },
      { path: 'demo-24', name: 'Archive-WoWCombatLog-092426_204015.txt', size: 1364e6, modifiedMs: now - 4 * 24 * h, folder: 'warcraftlogsarchive', peek: { firstMs: now - 4 * 24 * h, lastMs: now - 4 * 24 * h + 3 * h, encounters: [enc('The Twin Fangs', 28, 0), enc('Azhemoth', 6, 0, 'Heroic', 15)] } },
      { path: 'demo-22', name: 'Archive-WoWCombatLog-092226_180441.txt', size: 1338e6, modifiedMs: now - 6 * 24 * h, folder: 'warcraftlogsarchive', peek: { firstMs: now - 6 * 24 * h, lastMs: now - 6 * 24 * h + 4 * h, encounters: [enc('Nymrissa Wavecaller', 1, 1, 'Heroic', 15), enc('Sszorak', 1, 1, 'Heroic', 15), enc('The Coiled Altar', 1, 1, 'Heroic', 15), enc('Entombed Sentinels', 5, 1), enc('Vashnik the Malignant', 1, 1)] } },
    ],
  };
};

export const logsList = () => {
  const demo = demoLogs();
  if (demo) return Promise.resolve(demo);
  return hasBackend ? invoke<LogsScan>('logs_list') : Promise.resolve<LogsScan>({ dir: null, source: 'none', files: [], warning: null });
};
export const logsPeek = (path: string) => invoke<LogPeek>('logs_peek', { path });
/** Pasta cadastrada (null = detecção automática). Fica no settings.json do app. */
export const logsGetDir = () => invoke<string | null>('logs_get_dir');
export const logsSetDir = (dir: string | null) => invoke<void>('logs_set_dir', { dir });
export const logsDetectDir = () => invoke<string | null>('logs_detect_dir');

// ---------------------------------------------------------------------------
// Modo ao vivo: o backend acompanha o log e reanalisa ao fim de cada pull

export interface LiveStatus {
  active: boolean;
  state: 'watching' | 'in_combat' | 'analyzing' | 'error' | 'stopped';
  file: string | null;
  encounter: string | null;
  analyzed: number;
  message: string | null;
}

/** `path` null = WoWCombatLog mais recente da pasta de logs. */
export const liveStart = (path: string | null, deathCutoff: number) => invoke<LiveStatus>('live_start', { path, deathCutoff });
export const liveStop = () => invoke<void>('live_stop');
export const liveStatus = () => invoke<LiveStatus>('live_status');
export const onLiveStatus = (cb: (s: LiveStatus) => void) => listen<LiveStatus>('live-status', (e) => cb(e.payload));
export const onLiveReport = (cb: (r: LogReport) => void) => listen<LogReport>('live-report', (e) => cb(e.payload));

// ---------------------------------------------------------------------------
// SimulationCraft ("comparar com o robô", docs/simulation.md): só no app. O simc.exe é baixado do
// release `simc` na primeira simulação e atualizado sozinho.

export interface SimcManifest {
  commit: string;
  /** "SimulationCraft 1205-01 for World of Warcraft 12.0.5.xxxxx Live …" */
  banner: string;
  built: string;
  /** código-fonte do commit (GPL-3) */
  source: string;
  asset: { name: string; url: string; size: number; sha256: string };
}

export interface SimcStatus {
  /** false na versão web: o botão fica apagado com o aviso de que é só do app */
  available: boolean;
  installed: SimcManifest | null;
  latest: SimcManifest | null;
  update: boolean;
  error: string | null;
}

export interface SimcResult {
  /** o json2 do simc */
  json: unknown;
  /** log de ações (`log: true`) */
  log: string | null;
  commit: string;
  banner: string;
  seconds: number;
}

/** Dev no navegador (sem o app): o vite roda o simc de WIPE_DEV_SIMC_EXE em /__simc. */
const devSimc = import.meta.env.DEV && !hasBackend;
const DEV_MANIFEST: SimcManifest = { commit: 'dev', banner: 'SimulationCraft (dev)', built: '', source: '', asset: { name: '', url: '', size: 0, sha256: '' } };

/** `check` consulta o release para saber se há build novo. */
export const simcStatus = (check = false): Promise<SimcStatus> =>
  devSimc ? Promise.resolve({ available: true, installed: DEV_MANIFEST, latest: null, update: false, error: null }) : invoke<SimcStatus>('simc_status', { check });
export async function simcInstall(onProgress?: (fraction: number) => void): Promise<SimcManifest> {
  const unlisten = await listen<{ done: number; total: number }>('simc-progress', (e) => {
    if (e.payload.total > 0) onProgress?.(e.payload.done / e.payload.total);
  });
  try {
    return await invoke<SimcManifest>('simc_install');
  } finally {
    unlisten();
  }
}
/** Roda um perfil do simc. Instala ou atualiza antes, se precisar (o progresso vem em `onProgress`). */
export async function simcRun(input: string, opts: { log?: boolean; onProgress?: (fraction: number) => void } = {}): Promise<SimcResult> {
  if (devSimc) {
    const r = await fetch('/__simc', { method: 'POST', body: JSON.stringify({ input, log: opts.log ?? false }) });
    if (!r.ok) throw await r.json().catch(() => r.statusText);
    return r.json();
  }
  const unlisten = await listen<{ done: number; total: number }>('simc-progress', (e) => {
    if (e.payload.total > 0) opts.onProgress?.(e.payload.done / e.payload.total);
  });
  try {
    return await invoke<SimcResult>('simc_run', { input, log: opts.log ?? false });
  } finally {
    unlisten();
  }
}
export const simcCancel = () => invoke<void>('simc_cancel');

/** Simulação salva no computador (no navegador de dev, no localStorage). */
export async function simcSavedGet<T>(key: string): Promise<T | null> {
  if (devSimc) {
    return ls.getJson<T>(KEYS.sim + key);
  }
  return invoke<T | null>('simc_saved_get', { key });
}
export async function simcSavedPut(key: string, value: unknown): Promise<void> {
  if (devSimc) {
    ls.setJson(KEYS.sim + key, value);
    return;
  }
  return invoke<void>('simc_saved_put', { key, value });
}

// ---------------------------------------------------------------------------
// Discord (webhook do canal da raid)

export interface DiscordConfig {
  webhook: string | null;
  onWipe: boolean;
  onKill: boolean;
  /** resumo da noite no fim da raid (ao vivo) */
  onNight?: boolean;
  /** chave geral do envio automático (botão no topo); ausente = ligado */
  auto?: boolean;
  /** junto com o cartão do wipe, o clipe do erro (WebP animado); ausente = ligado */
  clip?: boolean;
}

export const discordGetConfig = () => invoke<DiscordConfig>('discord_get_config');
export const discordSetConfig = (config: DiscordConfig) => invoke<void>('discord_set_config', { config });
/** `webhook` = testar outro destino antes de salvar; sem ele usa o salvo. */
/** Hash do canal do webhook salvo (dois webhooks do mesmo canal dão o mesmo); só no app. */
export const discordChannel = () => invoke<string>('discord_channel');
export const discordPost = (payload: unknown, webhook?: string) => invoke<void>('discord_post', { payload, webhook: webhook ?? null });

// ---------------------------------------------------------------------------
// Histórico de análises (salvas pelo backend a cada análise)

export interface HistoryEntry {
  /** encontro do título (ícone do boss); entradas antigas não têm */
  encounterId?: number | null;
  id: string;
  savedAt: number;
  title: string;
  raidStartMs: number | null;
  logPath: string;
  pulls: number;
  kills: number;
  bestHp: number | null;
  /** fase em que acabou o wipe que mais avançou ("P2"), quando passou da primeira */
  bestPhase?: string | null;
  deathCutoff: number;
  pinned: boolean;
  size: number;
  logExists: boolean;
  /** noite da guilda no site: os ids das partes dela (docs/designs/raid-turn.md) */
  parts?: string[];
}

/** Dev no navegador: `?demoHistory=1` mostra um histórico de exemplo (só visual). */
const demoHistory = (): HistoryEntry[] =>
  import.meta.env.DEV && new URLSearchParams(window.location.search).has('demoHistory')
    ? [
        // noite de PTR da Temporada 3 (docs/designs/raid-tiers.md): selo PTR e divisória do tier
        { id: 'p', encounterId: 3540, savedAt: Date.now(), title: '18/12 · Azhemoth Heroic', raidStartMs: 1797634800000, logPath: 'demo-ptr', pulls: 12, kills: 1, bestHp: 0, deathCutoff: 0, pinned: false, size: 1_800_000, logExists: true },
        { id: 'a', encounterId: 3421, savedAt: Date.now(), title: '24/09 · The Twin Fangs Mythic', raidStartMs: 1790294668000, logPath: 'demo-24', pulls: 27, kills: 0, bestHp: 5.8, deathCutoff: 4, pinned: true, size: 3_100_000, logExists: true },
        { id: 'b', encounterId: 3421, savedAt: Date.now() - 3 * 864e5, title: '21/09 · The Twin Fangs Mythic +5', raidStartMs: 1790035631000, logPath: 'demo-21', pulls: 31, kills: 6, bestHp: 14.5, deathCutoff: 4, pinned: false, size: 3_900_000, logExists: true },
        { id: 'c', encounterId: 3420, savedAt: Date.now() - 8 * 864e5, title: '17/09 · Sszorak Mythic +2', raidStartMs: 1789690000000, logPath: 'demo-17', pulls: 19, kills: 2, bestHp: 0, deathCutoff: 0, pinned: false, size: 2_400_000, logExists: false },
      ]
    : [];

/** Análises salvas, enxutas (sem recap/eventos), da mais antiga para a mais nova — para a Evolução. */
/** Análises salvas para a Evolução, com a mesma pessoa num GUID só entre noites do log e do WCL. */
export async function historyTrends(): Promise<{ id: string; title: string; raidStartMs: number | null; report: LogReport }[]> {
  const nights = await historyTrendsRaw();
  const { unifyPlayerGuids } = await import('./guids');
  unifyPlayerGuids(nights.flatMap((n) => n.report.pulls));
  return nights;
}

async function historyTrendsRaw(): Promise<{ id: string; title: string; raidStartMs: number | null; report: LogReport }[]> {
  if (import.meta.env.DEV && !hasBackend && new URLSearchParams(window.location.search).has('demoTrends')) {
    // dev no navegador: ?demoTrends=history lê cópias do histórico do app (samples/trends-history/list.json
    // + um .compact.json por noite); sem valor, relatórios gerados com wipe-cli em samples/trends/n1..n3.json
    if (new URLSearchParams(window.location.search).get('demoTrends') === 'history') {
      const list = (await fetch('/samples/trends-history/list.json').then((r) => r.json())) as { id: string; title: string; raidStartMs: number | null; file: string }[];
      const sorted = [...list].sort((a, b) => (a.raidStartMs ?? 0) - (b.raidStartMs ?? 0));
      return Promise.all(sorted.map(async (e) => ({ id: e.id, title: e.title, raidStartMs: e.raidStartMs, report: (await fetch('/samples/trends-history/' + e.file).then((r) => r.json())) as LogReport })));
    }
    const { logTitle } = await import('./format');
    const reports = await Promise.all([1, 2, 3].map((i) => fetch(`/samples/trends/n${i}.json`).then((r) => r.json() as Promise<LogReport>)));
    return reports.map((r, i) => ({ id: `n${i}`, title: logTitle(r.pulls), raidStartMs: r.pulls[0]?.startMs ?? null, report: r }));
  }
  if (inDesktop) return desktopTrends();
  return hasBackend ? invoke('history_trends') : [];
}

/** No app, uma noite por vez (todas juntas, 500 MB, passavam do maior texto que a página lê). */
async function desktopTrends(): Promise<{ id: string; title: string; raidStartMs: number | null; report: LogReport }[]> {
  const list = (await invoke<HistoryEntry[]>('history_list')).sort((a, b) => (a.raidStartMs ?? a.savedAt) - (b.raidStartMs ?? b.savedAt));
  const out: ({ id: string; title: string; raidStartMs: number | null; report: LogReport } | null)[] = new Array(list.length).fill(null);
  const decoder = new TextDecoder();
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next++;
      const e = list[i];
      const bytes = await invoke<ArrayBuffer>('history_trends_night', { id: e.id }).catch(() => null);
      if (bytes) out[i] = { id: e.id, title: e.title, raidStartMs: e.raidStartMs, report: JSON.parse(decoder.decode(bytes)) as LogReport };
    }
  };
  await Promise.all([0, 1, 2, 3].map(worker));
  return out.filter((x): x is NonNullable<typeof x> => x != null);
}

export const historyList = () => (hasBackend ? invoke<HistoryEntry[]>('history_list') : Promise.resolve(demoHistory()));
export const historyLoad = (id: string) => invoke<LogReport>('history_load', { id });
export const historySetPinned = (id: string, pinned: boolean) => (hasBackend ? invoke<void>('history_set_pinned', { id, pinned }) : Promise.resolve());
export const historyDelete = (id: string) => (hasBackend ? invoke<void>('history_delete', { id }) : Promise.resolve());
export const historyDeleteUnpinned = () => (hasBackend ? invoke<number>('history_delete_unpinned') : Promise.resolve(0));

/** O relatório aberto é esta entrada do histórico? (mesmo arquivo de log) */
const normPath = (p: string) => p.replaceAll('\\', '/').toLowerCase();
export const sameLog = (a: string, b: string) => normPath(a) === normPath(b);

/** Pasta onde o usuário pode pôr regras de boss (*.yaml) que substituem as embutidas. */
/** "Abrir o Wipe Cause quando o WoW abrir" (inicia com o Windows, na bandeja). */
export const startupGet = () => (hasBackend ? invoke<boolean>('startup_get') : Promise.resolve(false));
export const startupSet = (enabled: boolean) => invoke<void>('startup_set', { enabled });
export const rulesDir = () => (hasBackend ? invoke<string | null>('rules_dir') : Promise.resolve(null));

/** Mostra o arquivo ou pasta no Explorador de Arquivos (permitido pelo opener:default). */
export async function revealInExplorer(path: string) {
  if (!inDesktop) return;
  const { revealItemInDir } = await import('@tauri-apps/plugin-opener');
  await revealItemInDir(path);
}

/** Idioma da UI para o backend (mensagens de erro, menu da bandeja, avisos do Windows). */
/** `chosen`: escolha do usuário (fica salva); sem ela o backend segue o idioma do sistema ao abrir. */
export const setBackendLocale = (locale: string, chosen: boolean) => (hasBackend ? invoke<void>('set_locale', { locale, chosen }).catch(() => {}) : Promise.resolve());

/** Link de visualização (src-tauri/src/share.rs): a interface deste app, só para ver, por um túnel. */
export interface ShareStatus {
  active: boolean;
  /** link público, com a chave */
  url: string | null;
  /** o mesmo link, neste PC */
  localUrl: string | null;
  /** link fixo no site do projeto (com o GitHub conectado): o que vai para os outros */
  fixedUrl: string | null;
  error: string | null;
}
/** Conta do GitHub que guarda o link fixo (num Gist secreto). */
export interface GithubStatus {
  connected: boolean;
  user: string | null;
}
export const shareGithubGet = () => invoke<GithubStatus>('share_github_get');
export const shareGithubSet = (token: string | null) => invoke<GithubStatus>('share_github_set', { token });
/** Troca a chave e apaga o Gist: o link antigo para de funcionar. */
export const shareNewLink = () => invoke<ShareStatus>('share_new_link');
/** Escolhas da tela (JSON de chaves do localStorage) que o link de visualização mostra. */
export const sharePrefsSet = (prefs: string) => invoke<void>('share_prefs_set', { prefs });
export const shareStatus = () => invoke<ShareStatus>('share_status');
export const shareStart = () => invoke<ShareStatus>('share_start');
export const shareStop = () => invoke<void>('share_stop');
/** Recursos experimentais (o link de visualização): destravados neste PC em Configurações → Sobre. */
export const experimentalGet = () => (inDesktop ? invoke<boolean>('experimental_get') : Promise.resolve(false));
export const experimentalSet = (enabled: boolean) => invoke<void>('experimental_set', { enabled });
