import { describe, expect, it } from 'vitest';
import type { GearItem, SpellCasts } from '../types';
import {
  burstCandidates,
  burstWindows,
  pairUses,
  candidates,
  compareCooldowns,
  compareItems,
  compareRotation,
  cooldownReadyIdle,
  defaultReference,
  detectCooldowns,
  outputPerSec,
  perfInsights,
  statSplit,
  talentDiff,
} from './performance';
import { player, pull } from './test-fixtures';

const every = (ms: number, until: number, from = 0) => Array.from({ length: Math.floor((until - from) / ms) + 1 }, (_, i) => from + i * ms);
const cast = (spellId: number, name: string, times: number[]): SpellCasts => ({ spellId, name, times });

// 2 minutos: "Frostbolt" a cada 2s, "Icy Veins" (cooldown de 60s) "Trinket" (cooldown de ocasião) e "Blink" (utilidade)
const rotation = (bolt: number, veins: number[], extra: SpellCasts[] = []) => [
  cast(116, 'Frostbolt', every(bolt, 119_000)),
  cast(12472, 'Icy Veins', veins),
  ...extra,
];
const dmg = (bolt: number) => [{ spellId: 116, name: 'Frostbolt', amount: bolt, pet: false }];

describe('comparação de desempenho', () => {
  const me = player('A', { damageDone: 12_000_000, aliveMs: 120_000, casts: rotation(3000, [20_000, 80_000]), damageBySpell: dmg(12e6) });
  const top = player('B', { damageDone: 18_000_000, aliveMs: 120_000, casts: rotation(2000, [5_000, 65_000], [cast(1, 'Trinket', [30_000]), cast(1953, 'Blink', [30_000])]), damageBySpell: dmg(18e6) });
  const other = player('C', { specId: 64, damageDone: 30_000_000, aliveMs: 120_000, casts: rotation(1000, [1_000]) });
  const p = pull(0, 0, 120_000, { players: [me, top, other] });
  // outro pull: B de novo, morto aos 20s (pouco tempo vivo: fora da lista)
  const p2 = pull(1, 200_000, 120_000, { players: [player('B', { aliveMs: 20_000, damageDone: 9e9, casts: rotation(2000, [5_000]) })] });
  const meS = { pull: p, player: me };

  it('compara só com a mesma spec, do melhor para o pior, sem pulls curtos', () => {
    const list = candidates(meS, [p, p2]);
    expect(list.map((s) => s.player.guid)).toEqual(['B']);
    expect(defaultReference(meS, list)?.player.guid).toBe('B');
    expect(outputPerSec(meS)).toBe(100_000);
  });

  it('referência padrão: quem rendeu mais, de preferência no mesmo pull', () => {
    const best = { pull: p2, player: player('X', { damageDone: 60e6, aliveMs: 60_000 }) };
    const worse = { pull: p, player: player('Y', { damageDone: 1e6, aliveMs: 60_000 }) };
    expect(defaultReference(meS, [best, worse])).toBe(best);
    const better = { pull: p, player: player('Z', { damageDone: 30e6, aliveMs: 60_000 }) };
    expect(defaultReference(meS, [best, better, worse])).toBe(better);
    expect(defaultReference(meS, [worse])).toBe(worse);
  });

  it('descobre cooldowns pelo intervalo entre usos', () => {
    const cds = detectCooldowns([meS, { pull: p, player: top }]);
    expect([...cds.keys()].sort((a, b) => a - b)).toEqual([1, 12472]);
    expect(cds.get(12472)).toEqual({ gapMs: 60_000, usage: 1, listed: true });
    expect(cds.get(1)!.usage).toBe(0.5);
  });

  it('cooldowns menores da lista da classe entram mesmo com recarga curta ou um uso só', () => {
    const a = player('A', { class: 'Shaman', aliveMs: 60_000, casts: [cast(191634, 'Stormkeeper', [0, 30_000]), cast(108281, 'Ancestral Guidance', [40_000])] });
    const b = player('B', { class: 'Shaman', aliveMs: 60_000, casts: [cast(191634, 'Stormkeeper', [0, 30_000, 60_000]), cast(188196, 'Lightning Bolt', every(2000, 60_000))] });
    const pp = pull(0, 0, 60_000, { players: [a, b] });
    const cds = detectCooldowns([{ pull: pp, player: a }, { pull: pp, player: b }]);
    expect(cds.get(191634)).toEqual({ gapMs: 30_000, usage: 1, listed: true });
    expect(cds.get(108281)).toEqual({ gapMs: 120_000, usage: 0.5, listed: true });
    expect(cds.has(188196)).toBe(false);
    const rows = compareCooldowns({ pull: pp, player: a }, { pull: pp, player: b }, cds).rows;
    expect(rows.map((r) => [r.name, r.mine.length, r.ref.length, r.core])).toEqual([
      ['Stormkeeper', 2, 3, true],
      ['Ancestral Guidance', 1, 0, true],
    ]);
    // recarga curta: um uso de diferença não vira alerta
    expect(perfInsights({ pull: pp, player: a }, { pull: pp, player: b }, cds).some((i) => i.text.startsWith('Stormkeeper'))).toBe(false);
  });

  it('atraso do cooldown e ritmo da rotação', () => {
    const ref = { pull: p, player: top };
    const cds = detectCooldowns([meS, ref]);
    const veins = compareCooldowns(meS, ref, cds).rows.find((r) => r.name === 'Icy Veins')!;
    expect(veins.firstDelta).toBe(15_000);
    expect(veins.possible).toBe(3);
    const bolt = compareRotation(meS, ref, cds).find((r) => r.name === 'Frostbolt')!;
    expect(bolt.flag).toBe('low');
    expect(bolt.mineShare).toBe(100);

    const text = perfInsights(meS, ref, cds).map((i) => i.text);
    expect(text).toContain('Dano por segundo vivo 33% abaixo da referência');
    expect(text).toContain('Icy Veins: 1º uso 15s depois da referência');
    expect(text.some((t) => /^(Trinket|Blink)/.test(t))).toBe(false); // de ocasião ou utilidade: sem alerta
  });

  it('mesma magia com dois IDs vira uma linha', () => {
    const a = player('A', { aliveMs: 60_000, casts: [cast(100, 'Charge', [1000]), cast(101, 'Charge', [2000, 3000])] });
    const b = player('B', { aliveMs: 60_000, casts: [cast(101, 'Charge', [1000, 2000, 3000])] });
    const rows = compareRotation({ pull: p, player: a }, { pull: p, player: b }, new Map());
    expect(rows).toHaveLength(1);
    expect(rows[0].mineCasts).toBe(3);
  });
});

