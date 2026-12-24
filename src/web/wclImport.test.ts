// A importação inteira com o núcleo, o IndexedDB e a rede falsos: ordem das chamadas ao núcleo,
// cache, progresso, limite de consultas e erros.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: [string, ...unknown[]][] = [];
const saved = new Map<string, unknown>();
const local = new Map<string, unknown>();

vi.mock('./engine', () => ({
  call: async (method: string, args: unknown[]) => {
    await new Promise((r) => setTimeout(r, 0));
    calls.push([method, ...args]);
    switch (method) {
      case 'wclNew':
        return 1;
      case 'wclFights':
        return JSON.stringify(FIGHTS);
      case 'wclSlices': {
        const [a, b] = args as number[];
        const half = a + 50;
        return JSON.stringify(b - a > 60 ? [[a, half], [half, b]] : [[a, b]]);
      }
      case 'wclFilter':
        return 'filtro';
      case 'wclSlimResponse': {
        const json = JSON.parse(args[0] as string);
        if (json.errors) return { errors: json.errors.map((e: { message: string }) => e.message) };
        const { data, nextPageTimestamp } = json.data.reportData.report.events;
        return { next: nextPageTimestamp, slim: JSON.stringify(data.filter((e: { t: number }) => args[1] == null || e.t < (args[1] as number))) };
      }
      case 'wclFinish':
        return JSON.stringify({ report: {}, summary: {} });
    }
  },
}));
vi.mock('./store', () => ({
  idbGet: async (k: string) => saved.get(k),
  idbSet: async (k: string, v: unknown) => void saved.set(k, v),
  idbKeys: async (p: string) => [...saved.keys()].filter((k) => k.startsWith(p)),
  idbDelPrefix: async () => {},
  lsGet: (k: string) => local.get(k) ?? null,
  lsSet: (k: string, v: unknown) => void local.set(k, v),
}));

import { analyzeReports, apiQuery } from './wcl';

const FIGHTS = Array.from({ length: 14 }, (_, i) => ({ report: 0, id: i + 1, startTime: i * 1000, endTime: i * 1000 + (i % 3 ? 100 : 40) }));
let flying = 0;
let most = 0;
let asked = 0;
let broken: ((vars: { fight: number; start: number }) => Response | null) | null = null;

beforeEach(() => {
  calls.length = 0;
  saved.clear();
  local.clear();
  local.set('wcl-session', { accessToken: 'x', refreshToken: null, expiresAt: Date.now() + 3_600_000 });
  [flying, most, asked, broken] = [0, 0, 0, null];
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    const { variables: v } = JSON.parse(init.body);
    most = Math.max(most, ++flying);
    await new Promise((r) => setTimeout(r, Math.random() * 3));
    flying--;
    if (v.fight == null) return Response.json({ data: { reportData: { report: { startTime: 1, endTime: 10_000_000, fights: [] } } } });
    asked++;
    const error = broken?.(v);
    if (error) return error;
    const last = Math.min(v.start + 19, v.end);
    const data = Array.from({ length: last - v.start + 1 }, (_, i) => ({ t: v.start + i }));
    return Response.json({ data: { reportData: { report: { events: { data, nextPageTimestamp: last < v.end ? last + 1 : null } } } } });
  });
});

const pushed = () => {
  const out: [number, number[]][] = [];
  for (const [method, , ...args] of calls) {
    if (method === 'wclBeginFight') out.push([args[1] as number, []]);
    if (method === 'wclPushSlim') out.at(-1)![1].push(...JSON.parse(args[0] as string).map((e: { t: number }) => e.t));
  }
  return out;
};
/** A chave do cache de um fight. */
const keyOf = (id: number) => [...saved.keys()].find((k) => k.startsWith(`wcl-events:abc:v5:${id}`) && k.split(':')[3] === String(id)) ?? '';
const expected = FIGHTS.map((f) => [f.id, Array.from({ length: f.endTime - f.startTime + 1 }, (_, i) => f.startTime + i)]);

describe('analyzeReports', () => {
  it('núcleo na ordem, cache, progresso que não volta, e a segunda vez sem rede', async () => {
    const seen: number[] = [];
    // outras telas consultam junto: somando tudo, no máximo 4
    const [, ...others] = await Promise.all([analyzeReports(['abc'], 0, 0, '[]', (d, t) => seen.push(d / t)), ...Array.from({ length: 6 }, () => apiQuery('q', {}))]);
    expect(others).toHaveLength(6);
    expect(pushed()).toEqual(expected);
    expect(most).toBe(4);
    expect(seen[0]).toBe(0);
    expect(seen.at(-1)).toBe(1);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    for (const [id, times] of expected) expect(JSON.parse(saved.get(keyOf(id as number)) as string).map((e: { t: number }) => e.t)).toEqual(times);

    const before = asked;
    calls.length = 0;
    saved.delete(keyOf(6));
    await analyzeReports(['abc'], 0, 0, '[]', () => {});
    expect(pushed()).toEqual(expected);
    expect(asked - before).toBe(3 + 3); // só o fight 6, duas fatias
  });

  it('o erro da API é o mesmo texto, e os fights inteiros ficam guardados', async () => {
    broken = (v) => (v.fight === 9 ? new Response('', { status: 429 }) : null);
    await expect(analyzeReports(['abc'], 0, 0, '[]', () => {})).rejects.toMatch(/Limite/);
    expect(calls.at(-1)![0]).toBe('wclDrop');
    for (let id = 1; id <= 5; id++) expect(saved.has(keyOf(id))).toBe(true);
    broken = (v) => (v.fight === 9 ? Response.json({ errors: [{ message: 'quebrou' }] }) : null);
    await expect(analyzeReports(['abc'], 0, 0, '[]', () => {})).rejects.toMatch(/quebrou/);
  });
});
