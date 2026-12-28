// API das análises da guilda (docs/designs/guild-share.md), rodando como Pages Function no
// Cloudflare. Tanto quem publica quanto quem vê precisa de uma sessão aberta com o Warcraft Logs
// comprovando personagem na guilda. Os arquivos sobem já em gzip/zstd e saem do jeito que estão:
// a função não abre o JSON das análises (o plano grátis dá 10 ms de CPU por requisição).

import { metaOf, relate, runOf, type NightKey } from './raid';
import { holdsSite, turn, validAsk, validProof, type TurnAsk, type TurnProof } from './turn';
import { KV_DELETE_CONCURRENCY, runBounded, type Blobs, type Db, type NightRow, type Replacing, type UploadRow } from './stores';

export interface Env {
  DB: Db;
  FILES: Blobs;
  /** segredo da assinatura das sessões, da chave do link e da criptografia da nuvem WCR */
  SESSION_SECRET: string;
  /** testes: troca o endereço da API do Warcraft Logs */
  WCL_API?: string;
  /** testes: troca o endereço da API de nuvem do Warcraft Recorder */
  WCR_API?: string;
  /** limite por guilda em bytes (padrão 1 GB) */
  GUILD_QUOTA_BYTES?: string;
}

/** Ranks do `Guild.currentUserRank` do WCL. Membro = Recruit ou acima; administrador = Officer ou GM. */
export type Rank = 'NonMember' | 'Applicant' | 'Recruit' | 'Member' | 'Officer' | 'GuildMaster';
const MEMBER: Rank[] = ['Recruit', 'Member', 'Officer', 'GuildMaster'];
const ADMIN: Rank[] = ['Officer', 'GuildMaster'];

export interface Session {
  /** id do usuário no WCL */
  u: number;
  /** nome do usuário no WCL */
  n: string;
  /** guildas de que é membro: id → rank */
  g: Record<string, Rank>;
  /** vale até (ms) */
  e: number;
}

const SESSION_MS = 24 * 3600_000;
const DEFAULT_QUOTA = 1024 ** 3;
/** Maior arquivo aceito: a análise de uma noite de 30 pulls tem uns 6 MB em gzip. */
const MAX_BLOB = 40 * 1024 ** 2;
/** Quanto vale a escolha de substituir a noite de outra pessoa: o tempo de subir uma noite inteira. */
const REPLACE_MS = 2 * 3600_000;
/** Um envio que não terminou nisso foi abandonado: a noite fica livre e os arquivos saem. */
const UPLOAD_MS = 2 * 3600_000;
/** Arquivos abandonados apagados por vez (o KV grátis tem 1.000 exclusões por dia). */
const CLEAN_MAX = 50;
const WCL_USER_API = 'https://www.warcraftlogs.com/api/v2/user';
const WCR_CLOUD_API = 'https://api.warcraftrecorder.com/api';

// ---------------------------------------------------------------- respostas

const CORS = {
  // tokens vão no cabeçalho, nunca em cookie: liberar a origem não expõe credencial de ninguém
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type, if-none-match, x-wipe-guild, x-wipe-guild-key',
  'access-control-expose-headers': 'x-wipe-codec, etag',
  'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'access-control-max-age': '86400',
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...CORS } });
/** Erro com um código que a tela traduz (`code`) e uma mensagem para o log. */
const fail = (status: number, code: string, detail?: unknown) => json({ error: code, ...(detail && typeof detail === 'object' ? detail : {}) }, status);

const isZstdHeader = (b: Uint8Array) => b.length >= 4 && b[0] === 0x28 && b[1] === 0xb5 && b[2] === 0x2f && b[3] === 0xfd;
const isPackHeader = (b: Uint8Array) => b.length >= 4 && b[0] === 0x57 && b[1] === 0x43 && b[2] === 0x4b && b[3] === 0x31;

const normalizeEtag = (tag: string) => tag.trim().replace(/^W\//, '');

/** Comparação fraca de `If-None-Match` (RFC 9110 §13.1.2). */
function etagMatches(header: string | null, etag: string | null): boolean {
  if (!header || !etag) return false;
  const target = normalizeEtag(etag);
  for (const part of header.split(',')) {
    const token = part.trim();
    if (token === '*' || normalizeEtag(token) === target) return true;
  }
  return false;
}

/**
 * Entrega o blob sem abrir o conteúdo: espia os 4 primeiros bytes para distinguir Zstd (`zstd-v1`),
 * pack de replays (`pack-v1`) e gzip (noites antigas), mantendo CPU < 0,1 ms no Worker.
 */
async function serveBlob(body: ReadableStream | ArrayBuffer, cache: string, etag?: string | null): Promise<Response> {
  let codec: 'zstd-v1' | 'pack-v1' | null = null;
  let out: ReadableStream | ArrayBuffer = body;
  const detect = (probe: Uint8Array) => (isZstdHeader(probe) ? 'zstd-v1' : isPackHeader(probe) ? 'pack-v1' : null);
  if (body instanceof ArrayBuffer) {
    codec = detect(new Uint8Array(body, 0, Math.min(4, body.byteLength)));
  } else {
    const reader = body.getReader();
    const head: Uint8Array[] = [];
    let got = 0;
    while (got < 4) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
        head.push(chunk);
        got += chunk.byteLength;
      }
    }
    const probe = new Uint8Array(Math.min(4, got));
    let off = 0;
    for (const c of head) {
      const take = Math.min(c.byteLength, probe.byteLength - off);
      probe.set(c.subarray(0, take), off);
      off += take;
      if (off >= probe.byteLength) break;
    }
    codec = detect(probe);
    let idx = 0;
    out = new ReadableStream<Uint8Array>({
      async pull(ctrl) {
        if (idx < head.length) {
          ctrl.enqueue(head[idx++]);
          return;
        }
        const { value, done } = await reader.read();
        if (done) ctrl.close();
        else if (value) ctrl.enqueue(value instanceof Uint8Array ? value : new Uint8Array(value));
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    });
  }
  const init: ResponseInit & { encodeBody?: string } = {
    headers: codec
      ? { 'content-type': 'application/octet-stream', 'x-wipe-codec': codec, 'cache-control': cache, ...(etag ? { etag } : {}), ...CORS }
      : { 'content-type': 'application/json', 'content-encoding': 'gzip', 'cache-control': cache, ...(etag ? { etag } : {}), ...CORS },
    // sem isto o Worker comprimiria de novo o que já está comprimido
    encodeBody: 'manual',
  };
  return new Response(out, init);
}

