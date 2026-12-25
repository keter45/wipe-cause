import { describe, expect, it } from 'vitest';
import type { PlayerStats, SpellAmount, SpellCasts } from '../types';
import { splitCauses, type CauseSplit } from './causes';
import type { Sample } from './performance';
import { player, pull } from './test-fixtures';

const at = (n: number) => Array.from({ length: n }, (_, i) => i * 100);
const cast = (spellId: number, name: string, n: number): SpellCasts => ({ spellId, name, times: at(n), guide: true });
/** `n` golpes de `each`, `crits` deles críticos (o dobro). O golpe tem outro id que o cast. */
const hit = (spellId: number, name: string, n: number, each: number, crits: number): SpellAmount => ({
  spellId: spellId + 1,
  name,
  pet: false,
  amount: (n + crits) * each,
  hits: n,
  crits,
  critAmount: crits * each * 2,
});
const stats = (crit: number, mastery = 5000) => ({ strength: 0, agility: 0, stamina: 0, intellect: 0, crit, haste: 5000, mastery, versatility: 1000, leech: 0, avoidance: 0, speed: 0 });
const sample = (guid: string, casts: SpellCasts[], dmg: SpellAmount[], over: Partial<PlayerStats> = {}): Sample => {
  const p = player(guid, { casts, damageBySpell: dmg, damageDone: dmg.reduce((n, s) => n + s.amount, 0), aliveMs: 100_000, setup: { stats: stats(8000), itemLevel: 700, items: [], talents: [] }, ...over });
  return { pull: pull(0, 0, 100_000, { players: [p] }), player: p };
};
const of = (s: CauseSplit | null, key: string) => s!.causes.find((c) => c.key === key)?.perSec ?? null;
const adds = (s: CauseSplit | null) => expect(s!.causes.reduce((n, c) => n + c.perSec, 0)).toBeCloseTo(s!.you - s!.ref, 4);

