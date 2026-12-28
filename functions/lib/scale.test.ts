import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { SAME_PULL_MS, samePullStart } from '../../src/lib/samePull';
import { handle, signSession, type Env } from './api';
import { metaOf, RAID_GAP_MS, relate, sameGroup, shared, type NightKey } from './raid';
import { d1, kv, KV_DELETE_CONCURRENCY, memoryBlobs, r2, type D1Database, type D1Statement, type KVNamespace, type NightRow, type R2Bucket } from './stores';
import { holdsSite } from './turn';

const SECRET = 'scale-test-secret';
const G = 4242;

/** Referência O(|a|·|b|) para validar equivalência matemática exata. */
const splitRef = (k: string) => {
  const i = k.lastIndexOf(':');
  return { boss: k.slice(0, i), at: Number(k.slice(i + 1)) };
};
const sharedRef = (a: string[], b: string[]) =>
  a.filter((k) => {
    const x = splitRef(k);
    return b.some((o) => {
      const y = splitRef(o);
      return x.boss === y.boss && samePullStart(x.at, y.at);
    });
  });

function relateRef(nights: NightRow[], user: number, b: NightKey, auto = false) {
  const span = (keys: string[]) => {
    const at = keys.map((k) => splitRef(k).at);
    return [Math.min(...at), Math.max(...at)] as const;
  };
  const out = { conflicts: [] as NightRow[], drop: [] as NightRow[], parts: [] as NightRow[], covered: [] as string[], behind: false };
  let published: string[] = [];
  for (const n of nights) {
    const mine = n.publisher_id === user;
    if (n.night_id === b.night) {
      if (mine) published = metaOf(n).pullKeys ?? [];
      else out.conflicts.push(n);
      continue;
    }
    const e = metaOf(n);
    const same =
      e.pullKeys?.length && b.pullKeys?.length && e.roster?.length && b.roster?.length
        ? (() => {
            const [a0, a1] = span(e.pullKeys);
            const [b0, b1] = span(b.pullKeys);
            return sameGroup(e.roster, b.roster) && b0 - a1 < RAID_GAP_MS && a0 - b1 < RAID_GAP_MS;
          })()
        : !!b.raidDay && e.raidDay === b.raidDay && !!e.bosses?.some((x) => b.bosses?.includes(x));
    if (!same) continue;
    const both = e.pullKeys?.length && b.pullKeys?.length ? sharedRef(e.pullKeys, b.pullKeys).length : null;
    if (mine) {
      const start = b.pullKeys?.length ? span(b.pullKeys)[0] : b.startMs;
      const covers = both != null ? both === e.pullKeys!.length : !!e.raidStartMs && !!start && samePullStart(e.raidStartMs, start);
      (covers ? out.drop : out.parts).push(n);
    } else (both === 0 || (auto && both != null) ? out.parts : out.conflicts).push(n);
  }
  const kept = out.parts.flatMap((n) => metaOf(n).pullKeys ?? []);
  out.covered = sharedRef(b.pullKeys ?? [], kept);
  if (b.pullKeys?.length) out.behind = sharedRef(published, [...b.pullKeys, ...kept]).length < published.length;
  return out;
}

function makeSqliteDb() {
  const raw = new DatabaseSync(':memory:');
  raw.exec(readFileSync('functions/schema.sql', 'utf8'));
  const prepare = (sql: string): D1Statement => {
    let args: SQLInputValue[] = [];
    const st: D1Statement = {
      bind: (...v: unknown[]) => ((args = v as SQLInputValue[]), st),
      first: async <T>() => (raw.prepare(sql).get(...args) as T | undefined) ?? null,
      all: async <T>() => ({ results: raw.prepare(sql).all(...args) as T[] }),
      run: async () => ({ meta: { changes: Number(raw.prepare(sql).run(...args).changes) } }),
    };
    return st;
  };
  const batch = async (list: D1Statement[]) => {
    raw.exec('BEGIN');
    try {
      const out = [];
      for (const st of list) out.push(await st.run());
      raw.exec('COMMIT');
      return out;
    } catch (e) {
      raw.exec('ROLLBACK');
      throw e;
    }
  };
  return { raw, db: d1({ prepare, batch } as D1Database) };
}

