// Análises da guilda no site (docs/designs/guild-share.md): a sessão do site (aberta com o login do
// Warcraft Logs), a publicação de uma noite com os replays e o que a tela de Configurações → Guilda
// pede. No site e no app é o mesmo código; no app, só a abertura da sessão passa pelo Rust, que
// guarda o token do WCL (`guild_session`).

import { messagesOf } from '../i18n';
import { guildMsg } from './guild.i18n';
import { inDesktop, invoke } from './backend';
import { historyLoad, loadFight, type HistoryEntry } from './api';
import { collectSharedPrefs } from './sharedPrefs';
import { realLocalStorage } from './viewerStorage';
import { KEYS } from './storage';
import { entryId } from '../web/history';
import { encodeReplay, encodeReport, MAX_REPLAY_PACK_BYTES, medianMaxHp, packReplays, replayPart, roundNumbers, withReplay } from './guildCodec';
import { compressZstd, decompressZstd, isZstd } from './guildZstd';
import { hasRaid, partEntry, partInfo, partKeys, withoutPulls } from './nightParts';
import type { LogReport } from '../types';

export { replayPart, roundNumbers, withReplay };

/** O site com a API das guildas. `VITE_GUILD_SITE` troca (deploy de teste, `wrangler pages dev`). */
export const GUILD_SITE: string = (import.meta.env.VITE_GUILD_SITE as string | undefined) ?? 'https://wipe-cause.pages.dev';

/** Onde fica a API: no site publicado, o próprio endereço; no app e no desenvolvimento, o site. */
export function apiBase(): string {
  if (import.meta.env.VITE_GUILD_SITE) return GUILD_SITE.replace(/\/$/, '');
  // site no Cloudflare: a API está no mesmo endereço; no GitHub Pages (antes da mudança), no site novo
  if (import.meta.env.VITE_TARGET === 'web' && !import.meta.env.DEV && !window.location.hostname.endsWith('github.io')) return '';
  return GUILD_SITE.replace(/\/$/, '');
}

export type Rank = 'NonMember' | 'Applicant' | 'Recruit' | 'Member' | 'Officer' | 'GuildMaster';
export interface GuildInfo {
  id: number;
  name: string;
  serverSlug: string;
  serverName: string;
  region: string;
  rank: Rank;
  admin: boolean;
}
export interface GuildSession {
  session: string;
  expires: number;
  user: { id: number; name: string };
  guilds: GuildInfo[];
}

/** Erro da API, com o código que a tela traduz. */
export class GuildError extends Error {
  constructor(
    public code: string,
    message: string,
    public detail: Record<string, unknown> = {},
  ) {
    super(message);
  }
  toString() {
    return this.message;
  }
}

const m = () => messagesOf(guildMsg);