describe('janelas de burst', () => {
  it('pareia usos pelo mais próximo no tempo', () => {
    expect(pairUses([4_000, 124_000], [4_500, 120_000])).toEqual([
      [4_000, 4_500],
      [124_000, 120_000],
    ]);
    // a referência segurou o cooldown para depois: cada um fica sozinho
    expect(pairUses([4_000], [120_000])).toEqual([
      [4_000, null],
      [null, 120_000],
    ]);
  });

  it('só cooldown de dano da classe vira janela; usados juntos viram uma', () => {
    const casts = (cd: number, racial: number) => [
      cast(288613, 'Trueshot', [cd, cd + 120_000]),
      cast(26297, 'Berserking', [racial, racial + 180_000]),
      cast(1, 'Voracious Heart', [cd, cd + 120_000]), // trinket: aparece na sequência, não abre janela
      cast(192077, 'Wind Rush Totem', [50_000, 170_000]), // utilidade: fora
      cast(19434, 'Aimed Shot', every(3000, 239_000)),
    ];
    const hunter = { class: 'Hunter', specId: 254 };
    const a = { pull: pull(0, 0, 240_000), player: player('A', { ...hunter, aliveMs: 240_000, casts: casts(4_000, 4_200) }) };
    const b = { pull: pull(1, 0, 240_000), player: player('B', { ...hunter, aliveMs: 240_000, casts: casts(10_000, 10_300) }) };
    const w = burstWindows(a, b, detectCooldowns([a, b]));
    expect(w.map((x) => [x.name, x.index, x.mine?.start, x.ref?.start])).toEqual([
      ['Trueshot + Berserking', 1, 4_000, 10_000],
      ['Trueshot', 2, 124_000, 130_000],
      ['Berserking', 2, 184_200, 190_300],
    ]);
    // o usuário escolhe: o trinket aparece como opção desmarcada e vira janela se marcado; utilidade nem aparece
    const cds = detectCooldowns([a, b]);
    const cands = burstCandidates(a, b, cds);
    expect(cands.find((c) => c.name === 'Voracious Heart')?.preset).toBe(false);
    expect(cands.find((c) => c.name === 'Trueshot')?.preset).toBe(true);
    expect(cands.find((c) => c.name === 'Wind Rush Totem')).toBeUndefined();
    expect(burstWindows(a, b, cds, new Set(['Voracious Heart'])).map((x) => x.name)).toEqual(['Voracious Heart', 'Voracious Heart']);
    const seq = w[0].mine!.casts;
    expect(seq[0].dt).toBeGreaterThanOrEqual(-3_000);
    expect(seq.at(-1)!.dt).toBeLessThanOrEqual(20_000);
    expect(seq.map((c) => c.name)).toContain('Aimed Shot');
  });
});

