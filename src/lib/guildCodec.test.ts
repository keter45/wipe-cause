import { describe, expect, it } from 'vitest';
import {
  BinReader,
  BinWriter,
  decodeAmt10Value,
  decodeReplay,
  decodeReport,
  encodeAmt10Value,
  encodeReplay,
  encodeReport,
  indexReplayPack,
  medianMaxHp,
  packReplays,
  rdpReconstruct,
  rdpSimplify,
  withReplay,
} from './guildCodec';
import { compressZstd, decompressZstd, isZstd } from './guildZstd';
import type { LogReport, Pull } from '../types';

describe('primitivos binários e quantização', () => {
  it('varint e svarint preservam inteiros grandes e negativos', () => {
    const w = new BinWriter(16);
    const unsigned = [0, 1, 127, 128, 65535, 1_307_939, 1_765_000_000_000];
    const signed = [0, -1, 1, -128, 128, -500_000, 500_000];
    for (const v of unsigned) w.varint(v);
    for (const v of signed) w.svarint(v);
    w.str('Ula\'tek · ação');
    const r = new BinReader(w.finish());
    for (const v of unsigned) expect(r.varint()).toBe(v);
    for (const v of signed) expect(r.svarint()).toBe(v);
    expect(r.str()).toBe('Ula\'tek · ação');
  });

  it('amt10 é exato de 0 a 31 e tem erro relativo <= 1,6% até bilhões', () => {
    for (let v = 0; v < 32; v++) expect(decodeAmt10Value(encodeAmt10Value(v))).toBe(v);
    for (const v of [50, 999, 12_345, 132_525, 487_392, 1_294_813, 54_321_987, 1_500_000_000]) {
      const dec = decodeAmt10Value(encodeAmt10Value(v));
      const relErr = Math.abs(dec - v) / v;
      expect(relErr).toBeLessThanOrEqual(0.016);
    }
    expect(decodeAmt10Value(encodeAmt10Value(-10))).toBe(0);
  });

  it('RDP simplifica retas/parados e reconstrói dentro de 0,25 yd', () => {
    // parado por 20 pontos, depois anda em linha reta por 20 pontos, depois vira 90 graus
    const xy: number[] = [];
    for (let i = 0; i < 20; i++) xy.push(100, 200);
    for (let i = 1; i <= 20; i++) xy.push(100 + i * 5, 200);
    for (let i = 1; i <= 20; i++) xy.push(200, 200 + i * 4);
    const { idxs, xs, ys } = rdpSimplify(xy, 2.5);
    expect(idxs.length).toBeLessThanOrEqual(5);
    const back = rdpReconstruct(xy.length / 2, idxs, xs, ys);
    expect(back.length).toBe(xy.length);
    for (let i = 0; i < xy.length / 2; i++) {
      const dist = Math.hypot(back[i * 2] - xy[i * 2], back[i * 2 + 1] - xy[i * 2 + 1]);
      expect(dist).toBeLessThanOrEqual(2.6);
    }
  });
});

