import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decryptWcrPass, encryptWcrPass, guildKey, handle, readSession, signSession, type Env, type Rank } from './api';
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

const sizeOnSite = (night: string, parts: string[]) => parts.reduce((s, p) => s + env.FILES.map.get(`g/${G}/n/${night}/${p}.json.gz`)!.byteLength, 0);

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
  it('membro publica e membros logados da guilda veem a noite e o replay', async () => {
    const { session } = await login('tokMember');
    await publish(session);
    const h = auth(session);

    const list = (await (await invoke('history_list', {}, h)).json()) as { id: string; publishedBy: string; logExists: boolean }[];
    expect(list.map((e) => [e.id, e.publishedBy, e.logExists])).toEqual([['abc123', 'Raider', false]]);

    const report = await invoke('history_load', { id: 'abc123' }, h);
    expect(report.headers.get('content-encoding')).toBe('gzip');
    expect(await report.text()).toBe('report de abc123');
    expect(await (await invoke('fight_replay', { night: 'abc123', pull: 'f00d-12' }, h)).text()).toBe('p/f00d-12 de abc123');
    expect(await (await invoke('share_prefs_get', {}, h)).json()).toEqual({ 'wipe-cause:x': '1' });
    expect(((await (await invoke('fight_replay', { night: 'abc123', pull: 'f00d-99' }, h)).json()) as { error: string }).error).toBe('no_replay');
  });

  it('exige login do WCL com personagem na guilda (mesmo com a chave do link)', async () => {
    const key = await publish((await login('tokMember')).session);
    // sem login: 401 login (mesmo apresentando a chave do link)
    const noAuth = await invoke('history_list', {}, {});
    expect(noAuth.status).toBe(401);
    expect(await noAuth.json()).toMatchObject({ error: 'login' });

    const onlyKey = await invoke('history_list', {}, { 'x-wipe-guild-key': key });
    expect(onlyKey.status).toBe(401);
    expect(await onlyKey.json()).toMatchObject({ error: 'login' });

    // logado no WCL mas fora da guilda: 403 member (mesmo com a chave do link)
    const outsider = auth((await login('tokOther')).session);
    const outsiderRes = await invoke('history_list', {}, { ...outsider, 'x-wipe-guild-key': key });
    expect(outsiderRes.status).toBe(403);
    expect(await outsiderRes.json()).toMatchObject({ error: 'member' });

    // membro logado da guilda acessa normalmente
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
    const used = sizeOnSite('n1', ['report', 'p/f00d-12']);
    const r = await call('POST', `/api/g/${G}/begin`, { body: { night: 'n2', size: 490 }, headers: auth(session) });
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ error: 'quota', used, quota: 500 });
    // republicar a mesma noite não conta duas vezes
    expect((await call('POST', `/api/g/${G}/begin`, { body: { night: 'n1', size: 490 }, headers: auth(session) })).status).toBe(200);
  });

  it('o uso é o dos arquivos que chegaram, não o tamanho que o app diz', async () => {
    env.GUILD_QUOTA_BYTES = '500';
    const h = auth((await login('tokMember')).session);
    const put = (night: string, part: string, n: number) => call('PUT', `/api/g/${G}/blob?night=${night}&part=${encodeURIComponent(part)}`, { raw: new ArrayBuffer(n), headers: h });
    const commit = (night: string, pulls: string[], size: unknown) =>
      call('POST', `/api/g/${G}/commit`, { body: { night, entry: {}, pulls, size, guild: { name: 'D', serverName: '', region: '' } }, headers: h });
    await put('n1', 'report', 200);
    await put('n1', 'p/aa-1', 100);
    expect((await commit('n1', ['aa-1'], 1)).status).toBe(200);
    expect(env.DB.rows[0].size).toBe(300);
    // o que não cabe é recusado já no envio do arquivo, mesmo sem passar pelo begin
    expect((await put('n2', 'report', 201)).status).toBe(409);
    // e no commit, com os arquivos somados
    expect((await put('n2', 'report', 150)).status).toBe(200);
    expect((await put('n2', 'p/bb-1', 150)).status).toBe(200);
    expect((await commit('n2', ['bb-1'], null)).status).toBe(409);
    // replay que o KV ainda não mostra: conta o tamanho que o app mandou
    expect((await commit('n2', ['cc-1'], 180)).status).toBe(200);
    expect(env.DB.rows.find((n) => n.night_id === 'n2')?.size).toBe(180);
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
    expect(env.DB.rows[0].size).toBe(bytes('nova').byteLength + 2 * bytes('p/aa-1 de n1').byteLength);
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

  it('só oficial gera chave nova', async () => {
    const member = (await login('tokMember')).session;
    const gm = (await login('tokGm')).session;
    const old = await publish(member);
    expect((await call('POST', `/api/g/${G}/key`, { headers: auth(member) })).status).toBe(403);
    const { key } = (await (await call('POST', `/api/g/${G}/key`, { headers: auth(gm) })).json()) as { key: string };
    expect(key).not.toBe(old);
    expect((await invoke('history_list', {}, auth(member))).status).toBe(200);
  });

  it('status mostra a chave atual, o uso e quem é oficial', async () => {
    const member = (await login('tokMember')).session;
    const key = await publish(member);
    const st = (await (await call('POST', `/api/g/${G}/status`, { headers: auth(member) })).json()) as { key: string; admin: boolean; used: number; nights: unknown[] };
    expect(st).toMatchObject({ key, admin: false, used: sizeOnSite('abc123', ['report', 'p/f00d-12']) });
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
    expect((await begin(member, 'wcl1', { replace: 'wcl1' })).status).toBe(200);
    expect((await publishDay(member, 'wcl1', { replace: 'wcl1', keep: ['wcl1-2'] }, ['wcl1-1'])).status).toBe(200);
    expect(await nights()).toEqual([['wcl1', 'Raider']]);
    expect(await env.FILES.head(`g/${G}/n/wcl1/p/wcl1-2.json.gz`)).toBeNull();
  });

  it('ninguém grava por cima da noite de outra pessoa sem escolher substituir', async () => {
    const gm = (await login('tokGm')).session;
    const member = (await login('tokMember')).session;
    await publishDay(gm, 'wcl1');
    const report = `g/${G}/n/wcl1/report.json.gz`;
    const before = env.FILES.map.get(report);
    const put = (session: string) => call('PUT', `/api/g/${G}/blob?night=wcl1&part=report`, { raw: bytes('por cima'), headers: auth(session) });

    const r = await put(member);
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ error: 'conflict', conflict: { night: 'wcl1', by: 'Gm' } });
    // um begin recusado (sem a escolha) não libera nada
    expect((await begin(member, 'wcl1')).status).toBe(409);
    expect((await put(member)).status).toBe(409);
    expect(env.FILES.map.get(report)).toBe(before);

    // escolheu substituir: libera, e a marca não aparece para quem vê
    expect((await begin(member, 'wcl1', { replace: 'wcl1' })).status).toBe(200);
    expect((await (await invoke('history_list', {}, auth(gm))).json())[0]).not.toHaveProperty('replacing');
    expect((await put(member)).status).toBe(200);
    // a escolha vence
    vi.useFakeTimers({ now: Date.now() + 3 * 3600_000 });
    try {
      expect((await put(member)).status).toBe(409);
    } finally {
      vi.useRealTimers();
    }
    // depois do commit a noite é de quem substituiu, e a marca sai
    expect((await publishDay(member, 'wcl1', { replace: 'wcl1' })).status).toBe(200);
    expect(await nights()).toEqual([['wcl1', 'Raider']]);
    expect(JSON.parse(env.DB.rows[0].entry)).not.toHaveProperty('replacing');
    expect((await put(gm)).status).toBe(409);
  });

  it('outro boss ou outra dificuldade no mesmo dia não é conflito', async () => {
    const gm = (await login('tokGm')).session;
    const member = (await login('tokMember')).session;
    await publishDay(gm, 'aaa1');
    expect((await begin(member, 'bbb2', { bosses: ['3421:15'] })).status).toBe(200);
    expect((await begin(member, 'bbb2', { bosses: ['3429:16'] })).status).toBe(200);
    expect((await begin(member, 'bbb2', { raidDay: '2026-12-01' })).status).toBe(200);
  });

  it('a mesma pessoa no mesmo dia: a noite nova só fica no lugar da que começou no mesmo pull', async () => {
    const gm = (await login('tokGm')).session;
    const at = (min: number) => ({ entry: { title: 'x', raidStartMs: 1_796_000_000_000 + min * 60_000 } });
    await publishDay(gm, 'aaa1', at(0));
    expect((await publishDay(gm, 'ccc3', at(0))).status).toBe(200);
    expect(await nights()).toEqual([['ccc3', 'Gm']]);
    expect((await publishDay(gm, 'ddd4', at(90))).status).toBe(200);
    expect((await nights()).map(([id]: string[]) => id).sort()).toEqual(['ccc3', 'ddd4']);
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

describe('formato compacto Zstd e compatibilidade com gzip antigo', () => {
  it('detecta magic bytes Zstd (ArrayBuffer e ReadableStream fatiado) sem quebrar blobs gzip antigos', async () => {
    const { session } = await login('tokMember');
    await publish(session, 'z1', ['aa-1']);
    const h = auth(session);
    const zstdBytes = new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 1, 2, 3, 4, 5]);
    const gzBytes = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 9, 8, 7]);

    await call('PUT', `/api/g/${G}/blob?night=z1&part=report`, { raw: zstdBytes.buffer, headers: h });
    await call('PUT', `/api/g/${G}/blob?night=z1&part=${encodeURIComponent('p/aa-1')}`, { raw: gzBytes.buffer, headers: h });

    const rZstd = await invoke('history_load', { id: 'z1' }, h);
    expect(rZstd.headers.get('content-type')).toBe('application/octet-stream');
    expect(rZstd.headers.get('x-wipe-codec')).toBe('zstd-v1');
    expect(rZstd.headers.get('content-encoding')).toBeNull();
    expect(new Uint8Array(await rZstd.arrayBuffer())).toEqual(zstdBytes);

    const rGz = await invoke('fight_replay', { night: 'z1', pull: 'aa-1' }, h);
    expect(rGz.headers.get('content-type')).toBe('application/json');
    expect(rGz.headers.get('content-encoding')).toBe('gzip');
    expect(rGz.headers.get('x-wipe-codec')).toBeNull();
    expect(new Uint8Array(await rGz.arrayBuffer())).toEqual(gzBytes);

    // ReadableStream em pedaços pequenos (como KV/R2) preserva todos os bytes
    const origGet = env.FILES.get;
    env.FILES.get = async (keyName) => {
      const raw = (await origGet(keyName)) as ArrayBuffer | null;
      if (!raw) return null;
      const u = new Uint8Array(raw);
      return new ReadableStream({
        start(ctrl) {
          ctrl.enqueue(u.subarray(0, 2));
          ctrl.enqueue(u.subarray(2, 5));
          ctrl.enqueue(u.subarray(5));
          ctrl.close();
        },
      });
    };
    const rStream = await invoke('history_load', { id: 'z1' }, h);
    expect(rStream.headers.get('x-wipe-codec')).toBe('zstd-v1');
    expect(new Uint8Array(await rStream.arrayBuffer())).toEqual(zstdBytes);

    // republicar uma noite antiga com Zstd via commit recalcula o tamanho e substitui no lugar
    env.FILES.get = origGet;
    await call('PUT', `/api/g/${G}/blob?night=z1&part=${encodeURIComponent('p/aa-1')}`, { raw: zstdBytes.buffer, headers: h });
    const newSize = zstdBytes.byteLength * 2;
    const commit = await call('POST', `/api/g/${G}/commit`, {
      body: { night: 'z1', entry: { title: 'Ula\'tek Mythic', raidStartMs: 1000 }, pulls: ['aa-1'], size: newSize, guild: { name: 'Dynamic', serverName: 'Azralon', region: 'US' } },
      headers: h,
    });
    expect(commit.status).toBe(200);
    expect(env.DB.rows.find((n) => n.night_id === 'z1')?.size).toBe(newSize);
    const rReplayZstd = await invoke('fight_replay', { night: 'z1', pull: 'aa-1' }, h);
    expect(rReplayZstd.headers.get('x-wipe-codec')).toBe('zstd-v1');
  });

  it('suporta pack de replays (WCK1) num único blob, serve pack-v1 e apaga corretamente', async () => {
    const { session } = await login('tokMember');
    const h = auth(session);
    const zstdBytes = new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 1, 2, 3]);
    const packBytes = new Uint8Array([0x57, 0x43, 0x4b, 0x31, 0, 0]); // WCK1

    expect((await call('PUT', `/api/g/${G}/blob?night=pk1&part=report`, { raw: zstdBytes.buffer, headers: h })).status).toBe(200);
    expect((await call('PUT', `/api/g/${G}/blob?night=pk1&part=replays`, { raw: packBytes.buffer, headers: h })).status).toBe(200);
    const c = await call('POST', `/api/g/${G}/commit`, {
      body: { night: 'pk1', entry: { title: 'Coiled Altar', raidStartMs: 2000 }, pulls: [], packed: true, size: zstdBytes.byteLength + packBytes.byteLength, guild: { name: 'Dynamic', serverName: 'Azralon', region: 'US' } },
      headers: h,
    });
    expect(c.status).toBe(200);

    const list = (await (await invoke('history_list', {}, h)).json()) as { id: string; packed?: boolean }[];
    expect(list[0]).toMatchObject({ id: 'pk1', packed: true });

    const rPack = await invoke('fight_replays', { night: 'pk1' }, h);
    expect(rPack.status).toBe(200);
    expect(rPack.headers.get('x-wipe-codec')).toBe('pack-v1');
    expect(new Uint8Array(await rPack.arrayBuffer())).toEqual(packBytes);

    // apagar limpa tanto report quanto replays sem deixar órfãos
    expect((await call('DELETE', `/api/g/${G}/n/pk1`, { headers: h })).status).toBe(200);
    expect(env.FILES.map.size).toBe(0);
  });

  it('sinaliza erro de limite diário do KV como 429 limit com daily: true', async () => {
    const { session } = await login('tokMember');
    const h = auth(session);
    env.FILES.put = async () => {
      throw new Error('KV put() limit exceeded for the day.');
    };
    const r = await call('PUT', `/api/g/${G}/blob?night=lim1&part=report`, { raw: bytes('x'), headers: h });
    expect(r.status).toBe(429);
    expect(await r.json()).toMatchObject({ error: 'limit', daily: true });
  });
});