// ---------------------------------------------------------------- assinatura

const enc = new TextEncoder();
const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function hmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}

/** Comparação em tempo constante (o tamanho já é público). */
function same(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export async function signSession(secret: string, s: Session): Promise<string> {
  const body = b64url(enc.encode(JSON.stringify(s)));
  return `${body}.${await hmac(secret, `session:${body}`)}`;
}

export async function readSession(secret: string, token: string | null, now = Date.now()): Promise<Session | null> {
  const [body, sig] = (token ?? '').split('.');
  if (!body || !sig || !same(sig, await hmac(secret, `session:${body}`))) return null;
  try {
    const s = JSON.parse(new TextDecoder().decode(fromB64url(body))) as Session;
    return s.e > now ? s : null;
  } catch {
    return null;
  }
}

/** A chave do link: derivada do segredo e do sal da guilda. Trocar o sal invalida o link antigo. */
export async function guildKey(secret: string, guildId: number, salt: string): Promise<string> {
  return (await hmac(secret, `guild-key:${guildId}:${salt}`)).slice(0, 22);
}

const newSalt = () => b64url(crypto.getRandomValues(new Uint8Array(16)));

// ---------------------------------------------------------------- criptografia (nuvem WCR)

interface WcrCloudRecord {
  user: string;
  guild: string;
  passEnc: string;
  updatedBy?: string;
  updatedAt?: number;
}

async function wcrAesKey(secret: string): Promise<CryptoKey> {
  const hash = await crypto.subtle.digest('SHA-256', enc.encode(`wcr-cloud-enc:${secret}`));
  return crypto.subtle.importKey('raw', hash, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function encryptWcrPass(secret: string, guildId: number, pass: string): Promise<string> {
  const key = await wcrAesKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(`wcr-cloud:${guildId}`) }, key, enc.encode(pass));
  return `v1.${b64url(iv)}.${b64url(ct)}`;
}

export async function decryptWcrPass(secret: string, guildId: number, token: string): Promise<string | null> {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return null;
  try {
    const key = await wcrAesKey(secret);
    const iv = fromB64url(parts[1]);
    const ct = fromB64url(parts[2]);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(`wcr-cloud:${guildId}`) }, key, ct);
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}

function parseWcrCloud(raw?: string | null): WcrCloudRecord | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<WcrCloudRecord>;
    return v && typeof v.user === 'string' && v.user && typeof v.guild === 'string' && v.guild && typeof v.passEnc === 'string' && v.passEnc
      ? (v as WcrCloudRecord)
      : null;
  } catch {
    return null;
  }
}

function wcrCloudPublic(raw: string | null | undefined, includeUser: boolean) {
  const rec = parseWcrCloud(raw);
  return {
    configured: !!rec,
    user: rec && includeUser ? rec.user : null,
    guild: rec ? rec.guild : null,
  };
}

function encodeBasic(user: string, pass: string): string {
  const bytes = enc.encode(`${user}:${pass}`);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return `Basic ${btoa(bin)}`;
}

async function wcrFetch(env: Env, path: string, user: string, pass: string): Promise<Response | null> {
  const base = (env.WCR_API ?? WCR_CLOUD_API).replace(/\/+$/, '');
  try {
    return await fetch(`${base}${path}`, {
      method: 'GET',
      headers: { Authorization: encodeBasic(user, pass), Accept: 'application/json' },
    });
  } catch {
    return null;
  }
}

function parseWcrVideo(item: unknown) {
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

// ---------------------------------------------------------------- Warcraft Logs

interface WclGuild {
  id: number;
  name: string;
  server?: { slug?: string; name?: string; region?: { slug?: string } };
  currentUserRank?: Rank;
}

const PROFILE = 'query { userData { currentUser { id name guilds { id name server { slug name region { slug } } currentUserRank } } } }';

async function wclProfile(env: Env, token: string): Promise<{ id: number; name: string; guilds: WclGuild[] } | null> {
  const r = await fetch(env.WCL_API ?? WCL_USER_API, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ query: PROFILE }),
  });
  if (!r.ok) return null;
  const u = ((await r.json()) as { data?: { userData?: { currentUser?: { id: number; name: string; guilds?: WclGuild[] } } } }).data?.userData?.currentUser;
  return u ? { id: u.id, name: u.name, guilds: u.guilds ?? [] } : null;
}

