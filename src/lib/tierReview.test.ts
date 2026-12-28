import { describe, expect, it } from 'vitest';
import { TITLE_NAMES, tierTitles, bestBoss, bossProgs, clearedRaid, memeFor, mergePulls, missingNights, tierAwards, nameKey, parseProgstats, parseRioProfile, parseRioRankings, plateau, pullsFromReports, tierDifficulty, tierTimes, versusRealm, type BossFacts, type BossProg, type TierPull } from './tierReview';
import type { GuildReport } from './guildNights';
import type { TierRaid } from './raids';
import type { Board, BoardPlayer } from './trends';

const raid: TierRaid = { zoneId: 1, name: 'Test Raid', rioSlug: 'test-raid', rioExpansion: 1, encounters: [10, 20] };
const H = 3_600_000;
const D = 24 * H;
const T0 = Date.UTC(2026, 8, 1, 0, 0); // 01/09 00:00 UTC = 31/08 21:00 em UTC-3

const pull = (over: Partial<TierPull> & { startMs: number }): TierPull => ({
  encounterId: 10, name: 'Alpha', difficulty: 5, durationMs: 300_000, kill: false, pct: 50, night: '2026-08-31', ...over,
});

describe('pulls do tier', () => {
  it('junta histórico e WCL sem repetir o mesmo pull', () => {
    const a = [pull({ startMs: T0 }), pull({ startMs: T0 + 600_000 })];
    const b = [pull({ startMs: T0 + 5_000 }), pull({ startMs: T0 + 1_200_000 })];
    expect(mergePulls(a, b).map((p) => p.startMs)).toEqual([T0, T0 + 600_000, T0 + 1_200_000]);
    // fronteira de bucket de 20s: 39_998 descartado (diff 19_999), 39_999 mantido (diff 20_000), 59_998 descartado
    const edge = mergePulls([pull({ startMs: 19_999 })], [pull({ startMs: 39_998 }), pull({ startMs: 39_999 })], [pull({ startMs: 59_998 })]);
    expect(edge.map((p) => p.startMs)).toEqual([19_999, 39_999]);
  });

  it('lê os fights dos reports, com a noite no fuso do PC e sem pulls falsos', () => {
    const report: GuildReport = {
      code: 'abc', title: '', startTime: T0, endTime: T0 + 2 * H, owner: 'x', zone: 'Test Raid',
      fights: [
        { id: 1, encounterID: 10, name: 'Alpha', difficulty: 5, kill: false, startTime: 0, endTime: 200_000, fightPercentage: 12.5 },
        { id: 2, encounterID: 10, name: 'Alpha', difficulty: 5, kill: false, startTime: 300_000, endTime: 310_000, fightPercentage: 99 },
        { id: 3, encounterID: 10, name: 'Alpha', difficulty: 5, kill: true, startTime: 400_000, endTime: 700_000 },
      ],
    };
    const ps = pullsFromReports([report], -3);
    expect(ps.map((p) => [p.pct, p.kill])).toEqual([[12.5, false], [0, true]]);
    expect(ps[0].night).toBe('2026-08-31');
  });

  it('dificuldade do tier é a mais alta com pull nos bosses da raide', () => {
    expect(tierDifficulty([pull({ startMs: T0, difficulty: 4 }), pull({ startMs: T0 + H, difficulty: 5, encounterId: 99 })], raid)).toBe(4);
  });
});

describe('noites que faltam no histórico', () => {
  const fight = (id: number, startTime: number, difficulty = 5, encounterID = 10) => ({ id, encounterID, name: 'Alpha', difficulty, kill: false, startTime, endTime: startTime + 300_000, fightPercentage: 40 });
  const report = (code: string, start: number, fights: ReturnType<typeof fight>[]): GuildReport => ({ code, title: '', startTime: start, endTime: start + 3 * H, owner: 'x', zone: 'Test Raid', fights });
  const old = report('OLD', T0, [fight(1, 0), fight(2, 600_000), fight(3, 1_200_000)]);
  const saved = report('SAVED', T0 + 7 * D, [fight(1, 0), fight(2, 600_000)]);
  const heroic = report('HC', T0 + 2 * D, [fight(1, 0, 4)]);
  const farm = report('FARM', T0 + 30 * D, [fight(1, 0)]);
  const history = pullsFromReports([saved], -3);

  it('acha a noite da prog que só está no WCL, com o caminho para analisar', () => {
    const xs = missingNights([old, saved, heroic, farm], history, raid, 5, T0 + 20 * D, -3, T0 + 60 * D);
    expect(xs).toEqual([{ night: '2026-08-31', path: 'wcl:OLD', pulls: 3, bosses: [10] }]);
  });

  it('noite já quase toda no histórico não conta', () => {
    const half = pullsFromReports([report('OLD', T0, [fight(1, 0), fight(2, 600_000)])], -3);
    expect(missingNights([old], half, raid, 5, T0 + 20 * D, -3, T0 + 60 * D)).toEqual([]);
  });
});