describe('por que a referência bate mais', () => {
  const ref = sample('R', [cast(1, 'Bolt', 60), cast(2, 'Blast', 20)], [hit(1, 'Bolt', 60, 1000, 20), hit(2, 'Blast', 20, 5000, 8)]);

  it('só castou menos: a diferença inteira é ritmo', () => {
    const me = sample('A', [cast(1, 'Bolt', 30), cast(2, 'Blast', 10)], [hit(1, 'Bolt', 30, 1000, 10), hit(2, 'Blast', 10, 5000, 4)]);
    const s = splitCauses(me, ref);
    adds(s);
    expect(of(s, 'rhythm')).toBeCloseTo(s!.you - s!.ref, 4);
    expect(s!.diff).toBeCloseTo(-0.5, 6);
    expect(s!.causes[0].key).toBe('rhythm');
  });

  it('os mesmos casts no total, mas a habilidade fraca no lugar da forte: casts', () => {
    const me = sample('A', [cast(1, 'Bolt', 75), cast(2, 'Blast', 5)], [hit(1, 'Bolt', 75, 1000, 25), hit(2, 'Blast', 5, 5000, 2)]);
    const s = splitCauses(me, ref);
    adds(s);
    expect(of(s, 'rhythm')).toBeCloseTo(0, 6);
    expect(s!.causes[0].key).toBe('casts');
    expect(s!.causes[0].facts.find((f) => f.key === 'spell')?.spell?.name).toBe('Blast');
  });

  it('utilidade e racial de outra raça não são "o que faltou castar"', () => {
    const extra = (id: number, name: string): SpellCasts => ({ spellId: id, name, times: [500] });
    const top = sample('R', [...ref.player.casts!, extra(198103, 'Earth Elemental'), extra(255647, "Light's Judgment")], [...ref.player.damageBySpell!, hit(198103, 'Earth Elemental', 50, 9000, 5), hit(255647, "Light's Judgment", 5, 90_000, 1)], { class: 'Shaman' });
    const me = sample('A', [cast(1, 'Bolt', 75), cast(2, 'Blast', 5)], [hit(1, 'Bolt', 75, 1000, 25), hit(2, 'Blast', 5, 5000, 2)], { class: 'Shaman' });
    const spells = splitCauses(me, top)!.causes.flatMap((x) => x.facts).filter((f) => f.key === 'spell').map((f) => f.spell!.name);
    expect(spells).toEqual(['Blast']);
  });

  it('golpe mais fraco é força; ganho numa causa continua somando', () => {
    const me = sample('A', [cast(1, 'Bolt', 66), cast(2, 'Blast', 22)], [hit(1, 'Bolt', 66, 700, 22), hit(2, 'Blast', 22, 3500, 9)]);
    const s = splitCauses(me, ref);
    adds(s);
    expect(of(s, 'rhythm')!).toBeGreaterThan(0);
    expect(s!.causes[0].key).toBe('power');
  });

  it('iguais: tudo zero, sem dividir por zero', () => {
    const s = splitCauses(ref, ref);
    adds(s);
    expect(s!.causes.every((c) => Math.abs(c.perSec) < 1e-6)).toBe(true);
  });

  it('spec de pet: casts e força viram uma causa só', () => {
    const pets = hit(90, 'Fel Firebolt', 400, 1000, 100);
    const me = sample('A', [cast(1, 'Bolt', 50)], [hit(1, 'Bolt', 50, 1000, 10), pets]);
    const r = sample('R', [cast(1, 'Bolt', 60)], [hit(1, 'Bolt', 60, 1000, 20), pets]);
    const s = splitCauses(me, r);
    adds(s);
    expect(s!.causes.map((c) => c.key).sort()).toEqual(['crit', 'hits', 'rhythm']);
  });

  it('crítico: poucos golpes é sorte; muitos golpes e status diferente é status', () => {
    const few = (g: string, c: number, crit = 8000) => sample(g, [cast(1, 'Bolt', 40)], [hit(1, 'Bolt', 40, 1000, c)], { setup: { stats: stats(crit), itemLevel: 700, items: [], talents: [] } });
    const tag = (a: Sample, b: Sample) => splitCauses(a, b)!.causes.find((c) => c.key === 'crit')!.tag;
    expect(tag(few('A', 10), few('R', 13))).toBe('luck');
    const many = (g: string, c: number, crit = 8000) => sample(g, [cast(1, 'Bolt', 40)], [hit(1, 'Bolt', 20_000, 1000, c)], { setup: { stats: stats(crit), itemLevel: 700, items: [], talents: [] } });
    expect(tag(many('A', 5000, 6000), many('R', 6600))).toBe('stats');
    // a mesma quantidade de status e uma diferença que o acaso não explica: nem sorte, nem status
    expect(tag(many('A', 5000), many('R', 6600))).toBeUndefined();
  });

  it('sem os críticos da referência (o robô), o crítico não aparece e a conta ainda fecha', () => {
    const bot = sample('SimC', [{ spellId: 1, name: 'Bolt', times: at(60) }], [{ spellId: 1, name: 'Bolt', amount: 90_000, pet: false }]);
    const me = sample('A', [cast(1, 'Bolt', 50)], [hit(1, 'Bolt', 50, 1000, 10)]);
    const s = splitCauses(me, bot);
    adds(s);
    expect(of(s, 'crit')).toBeNull();
  });

  it('healer, Augmentation e análise antiga ficam sem causas', () => {
    expect(splitCauses(sample('H', ref.player.casts!, ref.player.damageBySpell!, { role: 'healer' }), ref)).toBeNull();
    expect(splitCauses(sample('E', ref.player.casts!, ref.player.damageBySpell!, { specId: 1473 }), ref)).toBeNull();
    const old = (g: string) => sample(g, [{ spellId: 1, name: 'Bolt', times: at(10) }], [{ spellId: 1, name: 'Bolt', amount: 9, pet: false }]);
    expect(splitCauses(old('A'), old('R'))).toBeNull();
  });
});
