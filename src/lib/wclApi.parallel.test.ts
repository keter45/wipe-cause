import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Sample } from './performance';
import type { TopRanking } from './wclApi';
import { POWER_INFUSION } from './cooldowns';
import { player, pull } from './test-fixtures';

type Call = { query: string; variables: Record<string, any>; cacheKey: string | null };
type MockState = {
  calls: Call[];
  inFlight: number;
  maxInFlight: number;
  handler: (call: Call) => Promise<any>;
};

const mock = vi.hoisted(
  (): MockState => ({
    calls: [],
    inFlight: 0,
    maxInFlight: 0,
    handler: async () => ({}),
  }),
);

vi.mock('./backend', () => ({
  invoke: async (cmd: string, args: Record<string, any>) => {
    if (cmd !== 'wcl_query') throw new Error(`unexpected cmd: ${cmd}`);
    const call: Call = { query: args.query, variables: args.variables ?? {}, cacheKey: args.cacheKey ?? null };
    mock.calls.push(call);
    mock.inFlight++;
    mock.maxInFlight = Math.max(mock.maxInFlight, mock.inFlight);
    try {
      return await mock.handler(call);
    } finally {
      mock.inFlight--;
    }
  },
}));

const { healerCompCandidates, loadTop, withoutExternalPI } = await import('./wclApi');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const makeTop = (i: number, overrides: Partial<TopRanking> = {}): TopRanking => ({
  name: `Player${i}`,
  server: 'Area 52',
  region: 'US',
  amount: 1000 - i,
  durationMs: 300_000,
  code: `Code${String(i).padStart(12, '0')}`,
  fightId: i + 1,
  itemLevel: 330,
  combatantInfo: null,
  ...overrides,
});

const healerSample = (durationMs = 200_000): Sample => {
  const p = player('Me', { role: 'healer', specId: 257, aliveMs: durationMs });
  return { pull: pull(0, 0, durationMs, { encounterId: 3421, difficultyId: 16, success: true, players: [p] }), player: p };
};

beforeEach(() => {
  mock.calls = [];
  mock.inFlight = 0;
  mock.maxInFlight = 0;
  mock.handler = async () => ({});
});

