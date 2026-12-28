import { describe, expect, it } from 'vitest';
import { blastPhase, groundContours } from './replayHazards';
import { decodeReplay } from './replay';

const kinds = [{ key: 'pool', spellId: 1, name: 'Pool', lingerMs: 3000, contourCellYd: 2 }];
const mark = (t: number, x = 0, y = 0) => ({ t, x, y, kind: 0 });

describe('pool contact contours', () => {
  it('merges cells without internal boundaries or duplicate samples', () => {
    const [contour] = groundContours({ groundKinds: kinds, ground: [mark(0), mark(0)] }, 0);
    expect(contour.cells).toHaveLength(9);
    expect(contour.edges).toHaveLength(12);
  });
  it('does not connect distant patches or include future contacts', () => {
    const [contour] = groundContours({ groundKinds: kinds, ground: [mark(0), mark(0, 100), mark(2000, 50)] }, 1000);
    expect(contour.cells).toHaveLength(18);
    expect(contour.edges).toHaveLength(24);
    expect(contour.cells.some(([column]) => column === 25)).toBe(false);
  });
  it('expires contacts and ignores missing or invalid sizes', () => {
    expect(groundContours({ groundKinds: kinds, ground: [mark(0)] }, 3001)).toEqual([]);
    for (const contourCellYd of [undefined, NaN, 0, -1, 0.1]) {
      expect(groundContours({ groundKinds: [{ ...kinds[0], contourCellYd }], ground: [mark(0)] }, 0)).toEqual([]);
    }
  });
});

describe('delayed blast phases', () => {
  it('decodes blast centers into map coordinates and accepts old reports', () => {
    const blast = { key: 'kiss', name: 'Kiss', spellId: 1, from: 1000, at: 7000, x: 10, y: 20, radius: 40, timingEstimated: false };
    expect(decodeReplay({ blasts: [blast] }).blasts).toEqual([{ ...blast, x: -20, y: 10 }]);
    expect(decodeReplay({}).blasts).toEqual([]);
  });
  it('only indicates impact at the explosion timestamp', () => {
    const blast = { from: 1000, at: 7000 };
    expect(blastPhase(blast, 999)).toBeNull();
    expect(blastPhase(blast, 1000)).toBe('warning');
    expect(blastPhase(blast, 6999)).toBe('warning');
    expect(blastPhase(blast, 7000)).toBe('impact');
    expect(blastPhase(blast, 8001)).toBeNull();
  });
});

describe('groundContours equivalence vs brute-force reference', () => {
  function bruteContours(data: { ground: { t: number; x: number; y: number; kind: number }[]; groundKinds: { key: string; spellId: number; name: string; lingerMs: number; contourCellYd?: number }[] }, now: number) {
    const contours = [];
    for (let kind = 0; kind < data.groundKinds.length; kind++) {
      const spec = data.groundKinds[kind];
      const cellYd = spec.contourCellYd;
      if (cellYd == null || !Number.isFinite(cellYd) || cellYd < 0.5) continue;
      const cells = new Map<string, [number, number]>();
      for (const mark of data.ground) {
        if (mark.kind !== kind || mark.t > now || now - mark.t > spec.lingerMs || !Number.isFinite(mark.x) || !Number.isFinite(mark.y)) continue;
        const column = Math.floor(mark.x / cellYd);
        const row = Math.floor(mark.y / cellYd);
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
          const point: [number, number] = [column + dx, row + dy];
          cells.set(point.join(','), point);
        }
      }
      if (!cells.size) continue;
      const edges: [number, number, number, number][] = [];
      for (const [column, row] of cells.values()) {
        if (!cells.has([column, row - 1].join(','))) edges.push([column, row, column + 1, row]);
        if (!cells.has([column + 1, row].join(','))) edges.push([column + 1, row, column + 1, row + 1]);
        if (!cells.has([column, row + 1].join(','))) edges.push([column + 1, row + 1, column, row + 1]);
        if (!cells.has([column - 1, row].join(','))) edges.push([column, row + 1, column, row]);
      }
      contours.push({ kind, cellYd, cells: [...cells.values()], edges });
    }
    return contours;
  }

  it('produces identical cells and edges across forward/backward scrubbing, cache hits, and changed lingerMs', () => {
    const groundKinds = [
      { key: 'p0', spellId: 1, name: 'Pool 0', lingerMs: 5000, contourCellYd: 2 },
      { key: 'p1', spellId: 2, name: 'Pool 1', lingerMs: 8000, contourCellYd: 3 },
      { key: 'p2', spellId: 3, name: 'No contour', lingerMs: 4000 },
    ];
    const ground = Array.from({ length: 120 }, (_, i) => ({
      t: i * 400,
      x: ((i * 17) % 60) - 30,
      y: ((i * 23) % 50) - 25,
      kind: i % 3,
    }));
    const data = { groundKinds, ground };
    const times = [0, 30, 60, 400, 1200, 5000, 5030, 10000, 20000, 15000, 48000, 60000, 2000, 2000];
    for (const now of times) {
      expect(groundContours(data, now)).toEqual(bruteContours(data, now));
    }
    // Same active slice returns cached reference
    const a = groundContours(data, 12100);
    const b = groundContours(data, 12200);
    expect(b).toBe(a);
    // Changing groundKinds lingerMs invalidates properly
    const longData = { ground, groundKinds: groundKinds.map((g) => ({ ...g, lingerMs: 60000 })) };
    expect(groundContours(longData, 48000)).toEqual(bruteContours(longData, 48000));
  });

  it('handles coordinates outside packed 16-bit range via safe string fallback', () => {
    const data = {
      groundKinds: [{ key: 'far', spellId: 1, name: 'Far', lingerMs: 5000, contourCellYd: 1 }],
      ground: [{ t: 1000, x: 100000, y: -100000, kind: 0 }, { t: 1200, x: 100001, y: -100000, kind: 0 }],
    };
    expect(groundContours(data, 2000)).toEqual(bruteContours(data, 2000));
  });
});
