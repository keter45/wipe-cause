import { describe, expect, it } from 'vitest';
import type { Burst, PlayerStats } from '../types';
import { burstLane, burstMissing, canPairBursts, cooldownDamage, damageBetween, lossMoments, lossStretches, nightAgainst, pairBursts, pairedWindow } from './bursts';
import { burstWindows, detectCooldowns, type BurstWindow, type Sample } from './performance';
import { advantageWindows } from './solo';
import { death, player, pull } from './test-fixtures';

const burst = (start: number, damage: number, end = start + 20_000): Burst => ({ start, end, cooldowns: [{ t: start, spellId: 191634, name: 'Stormkeeper', source: null }], damage, hits: 100, crits: 30, critAmount: 0, spells: [] });
const flat = (perBucket: number, n = 40) => Array.from({ length: n }, () => perBucket);
const sample = (guid: string, bursts: Burst[], over: Partial<PlayerStats> = {}): Sample => {
  const p = player(guid, { bursts, damageTimeline: flat(100), aliveMs: 200_000, ...over });
  return { pull: pull(0, 0, 200_000, { players: [p] }), player: p };
};

describe('bursts pareados por ordem', () => {
  it('1º com 1º e 2º com 2º, mesmo em tempos diferentes', () => {
    const pairs = pairBursts(sample('A', [burst(5_000, 700), burst(104_000, 730)]), sample('R', [burst(5_000, 1000), burst(90_000, 1000)]));
    expect(pairs.map((p) => p.shiftMs)).toEqual([0, 14_000]);
    expect(pairs[1].diff).toBeCloseTo(-0.27);
  });

  it('o que sobra fica sem par, com o dano do trecho', () => {
    const [, miss] = pairBursts(sample('A', [burst(0, 700)]), sample('R', [burst(0, 1000), burst(90_000, 1000)]));
    expect([miss.mine, miss.you, miss.other]).toEqual([null, 400, 1000]);
    const [, extra] = pairBursts(sample('A', [burst(0, 700), burst(90_000, 900)]), sample('R', [burst(0, 1000)]));
    expect([extra.ref, extra.you, extra.other]).toEqual([null, 900, 400]);
  });

  it('depois da sua morte não conta; janela cortada pelo fim não compara dano', () => {
    const dead = sample('A', [burst(0, 700), burst(90_000, 200, 95_000)], { aliveMs: 95_000 });
    const pairs = pairBursts(dead, sample('R', [burst(0, 1000), burst(88_000, 1000), burst(150_000, 1000)]));
    expect(pairs).toHaveLength(2);
    expect([pairs[1].cut, pairs[1].diff]).toEqual([true, null]);
  });

  describe('janela cortada: nem Bursts nem Cooldowns comparam', () => {
    const w = (a: number, b: number) => ({ mine: { start: a, casts: [] }, ref: { start: b, casts: [] } }) as unknown as BurstWindow;
    const both = (me: Sample, ref: Sample) => {
      const [p] = pairBursts(me, ref);
      return [p.cut, p.diff, cooldownDamage(me, ref, w(p.mine!.start, p.ref!.start)).cut];
    };
    const [full, short] = [burst(180_000, 900), burst(190_000, 300, 200_000)];
    const died = (s: Sample, t: number): Sample => ({ ...s, pull: { ...s.pull, deaths: [death(s.player.guid, t)] } });

    it('a sua ou a dela, no fim da luta', () => {
      expect(both(sample('A', [short]), sample('R', [full]))).toEqual([true, null, true]);
      expect(both(sample('A', [full]), sample('R', [short]))).toEqual([true, null, true]);
      expect(both(sample('A', [full]), sample('R', [full]))).toEqual([false, 0, false]);
    });

    it('a referência morreu no meio: não é vantagem sua; a sua morte continua sendo perda', () => {
      const [me, ref] = [sample('A', [burst(60_000, 900)]), sample('R', [burst(60_000, 300)])];
      expect(both(me, died(ref, 65_000))).toEqual([true, null, true]);
      expect(both(died(ref, 65_000), me).slice(0, 1)).toEqual([false]);
      expect(lossMoments(died(ref, 65_000), me)[0]).toMatchObject({ target: { kind: 'burst', n: 1 }, lost: 600 });
    });

    it('sem par: a luta do outro acabou no meio', () => {
      const ref = sample('R', []);
      const ended = { ...ref, pull: { ...ref.pull, analyzedMs: 70_000 } };
      expect(pairBursts(sample('A', [burst(60_000, 900)]), ended)[0]).toMatchObject({ cut: true, diff: null });
      expect(pairBursts(sample('A', [burst(60_000, 900)]), ref)[0]).toMatchObject({ cut: false });
    });
  });

  it('burst da referência que começou logo antes da sua morte não conta como falta', () => {
    const dead = sample('A', [burst(0, 700)], { aliveMs: 95_000 });
    const ref = (start: number) => sample('R', [burst(0, 1000), burst(start, 1000, 100_000)]);
    expect(pairBursts(dead, ref(91_000))).toHaveLength(1);
    expect(pairBursts(dead, ref(80_000))).toHaveLength(2);
  });

  it('casts da janela contados do cooldown, e o que faltou', () => {
    const casts = (times: number[]) => [{ spellId: 51505, name: 'Lava Burst', times }];
    const dmg = [{ spellId: 51505, name: 'Lava Burst', amount: 1, pet: false }];
    const me = sample('A', [burst(10_000, 1)], { casts: casts([8_000, 12_000]), damageBySpell: dmg });
    const ref = sample('R', [burst(20_000, 2)], { casts: casts([21_000, 24_000, 26_000]), damageBySpell: dmg });
    expect(burstLane(me, 10_000, 30_000).casts.map((c) => c.t)).toEqual([-2_000, 2_000]);
    expect(burstMissing(me, ref, pairBursts(me, ref)[0])).toMatchObject([{ name: 'Lava Burst', mine: 1, ref: 3 }]);
  });
});

