// A noite em partes de ponta a ponta: o `publishNight` de verdade contra a API de verdade (em memória) e
// a leitura do link da guilda. Só o histórico e o replay do PC são de mentira.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LogReport, Pull } from '../types';
import type { HistoryEntry } from './api';

const G = 1001;
const nights = new Map<string, LogReport>();

vi.mock('./backend', async (orig) => ({ ...(await orig<object>()), viewerGuild: 1001 }));
vi.mock('./api', async (orig) => ({
  ...(await orig<object>()),
  historyLoad: async (id: string) => nights.get(id)!,
  loadFight: async (p: Pull) => ({ ...p, tracks: { stepMs: 250, units: [] } }),
}));

const { handle, signSession } = await import('../../functions/lib/api');
const { memoryBlobs, memoryDb } = await import('../../functions/lib/stores');
const { checkConflict, publishNight, guildStatus } = await import('./guild');
const { guildViewInvoke } = await import('./guildView');
const { countRuns, isNight, mergeEntries, mergeReports, partKeys, withoutPulls } = await import('./nightParts');
type GuildInfo = import('./guild').GuildInfo;

const T0 = Date.UTC(2026, 11, 2, 23, 30);
const BOSS: Record<string, [number, string]> = { ula: [3421, "Ula'tek"], twin: [3420, 'The Twin Fangs'] };
const guild = { id: G, name: 'Guilda', serverName: 'Reino', region: 'US', serverSlug: 'reino', rank: 'Member', admin: false } as GuildInfo;

function pull(file: string, i: number, at: number, boss = 'ula', x: Partial<Pull> = {}): Pull {
  const [encounterId, encounterName] = BOSS[boss];
  return {
    id: i, encounterId, encounterName, difficultyId: 16, difficultyName: 'Mythic', groupSize: 20, pullNumber: i + 1, pullNumberAll: i + 1,
    startMs: T0 + at * 60_000, startLocal: '12/2 20:30:00', tzOffsetHours: -3, durationMs: 200_000, cutoffT: null, analyzedMs: 200_000, success: false, incomplete: false,
    bosses: [{ name: encounterName, guid: 'b', hpPct: 80 - at / 10 }], players: ['Ana-Reino', 'Bia-Outro', 'Caio-Reino'].map((name) => ({ name, guid: name })), deaths: [], enemySpells: [], rulesFile: null, mechanics: [], trigger: null,
    logFile: file, logOffset: 1000 * (i + 1), ...x,
  } as unknown as Pull;
}
const report = (file: string, pulls: Pull[]): LogReport => ({ file, logVersion: 22, advancedLogging: true, lines: 10, parseMs: 1, pulls, deathCutoff: 0, ignoredShortPulls: 0, ruleErrors: [] });
function night(id: string, r: LogReport): HistoryEntry {
  nights.set(id, r);
  return { id, encounterId: 3421, savedAt: 1, title: "02/12 · Ula'tek Mythic", raidStartMs: r.pulls[0].startMs, logPath: r.file, pulls: r.pulls.length, kills: r.pulls.filter((p) => p.success).length, bestHp: 50, bestPhase: null, deathCutoff: 0, pinned: false, size: 1, logExists: true };
}

let files: ReturnType<typeof memoryBlobs>;
async function loginAs(u: number, n: string) {
  const session = await signSession('s', { u, n, g: { [G]: 'Member' }, e: Date.now() + 1e8 });
  localStorage.setItem('wipe-cause:guild-session', JSON.stringify({ session, expires: Date.now() + 1e8, user: { id: u, name: n }, guilds: [guild] }));
}
beforeEach(async () => {
  const ls = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => ls.get(k) ?? null, setItem: (k: string, v: string) => void ls.set(k, v), removeItem: (k: string) => void ls.delete(k), key: () => null, length: 0 });
  files = memoryBlobs();
  const env = { DB: memoryDb(), FILES: files, SESSION_SECRET: 's' };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const body = init.body instanceof Blob ? await init.body.arrayBuffer() : init.body;
    const headers = new Headers(init.headers);
    if (body instanceof ArrayBuffer) headers.set('content-length', String(body.byteLength));
    return handle(new Request(new URL(url, 'https://t'), { method: init.method, headers, body }), env);
  });
  await loginAs(1, 'Zed');
});
afterEach(() => vi.unstubAllGlobals());

