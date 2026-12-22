// De quem é a vez de enviar (docs/designs/raid-turn.md, entrega B): em memória, num SQLite com o
// `schema.sql` e, com `WRANGLER=<pasta do pacote>`, no D1 local, que é onde a transação é de verdade.

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { handle, signSession, type Env, type Rank } from './api';
import { memoryBlobs, memoryDb, type Db } from './stores';
import { localD1, sqliteDb } from './testDb';
import type { TurnAnswer } from './turn';

const G = 1001;
const SECRET = 'segredo-de-teste';
const T0 = Date.UTC(2026, 11, 2, 23, 30);
const MIN = 60_000;
const S = 1_000;
const GROUP = ['aaaaaaa1', 'aaaaaaa2', 'aaaaaaa3', 'aaaaaaa4'];
const ALTS = ['bbbbbbb1', 'bbbbbbb2', 'bbbbbbb3', 'bbbbbbb4'];
const DISCORD = 'discord:0123456789abcdef';
const at = (n: number) => T0 + n * 10 * MIN;
const dev = (n: number) => String(n).padStart(16, '0');

const d1Local = process.env.WRANGLER ? await localD1(process.env.WRANGLER) : null;
afterAll(async () => void (await d1Local?.close()));
const makers: [string, () => Db | Promise<Db>][] = [
  ['memória', memoryDb],
  ['SQLite com o schema.sql', sqliteDb],
  ...(d1Local ? ([['D1 local', d1Local.make]] as [string, () => Promise<Db>][]) : []),
];

