import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { guildKey, handle, readSession, signSession, type Env, type Rank } from './api';
import { memoryBlobs, memoryDb } from './stores';

const SECRET = 'segredo-de-teste';
const G = 1001;

/** O WCL de mentira: cada token é um usuário com as guildas e os ranks dados. */
const users: Record<string, { id: number; name: string; guilds: { id: number; rank: Rank }[] }> = {
  tokGm: { id: 1, name: 'Gm', guilds: [{ id: G, rank: 'GuildMaster' }] },
  tokMember: { id: 2, name: 'Raider', guilds: [{ id: G, rank: 'Member' }, { id: 77, rank: 'Applicant' }] },
  tokOther: { id: 3, name: 'Outsider', guilds: [{ id: 555, rank: 'Member' }] },
};

let env: Env & { DB: ReturnType<typeof memoryDb>; FILES: ReturnType<typeof memoryBlobs> };

beforeEach(() => {
  env = { DB: memoryDb(), FILES: memoryBlobs(), SESSION_SECRET: SECRET, WCL_API: 'https://wcl.test/api' };
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const u = users[String((init.headers as Record<string, string>).authorization).replace('Bearer ', '')];
    if (!u) return new Response('{}', { status: 401 });
    const guilds = u.guilds.map((g) => ({ id: g.id, name: `Guild ${g.id}`, server: { slug: 'azralon', name: 'Azralon', region: { slug: 'us' } }, currentUserRank: g.rank }));
    return new Response(JSON.stringify({ data: { userData: { currentUser: { id: u.id, name: u.name, guilds } } } }));
  });
});
afterEach(() => vi.unstubAllGlobals());

const call = (method: string, path: string, opts: { body?: unknown; raw?: ArrayBuffer; headers?: Record<string, string> } = {}) =>
  handle(
    new Request(`https://site.test${path}`, {
      method,
      headers: { ...(opts.raw ? { 'content-length': String(opts.raw.byteLength) } : { 'content-type': 'application/json' }), ...opts.headers },
      body: opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body)),
    }),
    env,
  );

async function login(token: string) {
  const r = await call('POST', '/api/session', { body: { token } });
  return (await r.json()) as { session: string; guilds: { id: number; rank: Rank; admin: boolean }[]; error?: string };
}
const auth = (session: string) => ({ authorization: `Bearer ${session}` });
const bytes = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;

async function publish(session: string, night = 'abc123', pulls = ['f00d-12']) {
  const h = auth(session);
  expect((await call('POST', `/api/g/${G}/begin`, { body: { night, size: 300 }, headers: h })).status).toBe(200);
  for (const part of ['report', 'trend', ...pulls.map((p) => `p/${p}`)]) {
    const r = await call('PUT', `/api/g/${G}/blob?night=${night}&part=${encodeURIComponent(part)}`, { raw: bytes(`${part} de ${night}`), headers: h });
    expect(r.status).toBe(200);
  }
  const r = await call('POST', `/api/g/${G}/commit`, {
    body: { night, entry: { title: 'Ula\'tek Mythic', raidStartMs: 1000 }, pulls, size: 300, prefs: { 'wipe-cause:x': '1' }, guild: { name: 'Dynamic', serverName: 'Azralon', region: 'US' } },
    headers: h,
  });
  expect(r.status).toBe(200);
  return ((await r.json()) as { key: string }).key;
}

const invoke = (cmd: string, args: Record<string, unknown>, headers: Record<string, string>) => call('POST', '/api/invoke', { body: { cmd, args }, headers: { 'x-wipe-guild': String(G), ...headers } });

describe('sessão', () => {
  it('guarda só as guildas de que a pessoa é membro, com o rank', async () => {
    const s = await login('tokMember');
    expect(s.guilds.map((g) => [g.id, g.rank, g.admin])).toEqual([[G, 'Member', false]]);
    expect((await readSession(SECRET, s.session))?.g).toEqual({ [G]: 'Member' });
  });

  it('recusa token que o WCL não aceita', async () => {
    expect((await call('POST', '/api/session', { body: { token: 'x' } })).status).toBe(401);
  });

  it('não aceita sessão adulterada nem vencida', async () => {
    const s = await signSession(SECRET, { u: 2, n: 'Raider', g: { [G]: 'Member' }, e: Date.now() + 1000 });
    const [body] = s.split('.');
    expect(await readSession(SECRET, `${body}.xxx`)).toBeNull();
    expect(await readSession('outro', s)).toBeNull();
    expect(await readSession(SECRET, s, Date.now() + 5000)).toBeNull();
  });
});