const guildOut = (g: WclGuild) => ({
  id: g.id,
  name: g.name,
  serverSlug: g.server?.slug ?? '',
  serverName: g.server?.name ?? '',
  region: (g.server?.region?.slug ?? '').toUpperCase(),
  rank: g.currentUserRank ?? 'NonMember',
  admin: ADMIN.includes(g.currentUserRank ?? 'NonMember'),
});

// ---------------------------------------------------------------- acesso

interface Access {
  guild: number;
  session: Session | null;
  member: boolean;
  admin: boolean;
}

const bearer = (req: Request) => req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? null;

/**
 * Acesso à guilda: exige sessão válida do Warcraft Logs comprovando que a conta tem personagem
 * nesta guilda (`Recruit`, `Member`, `Officer` ou `GuildMaster`).
 */
async function access(req: Request, env: Env, guild: number): Promise<Access | null> {
  const session = await readSession(env.SESSION_SECRET, bearer(req));
  if (!session) return null;
  const rank = session.g[String(guild)];
  const member = !!rank && MEMBER.includes(rank);
  return { guild, session, member, admin: member && ADMIN.includes(rank!) };
}

// ---------------------------------------------------------------- caminhos dos arquivos

const NIGHT_ID = /^[0-9a-z]{1,32}$/;
const PULL_NAME = /^[0-9a-z]{1,32}-\d{1,12}$/;
const nightPrefix = (guild: number, night: string) => `g/${guild}/n/${night}/`;
const blobKey = (guild: number, night: string, part: string) => `${nightPrefix(guild, night)}${part}.json.gz`;

/** `report`, `replays` (pack WCK1), `trend` ou `p/<arquivo>-<offset>`: o resto é recusado. */
const validPart = (part: string) => part === 'report' || part === 'replays' || part === 'trend' || (part.startsWith('p/') && PULL_NAME.test(part.slice(2)));

// ---------------------------------------------------------------- rotas

async function body<T>(req: Request): Promise<T | null> {
  try {
    return (await req.json()) as T;
  } catch {
    return null;
  }
}

function entryOut(n: NightRow) {
  const { replacing: _, roster: _r, ...entry } = JSON.parse(n.entry) as Record<string, unknown>;
  // a lista da tela: sem o log no PC de quem vê, e sem fixar (é só para ver)
  return { ...entry, id: n.night_id, pinned: false, logExists: false, size: n.size, publishedBy: n.publisher_name, publishedAt: n.published_at };
}

/** As escolhas de tela da guilda e quem as definiu (`_by`, só para quem publica). */
function splitPrefs(raw?: string | null): { prefs: Record<string, string> | null; by: { id: number; name: string; officer: boolean } | null } {
  if (!raw) return { prefs: null, by: null };
  const { _by, ...prefs } = JSON.parse(raw) as Record<string, string> & { _by?: { id: number; name: string; officer: number } };
  return { prefs: prefs as Record<string, string>, by: _by ? { id: _by.id, name: _by.name, officer: !!_by.officer } : null };
}
const packPrefs = (prefs: Record<string, string>, s: Session, officer: boolean) => JSON.stringify({ ...prefs, _by: { id: s.u, name: s.n, officer: officer ? 1 : 0 } });

