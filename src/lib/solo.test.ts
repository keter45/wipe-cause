import { describe, expect, it } from 'vitest';
import type { MechanicResult, RotationFinding, RotationResult } from '../types';
import { advantageWindows, casesToFix, castDiff, fineChecks, fineTitle, lateDeath, losses, myDeaths, myMechanicFailures, mergeLosses, referenceLosses, soloEvolution, soloNight, takenMoreThan, type Loss } from './solo';
import { detectCooldowns } from './performance';
import { meIn } from './mode';
import { graphTimeline } from './wclApi';
import { death, player, pull } from './test-fixtures';

const finding = (over: Partial<RotationFinding>): RotationFinding => ({
  id: 'x', kind: 'proc', title: 'X perdido', tip: '', importance: 'medium', count: 0, rate: 1, times: [], detail: '', spellId: null, ...over,
});
const rotation = (findings: RotationFinding[], over: Partial<RotationResult> = {}): RotationResult => ({
  specName: 'Fire Mage', patch: '12.1', tree: null, score: 80, findings, opener: null, downtimeMs: 0, activeMs: 120_000, cooldowns: [],
  keyPoints: [], prioritySt: [], priorityAoe: [], sources: [], ...over,
});
const mechanic = (over: Partial<MechanicResult>): MechanicResult => ({
  key: 'm', name: 'Onda', spellId: 5, kind: 'avoidable_damage', severity: 'major', tip: 'Saia da onda.', evaluated: true, failures: 1, summary: '',
  players: [], events: [], ...over,
});

describe('números do player batem com os das outras telas', () => {
  it('erros por ocorrência; os acertos só quando são mais', () => {
    const me = player('A');
    const p = pull(0, 0, 60_000, {
      players: [me],
      mechanics: [
        mechanic({ failures: 19, incidents: 4, players: [{ guid: 'A', name: 'A-Realm', count: 9, incidents: 2, amount: 0, firstT: 1, credit: false, message: 'A pegou 9x' }] }),
        mechanic({ key: 's', name: 'Stacks', kind: 'stack_limit', players: [{ guid: 'A', name: 'A-Realm', count: 12, amount: 0, firstT: 1, credit: false, message: '' }] }),
      ],
    });
    const s = { pull: p, player: me };
    expect(myMechanicFailures(s).map((f) => [f.mistakes, f.hits])).toEqual([[2, 9], [1, null]]);
    expect(soloNight([p], 'A-Realm')[0].pulls[0].mechFails).toBe(3);
    expect(losses(s).map((l) => l.title)).toEqual(expect.arrayContaining(['Onda: 2 erros', 'Stacks: 1 erro']));
  });

  it('morte depois do corte não conta, mas não é sobreviver', () => {
    const me = player('A');
    const s = { pull: pull(0, 0, 60_000, { players: [me], cutoffT: 30_000, deaths: [death('A', 40_000, { ignored: true })] }), player: me };
    expect(myDeaths(s)).toEqual([]);
    expect(lateDeath(s)?.t).toBe(40_000);
    expect(soloNight([s.pull], 'A-Realm')[0].pulls[0]).toMatchObject({ died: null, diedLate: 40_000 });
    expect(lateDeath({ pull: pull(1, 0, 60_000, { players: [me] }), player: me })).toBeNull();
  });

  it('o que foi bem é dito como acerto, e não com o título do erro', () => {
    expect(fineTitle('Divine Purpose perdido')).toBe('Divine Purpose: nenhum perdido');
    expect(fineTitle('Holy Power desperdiçado')).toBe('Holy Power: nada desperdiçado');
    expect(fineTitle('Expurgation fora do alvo')).toBe('Expurgation mantido no alvo');
    expect(fineTitle('Swiftmend parado')).toBe('Swiftmend: usado na hora');
    expect(fineTitle('Tempo sem castar')).toBe('Sem tempo parado');
    expect(fineTitle('Vanish sem Garrote')).toBe('Vanish sem Garrote: nenhuma vez');
  });

  it('checagem que já está na lista de erros não aparece com ✓', () => {
    const me = player('A', {
      damageDone: 1_000_000,
      rotation: rotation([finding({ id: 'abc', kind: 'downtime', title: 'Tempo sem castar' }), finding({ id: 'dp', title: 'Divine Purpose perdido', spellId: 7 }), finding({ id: 'hs', title: 'Hot Streak! perdido' })], { downtimeMs: 9_000 }),
    });
    const ls = losses({ pull: pull(0, 0, 60_000, { players: [me] }), player: me });
    expect(fineChecks(me.rotation, ls)).toEqual(['Divine Purpose: nenhum perdido', 'Hot Streak!: nenhum perdido']);
    expect(fineChecks(me.rotation, [...ls, { ...ls[0], key: 'dec:x', spellId: 7 }])).toEqual(['Hot Streak!: nenhum perdido']);
  });
});

