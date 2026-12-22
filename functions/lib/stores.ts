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

/** A raide na tabela `turns`. */
export interface TurnKey {
  day: string;
  slot: number;
}

/** De quem é a vez de enviar numa raide (turn.ts explica cada campo; o `schema.sql` também). */
export interface TurnRow extends TurnKey {
  guild_id: number;
  job: string;
  roster: string;
  epoch: number;
  user_id: number;
  device: string;
  name: string;
  source: string;
  taken_at: number;
  last_pull: number;
  started_pull: number | null;
  started_at: number | null;
  done_pull: number | null;
  done_at: number | null;
  waiting_pull: number | null;
  waiting_since: number | null;
  missed: string;
  busy: string | null;
  recap_pull: number | null;
  reserves: string;
}

/** A vez conferida junto com a gravação da noite: sem ela, nada é gravado. */
export interface TurnGuard extends TurnKey {
  epoch: number;
  pull: number;
}

/** Nome e reino da guilda, com o que só vale se ainda não houver (`salt`) ou se vier (`prefs`). */
export interface GuildInfoRow {
  id: number;
  name: string;
  server: string;
  region: string;
  salt: string;
  /** com `_by` (quem definiu) dentro */
  prefs?: string | null;
  /** quem publica é oficial: as escolhas dele valem por cima das de um membro */
  officer?: boolean;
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
  /** Com `guard`, só grava se a vez do site ainda for a mesma, e marca o pull como entregue. `false`: não gravou. */
  putNight(row: NightRow, guard?: TurnGuard): Promise<boolean>;
  /** anota em `entry.replacing` quem escolheu substituir a noite (sem mexer no resto da linha) */
  allowReplace(guild: number, night: string, who: Replacing): Promise<void>;
  /** anota em `entry.run` a raide de que a noite é uma parte */
  setRun(guild: number, night: string, run: string): Promise<void>;
  deleteNight(guild: number, night: string): Promise<void>;
  uploads(guild: number): Promise<UploadRow[]>;
  /** Reserva a noite para o envio. `false`: outra pessoa está enviando (desde depois de `expired`), sem `force`. */
  reserve(row: UploadRow, expired: number, force: boolean): Promise<boolean>;
  endUpload(guild: number, night: string): Promise<void>;
  setPrefs(guild: number, prefs: string): Promise<void>;
  turns(guild: number, job: string): Promise<TurnRow[]>;
  /** `false`: a raide já tem essa linha (outro app criou antes) */
  addTurn(row: TurnRow): Promise<boolean>;
  /**
   * Muda a linha se o `epoch` ainda for o de `row`. `false`: a vez trocou de mão no meio. `strict`: nem um
   * sinal ou entrega do responsável chegou desde a leitura.
   */
  updateTurn(row: TurnRow, patch: Partial<TurnRow>, strict?: boolean): Promise<boolean>;
  /** O pull foi entregue (`tolerance`: até quanto dois começos são o mesmo pull). */
  doneTurn(row: TurnRow, pull: number, at: number, tolerance: number): Promise<void>;
  /** O resumo da noite sai uma vez até este pull. `false`: já saiu. */
  recapTurn(row: TurnRow, pull: number, tolerance: number): Promise<boolean>;
  /** apaga as raides da guilda de antes deste dia */
  cleanTurns(guild: number, before: string): Promise<void>;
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
  /** numa transação só */
  batch(statements: D1Statement[]): Promise<{ meta: { changes: number } }[]>;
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

const TURN_COLS = ['guild_id', 'job', 'day', 'slot', 'roster', 'epoch', 'user_id', 'device', 'name', 'source', 'taken_at', 'last_pull', 'started_pull', 'started_at', 'done_pull', 'done_at', 'waiting_pull', 'waiting_since', 'missed', 'busy', 'recap_pull', 'reserves'] as const satisfies readonly (keyof TurnRow)[];
const TURN_WHERE = 'guild_id = ? AND job = ? AND day = ? AND slot = ?';
const NIGHT_COLS = 'guild_id, night_id, entry, pulls, size, publisher_id, publisher_name, published_at';
const NIGHT_UPSERT =
  'ON CONFLICT(guild_id, night_id) DO UPDATE SET entry = excluded.entry, pulls = excluded.pulls, size = excluded.size, publisher_id = excluded.publisher_id, publisher_name = excluded.publisher_name, published_at = excluded.published_at';
const GUILD_BY_ID = 'SELECT id, name, server, region, salt, prefs, wcr_cloud FROM guilds WHERE id = ?';

export function d1(db: D1Database): Db {
  return {
    guild: (id) => db.prepare(GUILD_BY_ID).bind(id).first<GuildRow>(),
    saveGuild: async (g) => {
      await db
        .prepare(
          'INSERT INTO guilds (id, name, server, region, salt, prefs) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, server = excluded.server, region = excluded.region, salt = COALESCE(guilds.salt, excluded.salt), prefs = CASE WHEN excluded.prefs IS NOT NULL AND (? = 1 OR COALESCE(json_extract(guilds.prefs, \'$._by.officer\'), 0) = 0) THEN excluded.prefs ELSE guilds.prefs END',
        )
        .bind(g.id, g.name, g.server, g.region, g.salt, g.prefs ?? null, g.officer ? 1 : 0)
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
    putNight: async (n, guard) => {
      const values = [n.guild_id, n.night_id, n.entry, n.pulls, n.size, n.publisher_id, n.publisher_name, n.published_at];
      if (!guard) {
        await db.prepare(`INSERT INTO nights (${NIGHT_COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ${NIGHT_UPSERT}`).bind(...values).run();
        return true;
      }
      // a condição vai em cada comando: um que não acha a linha não desfaz o outro
      const turn = [n.guild_id, 'site', guard.day, guard.slot, guard.epoch];
      const [saved] = await db.batch([
        db.prepare(`INSERT INTO nights (${NIGHT_COLS}) SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM turns WHERE ${TURN_WHERE} AND epoch = ?) ${NIGHT_UPSERT}`).bind(...values, ...turn),
        db.prepare(`UPDATE turns SET done_pull = MAX(COALESCE(done_pull, 0), ?), done_at = ? WHERE ${TURN_WHERE} AND epoch = ?`).bind(guard.pull, n.published_at, ...turn),
      ]);
      return saved.meta.changes > 0;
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
    setPrefs: async (guild, prefs) => {
      await db.prepare('UPDATE guilds SET prefs = ? WHERE id = ?').bind(prefs, guild).run();
    },
    turns: async (guild, job) => (await db.prepare('SELECT * FROM turns WHERE guild_id = ? AND job = ?').bind(guild, job).all<TurnRow>()).results,
    addTurn: async (row) => {
      const r = await db
        .prepare(`INSERT INTO turns (${TURN_COLS.join(', ')}) VALUES (${TURN_COLS.map(() => '?').join(', ')}) ON CONFLICT DO NOTHING`)
        .bind(...TURN_COLS.map((c) => row[c]))
        .run();
      return r.meta.changes > 0;
    },
    updateTurn: async (row, patch, strict) => {
      const cols = TURN_COLS.filter((c) => patch[c] !== undefined);
      const r = await db
        .prepare(`UPDATE turns SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE ${TURN_WHERE} AND epoch = ?${strict ? ' AND started_at IS ? AND done_at IS ?' : ''}`)
        .bind(...cols.map((c) => patch[c]), row.guild_id, row.job, row.day, row.slot, row.epoch, ...(strict ? [row.started_at, row.done_at] : []))
        .run();
      return r.meta.changes > 0;
    },
    doneTurn: async (row, pull, at, tolerance) => {
      const missed = '(SELECT json_group_array(value) FROM json_each(turns.missed) WHERE ABS(value - ?) >= ?)';
      await db
        .prepare(`UPDATE turns SET done_pull = MAX(COALESCE(done_pull, 0), ?), done_at = ?, missed = ${missed} WHERE ${TURN_WHERE}`)
        .bind(pull, at, pull, tolerance, row.guild_id, row.job, row.day, row.slot)
        .run();
    },
    recapTurn: async (row, pull, tolerance) => {
      const r = await db
        .prepare(`UPDATE turns SET recap_pull = ? WHERE ${TURN_WHERE} AND (recap_pull IS NULL OR recap_pull <= ?)`)
        .bind(pull, row.guild_id, row.job, row.day, row.slot, pull - tolerance)
        .run();
      return r.meta.changes > 0;
    },
    cleanTurns: async (guild, before) => {
      await db.prepare('DELETE FROM turns WHERE guild_id = ? AND day < ?').bind(guild, before).run();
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
  const turns: TurnRow[] = [];
  const turnAt = (r: Pick<TurnRow, 'guild_id' | 'job' | 'day' | 'slot'>) => turns.findIndex((t) => t.guild_id === r.guild_id && t.job === r.job && t.day === r.day && t.slot === r.slot);
  const byOfficer = (prefs: string | null | undefined) => !!prefs && !!(JSON.parse(prefs) as { _by?: { officer?: number } })._by?.officer;
  const start = (n: NightRow) => (JSON.parse(n.entry) as { raidStartMs?: number }).raidStartMs ?? 0;
  return {
    guilds,
    rows,
    guild: async (id) => guilds.get(id) ?? null,
    saveGuild: async (g) => {
      const old = guilds.get(g.id);
      const { officer, ...info } = g;
      const mayPrefs = g.prefs != null && (officer || !byOfficer(old?.prefs));
      const row: GuildRow = { ...info, salt: old?.salt ?? g.salt, prefs: mayPrefs ? g.prefs! : (old?.prefs ?? null), wcr_cloud: old?.wcr_cloud ?? null };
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
    putNight: async (n, guard) => {
      if (guard) {
        const t = turns[turnAt({ guild_id: n.guild_id, job: 'site', ...guard })];
        if (t?.epoch !== guard.epoch) return false;
        Object.assign(t, { done_pull: Math.max(t.done_pull ?? 0, guard.pull), done_at: n.published_at });
      }
      const i = rows.findIndex((r) => r.guild_id === n.guild_id && r.night_id === n.night_id);
      if (i >= 0) rows[i] = n;
      else rows.push(n);
      return true;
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
    setPrefs: async (guild, prefs) => {
      const g = guilds.get(guild);
      if (g) guilds.set(guild, { ...g, prefs });
    },
    turns: async (guild, job) => turns.filter((t) => t.guild_id === guild && t.job === job).map((t) => ({ ...t })),
    addTurn: async (row) => {
      if (turnAt(row) >= 0) return false;
      turns.push({ ...row });
      return true;
    },
    updateTurn: async (row, patch, strict) => {
      const t = turns[turnAt(row)];
      if (t?.epoch !== row.epoch || (strict && (t.started_at !== row.started_at || t.done_at !== row.done_at))) return false;
      Object.assign(t, patch);
      return true;
    },
    doneTurn: async (row, pull, at, tolerance) => {
      const t = turns[turnAt(row)];
      if (!t) return;
      const missed = JSON.stringify((JSON.parse(t.missed) as number[]).filter((x) => Math.abs(x - pull) >= tolerance));
      Object.assign(t, { done_pull: Math.max(t.done_pull ?? 0, pull), done_at: at, missed });
    },
    recapTurn: async (row, pull, tolerance) => {
      const t = turns[turnAt(row)];
      if (!t || (t.recap_pull != null && t.recap_pull > pull - tolerance)) return false;
      t.recap_pull = pull;
      return true;
    },
    cleanTurns: async (guild, before) => {
      for (let i = turns.length - 1; i >= 0; i--) if (turns[i].guild_id === guild && turns[i].day < before) turns.splice(i, 1);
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