/** `POST /api/invoke`: os comandos de leitura do modo "Só para ver" da guilda (só membros logados no WCL). */
async function invoke(req: Request, env: Env): Promise<Response> {
  const guild = Number(req.headers.get('x-wipe-guild'));
  if (!Number.isSafeInteger(guild) || guild <= 0) return fail(400, 'guild');
  const a = await access(req, env, guild);
  if (!a?.session) return fail(401, 'login');
  if (!a.member) return fail(403, 'member');
  const b = await body<{ cmd: string; args?: Record<string, unknown> }>(req);
  const args = b?.args ?? {};
  const night = typeof args.id === 'string' ? args.id : typeof args.night === 'string' ? args.night : '';
  const cmd = b?.cmd;
  switch (cmd) {
    case 'guild_info': {
      const g = await env.DB.guild(guild);
      return g ? json({ id: g.id, name: g.name, serverName: g.server, region: g.region }) : fail(404, 'empty');
    }
    case 'history_list':
      return new Response(await env.DB.nightsListJson(guild), { status: 200, headers: { 'content-type': 'application/json', ...CORS } });
    case 'share_prefs_get': {
      const g = await env.DB.guild(guild);
      return json(splitPrefs(g?.prefs).prefs);
    }
    case 'wcr_cloud_get_config': {
      const g = await env.DB.guild(guild);
      return json(wcrCloudPublic(g?.wcr_cloud, false));
    }
    case 'wcr_cloud_videos': {
      const g = await env.DB.guild(guild);
      const rec = parseWcrCloud(g?.wcr_cloud);
      if (!rec) return json([]);
      const pass = await decryptWcrPass(env.SESSION_SECRET, guild, rec.passEnc);
      if (!pass) return json([]);
      const res = await wcrFetch(env, `/guild/${encodeURIComponent(rec.guild)}/video`, rec.user, pass);
      if (!res || !res.ok) return fail(502, 'wcr_upstream', res ? { status: res.status } : undefined);
      const raw = (await res.json().catch(() => [])) as unknown;
      const videos = (Array.isArray(raw) ? raw : []).map(parseWcrVideo).filter((v): v is NonNullable<typeof v> => v !== null);
      videos.sort((a, b) => a.startMs - b.startMs);
      return new Response(JSON.stringify(videos), { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'private, max-age=60', ...CORS } });
    }
    case 'history_load':
    case 'guild_trend':
    case 'fight_replay':
    case 'fight_replays': {
      if (!NIGHT_ID.test(night)) return fail(400, 'night');
      const part = cmd === 'history_load' ? 'report' : cmd === 'guild_trend' ? 'trend' : cmd === 'fight_replays' ? 'replays' : `p/${String(args.pull ?? '')}`;
      if (!validPart(part)) return fail(400, 'pull');
      const key = blobKey(guild, night, part);
      const cache = 'private, no-cache';
      const ifNoneMatch = req.headers.get('if-none-match');
      if (ifNoneMatch && env.FILES.headEtag) {
        const tag = await env.FILES.headEtag(key);
        if (tag && etagMatches(ifNoneMatch, tag)) {
          return new Response(null, { status: 304, headers: { etag: tag, 'cache-control': cache, ...CORS } });
        }
      }
      const fetched = env.FILES.getWithMeta
        ? await env.FILES.getWithMeta(key)
        : (() => env.FILES.get(key).then((b) => (b ? { body: b, etag: null } : null)))();
      const obj = await fetched;
      if (!obj) return fail(404, cmd === 'fight_replay' || cmd === 'fight_replays' ? 'no_replay' : 'gone');
      if (ifNoneMatch && obj.etag && etagMatches(ifNoneMatch, obj.etag)) {
        if (obj.body instanceof ReadableStream) await obj.body.cancel().catch(() => {});
        return new Response(null, { status: 304, headers: { etag: obj.etag, 'cache-control': cache, ...CORS } });
      }
      // o arquivo muda quando alguém republica: o navegador pergunta de novo a cada vez
      return await serveBlob(obj.body, cache, obj.etag);
    }
    default:
      return fail(400, 'cmd');
  }
}

/** `POST /api/session`: troca o token do WCL por uma sessão do site (o token não fica guardado). */
async function session(req: Request, env: Env): Promise<Response> {
  const b = await body<{ token?: string }>(req);
  if (!b?.token) return fail(400, 'token');
  const p = await wclProfile(env, b.token);
  if (!p) return fail(401, 'wcl');
  const guilds = p.guilds.map(guildOut).filter((g) => MEMBER.includes(g.rank));
  const s: Session = { u: p.id, n: p.name, g: Object.fromEntries(guilds.map((g) => [String(g.id), g.rank])), e: Date.now() + SESSION_MS };
  return json({ session: await signSession(env.SESSION_SECRET, s), expires: s.e, user: { id: p.id, name: p.name }, guilds });
}

interface CommitBody extends NightKey {
  entry: Record<string, unknown>;
  pulls: string[];
  /** replays que não puderam ser gerados desta vez: a versão publicada antes fica */
  keep?: string[];
  /** todos os replays desta publicação foram num único pack `replays` (WCK1) */
  packed?: boolean;
  /** manter o pack `replays` já publicado antes (ex.: ao vivo adicionando 1 pull avulso) */
  keepPack?: boolean;
  size: number;
  prefs?: Record<string, string> | null;
  /** envio sozinho do ao vivo: a vez de quem envia (turn.ts) */
  turn?: TurnProof | null;
  guild: { name: string; serverName: string; region: string };
}

const RAID_DAY = /^\d{4}-\d{2}-\d{2}$/;
const BOSS = /^\d{1,9}:\d{1,4}$/;
const PULL_KEY = /^\d{1,9}:\d{1,4}:\d{10,16}$/;
const NAME_HASH = /^[0-9a-f]{8}$/;
const listOf = (v: unknown, max: number, re: RegExp) => v == null || (Array.isArray(v) && v.length <= max && v.every((x) => typeof x === 'string' && re.test(x)));
const validKey = (b: NightKey) =>
  (b.raidDay == null || RAID_DAY.test(b.raidDay)) &&
  listOf(b.bosses, 50, BOSS) &&
  listOf(b.pullKeys, 300, PULL_KEY) &&
  listOf(b.roster, 80, NAME_HASH) &&
  (b.replace == null || NIGHT_ID.test(b.replace));

/** O que a tela mostra do conflito: a noite no site, somadas as partes dela. */
function conflictOut(rows: NightRow[]) {
  const [n] = rows;
  const metas = rows.map(metaOf);
  // partes não repetem pulls; noites de antes das partes podem repetir, e aí vale a maior
  const total = (of: 'pulls' | 'kills') => {
    const v = metas.map((m) => m[of]).filter((x): x is number => x != null);
    return !v.length ? null : metas.every((m) => m.pullKeys?.length) ? v.reduce((a, b) => a + b, 0) : Math.max(...v);
  };
  return {
    night: n.night_id,
    by: [...new Set(rows.map((r) => r.publisher_name))].join(', '),
    pulls: total('pulls'),
    kills: total('kills'),
    bestHp: metas[0].bestHp ?? null,
    bestPhase: metas[0].bestPhase ?? null,
    publishedAt: Math.max(...rows.map((r) => r.published_at)),
  };
}
const conflict = (rows: NightRow[]) => fail(409, 'conflict', { conflict: conflictOut(rows) });

