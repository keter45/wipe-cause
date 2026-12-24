// Um fight guardado antes de o report receber o resto dele.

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
    const { data, nextPageTimestamp } = JSON.parse(args[0] as string).data.reportData.report.events;
    return { next: nextPageTimestamp, slim: JSON.stringify(data) };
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
/** A API falsa: `next(início)` = a próxima página. */
const api = (next: (start: number) => number | null) =>
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    const { variables: v } = JSON.parse(init.body);
    if (v.fight == null) return Response.json({ data: { reportData: { report: { startTime: 1, endTime: 10_000_000, fights: [] } } } });
    asked.push(v.fight);
    if (asked.length > 50) return new Response('', { status: 418 });
    return Response.json({ data: { reportData: { report: { events: { data: [{ t: v.start }], nextPageTimestamp: next(v.start) } } } } });
  });

beforeEach(() => {
  saved.clear();
  asked.length = 0;
  local.set('wcl-session', { accessToken: 'x', refreshToken: null, expiresAt: Date.now() + 3_600_000 });
  fights = [1, 2, 3].map((id) => ({ report: 0, id, startTime: id * 1000, endTime: id * 1000 + 500 }));
});

it('só o fight que cresceu é baixado de novo', async () => {
  api(() => null);
  const run = () => analyzeReports(['abc'], 0, 0, '[]', () => {});
  await run();
  await run();
  expect(asked).toEqual([1, 2, 3]);
  fights[1].endTime += 300;
  await run();
  await run();
  expect(asked).toEqual([1, 2, 3, 2]);
});
