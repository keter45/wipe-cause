import type { ReplayData } from './replay';

export interface GroundContour {
  kind: number;
  cellYd: number;
  cells: [number, number][];
  edges: [number, number, number, number][];
}

type GroundMark = ReplayData['ground'][number];

interface KindBucket {
  marks: GroundMark[];
  sorted: boolean;
  lastStart: number;
  lastEnd: number;
  lastCellYd: number;
  lastContour: GroundContour | null;
}

interface GroundCache {
  len: number;
  first: GroundMark | undefined;
  last: GroundMark | undefined;
  byKind: Map<number, KindBucket>;
  lastKinds: ReplayData['groundKinds'] | null;
  lastResult: GroundContour[] | null;
}

const groundCache = new WeakMap<ReplayData['ground'], GroundCache>();

const COORD_OFFSET = 32768;
const COORD_MIN = -32766;
const COORD_MAX = 32765;
const STRIDE = 65536;

function getGroundCache(ground: ReplayData['ground']): GroundCache {
  const len = ground.length;
  const first = ground[0];
  const last = ground[len - 1];
  const cached = groundCache.get(ground);
  if (cached && cached.len === len && cached.first === first && cached.last === last) return cached;

  const byKind = new Map<number, KindBucket>();
  for (let i = 0; i < len; i++) {
    const mark = ground[i];
    if (!Number.isFinite(mark.x) || !Number.isFinite(mark.y)) continue;
    let bucket = byKind.get(mark.kind);
    if (!bucket) {
      bucket = { marks: [], sorted: true, lastStart: -1, lastEnd: -1, lastCellYd: NaN, lastContour: null };
      byKind.set(mark.kind, bucket);
    }
    const prev = bucket.marks[bucket.marks.length - 1];
    if (!Number.isFinite(mark.t) || (prev && mark.t < prev.t)) bucket.sorted = false;
    bucket.marks.push(mark);
  }
  const fresh: GroundCache = { len, first, last, byKind, lastKinds: null, lastResult: null };
  groundCache.set(ground, fresh);
  return fresh;
}

function buildContour(kind: number, cellYd: number, marks: GroundMark[], start: number, end: number, lingerMs: number, now: number, filterActive: boolean): GroundContour | null {
  let packed = true;
  for (let i = start; i < end; i++) {
    const mark = marks[i];
    if (filterActive && (mark.t > now || now - mark.t > lingerMs)) continue;
    const col = Math.floor(mark.x / cellYd);
    const row = Math.floor(mark.y / cellYd);
    if (col < COORD_MIN || col > COORD_MAX || row < COORD_MIN || row > COORD_MAX) {
      packed = false;
      break;
    }
  }

  if (packed) {
    const seen = new Set<number>();
    const cellList: [number, number][] = [];
    const keys: number[] = [];
    for (let i = start; i < end; i++) {
      const mark = marks[i];
      if (filterActive && (mark.t > now || now - mark.t > lingerMs)) continue;
      const column = Math.floor(mark.x / cellYd);
      const row = Math.floor(mark.y / cellYd);
      const base = (column + COORD_OFFSET) * STRIDE + (row + COORD_OFFSET);
      for (let dx = -1; dx <= 1; dx++) {
        const cx = column + dx;
        const xBase = base + dx * STRIDE;
        for (let dy = -1; dy <= 1; dy++) {
          const key = xBase + dy;
          if (!seen.has(key)) {
            seen.add(key);
            cellList.push([cx, row + dy]);
            keys.push(key);
          }
        }
      }
    }
    if (!cellList.length) return null;
    const edges: GroundContour['edges'] = [];
    for (let i = 0; i < cellList.length; i++) {
      const [column, row] = cellList[i];
      const key = keys[i];
      if (!seen.has(key - 1)) edges.push([column, row, column + 1, row]);
      if (!seen.has(key + STRIDE)) edges.push([column + 1, row, column + 1, row + 1]);
      if (!seen.has(key + 1)) edges.push([column + 1, row + 1, column, row + 1]);
      if (!seen.has(key - STRIDE)) edges.push([column, row + 1, column, row]);
    }
    return { kind, cellYd, cells: cellList, edges };
  }

  const cells = new Map<string, [number, number]>();
  for (let i = start; i < end; i++) {
    const mark = marks[i];
    if (filterActive && (mark.t > now || now - mark.t > lingerMs)) continue;
    const column = Math.floor(mark.x / cellYd);
    const row = Math.floor(mark.y / cellYd);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const cx = column + dx;
      const cy = row + dy;
      const k = `${cx},${cy}`;
      if (!cells.has(k)) cells.set(k, [cx, cy]);
    }
  }
  if (!cells.size) return null;
  const edges: GroundContour['edges'] = [];
  for (const [column, row] of cells.values()) {
    if (!cells.has(`${column},${row - 1}`)) edges.push([column, row, column + 1, row]);
    if (!cells.has(`${column + 1},${row}`)) edges.push([column + 1, row, column + 1, row + 1]);
    if (!cells.has(`${column},${row + 1}`)) edges.push([column + 1, row + 1, column, row + 1]);
    if (!cells.has(`${column - 1},${row}`)) edges.push([column, row + 1, column, row]);
  }
  return { kind, cellYd, cells: [...cells.values()], edges };
}

