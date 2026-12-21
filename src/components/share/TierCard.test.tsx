import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { TierShareCard, tierCards, type TierShareData } from './TierCard';
import { tierPosts } from '../../lib/sharePosts';
import { bossProgs, tierAwards, tierTitles, tierTimes, versusRealm, type TierPull } from '../../lib/tierReview';
import { parseTierShared, tierShared } from '../../lib/tierSources';
import type { TierRaid } from '../../lib/raids';
import type { Board, BoardPlayer } from '../../lib/trends';
import type { GuildReport } from '../../lib/guildNights';

const raid: TierRaid = { zoneId: 1, name: 'Test Raid', rioSlug: 'test-raid', rioExpansion: 1, encounters: [10, 20] };
const H = 3_600_000;
const D = 24 * H;
const T0 = Date.UTC(2026, 8, 1, 0, 0);
const pull = (over: Partial<TierPull> & { startMs: number }): TierPull => ({
  encounterId: 10, name: 'Alpha', difficulty: 5, durationMs: 300_000, kill: false, pct: 50, night: '2026-08-31', ...over,
});
const pulls = [
  pull({ startMs: T0 }),
  pull({ startMs: T0 + H, kill: true, pct: 0 }),
  pull({ startMs: T0 + 7 * D, night: '2026-09-07', encounterId: 20, name: 'Beta' }),
  pull({ startMs: T0 + 7 * D + H, night: '2026-09-07', encounterId: 20, name: 'Beta', kill: true, pct: 0 }),
];
const pl = (name: string, over: Partial<BoardPlayer> = {}): BoardPlayer => ({
  guid: name, name, class: 'Mage', pulls: 100, tank: false, score: 80, damage: 1000, deaths: 0.2, free: 0.1, first: 0.05, mechErrors: 1, alive: 0.8, wipesCaused: 0.05, ...over,
});
const board: Board = { awards: {}, deathTable: { most: [], least: [], scale: 0 }, players: [pl('A', { deaths: 0.05 }), pl('B', { deaths: 0.1 }), pl('C'), pl('D', { deaths: 0.4 })], pulls: 120, damageTracked: true, errorsTracked: true };

function data(): TierShareData {
  const times = tierTimes(pulls, raid, 5)!;
  const progs = bossProgs(pulls, raid, 5);
  const rio = { name: 'Test Raid', slug: 'test-raid', starts: {}, encounters: [{ slug: 'alpha', name: 'Alpha' }, { slug: 'beta', name: 'Beta' }] };
  const kills = { alpha: '2026-09-01', beta: '2026-09-08' };
  const guilds = [
    { name: 'Us', realm: 'r', kills, pulls: { alpha: 2, beta: 2 } },
    { name: 'Other', realm: 'r', kills, pulls: { alpha: 9, beta: 9 } },
  ];
  const versus = versusRealm(guilds, { name: 'Us', realm: 'r' }, progs, rio);
  return {
    raidName: 'Test Raid', guild: { name: 'Us', realm: 'Realm', region: 'us' }, progress: '2/2 M', lastKill: null, ranks: null, times, raidStartMs: T0,
    names: new Map([[10, 'Alpha'], [20, 'Beta']]), missing: new Set(), progs, versus, best: null, typical: new Map(), group: 'realm', peers: 1,
    cards: [], awards: tierAwards(board), titles: [], facts: null,
  };
}

describe('cartões do Resumo do tier', () => {
  it('resumo: abertura, guildas e prêmios num cartão; completo: os prêmios viram bons e ruins', () => {
    const d = data();
    expect(tierCards(d, 'summary')).toEqual(['opening', 'versus', 'awards']);
    expect(tierCards(d, 'full')).toEqual(['opening', 'versus', 'awardsGood', 'awardsBad']);
    // com os cartões dos bosses e os números: 4 no resumo, 6 no completo
    const all = { ...d, cards: [{} as TierShareData['cards'][number]], facts: {} as NonNullable<TierShareData['facts']> };
    expect(tierCards(all, 'summary')).toEqual(['opening', 'versus', 'bosses', 'awards']);
    expect(tierCards(all, 'full')).toEqual(['opening', 'versus', 'bosses', 'awardsGood', 'awardsBad', 'numbers']);
    // com os títulos: 5 no resumo e 7 no completo, os títulos antes dos números
    const titled = { ...all, titles: tierTitles(board) };
    expect(tierCards(titled, 'summary')).toEqual(['opening', 'versus', 'bosses', 'awards', 'titles']);
    expect(tierCards(titled, 'full')).toEqual(['opening', 'versus', 'bosses', 'awardsGood', 'awardsBad', 'titles', 'numbers']);
    const posts = tierPosts(d, 'summary');
    expect(posts.every((p) => p.view?.kind === 'tier')).toBe(true);
  });

  it('o cartão das guildas mostra o grupo como texto, sem os botões da tela', () => {
    const html = renderToStaticMarkup(<TierShareCard d={data()} kind="versus" />);
    expect(html).toContain('tier-vs-row');
    expect(html).not.toContain('<button');
    expect(html).not.toContain('role="radiogroup"');
  });

  it('prêmios: o resumo mostra só o 1º lugar; o completo, um lado com o top', () => {
    const d = data();
    const summary = renderToStaticMarkup(<TierShareCard d={d} kind="awards" />);
    const good = renderToStaticMarkup(<TierShareCard d={d} kind="awardsGood" detail="full" />);
    const bad = renderToStaticMarkup(<TierShareCard d={d} kind="awardsBad" detail="full" />);
    expect(summary.match(/<li /g)?.length).toBe(d.awards.length);
    expect(good).toContain('tier-award good');
    expect(good).not.toContain('tier-award bad');
    expect(bad).not.toContain('tier-award good');
  });
});

describe('Tier no link de visualização', () => {
  it('manda a guilda, o fuso e só as lutas da raide, e lê de volta', () => {
    const report: GuildReport = {
      code: 'abc', title: 'Night', startTime: T0, endTime: T0 + 2 * H, owner: 'someone', zone: 'Test Raid',
      fights: [
        { id: 1, encounterID: 10, name: 'Alpha', difficulty: 5, kill: false, startTime: 0, endTime: 200_000, fightPercentage: 12.5 },
        { id: 2, encounterID: 99, name: 'Trash boss', difficulty: 5, kill: true, startTime: 300_000, endTime: 310_000 },
      ],
    };
    const other: GuildReport = { ...report, code: 'def', fights: [report.fights[1]] };
    const s = tierShared({ id: 7, name: 'Us', serverSlug: 'realm', serverName: 'Realm', region: 'US' }, -3, [report, other], raid);
    expect(s.reports.map((r) => r.code)).toEqual(['abc']);
    expect(s.reports[0].fights.map((f) => f.encounterID)).toEqual([10]);
    expect(s.reports[0].owner).toBe('');
    expect(parseTierShared(JSON.stringify(s))).toEqual(s);
    expect(parseTierShared('{"x":1}')).toBeNull();
    expect(parseTierShared('nope')).toBeNull();
  });
});

describe('cartão dos títulos', () => {
  it('na imagem o motivo vem escrito (não há tooltip); cada jogador com nome e título', () => {
    const d = { ...data(), titles: tierTitles(board) };
    const html = renderToStaticMarkup(<TierShareCard d={d} kind="titles" />);
    expect(html.match(/tier-title-name/g)).toHaveLength(4);
    expect(html).toContain('tier-title-reason');
    expect(html).not.toContain('sr-only');
  });
});