describe('nuvem do Warcraft Recorder na guilda', () => {
  it('criptografa e descriptografa a senha vinculada ao id da guilda', async () => {
    const token = await encryptWcrPass(SECRET, G, 'senha-secreta-123');
    expect(token).not.toContain('senha-secreta-123');
    expect(await decryptWcrPass(SECRET, G, token)).toBe('senha-secreta-123');
    // vinculada ao id da guilda (AAD) e ao segredo
    expect(await decryptWcrPass(SECRET, G + 1, token)).toBeNull();
    expect(await decryptWcrPass('outro-segredo', G, token)).toBeNull();
  });

  it('oficial conecta a nuvem criptografada e membros recebem apenas os links assinados', async () => {
    env.WCR_API = 'https://wcr.test/api';
    const origFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
      if (input.startsWith('https://wcr.test/api')) {
        const hdr = new Headers(init.headers).get('Authorization');
        if (hdr !== `Basic ${btoa('viewer-bot:ro-secret')}`) return new Response('Not Authorized', { status: 401 });
        if (input.endsWith('/user/affiliations')) return Response.json([{ guildName: 'Dynamic Azralon' }]);
        if (input.endsWith('/guild/Dynamic%20Azralon/video')) {
          return Response.json([
            { signedVideoKey: 'https://r2.example/b.mp4?sig=2', encounterID: 3455, start: 2000, duration: 80, player: { _name: 'Beta' } },
            { signedVideoKey: 'https://r2.example/a.mp4?sig=1', encounterID: 3455, start: 1000, duration: 75, player: { _name: 'Alpha' } },
          ]);
        }
        return new Response('Not found', { status: 404 });
      }
      return origFetch(input, init);
    });

    const gm = (await login('tokGm')).session;
    const member = (await login('tokMember')).session;
    const outsider = (await login('tokOther')).session;

    // membro comum não pode configurar a nuvem da guilda
    expect(
      (await call('PUT', `/api/g/${G}/wcr-cloud`, { body: { user: 'viewer-bot', pass: 'ro-secret', guild: '' }, headers: auth(member) })).status,
    ).toBe(403);

    // oficial configura com senha inválida -> 400 wcr_auth
    const bad = await call('PUT', `/api/g/${G}/wcr-cloud`, { body: { user: 'viewer-bot', pass: 'wrong', guild: '' }, headers: auth(gm) });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: 'wcr_auth' });

    // oficial configura conta somente leitura com sucesso
    const ok = await call('PUT', `/api/g/${G}/wcr-cloud`, {
      body: { user: 'viewer-bot', pass: 'ro-secret', guild: '', guildInfo: { name: 'Dynamic', serverName: 'Azralon', region: 'US' } },
      headers: auth(gm),
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true, configured: true, user: 'viewer-bot', guild: 'Dynamic Azralon' });

    // senha não fica em texto claro no banco
    const stored = env.DB.guilds.get(G)!.wcr_cloud!;
    expect(stored).not.toContain('ro-secret');

    // publicar uma noite preserva a configuração de wcr_cloud
    await publish(member);
    expect(env.DB.guilds.get(G)!.wcr_cloud).toBe(stored);

    // status expõe o user só para admin; membro vê apenas configured + guild
    const stAdmin = (await (await call('POST', `/api/g/${G}/status`, { headers: auth(gm) })).json()) as { wcrCloud: { configured: boolean; user: string | null; guild: string | null } };
    expect(stAdmin.wcrCloud).toEqual({ configured: true, user: 'viewer-bot', guild: 'Dynamic Azralon' });
    const stMember = (await (await call('POST', `/api/g/${G}/status`, { headers: auth(member) })).json()) as { wcrCloud: { configured: boolean; user: string | null; guild: string | null } };
    expect(stMember.wcrCloud).toEqual({ configured: true, user: null, guild: 'Dynamic Azralon' });

    // membro logado da guilda recebe os POVs assinados (sem nunca receber credencial)
    const cfgRes = await invoke('wcr_cloud_get_config', {}, auth(member));
    expect(await cfgRes.json()).toEqual({ configured: true, user: null, guild: 'Dynamic Azralon' });

    const vidRes = await invoke('wcr_cloud_videos', {}, auth(member));
    expect(vidRes.status).toBe(200);
    const videos = (await vidRes.json()) as { player: string; videoPath: string; cloud: boolean }[];
    expect(videos.map((v) => [v.player, v.videoPath, v.cloud])).toEqual([
      ['Alpha', 'https://r2.example/a.mp4?sig=1', true],
      ['Beta', 'https://r2.example/b.mp4?sig=2', true],
    ]);

    // sem login ou fora da guilda não acessa os vídeos
    expect((await invoke('wcr_cloud_videos', {}, {})).status).toBe(401);
    expect((await invoke('wcr_cloud_videos', {}, auth(outsider))).status).toBe(403);

    // oficial desconecta a nuvem da guilda
    const disc = await call('PUT', `/api/g/${G}/wcr-cloud`, { body: { user: '', pass: '', guild: '' }, headers: auth(gm) });
    expect(disc.status).toBe(200);
    expect(env.DB.guilds.get(G)!.wcr_cloud).toBeNull();
    expect(await (await invoke('wcr_cloud_videos', {}, auth(member))).json()).toEqual([]);
  });
});