/** Outra pessoa está enviando esta mesma noite agora (o mesmo report do WCL), e ela ainda não está no site. */
const uploading = (u: UploadRow) =>
  fail(409, 'conflict', { conflict: { night: u.night_id, by: u.user_name, pulls: null, kills: null, bestHp: null, bestPhase: null, publishedAt: u.started_at } });
const heldBy = (u: UploadRow | undefined, user: number) => !!u && u.user_id !== user && u.started_at > Date.now() - UPLOAD_MS;

/** Tira um envio que não virou noite, com os arquivos dele (até `max`). Devolve quantos saíram. */
async function dropUpload(env: Env, guild: number, u: UploadRow, row: NightRow | undefined, max: number): Promise<number> {
  // a noite existe: os arquivos são dela, menos os replays que o `commit` não chegou a incluir
  const has = row ? new Set(JSON.parse(row.pulls) as string[]) : null;
  const all = (JSON.parse(u.parts) as string[]).filter((p) => !has || (p.startsWith('p/') && !has.has(p.slice(2))));
  const now = all.slice(0, max);
  if (now.length) await env.FILES.delete(now.map((p) => blobKey(guild, u.night_id, p)));
  if (all.length <= max) await env.DB.endUpload(guild, u.night_id);
  else await env.DB.reserve({ ...u, parts: JSON.stringify(all.slice(max)) }, 0, true);
  return now.length;
}

/** Limpa os envios abandonados da guilda. A limpeza nunca impede quem está publicando. */
async function cleanUploads(env: Env, guild: number, nights: NightRow[], night: string) {
  let left = CLEAN_MAX;
  for (const u of await env.DB.uploads(guild)) {
    if (left <= 0) return;
    if (u.night_id === night || u.started_at > Date.now() - UPLOAD_MS) continue;
    left -= await dropUpload(env, guild, u, nights.find((n) => n.night_id === u.night_id), left).catch(() => left);
  }
}

/** Quem publicou grava na noite; outra pessoa, só depois de escolher substituir (o `begin` anota). */
function mayWrite(n: NightRow, user: number) {
  if (n.publisher_id === user) return true;
  const { replacing } = JSON.parse(n.entry) as { replacing?: Replacing };
  return replacing?.u === user && replacing.until > Date.now();
}

async function dropNight(env: Env, guild: number, row: NightRow) {
  const pulls = JSON.parse(row.pulls) as string[];
  const entry = JSON.parse(row.entry) as { packed?: boolean };
  const night = row.night_id;
  // evita `delete` em chaves que não existem (no KV cada delete conta no limite diário de 1.000 gravações)
  const keys = [blobKey(guild, night, 'report'), ...(entry.packed ? [blobKey(guild, night, 'replays')] : [blobKey(guild, night, 'trend')]), ...pulls.map((p) => blobKey(guild, night, `p/${p}`))];
  await env.FILES.delete(keys);
  await env.DB.deleteNight(guild, night);
}

function quotaOf(env: Env, nights: NightRow[], skipNight: string) {
  const quota = Number(env.GUILD_QUOTA_BYTES) || DEFAULT_QUOTA;
  const used = nights.filter((n) => n.night_id !== skipNight).reduce((s, n) => s + n.size, 0);
  return { quota, used };
}