describe('tempo do tier', () => {
  const pulls = [
    pull({ startMs: T0, night: '2026-08-31' }),
    pull({ startMs: T0 + H, night: '2026-08-31', kill: true, pct: 0 }),
    pull({ startMs: T0 + 7 * D, night: '2026-09-07', encounterId: 20, name: 'Beta' }),
    pull({ startMs: T0 + 7 * D + H, night: '2026-09-07', encounterId: 20, name: 'Beta', kill: true, pct: 0 }),
    // farm depois da última kill: fora do tier
    pull({ startMs: T0 + 14 * D, night: '2026-09-14', kill: true, pct: 0 }),
  ];

  it('soma noites, combate e o tempo entre pulls até a última primeira kill', () => {
    const t = tierTimes(pulls, raid, 5)!;
    expect(t.complete).toBe(true);
    expect(t.elapsedDays).toBe(7);
    expect(t.nights.map((n) => n.night)).toEqual(['2026-08-31', '2026-09-07']);
    expect(t.combatMs).toBe(4 * 300_000);
    expect(t.raidMs).toBe(2 * (H + 300_000));
    expect(t.betweenMs).toBe(t.raidMs - t.combatMs);
    expect(t.nights[1].firstKills).toEqual([20]);
    expect(t.weekdays[1]).toBe(2); // 31/08 e 07/09 são segundas
    expect([t.killed, t.total]).toEqual([2, 2]);
  });

  it('prog de cada boss: pulls até a kill, melhor % por noite e o wipe mais perto', () => {
    const ps = [pull({ startMs: T0, pct: 30 }), pull({ startMs: T0 + H, pct: 0.4 }), pull({ startMs: T0 + 2 * D, night: '2026-09-02', kill: true, pct: 0 }), pull({ startMs: T0 + 3 * D, kill: true, pct: 0 })];
    const [b] = bossProgs(ps, raid, 5);
    expect(b.pulls).toBe(3);
    expect(b.nights).toEqual([{ night: '2026-08-31', best: 0.4, pulls: 2 }, { night: '2026-09-02', best: 0, pulls: 1 }]);
    expect(b.closest).toEqual({ pct: 0.4, night: '2026-08-31' });
    expect(b.killNight).toBe('2026-09-02');
  });

  it('acha o platô do melhor %', () => {
    const nights = [90, 75, 66.8, 65.5, 66.6, 67.3, 66.3, 50, 0].map((best, i) => ({ night: String(i), best, pulls: 10 }));
    expect(plateau(nights)).toEqual({ nights: 5, pct: 66.8, endIndex: 6 });
  });
});

describe('Raider.IO e progstats.io', () => {
  const g = (name: string, kill: string | null, pulls: number) => ({
    guild: { name },
    encountersDefeated: kill ? [{ slug: 'alpha', firstDefeated: kill }] : [],
    encountersPulled: [{ slug: 'alpha', numPulls: pulls }],
  });
  const pages = [{ raidRankings: [g('First', '2026-09-01T02:00:00Z', 40), g('Us', '2026-09-03T02:00:00Z', 30), g('Third', '2026-09-10T02:00:00Z', 90)] }, { raidRankings: [g('Fourth', '2026-09-20T02:00:00Z', 60), g('Stuck', null, 200)] }];
  const rio = { slug: 'test-raid', name: 'Test Raid', starts: { us: '2026-08-18T15:00:00Z' }, encounters: [{ slug: 'alpha', name: 'Alpha' }] };

  it('casa os nomes dos bosses com os slugs', () => {
    expect(nameKey("Nek'zali the Soulcoiler")).toBe(nameKey('nekzali-the-soulcoiler'));
  });

  it('ordem da kill no realm, mediana dos pulls e quantas guildas fizeram mais', () => {
    const [v] = versusRealm(parseRioRankings(pages), { name: 'us' }, [{ encounterId: 10, name: 'Alpha' }], rio);
    expect(v.order).toBe(2);
    expect(v.killers).toBe(4);
    expect(v.ours).toBe(30);
    expect(v.others).toEqual([40, 60, 90]);
    expect(v.median).toBe(60);
    expect(v.more).toBe(3);
    expect(v.killDelta).toBe(-3); // mediana das kills: entre 03/09 e 10/09 (3,5 dias depois da nossa)
    expect(bestBoss([v])?.encounterId).toBe(10);
  });

  it('lê a colocação do perfil e a faixa típica do progstats', () => {
    const profile = { raid_rankings: { 'test-raid': { mythic: { world: 1092, region: 314, realm: 10 } } }, raid_progression: { 'test-raid': { summary: '8/8 M' } } };
    expect(parseRioProfile(profile, 'test-raid', 5)).toEqual({ world: 1092, region: 314, realm: 10, summary: '8/8 M' });
    expect(parseRioProfile(profile, 'test-raid', 4)).toBeNull();
    const ps = parseProgstats({ data: { encounterStatSummary: { killCount: 1022, pullsRange: [165.7, 247.2], progTimeRange: [54_327_641, 79_443_478] } } })!;
    expect(ps.pulls).toEqual([166, 247]);
    expect(ps.progHours[0]).toBeCloseTo(15.09, 1);
  });
});