function errorText(code: string, detail: Record<string, unknown>): string {
  const t = m();
  switch (code) {
    case 'key':
      return t.keyChanged;
    case 'login':
      return t.viewerLoginRequired;
    case 'member':
      return t.notMember;
    case 'wcl':
    case 'token':
      return t.needLogin;
    case 'wcr_auth':
      return t.wcrAuth;
    case 'wcr_forbidden':
      return t.wcrForbidden;
    case 'wcr_pass_required':
      return t.wcrPassRequired;
    case 'wcr_upstream':
      return t.wcrUpstream;
    case 'wcr_guild':
      return t.wcrGuildNotFound(String(detail.chosen ?? ''), Array.isArray(detail.available) ? (detail.available as string[]) : []);
    case 'quota':
      return t.quota(Number(detail.used) || 0, Number(detail.quota) || 0);
    case 'no_replay':
      return t.noReplay;
    case 'empty':
      return t.noNights;
    case 'limit':
      return t.dailyLimit;
    case 'offline':
      return t.offline;
    case 'conflict':
      return t.conflictBy(String((detail.conflict as { by?: string } | undefined)?.by ?? ''));
    default:
      return t.server;
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);
const MAX_RETRIES = 3;
const RETRY_BASE_MS = 1_000;
const MAX_RETRY_AFTER_MS = 15_000;

function retryDelayMs(attempt: number, retryAfterHeader: string | null, baseMs: number): number {
  const sec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
  if (Number.isFinite(sec) && sec > 0) return Math.min(MAX_RETRY_AFTER_MS, Math.round(sec * 1000));
  const jitter = 0.8 + Math.random() * 0.4;
  return Math.round(baseMs * 2 ** attempt * jitter);
}

/**
 * Chamada à API com retry e backoff exponencial em erros transitórios (429 de rajada, 502/503/504
 * e quedas momentâneas de rede). Erros definitivos (inclusive limite diário do KV) falham na hora.
 */
export async function api<T>(
  path: string,
  init: {
    method?: string;
    body?: unknown;
    raw?: ArrayBuffer | Uint8Array;
    headers?: Record<string, string>;
    decode?: (buf: Uint8Array) => T;
    /** só testes: substitui o atraso base do retry (ms) */
    retryBaseMs?: number;
    /** desiste depois disso, sem tentar de novo */
    timeoutMs?: number;
    /** termina o pedido mesmo com a página fechando */
    keepalive?: boolean;
  } = {},
): Promise<T> {
  const baseMs = init.retryBaseMs ?? RETRY_BASE_MS;
  const retries = init.timeoutMs ? 0 : MAX_RETRIES;
  for (let attempt = 0; ; attempt++) {
    let r: Response;
    try {
      const rawBody = init.raw instanceof Uint8Array ? new Blob([init.raw as Uint8Array<ArrayBuffer>]) : init.raw;
      r = await fetch(`${apiBase()}${path}`, {
        method: init.method ?? 'POST',
        headers: { ...(init.raw ? {} : { 'content-type': 'application/json' }), ...init.headers },
        body: rawBody ?? (init.body === undefined ? undefined : JSON.stringify(init.body)),
        signal: init.timeoutMs ? AbortSignal.timeout(init.timeoutMs) : undefined,
        keepalive: init.keepalive,
      });
    } catch {
      if (attempt < retries) {
        await sleep(retryDelayMs(attempt, null, baseMs));
        continue;
      }
      throw new GuildError('offline', errorText('offline', {}));
    }
    if (r.ok) {
      const codec = r.headers.get('x-wipe-codec');
      const ctype = r.headers.get('content-type') ?? '';
      if (init.decode && (codec === 'zstd-v1' || codec === 'pack-v1' || ctype.includes('application/octet-stream'))) {
        const packed = new Uint8Array(await r.arrayBuffer());
        const raw = codec === 'zstd-v1' || (codec !== 'pack-v1' && isZstd(packed)) ? decompressZstd(packed) : packed;
        return init.decode(raw);
      }
      return (await r.json()) as T;
    }
    const b = (await r.json().catch(() => null)) as ({ error?: string; daily?: boolean } & Record<string, unknown>) | null;
    // limite diário do KV não resolve com retry; rate limit de rajada e 502/503/504 sim
    if (RETRYABLE_STATUS.has(r.status) && !b?.daily && attempt < retries) {
      await sleep(retryDelayMs(attempt, r.headers.get('retry-after'), baseMs));
      continue;
    }
    // limite grátis do Cloudflare (erro 1027 ou cota diária do KV) chega como 429 ou 503
    const code = b?.error ?? (r.status === 429 || r.status === 503 ? 'limit' : 'server');
    throw new GuildError(code, errorText(code, b ?? {}), b ?? {});
  }
}

// ---------------------------------------------------------------- sessão

/** A sessão fica no localStorage de verdade (no modo "Só para ver" o normal é trocado por um em memória). */
const store = () => realLocalStorage ?? (typeof localStorage !== 'undefined' ? localStorage : null);

export function savedSession(): GuildSession | null {
  try {
    const s = JSON.parse(store()?.getItem(KEYS.guildSession) ?? 'null') as GuildSession | null;
    return s && s.expires > Date.now() + 60_000 ? s : null;
  } catch {
    return null;
  }
}

export function forgetSession() {
  store()?.removeItem(KEYS.guildSession);
}

/** Abre a sessão do site com o login do Warcraft Logs (no app, pelo Rust; no site, pelo token do navegador). */
export async function openSession(): Promise<GuildSession> {
  let s: GuildSession;
  if (inDesktop) {
    s = await invoke<GuildSession>('guild_session', { site: apiBase() });
  } else {
    // só no site: o build do app não leva o código do site (e o WASM dele)
    const token = import.meta.env.VITE_TARGET === 'web' ? await import('../web/wcl').then((w) => w.wclUserToken()) : null;
    if (!token) throw new GuildError('wcl', m().needLogin);
    s = await api<GuildSession>('/api/session', { body: { token } });
  }
  store()?.setItem(KEYS.guildSession, JSON.stringify(s));
  return s;
}

export const ensureSession = async () => savedSession() ?? openSession();
export const authHeader = (s: GuildSession) => ({ authorization: `Bearer ${s.session}` });

/** O link que vai para a guilda. */
export function guildLink(guild: number, key: string): string {
  const base = apiBase() || `${window.location.origin}${import.meta.env.BASE_URL}`.replace(/\/$/, '');
  return `${base}/?g=${guild}#k=${key}`;
}

// ---------------------------------------------------------------- publicar

/** Caminho do log no PC de quem publica só com o nome do arquivo: não vai a pasta (nem o nome do usuário do Windows). */
export const publicPath = (p: string) => (p.startsWith('wcl:') ? p : (p.split(/[\\/]/).pop() ?? p));

/** O nome do replay de um pull no site: o mesmo id do histórico para o arquivo, mais o offset. */
export const pullName = (logFile: string, offset: number) => `${entryId(publicPath(logFile))}-${offset}`;

/** A noite como vai para o site: os caminhos do PC viram só o nome do arquivo. */
export function publicReport(r: LogReport): LogReport {
  const out = structuredClone(r);
  out.file = publicPath(out.file);
  if (out.localLogs) out.localLogs = out.localLogs.map(publicPath);
  for (const p of out.pulls) if (p.logFile) p.logFile = publicPath(p.logFile);
  return out;
}

// ---------------------------------------------------------------- a mesma noite (docs/designs/guild-live-publish.md)

/** Dia da raide (`AAAA-MM-DD`, hora local): a madrugada até 6h conta como o dia anterior. */
export function raidDay(startMs: number | null | undefined): string | undefined {
  if (!startMs) return undefined;
  const d = new Date(startMs - 6 * 3600_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Bosses da raide na noite (`encontro:dificuldade`), sem masmorra. */
export const nightBosses = (r: LogReport) => [...new Set(r.pulls.filter((p) => !p.dungeon).map((p) => `${p.encounterId}:${p.difficultyId}`))].slice(0, 50);

/** A mesma noite publicada por outra pessoa. */
export interface Conflict {
  night: string;
  by: string;
  pulls: number | null;
  kills: number | null;
  bestHp: number | null;
  bestPhase: string | null;
  publishedAt: number;
}

export const conflictOf = (e: unknown): Conflict | null => (e instanceof GuildError && e.code === 'conflict' ? ((e.detail.conflict as Conflict | undefined) ?? null) : null);

/** O que identifica a noite para o servidor: o dia, os bosses, os pulls e o grupo. */
const nightKey = async (entry: HistoryEntry, r: LogReport) => ({ raidDay: raidDay(entry.raidStartMs), bosses: nightBosses(r), ...(await partKeys(r)) });

interface Begun {
  /** o id desta noite no site: outro quando a do mesmo report do WCL é de outra pessoa */
  night?: string;
  /** pulls que já estão no site em outra parte da mesma raide */
  covered?: string[];
  /** o site tem esta noite com mais pulls do que esta análise */
  behind?: boolean;
  /** esta noite já está no site, publicada por esta pessoa */
  exists?: boolean;
}

/** O conflito antes de publicar: pergunta ao servidor, sem gravar nada. */
export async function checkConflict(entry: HistoryEntry, report: LogReport, guild: number): Promise<Conflict | null> {
  try {
    await api(`/api/g/${guild}/begin`, { body: { night: entry.id, size: 1, ...(await nightKey(entry, report)) }, headers: authHeader(await ensureSession()) });
    return null;
  } catch (e) {
    return conflictOf(e);
  }
}

export type PublishStep = { stage: 'replays'; done: number; total: number } | { stage: 'upload'; sent: number; total: number };

export interface PublishResult {
  key: string;
  failedReplays: number;
  /** replays que ficaram no site (os enviados e os mantidos) */
  onSite: string[];
  /** nada foi enviado: os pulls já estavam no site, em outra noite da mesma raide */
  covered?: boolean;
}

/** O que prova a vez de publicar no site (raidTurn.ts): o servidor recusa quem a perdeu. */
export interface TurnProof {
  day: string;
  slot: number;
  epoch: number;
  device: string;
  pull: number;
}

export interface PublishOptions {
  /** envio sozinho do ao vivo: a vez, e como confirmar no meio do envio que ela não trocou de mão */
  turn?: { proof: TurnProof; still: () => Promise<boolean> } | null;
  /** replays já no site: não são relidos nem enviados de novo (o envio por pull do ao vivo) */
  published?: string[];
  /** a noite de outra pessoa que esta substitui (a escolha do conflito) */
  replace?: string;
}

/** Publica a noite do histórico: análise, versão da Evolução e o replay completo de cada pull. */
export async function publishNight(entry: HistoryEntry, guild: GuildInfo, onStep: (s: PublishStep) => void, opts: PublishOptions = {}): Promise<PublishResult> {
  const { turn } = opts;
  if (!turn) return sendNight(entry, guild, onStep, opts, () => false);
  // cada pergunta também diz ao servidor que o envio continua (sem sinal, outro app assume)
  let lost = false;
  const beat = setInterval(() => void turn.still().then((mine) => (lost ||= !mine)), 60_000);
  try {
    return await sendNight(entry, guild, onStep, opts, () => lost);
  } finally {
    clearInterval(beat);
  }
}

/** `lost`: outro app assumiu no meio do envio. */
async function sendNight(entry: HistoryEntry, guild: GuildInfo, onStep: (s: PublishStep) => void, opts: PublishOptions, lost: () => boolean): Promise<PublishResult> {
  const session = await ensureSession();
  const loaded = await historyLoad(entry.id);
  const turn = opts.turn?.proof ?? null;
  const whole = { ...(await nightKey(entry, loaded)), replace: opts.replace, turn };
  const h = authHeader(session);
  const base = `/api/g/${guild.id}`;
  // o conflito com a versão de outra pessoa sai antes de reler os replays (sem gravar nada)
  const { covered = [], exists, behind, night = entry.id } = await api<Begun>(`${base}/begin`, { body: { night: entry.id, size: 1, ...whole }, headers: h });
  if (behind) return { key: (await guildStatus(guild.id)).key ?? '', failedReplays: 0, onSite: opts.published ?? [], covered: true };
  // o que já está em outra parte da raide não vai de novo: esta noite vira só o que falta
  const full = withoutPulls(loaded, covered);
  if (!hasRaid(full)) return { key: (await guildStatus(guild.id)).key ?? '', failedReplays: 0, onSite: [], covered: true };
  const part = covered.length ? partEntry(entry, full) : entry;
  const key = covered.length ? { ...(await nightKey(part, full)), replace: opts.replace, turn } : whole;
  const report = publicReport(full);
  // sem a noite no site (saiu, ou outro log a substituiu), os replays de antes também não estão lá
  const already = new Set(exists === false ? [] : (opts.published ?? []));

  // o replay completo é relido do log (ou do WCL) no PC de quem publica: o visitante não tem o log
  const maxHp = medianMaxHp(full);
  const pulls = full.pulls.filter((p) => p.logFile && p.logOffset != null && !already.has(pullName(p.logFile, p.logOffset)));
  const replays: { name: string; bytes: Uint8Array }[] = [];
  const failed: string[] = [];
  const checkTurn = async (ask = false) => {
    if (opts.turn && (lost() || (ask && !(await opts.turn.still())))) throw new GuildError('turn', errorText('turn', {}));
  };
  onStep({ stage: 'replays', done: 0, total: pulls.length });
  for (const [i, p] of pulls.entries()) {
    try {
      const fight = await loadFight(p);
      replays.push({ name: pullName(p.logFile!, p.logOffset!), bytes: await compressZstd(encodeReplay(fight, maxHp), 9) });
    } catch {
      // sem o log (ou sem o WCL) neste PC: a versão já publicada deste replay continua
      failed.push(pullName(p.logFile!, p.logOffset!));
    }
    onStep({ stage: 'replays', done: i + 1, total: pulls.length });
    await checkTurn();
  }

  // quando sobe a noite toda com 2+ replays novos (e cabe no limite de chave do KV), empacota todos
  // em 1 único blob `replays` (WCK1): reduz ~20-30 gravações KV por noite para apenas 2
  const replayBytes = replays.reduce((s, r) => s + r.bytes.byteLength, 0);
  const usePack = replays.length >= 2 && already.size === 0 && replayBytes <= MAX_REPLAY_PACK_BYTES;
  const files: { part: string; bytes: Uint8Array }[] = [
    ...(usePack ? [{ part: 'replays', bytes: packReplays(replays) }] : replays.map((r) => ({ part: `p/${r.name}`, bytes: r.bytes }))),
    // a análise vai por último, para quem perdeu a vez não gravar por cima da que está no site.
    // A versão da Evolução não vai mais: o site a calcula da análise (docs/designs/guild-share.md)
    { part: 'report', bytes: await compressZstd(encodeReport(report), 12) },
  ];
  const total = files.reduce((s, f) => s + f.bytes.byteLength, 0);
  await api(`${base}/begin`, { body: { night, size: total, parts: files.map((f) => f.part), ...key }, headers: h });

  let sent = 0;
  onStep({ stage: 'upload', sent, total });
  // envio sequencial evita rajadas simultâneas que disparam rate limit do Cloudflare no mass upload
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    await checkTurn(f.part === 'report');
    await api(`${base}/blob?night=${night}&part=${encodeURIComponent(f.part)}`, { method: 'PUT', raw: f.bytes, headers: h });
    sent += f.bytes.byteLength;
    onStep({ stage: 'upload', sent, total });
    if (files.length > 2 && i + 1 < files.length) await sleep(150);
  }

  const { logPath, ...rest } = part;
  const res = await api<{ key: string }>(`${base}/commit`, {
    body: {
      night,
      entry: { ...rest, ...partInfo(full), logPath: publicPath(logPath) },
      pulls: usePack ? [] : replays.map((r) => r.name),
      packed: usePack,
      keepPack: !usePack && already.size > 0,
      keep: [...failed, ...already],
      size: total,
      prefs: store() ? collectSharedPrefs(store()!) : null,
      guild: { name: guild.name, serverName: guild.serverName, region: guild.region },
      ...key,
    },
    headers: h,
  });
  return { key: res.key, failedReplays: failed.length, onSite: [...replays.map((r) => r.name), ...already] };
}

// ---------------------------------------------------------------- Configurações → Guilda

export interface PublishedNight extends HistoryEntry {
  raidDay?: string | null;
  bosses?: string[];
  /** a raide de que a noite é uma parte */
  run?: string;
  publishedBy: string;
  publishedAt: number;
  publisherId: number;
}
export interface GuildWcrCloudStatus {
  configured: boolean;
  user: string | null;
  guild: string | null;
}
export interface GuildWcrCloudResult extends GuildWcrCloudStatus {
  ok: boolean;
  guilds: string[];
}
export interface GuildStatus {
  guild: { id: number; name: string; serverName: string; region: string } | null;
  key: string | null;
  admin: boolean;
  user: number;
  used: number;
  quota: number;
  wcrCloud?: GuildWcrCloudStatus;
  /** de quem são os ajustes de tela que quem vê recebe */
  prefsBy?: { id: number; name: string; officer: boolean } | null;
  nights: PublishedNight[];
}

/** Noites do histórico que faltam no site: nunca publicadas, ou reanalisadas depois de publicadas. */
export function pendingNights(history: HistoryEntry[], published: PublishedNight[]): (HistoryEntry & { stale: boolean })[] {
  const pub = new Map(published.map((n) => [n.id, n]));
  return history
    .filter((e) => !pub.has(e.id) || e.savedAt > pub.get(e.id)!.savedAt)
    .map((e) => ({ ...e, stale: pub.has(e.id) }))
    .sort((a, b) => (b.raidStartMs ?? b.savedAt) - (a.raidStartMs ?? a.savedAt));
}

export const guildStatus = async (guild: number) => api<GuildStatus>(`/api/g/${guild}/status`, { headers: authHeader(await ensureSession()) });
export const guildDeleteNight = async (guild: number, night: string) => api(`/api/g/${guild}/n/${night}`, { method: 'DELETE', headers: authHeader(await ensureSession()) });
export const guildNewKey = async (guild: number) => (await api<{ key: string }>(`/api/g/${guild}/key`, { headers: authHeader(await ensureSession()) })).key;
/** Oficial: os ajustes de tela deste app passam a valer no site. */
export const guildUsePrefs = async (guild: number) =>
  api(`/api/g/${guild}/prefs`, { body: { prefs: store() ? collectSharedPrefs(store()!) : {} }, headers: authHeader(await ensureSession()) });
export const guildSetWcrCloud = async (
  guild: number,
  user: string,
  pass: string,
  wcrGuild: string,
  guildInfo?: { name: string; serverName: string; region: string },
) =>
  api<GuildWcrCloudResult>(`/api/g/${guild}/wcr-cloud`, {
    method: 'PUT',
    body: { user, pass, guild: wcrGuild, guildInfo },
    headers: authHeader(await ensureSession()),
  });

/** A guilda padrão de quem publica: a escolhida no WCL (`wcl-guild`), senão a primeira. */
export function defaultGuild(s: GuildSession): GuildInfo | null {
  const wanted = Number(store()?.getItem(KEYS.wclGuild)) || null;
  return s.guilds.find((g) => g.id === wanted) ?? s.guilds[0] ?? null;
}
