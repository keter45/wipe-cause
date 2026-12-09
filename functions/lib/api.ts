// API das análises da guilda (docs/designs/guild-share.md), rodando como Pages Function no
// Cloudflare. Quem publica abre uma sessão com o token do Warcraft Logs; quem só vê usa a chave do
// link da guilda ou a sessão de membro. Os arquivos sobem já em gzip e saem do jeito que estão: a
// função não abre o JSON das análises (o plano grátis dá 10 ms de CPU por requisição).

import type { Blobs, Db, GuildRow, NightRow } from './stores';

export interface Env {
  DB: Db;
  FILES: Blobs;
  /** segredo da assinatura das sessões e da chave do link (`wrangler pages secret put`) */
  SESSION_SECRET: string;
  /** testes: troca o endereço da API do Warcraft Logs */
  WCL_API?: string;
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
const WCL_USER_API = 'https://www.warcraftlogs.com/api/v2/user';

// ---------------------------------------------------------------- respostas

const CORS = {
  // tokens vão no cabeçalho, nunca em cookie: liberar a origem não expõe credencial de ninguém
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type, x-wipe-guild, x-wipe-guild-key',
  'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'access-control-max-age': '86400',
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...CORS } });
/** Erro com um código que a tela traduz (`code`) e uma mensagem para o log. */
const fail = (status: number, code: string, detail?: unknown) => json({ error: code, ...(detail && typeof detail === 'object' ? detail : {}) }, status);