describe('memes', () => {
  const prog = (over: Partial<BossProg>): BossProg => ({ encounterId: 10, name: 'Alpha', firstPullMs: 0, killMs: 1, killNight: '2026-11-05', pulls: 100, nights: [], combatMs: 0, closest: null, ...over });
  const facts = (over: Partial<BossFacts>): BossFacts => ({ prog: prog({}), versus: null, isBest: false, week: 5, nemesis: null, ...over });
  const vs = (ours: number, median: number, extra = {}) => ({ encounterId: 10, slug: 'alpha', order: 8, killers: 30, ours, others: [median], median, more: 10, killDelta: 0, medianKillMs: null, ...extra });

  it('escolhe a regra pela prioridade', () => {
    expect(memeFor(facts({ prog: prog({ pulls: 1 }) })).key).toBe('oneShot');
    expect(memeFor(facts({ isBest: true, versus: vs(54, 95) })).key).toBe('bestBoss');
    expect(memeFor(facts({ versus: vs(19, 18, { order: 2 }) })).key).toBe('realmTop3');
    expect(memeFor(facts({ prog: prog({ closest: { pct: 0.16, night: '2026-10-14' } }) })).n).toMatchObject({ days: 22 });
    expect(memeFor(facts({ versus: vs(100, 99) })).key).toBe('median');
    expect(memeFor(facts({ versus: vs(29, 48) })).key).toBe('fast');
    expect(memeFor(facts({ versus: vs(18, 21, { killDelta: -14 }) })).key).toBe('early');
    expect(memeFor(facts({ week: 1 })).key).toBe('week1');
    expect(memeFor(facts({})).key).toBe('plain');
  });
});

describe('grupos de comparação', () => {
  const row = (name: string, realm: string, slugs: string[], pulls = 10) => ({
    guild: { name, realm: { slug: realm } },
    encountersDefeated: slugs.map((slug) => ({ slug, firstDefeated: '2026-09-01T00:00:00Z' })),
    encountersPulled: slugs.map((slug) => ({ slug, numPulls: pulls })),
  });
  const rio = { slug: 'r', name: 'R', starts: {}, encounters: [{ slug: 'a', name: 'Alpha' }, { slug: 'b', name: 'Beta' }] };

  it('guildas com o mesmo nome em reinos diferentes não se confundem', () => {
    const gs = parseRioRankings([{ raidRankings: [row('Dynamic', 'azralon', ['a', 'b'], 30), row('Dynamic', 'azralon', ['a', 'b'], 55), row('', 'azralon', ['a'], 10), row('Dynamic', 'stormrage', ['a', 'b'], 90)] }]);
    expect(gs).toHaveLength(2);
    const [v] = versusRealm(gs, { name: 'Dynamic', realm: 'azralon' }, [{ encounterId: 10, name: 'Alpha' }], rio);
    expect(v.ours).toBe(30);
    expect(v.others).toEqual([90]);
  });

  it('fechou a raide = matou todos os bosses dela', () => {
    const [full, half] = parseRioRankings([{ raidRankings: [row('A', 'x', ['a', 'b']), row('B', 'x', ['a'])] }]);
    expect([clearedRaid(full, rio), clearedRaid(half, rio)]).toEqual([true, false]);
  });
});