function samplePull(): Pull {
  return {
    id: 3,
    encounterId: 3420,
    encounterName: 'The Coiled Altar',
    difficultyId: 16,
    difficultyName: 'Mythic',
    groupSize: 20,
    pullNumber: 4,
    pullNumberAll: 4,
    startMs: 1_764_700_000_000,
    startLocal: '21:00:00',
    tzOffsetHours: -3,
    durationMs: 10_000,
    cutoffT: 8_000,
    analyzedMs: 8_000,
    success: false,
    incomplete: false,
    bosses: [{ guid: 'Creature-0-1', name: 'Altar', npcId: 200001, maxHp: 10_000_000, hpPct: 42.3, hpPctAtCutoff: 45.1 }],
    players: [
      {
        guid: 'Player-1-A',
        name: 'Kaelis',
        class: 'Hunter',
        specId: 254,
        role: 'dps',
        damageDone: 500_000,
        dps: 62_500.1234,
        healingDone: 10_000,
        hps: 1250,
        damageTaken: 100_000,
        deaths: 1,
        healthPotions: 1,
        healthstones: 0,
        defensivesUsed: [],
        takenByAbility: [],
        interrupts: 1,
        interruptAttempts: 1,
        canInterrupt: true,
        interruptLog: [],
        casts: [{ spellId: 19434, name: 'Aimed Shot', times: [100, 2600, 5100, 7900], guide: true }, { spellId: 6603, name: 'Auto Shot', times: [50] }],
        damageBySpell: [{ spellId: 19434, name: 'Aimed Shot', amount: 400_000, pet: false, hits: 40, crits: 12, critAmount: 160_000 }],
        bursts: [{ start: 100, end: 20_100, cooldowns: [{ t: 100, spellId: 288613, name: 'Trueshot', source: null }], damage: 300_000, hits: 30, crits: 10, critAmount: 120_000, spells: [[19434, 250_000, 20, 9]] }],
        damageByTarget: [{ target: 'Altar', perSec: [0, 50_000, 0, 0, 120_000, 0, 80_000] }],
        setup: {
          itemLevel: 639.25,
          faction: 0,
          stats: { strength: 0, agility: 5000, stamina: 10000, intellect: 0, crit: 1200, haste: 800, mastery: 900, versatility: 400, leech: 0, avoidance: 0, speed: 0 },
          items: [{ slot: 0, itemId: 12345, ilvl: 639, enchant: null, gems: [111], bonusIds: [1, 2, 3] }],
          talents: [
            [100, 200, 1],
            [101, 201, 2],
          ],
          auras: [{ spellId: 400001, name: 'Flask', source: 'Player-1-A' }],
        },
        rotation: {
          specName: 'Marksmanship Hunter',
          patch: '12.1.5',
          tree: 'Sentinel',
          score: 94,
          downtimeMs: 500,
          activeMs: 7500,
          findings: [
            {
              id: 'abc',
              kind: 'downtime',
              title: { pt: 'Tempo parado', en: 'Downtime' },
              tip: { pt: 'Continue castando', en: 'Keep casting' },
              importance: 'high',
              count: 1,
              rate: 0.94,
              times: [1200],
              detail: { pt: '0,5s', en: '0.5s' },
              spellId: null,
            },
          ],
          opener: { expected: [{ spellId: 19434, name: 'Aimed Shot' }], actual: [{ spellId: 19434, name: 'Aimed Shot' }], missing: [], ok: true },
          cooldowns: [{ spellId: 288613, name: 'Trueshot', casts: 1, possible: 1, usage: 1 }],
          keyPoints: [{ pt: 'Ponto 1', en: 'Point 1' }],
          prioritySt: [{ spellId: 19434, name: 'Aimed Shot', note: { pt: 'no proc', en: 'on proc' } }],
          priorityAoe: [{ spellId: 257620, name: 'Multi-Shot', note: null }],
          sources: [{ title: 'Guide', url: 'https://example.com' }],
          buffs: [{ id: 260242, name: 'Precise Shots', maxStacks: 2, gains: 3, spans: [[200, 2000], [4500, 6200]], drops: [[6200, 19434]] }],
        },
      },
    ],
    deaths: [
      {
        order: 1,
        guid: 'Player-1-A',
        name: 'Kaelis',
        class: 'Hunter',
        role: 'dps',
        t: 7_500,
        ignored: false,
        killingBlow: null,
        killingBlowMechanic: null,
        deathKind: 'spike',
        stats: { maxHp: 1_000_000, belowHalfMs: 1000, maxHpPctLast3s: 80, damageTaken10s: 1_100_000, healingReceived10s: 100_000, healingPctOfMax10s: 10, underhealed: true },
        debuffs: [],
        mechanicDamage: [],
        causedBy: null,
        recap: [
          { t: 5_000, kind: 'damage', spellId: 9001, spellName: 'Venom', source: 'Altar', amount: 450_000, overkill: 0, absorbed: 20_000, hpPct: 55.2, mechanic: 'venom' },
          { t: 7_500, kind: 'damage', spellId: 9001, spellName: 'Venom', source: 'Altar', amount: 600_000, overkill: 50_000, absorbed: 0, hpPct: 0, mechanic: 'venom' },
        ],
        defensivesRecent: [],
        defensivesAvailable: [],
        usedHealthPotion: false,
        usedHealthstone: false,
        healthstoneKnown: true,
      },
      {
        order: 2,
        guid: 'Player-1-B',
        name: 'Other',
        class: 'Mage',
        role: 'dps',
        t: 9_500,
        ignored: true,
        killingBlow: null,
        killingBlowMechanic: null,
        deathKind: 'normal',
        stats: { maxHp: 1_000_000, belowHalfMs: null, maxHpPctLast3s: null, damageTaken10s: 1_000_000, healingReceived10s: 0, healingPctOfMax10s: 0, underhealed: true },
        debuffs: [],
        mechanicDamage: [],
        causedBy: null,
        recap: [{ t: 9_400, kind: 'damage', spellId: 9999, spellName: 'Wipe', source: 'Altar', amount: 1_000_000, overkill: 0, absorbed: 0, hpPct: 0 }],
        defensivesRecent: [],
        defensivesAvailable: [],
        usedHealthPotion: false,
        usedHealthstone: false,
        healthstoneKnown: false,
      },
    ],
    enemySpells: [],
    rulesFile: 'coiled-altar.yaml',
    mechanics: [
      {
        key: 'venom',
        name: 'Venom',
        spellId: 9001,
        kind: 'avoidable_damage',
        severity: 'major',
        tip: { pt: 'Saia da poça', en: 'Move out' },
        evaluated: true,
        failures: 1,
        summary: { pt: '1 falha', en: '1 failure' },
        players: [],
        events: [],
      },
    ],
    trigger: null,
    tracks: {
      stepMs: 250,
      units: [
        {
          guid: 'Player-1-A',
          name: 'Kaelis',
          kind: 'player',
          segs: [{ t0: 0, xy: [100, 100, 110, 100, 120, 100, 130, 100, 140, 100] }],
        },
        {
          guid: 'Creature-0-9',
          name: 'Axe',
          kind: 'enemy',
          seen: [0, 4, 8],
          lastLine: 2000,
          segs: [{ t0: 0, xy: [50, 50, 50, 50, 50, 50] }],
        },
      ],
    },
    fight: {
      players: ['Player-1-A'],
      sources: ['Altar'],
      spells: { '9001': 'Venom', '1111': 'TinyTick', '19434': 'Aimed Shot', '147362': 'Counter Shot', '9002': 'BossCast', '4987': 'Cleanse', '9003': 'PoisonDebuff' },
      ruleSpells: { '9001': 'venom' },
      hp: [[[0, 100], [500, 95], [1000, 80], [7500, 0]]],
      auras: [[0, 9001, 1000, 5000, 2, 1]],
      stacks: [[0, 9001, 3000, 2]],
      events: [
        // micro-dano não-mecânica (< 2% de 1M = 20k): deve ser filtrado
        [500, 0, 0, 1111, 5_000, 0],
        // micro-dano DE MECÂNICA (em ruleSpells): deve ser preservado!
        [1000, 0, 0, 9001, 5_000, 0],
        // dano normal (>= 20k): preservado
        [2000, 0, 0, 1111, 120_000, 0],
        // cast: preservado com amount 0 e NO_UNIT
        [2500, 2, 0, 19434, 0, 65535],
        // interrupt: valor é spellId cortado (exato!)
        [3000, 3, 0, 147362, 9002, 0],
        // dispel: valor é spellId da aura removida (exato!)
        [3500, 4, 0, 4987, 9003, 0],
        // resurrect: preservado
        [8000, 5, 0, 20484, 0, 0],
      ],
      bosses: [{ guid: 'Creature-0-1', name: 'Altar', maxHp: 10_000_000, hp: [[0, 1000], [5000, 750], [10000, 423]] }],
      done: [[0, 0, 0, 50_000], [1, 0, 0, 60_000], [2, 0, 0, 40_000]],
      healed: [[0, 0, 10_000], [1, 0, 15_000]],
      healIn: [[0, 0, 20_000], [3, 0, 30_000]],
      zones: [{ t: 1000, end: 5000, spellId: 51052, caster: 0, x: 10.1234, y: -5.6789, radius: 8 }],
    },
  };
}

