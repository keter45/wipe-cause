import { describe, expect, it } from 'vitest';
import type { MechanicResult } from '../types';
import { death, player, pull } from './test-fixtures';
import { summarizeNight, topBy } from './night';

const cause = { key: 'orb', name: 'Orb', amount: 1, pct: 100, failT: 1000 };
/** Orb (soak): A foi atingido pela explosão 2x (vítima, não culpado), B ajudou a soakar 3x */
const orbMech: MechanicResult = {
  key: 'orb', name: 'Orb', spellId: null, kind: 'soak', severity: 'wipe', tip: '', evaluated: true, failures: 1, summary: '',
  players: [
    { guid: 'A', name: 'A-Realm', count: 2, amount: 0, firstT: 0, credit: false, message: '' },
    { guid: 'B', name: 'B-Realm', count: 3, amount: 0, firstT: 0, credit: true, message: '' },
  ],
  events: [],
};

/** poça (dano evitável): A pisou 2x — erro pessoal */
const puddle: MechanicResult = {
  key: 'puddle', name: 'Poça', spellId: null, kind: 'avoidable_damage', severity: 'minor', tip: '', evaluated: true, failures: 2, summary: '',
  players: [{ guid: 'A', name: 'A-Realm', count: 2, amount: 0, firstT: 0, credit: false, message: '' }],
  events: [],
};

describe('summarizeNight', () => {
  const pulls = [
    // pull 1: A morre cedo pro Orb (mortes em cascata depois), B soaka
    pull(0, 0, 120_000, {
      trigger: { key: 'orb', name: 'Orb', t: 1000, deaths: 2 },
      deaths: [death('A', 5_000, { causedBy: cause, defensivesAvailable: [{ spellId: 1, name: 'Ice Block', kind: 'personal' }] }), death('C', 100_000, { causedBy: cause })],
      mechanics: [orbMech, puddle],
    }),
    // pull 2 (2 min depois): C corta 4 casts, A não corta nada e casts passaram
    pull(1, 240_000, 60_000, {
      bosses: [{ guid: 'b', name: 'Boss', npcId: 1, maxHp: 1, hpPct: 12, hpPctAtCutoff: null }],
      players: [player('A'), player('B', { canInterrupt: false }), player('C', { interrupts: 4, dps: 300 })],
      enemySpells: [{ spellId: 9, name: 'Burst', sources: [], casts: 2, hitsOnPlayers: 0, damageToPlayers: 0, interrupted: 4, interruptible: true }],
    }),
    // pull 3 depois de uma pausa de 15 min
    pull(2, 300_000 + 15 * 60_000, 30_000, { success: true }),
  ];
  const s = summarizeNight(pulls);

  it('calcula tempos e downtime, separando pausas', () => {
    expect(s.combatMs).toBe(210_000);
    expect(s.gaps.map((g) => g.ms)).toEqual([120_000, 900_000]);
    expect(s.gaps.map((g) => g.isBreak)).toEqual([false, true]);
    expect(s.avgGapMs).toBe(120_000); // pausa fora da média
    expect(s.longestGap?.ms).toBe(900_000);
    expect(s.downtimeMs).toBe(1_020_000);
    expect(s.totalMs).toBe(300_000 + 15 * 60_000 + 30_000);
  });

  it('o melhor é o kill, quando houve; sem kill, o wipe que mais avançou', () => {
    expect(s.best).toMatchObject({ pull: { id: 2 }, hp: 0, label: 'Kill' });
    expect(summarizeNight(pulls.slice(0, 2)).best).toMatchObject({ pull: { id: 1 }, hp: 12 });
  });

  it('acha kills e a maior causa', () => {
    expect(s.kills).toBe(1);
    expect(s.wipes).toBe(2);
    expect(s.causes[0]).toMatchObject({ key: 'orb', triggers: 1, deaths: 2, failures: 1 });
  });

  it('monta o placar de vilões e mocinhos', () => {
    const by = (g: string) => s.players.find((p) => p.guid === g)!;
    // os 2 hits da explosão (falha coletiva) não contam; os 2 da poça sim
    expect(by('A')).toMatchObject({ decisiveDeaths: 1, mechanicErrors: 2, deathsNoDefensive: 1, idleInterruptPulls: 1 });
    expect(by('B')).toMatchObject({ assists: 3, idleInterruptPulls: 0 });
    // só 2 mortes no pull: as duas contam como decisivas
    expect(by('C')).toMatchObject({ interrupts: 4, decisiveDeaths: 1 });
    expect(topBy(s.players, (p) => p.villainScore)[0].guid).toBe('A');
    // mocinho = mais pulls limpos (B: 3/3); C lidera interrupts, mas teve morte decisiva
    expect(topBy(s.players, (p) => p.heroScore)[0].guid).toBe('B');
    expect(topBy(s.players, (p) => p.interrupts)[0].guid).toBe('C');
    expect(by('C').avgDps).toBe(500 / 3);
  });
});

it('mortes ignoradas (depois do corte) não entram nas causas', () => {
  const cause = { key: 'orb', name: 'Orb', amount: 1, pct: 100, failT: 0 };
  const p = pull(0, 0, 60_000, {
    cutoffT: 10_000,
    deaths: [death('A', 5_000, { causedBy: cause }), death('B', 20_000, { causedBy: cause, ignored: true })],
  });
  expect(summarizeNight([p]).causes[0].deaths).toBe(1);
});

describe('erros por ocorrência', () => {
  it('ticks seguidos do mesmo dano evitável contam como um erro (incidents), não por acerto', async () => {
    const { summarizeNight } = await import('./night');
    const fx = await import('./test-fixtures');
    const axe = { key: 'axe', name: 'Axegrinder', spellId: 1, kind: 'avoidable_damage', severity: 'minor', tip: '', evaluated: true, failures: 40, incidents: 3, summary: '',
      players: [{ guid: 'A', name: 'A-Realm', count: 44, incidents: 3, amount: 0, firstT: 0, credit: false, message: '' }], events: [] } as unknown as import('../types').MechanicResult;
    const s = summarizeNight([fx.pull(0, 0, 60_000, { mechanics: [axe] })]);
    expect(s.players.find((p) => p.guid === 'A')!.mechanicErrors).toBe(3);
    expect(s.causes.find((c) => c.key === 'axe')!.failures).toBe(3);
  });
});
