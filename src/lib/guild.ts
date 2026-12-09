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
import type { LogReport, Pull } from '../types';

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
    case 'member':
      return t.notMember;
    case 'wcl':
    case 'token':
      return t.needLogin;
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

/** Chamada à API; erro vira `GuildError` com o texto traduzido. */
export async function api<T>(path: string, init: { method?: string; body?: unknown; raw?: ArrayBuffer; headers?: Record<string, string> } = {}): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`${apiBase()}${path}`, {
      method: init.method ?? 'POST',
      headers: { ...(init.raw ? {} : { 'content-type': 'application/json' }), ...init.headers },
      body: init.raw ?? (init.body === undefined ? undefined : JSON.stringify(init.body)),
    });
  } catch {
    throw new GuildError('offline', errorText('offline', {}));
  }
  if (r.ok) return (await r.json()) as T;
  const b = (await r.json().catch(() => null)) as ({ error?: string } & Record<string, unknown>) | null;
  // limite grátis do Cloudflare (erro 1027) chega como 429 ou 503 sem o nosso JSON
  const code = b?.error ?? (r.status === 429 || r.status === 503 ? 'limit' : 'server');
  throw new GuildError(code, errorText(code, b ?? {}), b ?? {});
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

/**
 * Números com casas demais: 2 casas (abaixo de 1, 3 algarismos). Contas como `21.902677536010742`
 * são dezenas de milhares numa noite; arredondar deixa a análise ~7% menor no site.
 */
export const roundNumbers = (_key: string, v: unknown) =>
  typeof v === 'number' && Number.isFinite(v) && !Number.isInteger(v) ? (Math.abs(v) >= 1 ? Math.round(v * 100) / 100 : Number(v.toPrecision(3))) : v;

/** O que o replay repete da análise da noite (mesmos campos e itens, só relidos sozinhos): não vai ao site. */
const IN_REPORT = ['players', 'deaths', 'mechanics', 'enemySpells', 'enemyHits'] as const;

/** O replay como vai para o site: só o que a análise da noite não tem (`fight`, as posições completas…). */
export function replayPart(fight: Pull): Partial<Pull> {
  const out: Partial<Pull> = { ...fight };
  for (const k of IN_REPORT) delete out[k];
  return out;
}

/** O replay de volta, no site: o pull da análise com a parte do replay por cima (as publicações antigas vêm inteiras). */
export const withReplay = (pull: Pull, part: Partial<Pull>): Pull => ({ ...pull, ...part });

async function gzip(text: string): Promise<ArrayBuffer> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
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

/** O conflito já visível na lista da guilda (antes de publicar): outra pessoa, o mesmo dia e um boss em comum, ou o mesmo id. */
export function findConflict(nights: PublishedNight[], user: number, entry: HistoryEntry, report: LogReport): Conflict | null {
  const day = raidDay(entry.raidStartMs);
  const bosses = nightBosses(report);
  const n = nights.find(
    (x) => x.publisherId !== user && (x.id === entry.id || (!!day && x.raidDay === day && (x.bosses ?? []).some((b) => bosses.includes(b)))),
  );
  return n ? { night: n.id, by: n.publishedBy, pulls: n.pulls, kills: n.kills, bestHp: n.bestHp, bestPhase: n.bestPhase ?? null, publishedAt: n.publishedAt } : null;
}

export type PublishStep = { stage: 'replays'; done: number; total: number } | { stage: 'upload'; sent: number; total: number };

export interface PublishResult {
  key: string;
  failedReplays: number;
  /** replays que ficaram no site (os enviados e os mantidos) */
  onSite: string[];
}

export interface PublishOptions {
  /** replays já no site: não são relidos nem enviados de novo (o envio por pull do ao vivo) */
  published?: string[];
  /** a noite de outra pessoa que esta substitui (a escolha do conflito) */
  replace?: string;
}

/** Publica a noite do histórico: análise, versão da Evolução e o replay completo de cada pull. */
export async function publishNight(entry: HistoryEntry, guild: GuildInfo, onStep: (s: PublishStep) => void, opts: PublishOptions = {}): Promise<PublishResult> {
  const session = await ensureSession();
  const full = await historyLoad(entry.id);
  const report = publicReport(full);
  const already = new Set(opts.published ?? []);
  const key = { raidDay: raidDay(entry.raidStartMs), bosses: nightBosses(full), replace: opts.replace };
  const h = authHeader(session);
  const base = `/api/g/${guild.id}`;
  // o conflito com a versão de outra pessoa sai antes de reler os replays (sem gravar nada)
  await api(`${base}/begin`, { body: { night: entry.id, size: 1, ...key }, headers: h });

  // o replay completo é relido do log (ou do WCL) no PC de quem publica: o visitante não tem o log
  const pulls = full.pulls.filter((p) => p.logFile && p.logOffset != null && !already.has(pullName(p.logFile, p.logOffset)));
  const replays: { name: string; bytes: ArrayBuffer }[] = [];
  const failed: string[] = [];
  onStep({ stage: 'replays', done: 0, total: pulls.length });
  for (const [i, p] of pulls.entries()) {
    try {
      const fight = await loadFight(p);
      replays.push({ name: pullName(p.logFile!, p.logOffset!), bytes: await gzip(JSON.stringify(replayPart(fight), roundNumbers)) });
    } catch {
      // sem o log (ou sem o WCL) neste PC: a versão já publicada deste replay continua
      failed.push(pullName(p.logFile!, p.logOffset!));
    }
    onStep({ stage: 'replays', done: i + 1, total: pulls.length });
  }

  const files: { part: string; bytes: ArrayBuffer }[] = [
    // a versão da Evolução não vai mais: o site a calcula da análise (docs/designs/guild-share.md)
    { part: 'report', bytes: await gzip(JSON.stringify(report, roundNumbers)) },
    ...replays.map((r) => ({ part: `p/${r.name}`, bytes: r.bytes })),
  ];
  const total = files.reduce((s, f) => s + f.bytes.byteLength, 0);
  await api(`${base}/begin`, { body: { night: entry.id, size: total, ...key }, headers: h });

  let sent = 0;
  onStep({ stage: 'upload', sent, total });
  const queue = [...files];
  const worker = async () => {
    for (let f = queue.shift(); f; f = queue.shift()) {
      await api(`${base}/blob?night=${entry.id}&part=${encodeURIComponent(f.part)}`, { method: 'PUT', raw: f.bytes, headers: h });
      sent += f.bytes.byteLength;
      onStep({ stage: 'upload', sent, total });
    }
  };
  await Promise.all([worker(), worker(), worker()]);

  const { logPath, ...rest } = entry;
  const res = await api<{ key: string }>(`${base}/commit`, {
    body: {
      night: entry.id,
      entry: { ...rest, logPath: publicPath(logPath) },
      pulls: replays.map((r) => r.name),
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
  publishedBy: string;
  publishedAt: number;
  publisherId: number;
}
export interface GuildStatus {
  guild: { id: number; name: string; serverName: string; region: string } | null;
  key: string | null;
  admin: boolean;
  user: number;
  used: number;
  quota: number;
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

/** A guilda padrão de quem publica: a escolhida no WCL (`wcl-guild`), senão a primeira. */
export function defaultGuild(s: GuildSession): GuildInfo | null {
  const wanted = Number(store()?.getItem(KEYS.wclGuild)) || null;
  return s.guilds.find((g) => g.id === wanted) ?? s.guilds[0] ?? null;
}