const list = () => guildViewInvoke<(HistoryEntry & { publishedBy: string })[]>('history_list', {});
const load = (id: string) => guildViewInvoke<LogReport>('history_load', { id });
const go = (e: HistoryEntry, opts = {}) => publishNight(e, guild, () => {}, opts);

describe('a noite em partes, do app ao link da guilda', () => {
  const log1 = () => report('C:\\Logs\\a.txt', [pull('C:\\Logs\\a.txt', 0, 0, 'twin'), pull('C:\\Logs\\a.txt', 1, 10)]);
  const log2 = () => report('C:\\Logs\\b.txt', [pull('C:\\Logs\\b.txt', 0, 20), pull('C:\\Logs\\b.txt', 1, 30, 'ula', { success: true })]);

  it('o WoW reabriu: quem abre o link vê uma noite só, com os replays das duas partes', async () => {
    await go(night('aaaa', log1()));
    await go(night('bbbb', log2()));
    const [n, ...rest] = await list();
    expect(rest).toEqual([]);
    expect(n).toMatchObject({ id: 'aaaa', parts: ['aaaa', 'bbbb'], title: "02/12 · Ula'tek Mythic +1", pulls: 4, kills: 1, publishedBy: 'Zed' });
    // o link de qualquer parte acha a noite
    expect(isNight(n, 'bbbb')).toBe(true);
    const r = await load('bbbb');
    expect(r.pulls.map((p) => [p.id, p.encounterId, p.pullNumber])).toEqual([[0, 3420, 1], [1, 3421, 1], [2, 3421, 2], [3, 3421, 3]]);
    // o replay sai da parte certa e fica com o número da noite
    const last = r.pulls[3];
    const f = await guildViewInvoke<Pull>('fight_replay', { path: last.logFile, offset: last.logOffset });
    expect(f).toMatchObject({ id: 3, pullNumber: 3, startMs: last.startMs });
    const first = await guildViewInvoke<Pull>('fight_replay', { path: r.pulls[0].logFile, offset: r.pulls[0].logOffset });
    expect(first).toMatchObject({ id: 0, encounterId: 3420 });
  });

  it('outra pessoa que só tem o fim da noite continua; quem repete pull vê o conflito', async () => {
    await go(night('aaaa', log1()));
    await loginAs(2, 'Bia');
    await go(night('bbbb', log2()));
    expect((await list())[0]).toMatchObject({ publishedBy: 'Zed, Bia', pulls: 4 });
    const all = report('C:\\Logs\\c.txt', [...log1().pulls, ...log2().pulls]);
    const c = await checkConflict(night('cccc', all), all, G);
    expect(c).toMatchObject({ by: 'Zed', pulls: 2 });
    expect(await checkConflict(night('bbbb', log2()), log2(), G)).toBeNull();
  });

  it('um log que repete parte do que já está no site manda só o que falta', async () => {
    await go(night('aaaa', log1()));
    const b = report('C:\\Logs\\b.txt', [pull('C:\\Logs\\b.txt', 0, 10), ...log2().pulls.map((p, i) => ({ ...p, id: i + 1, logOffset: 9000 + i }))]);
    await go(night('bbbb', b));
    expect((await list())[0]).toMatchObject({ pulls: 4, kills: 1 });
    expect((await load('aaaa')).pulls).toHaveLength(4);
    // tudo o que ele tem já está lá: nada sobe
    const before = files.map.size;
    const c = report('C:\\Logs\\c.txt', [pull('C:\\Logs\\c.txt', 0, 10)]);
    expect(await go(night('cccc', c))).toMatchObject({ covered: true, key: expect.stringMatching(/./) });
    expect(files.map.size).toBe(before);
  });

  it('a noite que saiu do site volta inteira, mesmo que o app ache que os replays estão lá', async () => {
    const e = night('aaaa', log1());
    const { onSite } = await go(e);
    const all = report('wcl:x', [...log1().pulls, ...log2().pulls]);
    await go(night('wwww', all));
    expect((await guildStatus(G)).nights.map((n) => n.id)).toEqual(['wwww']);
    // o log do PC ganhou os mesmos pulls: substitui o do WCL, com todos os replays
    const more = night('aaaa', all);
    expect((await go(more, { published: onSite })).onSite).toHaveLength(4);
    expect((await guildStatus(G)).nights.map((n) => n.id)).toEqual(['aaaa']);
    const r = await load('aaaa');
    for (const p of r.pulls) expect(await guildViewInvoke<Pull>('fight_replay', { path: p.logFile, offset: p.logOffset })).toMatchObject({ id: p.id });
  });

  it('outro PC da mesma conta com a análise mais curta não encolhe a noite', async () => {
    const all = [...log1().pulls, ...log2().pulls];
    await go(night('wwww', report('wcl:x', all)));
    expect(await go(night('wwww', report('wcl:x', all.slice(0, 2))), { published: ['a'] })).toMatchObject({ covered: true, onSite: ['a'] });
    expect((await list())[0]).toMatchObject({ pulls: 4 });
    expect((await load('wwww')).pulls).toHaveLength(4);
  });

  it('a Evolução recebe a noite juntada', async () => {
    await go(night('aaaa', log1()));
    await go(night('bbbb', log2()));
    const t = await guildViewInvoke<{ id: string; report: LogReport }[]>('history_trends', {});
    expect(t.map((n) => [n.id, n.report.pulls.length])).toEqual([['aaaa', 4]]);
  });
});

