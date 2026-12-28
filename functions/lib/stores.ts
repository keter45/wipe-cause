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
  /** uma noite pela chave primária */
  night(guild: number, night: string): Promise<NightRow | null>;
  /** noites da guilda para a tela de status (sem `pulls`, `pullKeys`, `bossNames`, `replacing`, `roster`) e total de bytes */
  nightsStatus(guild: number): Promise<{ rows: NightRow[]; used: number }>;
  /** JSON já pronto da `history_list` (sem `replacing` nem `roster`), na ordem da raid mais recente primeiro */
  nightsListJson(guild: number): Promise<string>;
  /** Com `guard`, só grava se a vez do site ainda for a mesma, e marca o pull como entregue. `false`: não gravou. */
  putNight(row: NightRow, guard?: TurnGuard): Promise<boolean>;
  /** anota em `entry.replacing` quem escolheu substituir a noite (sem mexer no resto da linha) */
  allowReplace(guild: number, night: string, who: Replacing): Promise<void>;
  /** anota em `entry.run` a raide de que a noite é uma parte */
  setRun(guild: number, night: string, run: string): Promise<void>;
  deleteNight(guild: number, night: string): Promise<void>;
  uploads(guild: number): Promise<UploadRow[]>;
  /** um envio pela chave primária */
  upload(guild: number, night: string): Promise<UploadRow | null>;
  /** checagem única para `PUT /blob`: noite atual, envio em andamento e bytes usados sem esta noite */
  blobCheck(guild: number, night: string): Promise<{ night: NightRow | null; upload: UploadRow | null; used: number }>;
  /** Reserva a noite para o envio. `false`: outra pessoa está enviando (desde depois de `expired`), sem `force`. */
  reserve(row: UploadRow, expired: number, force: boolean): Promise<boolean>;
  endUpload(guild: number, night: string): Promise<void>;
  setPrefs(guild: number, prefs: string): Promise<void>;
  turns(guild: number, job: string): Promise<TurnRow[]>;
  /** uma vez pela chave primária */
  turn(guild: number, job: string, day: string, slot: number): Promise<TurnRow | null>;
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
  /** lê o blob junto com o ETag quando o armazenamento fornece sem custo extra */
  getWithMeta?(key: string): Promise<{ body: ReadableStream | ArrayBuffer; etag: string | null } | null>;
  /** tamanho em bytes, ou null se não existe (`exact`: ignora `list()` e lê direto via `get()` para evitar lag eventual do KV) */
  head(key: string, exact?: boolean): Promise<number | null>;
  /** ETag sem ler o corpo do blob, ou null se indisponível */
  headEtag?(key: string): Promise<string | null>;
  /** tamanhos em bytes por chave com este prefixo (`null` = existe sem metadata); opcional */
  listSizes?(prefix: string): Promise<Map<string, number | null>>;
  put(key: string, bytes: ArrayBuffer): Promise<void>;
  delete(keys: string[]): Promise<void>;
}

// ---------------------------------------------------------------- concorrência limitada

export const KV_DELETE_CONCURRENCY = 10;

