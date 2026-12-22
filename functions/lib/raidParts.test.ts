// A noite em partes e as disputas do envio (docs/designs/raid-turn.md, entrega A). Roda no banco em
// memória dos testes e num SQLite de verdade com o `schema.sql`: a disputa é decidida pelo SQL.

import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handle, signSession, type Env, type Rank } from './api';
import { d1, memoryBlobs, memoryDb, type D1Database, type D1Statement, type Db } from './stores';

const G = 1001;
const SECRET = 'segredo-de-teste';

function sqliteDb(): Db {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync('functions/schema.sql', 'utf8'));
  const prepare = (sql: string): D1Statement => {
    let args: SQLInputValue[] = [];
    const st: D1Statement = {
      bind: (...v: unknown[]) => ((args = v as SQLInputValue[]), st),
      first: async <T>() => (db.prepare(sql).get(...args) as T | undefined) ?? null,
      all: async <T>() => ({ results: db.prepare(sql).all(...args) as T[] }),
      run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
    };
    return st;
  };
  return d1({ prepare } as D1Database);
}

const T0 = Date.UTC(2026, 11, 2, 23, 30);
const MIN = 60_000;
const ULA = '3421:16';
const TWIN = '3420:16';
const GROUP = ['aaaaaaa1', 'aaaaaaa2', 'aaaaaaa3', 'aaaaaaa4'];
const ALTS = ['bbbbbbb1', 'bbbbbbb2', 'bbbbbbb3', 'bbbbbbb4'];
/** Pulls de 10 em 10 min a partir do pull `from` (contando de 1). */
const pulls = (from: number, to: number, boss = ULA, drift = 0) => Array.from({ length: to - from + 1 }, (_, i) => `${boss}:${T0 + (from + i) * 10 * MIN + drift}`);

