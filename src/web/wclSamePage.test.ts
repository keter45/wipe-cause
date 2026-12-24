// Uma página que se repete ou vem sem os eventos: a importação para com erro e não guarda nada.

import { beforeEach, expect, it, vi } from 'vitest';

const saved = new Map<string, unknown>();
const local = new Map<string, unknown>();
let fights: { report: number; id: number; startTime: number; endTime: number }[] = [];

vi.mock('./engine', () => ({
  call: async (method: string, args: unknown[]) => {
    if (method === 'wclNew') return 1;
    if (method === 'wclFights') return JSON.stringify(fights);
    if (method === 'wclSlices') return JSON.stringify([args]);
    if (method === 'wclFilter') return 'f';
    if (method === 'wclFinish') return JSON.stringify({ report: {}, summary: {} });
    if (method !== 'wclSlimResponse') return undefined;
    const { readPage } = await import('./wclPage');
    const page = readPage(args[0] as string);
    return 'data' in page ? { next: page.next, slim: JSON.stringify(page.data) } : page;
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

import { analyzeReports } from './wcl';

const asked: number[] = [];
/** A API falsa: `next(início)` = a próxima página; `events` = falso, responde sem a lista. */
const api = (next: (start: number) => number | null, events = true) =>
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    const { variables: v } = JSON.parse(init.body);
    if (v.fight == null) return Response.json({ data: { reportData: { report: { startTime: 1, endTime: 10_000_000, fights: [] } } } });
    asked.push(v.fight);
    if (asked.length > 50) return new Response('', { status: 418 });
    return Response.json({ data: { reportData: { report: { events: events ? { data: [{ t: v.start }], nextPageTimestamp: next(v.start) } : null } } } });
  });

beforeEach(() => {
  saved.clear();
  asked.length = 0;
  local.set('wcl-session', { accessToken: 'x', refreshToken: null, expiresAt: Date.now() + 3_600_000 });
  fights = [1, 2, 3].map((id) => ({ report: 0, id, startTime: id * 1000, endTime: id * 1000 + 500 }));
});

it('a página que não avança é erro, e nada dela fica guardado', async () => {
  for (const back of [0, 5]) {
    asked.length = 0;
    api((start) => start - back);
    await expect(analyzeReports(['abc'], 0, 0, '[]', () => {})).rejects.toMatch(/mesma página/);
    expect(asked.length).toBeLessThanOrEqual(4);
    expect(saved.size).toBe(0);
  }
});

it('uma resposta sem os eventos é erro no idioma da tela, e nada dela fica guardado', async () => {
  api(() => null, false);
  await expect(analyzeReports(['abc'], 0, 0, '[]', () => {})).rejects.toBe('O Warcraft Logs respondeu sem os eventos do fight; tente de novo.');
  expect(saved.size).toBe(0);
});