describe('as contas', () => {
  it('cortada em duas e juntada, a noite fica igual à inteira', () => {
    const whole = report('a', [pull('a', 0, 0, 'twin'), pull('a', 1, 10), pull('a', 2, 20), pull('a', 3, 30, 'twin'), pull('a', 4, 40)]);
    const byBoss = new Map<number, number>();
    for (const p of whole.pulls) byBoss.set(p.encounterId, (p.pullNumber = p.pullNumberAll = (byBoss.get(p.encounterId) ?? 0) + 1));
    const part = (from: number, to: number): LogReport => {
      const n = new Map<number, number>();
      return { ...whole, pulls: whole.pulls.slice(from, to).map((p, id) => { const k = (n.get(p.encounterId) ?? 0) + 1; n.set(p.encounterId, k); return { ...p, id, pullNumber: k, pullNumberAll: k }; }) };
    };
    expect(mergeReports([part(0, 2), part(2, 5)]).pulls).toEqual(whole.pulls);
  });

  it('os nomes vão como hash, sem reino, e os pulls cobertos aceitam a diferença do WCL', async () => {
    const r = report('a', [pull('a', 0, 0), pull('a', 1, 10)]);
    const k = await partKeys(r);
    expect(k.roster).toHaveLength(3);
    expect(JSON.stringify(k)).not.toContain('Ana');
    const wcl = { ...r, pulls: r.pulls.map((p) => ({ ...p, players: p.players.map((x) => ({ ...x, name: x.name.split('-')[0] })) })) };
    expect((await partKeys(wcl)).roster).toEqual(k.roster);
    expect(withoutPulls(r, [`3421:16:${T0 + 900}`]).pulls.map((p) => p.id)).toEqual([1]);
  });

  it('o melhor try é o que foi mais longe na luta, e parte antiga fica com o título da primeira', () => {
    const e = (id: string, x: object) => ({ ...night(id, report('a', [pull('a', 0, 0)])), publishedBy: 'Zed', publishedAt: 1, ...x });
    const m = mergeEntries('a', [e('a', { bestHp: 5, bestPhase: null, bestStep: 0 }), e('b', { bestHp: 60, bestPhase: 'P3', bestStep: 2, title: '03/12 · x' })]);
    expect(m).toMatchObject({ bestHp: 60, bestPhase: 'P3', title: "02/12 · Ula'tek Mythic" });
    expect(countRuns([{ id: 'a' }, { id: 'b', run: 'a' }, { id: 'c' }])).toBe(2);
  });
});