describe('utilidade e racial de outra raça', () => {
  const cast = (spellId: number, name: string, times: number[]) => ({ spellId, name, times });
  const line = (spellId: number, name: string) => ({ spellId, name, amount: 1, pet: false });
  const shaman = { class: 'Shaman', specId: 262 };
  const [lava, fury] = [cast(51505, 'Lava Burst', [21_000]), cast(33697, 'Blood Fury', [20_000])];
  const totems = [cast(198103, 'Earth Elemental', [22_000]), cast(192058, 'Capacitor Totem', [23_000])];
  // o totem e a racial dão dano: sem o filtro, entrariam em "A menos"
  const health = [cast(6262, 'Healthstone', [24_000]), cast(1295247, 'Concentrated Silvermoon Health Potion', [25_000])];
  const dmg = [line(51505, 'Lava Burst'), line(198103, 'Earth Elemental'), line(192058, 'Capacitor Totem'), line(33697, 'Blood Fury'), ...health.map((h) => line(h.spellId, h.name))];
  const ref = sample('R', [burst(20_000, 2)], { ...shaman, casts: [lava, fury, ...totems, ...health], damageBySpell: dmg });

  it('"A menos" não lista nenhuma das duas, nem cura de consumível', () => {
    const me = sample('A', [burst(20_000, 1)], shaman);
    expect(burstMissing(me, ref, pairBursts(me, ref)[0]).map((d) => d.name)).toEqual(['Lava Burst']);
    const orc = sample('A', [burst(20_000, 1)], { ...shaman, casts: [cast(33697, 'Blood Fury', [150_000])] });
    expect(burstMissing(orc, ref, pairBursts(orc, ref)[0]).map((d) => d.name).sort()).toEqual(['Blood Fury', 'Lava Burst']);
  });

  it('o uso junto com a racial continua no par do burst', () => {
    const sk = (t: number) => cast(191634, 'Stormkeeper', [t]);
    const [me, orc] = [sample('A', [burst(10_000, 900)], { ...shaman, casts: [sk(10_000)] }), sample('R', [burst(20_000, 1_000)], { ...shaman, casts: [sk(20_000), fury] })];
    for (const [a, b] of [[me, orc], [orc, me]]) {
      const start = a.player.bursts![0].start;
      const w = burstWindows(a, b, detectCooldowns([a, b]), new Set(['Stormkeeper'])).find((x) => x.mine?.start === start)!;
      expect(w.name).toBe('Stormkeeper');
      expect(cooldownDamage(a, b, pairedWindow(a, b, w))).toMatchObject({ you: pairBursts(a, b)[0].you, other: pairBursts(a, b)[0].other, cut: false });
    }
  });
});

