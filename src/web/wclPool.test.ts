import { describe, expect, it } from 'vitest';
import { LATER_PAGES, MAX_PAGES, queue, runPool, WORKERS, type PoolFight } from './wclPool';

const random = (seed: number) => (n: number) => {
  seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fffffff;
  return Math.floor((seed / 0x80000000) * n);
};
/** Um relógio de verdade levaria 15 ms por espera no Windows; bastam voltas da fila de microtarefas. */
const sleep = async (turns: number) => {
  for (let i = 0; i <= turns; i++) await null;
};
const settled = () => new Promise((r) => setTimeout(r, 0));

/** Eventos `[fight, instante, número]` com instantes repetidos (também nas bordas); fatias de 100. */
function randomNight(r: (n: number) => number) {
  const slices = Array.from({ length: 1 + r(12) }, () => 1 + r(4));
  const events = slices.map((n, f) => {
    const at: number[] = [];
    for (let s = 0; s < n; s++) {
      for (let i = r(4) * r(9); i > 0; i--) at.push(s * 100 + r(100));
      for (let i = r(4); i > 0; i--) at.push(s * 100);
    }
    return at.sort((a, b) => a - b).map((t, i) => [f, t, i]);
  });
  const size = 1 + r(5);
  /** Como a API: o fim da fatia vem na resposta (e a borda sai aqui), sem cortar um instante ao meio. */
  const fetch = (f: number, s: number, from: number) => {
    const end = (s + 1) * 100;
    const rest = events[f].filter((e) => e[1] >= from && e[1] <= end);
    const next = rest[size] && rest[size][1] > rest[0][1] ? rest[size][1] : null;
    return { page: rest.filter((e) => (next == null || e[1] < next) && (s === slices[f] - 1 || e[1] < end)), next };
  };
  const asked: string[] = [];
  const serial = slices.map((n, f) => {
    const out: number[][] = [];
    for (let s = 0; s < n; s++) for (let from: number | null = s * 100; from != null; ) {
      asked.push(`${f} ${s} ${from}`);
      const r = fetch(f, s, from);
      out.push(...r.page);
      from = r.next;
    }
    return out;
  });
  const fights: PoolFight[] = slices.map((n) => ({ starts: Array.from({ length: n }, (_, s) => s * 100), stored: 0 }));
  return { events, fetch, serial, asked, fights };
}