describe('o que não se compara', () => {
  const shaman = { class: 'Shaman', specId: 262, aliveMs: 480_000 };
  const sample = (guid: string, casts: ReturnType<typeof cast>[], pullNumber = 0) => ({ pull: pull(pullNumber, 0, 480_000), player: player(guid, { ...shaman, casts }) });
  const names = (a: ReturnType<typeof sample>, b: ReturnType<typeof sample>, others: ReturnType<typeof sample>[] = []) =>
    compareCooldowns(a, b, detectCooldowns([a, b, ...others])).rows.map((r) => r.name);

  it('utilidade usada pelos dois não vira cooldown, nem ritmo da rotação', () => {
    const both = (t: number) => [
      cast(114050, 'Ascendance', [t]),
      cast(192077, 'Wind Rush Totem', [t + 100_000]),
      cast(383013, 'Poison Cleansing Totem', [t + 280_000]),
      cast(32182, 'Heroism', [t]),
      cast(108271, 'Astral Shift', [t + 50_000]),
    ];
    const a = sample('A', both(5_000));
    const b = sample('B', [...both(40_000), cast(2645, 'Ghost Wolf', every(10_000, 480_000))]);
    expect(names(a, b)).toEqual(['Ascendance']);
    expect(perfInsights(a, b, detectCooldowns([a, b])).map((i) => i.text).join()).not.toMatch(/Totem|Ghost Wolf|Heroism|Astral Shift/);
  });

  it('forma, maldição, planeio e Lichborne também são utilidade', () => {
    const leftovers: [number, string][] = [[24858, 'Moonkin Form'], [702, 'Curse of Weakness'], [1714, 'Curse of Tongues'], [1271748, 'Blight of Weakness'], [49039, 'Lichborne'], [131347, 'Glide'], [164862, 'Flap']];
    const a = sample('A', [cast(114050, 'Ascendance', [5_000])]);
    const b = sample('B', [cast(114050, 'Ascendance', [5_000]), ...leftovers.map(([id, name]) => cast(id, name, [60_000, 200_000]))]);
    expect(names(a, b)).toEqual(['Ascendance']);
    expect(perfInsights(a, b, detectCooldowns([a, b])).filter((i) => i.spellId != null)).toEqual([]);
  });

  it('a lista da classe vale mais: Spirit Link Totem é cooldown do healer', () => {
    const healer = (guid: string) => ({ pull: pull(0, 0, 480_000), player: player(guid, { ...shaman, specId: 264, role: 'healer', casts: [cast(98008, 'Spirit Link Totem', [60_000, 250_000])] }) });
    expect(names(healer('A'), healer('B'))).toEqual(['Spirit Link Totem']);
  });

  it('racial só entre dois da mesma raça', () => {
    const fury = cast(33697, 'Blood Fury', [10_000, 145_000, 294_000, 414_000]);
    const orc = sample('B', [fury]);
    const other = sample('A', [cast(114050, 'Ascendance', [5_000])]);
    const troll = sample('A', [cast(26297, 'Berserking', [5_000])]);
    expect(names(other, orc)).toEqual(['Ascendance']);
    expect(names(orc, other)).toEqual(['Ascendance']);
    expect(names(troll, orc)).toEqual([]);
    expect(burstWindows(other, orc, detectCooldowns([other, orc])).map((w) => w.name)).toEqual(['Ascendance']);
    expect(names(sample('A', [cast(33697, 'Blood Fury', [10_000])]), orc)).toEqual(['Blood Fury']);
    // outro pull da noite prova que é orc: esquecer a racial neste ainda é cobrado
    expect(names(other, orc, [sample('A', [fury], 1)]).sort()).toEqual(['Ascendance', 'Blood Fury']);
  });

  it('racial sem dano é utilidade, mesmo com os dois da raça', () => {
    const elf = (guid: string) => sample(guid, [cast(58984, 'Shadowmeld', [100_000])]);
    expect(names(elf('A'), elf('B'))).toEqual([]);
  });
});