describe('prêmios do tier', () => {
  const pl = (name: string, over: Partial<BoardPlayer> = {}): BoardPlayer => ({
    guid: name, name, class: 'Mage', pulls: 100, tank: false, score: 80, damage: 1000, deaths: 0.2, free: 0.1, first: 0.05, mechErrors: 1, alive: 0.8, wipesCaused: 0.05, ...over,
  });
  const board = (players: BoardPlayer[]): Board => ({ awards: {}, deathTable: { most: [], least: [], scale: 0 }, players, pulls: 120, damageTracked: true, errorsTracked: true });

  it('top 3 por critério do tier inteiro; quem está no bom não entra no ruim', () => {
    const ps = [pl('A', { deaths: 0.05 }), pl('B', { deaths: 0.1 }), pl('C', { deaths: 0.15 }), pl('D', { deaths: 0.4 }), pl('E', { deaths: 0.3, tank: true, damage: 9e9 })];
    const aw = tierAwards(board(ps));
    const by = (k: string) => aw.find((a) => a.key === k)!;
    // A leva a Estrela (todos com nota 80, desempate pelo nome) e sai dos bons seguintes
    expect(by('star').winners[0].name).toBe('A');
    expect(by('immortal').winners.map((w) => w.name)).toEqual(['B', 'C', 'E']);
    // no ruim, ninguém do top do bom (B, C, A) do mesmo critério
    expect(by('kamikaze').winners.map((w) => w.name)).toEqual(['D', 'E']);
    // tank fora do dano tomado
    for (const k of ['untouchable', 'punchingBag']) expect(aw.find((x) => x.key === k)?.winners.map((w) => w.name) ?? []).not.toContain('E');
    // os bons antes dos ruins
    expect(aw.findIndex((a) => !a.good)).toBeGreaterThan(aw.findIndex((a) => a.key === 'ironman'));
  });

  it('todo mundo do top empatado no zero não separa ninguém', () => {
    const aw = tierAwards(board([pl('A', { wipesCaused: 0 }), pl('B', { wipesCaused: 0 }), pl('C', { wipesCaused: 0 })]));
    expect(aw.some((a) => a.key === 'cleanRecord')).toBe(false);
    expect(aw.some((a) => a.key === 'culprit')).toBe(false);
  });
});

describe('títulos do tier', () => {
  const pl = (name: string, over: Partial<BoardPlayer> = {}): BoardPlayer => ({
    guid: name, name, class: 'Mage', pulls: 100, tank: false, score: 80, damage: 1000, deaths: 0.2, free: 0.1, first: 0.05, mechErrors: 1, alive: 0.8, wipesCaused: 0.05, ...over,
  });
  const board = (players: BoardPlayer[], pulls = 100): Board => ({ awards: {}, deathTable: { most: [], least: [], scale: 0 }, players, pulls, damageTracked: true, errorsTracked: true });
  const many = [
    pl('A', { score: 95 }), pl('B', { deaths: 0.05 }), pl('C', { deaths: 0.5 }), pl('D', { mechErrors: 4 }), pl('E', { tank: true, damage: 0, score: 90 }),
    pl('F', { damage: 3000 }), pl('G', { wipesCaused: 0.2 }), pl('H', { first: 0.2 }), pl('I', { score: 60 }), pl('J', { pulls: 60 }),
    pl('K', { pulls: 5, score: 99 }), pl('L', { pulls: 3 }),
  ];

  it('todo mundo com um título, sem repetir, e o número por trás', () => {
    const ts = tierTitles(board(many));
    expect(ts).toHaveLength(many.length);
    const keys = ts.map((t) => `${t.family}:${t.index}`);
    expect(new Set(keys.filter((k) => !k.startsWith('cog'))).size).toBe(keys.filter((k) => !k.startsWith('cog')).length);
    const by = (n: string) => ts.find((t) => t.name === n)!;
    expect(by('A').family).toBe('scoreHigh');
    expect(by('C').family).toBe('deathsHigh');
    expect(by('C')).toMatchObject({ metric: 'deaths', value: 0.5 });
    expect(by('C').avg).toBeCloseTo(0.2, 1);
    expect(by('F').family).toBe('dmgHigh');
    // da maior participação para a menor
    expect(ts[ts.length - 1].name).toBe('L');
  });

  it('participação especial abaixo de 10%: o de maior nota leva o primeiro nome', () => {
    const ts = tierTitles(board(many));
    expect(ts.find((t) => t.name === 'K')).toMatchObject({ family: 'cameo', index: 0, metric: 'pulls', value: 5 });
    expect(ts.find((t) => t.name === 'L')).toMatchObject({ family: 'cameo', index: 1 });
  });

  it('tank só em família de tank ou geral; dano evitável e erros nunca', () => {
    const ts = tierTitles(board(many));
    expect(['mechLow', 'mechHigh', 'dmgLow', 'dmgHigh']).not.toContain(ts.find((t) => t.name === 'E')!.family);
  });

  it('caiu de rendimento leva a nota do começo e do fim; mesmo placar, mesmo resultado', () => {
    const worse = [{ guid: 'J', name: 'J', class: 'Mage', value: -10, pulls: 60, scale: 10, from: 90, to: 80 }];
    const a = tierTitles(board(many), worse);
    expect(a.find((t) => t.name === 'J')).toMatchObject({ family: 'worsened', from: 90, to: 80 });
    expect(tierTitles(board(many), worse)).toEqual(a);
  });

  it('famílias com nomes suficientes para uma raide de 30', () => {
    const total = Object.entries(TITLE_NAMES).filter(([k]) => k !== 'cameo' && k !== 'cog').reduce((n, [, v]) => n + v, 0);
    expect(total).toBeGreaterThanOrEqual(30);
  });
});