describe('runPool', () => {
  it('entrega os mesmos eventos, na ordem, que baixar um por um', async () => {
    const r = random(3);
    for (let round = 0; round < 60; round++) {
      const night = randomNight(r);
      expect(night.serial).toEqual(night.events);
      const broken = night.fights.map(() => r(4) === 0);
      for (const f of night.fights) f.stored = r(3) === 0 ? 1 + r(30) : 0;
      const [got, asked]: [unknown[], string[]] = [[], []];
      let flying = 0;
      let most = 0;
      let pages = 0;
      await runPool<number[][]>(night.fights, {
        load: async (f) => {
          await sleep(r(3));
          return broken[f] ? null : night.serial[f];
        },
        fetch: async (f, s, from) => {
          most = Math.max(most, ++flying);
          asked.push(`${f} ${s} ${from}`);
          await sleep(r(3));
          flying--;
          return night.fetch(f, s, from);
        },
        onPage: () => pages++,
        ready: async (f, parts, stored) => {
          expect(stored).toBe(night.fights[f].stored > 0 && !broken[f]);
          await sleep(r(3));
          got.push([f, parts.flat()]);
        },
        unused: async () => expect.unreachable(),
      });
      expect(got).toEqual(night.events.map((e, f) => [f, e]));
      expect(most).toBeLessThanOrEqual(WORKERS);
      const wanted = night.asked.filter((a) => {
        const f = Number(a.split(' ')[0]);
        return !night.fights[f].stored || broken[f];
      });
      expect(asked.sort()).toEqual(wanted.sort());
      expect(pages).toBe(asked.length);
    }
  });

  it('um erro em qualquer página para tudo e guarda os fights inteiros', async () => {
    const r = random(5);
    for (let round = 0; round < 12; round++) {
      const night = randomNight(r);
      for (let bad = 0; bad < night.asked.length; bad++) {
        let n = 0;
        let after = 0;
        const seen: [number, number[][]][] = [];
        const run = runPool<number[][]>(night.fights, {
          load: async () => null,
          fetch: async (f, s, from) => {
            if (n > bad) after++;
            const mine = n++;
            await sleep(0);
            if (mine === bad) throw `429 na consulta ${bad}`;
            return night.fetch(f, s, from);
          },
          ready: async (f, parts) => void seen.push([f, parts.flat()]),
          unused: async (f, parts) => void seen.push([f, parts.flat()]),
        });
        await expect(run).rejects.toBe(`429 na consulta ${bad}`);
        await sleep(50);
        expect(after).toBeLessThan(2 * WORKERS);
        const fights = seen.map(([f]) => f);
        expect(fights).toEqual([...new Set(fights)].sort((a, b) => a - b));
        for (const [f, events] of seen) expect(events).toEqual(night.events[f]);
      }
    }
  });

  it('o erro do núcleo também para, e uma noite vazia termina', async () => {
    const fights = Array.from({ length: 9 }, () => ({ starts: [0, 1], stored: 0 }));
    const deps = { load: async () => null, fetch: async () => ({ page: 1, next: null }) };
    await expect(runPool(fights, { ...deps, ready: async (f) => (f === 4 ? Promise.reject('núcleo') : undefined) })).rejects.toBe('núcleo');
    await runPool([], { ...deps, ready: async () => expect.unreachable() });
  });

  it('uma consulta parada não para as outras três nem a análise do que vem antes', async () => {
    const fights = Array.from({ length: 30 }, () => ({ starts: [0, 1], stored: 0 }));
    const ready: number[] = [];
    let fetched = 0;
    let release = () => {};
    const stuck = new Promise<void>((go) => (release = go));
    const done = runPool<number>(fights, {
      load: async () => null,
      fetch: async (f, s) => {
        if (f === 5 && s === 0) await stuck;
        fetched++;
        return { page: f, next: null };
      },
      ready: async (f) => void ready.push(f),
    });
    await settled();
    expect(ready).toEqual([0, 1, 2, 3, 4]);
    // os cinco primeiros fights, mais tudo que cabe na espera (e o que já estava saindo)
    expect(fetched).toBeGreaterThanOrEqual(10 + LATER_PAGES);
    expect(fetched).toBeLessThan(10 + LATER_PAGES + WORKERS);
    release();
    await done;
    expect(ready).toEqual(fights.map((_, i) => i));
  });

  it('fights curtos esperam em pouca quantidade, e o próximo da fila, se for longo, usa o limite todo', async () => {
    for (const [next, limit] of [[3, LATER_PAGES], [60, MAX_PAGES]]) {
      const fights = Array.from({ length: 30 }, (_, i) => ({ starts: Array.from({ length: i === 6 ? next : 3 }, () => 0), stored: 0 }));
      let [here, waiting] = [0, 0];
      await runPool<number>(fights, {
        load: async () => null,
        fetch: async () => (here++, { page: 1, next: null }),
        ready: async (f, pages) => {
          if (f === 4) {
            await settled();
            waiting = here;
          }
          here -= pages.length;
        },
      });
      expect(waiting).toBeGreaterThanOrEqual(limit);
      expect(waiting).toBeLessThan(limit + WORKERS);
    }
  });

  it('uma análise lenta segura os downloads', async () => {
    const fights = Array.from({ length: 60 }, (_, i) => ({ starts: [0, 1, 2, 3], stored: i % 10 === 9 ? 20 : 0 }));
    let here = 0;
    let most = 0;
    const add = (n: number) => (most = Math.max(most, (here += n)));
    await runPool<number>(fights, {
      load: async () => (add(20), 20),
      fetch: async () => (add(1), { page: 1, next: null }),
      ready: async (_f, pages) => {
        await sleep(50);
        here -= pages.reduce((a, b) => a + b, 0);
      },
    });
    expect(most).toBeLessThanOrEqual(MAX_PAGES + 20 + WORKERS);
  });
});

it('queue: no máximo N de cada vez, por ordem de chegada, também com erro', async () => {
  const inTurn = queue(3);
  const order: number[] = [];
  let flying = 0;
  let most = 0;
  const all = Array.from({ length: 12 }, (_, i) =>
    inTurn(async () => {
      order.push(i);
      most = Math.max(most, ++flying);
      await sleep(i % 4);
      flying--;
      if (i % 5 === 0) throw new Error('x');
    }).catch(() => {}),
  );
  await Promise.all(all);
  expect(most).toBe(3);
  expect(order).toEqual(Array.from({ length: 12 }, (_, i) => i));
  await expect(inTurn(async () => 7)).resolves.toBe(7);
});