/** Arquivo gzip guardado: sai como está, e o navegador descomprime. */
function gzipped(body: ReadableStream | ArrayBuffer, cache: string) {
  const init: ResponseInit & { encodeBody?: string } = {
    headers: { 'content-type': 'application/json', 'content-encoding': 'gzip', 'cache-control': cache, ...CORS },
    // sem isto o Worker comprimiria de novo o que já está em gzip
    encodeBody: 'manual',
  };
  return new Response(body, init);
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

async function access(req: Request, env: Env, guild: number): Promise<Access | null> {
  const session = await readSession(env.SESSION_SECRET, bearer(req));
  const rank = session?.g[String(guild)];
  if (rank && MEMBER.includes(rank)) return { guild, session, member: true, admin: ADMIN.includes(rank) };
  const key = req.headers.get('x-wipe-guild-key');
  if (key) {
    const row = await env.DB.guild(guild);
    if (row?.salt && same(key, await guildKey(env.SESSION_SECRET, guild, row.salt))) return { guild, session, member: false, admin: false };
  }
  return null;
}

// ---------------------------------------------------------------- caminhos dos arquivos

const NIGHT_ID = /^[0-9a-z]{1,32}$/;
const PULL_NAME = /^[0-9a-z]{1,32}-\d{1,12}$/;
const nightPrefix = (guild: number, night: string) => `g/${guild}/n/${night}/`;
const blobKey = (guild: number, night: string, part: string) => `${nightPrefix(guild, night)}${part}.json.gz`;

/** `report`, `trend` ou `p/<arquivo>-<offset>`: o resto é recusado. */
const validPart = (part: string) => part === 'report' || part === 'trend' || (part.startsWith('p/') && PULL_NAME.test(part.slice(2)));

// ---------------------------------------------------------------- rotas

async function body<T>(req: Request): Promise<T | null> {
  try {
    return (await req.json()) as T;
  } catch {
    return null;
  }
}

function entryOut(n: NightRow) {
  const entry = JSON.parse(n.entry) as Record<string, unknown>;
  // a lista da tela: sem o log no PC de quem vê, e sem fixar (é só para ver)
  return { ...entry, id: n.night_id, pinned: false, logExists: false, size: n.size, publishedBy: n.publisher_name, publishedAt: n.published_at };
}

/** `POST /api/invoke`: os comandos de leitura do modo "Só para ver" da guilda. */
async function invoke(req: Request, env: Env): Promise<Response> {
  const guild = Number(req.headers.get('x-wipe-guild'));
  if (!Number.isSafeInteger(guild) || guild <= 0) return fail(400, 'guild');
  const a = await access(req, env, guild);
  if (!a) return fail(403, 'key');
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
      return json((await env.DB.nights(guild)).map(entryOut));
    case 'share_prefs_get': {
      const g = await env.DB.guild(guild);
      return json(g?.prefs ? JSON.parse(g.prefs) : null);
    }
    case 'history_load':
    case 'guild_trend':
    case 'fight_replay': {
      if (!NIGHT_ID.test(night)) return fail(400, 'night');
      const part = cmd === 'history_load' ? 'report' : cmd === 'guild_trend' ? 'trend' : `p/${String(args.pull ?? '')}`;
      if (!validPart(part)) return fail(400, 'pull');
      const obj = await env.FILES.get(blobKey(guild, night, part));
      if (!obj) return fail(404, cmd === 'fight_replay' ? 'no_replay' : 'gone');
      // o arquivo muda quando alguém republica: o navegador pergunta de novo a cada vez
      return gzipped(obj, 'private, no-cache');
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

interface CommitBody {
  night: string;
  entry: Record<string, unknown>;
  pulls: string[];
  /** replays que não puderam ser gerados desta vez: a versão publicada antes fica */
  keep?: string[];
  size: number;
  prefs?: Record<string, string> | null;
  guild: { name: string; serverName: string; region: string };
  /** dia da raide (`AAAA-MM-DD`) e bosses (`encontro:dificuldade`): acham a mesma noite de outra pessoa */
  raidDay?: string;
  bosses?: string[];
  /** a noite de outra pessoa que esta substitui (a escolha do conflito) */
  replace?: string;
}

interface NightKey {
  night: string;
  raidDay?: string;
  bosses?: string[];
  replace?: string;
}

const RAID_DAY = /^\d{4}-\d{2}-\d{2}$/;
const BOSS = /^\d{1,9}:\d{1,4}$/;
const validKey = (b: NightKey) =>
  (b.raidDay == null || RAID_DAY.test(b.raidDay)) &&
  (b.bosses == null || (Array.isArray(b.bosses) && b.bosses.length <= 50 && b.bosses.every((x) => BOSS.test(x)))) &&
  (b.replace == null || NIGHT_ID.test(b.replace));

/** Mesmo dia de raide com um boss em comum na mesma dificuldade (docs/designs/guild-live-publish.md). */
function sameRaid(n: NightRow, raidDay?: string, bosses?: string[]) {
  if (!raidDay || !bosses?.length) return false;
  const e = JSON.parse(n.entry) as { raidDay?: string; bosses?: string[] };
  return e.raidDay === raidDay && Array.isArray(e.bosses) && e.bosses.some((x) => bosses.includes(x));
}

/** A mesma noite publicada por outra pessoa (o conflito), e as da mesma pessoa com outro id. */
function overlaps(nights: NightRow[], user: number, b: NightKey) {
  const other = nights.find((n) => n.publisher_id !== user && (n.night_id === b.night || sameRaid(n, b.raidDay, b.bosses))) ?? null;
  const mine = nights.filter((n) => n.publisher_id === user && n.night_id !== b.night && sameRaid(n, b.raidDay, b.bosses));
  return { other, mine };
}

function conflictOut(n: NightRow) {
  const e = JSON.parse(n.entry) as Record<string, unknown>;
  return { night: n.night_id, by: n.publisher_name, pulls: e.pulls ?? null, kills: e.kills ?? null, bestHp: e.bestHp ?? null, bestPhase: e.bestPhase ?? null, publishedAt: n.published_at };
}

async function dropNight(env: Env, guild: number, row: NightRow) {
  const pulls = JSON.parse(row.pulls) as string[];
  const night = row.night_id;
  await env.FILES.delete([blobKey(guild, night, 'report'), blobKey(guild, night, 'trend'), ...pulls.map((p) => blobKey(guild, night, `p/${p}`))]);
  await env.DB.deleteNight(guild, night);
}

async function quotaLeft(env: Env, guild: number, night: string) {
  const quota = Number(env.GUILD_QUOTA_BYTES) || DEFAULT_QUOTA;
  const used = (await env.DB.nights(guild)).filter((n) => n.night_id !== night).reduce((s, n) => s + n.size, 0);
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
    const nights = await env.DB.nights(guild);
    const { quota, used } = await quotaLeft(env, guild, '');
    return json({
      guild: g ? { id: g.id, name: g.name, serverName: g.server, region: g.region } : null,
      key: g?.salt ? await guildKey(env.SESSION_SECRET, guild, g.salt) : null,
      admin: a.admin,
      user: s.u,
      used,
      quota,
      nights: nights.map((n) => ({ ...entryOut(n), publisherId: n.publisher_id })),
    });
  }

  if (what === 'begin' && req.method === 'POST') {
    const b = await body<NightKey & { size: number }>(req);
    if (!b || !NIGHT_ID.test(b.night) || !(b.size > 0) || !validKey(b)) return fail(400, 'night');
    const { other } = overlaps(await env.DB.nights(guild), s.u, b);
    if (other && b.replace !== other.night_id) return fail(409, 'conflict', { conflict: conflictOut(other) });
    const { quota, used } = await quotaLeft(env, guild, b.night);
    if (used + b.size > quota) return fail(409, 'quota', { used, quota });
    return json({ ok: true, used, quota });
  }

  if (what === 'blob' && req.method === 'PUT') {
    const url = new URL(req.url);
    const n = url.searchParams.get('night') ?? '';
    const part = url.searchParams.get('part') ?? '';
    if (!NIGHT_ID.test(n) || !validPart(part)) return fail(400, 'part');
    const len = Number(req.headers.get('content-length'));
    if (!(len > 0) || len > MAX_BLOB) return fail(413, 'size');
    const bytes = await req.arrayBuffer();
    if (bytes.byteLength > MAX_BLOB) return fail(413, 'size');
    await env.FILES.put(blobKey(guild, n, part), bytes);
    return json({ ok: true });
  }

  if (what === 'commit' && req.method === 'POST') {
    const b = await body<CommitBody>(req);
    const keep = b?.keep ?? [];
    if (!b || !NIGHT_ID.test(b.night) || !Array.isArray(b.pulls) || !b.pulls.every((p) => PULL_NAME.test(p)) || !Array.isArray(keep) || !b.guild?.name || !validKey(b)) return fail(400, 'commit');
    const { other, mine } = overlaps(await env.DB.nights(guild), s.u, b);
    if (other && b.replace !== other.night_id) return fail(409, 'conflict', { conflict: conflictOut(other) });
    if ((await env.FILES.head(blobKey(guild, b.night, 'report'))) == null) return fail(400, 'no_report');
    const { quota, used } = await quotaLeft(env, guild, b.night);
    if (used + b.size > quota) return fail(409, 'quota', { used, quota });
    const old = await env.DB.guild(guild);
    const row: GuildRow = {
      id: guild,
      name: b.guild.name,
      server: b.guild.serverName,
      region: b.guild.region,
      salt: old?.salt ?? newSalt(),
      prefs: b.prefs ? JSON.stringify(b.prefs) : (old?.prefs ?? null),
    };
    await env.DB.putGuild(row);
    // a escolha do conflito: sai a versão da outra pessoa (com outro id; com o mesmo, é sobrescrita),
    // e as noites da mesma pessoa no mesmo dia viram esta
    if (other && other.night_id !== b.night) await dropNight(env, guild, other);
    for (const n of mine) await dropNight(env, guild, n);
    // replays de uma publicação anterior da mesma noite que não vieram desta vez
    const before = (await env.DB.nights(guild)).find((n) => n.night_id === b.night);
    // (os que não puderam ser gerados desta vez, em `keep`, ficam com a versão anterior; da versão
    // de outra pessoa que esta substitui, nada fica)
    const prev = before ? (JSON.parse(before.pulls) as string[]) : [];
    const kept = before?.publisher_id === s.u ? prev.filter((p) => keep.includes(p) && !b.pulls.includes(p)) : [];
    const stale = prev.filter((p) => !b.pulls.includes(p) && !kept.includes(p));
    let keptSize = 0;
    for (const p of kept) keptSize += (await env.FILES.head(blobKey(guild, b.night, `p/${p}`))) ?? 0;
    const gone = stale.map((p) => blobKey(guild, b.night, `p/${p}`));
    // a versão da Evolução não é mais enviada (o site a calcula da análise): sai a de antes
    const trend = blobKey(guild, b.night, 'trend');
    if ((await env.FILES.head(trend)) != null) gone.push(trend);
    if (gone.length) await env.FILES.delete(gone);
    await env.DB.putNight({
      guild_id: guild,
      night_id: b.night,
      entry: JSON.stringify({ ...b.entry, raidDay: b.raidDay ?? null, bosses: b.bosses ?? [] }),
      pulls: JSON.stringify([...b.pulls, ...kept]),
      size: Math.round(b.size) + keptSize,
      publisher_id: s.u,
      publisher_name: s.n,
      published_at: Date.now(),
    });
    return json({ ok: true, key: await guildKey(env.SESSION_SECRET, guild, row.salt!) });
  }

  if (what === 'n' && night && req.method === 'DELETE') {
    const row = (await env.DB.nights(guild)).find((n) => n.night_id === night);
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
    await env.DB.putGuild({ ...old, salt });
    return json({ key: await guildKey(env.SESSION_SECRET, guild, salt) });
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
    return fail(500, 'server');
  }
}