export function groundContours(data: Pick<ReplayData, 'ground' | 'groundKinds'>, now: number): GroundContour[] {
  const cache = getGroundCache(data.ground);
  const kinds = data.groundKinds;
  const contours: GroundContour[] = [];
  let allSame = cache.lastResult !== null && cache.lastKinds === kinds;
  let resultIdx = 0;

  for (let kind = 0; kind < kinds.length; kind++) {
    const spec = kinds[kind];
    const cellYd = spec.contourCellYd;
    if (cellYd == null || !Number.isFinite(cellYd) || cellYd < 0.5) continue;
    const bucket = cache.byKind.get(kind);
    if (!bucket || bucket.marks.length === 0) continue;

    const { marks, sorted } = bucket;
    const lingerMs = spec.lingerMs;
    let contour: GroundContour | null;

    if (sorted) {
      // Binary search for first index with now - marks[i].t <= lingerMs
      let lo = 0;
      let hi = marks.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (now - marks[mid].t > lingerMs) lo = mid + 1;
        else hi = mid;
      }
      const start = lo;
      // Binary search for first index with marks[i].t > now
      lo = start;
      hi = marks.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (marks[mid].t <= now) lo = mid + 1;
        else hi = mid;
      }
      const end = lo;

      if (start === end) {
        bucket.lastStart = start;
        bucket.lastEnd = end;
        bucket.lastCellYd = cellYd;
        bucket.lastContour = null;
        continue;
      }
      if (bucket.lastStart === start && bucket.lastEnd === end && bucket.lastCellYd === cellYd) {
        contour = bucket.lastContour;
      } else {
        contour = buildContour(kind, cellYd, marks, start, end, lingerMs, now, false);
        bucket.lastStart = start;
        bucket.lastEnd = end;
        bucket.lastCellYd = cellYd;
        bucket.lastContour = contour;
      }
    } else {
      contour = buildContour(kind, cellYd, marks, 0, marks.length, lingerMs, now, true);
      allSame = false;
    }

    if (contour) {
      if (allSame && cache.lastResult![resultIdx] !== contour) allSame = false;
      contours.push(contour);
      resultIdx++;
    }
  }

  if (allSame && resultIdx === cache.lastResult!.length) return cache.lastResult!;
  cache.lastKinds = kinds;
  cache.lastResult = contours;
  return contours;
}

export function blastPhase(blast: { from: number; at: number }, now: number): 'warning' | 'impact' | null {
  if (now < blast.from || now > blast.at + 1_000) return null;
  return now < blast.at ? 'warning' : 'impact';
}