describe('onde você perdeu dano', () => {
  it('bursts e trechos pela perda, sem contar o mesmo tempo duas vezes', () => {
    const theirs = flat(100);
    for (const i of [18, 19, 20, 21]) theirs[i] = 300; // o burst dela aos 90 s
    for (const i of [30, 31, 32]) theirs[i] = 200;
    const me = sample('A', [burst(0, 500)]);
    const ref = sample('R', [burst(0, 400), burst(90_000, 1200)], { damageTimeline: theirs });
    const m = lossMoments(me, ref);
    expect(m.map((x) => [x.target, x.lost])).toEqual([
      [{ kind: 'burst', n: 2 }, 800],
      [{ kind: 'stretch', startMs: 150_000 }, 300],
    ]);
  });
});

describe('um burst seu antes do dela não é perda', () => {
  // o seu aos 60 s (1500), o dela aos 90 s (1200): no relógio, os 90 s parecem perda; no par, você ganhou
  const [mine, theirs] = [flat(100), flat(100)];
  for (const i of [12, 13, 14, 15]) mine[i] = 375;
  for (const i of [18, 19, 20, 21]) theirs[i] = 300;
  for (const i of [30, 31, 32]) theirs[i] = 150;
  const me = sample('A', [burst(60_000, 1500)], { damageTimeline: mine });
  const ref = sample('R', [burst(90_000, 1200)], { damageTimeline: theirs });
  const covered = (w: { startMs: number; endMs: number }) => Math.max(0, Math.min(w.endMs, 110_000) - Math.max(w.startMs, 90_000)) / (w.endMs - w.startMs);

  it('o trecho com metade ou mais no burst dela sai; o de fora fica', () => {
    expect(advantageWindows(me, ref, 3, 6).some((w) => covered(w) >= 0.5)).toBe(true);
    const ws = lossStretches(me, ref, 6);
    expect(ws.every((w) => covered(w) < 0.5)).toBe(true);
    expect(ws.map((w) => w.startMs)).toContain(150_000);
    expect(lossMoments(me, ref).every((m) => m.target.kind === 'stretch' && covered(m) < 0.5)).toBe(true);
  });

  it('healer e análise antiga não têm bursts: vale o relógio', () => {
    const heal = (s: Sample): Sample => ({ ...s, player: { ...s.player, role: 'healer', specId: 264, healingTimeline: s.player.damageTimeline } });
    expect(lossStretches(heal(me), heal(ref))).toEqual(advantageWindows(heal(me), heal(ref)));
    const old = { ...me, player: { ...me.player, bursts: undefined } };
    expect(canPairBursts(old, ref)).toBe(false);
    expect(lossStretches(old, ref)).toEqual(advantageWindows(old, ref));
  });
});