function makeMockKv(opts: { pageSize?: number; deleteDelayMs?: number; failOnDeleteKey?: string } = {}) {
  const data = new Map<string, { value: ArrayBuffer; metadata?: Record<string, unknown> }>();
  const counts = { gets: 0, getWithMeta: 0, puts: 0, deletes: 0, lists: 0 };
  let activeDeletes = 0;
  let peakDeletes = 0;
  const toStream = (buf: ArrayBuffer) =>
    new ReadableStream<Uint8Array>({
      start(ctrl) {
        ctrl.enqueue(new Uint8Array(buf.slice(0)));
        ctrl.close();
      },
    });
  const ns: KVNamespace = {
    get: async (key) => {
      counts.gets++;
      const entry = data.get(key);
      return entry ? toStream(entry.value) : null;
    },
    getWithMetadata: async (key) => {
      counts.getWithMeta++;
      const entry = data.get(key);
      return entry ? { value: toStream(entry.value), metadata: entry.metadata ?? null } : { value: null, metadata: null };
    },
    put: async (key, value, options) => {
      counts.puts++;
      data.set(key, { value: value.slice(0), metadata: options?.metadata });
    },
    delete: async (key) => {
      counts.deletes++;
      activeDeletes++;
      if (activeDeletes > peakDeletes) peakDeletes = activeDeletes;
      try {
        if (opts.deleteDelayMs) await new Promise((r) => setTimeout(r, opts.deleteDelayMs));
        if (opts.failOnDeleteKey === key) throw new Error('KV delete() limit exceeded for the day.');
        data.delete(key);
      } finally {
        activeDeletes--;
      }
    },
    list: async (options) => {
      counts.lists++;
      const prefix = options?.prefix ?? '';
      const sorted = [...data.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      const start = options?.cursor ? Number(options.cursor) : 0;
      const limit = options?.limit ?? opts.pageSize ?? 1000;
      const slice = sorted.slice(start, start + limit);
      const next = start + slice.length;
      const complete = next >= sorted.length;
      return {
        keys: slice.map(([name, entry]) => ({ name, ...(entry.metadata ? { metadata: entry.metadata } : {}) })),
        list_complete: complete,
        ...(complete ? {} : { cursor: String(next) }),
      };
    },
  };
  return { data, counts, ns, blobs: kv(ns), getPeakDeletes: () => peakDeletes };
}

describe('raid.ts shared() e relate()', () => {
  it('respeita limites exatos de SAME_PULL_MS (19999, 20000, 20001), negativos, zero, duplicados e múltiplos bosses', () => {
    expect(SAME_PULL_MS).toBe(20_000);
    const cases: [string[], string[]][] = [
      [['1:16:100000'], ['1:16:119999']],
      [['1:16:100000'], ['1:16:120000']],
      [['1:16:100000'], ['1:16:120001']],
      // cruzando fronteira de bucket (0..19999 vs 20000..39999)
      [['1:16:19999'], ['1:16:20000']],
      [['1:16:19999'], ['1:16:39998']],
      [['1:16:19999'], ['1:16:39999']],
      // zero e negativos
      [['1:16:0'], ['1:16:19999']],
      [['1:16:0'], ['1:16:-19999']],
      [['1:16:0'], ['1:16:-20000']],
      [['1:16:-1'], ['1:16:19998']],
      [['1:16:-1'], ['1:16:19999']],
      // duplicados em ambos os lados preservam duplicados de `keys`
      [['1:16:1000', '1:16:1000', '2:16:1000', '1:16:50000'], ['1:16:1500', '1:16:1500', '2:16:21000']],
      // prefixo com dois-pontos e outros bosses
      [['a:b:16:10000', 'a:b:15:10000'], ['a:b:16:29999', 'a:b:15:30000']],
      // inválidos / não finitos / vazios
      [[], ['1:16:1000']],
      [['1:16:1000'], []],
      [['1:16:NaN', '1:16:Infinity', '1:16:-Infinity', 'bad'], ['1:16:NaN', '1:16:Infinity', '1:16:-Infinity', 'bad']],
      [['1:16:1000', '1:16:1000'], ['1:16:1000']],
    ];
    for (const [a, b] of cases) {
      expect(shared(a, b)).toEqual(sharedRef(a, b));
    }
  });

  it('bate 100% com a referência O(|a|·|b|) em entradas aleatórias com clusters nas fronteiras', () => {
    let seed = 1337;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x1_0000_0000;
    };
    const bosses = ['3420:16', '3421:16', '3422:15', 'x:y:16'];
    const gen = (n: number) =>
      Array.from({ length: n }, () => {
        const boss = bosses[Math.floor(rand() * bosses.length)];
        const base = Math.floor(rand() * 10) * SAME_PULL_MS;
        const off = Math.floor(rand() * 40_005) - 20_002;
        return `${boss}:${base + off}`;
      });
    for (let trial = 0; trial < 40; trial++) {
      const a = gen(60);
      const b = gen(60);
      expect(shared(a, b)).toEqual(sharedRef(a, b));
    }
  });

  it('relate() coincide com a referência e faz no máximo 1 JSON.parse por noite', () => {
    const T0 = Date.UTC(2026, 5, 1, 20, 0);
    const groupA = ['aaaa0001', 'aaaa0002', 'aaaa0003', 'aaaa0004'];
    const groupB = ['bbbb0001', 'bbbb0002', 'bbbb0003', 'bbbb0004'];
    const makeNight = (id: string, user: number, entry: object): NightRow => ({
      guild_id: G,
      night_id: id,
      entry: JSON.stringify(entry),
      pulls: '[]',
      size: 1000,
      publisher_id: user,
      publisher_name: `U${user}`,
      published_at: T0,
    });
    const nights: NightRow[] = [
      makeNight('same-mine', 1, { pullKeys: [`3421:16:${T0}`, `3421:16:${T0 + 60_000}`, `3421:16:${T0 + 120_000}`], roster: groupA, raidStartMs: T0 }),
      makeNight('part-mine', 1, { pullKeys: [`3421:16:${T0 + 180_000}`, `3421:16:${T0 + 240_000}`], roster: groupA, raidStartMs: T0 + 180_000 }),
      makeNight('cover-mine', 1, { pullKeys: [`3421:16:${T0}`], roster: groupA, raidStartMs: T0 }),
      makeNight('other-disjoint', 2, { pullKeys: [`3421:16:${T0 + 300_000}`], roster: groupA, raidStartMs: T0 + 300_000 }),
      makeNight('other-overlap', 2, { pullKeys: [`3421:16:${T0 + 19_999}`], roster: groupA, raidStartMs: T0 }),
      makeNight('other-group', 2, { pullKeys: [`3421:16:${T0}`], roster: groupB, raidStartMs: T0 }),
      makeNight('legacy', 1, { raidDay: '2026-06-01', bosses: ['3421:16'], raidStartMs: T0 }),
    ];
    const incoming: NightKey = {
      night: 'same-mine',
      raidDay: '2026-06-01',
      bosses: ['3421:16'],
      pullKeys: [`3421:16:${T0}`, `3421:16:${T0 + 180_000}`, `3421:16:${T0 + 300_000}`],
      roster: groupA,
    };

    for (const auto of [false, true]) {
      const spy = vi.spyOn(JSON, 'parse');
      const got = relate(nights, 1, incoming, auto);
      const parses = spy.mock.calls.length;
      spy.mockRestore();
      expect(got).toEqual(relateRef(nights, 1, incoming, auto));
      expect(parses).toBeLessThanOrEqual(nights.length);
    }
  });
});