/** Executa `fn` sobre `items` com no máximo `limit` chamadas em andamento; no primeiro erro, para de abrir novas. */
export async function runBounded<T>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<void>): Promise<void> {
  if (!items.length) return;
  let next = 0;
  let failed = false;
  let firstError: unknown;
  const worker = async () => {
    while (!failed) {
      const i = next++;
      if (i >= items.length) return;
      try {
        await fn(items[i], i);
      } catch (e) {
        if (!failed) {
          failed = true;
          firstError = e;
        }
        return;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, Math.floor(limit) || 1), items.length) }, worker));
  if (failed) throw firstError;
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
  get(key: string): Promise<{ body: ReadableStream; httpEtag?: string; etag?: string } | null>;
  head(key: string): Promise<{ size: number; httpEtag?: string; etag?: string } | null>;
  put(key: string, value: ArrayBuffer): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
}
export interface KVNamespace {
  get(key: string, type: 'stream'): Promise<ReadableStream | null>;
  getWithMetadata?(key: string, type: 'stream'): Promise<{ value: ReadableStream | null; metadata: Record<string, unknown> | null }>;
  put(key: string, value: ArrayBuffer, options?: { metadata?: Record<string, unknown> }): Promise<void>;
  delete(key: string): Promise<void>;
  list?(options?: { prefix?: string; limit?: number; cursor?: string }): Promise<{
    keys: { name: string; metadata?: Record<string, unknown> }[];
    list_complete: boolean;
    cursor?: string;
  }>;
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
    night: (guild, night) => db.prepare('SELECT * FROM nights WHERE guild_id = ? AND night_id = ?').bind(guild, night).first<NightRow>(),
    nightsStatus: async (guild) => {
      const rows = (
        await db
          .prepare(
            "SELECT guild_id, night_id, json_remove(entry, '$.replacing', '$.roster', '$.pullKeys', '$.bossNames') AS entry, '[]' AS pulls, size, publisher_id, publisher_name, published_at FROM nights WHERE guild_id = ? ORDER BY json_extract(entry, '$.raidStartMs') DESC, published_at DESC",
          )
          .bind(guild)
          .all<NightRow>()
      ).results;
      let used = 0;
      for (const r of rows) used += r.size;
      return { rows, used };
    },
    nightsListJson: async (guild) => {
      const rows = (
        await db
          .prepare(
            "SELECT json_set(json_remove(entry, '$.replacing', '$.roster'), '$.id', night_id, '$.pinned', json('false'), '$.logExists', json('false'), '$.size', size, '$.publishedBy', publisher_name, '$.publishedAt', published_at) AS item FROM nights WHERE guild_id = ? ORDER BY json_extract(entry, '$.raidStartMs') DESC, published_at DESC",
          )
          .bind(guild)
          .all<{ item: string }>()
      ).results;
      return `[${rows.map((r) => r.item).join(',')}]`;
    },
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
    upload: (guild, night) => db.prepare('SELECT * FROM uploads WHERE guild_id = ? AND night_id = ?').bind(guild, night).first<UploadRow>(),
    blobCheck: async (guild, night) => {
      const row = await db
        .prepare(
          'SELECT (SELECT COALESCE(SUM(size), 0) FROM nights WHERE guild_id = ? AND night_id != ?) AS used, ' +
            'n.guild_id AS n_guild_id, n.night_id AS n_night_id, n.entry AS n_entry, n.pulls AS n_pulls, n.size AS n_size, n.publisher_id AS n_publisher_id, n.publisher_name AS n_publisher_name, n.published_at AS n_published_at, ' +
            'u.guild_id AS u_guild_id, u.night_id AS u_night_id, u.user_id AS u_user_id, u.user_name AS u_user_name, u.started_at AS u_started_at, u.parts AS u_parts ' +
            'FROM (SELECT 1) ' +
            'LEFT JOIN nights n ON n.guild_id = ? AND n.night_id = ? ' +
            'LEFT JOIN uploads u ON u.guild_id = ? AND u.night_id = ?',
        )
        .bind(guild, night, guild, night, guild, night)
        .first<Record<string, unknown>>();
      const nRow: NightRow | null =
        row && row.n_night_id != null
          ? {
              guild_id: row.n_guild_id as number,
              night_id: row.n_night_id as string,
              entry: row.n_entry as string,
              pulls: row.n_pulls as string,
              size: row.n_size as number,
              publisher_id: row.n_publisher_id as number,
              publisher_name: row.n_publisher_name as string,
              published_at: row.n_published_at as number,
            }
          : null;
      const uRow: UploadRow | null =
        row && row.u_night_id != null
          ? {
              guild_id: row.u_guild_id as number,
              night_id: row.u_night_id as string,
              user_id: row.u_user_id as number,
              user_name: row.u_user_name as string,
              started_at: row.u_started_at as number,
              parts: row.u_parts as string,
            }
          : null;
      return { night: nRow, upload: uRow, used: Number(row?.used ?? 0) };
    },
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
    turn: (guild, job, day, slot) => db.prepare(`SELECT * FROM turns WHERE ${TURN_WHERE}`).bind(guild, job, day, slot).first<TurnRow>(),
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

const makeEtag = (byteLength: number) => `"${Date.now().toString(36)}-${byteLength.toString(36)}-${crypto.randomUUID().slice(0, 8)}"`;
const metaSize = (meta?: Record<string, unknown> | null): number | null => {
  const s = meta?.size;
  return typeof s === 'number' && Number.isFinite(s) && s >= 0 ? s : null;
};
const metaEtag = (meta?: Record<string, unknown> | null): string | null => (typeof meta?.etag === 'string' && meta.etag ? meta.etag : null);

export function r2(bucket: R2Bucket): Blobs {
  return {
    get: async (key) => (await bucket.get(key))?.body ?? null,
    getWithMeta: async (key) => {
      const o = await bucket.get(key);
      return o ? { body: o.body, etag: o.httpEtag ?? o.etag ?? null } : null;
    },
    head: async (key) => (await bucket.head(key))?.size ?? null,
    headEtag: async (key) => {
      const o = await bucket.head(key);
      return o?.httpEtag ?? o?.etag ?? null;
    },
    put: async (key, bytes) => {
      await bucket.put(key, bytes);
    },
    delete: (keys) => bucket.delete(keys),
  };
}

export function kv(ns: KVNamespace): Blobs {
  return {
    get: (key) => ns.get(key, 'stream'),
    getWithMeta: async (key) => {
      if (ns.getWithMetadata) {
        const res = await ns.getWithMetadata(key, 'stream');
        return res.value ? { body: res.value, etag: metaEtag(res.metadata) } : null;
      }
      const body = await ns.get(key, 'stream');
      return body ? { body, etag: null } : null;
    },
    head: async (key, exact = false) => {
      if (!exact && ns.list) {
        const res = await ns.list({ prefix: key, limit: 1 });
        const hit = res.keys[0];
        if (!hit || hit.name !== key) return null;
        const size = metaSize(hit.metadata);
        if (size != null) return size;
      }
      const s = await ns.get(key, 'stream');
      return s ? (await new Response(s).arrayBuffer()).byteLength : null;
    },
    headEtag: async (key) => {
      if (!ns.list) return null;
      const res = await ns.list({ prefix: key, limit: 1 });
      const hit = res.keys[0];
      return hit && hit.name === key ? metaEtag(hit.metadata) : null;
    },
    listSizes: ns.list
      ? async (prefix) => {
          const out = new Map<string, number | null>();
          let cursor: string | undefined;
          do {
            const res = await ns.list!({ prefix, ...(cursor ? { cursor } : {}) });
            for (const k of res.keys) out.set(k.name, metaSize(k.metadata));
            cursor = res.list_complete ? undefined : res.cursor;
          } while (cursor);
          return out;
        }
      : undefined,
    put: (key, bytes) => ns.put(key, bytes, { metadata: { size: bytes.byteLength, etag: makeEtag(bytes.byteLength) } }),
    delete: (keys) => runBounded(keys, KV_DELETE_CONCURRENCY, (k) => ns.delete(k)),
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
    night: async (guild, night) => rows.find((n) => n.guild_id === guild && n.night_id === night) ?? null,
    nightsStatus: async (guild) => {
      const list = rows.filter((n) => n.guild_id === guild).sort((a, b) => start(b) - start(a) || b.published_at - a.published_at);
      let used = 0;
      const slim = list.map((n) => {
        used += n.size;
        const { replacing: _rep, roster: _ros, pullKeys: _pk, bossNames: _bn, ...rest } = JSON.parse(n.entry) as Record<string, unknown>;
        return { ...n, entry: JSON.stringify(rest), pulls: '[]' };
      });
      return { rows: slim, used };
    },
    nightsListJson: async (guild) => {
      const list = rows.filter((n) => n.guild_id === guild).sort((a, b) => start(b) - start(a) || b.published_at - a.published_at);
      return JSON.stringify(
        list.map((n) => {
          const { replacing: _rep, roster: _ros, ...entry } = JSON.parse(n.entry) as Record<string, unknown>;
          return { ...entry, id: n.night_id, pinned: false, logExists: false, size: n.size, publishedBy: n.publisher_name, publishedAt: n.published_at };
        }),
      );
    },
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
    upload: async (guild, night) => ups.find((u) => u.guild_id === guild && u.night_id === night) ?? null,
    blobCheck: async (guild, night) => {
      let used = 0;
      let foundNight: NightRow | null = null;
      for (const n of rows) {
        if (n.guild_id !== guild) continue;
        if (n.night_id === night) foundNight = n;
        else used += n.size;
      }
      const foundUpload = ups.find((u) => u.guild_id === guild && u.night_id === night) ?? null;
      return { night: foundNight, upload: foundUpload, used };
    },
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
    turn: async (guild, job, day, slot) => {
      const t = turns[turnAt({ guild_id: guild, job, day, slot })];
      return t ? { ...t } : null;
    },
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
  const etags = new Map<string, string>();
  return {
    map,
    get: async (key) => map.get(key) ?? null,
    getWithMeta: async (key) => {
      const body = map.get(key);
      return body ? { body, etag: etags.get(key) ?? null } : null;
    },
    head: async (key) => map.get(key)?.byteLength ?? null,
    headEtag: async (key) => etags.get(key) ?? null,
    listSizes: async (prefix) => {
      const out = new Map<string, number | null>();
      for (const [k, v] of map) if (k.startsWith(prefix)) out.set(k, v.byteLength);
      return out;
    },
    put: async (key, bytes) => {
      map.set(key, bytes);
      etags.set(key, makeEtag(bytes.byteLength));
    },
    delete: async (keys) =>
      keys.forEach((k) => {
        map.delete(k);
        etags.delete(k);
      }),
  };
}
