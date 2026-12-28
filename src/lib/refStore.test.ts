// O log de um top desce uma vez só, mesmo com dois cortes pedidos juntos (o pull aberto e o mais longo).
// `wcl_reference` e `wcl_query` daqui imitam o backend: baixam se ainda não há nada guardado.
import { beforeEach, expect, it, vi } from 'vitest';
import type { Sample } from './performance';
import type { TopRanking } from './wclApi';
import { player, pull } from './test-fixtures';

const net = vi.hoisted(() => ({ stored: new Set<string>(), downloads: [] as string[], cuts: [] as number[], fail: 0, inFlight: 0, maxInFlight: 0 }));
vi.mock('./backend', () => ({
  invoke: async (cmd: string, a: Record<string, any>) => {
    const key = cmd === 'wcl_query' ? a.cacheKey : `events-${a.report.code}`;
    net.inFlight++;
    net.maxInFlight = Math.max(net.maxInFlight, net.inFlight);
    try {
      if (!net.stored.has(key)) {
        net.downloads.push(key);
        await new Promise((r) => setTimeout(r, 5));
        if (net.fail-- > 0) throw new Error('sem rede');
        net.stored.add(key);
      } else if (cmd === 'wcl_reference') {
        await new Promise((r) => setTimeout(r, 15));
      } else if (cmd === 'wcl_query' && String(a.query).startsWith('query Table')) {
        await new Promise((r) => setTimeout(r, 15));
      }
      if (cmd === 'wcl_query') {
        if (String(a.query).startsWith('query Fight')) {
          return { reportData: { report: { code: a.variables.code, fights: [{ id: 1, startTime: 0, endTime: 400_000, kill: true }], masterData: { actors: [{ id: 7, type: 'Player', name: 'Top', server: 'Realm' }], abilities: [] } } } };
        }
        return { reportData: { report: { events: { data: [], nextPageTimestamp: null }, table: { data: { entries: [] } }, graph: { data: { series: [] } } } } };
      }
      net.cuts.push(a.cutMs);
      return pull(0, 0, a.cutMs, { players: [player('Top', { damageDone: 1, aliveMs: a.cutMs })] });
    } finally {
      net.inFlight--;
    }
  },
}));

const top = (code: string): TopRanking => ({ name: 'Top', server: 'Realm', region: 'EU', amount: 1, durationMs: 400_000, code, fightId: 1, itemLevel: null, combatantInfo: null });
/** Um pull seu: quanto durou e até quando você viveu. */
const mine = (ms: number, aliveMs = ms): Sample => {
  const p = player('A', { aliveMs });
  return { pull: pull(0, 0, ms, { players: [p] }), player: p };
};
const mineHealer = (ms: number, startMs: number): Sample => {
  const p = player('H', { role: 'healer', specId: 257, aliveMs: ms });
  return { pull: pull(0, startMs, ms, { players: [p] }), player: p };
};
const { loadSample } = await import('./refStore');

beforeEach(() => {
  net.stored.clear();
  net.downloads = [];
  net.cuts = [];
  net.fail = 0;
  net.inFlight = 0;
  net.maxInFlight = 0;
});

it('o pull aberto e o mais longo, juntos: um download, cada um no seu corte', async () => {
  const [open, longest] = await Promise.all([loadSample(top('a'), mine(100_000), 0), loadSample(top('a'), mine(300_000), 0)]);
  expect(net.downloads).toEqual(['fight2-a-1', 'events-a']);
  expect([open.pull.analyzedMs, longest.pull.analyzedMs]).toEqual([100_000, 300_000]);
  // outro pull do boss: a referência guardada serve
  expect((await loadSample(top('a'), mine(200_000), 0)).pull.analyzedMs).toBe(200_000);
  expect(net.downloads).toHaveLength(2);
});

it('tops diferentes não esperam um pelo outro', async () => {
  const both = Promise.all([loadSample(top('b'), mine(100_000), 0), loadSample(top('c'), mine(100_000), 0)]);
  await vi.waitFor(() => expect(net.downloads).toEqual(['fight2-b-1', 'fight2-c-1']), { interval: 1 });
  await both;
});

it('se o primeiro falhar, o segundo ainda tenta', async () => {
  net.fail = 1;
  const [a, b] = await Promise.allSettled([loadSample(top('d'), mine(100_000), 0), loadSample(top('d'), mine(300_000), 0)]);
  expect([a.status, b.status]).toEqual(['rejected', 'fulfilled']);
});

it('você morreu no meio: a referência vem também um pouco além da sua morte, sem baixar de novo', async () => {
  const s = await loadSample(top('e'), mine(300_000, 100_000), 0);
  expect([s.pull.analyzedMs, s.beyond?.pull.analyzedMs]).toEqual([100_000, 120_000]);
  // não passa do fim do seu pull; quem viveu até o fim não precisa
  expect((await loadSample(top('e'), mine(108_000, 100_000), 0)).beyond?.pull.analyzedMs).toBe(108_000);
  expect((await loadSample(top('e'), mine(150_000), 0)).beyond).toBeUndefined();
  expect(net.downloads).toEqual(['fight2-e-1', 'events-e']);
});

it('healers concorrentes no mesmo top não esperam um pelo outro', async () => {
  await Promise.all([loadSample(top('h'), mineHealer(100_000, 1), 0), loadSample(top('h'), mineHealer(120_000, 2), 0)]);
  expect(net.maxInFlight).toBeGreaterThanOrEqual(2);
});

it('DPS já baixado recalcula cortes concorrentes em paralelo, sem baixar de novo', async () => {
  await loadSample(top('w'), mine(100_000), 0);
  expect(net.downloads).toEqual(['fight2-w-1', 'events-w']);
  net.maxInFlight = 0;
  const [a, b] = await Promise.all([loadSample(top('w'), mine(150_000), 0), loadSample(top('w'), mine(200_000), 0)]);
  expect([a.pull.analyzedMs, b.pull.analyzedMs]).toEqual([150_000, 200_000]);
  expect(net.downloads).toEqual(['fight2-w-1', 'events-w']);
  expect(net.maxInFlight).toBe(2);
});

it('cache de amostras usa LRU: referência quente não é despejada ao passar de 40 cortes', async () => {
  const t = top('lru');
  // 1º corte = quente; 2º corte = frio (será despejado primeiro)
  await loadSample(t, mine(50_000), 0);
  await loadSample(t, mine(55_000), 0);
  // Preenche até 40 entradas tocando o corte quente no meio para mantê-lo recente
  for (let i = 1; i <= 38; i++) await loadSample(t, mine(55_000 + i * 5_000), 0);
  await loadSample(t, mine(50_000), 0); // hit -> move 50_000 para o fim (mais recente)
  // Adiciona o 41º corte: deve despejar 55_000 (LRU), nunca 50_000
  await loadSample(t, mine(300_000), 0);
  net.cuts = [];
  await loadSample(t, mine(50_000), 0);
  expect(net.cuts).toEqual([]); // ainda no cache!
  await loadSample(t, mine(55_000), 0);
  expect(net.cuts).toEqual([55_000]); // foi despejado pelo LRU
});