describe('kv() metadata, zero-body head(), paginação e delete paralelo limitado', () => {
  it('head() e listSizes() nunca leem o corpo quando há metadata; mantém fallback para blobs legados', async () => {
    const mock = makeMockKv({ pageSize: 2 });
    const bytes = new Uint8Array([1, 2, 3, 4, 5]).buffer;
    await mock.blobs.put('g/1/n/a/report.json.gz', bytes);
    await mock.blobs.put('g/1/n/a/p/1.json.gz', new ArrayBuffer(12));
    await mock.blobs.put('g/1/n/a/p/2.json.gz', new ArrayBuffer(20));
    await mock.blobs.put('g/1/n/a/p/20.json.gz', new ArrayBuffer(30));

    // head em chave existente com metadata: 0 gets
    expect(await mock.blobs.head('g/1/n/a/report.json.gz')).toBe(5);
    expect(await mock.blobs.head('g/1/n/a/p/2.json.gz')).toBe(20);
    // chave inexistente que é prefixo de outra ('p/2' vs 'p/2.json.gz')
    expect(await mock.blobs.head('g/1/n/a/p/2')).toBeNull();
    expect(mock.counts.gets).toBe(0);

    // paginação em listSizes (pageSize=2 com 4 chaves => 2 chamadas list)
    mock.counts.lists = 0;
    const sizes = await mock.blobs.listSizes!('g/1/n/a/');
    expect(mock.counts.lists).toBe(2);
    expect(sizes.get('g/1/n/a/report.json.gz')).toBe(5);
    expect(sizes.get('g/1/n/a/p/20.json.gz')).toBe(30);
    expect(mock.counts.gets).toBe(0);

    // blob legado sem metadata: faz fallback para stream get
    mock.data.set('g/1/n/old/report.json.gz', { value: new ArrayBuffer(77) });
    expect(await mock.blobs.head('g/1/n/old/report.json.gz')).toBe(77);
    expect(mock.counts.gets).toBe(1);
    const oldSizes = await mock.blobs.listSizes!('g/1/n/old/');
    expect(oldSizes.get('g/1/n/old/report.json.gz')).toBeNull();
  });

  it('commit no KV usa 1 list() e 0 get() para dezenas de blobs', async () => {
    const { db } = makeSqliteDb();
    const mock = makeMockKv();
    const env: Env = { DB: db, FILES: mock.blobs, SESSION_SECRET: SECRET };
    const token = await signSession(SECRET, { u: 1, n: 'A', g: { [G]: 'Officer' }, e: Date.now() + 60_000 });
    const h = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const pulls = Array.from({ length: 30 }, (_, i) => `n1-${i}`);
    for (const part of ['report', ...pulls.map((p) => `p/${p}`)]) {
      const r = await handle(
        new Request(`https://t/api/g/${G}/blob?night=n1&part=${encodeURIComponent(part)}`, {
          method: 'PUT',
          headers: { authorization: `Bearer ${token}`, 'content-length': '16' },
          body: new ArrayBuffer(16),
        }),
        env,
      );
      expect(r.status).toBe(200);
    }
    mock.counts.gets = 0;
    mock.counts.lists = 0;
    const c = await handle(
      new Request(`https://t/api/g/${G}/commit`, {
        method: 'POST',
        headers: h,
        body: JSON.stringify({ night: 'n1', entry: { title: 'x', raidStartMs: 1000 }, pulls, size: 1, guild: { name: 'G', serverName: 'S', region: 'US' } }),
      }),
      env,
    );
    expect(c.status).toBe(200);
    expect(mock.counts.lists).toBe(1);
    expect(mock.counts.gets).toBe(0);
    expect((await db.night(G, 'n1'))?.size).toBe(31 * 16);
  });

  it('commit no KV tolera lag de consistência eventual quando list() ainda não mostra report/replays', async () => {
    const { db } = makeSqliteDb();
    const mock = makeMockKv();
    // simula list() atrasado: os blobs existem em get(), mas ainda não aparecem em list()
    mock.ns.list = async () => {
      mock.counts.lists++;
      return { keys: [], list_complete: true };
    };
    const env: Env = { DB: db, FILES: kv(mock.ns), SESSION_SECRET: SECRET };
    const token = await signSession(SECRET, { u: 1, n: 'A', g: { [G]: 'Officer' }, e: Date.now() + 60_000 });
    const h = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    await handle(
      new Request(`https://t/api/g/${G}/blob?night=lag1&part=report`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${token}`, 'content-length': '24' },
        body: new ArrayBuffer(24),
      }),
      env,
    );
    await handle(
      new Request(`https://t/api/g/${G}/blob?night=lag1&part=replays`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${token}`, 'content-length': '40' },
        body: new ArrayBuffer(40),
      }),
      env,
    );
    mock.counts.gets = 0;
    mock.counts.lists = 0;
    const c = await handle(
      new Request(`https://t/api/g/${G}/commit`, {
        method: 'POST',
        headers: h,
        body: JSON.stringify({ night: 'lag1', entry: { title: 'x', raidStartMs: 1000 }, pulls: [], packed: true, size: 1, guild: { name: 'G', serverName: 'S', region: 'US' } }),
      }),
      env,
    );
    expect(c.status).toBe(200);
    expect(mock.counts.lists).toBe(1);
    expect(mock.counts.gets).toBe(2);
    expect((await db.night(G, 'lag1'))?.size).toBe(64);
  });

  it('shared() mantém exatidão com milhares de timestamps no mesmo bucket de 20s', () => {
    const dense = Array.from({ length: 2000 }, (_, i) => `1:16:${100_000 + i * 5}`);
    const probe = ['1:16:100000', '1:16:129994', '1:16:129995'];
    expect(shared(probe, dense)).toEqual(sharedRef(probe, dense));
    expect(shared(dense.slice(0, 50), dense).length).toBe(50);
  });

  it('delete() usa concorrência limitada a 10 e propaga erro sem abrir novas chaves', async () => {
    const mock = makeMockKv({ deleteDelayMs: 15 });
    const keys = Array.from({ length: 25 }, (_, i) => `k/${i}`);
    for (const k of keys) mock.data.set(k, { value: new ArrayBuffer(1) });
    await mock.blobs.delete(keys);
    expect(mock.data.size).toBe(0);
    expect(mock.getPeakDeletes()).toBe(KV_DELETE_CONCURRENCY);

    // erro no meio: propaga e não apaga as últimas chaves
    const failing = makeMockKv({ deleteDelayMs: 5, failOnDeleteKey: 'k/2' });
    const keys2 = Array.from({ length: 30 }, (_, i) => `k/${i}`);
    for (const k of keys2) failing.data.set(k, { value: new ArrayBuffer(1) });
    await expect(failing.blobs.delete(keys2)).rejects.toThrow(/limit exceeded/i);
    expect(failing.data.size).toBeGreaterThan(0);

    // vazio retorna sem erro
    await expect(mock.blobs.delete([])).resolves.toBeUndefined();
  });
});

