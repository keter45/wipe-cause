import { describe, expect, it } from 'vitest';
import type { Death, Pull } from '../types';
import { axisTimes, deathGroups, deathStory, phaseBands, shortStory, storyStops } from './deathStory';
import { metricMoments } from './bossMetrics';

const death = (guid: string, t: number, ignored = false) => ({ guid, name: guid, class: null, t, ignored, defensivesRecent: [], defensivesAvailable: [], usedHealthPotion: true, usedHealthstone: true, healthstoneKnown: true }) as unknown as Death;
const pull = (over: Partial<Pull>) => ({ durationMs: 500_000, success: false, cutoffT: null, deaths: [], mechanics: [], players: [], phaseMarks: [], ...over }) as unknown as Pull;

describe('phaseBands', () => {
  it('cobre o pull inteiro e fica vazio com uma fase só', () => {
    const marks = [{ t: 1_000, key: 'p1', name: 'Fase 1' }, { t: 200_000, key: 'p2', name: 'Fase 2' }];
    expect(phaseBands(pull({ phaseMarks: marks })).map((b) => [b.short, b.from, b.to])).toEqual([['P1', 0, 200_000], ['P2', 200_000, 500_000]]);
    expect(phaseBands(pull({ phaseMarks: marks.slice(0, 1) }))).toEqual([]);
  });
  it('não põe no eixo uma fase colada no começo, noutra ou no fim', () => {
    const marks = [0, 10_000, 200_000, 480_000].map((t, i) => ({ t, key: `p${i + 1}`, name: '' }));
    expect(axisTimes(pull({}), phaseBands(pull({ phaseMarks: marks })))).toEqual([0, 200_000, 500_000]);
  });
});

describe('deathStory', () => {
  const call = { t: 300_000, confidence: 'certain' as const, stopped: 9 };
  it('a call que cortou a análise conta as mortes depois dela', () => {
    const p = pull({ cutoffT: 300_000, wipeCall: call, deaths: [death('a', 100_000), death('b', 300_000), death('c', 310_000, true), death('d', 311_000, true)] });
    expect(storyStops(p)).toEqual([{ kind: 'call', t: 300_000, stopped: 9, after: 2 }]);
    expect(deathStory(p).map((i) => (i.kind === 'death' ? i.death.guid : i.stop.kind))).toEqual(['a', 'b', 'call']);
  });
  it('corte por mortes antes da call: os dois marcos, e só o corte leva a conta', () => {
    const p = pull({ cutoffT: 280_000, wipeCall: { ...call, confidence: 'possible' }, deaths: [death('c', 310_000, true)] });
    expect(storyStops(p).map((s) => [s.kind, s.after])).toEqual([['cutoff', 1], ['possibleCall', 0]]);
  });
  it('kill não tem marco', () => expect(storyStops(pull({ success: true, cutoffT: 300_000, wipeCall: call }))).toEqual([]));
});

it('deathGroups: as coladas ficam juntas, as soltas não', () => {
  const g = deathGroups([death('c', 12_000), death('a', 10_000), death('b', 11_000), death('d', 60_000)], 5_000);
  expect(g.map((x) => x.map((d) => d.guid).join(''))).toEqual(['abc', 'd']);
});

describe('shortStory', () => {
  const story = (n: number) => deathStory(pull({ cutoffT: 400_000, deaths: Array.from({ length: n }, (_, i) => death(`p${i}`, 1_000 * (i + 1))) }));
  it('esconde o meio, mas nunca o marco', () => {
    expect(shortStory(story(9), 6).slice(6)).toMatchObject([{ kind: 'more', count: 3 }, { kind: 'stop' }]);
  });
  it('não troca uma morte só pelo botão', () => expect(shortStory(story(7), 6)).toHaveLength(8));
});

describe('metricMoments', () => {
  const ev = (t: number, player = 'Ana') => ({ t, player, detail: { pt: '', en: '' } });
  const mech = (kind: string, events: unknown[], players: unknown[] = []) => pull({ mechanics: [{ key: 'm', kind, events, players }] as never });
  const ana = { guid: 'g1', name: 'Ana' };
  it('ticks do mesmo erro são um momento; outra pessoa fica de fora', () => {
    expect(metricMoments(mech('avoidable_damage', [ev(1_000), ev(1_500), ev(3_000), ev(9_000), ev(4_000, 'Bia')]), 'm', ana)).toEqual([1_000, 9_000]);
  });
  it('sem evento da pessoa, usa a primeira vez guardada', () => {
    expect(metricMoments(mech('soak', [], [{ guid: 'g1', firstT: 7_000 }]), 'm', ana)).toEqual([7_000]);
    expect(metricMoments(mech('soak', []), 'm', ana)).toEqual([]);
  });
});

it('metricMoments: a hora do interrupt vem da lista de casts', () => {
  const p = pull({ mechanics: [{ key: 'm', kind: 'interrupt', events: [], players: [{ guid: 'g1', firstT: 5_000 }], casts: [{ t: 5_000, interruptedByGuid: 'g1' }, { t: 6_000, interruptedByGuid: 'g2' }, { t: 9_000, interruptedByGuid: 'g1' }] }] as never });
  expect(metricMoments(p, 'm', { guid: 'g1', name: 'Ana' })).toEqual([5_000, 9_000]);
});