describe.each([
  ['memória', memoryDb as () => Db],
  ['SQLite com o schema.sql', sqliteDb],
])('noite em partes (%s)', (_name, make) => {
  let env: Env;
  let files: ReturnType<typeof memoryBlobs>;
  beforeEach(() => {
    files = memoryBlobs();
    env = { DB: make(), FILES: files, SESSION_SECRET: SECRET };
  });

  const login = (u: number, n: string, rank: Rank = 'Member') => signSession(SECRET, { u, n, g: { [G]: rank }, e: Date.now() + 24 * 3600_000 });
  const call = (method: string, path: string, s: string, body?: unknown, raw?: string) => {
    const bytes = raw == null ? null : new TextEncoder().encode(raw);
    return handle(
      new Request(`https://t${path}`, {
        method,
        headers: { authorization: `Bearer ${s}`, 'x-wipe-guild': String(G), ...(bytes ? { 'content-length': String(bytes.byteLength) } : { 'content-type': 'application/json' }) },
        body: bytes ?? (body === undefined ? undefined : JSON.stringify(body)),
      }),
      env,
    );
  };
  const key = (keys: string[], x: object = {}) => ({ raidDay: '2026-12-02', bosses: [...new Set(keys.map((k) => k.slice(0, k.lastIndexOf(':'))))], pullKeys: keys, roster: GROUP, ...x });
  const begin = (s: string, night: string, keys: string[], x: object = {}) => call('POST', `/api/g/${G}/begin`, s, { night, size: 9, parts: ['report', `p/${night}-1`], ...key(keys), ...x });
  const put = (s: string, night: string, part: string, text = part) => call('PUT', `/api/g/${G}/blob?night=${night}&part=${encodeURIComponent(part)}`, s, undefined, text);
  const commit = (s: string, night: string, keys: string[], x: object = {}) =>
    call('POST', `/api/g/${G}/commit`, s, {
      night,
      entry: { title: 'x', raidStartMs: keys.length ? Number(keys[0].split(':')[2]) : T0, pulls: keys.length, kills: 0 },
      pulls: [`${night}-1`],
      size: 9,
      guild: { name: 'G', serverName: 'S', region: 'US' },
      ...key(keys),
      ...x,
    });
  async function publish(s: string, night: string, keys: string[], x: object = {}) {
    const b = await begin(s, night, keys, x);
    if (b.status !== 200) return b;
    await put(s, night, 'report');
    await put(s, night, `p/${night}-1`);
    return commit(s, night, keys, x);
  }
  const rows = async () => (await env.DB.nights(G)).map((n) => ({ id: n.night_id, by: n.publisher_name, run: JSON.parse(n.entry).run as string })).sort((a, b) => a.id.localeCompare(b.id));
  const names = () => [...files.map.keys()].map((k) => k.replace(`g/${G}/n/`, '').replace('.json.gz', '')).sort();

  it('o WoW reabriu e começou outro log: as duas partes ficam, na mesma raide', async () => {
    const a = await login(1, 'A');
    expect((await publish(a, 'log1', pulls(1, 5))).status).toBe(200);
    expect((await publish(a, 'log2', pulls(6, 8))).status).toBe(200);
    expect(await rows()).toEqual([
      { id: 'log1', by: 'A', run: 'log1' },
      { id: 'log2', by: 'A', run: 'log1' },
    ]);
    expect(names()).toEqual(['log1/p/log1-1', 'log1/report', 'log2/p/log2-1', 'log2/report']);
  });

  it('o report do WCL que cobre as duas partes fica no lugar delas, e o link antigo segue valendo', async () => {
    const a = await login(1, 'A');
    await publish(a, 'log1', pulls(1, 5));
    await publish(a, 'log2', pulls(6, 8));
    // o WCL arredonda o começo: até 20 s é o mesmo pull
    expect((await publish(a, 'wcl1', pulls(1, 8, ULA, 900))).status).toBe(200);
    expect(await rows()).toEqual([{ id: 'wcl1', by: 'A', run: 'log1' }]);
    expect(names()).toEqual(['wcl1/p/wcl1-1', 'wcl1/report']);
  });

  it('a mesma pessoa com logs que se repetem em parte: o begin diz os pulls que já estão no site', async () => {
    const a = await login(1, 'A');
    await publish(a, 'log1', pulls(1, 5));
    const b = await (await begin(a, 'log2', pulls(4, 8))).json();
    expect(b).toMatchObject({ exists: false, covered: pulls(4, 5) });
    expect(await (await begin(a, 'log1', pulls(1, 6))).json()).toMatchObject({ exists: true, covered: [] });
  });

  it('outra pessoa continua a noite sem repetir pull: vira parte, sem conflito', async () => {
    const [a, b] = [await login(1, 'A'), await login(2, 'B')];
    await publish(a, 'aaaa', pulls(1, 5));
    expect((await publish(b, 'bbbb', pulls(6, 8, TWIN))).status).toBe(200);
    expect(await rows()).toEqual([
      { id: 'aaaa', by: 'A', run: 'aaaa' },
      { id: 'bbbb', by: 'B', run: 'aaaa' },
    ]);
    // A continua publicando a parte dela: nada trava
    expect((await publish(a, 'aaaa', pulls(1, 5))).status).toBe(200);
  });

  it('pull repetido de outra pessoa é conflito; substituir troca as partes que repetem', async () => {
    const [a, b] = [await login(1, 'A'), await login(2, 'B')];
    await publish(a, 'aaaa', pulls(1, 5));
    await publish(a, 'aaa2', pulls(6, 8));
    const r = await begin(b, 'bbbb', pulls(1, 8, ULA, -700));
    expect(r.status).toBe(409);
    expect((await r.json()) as object).toMatchObject({ error: 'conflict', conflict: { by: 'A', pulls: 8 } });
    expect((await publish(b, 'bbbb', pulls(1, 8), { replace: 'aaaa' })).status).toBe(200);
    expect(await rows()).toEqual([{ id: 'bbbb', by: 'B', run: 'aaaa' }]);
    expect(names()).toEqual(['bbbb/p/bbbb-1', 'bbbb/report']);
  });

  it('duas raides da guilda ao mesmo tempo, com grupos diferentes, não se misturam', async () => {
    const [a, b] = [await login(1, 'A'), await login(2, 'B')];
    await publish(a, 'aaaa', pulls(1, 5));
    expect((await publish(b, 'bbbb', pulls(1, 5), { roster: ALTS })).status).toBe(200);
    expect((await rows()).map((n) => n.run)).toEqual(['aaaa', 'bbbb']);
  });

  it('raide de outro dia do mesmo grupo não é parte', async () => {
    const a = await login(1, 'A');
    await publish(a, 'aaaa', pulls(1, 5));
    await publish(a, 'bbbb', pulls(150, 155));
    expect((await rows()).map((n) => n.run)).toEqual(['aaaa', 'bbbb']);
  });

  it('versão antiga do app, sem os pulls: a parte de antes também fica', async () => {
    const a = await login(1, 'A');
    const old = { pullKeys: undefined, roster: undefined };
    await publish(a, 'log1', pulls(1, 5), old);
    await publish(a, 'log2', pulls(6, 8), old);
    expect((await rows()).map((n) => [n.id, n.run])).toEqual([
      ['log1', 'log1'],
      ['log2', 'log1'],
    ]);
    // a que começa junto cobre só a que começou com ela
    await publish(a, 'log3', pulls(6, 9));
    expect((await rows()).map((n) => n.id)).toEqual(['log1', 'log3']);
  });

  it('versão antiga: republicar a primeira parte não apaga a segunda', async () => {
    const a = await login(1, 'A');
    const old = (at: number) => ({ pullKeys: undefined, roster: undefined, entry: { title: 'x', raidStartMs: T0 + at * MIN, pulls: 3, kills: 0 } });
    await publish(a, 'log1', pulls(1, 3), old(10));
    await publish(a, 'log2', pulls(12, 14), old(120));
    await publish(a, 'log1', pulls(1, 3), old(10));
    expect((await rows()).map((r) => r.id)).toEqual(['log1', 'log2']);
    // e pelo app novo, com a segunda parte ainda da versão antiga
    await publish(a, 'log1', pulls(1, 3));
    expect((await rows()).map((r) => r.id)).toEqual(['log1', 'log2']);
  });

  it('outro PC da mesma conta com menos pulls da mesma noite não apaga os que faltam nele', async () => {
    const a = await login(1, 'A');
    await publish(a, 'wcl1', pulls(1, 8));
    expect(await (await begin(a, 'wcl1', pulls(1, 5))).json()).toMatchObject({ behind: true, exists: true });
    const r = await commit(a, 'wcl1', pulls(1, 5));
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ error: 'behind' });
    expect(JSON.parse((await env.DB.nights(G))[0].entry).pullKeys).toEqual(pulls(1, 8));
    expect(names()).toEqual(['wcl1/p/wcl1-1', 'wcl1/report']);
    // com os mesmos pulls (reanálise) ou mais, grava
    expect((await publish(a, 'wcl1', pulls(1, 8, ULA, 900))).status).toBe(200);
    expect((await publish(a, 'wcl1', pulls(1, 9))).status).toBe(200);
  });

  it('o mesmo report do WCL antes do primeiro commit: quem começou fica com a noite', async () => {
    const [a, b] = [await login(1, 'A'), await login(2, 'B')];
    const rs = await Promise.all([begin(a, 'wcl1', pulls(1, 2)), begin(b, 'wcl1', pulls(1, 2))]);
    expect(rs.map((r) => r.status)).toEqual([200, 409]);
    expect(await rs[1].json()).toMatchObject({ error: 'conflict', conflict: { night: 'wcl1', by: 'A', pulls: null } });
    expect((await put(b, 'wcl1', 'report', 'de B')).status).toBe(409);
    await put(a, 'wcl1', 'report', 'de A');
    await put(a, 'wcl1', 'p/wcl1-1');
    expect((await commit(b, 'wcl1', pulls(1, 2))).status).toBe(409);
    expect((await commit(a, 'wcl1', pulls(1, 2))).status).toBe(200);
    expect(new TextDecoder().decode(files.map.get(`g/${G}/n/wcl1/report.json.gz`))).toBe('de A');
  });

  it('quem escolhe substituir toma a noite de um envio parado', async () => {
    const [a, b] = [await login(1, 'A'), await login(2, 'B')];
    await begin(a, 'wcl1', pulls(1, 2));
    expect((await publish(b, 'wcl1', pulls(1, 2), { replace: 'wcl1' })).status).toBe(200);
    expect((await rows())[0]).toMatchObject({ by: 'B' });
  });

  it('o envio que acaba em conflito não deixa arquivos', async () => {
    const [a, b] = [await login(1, 'A'), await login(2, 'B')];
    await begin(a, 'aaaa', pulls(1, 1));
    await begin(b, 'bbbb', pulls(1, 1));
    for (const [s, n] of [[a, 'aaaa'], [b, 'bbbb']] as const) {
      await put(s, n, 'report');
      await put(s, n, `p/${n}-1`);
    }
    expect((await commit(a, 'aaaa', pulls(1, 1))).status).toBe(200);
    expect((await commit(b, 'bbbb', pulls(1, 1))).status).toBe(409);
    expect(names()).toEqual(['aaaa/p/aaaa-1', 'aaaa/report']);
    expect(await env.DB.uploads(G)).toEqual([]);
  });

  it('o envio abandonado sai no begin seguinte, depois de 2 h; o arquivo de uma noite publicada fica', async () => {
    const a = await login(1, 'A');
    await publish(a, 'aaaa', pulls(1, 2));
    await begin(a, 'aaaa', pulls(1, 3), { parts: ['report', 'p/aaaa-1', 'p/aaaa-9'] });
    await put(a, 'aaaa', 'p/aaaa-9');
    await begin(a, 'bbbb', pulls(200, 201));
    await put(a, 'bbbb', 'report');
    vi.useFakeTimers({ now: Date.now() + 3 * 3600_000 });
    try {
      await begin(a, 'cccc', pulls(400, 401));
    } finally {
      vi.useRealTimers();
    }
    expect(names()).toEqual(['aaaa/p/aaaa-1', 'aaaa/report']);
    expect((await env.DB.uploads(G)).map((u) => u.night_id)).toEqual(['cccc']);
  });

  it('um commit no instante em que o oficial troca o link não traz o antigo de volta', async () => {
    const [gm, b] = [await login(1, 'Gm', 'GuildMaster'), await login(2, 'B')];
    const old = ((await (await publish(gm, 'aaaa', pulls(1, 2))).json()) as { key: string }).key;
    const save = env.DB.saveGuild;
    let fresh = '';
    env.DB.saveGuild = async (g) => {
      if (!fresh) fresh = ((await (await call('POST', `/api/g/${G}/key`, gm, {})).json()) as { key: string }).key;
      return save(g);
    };
    const after = ((await (await publish(b, 'bbbb', pulls(200, 201))).json()) as { key: string }).key;
    expect(after).toBe(fresh);
    expect(after).not.toBe(old);
  });

  it('dois primeiros envios da guilda ficam com a mesma chave', async () => {
    const [a, b] = [await login(1, 'A'), await login(2, 'B')];
    for (const [s, n] of [[a, 'aaaa'], [b, 'bbbb']] as const) for (const p of ['report', `p/${n}-1`]) await put(s, n, p);
    const rs = await Promise.all([commit(a, 'aaaa', pulls(1, 2)), commit(b, 'bbbb', pulls(200, 201))]);
    const [x, y] = await Promise.all(rs.map(async (r) => ((await r.json()) as { key: string }).key));
    expect(x).toBeTruthy();
    expect(x).toBe(y);
  });

  it('recusa pulls ou nomes fora do formato', async () => {
    const a = await login(1, 'A');
    expect((await begin(a, 'aaaa', ['3421:16'])).status).toBe(400);
    expect((await begin(a, 'aaaa', pulls(1, 1), { roster: ['Fulano'] })).status).toBe(400);
    expect((await begin(a, 'aaaa', pulls(1, 1), { parts: ['../x'] })).status).toBe(400);
  });
});