describe('o dano na janela de um cooldown', () => {
  const at = (a: number | null, b: number | null) => ({ mine: a != null ? { start: a, casts: [] } : null, ref: b != null ? { start: b, casts: [] } : null }) as unknown as BurstWindow;
  const [me, ref] = [sample('A', [burst(60_000, 1500)]), sample('R', [burst(90_000, 1200)])];

  it('abriu burst nos dois: o dano exato, com golpes e críticos', () => {
    expect(cooldownDamage(me, ref, at(60_000, 90_000))).toMatchObject({ you: 1500, other: 1200, ms: 20_000, cut: false, bursts: { mine: { hits: 100 }, ref: { crits: 30 } } });
  });

  it('o uso que abriu um burst usa o mesmo par da aba Bursts', () => {
    const top = sample('R', [burst(41_000, 1200), burst(87_000, 4900)]);
    const w = pairedWindow(me, top, at(60_000, 87_000));
    expect(w.ref?.start).toBe(41_000);
    expect(cooldownDamage(me, top, w)).toMatchObject({ you: pairBursts(me, top)[0].you, other: pairBursts(me, top)[0].other });
    expect(pairedWindow(me, top, at(120_000, 87_000)).ref?.start).toBe(87_000);
  });

  it('fora de burst: a linha do tempo, sem crítico', () => {
    expect(cooldownDamage(me, ref, at(120_000, 90_000))).toEqual({ you: 400, other: 400, bursts: null, ms: 20_000, cut: false });
    expect(cooldownDamage(me, ref, at(120_000, null))).toMatchObject({ you: 400, other: null });
  });

  const died = (s: Sample, t: number): Sample => ({ ...s, pull: { ...s.pull, deaths: [death(s.player.guid, t)] }, player: { ...s.player, aliveMs: t, damageTimeline: s.player.damageTimeline!.map((v, i) => (i * 5_000 < t ? v : 0)) } });

  it('a luta acabou no meio, ou a referência morreu nele: não compara', () => {
    expect(cooldownDamage(me, ref, at(190_000, 120_000)).cut).toBe(true);
    expect(cooldownDamage(me, ref, at(120_000, 190_000)).cut).toBe(true);
    expect(cooldownDamage(me, died(ref, 125_000), at(120_000, 120_000)).cut).toBe(true);
  });

  it('a sua morte logo depois do uso é perda, com a diferença', () => {
    expect(cooldownDamage(died(me, 125_000), ref, at(120_000, 120_000))).toEqual({ you: 100, other: 400, bursts: null, ms: 20_000, cut: false });
  });

  // o log do top só vai até a sua morte: a janela em que você morreu fecha com o que ele fez depois (`beyond`)
  it('contra um top também: em Cooldowns, em Bursts e nos momentos', () => {
    const whole = sample('T', [burst(120_000, 1200)]);
    const top: Sample = {
      pull: { ...whole.pull, analyzedMs: 125_000 },
      player: { ...whole.player, aliveMs: 125_000, damageTimeline: flat(100, 25), bursts: [burst(120_000, 300, 125_000)] },
      beyond: { ...whole, pull: { ...whole.pull, analyzedMs: 145_000 } },
    };
    const none = died(sample('A', []), 125_000);
    expect(cooldownDamage(none, top, at(121_000, 121_000))).toMatchObject({ you: 80, other: 400, cut: false });
    const mine = died(sample('A', [burst(120_000, 300)]), 125_000);
    expect(pairBursts(mine, top)[0]).toMatchObject({ you: 300, other: 1200, diff: -0.75, cut: false });
    expect(cooldownDamage(mine, top, at(120_000, 120_000))).toMatchObject({ you: 300, other: 1200, cut: false });
    expect(lossMoments(mine, top)[0]).toMatchObject({ target: { kind: 'burst', n: 1 }, lost: 900 });
  });
});

describe('a noite contra a mesma referência', () => {
  it('cada pull no mesmo tempo de luta', () => {
    const me = sample('A', []);
    const short = pull(1, 500_000, 50_000, { players: [player('A', { damageTimeline: flat(50, 10), aliveMs: 50_000 })] });
    const absent = pull(2, 900_000, 50_000, { players: [player('B')] });
    const other = pull(3, 950_000, 50_000, { encounterId: 9 });
    expect(nightAgainst(me, sample('R', []), [absent, me.pull, short, other]).map((p) => p.share)).toEqual([1, 0.5, null]);
  });

  it('proporcional nas pontas', () => {
    expect(damageBetween([100, 100], 2_500, 7_500)).toBe(100);
    expect(damageBetween([100], 5_000, 9_000)).toBeNull();
  });
});