describe('modo solo', () => {
  it('você: o personagem escolhido se estiver no pull, senão quem gravou o log', () => {
    const p = pull(0, 0, 60_000, { ownerGuid: 'B' });
    expect(meIn(p, null)?.guid).toBe('B');
    expect(meIn(p, 'C-Realm')?.guid).toBe('C');
    expect(meIn(p, 'Outro-Realm')?.guid).toBe('B');
    expect(meIn(pull(1, 0, 60_000), null)).toBeNull();
  });

  it('dano perdido: morte cedo, tempo parado, proc e DoT viram dano; mecânica pesa pela severidade', () => {
    const me = player('A', {
      damageDone: 12_000_000, // 100k por segundo vivo
      aliveMs: 120_000,
      casts: [{ spellId: 10, name: 'Fireball', times: Array.from({ length: 60 }, (_, i) => i * 2000) }],
      damageBySpell: [{ spellId: 20, name: 'Ignite', amount: 1_800_000, pet: false }],
      rotation: rotation(
        [
          finding({ id: 'always_be_casting', kind: 'downtime', title: 'Tempo sem castar' }),
          finding({ id: 'hot_streak', kind: 'proc', title: 'Hot Streak perdido', count: 3, rate: 0.8 }),
          finding({ id: 'ignite', kind: 'dot_uptime', title: 'Ignite fora do alvo', count: 2, rate: 0.6, spellId: 20 }),
        ],
        { downtimeMs: 15_000 },
      ),
    });
    const p = pull(0, 0, 180_000, {
      analyzedMs: 180_000,
      players: [me],
      deaths: [death('A', 120_000, { defensivesAvailable: [{ spellId: 45438, name: 'Ice Block', kind: 'personal' }] })],
      mechanics: [mechanic({ players: [{ guid: 'A', name: 'A-Realm', count: 2, amount: 0, firstT: 30_000, credit: false, message: '2 ondas' }] })],
    });
    const ls = losses({ pull: p, player: me });
    const by = Object.fromEntries(ls.map((l) => [l.kind, l]));
    expect(by.death.lost).toBe(6_000_000); // 60s restantes × 100k
    expect(by.death.tip).toContain('Ice Block');
    expect(by.downtime.lost).toBe(1_500_000);
    expect(by.proc.lost).toBe(600_000); // 3 × 200k por cast
    expect(by.dot.lost).toBeCloseTo(1_200_000); // 1,8M em 60% do tempo -> faltaram 40%
    expect(by.avoidable.weightSec).toBe(60); // grave × 2 erros
    expect(ls[0].kind).toBe('death');
  });

  it('onde a referência abriu vantagem: trechos sem sobrepor, maiores primeiro, com os casts', () => {
    const mine = [100, 100, 100, 100, 100, 100, 100, 100, 100];
    const ref = [100, 100, 900, 900, 900, 100, 100, 400, 100];
    const me = player('A', { damageTimeline: mine, casts: [{ spellId: 10, name: 'Fireball', times: [11_000] }] });
    const top = player('B', { damageTimeline: ref, casts: [{ spellId: 30, name: 'Combustion', times: [10_500] }, { spellId: 10, name: 'Fireball', times: [12_000] }] });
    const p = pull(0, 0, 45_000, { players: [me, top] });
    const ws = advantageWindows({ pull: p, player: me }, { pull: p, player: top });
    expect(ws.map((w) => w.startMs)).toEqual([10_000, 25_000]);
    expect(ws[0].ref - ws[0].mine).toBe(2400);
    expect(castDiff(ws[0]).map((c) => c.name)).toEqual(['Combustion']);
  });

  it('dano tomado bem acima da referência, por minuto vivo', () => {
    const me = player('A', { aliveMs: 60_000, takenByAbility: [{ spellId: 5, name: 'Onda', source: 'Boss', amount: 900, hits: 3 }, { spellId: 6, name: 'Aura', source: 'Boss', amount: 100, hits: 9 }] });
    const top = player('B', { aliveMs: 120_000, takenByAbility: [{ spellId: 5, name: 'Onda', source: '', amount: 200, hits: 1 }, { spellId: 6, name: 'Aura', source: '', amount: 200, hits: 9 }] });
    const p = pull(0, 0, 120_000, { players: [me, top] });
    expect(takenMoreThan({ pull: p, player: me }, { pull: p, player: top }).map((r) => r.name)).toEqual(['Onda']);
  });

  it('noite e evolução: erros que se repetem por boss e o melhor de cada noite', () => {
    const me = (dmg: number, t: number | null) =>
      pull(0, 0, 120_000, {
        ownerGuid: 'A',
        players: [player('A', { damageDone: dmg, aliveMs: 120_000, rotation: rotation([finding({ id: 'always_be_casting', kind: 'downtime', title: 'Tempo sem castar' })], { downtimeMs: 10_000 }) })],
        deaths: t != null ? [death('A', t)] : [],
      });
    const night = soloNight([me(12e6, 30_000), me(24e6, null), { ...me(1, null), dungeon: true }], null);
    expect(night).toHaveLength(1);
    expect(night[0].pulls).toHaveLength(2);
    expect(Math.round(night[0].best!.output)).toBe(200_000);
    expect(night[0].recurring.map((r) => r.title)).toEqual(['Tempo sem castar']);
    const evo = soloEvolution(
      [
        { id: '2', title: 'n2', raidStartMs: 2, pulls: [me(24e6, null)] },
        { id: '1', title: 'n1', raidStartMs: 1, pulls: [me(12e6, 30_000)] },
      ],
      'Boss · Mythic',
      null,
    );
    expect(evo.map((e) => [e.id, Math.round(e.bestOutput), e.deathsPerPull])).toEqual([
      ['1', 100_000, 1],
      ['2', 200_000, 0],
    ]);
  });

  it('evolução com o histórico compacto: mecânica sem `events` conta o erro e usa o firstT', () => {
    const failed = mechanic({ players: [{ guid: 'A', name: 'A-Realm', count: 2, amount: 0, firstT: 30_000, credit: false, message: '2 ondas' }] });
    // como history.rs e web/history.ts gravam: `events` e `snapshots` saem das mecânicas
    const { events: _events, ...compact } = failed;
    const p = pull(0, 0, 120_000, { ownerGuid: 'A', players: [player('A', { damageDone: 12e6, aliveMs: 120_000 })], mechanics: [compact as MechanicResult] });
    const mech = losses({ pull: p, player: p.players[0] }).find((l) => l.kind === 'avoidable');
    expect(mech?.times).toEqual([30_000]);
    const evo = soloEvolution([{ id: '1', title: 'n1', raidStartMs: 1, pulls: [p] }], 'Boss · Mythic', null);
    expect(evo.map((e) => e.mechPerPull)).toEqual([2]);
  });

  it('gráfico do Warcraft Logs vira dano por janela de 5s (série Total, por segundo)', () => {
    const json = { data: { series: [{ name: 'Player', data: [9, 9] }, { name: 'Total', pointStart: 1000, pointInterval: 2500, data: [100, 100, 200, 400] }] } };
    expect(graphTimeline(json, 1000, 10_000)).toEqual([500, 1500]);
  });
});