describe('publicar e ver', () => {
  it('membro publica; o link com a chave mostra a noite e o replay', async () => {
    const { session } = await login('tokMember');
    const key = await publish(session);
    const k = { 'x-wipe-guild-key': key };

    const list = (await (await invoke('history_list', {}, k)).json()) as { id: string; publishedBy: string; logExists: boolean }[];
    expect(list.map((e) => [e.id, e.publishedBy, e.logExists])).toEqual([['abc123', 'Raider', false]]);

    const report = await invoke('history_load', { id: 'abc123' }, k);
    expect(report.headers.get('content-encoding')).toBe('gzip');
    expect(await report.text()).toBe('report de abc123');
    expect(await (await invoke('fight_replay', { night: 'abc123', pull: 'f00d-12' }, k)).text()).toBe('p/f00d-12 de abc123');
    expect(await (await invoke('share_prefs_get', {}, k)).json()).toEqual({ 'wipe-cause:x': '1' });
    expect(((await (await invoke('fight_replay', { night: 'abc123', pull: 'f00d-99' }, k)).json()) as { error: string }).error).toBe('no_replay');
  });

  it('sem chave, com chave errada ou de fora da guilda: 403', async () => {
    await publish((await login('tokMember')).session);
    expect((await invoke('history_list', {}, {})).status).toBe(403);
    expect((await invoke('history_list', {}, { 'x-wipe-guild-key': 'errada' })).status).toBe(403);
    expect((await invoke('history_list', {}, auth((await login('tokOther')).session))).status).toBe(403);
    // membro logado vê sem a chave
    expect((await invoke('history_list', {}, auth((await login('tokGm')).session))).status).toBe(200);
  });

  it('quem não é da guilda não publica', async () => {
    const { session } = await login('tokOther');
    expect((await call('POST', `/api/g/${G}/begin`, { body: { night: 'abc123', size: 10 }, headers: auth(session) })).status).toBe(403);
  });

  it('noite sem commit não aparece; commit sem a análise é recusado', async () => {
    const h = auth((await login('tokMember')).session);
    await call('PUT', `/api/g/${G}/blob?night=n1&part=trend`, { raw: bytes('x'), headers: h });
    const c = await call('POST', `/api/g/${G}/commit`, { body: { night: 'n1', entry: {}, pulls: [], size: 1, guild: { name: 'D', serverName: '', region: '' } }, headers: h });
    expect(c.status).toBe(400);
    expect(env.DB.rows).toHaveLength(0);
  });

  it('recusa caminho de arquivo fora do padrão', async () => {
    const h = auth((await login('tokMember')).session);
    for (const part of ['../x', 'p/../../x', 'outro']) expect((await call('PUT', `/api/g/${G}/blob?night=n1&part=${encodeURIComponent(part)}`, { raw: bytes('x'), headers: h })).status).toBe(400);
  });

  it('respeita o limite da guilda', async () => {
    env.GUILD_QUOTA_BYTES = '500';
    const { session } = await login('tokMember');
    await publish(session, 'n1');
    const r = await call('POST', `/api/g/${G}/begin`, { body: { night: 'n2', size: 300 }, headers: auth(session) });
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ error: 'quota', used: 300, quota: 500 });
    // republicar a mesma noite não conta duas vezes
    expect((await call('POST', `/api/g/${G}/begin`, { body: { night: 'n1', size: 400 }, headers: auth(session) })).status).toBe(200);
  });

  it('replay que falhou ao republicar fica com a versão anterior', async () => {
    const { session } = await login('tokMember');
    await publish(session, 'n1', ['aa-1', 'aa-2']);
    const h = auth(session);
    await call('PUT', `/api/g/${G}/blob?night=n1&part=report`, { raw: bytes('nova'), headers: h });
    const r = await call('POST', `/api/g/${G}/commit`, { body: { night: 'n1', entry: {}, pulls: [], keep: ['aa-1', 'aa-2'], size: 10, guild: { name: 'D', serverName: '', region: '' } }, headers: h });
    expect(r.status).toBe(200);
    expect([...env.FILES.map.keys()].filter((k) => k.includes('/p/')).sort()).toEqual([`g/${G}/n/n1/p/aa-1.json.gz`, `g/${G}/n/n1/p/aa-2.json.gz`]);
    expect(JSON.parse(env.DB.rows[0].pulls)).toEqual(['aa-1', 'aa-2']);
    // o uso da guilda conta os replays que ficaram
    expect(env.DB.rows[0].size).toBe(10 + 2 * bytes('p/aa-1 de n1').byteLength);
  });

  it('republicar tira os replays que não vieram de novo', async () => {
    const { session } = await login('tokMember');
    await publish(session, 'n1', ['aa-1', 'aa-2']);
    await publish(session, 'n1', ['aa-1']);
    expect([...env.FILES.map.keys()].filter((k) => k.includes('/p/'))).toEqual([`g/${G}/n/n1/p/aa-1.json.gz`]);
    expect(env.DB.rows).toHaveLength(1);
  });
});