/** Rotas de quem é da guilda (`/api/g/<guilda>/...`), sempre com a sessão. */
async function guildRoute(req: Request, env: Env, guild: number, rest: string[]): Promise<Response> {
  const a = await access(req, env, guild);
  if (!a?.session || !a.member) return fail(403, 'member');
  const s = a.session;
  const [what, night] = rest;

  if (what === 'status' && req.method === 'POST') {
    const g = await env.DB.guild(guild);
    const { rows: nights, used } = await env.DB.nightsStatus(guild);
    const quota = Number(env.GUILD_QUOTA_BYTES) || DEFAULT_QUOTA;
    return json({
      guild: g ? { id: g.id, name: g.name, serverName: g.server, region: g.region } : null,
      key: g?.salt ? await guildKey(env.SESSION_SECRET, guild, g.salt) : null,
      admin: a.admin,
      user: s.u,
      used,
      quota,
      wcrCloud: wcrCloudPublic(g?.wcr_cloud, a.admin),
      prefsBy: splitPrefs(g?.prefs).by,
      // (a tela de quem publica não usa os pulls de cada noite: a conta das partes é feita aqui)
      nights: nights.map((n) => ({ ...entryOut(n), publisherId: n.publisher_id })),
    });
  }

  if (what === 'turn' && req.method === 'POST') {
    const b = await body<TurnAsk>(req);
    if (!validAsk(b)) return fail(400, 'turn_ask');
    return json(await turn(env.DB, guild, s, b));
  }

  if (what === 'prefs' && req.method === 'POST') {
    if (!a.admin) return fail(403, 'admin');
    const b = await body<{ prefs?: Record<string, string> }>(req);
    if (!b?.prefs || typeof b.prefs !== 'object' || Array.isArray(b.prefs)) return fail(400, 'prefs');
    if (!(await env.DB.guild(guild))) return fail(404, 'empty');
    await env.DB.setPrefs(guild, packPrefs(b.prefs, s, true));
    return json({ ok: true });
  }

  if (what === 'begin' && req.method === 'POST') {
    const asked = await body<NightKey & { size: number; parts?: string[]; turn?: TurnProof | null }>(req);
    const b = asked && { ...asked };
    if (!b || !NIGHT_ID.test(b.night) || !(b.size > 0) || !validKey(b) || !validProof(b.turn) || (b.parts != null && !(Array.isArray(b.parts) && b.parts.length <= 300 && b.parts.every((p) => typeof p === 'string' && validPart(p))))) return fail(400, 'night');
    if (b.turn && !(await holdsSite(env.DB, guild, s.u, b.turn))) return fail(409, 'turn');
    const nights = await env.DB.nights(guild);
    // o mesmo report do WCL dá o mesmo id a duas pessoas: a parte de quem continua ganha um id próprio
    if (b.turn && (nights.some((n) => n.night_id === b.night && n.publisher_id !== s.u) || heldBy((await env.DB.upload(guild, b.night)) ?? undefined, s.u)))
      b.night = `${b.night.slice(0, 22)}p${s.u.toString(36)}`.slice(0, 32);
    const { conflicts, covered, behind } = relate(nights, s.u, b, !!b.turn);
    if (conflicts.length && !conflicts.some((n) => n.night_id === b.replace)) return conflict(conflicts);
    const { quota, used } = quotaOf(env, nights, b.night);
    if (used + b.size > quota) return fail(409, 'quota', { used, quota });
    // `size` 1 é só a pergunta (antes de reler os replays): não reserva nem limpa nada
    if (b.size > 1) {
      const row: UploadRow = { guild_id: guild, night_id: b.night, user_id: s.u, user_name: s.n, started_at: Date.now(), parts: JSON.stringify(b.parts ?? ['report']) };
      if (!(await env.DB.reserve(row, Date.now() - UPLOAD_MS, b.replace === b.night))) {
        const held = await env.DB.upload(guild, b.night);
        if (held) return uploading(held);
      }
      await cleanUploads(env, guild, nights, b.night).catch(() => {});
    }
    // mesmo id (o mesmo report do WCL): os arquivos vão por cima dos da outra pessoa
    if (conflicts.some((n) => n.night_id === b.night)) await env.DB.allowReplace(guild, b.night, { u: s.u, until: Date.now() + REPLACE_MS });
    return json({ ok: true, night: b.night, used, quota, covered, behind, exists: nights.some((n) => n.night_id === b.night && n.publisher_id === s.u) });
  }

  if (what === 'blob' && req.method === 'PUT') {
    const url = new URL(req.url);
    const n = url.searchParams.get('night') ?? '';
    const part = url.searchParams.get('part') ?? '';
    if (!NIGHT_ID.test(n) || !validPart(part)) return fail(400, 'part');
    const len = Number(req.headers.get('content-length'));
    if (!(len > 0) || len > MAX_BLOB) return fail(413, 'size');
    const { night: row, upload: held, used } = await env.DB.blobCheck(guild, n);
    if (row && !mayWrite(row, s.u)) return conflict([row]);
    if (held && heldBy(held, s.u)) return uploading(held);
    const quota = Number(env.GUILD_QUOTA_BYTES) || DEFAULT_QUOTA;
    if (used + len > quota) return fail(409, 'quota', { used, quota });
    const bytes = await req.arrayBuffer();
    if (bytes.byteLength > MAX_BLOB) return fail(413, 'size');
    await env.FILES.put(blobKey(guild, n, part), bytes);
    return json({ ok: true });
  }

  if (what === 'commit' && req.method === 'POST') {
    const b = await body<CommitBody>(req);
    const keep = b?.keep ?? [];
    if (!b || !NIGHT_ID.test(b.night) || !Array.isArray(b.pulls) || !b.pulls.every((p) => PULL_NAME.test(p)) || !Array.isArray(keep) || !b.guild?.name || !validKey(b) || !validProof(b.turn)) return fail(400, 'commit');
    const nights = await env.DB.nights(guild);
    const upload = (await env.DB.upload(guild, b.night)) ?? undefined;
    if (upload && heldBy(upload, s.u)) return uploading(upload);
    /**
     * Outro app assumiu no meio do envio: nada é gravado, e os arquivos que subiram saem. Se foi outro PC da
     * mesma conta, a reserva pode já ser a dele: fica, e a limpeza das vencidas cuida do que sobrar.
     */
    const lostTurn = async () => {
      const now = b.turn ? await env.DB.turn(guild, 'site', b.turn.day, b.turn.slot) : null;
      if (upload && now?.user_id !== s.u) await dropUpload(env, guild, upload, nights.find((n) => n.night_id === b.night), CLEAN_MAX).catch(() => {});
      return fail(409, 'turn');
    };
    if (b.turn && !(await holdsSite(env.DB, guild, s.u, b.turn))) return lostTurn();
    const start = Number(b.entry?.raidStartMs) || null;
    const { conflicts, drop, parts, behind } = relate(nights, s.u, { ...b, startMs: start }, !!b.turn);
    // a mesma noite com menos pulls do que o site tem: gravar apagaria os que faltam, com os replays
    if (behind) {
      if (upload) await dropUpload(env, guild, upload, nights.find((n) => n.night_id === b.night), CLEAN_MAX).catch(() => {});
      return fail(409, 'behind');
    }
    // quem escolheu substituir viu as versões de então: outra que chegou no meio do envio é conflito novo
    const unseen = conflicts.filter((n) => n.night_id !== b.replace && upload && n.published_at > upload.started_at);
    if (unseen.length || (conflicts.length && !conflicts.some((n) => n.night_id === b.replace))) {
      // a recusa é o fim deste envio: os arquivos que já subiram saem agora
      if (upload) await dropUpload(env, guild, upload, nights.find((n) => n.night_id === b.night), CLEAN_MAX).catch(() => {});
      return conflict(unseen.length ? unseen : conflicts);
    }
    // o tamanho é o dos arquivos que chegaram, não o que o app diz: é ele que conta no limite da guilda
    const listed = env.FILES.listSizes ? await env.FILES.listSizes(nightPrefix(guild, b.night)) : null;
    const sizeOf = async (part: string, checkMissing = false) => {
      const key = blobKey(guild, b.night, part);
      if (listed) {
        if (!listed.has(key)) return checkMissing ? env.FILES.head(key, true) : null;
        const cached = listed.get(key);
        if (cached != null) return cached;
      }
      return env.FILES.head(key);
    };
    const reportSize = await sizeOf('report', true);
    if (reportSize == null) return fail(400, 'no_report');
    const packSize = b.packed ? await sizeOf('replays', true) : 0;
    if (packSize == null) return fail(400, 'no_replay');
    let size = reportSize + packSize;
    let missing = false;
    await runBounded(b.pulls, KV_DELETE_CONCURRENCY, async (p) => {
      const one = await sizeOf(`p/${p}`);
      size += one ?? 0;
      missing ||= one == null;
    });
    // o KV pode demorar a mostrar um replay recém-gravado: aí vale o maior dos dois tamanhos
    if (missing) size = Math.max(size, Math.round(Number(b.size)) || 0);
    const { quota, used } = quotaOf(env, nights, b.night);
    if (used + size > quota) return fail(409, 'quota', { used, quota });
    // só o sal que ainda não existe é criado: um link que um oficial trocou neste meio-tempo fica trocado
    const row = await env.DB.saveGuild({
      id: guild,
      name: b.guild.name,
      server: b.guild.serverName,
      region: b.guild.region,
      salt: newSalt(),
      prefs: b.prefs ? packPrefs(b.prefs, s, a.admin) : null,
      officer: a.admin,
    });
    // replays de uma publicação anterior da mesma noite que não vieram desta vez
    const before = nights.find((n) => n.night_id === b.night);
    const beforeEntry = before ? (JSON.parse(before.entry) as { packed?: boolean }) : null;
    // (os que não puderam ser gerados desta vez, em `keep`, ficam com a versão anterior; da versão
    // de outra pessoa que esta substitui, nada fica)
    const prev = before ? (JSON.parse(before.pulls) as string[]) : [];
    const samePublisher = before?.publisher_id === s.u;
    const kept = samePublisher ? prev.filter((p) => keep.includes(p) && !b.pulls.includes(p)) : [];
    const stale = prev.filter((p) => !b.pulls.includes(p) && !kept.includes(p));
    const keepOldPack = !b.packed && !!b.keepPack && samePublisher && !!beforeEntry?.packed;
    const hasPack = !!b.packed || keepOldPack;
    let keptSize = 0;
    await runBounded(kept, KV_DELETE_CONCURRENCY, async (p) => {
      const one = await sizeOf(`p/${p}`);
      keptSize += one ?? 0;
    });
    if (keepOldPack) keptSize += (await sizeOf('replays', true)) ?? 0;
    const gone = stale.map((p) => blobKey(guild, b.night, `p/${p}`));
    if (beforeEntry?.packed && !hasPack) gone.push(blobKey(guild, b.night, 'replays'));
    // a versão da Evolução não é mais enviada (o site a calcula da análise): sai a de antes (só confere se a noite já existia sem pack)
    if (before && !beforeEntry?.packed) {
      const trend = blobKey(guild, b.night, 'trend');
      const hasTrend = listed ? listed.has(trend) : (await env.FILES.head(trend)) != null;
      if (hasTrend) gone.push(trend);
    }
    const { replacing: _, run: _r, ...entry } = b.entry;
    // as partes da mesma raide têm o mesmo `run`: o da noite que já estava, senão o da parte mais antiga
    const first = [...parts].sort((x, y) => (metaOf(x).raidStartMs ?? 0) - (metaOf(y).raidStartMs ?? 0))[0];
    // (ou o da versão que sai, para os links dela continuarem abrindo)
    const from = samePublisher ? before : (first ?? drop[0] ?? conflicts.find((n) => n.night_id !== b.night));
    const run = from ? runOf(from) : b.night;
    const nextEntry: Record<string, unknown> = { ...entry, raidDay: b.raidDay ?? null, bosses: b.bosses ?? [], run };
    if (b.pullKeys?.length) nextEntry.pullKeys = b.pullKeys;
    if (b.roster?.length) nextEntry.roster = b.roster;
    if (hasPack) nextEntry.packed = true;
    else delete nextEntry.packed;
    const saved: NightRow = {
      guild_id: guild,
      night_id: b.night,
      entry: JSON.stringify(nextEntry),
      pulls: JSON.stringify([...b.pulls, ...kept]),
      size: size + keptSize,
      publisher_id: s.u,
      publisher_name: s.n,
      published_at: Date.now(),
    };
    if (!(await env.DB.putNight(saved, b.turn ?? undefined))) return lostTurn();
    // só depois de a noite nova estar gravada: saem os replays velhos, a versão da outra pessoa (a escolha do conflito) e as
    // da mesma pessoa que a nova cobre por inteiro
    if (gone.length) await env.FILES.delete(gone);
    for (const n of [...conflicts, ...drop]) if (n.night_id !== b.night) await dropNight(env, guild, n);
    for (const n of parts) if (runOf(n) !== run) await env.DB.setRun(guild, n.night_id, run);
    await env.DB.endUpload(guild, b.night);
    return json({ ok: true, key: await guildKey(env.SESSION_SECRET, guild, row.salt!) });
  }

  if (what === 'n' && night && req.method === 'DELETE') {
    const row = await env.DB.night(guild, night);
    if (!row) return fail(404, 'gone');
    if (row.publisher_id !== s.u && !a.admin) return fail(403, 'admin');
    await dropNight(env, guild, row);
    return json({ ok: true });
  }

  if (what === 'key' && req.method === 'POST') {
    if (!a.admin) return fail(403, 'admin');
    const old = await env.DB.guild(guild);
    if (!old) return fail(404, 'empty');
    const salt = newSalt();
    await env.DB.setSalt(guild, salt);
    return json({ key: await guildKey(env.SESSION_SECRET, guild, salt) });
  }

  if (what === 'wcr-cloud' && req.method === 'PUT') {
    if (!a.admin) return fail(403, 'admin');
    const b = await body<{ user?: string; pass?: string; guild?: string; guildInfo?: { name?: string; serverName?: string; region?: string } }>(req);
    const user = (b?.user ?? '').trim();
    const wcrGuild = (b?.guild ?? '').trim();
    const old = await env.DB.guild(guild);

    if (!user) {
      if (old) await env.DB.setWcrCloud(guild, null);
      return json({ ok: true, configured: false, user: null, guild: null, guilds: [] });
    }

    const oldRec = parseWcrCloud(old?.wcr_cloud);
    let pass = b?.pass ?? '';
    if (!pass && oldRec) {
      pass = (await decryptWcrPass(env.SESSION_SECRET, guild, oldRec.passEnc)) ?? '';
    }
    if (!pass) return fail(400, 'wcr_pass_required');

    const res = await wcrFetch(env, '/user/affiliations', user, pass);
    if (!res) return fail(502, 'wcr_upstream');
    if (res.status === 401) return fail(400, 'wcr_auth');
    if (res.status === 403) return fail(403, 'wcr_forbidden');
    if (!res.ok) return fail(502, 'wcr_upstream', { status: res.status });
    const raw = (await res.json().catch(() => [])) as unknown;
    const available = (Array.isArray(raw) ? raw : [])
      .map((item) => (item && typeof item === 'object' ? (item as Record<string, unknown>).guildName : null))
      .filter((name): name is string => typeof name === 'string' && name.length > 0);

    const chosen = !wcrGuild && available.length === 1 ? available[0] : wcrGuild;
    if (!chosen) return json({ ok: false, configured: false, user, guild: null, guilds: available });

    const matched = available.find((g) => g.toLowerCase() === chosen.toLowerCase());
    if (!matched) return fail(400, 'wcr_guild', { chosen, available });

    const passEnc = await encryptWcrPass(env.SESSION_SECRET, guild, pass);
    const wcr_cloud = JSON.stringify({ user, guild: matched, passEnc, updatedBy: s.n, updatedAt: Date.now() } satisfies WcrCloudRecord);
    if (!old) {
      await env.DB.saveGuild({
        id: guild,
        name: b?.guildInfo?.name || `Guild ${guild}`,
        server: b?.guildInfo?.serverName || '',
        region: b?.guildInfo?.region || '',
        salt: newSalt(),
      });
    }
    await env.DB.setWcrCloud(guild, wcr_cloud);
    return json({ ok: true, configured: true, user, guild: matched, guilds: available });
  }

  return fail(404, 'route');
}

/** Entrada da Function: `/api/...`. */
export async function handle(req: Request, env: Env): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (!env.SESSION_SECRET) return fail(500, 'config');
  const parts = new URL(req.url).pathname.split('/').filter(Boolean); // ['api', ...]
  try {
    if (parts[1] === 'invoke' && req.method === 'POST') return await invoke(req, env);
    if (parts[1] === 'session' && req.method === 'POST') return await session(req, env);
    if (parts[1] === 'g') {
      const guild = Number(parts[2]);
      if (!Number.isSafeInteger(guild) || guild <= 0) return fail(400, 'guild');
      return await guildRoute(req, env, guild, parts.slice(3));
    }
    return fail(404, 'route');
  } catch (e) {
    console.error(e);
    const msg = String(e).toLowerCase();
    // limite diário de gravações do KV (1.000/dia): sinaliza como `daily` para o cliente não repetir em loop
    if (msg.includes('limit exceeded') || msg.includes('too many requests')) {
      return fail(429, 'limit', { daily: msg.includes('limit exceeded') });
    }
    return fail(500, 'server');
  }
}