describe.each(makers)('a vez de enviar (%s)', (_name, make) => {
  let env: Env;
  let now = 0;
  beforeEach(async () => {
    env = { DB: await make(), FILES: memoryBlobs(), SESSION_SECRET: SECRET };
    now = at(1) + 5 * MIN;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    return () => void vi.restoreAllMocks();
  });

  /** Um app: a conta, o PC e de onde vem o log. */
  interface App {
    s: string;
    d: number;
    source?: 'log' | 'wcl';
    roster?: string[];
  }
  const app = async (u: number, n: string, x: Partial<App> & { rank?: Rank } = {}): Promise<App> => ({ s: await signSession(SECRET, { u, n, g: { [G]: x.rank ?? 'Member' }, e: T0 + 48 * 60 * MIN }), d: u, ...x });
  const post = (path: string, s: string, body: unknown) =>
    handle(new Request(`https://t/api/g/${G}/${path}`, { method: 'POST', headers: { authorization: `Bearer ${s}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }), env);
  const ask = async <T = TurnAnswer>(a: App, action: string, pull: number, job = DISCORD) =>
    (await (await post('turn', a.s, { action, job, pull: at(pull), device: dev(a.d), roster: a.roster ?? GROUP, source: a.source ?? 'log' })).json()) as T;

  it('dois pedidos juntos dão um responsável, e o outro sabe quem é', async () => {
    const [a, b] = [await app(1, 'Ana'), await app(2, 'Bia')];
    const r = await Promise.all([ask(a, 'take', 1), ask(b, 'take', 1)]);
    expect(r.map((x) => x.role).sort()).toEqual(['holder', 'reserve']);
    const names = new Set(r.map((x) => x.by));
    expect(names.size).toBe(1);
    expect(r.find((x) => x.role === 'reserve')).toMatchObject({ sent: false, waiting: false });
  });

  it('entregue: "já saiu" para qualquer um, e o próximo pull continua com a mesma pessoa', async () => {
    const [a, b] = [await app(1, 'Ana'), await app(2, 'Bia')];
    await ask(a, 'take', 1);
    await ask(a, 'done', 1);
    expect(await ask(b, 'take', 1)).toMatchObject({ role: 'reserve', sent: true, by: 'Ana', at: now, retry: null });
    now += 10 * MIN;
    // o reserva analisou antes: espera a Ana, que chega em seguida
    expect(await ask(b, 'take', 2)).toMatchObject({ role: 'reserve', sent: false, waiting: true });
    now += 20 * S;
    expect(await ask(a, 'take', 2)).toMatchObject({ role: 'holder', sent: false, reserves: 1 });
  });

  it('sem sinal do responsável, o reserva assume só depois de 90 s', async () => {
    const [a, b] = [await app(1, 'Ana'), await app(2, 'Bia')];
    await ask(a, 'take', 1);
    await ask(a, 'done', 1);
    now += 10 * MIN;
    const first = await ask(b, 'take', 2);
    expect(first).toMatchObject({ role: 'reserve', waiting: true });
    expect(first.retry).toBeLessThanOrEqual(45 * S);
    now += 89 * S;
    expect((await ask(b, 'take', 2)).role).toBe('reserve');
    now += 1 * S;
    expect(await ask(b, 'take', 2)).toMatchObject({ role: 'holder', took: { from: 'Ana', why: 'silent' } });
    // a Ana volta e é reserva
    expect(await ask(a, 'take', 2)).toMatchObject({ role: 'reserve', by: 'Bia' });
  });

  it('um pull novo no meio da espera não recomeça a contagem', async () => {
    const [a, b] = [await app(1, 'Ana'), await app(2, 'Bia')];
    await ask(a, 'take', 1);
    await ask(a, 'done', 1);
    now += 10 * MIN;
    await ask(b, 'take', 2);
    now += 60 * S;
    await ask(b, 'take', 3);
    now += 30 * S;
    expect(await ask(b, 'take', 2)).toMatchObject({ role: 'holder', took: { why: 'silent' } });
  });

  it('começou e travou: 4 min, e cada sinal do envio conta de novo', async () => {
    const [a, b] = [await app(1, 'Ana'), await app(2, 'Bia')];
    await ask(a, 'take', 1);
    now += 3 * MIN;
    await ask(a, 'take', 1);
    now += 3 * MIN;
    expect(await ask(b, 'take', 1)).toMatchObject({ role: 'reserve', waiting: false });
    now += 1 * MIN;
    expect(await ask(b, 'take', 1)).toMatchObject({ role: 'holder', took: { from: 'Ana', why: 'stuck' } });
  });

  it('dois reservas no mesmo instante: só um assume', async () => {
    const [a, b, c] = [await app(1, 'Ana'), await app(2, 'Bia'), await app(3, 'Caio')];
    await ask(a, 'take', 1);
    now += 10 * MIN;
    await Promise.all([ask(b, 'take', 2), ask(c, 'take', 2)]);
    now += 90 * S;
    const r = await Promise.all([ask(b, 'take', 2), ask(c, 'take', 2)]);
    expect(r.map((x) => x.role).sort()).toEqual(['holder', 'reserve']);
    expect(r[0].turn.epoch).toBe(r[1].turn.epoch);
  });

  it('o log do PC ganha do Warcraft Logs, menos no pull que ele já começou', async () => {
    const [w, l] = [await app(1, 'Ana', { source: 'wcl' }), await app(2, 'Bia')];
    await ask(w, 'take', 1);
    expect((await ask(l, 'take', 1)).role).toBe('reserve');
    await ask(w, 'done', 1);
    expect(await ask(l, 'take', 2)).toMatchObject({ role: 'holder', took: { from: 'Ana', why: 'log' } });
    expect((await ask(w, 'take', 3)).role).toBe('reserve');
  });

  it('a mesma conta em dois PCs são dois apps', async () => {
    const pc1 = await app(1, 'Ana');
    const pc2 = { ...pc1, d: 9 };
    expect((await ask(pc1, 'take', 1)).role).toBe('holder');
    expect((await ask(pc2, 'take', 1)).role).toBe('reserve');
  });

  it('assumir com um clique troca na hora, e só naquele serviço', async () => {
    const [a, b] = [await app(1, 'Ana'), await app(2, 'Bia')];
    await ask(a, 'take', 1);
    await ask(a, 'take', 1, 'site');
    expect(await ask(b, 'claim', 1)).toMatchObject({ role: 'holder', took: { from: 'Ana', why: 'claim' } });
    expect(await ask(a, 'look', 1)).toMatchObject({ role: 'reserve', by: 'Bia', since: now });
    expect((await ask(a, 'look', 1, 'site')).role).toBe('holder');
  });

  it('sair passa a vez a quem ficou; o último manda o resumo, uma vez', async () => {
    const [a, b] = [await app(1, 'Ana'), await app(2, 'Bia')];
    await ask(a, 'take', 1);
    await ask(b, 'take', 1);
    await ask(a, 'done', 1);
    expect(await ask(a, 'leave', 1)).toEqual({ others: true });
    expect(await ask(b, 'take', 2)).toMatchObject({ role: 'holder', took: { from: null, why: 'free' } });
    await ask(b, 'done', 2);
    expect(await ask(b, 'leave', 2)).toEqual({ others: false });
    expect(await ask(b, 'recap', 2)).toMatchObject({ role: 'holder' });
    expect(await ask(a, 'recap', 1)).toMatchObject({ role: 'reserve', sent: true });
    // a raide voltou da pausa: outro resumo
    expect(await ask(a, 'recap', 3)).toMatchObject({ role: 'holder' });
  });

  it('dois resumos ao mesmo tempo: um só, mesmo sem ninguém ter enviado pull', async () => {
    const [a, b] = [await app(1, 'Ana'), await app(2, 'Bia')];
    const r = await Promise.all([ask(a, 'recap', 5), ask(b, 'recap', 5)]);
    expect(r.map((x) => x.role).sort()).toEqual(['holder', 'reserve']);
  });

  it('o envio falhou e o pull seguinte saiu: o que falhou não conta como enviado, e o reserva manda', async () => {
    const [a, b] = [await app(1, 'Ana'), await app(2, 'Bia')];
    await ask(a, 'take', 8);
    await ask(b, 'take', 8);
    await ask(a, 'fail', 8);
    await ask(a, 'take', 9);
    await ask(a, 'done', 9);
    expect(await ask(b, 'take', 8)).toMatchObject({ role: 'holder', sent: false, took: { from: 'Ana', why: 'stuck' } });
    await ask(b, 'done', 8);
    expect(await ask(b, 'take', 8)).toMatchObject({ sent: true });
    expect(await ask(b, 'take', 9)).toMatchObject({ sent: true });
  });

  it('pulou um pull sem avisar (o app reabriu, ou não o viu): fica para o reserva, no Discord', async () => {
    const [a, b] = [await app(1, 'Ana'), await app(2, 'Bia')];
    for (const job of [DISCORD, 'site']) {
      await ask(a, 'take', 8, job);
      await ask(b, 'take', 8, job);
      await ask(a, 'take', 9, job);
      await ask(a, 'done', 9, job);
    }
    // no site o envio do 9 já leva o 8
    expect(await ask(b, 'take', 8, 'site')).toMatchObject({ role: 'reserve', sent: true });
    expect(await ask(b, 'take', 8)).toMatchObject({ role: 'holder', sent: false });
  });

  it('assumir no meio de um envio: o pull em andamento espera a entrega, a desistência ou os 4 min', async () => {
    const [a, b] = [await app(1, 'Ana'), await app(2, 'Bia')];
    await ask(a, 'take', 1);
    await ask(b, 'claim', 1);
    expect(await ask(b, 'take', 1)).toMatchObject({ role: 'holder', sent: false, retry: 5 * S });
    await ask(a, 'done', 1);
    expect(await ask(b, 'take', 1)).toMatchObject({ sent: true });
    // desistiu: a pergunta logo antes de mandar respondeu "não é mais você"
    await ask(b, 'take', 2);
    await ask(a, 'claim', 2);
    expect((await ask(a, 'take', 2)).retry).toBe(5 * S);
    expect((await ask(b, 'take', 2)).role).toBe('reserve');
    expect((await ask(a, 'take', 2)).retry).toBeNull();
    // sumiu
    await ask(b, 'claim', 2);
    expect((await ask(b, 'take', 2)).retry).toBe(5 * S);
    now += 4 * MIN;
    expect((await ask(b, 'take', 2)).retry).toBeNull();
  });

  it('um sinal do responsável no instante da troca vale mais que o silêncio', async () => {
    const [a, b] = [await app(1, 'Ana'), await app(2, 'Bia')];
    await ask(a, 'take', 1);
    await ask(a, 'done', 1);
    now += 10 * MIN;
    await ask(b, 'take', 2);
    now += 90 * S;
    // a Ana pede entre a leitura e a gravação da Bia
    const update = env.DB.updateTurn;
    env.DB.updateTurn = async (...x) => {
      env.DB.updateTurn = update;
      await ask(a, 'take', 2);
      return update(...x);
    };
    expect(await ask(b, 'take', 2)).toMatchObject({ role: 'reserve', by: 'Ana' });
  });

  it('split: dois grupos ao mesmo tempo têm cada um o seu responsável', async () => {
    const [a, b] = [await app(1, 'Ana'), await app(2, 'Bia', { roster: ALTS })];
    const r = await Promise.all([ask(a, 'take', 1), ask(b, 'take', 1)]);
    expect(r.map((x) => x.role)).toEqual(['holder', 'holder']);
    expect(new Set(r.map((x) => x.turn.slot))).toEqual(new Set([0, 1]));
  });

  it('a raide que cruza o meio-dia UTC continua a mesma; a do dia seguinte é outra', async () => {
    const [a, b] = [await app(1, 'Ana'), await app(2, 'Bia')];
    // de 11h50 a 12h10 UTC
    const near = (12 * 60 - 10 - 23 * 60 - 30) / 10;
    await ask(a, 'take', near);
    expect((await ask(b, 'take', near + 2)).role).toBe('reserve');
    expect((await ask(b, 'take', near + 24 * 6)).role).toBe('holder');
  });

  it('pedido malformado ou de fora da guilda é recusado', async () => {
    const a = await app(1, 'Ana');
    expect((await post('turn', a.s, { action: 'take', job: 'x', pull: at(1), device: dev(1), roster: GROUP, source: 'log' })).status).toBe(400);
    expect((await post('turn', a.s, { action: 'take', job: 'site', pull: 5, device: dev(1), roster: GROUP, source: 'log' })).status).toBe(400);
    const out = await app(8, 'X', { rank: 'NonMember' });
    expect((await post('turn', out.s, { action: 'take', job: 'site', pull: at(1), device: dev(1), roster: GROUP, source: 'log' })).status).toBe(403);
  });

  // ---------------------------------------------------------------- o site

  const keys = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `3421:16:${at(from + i)}`);
  const proof = (a: App, r: TurnAnswer, pull: number) => ({ ...r.turn, device: dev(a.d), pull: at(pull) });
  const night = (k: string[], x: object) => ({ raidDay: '2026-12-02', bosses: ['3421:16'], pullKeys: k, roster: GROUP, ...x });
  const begin = (a: App, id: string, k: string[], x: object = {}) => post('begin', a.s, night(k, { night: id, size: 9, parts: ['report'], ...x }));
  const put = (a: App, id: string) =>
    handle(new Request(`https://t/api/g/${G}/blob?night=${id}&part=report`, { method: 'PUT', headers: { authorization: `Bearer ${a.s}`, 'content-length': '6' }, body: 'report' }), env);
  const commit = (a: App, id: string, k: string[], x: object = {}) =>
    post('commit', a.s, night(k, { night: id, entry: { title: 'x', raidStartMs: Number(k[0].split(':')[2]), pulls: k.length }, pulls: [], size: 9, prefs: { 'wipe-cause:x': 'v' }, guild: { name: 'G', serverName: 'S', region: 'US' }, ...x }));
  const rows = async () => (await env.DB.nights(G)).map((n) => ({ id: n.night_id, by: n.publisher_name, run: JSON.parse(n.entry).run as string })).sort((x, y) => x.id.localeCompare(y.id));

  it('quem assume manda só o que falta, como outra parte da mesma noite, mesmo com o mesmo report do WCL', async () => {
    const [a, b] = [await app(1, 'Ana'), await app(2, 'Bia')];
    const ta = proof(a, await ask(a, 'take', 2, 'site'), 2);
    await begin(a, 'wcl1', keys(1, 2), { turn: ta });
    await put(a, 'wcl1');
    expect((await commit(a, 'wcl1', keys(1, 2), { turn: ta })).status).toBe(200);
    expect(await ask(b, 'take', 2, 'site')).toMatchObject({ sent: true });

    const tb = proof(b, await ask(b, 'claim', 3, 'site'), 3);
    const g = (await (await begin(b, 'wcl1', keys(1, 3), { turn: tb, size: 1 })).json()) as { night: string; covered: string[]; exists: boolean };
    expect(g).toMatchObject({ covered: keys(1, 2), exists: false });
    expect(g.night).not.toBe('wcl1');
    await begin(b, g.night, keys(3, 3), { turn: tb });
    await put(b, g.night);
    expect((await commit(b, g.night, keys(3, 3), { turn: tb })).status).toBe(200);
    expect(await rows()).toEqual([
      { id: 'wcl1', by: 'Ana', run: 'wcl1' },
      { id: g.night, by: 'Bia', run: 'wcl1' },
    ]);
    // de novo, com o id do histórico: cai na mesma parte
    expect(await (await begin(b, 'wcl1', keys(1, 4), { turn: tb, size: 1 })).json()).toMatchObject({ night: g.night, exists: true });
    // e à mão, sem a vez, segue a pergunta de sempre
    expect((await begin(b, 'wcl1', keys(1, 4), { size: 1 })).status).toBe(409);
  });

  it('quem perdeu a vez no meio do envio não grava: 409 turn, e os arquivos dele saem', async () => {
    const [a, b] = [await app(1, 'Ana'), await app(2, 'Bia')];
    const ta = proof(a, await ask(a, 'take', 1, 'site'), 1);
    await begin(a, 'log1', keys(1, 1), { turn: ta });
    await put(a, 'log1');
    await ask(b, 'claim', 1, 'site');
    const r = await commit(a, 'log1', keys(1, 1), { turn: ta });
    expect([r.status, ((await r.json()) as { error: string }).error]).toEqual([409, 'turn']);
    expect(await rows()).toEqual([]);
    expect((env.FILES as ReturnType<typeof memoryBlobs>).map.size).toBe(0);
    expect((await begin(a, 'log1', keys(1, 1), { turn: ta })).status).toBe(409);
  });

  it('outro PC da mesma conta assumiu: quem perdeu não apaga os arquivos dele', async () => {
    const pc1 = await app(1, 'Ana');
    const pc2 = { ...pc1, d: 9 };
    const t1 = proof(pc1, await ask(pc1, 'take', 1, 'site'), 1);
    await begin(pc1, 'wcl1', keys(1, 1), { turn: t1 });
    const t2 = proof(pc2, await ask(pc2, 'claim', 1, 'site'), 1);
    await begin(pc2, 'wcl1', keys(1, 1), { turn: t2 });
    await put(pc2, 'wcl1');
    expect((await commit(pc1, 'wcl1', keys(1, 1), { turn: t1 })).status).toBe(409);
    expect((env.FILES as ReturnType<typeof memoryBlobs>).map.size).toBe(1);
    expect((await commit(pc2, 'wcl1', keys(1, 1), { turn: t2 })).status).toBe(200);
  });

  it('a troca depois da conferência ainda barra a gravação', async () => {
    const [a, b] = [await app(1, 'Ana'), await app(2, 'Bia')];
    const ta = proof(a, await ask(a, 'take', 1, 'site'), 1);
    await begin(a, 'log1', keys(1, 1), { turn: ta });
    await put(a, 'log1');
    // a Bia assume entre a primeira conferência do commit e a gravação da noite
    const save = env.DB.saveGuild;
    env.DB.saveGuild = async (g) => {
      const row = await save(g);
      await ask(b, 'claim', 1, 'site');
      return row;
    };
    expect((await commit(a, 'log1', keys(1, 1), { turn: ta })).status).toBe(409);
    expect(await rows()).toEqual([]);
    expect(await ask(b, 'look', 1, 'site')).toMatchObject({ role: 'holder', sent: false });
  });

  it('ajustes de tela: os do oficial ficam; os de um membro só valem antes', async () => {
    const [m, o] = [await app(1, 'Ana'), await app(2, 'Oto', { rank: 'Officer' })];
    const send = async (a: App, id: string, n: number, v: string) => {
      await begin(a, id, keys(n, n));
      await put(a, id);
      expect((await commit(a, id, keys(n, n), { prefs: { 'wipe-cause:x': v } })).status).toBe(200);
    };
    const seen = async () => {
      const r = await handle(new Request('https://t/api/invoke', { method: 'POST', headers: { authorization: `Bearer ${m.s}`, 'x-wipe-guild': String(G) }, body: JSON.stringify({ cmd: 'share_prefs_get' }) }), env);
      const st = (await (await post('status', m.s, {})).json()) as { prefsBy: { name: string; officer: boolean } };
      return [await r.json(), st.prefsBy.name, st.prefsBy.officer];
    };
    await send(m, 'a1', 1, 'membro');
    expect(await seen()).toEqual([{ 'wipe-cause:x': 'membro' }, 'Ana', false]);
    await send(o, 'b1', 2, 'oficial');
    await send(m, 'a2', 3, 'membro de novo');
    expect(await seen()).toEqual([{ 'wipe-cause:x': 'oficial' }, 'Oto', true]);
    expect((await post('prefs', m.s, { prefs: { 'wipe-cause:x': 'z' } })).status).toBe(403);
    expect((await post('prefs', o.s, { prefs: { 'wipe-cause:x': 'z' } })).status).toBe(200);
    expect((await seen())[0]).toEqual({ 'wipe-cause:x': 'z' });
  });
});
