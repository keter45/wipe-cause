import { describe, expect, it } from 'vitest';
import { death, player, pull } from './test-fixtures';
import { unifyPlayerGuids } from './guids';

describe('GUIDs do WCL e do log', () => {
  // 14/10: 11 pulls do log e 8 do WCL; a Kuraa era Player-3209-0A6FE13C num e Player-0-0A6FE13C no outro
  it('o GUID sintético do WCL vira o real do mesmo player em tudo do pull', () => {
    const real = 'Player-3209-0A6FE13C';
    const fake = 'Player-0-0A6FE13C';
    const local = pull(0, 0, 60_000, { players: [{ ...player('x'), guid: real, name: 'Kuraa-Azralon-US' }] });
    const wcl = pull(1, 100_000, 60_000, {
      players: [{ ...player('x'), guid: fake, name: 'Kuraa-Azralon-US' }, { ...player('y'), guid: 'Player-0-0000BEEF', name: 'Outro-Azralon-US' }],
      deaths: [death(fake, 10_000)],
    });
    unifyPlayerGuids([local, wcl]);
    expect(wcl.players.map((p) => p.guid)).toEqual([real, 'Player-0-0000BEEF']);
    expect(wcl.deaths[0].guid).toBe(real);
  });

  it('mesmo final de GUID com outro nome não é a mesma pessoa', () => {
    const local = pull(0, 0, 60_000, { players: [{ ...player('x'), guid: 'Player-3209-0A6FE13C', name: 'Kuraa-Azralon-US' }] });
    const wcl = pull(1, 100_000, 60_000, { players: [{ ...player('x'), guid: 'Player-0-0A6FE13C', name: 'Outra-Stormrage-US' }] });
    unifyPlayerGuids([local, wcl]);
    expect(wcl.players[0].guid).toBe('Player-0-0A6FE13C');
  });

  it('troca GUIDs em todos os campos de player (equivalente a replaceDeep)', () => {
    const real = 'Player-3209-0A6FE13C';
    const fake = 'Player-0-0A6FE13C';
    const local = pull(0, 0, 60_000, { players: [{ ...player('x'), guid: real, name: 'Kuraa-Azralon-US' }] });
    const wcl = pull(1, 100_000, 60_000, {
      ownerGuid: fake,
      players: [{
        ...player('x'),
        guid: fake,
        name: 'Kuraa-Azralon-US',
        defensivesUsed: [{ spellId: 1, name: 'd', t: 1, source: fake }],
        buffsReceived: [{ spellId: 2, name: 'b', t: 2, source: fake }],
        setup: {
          stats: { strength: 0, agility: 0, stamina: 0, intellect: 0, crit: 0, haste: 0, mastery: 0, versatility: 0, leech: 0, avoidance: 0, speed: 0 },
          itemLevel: 600,
          items: [],
          talents: [],
          auras: [{ spellId: 3, name: 'Power Infusion', source: fake }],
        },
        bursts: [{
          start: 0,
          end: 10_000,
          cooldowns: [{ spellId: 4, name: 'Combustion', t: 0, source: fake }],
          damage: 1000,
          hits: 5,
          crits: 2,
          critAmount: 500,
          spells: [],
        }],
      }],
      deaths: [death(fake, 10_000, {
        defensivesRecent: [{ spellId: 1, name: 'd', t: 1, source: fake }],
        positions: { t: 10_000, units: [{ guid: fake, name: 'Kuraa', kind: 'player', x: 1, y: 2, ageMs: 0 }] },
        replay: { t: 10_000, from: 0, to: 10_000, focus: [fake], stacks: [{ guid: fake, pts: [[0, 1]] }], marks: [{ t: 5, guid: fake }] },
      })],
      mechanics: [{
        key: 'm', name: 'M', spellId: 1, kind: 'avoidable_damage', severity: 'major', tip: { pt: '', en: '' },
        evaluated: true, failures: 1, summary: { pt: '', en: '' }, events: [],
        players: [{ guid: fake, name: 'Kuraa', count: 1, amount: 1, firstT: 1, credit: false, message: { pt: '', en: '' } }],
        snapshots: [{ t: 1, units: [{ guid: fake, name: 'Kuraa', kind: 'player', x: 0, y: 0, ageMs: 0 }] }],
        casts: [{ t: 1, sourceGuid: 'Creature-1', source: 'Boss', interruptedBy: 'Kuraa', interruptedByGuid: fake }],
        dispels: [{ t: 1, targetGuid: fake, target: 'Kuraa', delayMs: 100, dispelledBy: 'Healer', dispelledByGuid: fake }],
        stackOrigins: [{ guid: fake, name: 'Kuraa', maxStacks: 2, avoidable: [], unavoidable: [], removed: [], unknown: 0 }],
        pairings: [
          {
            t: 1, roundStart: 0, sum: 2, target: 4, over: false, broke: true, counted: true, culprit: fake,
            members: [{ guid: fake, name: 'Kuraa', before: 1, approachYd: 1, share: 0.5, better: { guid: fake, name: 'Kuraa', stacks: 3, distYd: 2 } }],
            replay: { t: 1, from: 0, to: 2, focus: [fake], stacks: [{ guid: fake, pts: [[0, 1]] }], marks: [{ t: 1, guid: fake }] },
          },
          {
            t: 2, roundStart: 0, sum: 2, target: 4, over: false, broke: true, counted: true, culprit: null,
            members: [],
            replay: { from: 0, to: 2, tracks: [{ guid: fake, name: 'Kuraa', focus: true, pts: [], stacks: [] }], enemies: [{ guid: fake, name: 'E', kind: 'enemy', x: 0, y: 0, ageMs: 0 }] },
          },
        ],
        replays: [{ t: 1, from: 0, to: 2, focus: [fake], stacks: [{ guid: fake, pts: [] }], marks: [{ t: 1, guid: fake }] }],
        ghostYards: { spellId: 1, name: 'G', players: [{ guid: fake, name: 'Kuraa', yards: 5, ghosts: 1 }] },
      }],
      tracks: { stepMs: 500, units: [{ guid: fake, name: 'Kuraa', kind: 'ghost', owner: fake, segs: [{ t0: 0, xy: [1, 2] }] }] },
      casts: [{ t: 1, guid: 'Creature-1', spellId: 1, name: 'C', interruptedBy: fake, target: fake }],
      fight: { players: [fake], sources: [], spells: {}, ruleSpells: {}, hp: [], auras: [], events: [], bosses: [], done: [], healed: [], healIn: [] },
      orbs: { kinds: [], contactYd: 1, ground: [], carries: [[fake, 0, 1, 0]] },
      pickups: { kinds: [], items: [[0, fake, 0, 1, 2, 3]] },
      waves: [{ key: 'w', name: 'W', spellId: 1, guid: fake, from: 0, at: 1, x: 0, y: 0, angles: [], start: 0, speed: 1, width: 1, durationMs: 1 }],
      soaks: [{ key: 's', name: 'S', spellId: 1, from: 0, at: 1, x: 0, y: 0, radius: 1, hit: 1, caster: fake }],
    });

    const expected = structuredClone([local, wcl]);
    const replaceDeep = (v: unknown, map: Map<string, string>): unknown => {
      if (typeof v === 'string') return map.get(v) ?? v;
      if (Array.isArray(v)) {
        for (let i = 0; i < v.length; i++) v[i] = replaceDeep(v[i], map);
        return v;
      }
      if (v && typeof v === 'object') {
        const o = v as Record<string, unknown>;
        for (const k of Object.keys(o)) o[k] = replaceDeep(o[k], map);
      }
      return v;
    };
    replaceDeep(expected, new Map([[fake, real]]));

    unifyPlayerGuids([local, wcl]);
    expect([local, wcl]).toEqual(expected);
  });
});