describe('administrar', () => {
  it('só quem publicou ou um oficial apaga', async () => {
    const member = (await login('tokMember')).session;
    const gm = (await login('tokGm')).session;
    await publish(gm, 'n1');
    expect((await call('DELETE', `/api/g/${G}/n/n1`, { headers: auth(member) })).status).toBe(403);
    await publish(member, 'n2');
    expect((await call('DELETE', `/api/g/${G}/n/n2`, { headers: auth(member) })).status).toBe(200);
    expect((await call('DELETE', `/api/g/${G}/n/n1`, { headers: auth(gm) })).status).toBe(200);
    expect(env.FILES.map.size).toBe(0);
    expect(env.DB.rows).toHaveLength(0);
  });

  it('chave nova invalida o link antigo; só oficial troca', async () => {
    const member = (await login('tokMember')).session;
    const gm = (await login('tokGm')).session;
    const old = await publish(member);
    expect((await call('POST', `/api/g/${G}/key`, { headers: auth(member) })).status).toBe(403);
    const { key } = (await (await call('POST', `/api/g/${G}/key`, { headers: auth(gm) })).json()) as { key: string };
    expect(key).not.toBe(old);
    expect((await invoke('history_list', {}, { 'x-wipe-guild-key': old })).status).toBe(403);
    expect((await invoke('history_list', {}, { 'x-wipe-guild-key': key })).status).toBe(200);
  });

  it('status mostra a chave atual, o uso e quem é oficial', async () => {
    const member = (await login('tokMember')).session;
    const key = await publish(member);
    const st = (await (await call('POST', `/api/g/${G}/status`, { headers: auth(member) })).json()) as { key: string; admin: boolean; used: number; nights: unknown[] };
    expect(st).toMatchObject({ key, admin: false, used: 300 });
    expect(st.nights).toHaveLength(1);
    expect(key).toBe(await guildKey(SECRET, G, env.DB.guilds.get(G)!.salt!));
  });

  it('responde ao preflight do CORS', async () => {
    const r = await call('OPTIONS', '/api/invoke');
    expect(r.status).toBe(204);
    expect(r.headers.get('access-control-allow-headers')).toContain('x-wipe-guild-key');
  });
});