describe('setup', () => {
  const item = (slot: number, itemId: number, enchant: number | null = null, gems: number[] = []): GearItem => ({ slot, itemId, ilvl: 300, enchant, gems });

  it('encantamento e gema que faltam em relação à referência', () => {
    const rows = compareItems([item(0, 1), item(10, 2, null, [9])], [item(0, 1, 77), item(10, 3, 5, [9, 9])]);
    expect(rows.map((r) => [r.slot, r.missingEnchant, r.missingGems])).toEqual([
      [0, true, 0],
      [10, true, 1],
    ]);
  });

  it('talentos diferentes e rank diferente', () => {
    const d = talentDiff(
      [[1, 10, 1], [2, 20, 1], [3, 30, 2]],
      [[1, 10, 1], [4, 40, 1], [3, 30, 1]],
    );
    expect(d.onlyMine).toEqual([[2, 20, 1]]);
    expect(d.onlyRef).toEqual([[4, 40, 1]]);
    expect(d.rank).toEqual([[[3, 30, 2], [3, 30, 1]]]);
  });

  it('distribuição dos secundários', () => {
    const s = statSplit({ strength: 0, agility: 0, stamina: 0, intellect: 0, crit: 500, haste: 250, mastery: 250, versatility: 0, leech: 0, avoidance: 0, speed: 0 });
    expect(s).toEqual({ crit: 50, haste: 25, mastery: 25, versatility: 0 });
  });
});

describe('cooldown pronto e parado', () => {
  it('do começo até o 1º uso e da recarga até o uso seguinte, com folga de 5s', () => {
    expect(cooldownReadyIdle([10_000, 100_000], 60_000, 0, 180_000)).toEqual([
      [0, 10_000],
      [70_000, 100_000],
      [160_000, 180_000],
    ]);
    // usado na hora: nada
    expect(cooldownReadyIdle([2_000, 63_000], 60_000, 0, 120_000)).toEqual([]);
  });
  it('recarga desconhecida ou curta não tem trechos', () => {
    expect(cooldownReadyIdle([], null, 0, 120_000)).toEqual([]);
    expect(cooldownReadyIdle([0, 20_000], 20_000, 0, 120_000)).toEqual([]);
  });
  it('nunca usado: pronto a luta toda', () => {
    expect(cooldownReadyIdle([], 120_000, 0, 90_000)).toEqual([[0, 90_000]]);
  });
});