describe('codec binário de report (WCR1) e replay (WCP1) com Zstd', () => {
  it('encodeReport/decodeReport preserva dados, deduplica e remove recap só de mortes ignoradas', async () => {
    const p1 = samplePull();
    const p2 = { ...structuredClone(p1), id: 4, pullNumber: 5 };
    const report: LogReport = {
      file: 'WoWCombatLog.txt',
      logVersion: 22,
      advancedLogging: true,
      lines: 50_000,
      parseMs: 400,
      pulls: [p1, p2],
      deathCutoff: 4,
      ignoredShortPulls: 0,
      ruleErrors: [],
    };
    const origSnap = JSON.stringify(report);
    const bin = encodeReport(report);
    // não muta o original
    expect(JSON.stringify(report)).toBe(origSnap);

    // round-trip completo com Zstd
    const zstd = await compressZstd(bin, 12);
    expect(isZstd(zstd)).toBe(true);
    const back = decodeReport(decompressZstd(zstd));

    expect(back.pulls).toHaveLength(2);
    const bp = back.pulls[0];
    expect(bp.players[0].setup?.items).toEqual(p1.players[0].setup?.items);
    expect(bp.players[0].setup?.talents).toEqual(p1.players[0].setup?.talents);
    expect(bp.players[0].setup?.auras).toEqual(p1.players[0].setup?.auras);
    expect(bp.players[0].casts).toEqual(p1.players[0].casts);
    expect(bp.players[0].damageBySpell).toEqual(p1.players[0].damageBySpell);
    expect(bp.players[0].bursts).toEqual(p1.players[0].bursts);
    expect(bp.players[0].rotation?.keyPoints).toEqual(p1.players[0].rotation?.keyPoints);
    expect(bp.players[0].rotation?.opener?.expected).toEqual(p1.players[0].rotation?.opener?.expected);
    expect(bp.players[0].rotation?.buffs).toEqual(p1.players[0].rotation?.buffs);
    expect(bp.mechanics[0].tip).toEqual(p1.mechanics[0].tip);
    // damageByTarget esparso preservando zeros e valores com <= 1,6% de erro
    expect(bp.players[0].damageByTarget?.[0].perSec[0]).toBe(0);
    expect(bp.players[0].damageByTarget?.[0].perSec[2]).toBe(0);
    expect(Math.abs(bp.players[0].damageByTarget![0].perSec[4] - 120_000) / 120_000).toBeLessThanOrEqual(0.016);
    // morte considerada mantém recap; morte ignorada fica sem recap
    expect(bp.deaths[0].recap).toHaveLength(2);
    expect(bp.deaths[0].recap[0].mechanic).toBe('venom');
    expect(bp.deaths[0].recap[0].hpPct).toBe(55);
    expect(bp.deaths[1].recap).toEqual([]);
    // tracks mantidos no report
    expect(bp.tracks?.units[0].segs[0].xy).toEqual([100, 100, 110, 100, 120, 100, 130, 100, 140, 100]);
    expect(bp.tracks?.units[1].seen).toEqual([0, 4, 8]);
    expect(bp.tracks?.units[1].lastLine).toBe(2000);
    expect(medianMaxHp(report)).toBe(1_000_000);
  });

  it('noite antiga, sem críticos, bursts nem a marca do guia, volta igual', () => {
    const p = samplePull();
    const pl = p.players[0];
    pl.casts = pl.casts!.map(({ guide: _, ...c }) => c);
    pl.damageBySpell = pl.damageBySpell!.map(({ hits: _h, crits: _c, critAmount: _a, ...s }) => s);
    delete pl.bursts;
    const back = decodeReport(encodeReport({ file: 'x', logVersion: 22, advancedLogging: true, lines: 1, parseMs: 1, pulls: [p], deathCutoff: 4, ignoredShortPulls: 0, ruleErrors: [] })).pulls[0].players[0];
    expect(back.casts).toEqual(pl.casts);
    expect(back.damageBySpell).toEqual(pl.damageBySpell);
    expect('bursts' in back).toBe(false);
  });

  it('encodeReplay/decodeReplay preserva mecânicas, filtra micro-dano não-mecânica e recompõe com withReplay', async () => {
    const pull = samplePull();
    const bin = encodeReplay(pull, 1_000_000);
    const zstd = await compressZstd(bin, 9);
    expect(isZstd(zstd)).toBe(true);
    const part = decodeReplay(decompressZstd(zstd));

    // campos do report não vêm no replay
    expect(part.players).toBeUndefined();
    expect(part.deaths).toBeUndefined();
    expect(part.bosses).toBeUndefined();
    expect(part.encounterName).toBeUndefined();

    // fight preservado
    const f = part.fight!;
    expect(f.players).toEqual(['Player-1-A']);
    expect(f.sources).toEqual(['Altar']);
    expect(f.ruleSpells).toEqual({ '9001': 'venom' });
    // micro-dano não-mecânica (5000 em spell 1111) saiu; dano de mecânica (5000 em 9001), dano >= 20k, cast, interrupt, dispel e rez ficaram
    expect(f.events).toHaveLength(6);
    expect(f.events.map((e) => [e[0], e[1], e[3]])).toEqual([
      [1000, 0, 9001],
      [2000, 0, 1111],
      [2500, 2, 19434],
      [3000, 3, 147362],
      [3500, 4, 4987],
      [8000, 5, 20484],
    ]);
    // NO_UNIT, interrupt e dispel spellId exatos
    expect(f.events[2][5]).toBe(65535);
    expect(f.events[3][4]).toBe(9002);
    expect(f.events[4][4]).toBe(9003);
    // done agrupado em buckets de 2s: seg 0+1 = 110k, seg 2 = 40k
    expect(f.done).toHaveLength(2);
    expect(f.done[0][0]).toBe(0);
    expect(Math.abs(f.done[0][3] - 110_000) / 110_000).toBeLessThanOrEqual(0.016);
    expect(f.done[1][0]).toBe(2);
    // hp em grade 250ms reconstruído nos pontos de mudança
    expect(f.hp[0][0]).toEqual([0, 100]);
    expect(f.hp[0].some(([t, v]) => t === 1000 && v === 80)).toBe(true);
    expect(f.hp[0].some(([t, v]) => t === 7500 && v === 0)).toBe(true);
    // auras, stacks, bosses e zones
    expect(f.auras).toEqual([[0, 9001, 1000, 5000, 2, 1]]);
    expect(f.stacks).toEqual([[0, 9001, 3000, 2]]);
    expect(f.bosses[0].hp).toEqual([[0, 1000], [5000, 750], [10000, 423]]);
    expect(f.zones?.[0].x).toBe(10.12);

    // mescla de volta no pull do report
    const merged = withReplay({ ...pull, fight: undefined }, part);
    expect(merged.players).toBe(pull.players);
    expect(merged.bosses).toBe(pull.bosses);
    expect(merged.fight).toBe(part.fight);
  });

  it('packReplays/indexReplayPack empacota e extrai múltiplos replays Zstd zero-copy', async () => {
    const pull = samplePull();
    const z1 = await compressZstd(encodeReplay(pull, 1_000_000), 9);
    const z2 = await compressZstd(encodeReplay({ ...pull, id: 9, durationMs: 5_000 }, 1_000_000), 9);
    const pack = packReplays([
      { name: 'aa11-100', bytes: z1 },
      { name: 'aa11-200', bytes: z2 },
    ]);
    const idx = indexReplayPack(pack);
    expect([...idx.keys()]).toEqual(['aa11-100', 'aa11-200']);
    expect(idx.get('aa11-100')).toEqual(z1);
    expect(idx.get('aa11-200')).toEqual(z2);
    const decoded = decodeReplay(decompressZstd(idx.get('aa11-200')!));
    expect(decoded.id).toBe(9);
  });

  it('rejeita magic header inválido', () => {
    expect(() => decodeReport(new Uint8Array([1, 2, 3, 4]))).toThrow();
    expect(() => decodeReplay(new Uint8Array([1, 2, 3, 4]))).toThrow();
    expect(() => indexReplayPack(new Uint8Array([1, 2, 3, 4]))).toThrow();
  });
});
