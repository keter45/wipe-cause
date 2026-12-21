// Onde a API das análises da guilda guarda as coisas: o índice no D1 e os arquivos no R2 (ou no
// KV, se o R2 não estiver ligado: docs/designs/guild-share.md, Open Question 1). Só os métodos que
// a API usa, para os testes trocarem por versões em memória.

export interface GuildRow {
  id: number;
  name: string;
  server: string;
  region: string;
  /** sal da chave do link; trocar invalida o link antigo */
  salt: string | null;
  /** escolhas da tela de quem publicou por último (SHARED_KEYS), em JSON */
  prefs: string | null;
  /** conta da nuvem do Warcraft Recorder da guilda (JSON com senha criptografada em AES-GCM) */
  wcr_cloud?: string | null;
}

export interface NightRow {
  guild_id: number;
  night_id: string;
  /** a entrada do histórico (HistoryEntry), em JSON */
  entry: string;
  /** nomes dos replays publicados (`<arquivo>-<offset>`), em JSON */
  pulls: string;
  size: number;
  publisher_id: number;
  publisher_name: string;
  published_at: number;
}

/** Quem pode gravar por cima da noite de outra pessoa, e até quando (ms). */
export interface Replacing {
  u: number;
  until: number;
}

export interface Db {
  guild(id: number): Promise<GuildRow | null>;
  putGuild(row: GuildRow): Promise<void>;
  /** noites da guilda, a raid mais recente primeiro */
  nights(guild: number): Promise<NightRow[]>;
  putNight(row: NightRow): Promise<void>;
  /** anota em `entry.replacing` quem escolheu substituir a noite (sem mexer no resto da linha) */
  allowReplace(guild: number, night: string, who: Replacing): Promise<void>;
  deleteNight(guild: number, night: string): Promise<void>;
}

export interface Blobs {
  get(key: string): Promise<ReadableStream | ArrayBuffer | null>;
  /** tamanho em bytes, ou null se não existe */
  head(key: string): Promise<number | null>;
  put(key: string, bytes: ArrayBuffer): Promise<void>;
  delete(keys: string[]): Promise<void>;
}

// ---------------------------------------------------------------- Cloudflare (tipos mínimos)

interface D1Statement {
  bind(...v: unknown[]): D1Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}
export interface D1Database {
  prepare(sql: string): D1Statement;
}
export interface R2Bucket {
  get(key: string): Promise<{ body: ReadableStream } | null>;
  head(key: string): Promise<{ size: number } | null>;
  put(key: string, value: ArrayBuffer): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
}
export interface KVNamespace {
  get(key: string, type: 'stream'): Promise<ReadableStream | null>;
  put(key: string, value: ArrayBuffer): Promise<void>;
  delete(key: string): Promise<void>;
}

export function d1(db: D1Database): Db {
  return {
    guild: (id) => db.prepare('SELECT id, name, server, region, salt, prefs, wcr_cloud FROM guilds WHERE id = ?').bind(id).first<GuildRow>(),
    putGuild: async (g) => {
      await db
        .prepare(
          'INSERT INTO guilds (id, name, server, region, salt, prefs, wcr_cloud) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, server = excluded.server, region = excluded.region, salt = excluded.salt, prefs = excluded.prefs, wcr_cloud = excluded.wcr_cloud',
        )
        .bind(g.id, g.name, g.server, g.region, g.salt, g.prefs, g.wcr_cloud ?? null)
        .run();
    },
    nights: async (guild) =>
      (
        await db
          .prepare('SELECT * FROM nights WHERE guild_id = ? ORDER BY json_extract(entry, \'$.raidStartMs\') DESC, published_at DESC')
          .bind(guild)
          .all<NightRow>()
      ).results,
    putNight: async (n) => {
      await db
        .prepare(
          'INSERT INTO nights (guild_id, night_id, entry, pulls, size, publisher_id, publisher_name, published_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(guild_id, night_id) DO UPDATE SET entry = excluded.entry, pulls = excluded.pulls, size = excluded.size, publisher_id = excluded.publisher_id, publisher_name = excluded.publisher_name, published_at = excluded.published_at',
        )
        .bind(n.guild_id, n.night_id, n.entry, n.pulls, n.size, n.publisher_id, n.publisher_name, n.published_at)
        .run();
    },
    allowReplace: async (guild, night, who) => {
      await db.prepare("UPDATE nights SET entry = json_set(entry, '$.replacing', json(?)) WHERE guild_id = ? AND night_id = ?").bind(JSON.stringify(who), guild, night).run();
    },
    deleteNight: async (guild, night) => {
      await db.prepare('DELETE FROM nights WHERE guild_id = ? AND night_id = ?').bind(guild, night).run();
    },
  };
}

export function r2(bucket: R2Bucket): Blobs {
  return {
    get: async (key) => (await bucket.get(key))?.body ?? null,
    head: async (key) => (await bucket.head(key))?.size ?? null,
    put: async (key, bytes) => {
      await bucket.put(key, bytes);
    },
    delete: (keys) => bucket.delete(keys),
  };
}

export function kv(ns: KVNamespace): Blobs {
  return {
    get: (key) => ns.get(key, 'stream'),
    head: async (key) => {
      const s = await ns.get(key, 'stream');
      return s ? (await new Response(s).arrayBuffer()).byteLength : null;
    },
    put: (key, bytes) => ns.put(key, bytes),
    delete: async (keys) => {
      for (const k of keys) await ns.delete(k);
    },
  };
}

// ---------------------------------------------------------------- testes

export function memoryDb(): Db & { guilds: Map<number, GuildRow>; rows: NightRow[] } {
  const guilds = new Map<number, GuildRow>();
  const rows: NightRow[] = [];
  const start = (n: NightRow) => (JSON.parse(n.entry) as { raidStartMs?: number }).raidStartMs ?? 0;
  return {
    guilds,
    rows,
    guild: async (id) => guilds.get(id) ?? null,
    putGuild: async (g) => void guilds.set(g.id, { ...g, wcr_cloud: g.wcr_cloud ?? null }),
    nights: async (guild) => rows.filter((n) => n.guild_id === guild).sort((a, b) => start(b) - start(a) || b.published_at - a.published_at),
    putNight: async (n) => {
      const i = rows.findIndex((r) => r.guild_id === n.guild_id && r.night_id === n.night_id);
      if (i >= 0) rows[i] = n;
      else rows.push(n);
    },
    allowReplace: async (guild, night, who) => {
      const i = rows.findIndex((r) => r.guild_id === guild && r.night_id === night);
      if (i >= 0) rows[i] = { ...rows[i], entry: JSON.stringify({ ...JSON.parse(rows[i].entry), replacing: who }) };
    },
    deleteNight: async (guild, night) => {
      const i = rows.findIndex((r) => r.guild_id === guild && r.night_id === night);
      if (i >= 0) rows.splice(i, 1);
    },
  };
}

export function memoryBlobs(): Blobs & { map: Map<string, ArrayBuffer> } {
  const map = new Map<string, ArrayBuffer>();
  return {
    map,
    get: async (key) => map.get(key) ?? null,
    head: async (key) => map.get(key)?.byteLength ?? null,
    put: async (key, bytes) => void map.set(key, bytes),
    delete: async (keys) => keys.forEach((k) => map.delete(k)),
  };
}
