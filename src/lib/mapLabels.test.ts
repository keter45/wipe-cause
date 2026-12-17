import { describe, expect, it } from 'vitest';
import { clusterPoints, overlaps, placeLabels, spreadMarkers, type LabelReq } from './mapLabels';

const req = (key: string, x: number, y: number, prio = 2, extra: Partial<LabelReq> = {}): LabelReq => ({ key, x, y, r: 4, w: 40, h: 10, prio, ...extra });

describe('rótulos do mapa sem sobreposição', () => {
  it('nome sozinho vai embaixo do ponto', () => {
    const { placed, hidden } = placeLabels([req('a', 100, 100)]);
    expect(hidden).toEqual([]);
    expect(placed.get('a')).toMatchObject({ side: 'below', anchor: 'middle', x: 100 });
  });

  it('dois pontos colados: o segundo procura outro lado', () => {
    const { placed } = placeLabels([req('a', 100, 100), req('b', 102, 100)]);
    expect(placed.get('a')!.side).toBe('below');
    expect(placed.get('b')!.side).toBe('above');
    expect(overlaps(placed.get('a')!.box, placed.get('b')!.box)).toBe(false);
  });

  it('o mais importante entra primeiro e o que não cabe vira +N no vizinho', () => {
    const reqs = [0, 1, 2, 3, 4, 5].map((i) => req(`p${i}`, 100 + i, 100, 2));
    reqs.push(req('vip', 103, 100, 0));
    const { placed, extra, hidden } = placeLabels(reqs, [], 2, 50);
    expect(placed.get('vip')!.side).toBe('below');
    // quatro lados para sete nomes no mesmo lugar: três ficam de fora
    expect(placed.size).toBe(4);
    expect(hidden.length).toBe(3);
    expect([...extra.values()].flat().sort()).toEqual([...hidden].sort());
  });

  it('o +N não mistura grupos', () => {
    const reqs = [0, 1, 2, 3].map((i) => req(`p${i}`, 100 + i, 100, 2, { group: 'p' }));
    reqs.push(req('add', 104, 100, 3, { group: 'a' }));
    const { extra, hidden } = placeLabels(reqs, [], 2, 50);
    expect(hidden).toEqual(['add']);
    expect(extra.size).toBe(0);
  });

  it('não cobre o que está bloqueado, mas ignora o próprio marcador', () => {
    const own = { x0: 96, y0: 96, x1: 104, y1: 104, owner: 'a' };
    const wall = { x0: 60, y0: 104, x1: 140, y1: 120 };
    const { placed } = placeLabels([req('a', 100, 100)], [own, wall]);
    expect(placed.get('a')!.side).toBe('above');
  });

  it('sem lugar livre, o boss fica no lado que cobre menos', () => {
    const { placed: p2 } = placeLabels([req('boss', 100, 100, 0, { force: true })], [{ x0: 60, y0: 104, x1: 140, y1: 140 }, { x0: 60, y0: 104, x1: 140, y1: 140 }, { x0: 60, y0: 60, x1: 140, y1: 96 }, { x0: 104, y0: 90, x1: 160, y1: 110 }, { x0: 104, y0: 90, x1: 160, y1: 110 }, { x0: 40, y0: 90, x1: 96, y1: 110 }, { x0: 40, y0: 90, x1: 96, y1: 110 }]);
    expect(p2.get('boss')!.side).toBe('above');
  });

  it('dois bosses no mesmo ponto não têm os nomes um em cima do outro', () => {
    // em volta, tudo ocupado por players: os dois nomes entram à força
    const dots = [{ x0: 50, y0: 50, x1: 150, y1: 94 }, { x0: 106, y0: 94, x1: 150, y1: 106 }, { x0: 50, y0: 94, x1: 94, y1: 106 }, { x0: 50, y0: 106, x1: 150, y1: 150 }];
    const { placed } = placeLabels([req('heart', 100, 100, 0, { force: true }), req('boss', 100, 100, 0, { force: true })], dots);
    expect(overlaps(placed.get('heart')!.box, placed.get('boss')!.box)).toBe(false);
  });

  it('o nome do boss entra mesmo sem lugar', () => {
    const wall = { x0: 0, y0: 0, x1: 300, y1: 300 };
    const { placed, hidden } = placeLabels([req('boss', 100, 100, 0, { force: true }), req('p', 120, 100)], [wall]);
    expect(placed.has('boss')).toBe(true);
    expect(hidden).toEqual(['p']);
  });
});

describe('adds iguais juntos', () => {
  it('agrupa os perto e separa os longe', () => {
    const g = clusterPoints([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 300, y: 0 }], 40);
    expect(g.map((c) => c.members.length)).toEqual([2, 1]);
    expect(g[0].x).toBe(5);
  });
});

describe('spreadMarkers', () => {
  it('dois marcadores no mesmo ponto se separam', () => {
    const at = spreadMarkers([{ key: 'a', x: 100, y: 100, r: 8 }, { key: 'b', x: 100, y: 100, r: 8 }], 2);
    const [a, b] = [at.get('a')!, at.get('b')!];
    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(17.9);
  });

  it('quem não se cobre não sai do lugar', () => {
    const at = spreadMarkers([{ key: 'a', x: 0, y: 0, r: 8 }, { key: 'b', x: 40, y: 0, r: 8 }]);
    expect(at.get('a')).toEqual({ x: 0, y: 0 });
    expect(at.get('b')).toEqual({ x: 40, y: 0 });
  });

  it('o mais pesado (boss) anda menos', () => {
    const at = spreadMarkers([{ key: 'boss', x: 0, y: 0, r: 10, weight: 4 }, { key: 'add', x: 5, y: 0, r: 8 }]);
    expect(Math.abs(at.get('boss')!.x)).toBeLessThan(Math.abs(at.get('add')!.x - 5));
  });

  it('ninguém vai além do limite, mesmo num monte', () => {
    const items = Array.from({ length: 10 }, (_, i) => ({ key: String(i), x: 50, y: 50, r: 8 }));
    const at = spreadMarkers(items, 2, 1.6);
    for (const m of items) expect(Math.hypot(at.get(m.key)!.x - 50, at.get(m.key)!.y - 50)).toBeLessThanOrEqual(8 * 1.6 + 1e-6);
  });
});