describe('para o próximo pull: a lista única', () => {
  const loss = (over: Partial<Loss>): Loss => ({ key: 'k', kind: 'rotation', title: 'T', detail: '', tip: '', lost: null, weightSec: 1, times: [], spellId: null, ...over });

  it('a referência vira erro: cooldown a menos com os usos que faltaram, e a barra você × referência', () => {
    const cast = (spellId: number, name: string, times: number[]) => ({ spellId, name, times });
    const a = player('A', { class: 'Mage', aliveMs: 300_000, casts: [cast(12472, 'Icy Veins', [10_000])] });
    const b = player('B', { class: 'Mage', aliveMs: 300_000, casts: [cast(12472, 'Icy Veins', [10_000, 130_000, 250_000])] });
    const p = pull(0, 0, 300_000, { players: [a, b] });
    const me = { pull: p, player: a };
    const ref = { pull: p, player: b };
    const cds = detectCooldowns([me, ref]);
    const out = referenceLosses(me, ref, cds, [], null, 'Zerokis');
    const veins = out.find((l) => l.key === 'ref-cd:Icy Veins')!;
    expect(veins.kind).toBe('cooldown');
    expect(veins.times).toEqual([130_000, 250_000]);
    expect(veins.vs).toEqual({ you: 1, ref: 3, kind: 'count' });
    expect(veins.weightSec).toBe(24);
  });

  it('totem de utilidade e racial de outra raça não viram erro', () => {
    const cast = (spellId: number, name: string, times: number[]) => ({ spellId, name, times });
    const a = player('A', { class: 'Shaman', aliveMs: 480_000, casts: [cast(192077, 'Wind Rush Totem', [108_000]), cast(383013, 'Poison Cleansing Totem', [291_000])] });
    const b = player('B', {
      class: 'Shaman',
      aliveMs: 480_000,
      casts: [cast(192077, 'Wind Rush Totem', [268_000]), cast(383013, 'Poison Cleansing Totem', [258_000]), cast(33697, 'Blood Fury', [10_000, 145_000, 294_000, 414_000])],
    });
    const p = pull(0, 0, 480_000, { players: [a, b] });
    const [me, ref] = [{ pull: p, player: a }, { pull: p, player: b }];
    expect(referenceLosses(me, ref, detectCooldowns([me, ref]), [], null, 'Ref')).toEqual([]);
  });

  it('decisões e contexto dos tops viram erros com a barra', () => {
    const p = pull(0, 0, 60_000, { players: [player('A')] });
    const me = { pull: p, player: p.players[0] };
    const out = referenceLosses(
      me,
      null,
      new Map(),
      [{ kind: 'proc_lost', buff: 48108, name: 'Hot Streak', consumers: [{ spellId: 11366, name: 'Pyroblast' }], you: 0.8, tops: 0.97, n: 20, times: [5_000] }],
      null,
      'tops',
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ kind: 'proc', spellId: 48108, times: [5_000] });
    expect(out[0].vs!.kind).toBe('rate');
  });

  it('não repete: a mesma habilidade e o mesmo tipo da rotação ficam; cooldown já cobrado sai', () => {
    const own = [loss({ key: 'rot:hot', kind: 'proc', spellId: 1, weightSec: 10 }), loss({ key: 'rot:cds', kind: 'cooldown', weightSec: 24 })];
    const fromRef = [
      loss({ key: 'dec:proc', kind: 'proc', spellId: 1, weightSec: 5 }),
      loss({ key: 'ref-cd:SK', kind: 'cooldown', spellId: 7, weightSec: 12 }),
      loss({ key: 'ref-cd:AS', kind: 'cooldown', spellId: 8, weightSec: 12 }),
      loss({ key: 'ref-cpm:LB', kind: 'rotation', spellId: 9, weightSec: 2 }),
      loss({ key: 'ctx:LB', kind: 'rotation', spellId: 9, weightSec: 2 }),
    ];
    const out = mergeLosses(own, fromRef, [7]);
    expect(out.map((l) => l.key)).toEqual(['rot:cds', 'ref-cd:AS', 'rot:hot', 'ref-cpm:LB']);
  });

  it('três à vista e o resto atrás do "Mais N"', () => {
    const ls = Array.from({ length: 7 }, (_, i) => loss({ key: String(i) }));
    expect(casesToFix([]).top).toEqual([]);
    expect(casesToFix(ls.slice(0, 3)).rest).toEqual([]);
    const { top, rest } = casesToFix(ls);
    expect(top.map((l) => l.key)).toEqual(['0', '1', '2']);
    expect(rest).toHaveLength(4);
  });
});