describe('withoutExternalPI (batched aliased queries)', () => {
  it('verifica 8 tops limpos em apenas 2 consultas com apelidos, preservando a ordem', async () => {
    const tops = Array.from({ length: 8 }, (_, i) => makeTop(i));
    mock.handler = async ({ query }) => {
      if (query.includes('masterData')) {
        return Object.fromEntries(
          tops.map((t, k) => [
            `r${k}`,
            { report: { fights: [{ id: t.fightId, startTime: 1000, endTime: 301_000 }], masterData: { actors: [{ id: 10 + k, name: t.name, server: t.server, type: 'Player' }] } } },
          ]),
        );
      }
      return Object.fromEntries(tops.map((_, k) => [`r${k}`, { report: { events: { data: [] } } }]));
    };

    const out = await withoutExternalPI(tops, 8);
    expect(out.map((t) => t.name)).toEqual(tops.map((t) => t.name));
    expect(mock.calls).toHaveLength(2);
    expect(mock.calls.every((c) => (c.cacheKey?.length ?? 0) <= 120)).toBe(true);
  });

  it('16 tops (8 com PI externo + Priest dando PI em si): 2 RTTs, ordem exata e self-PI permitido', async () => {
    const tops = Array.from({ length: 16 }, (_, i) => makeTop(i));
    const actorByCode = new Map(tops.map((t, i) => [t.code, 100 + i]));
    const extPi = new Set(tops.slice(0, 8).map((t) => t.code));
    const selfPi = tops[8].code; // Priest dando PI em si mesmo deve passar!

    mock.handler = async ({ query }) => {
      await sleep(10);
      const matches = [...query.matchAll(/r(\d+): reportData \{ report\(code: "([^"]+)"\)/g)];
      if (query.includes('masterData')) {
        return Object.fromEntries(
          matches.map(([, alias, code]) => {
            const top = tops.find((t) => t.code === code)!;
            return [
              `r${alias}`,
              { report: { fights: [{ id: top.fightId, startTime: 0, endTime: 300_000 }], masterData: { actors: [{ id: actorByCode.get(code), name: top.name, server: top.server, type: 'Player' }] } } },
            ];
          }),
        );
      }
      return Object.fromEntries(
        matches.map(([, alias, code]) => {
          const aid = actorByCode.get(code)!;
          const events = extPi.has(code)
            ? [{ type: 'applybuff', abilityGameID: POWER_INFUSION, sourceID: 999 }]
            : code === selfPi
              ? [{ type: 'applybuff', abilityGameID: POWER_INFUSION, sourceID: aid }]
              : [];
          return [`r${alias}`, { report: { events: { data: events } } }];
        }),
      );
    };

    const out = await withoutExternalPI(tops, 8);
    expect(out.map((t) => t.code)).toEqual(tops.slice(8).map((t) => t.code));
    // 2 lotes de 8 em paralelo (meta + PI) = 4 consultas no total, max 2 em voo
    expect(mock.calls).toHaveLength(4);
    expect(mock.maxInFlight).toBe(2);
    expect(mock.calls.every((c) => (c.cacheKey?.length ?? 0) <= 120)).toBe(true);
  });

  it('entradas vazias, n=0 e item único respeitam cache keys exatas', async () => {
    expect(await withoutExternalPI([], 8)).toEqual([]);
    expect(await withoutExternalPI([makeTop(0)], 0)).toEqual([]);
    expect(mock.calls).toHaveLength(0);

    const single = makeTop(1);
    mock.handler = async ({ query }) => {
      if (query.startsWith('query Fight')) {
        return { reportData: { report: { fights: [{ id: single.fightId, startTime: 0, endTime: 100_000 }], masterData: { actors: [{ id: 7, name: single.name, server: single.server, type: 'Player' }] } } } };
      }
      return { reportData: { report: { events: { data: [] } } } };
    };
    const out = await withoutExternalPI([single], 8);
    expect(out).toEqual([single]);
    expect(mock.calls.map((c) => c.cacheKey)).toEqual([`fight2-${single.code}-${single.fightId}`, `pi-${single.code}-${single.fightId}-7`]);
  });

  it('em ondas: para assim que a primeira onda (16) já entrega n=8 limpos', async () => {
    const tops = Array.from({ length: 32 }, (_, i) => makeTop(i));
    mock.handler = async ({ query }) => {
      const matches = [...query.matchAll(/r(\d+): reportData \{ report\(code: "([^"]+)"\)/g)];
      if (query.includes('masterData')) {
        return Object.fromEntries(
          matches.map(([, alias, code]) => {
            const top = tops.find((t) => t.code === code)!;
            return [`r${alias}`, { report: { fights: [{ id: top.fightId, startTime: 0, endTime: 300_000 }], masterData: { actors: [{ id: 10, name: top.name, server: top.server, type: 'Player' }] } } }];
          }),
        );
      }
      return Object.fromEntries(matches.map(([, alias]) => [`r${alias}`, { report: { events: { data: [] } } }]));
    };
    const out = await withoutExternalPI(tops, 8);
    expect(out.map((t) => t.code)).toEqual(tops.slice(0, 8).map((t) => t.code));
    // Só a primeira onda (16 tops = 2 lotes × 2 queries = 4 queries); a 2ª onda nunca é consultada
    expect(mock.calls).toHaveLength(4);
  });

  it('fallback quando o lote de metadados falha: filtra PI dos saudáveis e mantém o que falhou', async () => {
    const tops = Array.from({ length: 5 }, (_, i) => makeTop(i));
    const broken = tops[1].code;
    const withPi = tops[3].code;

    mock.handler = async ({ query, variables }) => {
      // Lote de metadados derruba inteiro (ex.: report privado)
      if (!variables.code && query.includes('masterData')) throw new Error('report privado');
      await sleep(5);
      if (query.startsWith('query Fight')) {
        if (variables.code === broken) throw new Error('report privado');
        const top = tops.find((t) => t.code === variables.code)!;
        return { reportData: { report: { fights: [{ id: top.fightId, startTime: 0, endTime: 300_000 }], masterData: { actors: [{ id: 77, name: top.name, server: top.server, type: 'Player' }] } } } };
      }
      const events = variables.code === withPi ? [{ type: 'applybuff', abilityGameID: POWER_INFUSION, sourceID: 999 }] : [];
      return { reportData: { report: { events: { data: events } } } };
    };

    const out = await withoutExternalPI(tops, 8);
    // tops[3] tinha PI -> removido; tops[1] falhou -> mantido (mesma regra do baseline)
    expect(out.map((t) => t.code)).toEqual([tops[0].code, tops[1].code, tops[2].code, tops[4].code]);
    expect(mock.maxInFlight).toBeLessThanOrEqual(4);
  });

  it('fallback quando só o lote de PI falha: reaproveita metadados sem baixar FIGHT_QUERY de novo', async () => {
    const tops = Array.from({ length: 4 }, (_, i) => makeTop(i));
    const withPi = tops[2].code;

    mock.handler = async ({ query, variables }) => {
      if (!variables.code && query.includes('masterData')) {
        return Object.fromEntries(
          tops.map((t, k) => [`r${k}`, { report: { fights: [{ id: t.fightId, startTime: 0, endTime: 300_000 }], masterData: { actors: [{ id: 50 + k, name: t.name, server: t.server, type: 'Player' }] } } }]),
        );
      }
      if (!variables.code && query.includes('events(')) throw new Error('erro parcial no PI');
      if (query.startsWith('query Fight')) throw new Error('não deveria refazer FIGHT_QUERY');
      const events = variables.code === withPi ? [{ type: 'applybuff', abilityGameID: POWER_INFUSION, sourceID: 999 }] : [];
      return { reportData: { report: { events: { data: events } } } };
    };

    const out = await withoutExternalPI(tops, 8);
    expect(out.map((t) => t.code)).toEqual([tops[0].code, tops[1].code, tops[3].code]);
    expect(mock.calls.some((c) => c.query.startsWith('query Fight'))).toBe(false);
  });

  it('mantém top sem fight ou actor (mesma regra do baseline)', async () => {
    const tops = [makeTop(0), makeTop(1)];
    mock.handler = async ({ query }) => {
      if (query.includes('masterData')) {
        return {
          r0: { report: { fights: [], masterData: { actors: [] } } },
          r1: { report: { fights: [{ id: 2, startTime: 0, endTime: 300_000 }], masterData: { actors: [{ id: 20, name: tops[1].name, server: tops[1].server, type: 'Player' }] } } },
        };
      }
      return { r0: { report: { events: { data: [{ type: 'applybuff', abilityGameID: POWER_INFUSION, sourceID: 999 }] } } } };
    };
    const out = await withoutExternalPI(tops, 8);
    expect(out.map((t) => t.code)).toEqual([tops[0].code]);
  });
});

describe('healerCompCandidates (lotes paralelos)', () => {
  it('executa os 4 lotes de playerDetails em paralelo (cap 4), tolera falha e filtra PI em lote', async () => {
    const rankings = Array.from({ length: 50 }, (_, i) => ({
      name: `Heal${i}`,
      amount: 50_000 - i,
      duration: 300_000 + i * 1000,
      report: { code: `HC${String(i).padStart(14, '0')}`, fightID: i + 1 },
      server: { name: 'Stormrage', region: i % 2 === 0 ? 'US' : 'EU' },
      bracketData: 330,
      talents: [],
      gear: [],
    }));
    const ours = ['Holy Paladin', 'Holy Priest', 'Restoration Shaman', 'Mistweaver Monk'];
    const compDetails = (healers: string[]) => ({
      data: {
        playerDetails: {
          healers: healers.map((h) => {
            const [spec, type] = h.split(' ');
            return { type, specs: [{ spec }] };
          }),
        },
      },
    });
    let compInFlight = 0;
    let maxCompInFlight = 0;

    mock.handler = async ({ query, variables, cacheKey }) => {
      if (query.includes('characterRankings')) {
        return { worldData: { encounter: { characterRankings: { rankings: variables.page === 1 ? rankings : [] } } } };
      }
      if (query.includes('playerDetails')) {
        compInFlight++;
        maxCompInFlight = Math.max(maxCompInFlight, compInFlight);
        await sleep(20);
        compInFlight--;
        // 2º lote falha: não pode derrubar os outros 3 lotes
        if (cacheKey === mock.calls.filter((c) => c.query.includes('playerDetails'))[1]?.cacheKey) {
          throw new Error('batch timeout');
        }
        const matches = [...query.matchAll(/r(\d+): reportData \{ report\(code: "([^"]+)"\)/g)];
        return Object.fromEntries(matches.map(([, alias]) => [`r${alias}`, { report: { playerDetails: compDetails(ours) } }]));
      }
      if (query.includes('masterData')) {
        const matches = [...query.matchAll(/r(\d+): reportData \{ report\(code: "([^"]+)"\)/g)];
        return Object.fromEntries(
          matches.map(([, alias, code]) => {
            const r = rankings.find((x) => x.report.code === code)!;
            return [`r${alias}`, { report: { fights: [{ id: r.report.fightID, startTime: 0, endTime: r.duration }], masterData: { actors: [{ id: 12, name: r.name, server: r.server.name, type: 'Player' }] } } }];
          }),
        );
      }
      const matches = [...query.matchAll(/r(\d+): reportData \{ report\(code: "([^"]+)"\)/g)];
      return Object.fromEntries(matches.map(([, alias]) => [`r${alias}`, { report: { events: { data: [] } } }]));
    };

    const p = pull(0, 0, 300_000, { encounterId: 3421, difficultyId: 16, success: true });
    const res = await healerCompCandidates(p, 257, ours, 8);
    expect(res.checked).toBe(40);
    expect(res.list).toHaveLength(8);
    expect(res.list.every((c) => c.similarity === 1)).toBe(true);
    expect(maxCompInFlight).toBe(4);
    expect(mock.calls.filter((c) => c.query.includes('playerDetails')).every((c) => (c.cacheKey?.length ?? 0) <= 120)).toBe(true);
  });
});

describe('loadTop healer (5 cadeias paralelas com cap 4)', () => {
  it('paraleliza casts, buffs, Healing table, Healing graph e DamageTaken table respeitando o limite 4', async () => {
    const top = makeTop(42, { durationMs: 200_000 });
    const me = healerSample(200_000);
    const castPages = new Map<number, any>([
      [0, { data: [{ type: 'cast', timestamp: 1000, abilityGameID: 2061 }], nextPageTimestamp: 5000 }],
      [5000, { data: [{ type: 'cast', timestamp: 6000, abilityGameID: 2061 }], nextPageTimestamp: 10_000 }],
      [10_000, { data: [{ type: 'cast', timestamp: 11_000, abilityGameID: 2061 }], nextPageTimestamp: null }],
    ]);
    const buffPages = new Map<number, any>([
      [0, { data: [{ type: 'applybuff', timestamp: 2000, sourceID: 7, targetID: 7, abilityGameID: 900 }], nextPageTimestamp: 5000 }],
      [5000, { data: [{ type: 'removebuff', timestamp: 7000, sourceID: 7, targetID: 7, abilityGameID: 900 }], nextPageTimestamp: 10_000 }],
      [10_000, { data: [], nextPageTimestamp: null }],
    ]);

    mock.handler = async ({ query, variables }) => {
      await sleep(15);
      if (query.startsWith('query Fight')) {
        return {
          reportData: {
            report: {
              code: top.code,
              fights: [{ id: top.fightId, startTime: 0, endTime: 200_000, kill: true }],
              masterData: {
                actors: [{ id: 7, type: 'Player', name: top.name, server: top.server }],
                abilities: [
                  { gameID: 2061, name: 'Flash Heal' },
                  { gameID: 900, name: 'Test Buff' },
                ],
              },
              playerDetails: { data: { playerDetails: { healers: [{ id: 7 }] } } },
            },
          },
        };
      }
      if (query.startsWith('query Casts')) return { reportData: { report: { events: castPages.get(variables.start) } } };
      if (query.startsWith('query Buffs')) return { reportData: { report: { events: buffPages.get(variables.start) } } };
      if (query.startsWith('query Table') && variables.type === 'Healing') {
        return { reportData: { report: { table: { data: { entries: [{ guid: 2061, name: 'Flash Heal', total: 500_000 }] } } } } };
      }
      if (query.startsWith('query Graph')) {
        return { reportData: { report: { graph: { data: { series: [{ name: 'Total', pointInterval: 5000, pointStart: 0, data: [100, 200] }] } } } } };
      }
      if (query.startsWith('query Table') && variables.type === 'DamageTaken') {
        return { reportData: { report: { table: { data: { entries: [{ guid: 123, name: 'Raid AOE', total: 50_000 }] } } } } };
      }
      throw new Error(`unexpected query: ${query}`);
    };

    const sample = await loadTop(top, me, 0);
    expect(mock.maxInFlight).toBe(4);
    expect(sample.player.casts).toEqual([{ spellId: 2061, name: 'Flash Heal', times: [1000, 6000, 11_000] }]);
    expect(sample.player.healingBySpell).toEqual([{ spellId: 2061, name: 'Flash Heal', amount: 500_000, pet: false }]);
    expect(sample.player.healingTimeline?.slice(0, 2)).toEqual([500, 1000]);
    expect(sample.player.takenByAbility).toEqual([{ spellId: 123, name: 'Raid AOE', source: '', amount: 50_000, hits: 0 }]);
    expect(sample.player.healingDone).toBe(500_000);
    expect(sample.buffs.length).toBeGreaterThan(0);
  });

  it('tolera falhas em buffs, graph e damageTaken sem derrubar a comparação', async () => {
    const top = makeTop(7);
    const me = healerSample(100_000);
    mock.handler = async ({ query, variables }) => {
      if (query.startsWith('query Fight')) {
        return {
          reportData: {
            report: {
              code: top.code,
              fights: [{ id: top.fightId, startTime: 0, endTime: 100_000, kill: true }],
              masterData: { actors: [{ id: 7, type: 'Player', name: top.name, server: top.server }], abilities: [{ gameID: 2061, name: 'Flash Heal' }] },
              playerDetails: { data: { playerDetails: { healers: [{ id: 7 }] } } },
            },
          },
        };
      }
      if (query.startsWith('query Casts')) return { reportData: { report: { events: { data: [], nextPageTimestamp: null } } } };
      if (query.startsWith('query Table') && variables.type === 'Healing') {
        return { reportData: { report: { table: { data: { entries: [{ guid: 2061, name: 'Flash Heal', total: 100_000 }] } } } } };
      }
      throw new Error('optional query failed');
    };
    const sample = await loadTop(top, me, 0);
    expect(sample.player.healingDone).toBe(100_000);
    expect(sample.player.healingTimeline).toEqual([]);
    expect(sample.player.takenByAbility).toEqual([]);
    expect(sample.buffs).toEqual([]);
  });

  it('propaga erro de consulta obrigatória (Healing table) e para paginação de casts/buffs', async () => {
    const top = makeTop(9);
    const me = healerSample(100_000);
    let castPagesAsked = 0;
    mock.handler = async ({ query, variables }) => {
      if (query.startsWith('query Fight')) {
        return {
          reportData: {
            report: {
              code: top.code,
              fights: [{ id: top.fightId, startTime: 0, endTime: 100_000, kill: true }],
              masterData: { actors: [{ id: 7, type: 'Player', name: top.name, server: top.server }], abilities: [] },
              playerDetails: { data: { playerDetails: { healers: [{ id: 7 }] } } },
            },
          },
        };
      }
      if (query.startsWith('query Table') && variables.type === 'Healing') throw new Error('healing table boom');
      if (query.startsWith('query Casts')) {
        castPagesAsked++;
        await sleep(20);
        return { reportData: { report: { events: { data: [], nextPageTimestamp: variables.start + 1000 } } } };
      }
      await sleep(10);
      return { reportData: { report: { events: { data: [], nextPageTimestamp: variables.start + 1000 }, graph: { data: { series: [] } }, table: { data: { entries: [] } } } } };
    };

    await expect(loadTop(top, me, 0)).rejects.toThrow('healing table boom');
    await sleep(40);
    expect(castPagesAsked).toBeLessThan(10);
  });
});