describe('SQLite: índice, holdsSite PK, PUT /blob leve, status/history_list e ETag 304', () => {
  it('EXPLAIN QUERY PLAN usa idx_nights_guild_raid sem TEMP B-TREE', () => {
    const { raw } = makeSqliteDb();
    const plan = raw
      .prepare("EXPLAIN QUERY PLAN SELECT * FROM nights WHERE guild_id = ? ORDER BY json_extract(entry, '$.raidStartMs') DESC, published_at DESC")
      .all(G) as { detail: string }[];
    const details = plan.map((p) => p.detail).join(' | ');
    expect(details).toContain('idx_nights_guild_raid');
    expect(details).not.toContain('TEMP B-TREE');
  });

  it('holdsSite() usa lookup PK db.turn() em vez de varredura db.turns()', async () => {
    const { db } = makeSqliteDb();
    await db.addTurn({
      guild_id: G,
      job: 'site',
      day: '2026-12-01',
      slot: 0,
      roster: '[]',
      epoch: 3,
      user_id: 9,
      device: '0123456789abcdef',
      name: 'Ana',
      source: 'log',
      taken_at: 1000,
      last_pull: 1000,
      started_pull: null,
      started_at: null,
      done_pull: null,
      done_at: null,
      waiting_pull: null,
      waiting_since: null,
      missed: '[]',
      busy: null,
      recap_pull: null,
      reserves: '[]',
    });
    const turnSpy = vi.spyOn(db, 'turn');
    const turnsSpy = vi.spyOn(db, 'turns');
    expect(await holdsSite(db, G, 9, { day: '2026-12-01', slot: 0, epoch: 3, device: '0123456789abcdef', pull: 1000 })).toBe(true);
    expect(await holdsSite(db, G, 9, { day: '2026-12-01', slot: 0, epoch: 2, device: '0123456789abcdef', pull: 1000 })).toBe(false);
    expect(await holdsSite(db, G, 8, { day: '2026-12-01', slot: 0, epoch: 3, device: '0123456789abcdef', pull: 1000 })).toBe(false);
    expect(turnSpy).toHaveBeenCalledTimes(3);
    expect(turnsSpy).not.toHaveBeenCalled();
  });

  it('PUT /blob não chama DB.nights() nem DB.uploads() e aplica cota e conflitos corretamente', async () => {
    const { db } = makeSqliteDb();
    await db.putNight({
      guild_id: G,
      night_id: 'other',
      entry: JSON.stringify({ title: 'Other', raidStartMs: 1000 }),
      pulls: '[]',
      size: 400,
      publisher_id: 2,
      publisher_name: 'B',
      published_at: 2000,
    });
    const nightsSpy = vi.spyOn(db, 'nights');
    const uploadsSpy = vi.spyOn(db, 'uploads');
    const env: Env = { DB: db, FILES: memoryBlobs(), SESSION_SECRET: SECRET, GUILD_QUOTA_BYTES: '500' };
    const token = await signSession(SECRET, { u: 1, n: 'A', g: { [G]: 'Member' }, e: Date.now() + 60_000 });
    const put = (night: string, size: number) =>
      handle(
        new Request(`https://t/api/g/${G}/blob?night=${night}&part=report`, {
          method: 'PUT',
          headers: { authorization: `Bearer ${token}`, 'content-length': String(size) },
          body: new ArrayBuffer(size),
        }),
        env,
      );
    expect((await put('n1', 101)).status).toBe(409); // cota: 400 + 101 > 500
    expect((await put('n1', 100)).status).toBe(200); // cota: 400 + 100 == 500
    expect((await put('other', 10)).status).toBe(409); // noite de outro usuário
    expect(nightsSpy).not.toHaveBeenCalled();
    expect(uploadsSpy).not.toHaveBeenCalled();
  });

  it('nightsListJson e status preservam paridade exata incluindo unicode, aspas e nulos', async () => {
    const { db } = makeSqliteDb();
    await db.saveGuild({ id: G, name: 'G', server: 'S', region: 'US', salt: 'salt123' });
    await db.putNight({
      guild_id: G,
      night_id: 'n1',
      entry: JSON.stringify({
        title: 'Ula\'tek "Mythic" — é',
        raidStartMs: 2000,
        pullKeys: ['3421:16:2000'],
        bossNames: { '3421:16': 'Ula\'tek' },
        roster: ['aaaa0001'],
        replacing: { u: 2, until: 99999 },
      }),
      pulls: '["n1-1"]',
      size: 123,
      publisher_id: 1,
      publisher_name: 'O\'Brien "GM"',
      published_at: 3000,
    });
    await db.putNight({
      guild_id: G,
      night_id: 'n2',
      entry: JSON.stringify({ title: 'No Start', raidStartMs: null, pullKeys: ['3421:16:5000'], roster: ['bbbb0001'] }),
      pulls: '[]',
      size: 77,
      publisher_id: 2,
      publisher_name: 'Bia',
      published_at: 4000,
    });
    const env: Env = { DB: db, FILES: memoryBlobs(), SESSION_SECRET: SECRET };
    const token = await signSession(SECRET, { u: 1, n: 'A', g: { [G]: 'Member' }, e: Date.now() + 60_000 });

    const listRes = await handle(
      new Request('https://t/api/invoke', {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'x-wipe-guild': String(G), 'content-type': 'application/json' },
        body: JSON.stringify({ cmd: 'history_list' }),
      }),
      env,
    );
    const list = (await listRes.json()) as Record<string, unknown>[];
    const expected = (await db.nights(G)).map((n) => {
      const { replacing: _r, roster: _ros, ...e } = JSON.parse(n.entry) as Record<string, unknown>;
      return { ...e, id: n.night_id, pinned: false, logExists: false, size: n.size, publishedBy: n.publisher_name, publishedAt: n.published_at };
    });
    expect(list).toEqual(expected);

    const nightsSpy = vi.spyOn(db, 'nights');
    const statusRes = await handle(
      new Request(`https://t/api/g/${G}/status`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
      }),
      env,
    );
    const status = (await statusRes.json()) as { used: number; nights: Record<string, unknown>[] };
    expect(nightsSpy).not.toHaveBeenCalled();
    expect(status.used).toBe(200);
    expect(status.nights[0]).not.toHaveProperty('pullKeys');
    expect(status.nights[0]).not.toHaveProperty('bossNames');
    expect(status.nights[0]).not.toHaveProperty('roster');
    expect(status.nights[0]).not.toHaveProperty('replacing');
    expect(status.nights[0]).toMatchObject({ id: 'n1', publisherId: 1, size: 123, publishedBy: 'O\'Brien "GM"' });
  });

  it('serveBlob suporta ETag / If-None-Match (304) sem ler o corpo no KV e no R2', async () => {
    const { db } = makeSqliteDb();
    const token = await signSession(SECRET, { u: 1, n: 'A', g: { [G]: 'Member' }, e: Date.now() + 60_000 });
    const outsider = await signSession(SECRET, { u: 2, n: 'X', g: { 999: 'Member' }, e: Date.now() + 60_000 });
    const payload = new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 9, 8, 7]).buffer;

    // KV
    const mockKv = makeMockKv();
    await mockKv.blobs.put(`g/${G}/n/n1/report.json.gz`, payload);
    const kvEnv: Env = { DB: db, FILES: mockKv.blobs, SESSION_SECRET: SECRET };
    const req = (tok: string | null, inm?: string) =>
      handle(
        new Request('https://t/api/invoke', {
          method: 'POST',
          headers: {
            ...(tok ? { authorization: `Bearer ${tok}` } : {}),
            ...(inm ? { 'if-none-match': inm } : {}),
            'x-wipe-guild': String(G),
            'content-type': 'application/json',
          },
          body: JSON.stringify({ cmd: 'history_load', args: { id: 'n1' } }),
        }),
        kvEnv,
      );
    const first = await req(token);
    expect(first.status).toBe(200);
    const etag = first.headers.get('etag');
    expect(etag).toBeTruthy();
    expect(first.headers.get('access-control-expose-headers')).toContain('etag');

    // auth roda antes do 304
    expect((await req(null, etag!)).status).toBe(401);
    expect((await req(outsider, etag!)).status).toBe(403);

    // match exato, fraco W/, lista separada por vírgula e '*' retornam 304 sem getWithMetadata/get
    mockKv.counts.gets = 0;
    mockKv.counts.getWithMeta = 0;
    for (const inm of [etag!, `W/${etag!}`, `"other", ${etag!}`, '*']) {
      const r304 = await req(token, inm);
      expect(r304.status).toBe(304);
      expect(r304.headers.get('etag')).toBe(etag);
    }
    expect(mockKv.counts.gets).toBe(0);
    expect(mockKv.counts.getWithMeta).toBe(0);

    // mismatch e 'w/' minúsculo (inválido per RFC 9110) retornam 200 com o corpo
    for (const inm of ['"stale"', `w/${etag!}`]) {
      const mismatch = await req(token, inm);
      expect(mismatch.status).toBe(200);
      expect(new Uint8Array(await mismatch.arrayBuffer())).toEqual(new Uint8Array(payload));
    }

    // R2
    let r2Gets = 0;
    let r2Heads = 0;
    const bucket: R2Bucket = {
      get: async () => {
        r2Gets++;
        return {
          body: new ReadableStream({
            start(ctrl) {
              ctrl.enqueue(new Uint8Array(payload));
              ctrl.close();
            },
          }),
          httpEtag: '"r2-v1"',
        };
      },
      head: async () => {
        r2Heads++;
        return { size: payload.byteLength, httpEtag: '"r2-v1"' };
      },
      put: async () => {},
      delete: async () => {},
    };
    const r2Env: Env = { DB: db, FILES: r2(bucket), SESSION_SECRET: SECRET };
    const r2Res = await handle(
      new Request('https://t/api/invoke', {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'if-none-match': '"r2-v1"', 'x-wipe-guild': String(G), 'content-type': 'application/json' },
        body: JSON.stringify({ cmd: 'history_load', args: { id: 'n1' } }),
      }),
      r2Env,
    );
    expect(r2Res.status).toBe(304);
    expect(r2Res.headers.get('etag')).toBe('"r2-v1"');
    expect(r2Heads).toBe(1);
    expect(r2Gets).toBe(0);
  });
});
