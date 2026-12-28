import { describe, expect, it } from 'vitest';
import type { LogReport } from '../types';
import { compact } from './history';
import { player, pull } from '../lib/test-fixtures';

describe('compact (histórico da Evolução)', () => {
  it('tira as séries da note de CDs de cura', () => {
    const p = pull(0, 0, 1000, {
      raidSeries: { alive: [1], low: [0], maxHpK: [1], unavoidableK: [0] },
      enemyHits: [[0, 1, 2]],
      players: [player('A', { cdHeals: [[0, 740, 1, 0]] })],
    });
    const out = compact({ pulls: [p] } as unknown as LogReport);
    expect(out.pulls[0].raidSeries).toBeUndefined();
    expect(out.pulls[0].enemyHits).toBeUndefined();
    expect(out.pulls[0].players[0].cdHeals).toBeUndefined();
    expect(out.pulls[0].players[0].name).toBe('A-Realm');
  });

  it('é equivalente a structuredClone + delete e não muta a entrada', () => {
    const full = {
      file: 'test.txt',
      logVersion: 21,
      advancedLogging: true,
      lines: 100,
      parseMs: 5,
      deathCutoff: 0,
      ignoredShortPulls: 0,
      ruleErrors: [],
      pulls: [
        pull(0, 1000, 60_000, {
          raidSeries: { alive: [20], low: [0], maxHpK: [100], unavoidableK: [5] },
          enemyHits: [[1, 2, 3]],
          tracks: { stepMs: 500, units: [] },
          deaths: [
            {
              order: 1,
              guid: 'Player-1-AAAA',
              name: 'A-Realm',
              class: 'Mage',
              role: 'dps',
              t: 10_000,
              ignored: false,
              killingBlow: null,
              killingBlowMechanic: null,
              deathKind: 'normal',
              stats: { maxHp: 100, belowHalfMs: null, maxHpPctLast3s: null, damageTaken10s: 0, healingReceived10s: 0, healingPctOfMax10s: null, underhealed: false },
              debuffs: [{ spellId: 1, name: 'x', stacks: 1, source: 'b', appliedT: 0, mechanic: null, tip: null }],
              mechanicDamage: [{ key: 'k', name: 'K', amount: 1, pct: 100, failT: null }],
              causedBy: null,
              recap: [{ t: 1, kind: 'damage', spellId: 1, spellName: 's', source: 'b', amount: 1, overkill: 0, absorbed: 0, hpPct: 0 }],
              defensivesRecent: [],
              defensivesAvailable: [],
              usedHealthPotion: false,
              usedHealthstone: false,
              healthstoneKnown: false,
              positions: { t: 10_000, units: [] },
            },
          ],
          mechanics: [
            {
              key: 'm1', name: 'M1', spellId: 10, kind: 'avoidable_damage', severity: 'major', tip: { pt: 'p', en: 'e' },
              evaluated: true, failures: 1, summary: { pt: 's', en: 's' }, players: [],
              events: [{ t: 1, player: 'A', detail: { pt: 'd', en: 'd' } }],
              snapshots: [{ t: 1, units: [] }],
            },
          ],
          players: [
            player('A', {
              takenByAbility: [{ spellId: 1, name: 'a', source: 'b', amount: 10, hits: 1 }],
              interruptLog: [{ t: 1, spellId: 1, spell: 'k', targetSpellId: null, targetSpell: null }],
              casts: [{ spellId: 1, name: 's', times: [1] }],
              damageBySpell: [{ spellId: 1, name: 's', amount: 10, pet: false }],
              healingBySpell: [{ spellId: 1, name: 'h', amount: 10, pet: false }],
              setup: { stats: { strength: 0, agility: 0, stamina: 0, intellect: 0, crit: 0, haste: 0, mastery: 0, versatility: 0, leech: 0, avoidance: 0, speed: 0 }, itemLevel: 600, items: [], talents: [] },
              cdHeals: [[0, 1, 2, 3]],
              damageByTarget: [{ target: 'Boss', perSec: [1] }],
              bursts: [{ start: 0, end: 10, cooldowns: [], damage: 1, hits: 1, crits: 0, critAmount: 0, spells: [] }],
              rotation: {
                specName: 'Fire',
                patch: '12.0',
                tree: 'Sunfury',
                score: 90,
                findings: [{ id: 'f1', title: { pt: 't', en: 't' }, tip: { pt: 'tip', en: 'tip' }, importance: 'high', count: 1, rate: 0.5, times: [100], detail: { pt: 'det', en: 'det' }, spellId: 1 }],
                opener: null,
                downtimeMs: 100,
                activeMs: 5000,
                idle: [[0, 100]],
                cooldowns: [{ spellId: 1, name: 'Combustion', casts: 1, possible: 1, usage: 1 }],
                keyPoints: [],
                prioritySt: [],
                priorityAoe: [],
                sources: [],
                buffs: [],
                uptimes: [],
                targets: [1],
              },
            }),
          ],
        }),
      ],
    } as LogReport;

    const before = structuredClone(full);
    const rotKeep = new Set(['specName', 'patch', 'tree', 'score', 'findings', 'downtimeMs', 'activeMs', 'cooldowns']);
    const expected = structuredClone(full);
    for (const p of expected.pulls) {
      delete p.raidSeries;
      delete p.enemyHits;
      delete p.tracks;
      for (const d of p.deaths) {
        delete (d as Partial<typeof d>).recap;
        delete (d as Partial<typeof d>).debuffs;
        delete (d as Partial<typeof d>).mechanicDamage;
        delete d.positions;
      }
      for (const m of p.mechanics) {
        delete (m as Partial<typeof m>).events;
        delete m.snapshots;
      }
      for (const pl of p.players) {
        for (const k of ['takenByAbility', 'interruptLog', 'casts', 'damageBySpell', 'healingBySpell', 'setup', 'cdHeals', 'damageByTarget', 'bursts'] as const) {
          delete (pl as Partial<typeof pl>)[k];
        }
        const rot = pl.rotation as unknown as Record<string, unknown>;
        for (const k of Object.keys(rot)) if (!rotKeep.has(k)) delete rot[k];
        for (const f of pl.rotation!.findings) {
          delete (f as Partial<typeof f>).tip;
          delete (f as Partial<typeof f>).detail;
        }
      }
    }

    const actual = compact(full);
    expect(actual).toEqual(expected);
    expect(full).toEqual(before);
    expect(Object.keys(actual.pulls[0].players[0].rotation!).sort()).toEqual([...rotKeep].sort());
    expect('tip' in actual.pulls[0].players[0].rotation!.findings[0]).toBe(false);
    expect('detail' in actual.pulls[0].players[0].rotation!.findings[0]).toBe(false);
  });
});