describe('a mesma noite de duas pessoas', () => {
  const day = { raidDay: '2026-11-30', bosses: ['3421:16'] };
  const begin = (session: string, night: string, extra: Record<string, unknown> = {}) =>
    call('POST', `/api/g/${G}/begin`, { body: { night, size: 300, ...day, ...extra }, headers: auth(session) });

  async function publishDay(session: string, night: string, extra: Record<string, unknown> = {}, pulls = [`${night}-1`]) {
    const h = auth(session);
    for (const part of ['report', 'trend', ...pulls.map((p) => `p/${p}`)]) await call('PUT', `/api/g/${G}/blob?night=${night}&part=${encodeURIComponent(part)}`, { raw: bytes(part), headers: h });
    return call('POST', `/api/g/${G}/commit`, {
      body: { night, entry: { title: 'Ula\'tek', pulls: 12, kills: 1 }, pulls, size: 300, guild: { name: 'Dynamic', serverName: 'Azralon', region: 'US' }, ...day, ...extra },
      headers: h,
    });
  }
  const nights = async () => (await env.DB.nights(G)).map((n) => [n.night_id, n.publisher_name]);

  it('a segunda pessoa recebe o conflito, com quem publicou e os pulls', async () => {
    const gm = (await login('tokGm')).session;
    const member = (await login('tokMember')).session;
    expect((await publishDay(gm, 'aaa1')).status).toBe(200);
    const r = await begin(member, 'bbb2');
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ error: 'conflict', conflict: { night: 'aaa1', by: 'Gm', pulls: 12, kills: 1 } });
    expect((await publishDay(member, 'bbb2')).status).toBe(409);
    expect(await nights()).toEqual([['aaa1', 'Gm']]);
  });

  it('o mesmo report do WCL (mesmo id) de outra pessoa também é conflito', async () => {
    const gm = (await login('tokGm')).session;
    const member = (await login('tokMember')).session;
    await publishDay(gm, 'wcl1');
    expect((await begin(member, 'wcl1', { raidDay: undefined, bosses: undefined })).status).toBe(409);
  });

  it('substituir apaga a versão da outra pessoa e os replays dela', async () => {
    const gm = (await login('tokGm')).session;
    const member = (await login('tokMember')).session;
    await publishDay(gm, 'aaa1');
    expect((await begin(member, 'bbb2', { replace: 'aaa1' })).status).toBe(200);
    expect((await publishDay(member, 'bbb2', { replace: 'aaa1' })).status).toBe(200);
    expect(await nights()).toEqual([['bbb2', 'Raider']]);
    expect(await env.FILES.head(`g/${G}/n/aaa1/p/aaa1-1.json.gz`)).toBeNull();
  });

  it('substituir com o mesmo id não deixa os replays da outra pessoa', async () => {
    const gm = (await login('tokGm')).session;
    const member = (await login('tokMember')).session;
    await publishDay(gm, 'wcl1', {}, ['wcl1-1', 'wcl1-2']);
    expect((await publishDay(member, 'wcl1', { replace: 'wcl1', keep: ['wcl1-2'] }, ['wcl1-1'])).status).toBe(200);
    expect(await nights()).toEqual([['wcl1', 'Raider']]);
    expect(await env.FILES.head(`g/${G}/n/wcl1/p/wcl1-2.json.gz`)).toBeNull();
  });

  it('outro boss ou outra dificuldade no mesmo dia não é conflito', async () => {
    const gm = (await login('tokGm')).session;
    const member = (await login('tokMember')).session;
    await publishDay(gm, 'aaa1');
    expect((await begin(member, 'bbb2', { bosses: ['3421:15'] })).status).toBe(200);
    expect((await begin(member, 'bbb2', { bosses: ['3429:16'] })).status).toBe(200);
    expect((await begin(member, 'bbb2', { raidDay: '2026-12-01' })).status).toBe(200);
  });

  it('a mesma pessoa no mesmo dia: a noite nova fica no lugar da anterior', async () => {
    const gm = (await login('tokGm')).session;
    await publishDay(gm, 'aaa1');
    expect((await publishDay(gm, 'ccc3')).status).toBe(200);
    expect(await nights()).toEqual([['ccc3', 'Gm']]);
  });

  it('o envio por pull manda só o replay novo e mantém os publicados', async () => {
    const gm = (await login('tokGm')).session;
    await publishDay(gm, 'aaa1', {}, ['aaa1-1']);
    expect((await publishDay(gm, 'aaa1', { keep: ['aaa1-1'] }, ['aaa1-2'])).status).toBe(200);
    const row = (await env.DB.nights(G))[0];
    expect(JSON.parse(row.pulls)).toEqual(['aaa1-2', 'aaa1-1']);
    expect(JSON.parse(row.entry)).toMatchObject(day);
  });

  it('recusa dia ou boss fora do formato', async () => {
    const gm = (await login('tokGm')).session;
    expect((await begin(gm, 'aaa1', { raidDay: '30/11' })).status).toBe(400);
    expect((await begin(gm, 'aaa1', { bosses: ['x'] })).status).toBe(400);
  });
});

describe('versão da Evolução', () => {
  it('republicar sem ela apaga a que estava no site', async () => {
    const gm = (await login('tokGm')).session;
    await publish(gm);
    // uma noite publicada antes, com a versão da Evolução
    await env.FILES.put(`g/${G}/n/abc123/trend.json.gz`, bytes('trend antiga'));
    const h = auth(gm);
    for (const part of ['report', 'p/f00d-12']) await call('PUT', `/api/g/${G}/blob?night=abc123&part=${encodeURIComponent(part)}`, { raw: bytes(part), headers: h });
    const r = await call('POST', `/api/g/${G}/commit`, { body: { night: 'abc123', entry: { title: 'x' }, pulls: ['f00d-12'], size: 10, guild: { name: 'Dynamic', serverName: 'Azralon', region: 'US' } }, headers: h });
    expect(r.status).toBe(200);
    expect(await env.FILES.head(`g/${G}/n/abc123/trend.json.gz`)).toBeNull();
    expect(await env.FILES.head(`g/${G}/n/abc123/report.json.gz`)).not.toBeNull();
  });
});
