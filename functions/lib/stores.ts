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

/** Um envio em andamento: a noite é de quem começou até o `commit` (ou vencer), e os arquivos são conhecidos. */
export interface UploadRow {
  guild_id: number;
  night_id: string;
  user_id: number;
  user_name: string;
  started_at: number;
  /** os arquivos que vão subir, em JSON */
  parts: string;
}

/** Nome e reino da guilda, com o que só vale se ainda não houver (`salt`) ou se vier (`prefs`). */
export interface GuildInfoRow {
  id: number;
  name: string;
  server: string;
  region: string;
  salt: string;
  prefs?: string | null;
}

export interface Db {
  guild(id: number): Promise<GuildRow | null>;
  /**
   * Cria a guilda ou atualiza nome, reino e escolhas de tela. Nunca troca o sal que já existe: um
   * envio não pode desfazer o link novo de um oficial. Devolve a linha como ficou.
   */
  saveGuild(g: GuildInfoRow): Promise<GuildRow>;
  setSalt(guild: number, salt: string): Promise<void>;
  setWcrCloud(guild: number, wcrCloud: string | null): Promise<void>;
  /** noites da guilda, a raid mais recente primeiro */
  nights(guild: number): Promise<NightRow[]>;
  putNight(row: NightRow): Promise<void>;
  /** anota em `entry.replacing` quem escolheu substituir a noite (sem mexer no resto da linha) */
  allowReplace(guild: number, night: string, who: Replacing): Promise<void>;
  /** anota em `entry.run` a raide de que a noite é uma parte */
  setRun(guild: number, night: string, run: string): Promise<void>;
  deleteNight(guild: number, night: string): Promise<void>;
  uploads(guild: number): Promise<UploadRow[]>;
  /** Reserva a noite para o envio. `false`: outra pessoa está enviando (desde depois de `expired`), sem `force`. */
  reserve(row: UploadRow, expired: number, force: boolean): Promise<boolean>;
  endUpload(guild: number, night: string): Promise<void>;
}

export interface Blobs {
  get(key: string): Promise<ReadableStream | ArrayBuffer | null>;
  /** tamanho em bytes, ou null se não existe */
  head(key: string): Promise<number | null>;
  put(key: string, bytes: ArrayBuffer): Promise<void>;
  delete(keys: string[]): Promise<void>;
}

// ---------------------------------------------------------------- Cloudflare (tipos mínimos)

export interface D1Statement {
  bind(...v: unknown[]): D1Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes: number } }>;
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

const GUILD_BY_ID = 'SELECT id, name, server, region, salt, prefs, wcr_cloud FROM guilds WHERE id = ?';

export function d1(db: D1Database): Db {
  return {
    guild: (id) => db.prepare(GUILD_BY_ID).bind(id).first<GuildRow>(),
    saveGuild: async (g) => {
      await db
        .prepare(
          'INSERT INTO guilds (id, name, server, region, salt, prefs) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, server = excluded.server, region = excluded.region, salt = COALESCE(guilds.salt, excluded.salt), prefs = COALESCE(excluded.prefs, guilds.prefs)',
        )
        .bind(g.id, g.name, g.server, g.region, g.salt, g.prefs ?? null)
        .run();
      return (await db.prepare(GUILD_BY_ID).bind(g.id).first<GuildRow>())!;
    },
    setSalt: async (guild, salt) => {
      await db.prepare('UPDATE guilds SET salt = ? WHERE id = ?').bind(salt, guild).run();
    },
    setWcrCloud: async (guild, wcrCloud) => {
      await db.prepare('UPDATE guilds SET wcr_cloud = ? WHERE id = ?').bind(wcrCloud, guild).run();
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
    setRun: async (guild, night, run) => {
      await db.prepare("UPDATE nights SET entry = json_set(entry, '$.run', ?) WHERE guild_id = ? AND night_id = ?").bind(run, guild, night).run();
    },
    deleteNight: async (guild, night) => {
      await db.prepare('DELETE FROM nights WHERE guild_id = ? AND night_id = ?').bind(guild, night).run();
    },
    uploads: async (guild) => (await db.prepare('SELECT * FROM uploads WHERE guild_id = ? ORDER BY started_at').bind(guild).all<UploadRow>()).results,
    // um comando só: de dois pedidos juntos, um grava e o outro não muda nada
    reserve: async (u, expired, force) => {
      const r = await db
        .prepare(
          'INSERT INTO uploads (guild_id, night_id, user_id, user_name, started_at, parts) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(guild_id, night_id) DO UPDATE SET user_id = excluded.user_id, user_name = excluded.user_name, started_at = excluded.started_at, parts = excluded.parts WHERE uploads.user_id = excluded.user_id OR uploads.started_at < ? OR ? = 1',
        )
        .bind(u.guild_id, u.night_id, u.user_id, u.user_name, u.started_at, u.parts, expired, force ? 1 : 0)
        .run();
      return r.meta.changes > 0;
    },
    endUpload: async (guild, night) => {
      await db.prepare('DELETE FROM uploads WHERE guild_id = ? AND night_id = ?').bind(guild, night).run();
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
  const ups: UploadRow[] = [];
  const start = (n: NightRow) => (JSON.parse(n.entry) as { raidStartMs?: number }).raidStartMs ?? 0;
  return {
    guilds,
    rows,
    guild: async (id) => guilds.get(id) ?? null,
    saveGuild: async (g) => {
      const old = guilds.get(g.id);
      const row: GuildRow = { ...g, salt: old?.salt ?? g.salt, prefs: g.prefs ?? old?.prefs ?? null, wcr_cloud: old?.wcr_cloud ?? null };
      guilds.set(g.id, row);
      return row;
    },
    setSalt: async (guild, salt) => {
      const g = guilds.get(guild);
      if (g) guilds.set(guild, { ...g, salt });
    },
    setWcrCloud: async (guild, wcr_cloud) => {
      const g = guilds.get(guild);
      if (g) guilds.set(guild, { ...g, wcr_cloud });
    },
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
    setRun: async (guild, night, run) => {
      const i = rows.findIndex((r) => r.guild_id === guild && r.night_id === night);
      if (i >= 0) rows[i] = { ...rows[i], entry: JSON.stringify({ ...JSON.parse(rows[i].entry), run }) };
    },
    uploads: async (guild) => ups.filter((u) => u.guild_id === guild).sort((a, b) => a.started_at - b.started_at),
    reserve: async (u, expired, force) => {
      const i = ups.findIndex((x) => x.guild_id === u.guild_id && x.night_id === u.night_id);
      if (i >= 0 && !(ups[i].user_id === u.user_id || ups[i].started_at < expired || force)) return false;
      if (i >= 0) ups[i] = u;
      else ups.push(u);
      return true;
    },
    endUpload: async (guild, night) => {
      const i = ups.findIndex((u) => u.guild_id === guild && u.night_id === night);
      if (i >= 0) ups.splice(i, 1);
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
