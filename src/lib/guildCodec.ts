// Codec binário compacto das análises (WCR1) e replays (WCP1) publicados para a guilda
// (docs/designs/guild-compact-storage.md). Comprimido com Zstd no PC de quem publica e
// reconstruído em memória no navegador do visitante.

import type {
  BuffTrace,
  Death,
  FightData,
  LogReport,
  MechanicResult,
  PlayerStats,
  Pull,
  PullTracks,
  RecapEntry,
  RotationResult,
  Setup,
  SpellCasts,
  TargetDamage,
  UnitTrack,
} from '../types';

/** Magic headers de 4 bytes para cada formato binário versionado. */
const MAGIC_REPORT = [0x57, 0x43, 0x52, 0x31] as const; // 'WCR1'
const MAGIC_REPLAY = [0x57, 0x43, 0x50, 0x31] as const; // 'WCP1'
const MAGIC_PACK = [0x57, 0x43, 0x4b, 0x31] as const; // 'WCK1'

/** Limite conservador para um pack único de replays (o Cloudflare KV aceita até 25 MiB por chave). */
export const MAX_REPLAY_PACK_BYTES = 20 * 1024 * 1024;

/** Passo de tempo do replay (ms), passo da grade de HP (ms), tolerância RDP (décimos de jarda) e janela dos medidores (s). */
const REPLAY_TIME_QUANTUM_MS = 50;
const REPLAY_HP_STEP_MS = 250;
const REPLAY_METER_BUCKET_SEC = 2;
const RDP_EPS_TENTHS = 2.5; // 0,25 jarda
/** Mesmo limiar `HEAL_MIN_PCT = 2` de `crates/wipe-core/src/fight.rs`, aplicado a dano não-mecânica no feed. */
const REPLAY_DMG_MIN_PCT = 2;
const NO_UNIT = 65535;

/**
 * Números com casas demais: 2 casas (abaixo de 1, 3 algarismos). Contas como `21.902677536010742`
 * são dezenas de milhares numa noite; arredondar encolhe o JSON embutido.
 */
export const roundNumbers = (_key: string, v: unknown) =>
  typeof v === 'number' && Number.isFinite(v) && !Number.isInteger(v) ? (Math.abs(v) >= 1 ? Math.round(v * 100) / 100 : Number(v.toPrecision(3))) : v;

/** Campos que o replay repete da análise da noite: não vão no arquivo do replay. */
const IN_REPORT = ['players', 'deaths', 'mechanics', 'enemySpells', 'enemyHits'] as const;
const EXTRA_IN_REPORT = [
  'arena',
  'bosses',
  'bossHpTimeline',
  'phaseMarks',
  'wipeCall',
  'raidSeries',
  'castMs',
  'unitLooks',
  'trigger',
  'encounterName',
  'difficultyName',
  'startLocal',
] as const;

/** O replay como vai para o site: só o que a análise da noite não tem (`fight`, as posições completas…). */
export function replayPart(fight: Pull, compact = false): Partial<Pull> {
  const out: Partial<Pull> = { ...fight };
  for (const k of IN_REPORT) delete out[k];
  if (compact) for (const k of EXTRA_IN_REPORT) delete out[k];
  return out;
}

/** O replay de volta, no site: o pull da análise com a parte do replay por cima (as publicações antigas vêm inteiras). */
export const withReplay = (pull: Pull, part: Partial<Pull>): Pull => ({ ...pull, ...part });

/** Vida máxima mediana da raide na noite (a partir das mortes com `maxHp`), ou 0 se indisponível. */
export function medianMaxHp(report: LogReport): number {
  const hps: number[] = [];
  for (const p of report.pulls) {
    for (const d of p.deaths ?? []) {
      const hp = d.stats?.maxHp;
      if (hp && hp > 0) hps.push(hp);
    }
  }
  if (!hps.length) return 0;
  hps.sort((a, b) => a - b);
  return hps[hps.length >> 1];
}

// ---------------------------------------------------------------- primitivos binários

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export class BinWriter {
  private buf: Uint8Array;
  private pos = 0;

  constructor(initial = 65536) {
    this.buf = new Uint8Array(initial);
  }

  private ensure(n: number) {
    if (this.pos + n <= this.buf.length) return;
    let cap = this.buf.length;
    while (cap < this.pos + n) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
  }

  u8(v: number) {
    this.ensure(1);
    this.buf[this.pos++] = v & 0xff;
  }

  varint(v: number) {
    this.ensure(9);
    let x = v > 0 ? Math.floor(v) : 0;
    while (x >= 0x80) {
      this.buf[this.pos++] = (x & 0x7f) | 0x80;
      x = Math.floor(x / 128);
    }
    this.buf[this.pos++] = x;
  }

  svarint(v: number) {
    const x = Math.round(v);
    this.varint(x >= 0 ? x * 2 : -x * 2 - 1);
  }

  rawBytes(arr: Uint8Array) {
    this.ensure(arr.length);
    this.buf.set(arr, this.pos);
    this.pos += arr.length;
  }

  bytes(arr: Uint8Array) {
    this.varint(arr.length);
    this.rawBytes(arr);
  }

  str(s: string) {
    this.bytes(textEncoder.encode(s));
  }

  finish(): Uint8Array {
    return this.buf.slice(0, this.pos);
  }
}

export class BinReader {
  private readonly buf: Uint8Array;
  private pos = 0;

  constructor(buf: Uint8Array) {
    this.buf = buf;
  }

  u8(): number {
    return this.buf[this.pos++];
  }

  varint(): number {
    let res = 0;
    let mul = 1;
    for (;;) {
      const b = this.buf[this.pos++];
      res += (b & 0x7f) * mul;
      if ((b & 0x80) === 0) return res;
      mul *= 128;
    }
  }

  svarint(): number {
    const z = this.varint();
    return (z & 1) === 0 ? z / 2 : -((z + 1) / 2);
  }

  rawBytes(n: number): Uint8Array {
    const out = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  bytes(): Uint8Array {
    return this.rawBytes(this.varint());
  }

  str(): string {
    return textDecoder.decode(this.bytes());
  }
}

function writeMagic(w: BinWriter, magic: readonly [number, number, number, number]) {
  for (const b of magic) w.u8(b);
}

function assertMagic(r: BinReader, magic: readonly [number, number, number, number]) {
  for (const b of magic) {
    if (r.u8() !== b) throw new Error('invalid guild codec header');
  }
}

// ---------------------------------------------------------------- float compacto de 10 bits

/**
 * Float de 10 bits para dano/cura (5 bits expoente + 5 bits mantissa implícita).
 * Exato de 0 a 31; acima disso erro relativo máximo ~1,5%, cobre até ~6e10.
 */
export function encodeAmt10Value(v: number): number {
  if (!(v > 0)) return 0;
  const x = Math.round(v);
  if (x < 32) return x;
  const bitLen = Math.floor(Math.log2(x));
  const exp = Math.min(31, bitLen - 4);
  const scale = 2 ** (exp - 1);
  let m = Math.round(x / scale) - 32;
  if (m >= 32) {
    if (exp < 31) return ((exp + 1) << 5) | 0;
    m = 31;
  }
  return (exp << 5) | Math.max(0, m);
}

export function decodeAmt10Value(code: number): number {
  const exp = code >>> 5;
  const m = code & 31;
  return exp === 0 ? m : (32 + m) * 2 ** (exp - 1);
}

function writeAmt10(w: BinWriter, vals: number[]) {
  const n = vals.length;
  const hi = new Uint8Array(n);
  const lo = new Uint8Array(Math.ceil(n / 4));
  for (let i = 0; i < n; i++) {
    const code = encodeAmt10Value(vals[i]);
    hi[i] = code >>> 2;
    lo[i >> 2] |= (code & 3) << ((i & 3) * 2);
  }
  w.rawBytes(hi);
  w.rawBytes(lo);
}

function readAmt10(r: BinReader, n: number): number[] {
  const hi = r.rawBytes(n);
  const lo = r.rawBytes(Math.ceil(n / 4));
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const code = (hi[i] << 2) | ((lo[i >> 2] >>> ((i & 3) * 2)) & 3);
    out[i] = decodeAmt10Value(code);
  }
  return out;
}

// ---------------------------------------------------------------- trajetórias (RDP paramétrico no tempo)

export function rdpSimplify(xy: number[], epsTenths: number): { idxs: number[]; xs: number[]; ys: number[] } {
  const n = Math.floor(xy.length / 2);
  if (n <= 2) {
    const idxs: number[] = [];
    const xs: number[] = [];
    const ys: number[] = [];
    for (let i = 0; i < n; i++) {
      idxs.push(i);
      xs.push(xy[i * 2]);
      ys.push(xy[i * 2 + 1]);
    }
    return { idxs, xs, ys };
  }
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const epsSq = epsTenths * epsTenths;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    if (b - a <= 1) continue;
    const ax = xy[a * 2];
    const ay = xy[a * 2 + 1];
    const dx = xy[b * 2] - ax;
    const dy = xy[b * 2 + 1] - ay;
    const len = b - a;
    let maxD2 = -1;
    let maxI = -1;
    for (let i = a + 1; i < b; i++) {
      const frac = (i - a) / len;
      const ex = xy[i * 2] - (ax + dx * frac);
      const ey = xy[i * 2 + 1] - (ay + dy * frac);
      const d2 = ex * ex + ey * ey;
      if (d2 > maxD2) {
        maxD2 = d2;
        maxI = i;
      }
    }
    if (maxD2 > epsSq) {
      keep[maxI] = 1;
      stack.push([a, maxI], [maxI, b]);
    }
  }
  const idxs: number[] = [];
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < n; i++) {
    if (keep[i]) {
      idxs.push(i);
      xs.push(xy[i * 2]);
      ys.push(xy[i * 2 + 1]);
    }
  }
  return { idxs, xs, ys };
}

export function rdpReconstruct(n: number, idxs: number[], xs: number[], ys: number[]): number[] {
  const xy = new Array<number>(n * 2);
  for (let k = 0; k < idxs.length; k++) {
    const i = idxs[k];
    xy[i * 2] = xs[k];
    xy[i * 2 + 1] = ys[k];
    if (k > 0) {
      const a = idxs[k - 1];
      const span = i - a;
      if (span > 1) {
        const ax = xs[k - 1];
        const ay = ys[k - 1];
        const dx = xs[k] - ax;
        const dy = ys[k] - ay;
        for (let j = a + 1; j < i; j++) {
          const frac = (j - a) / span;
          xy[j * 2] = Math.round(ax + dx * frac);
          xy[j * 2 + 1] = Math.round(ay + dy * frac);
        }
      }
    }
  }
  return xy;
}

function writeTracks(w: BinWriter, tracks: PullTracks | undefined, epsTenths: number) {
  if (!tracks) {
    w.u8(0);
    return;
  }
  w.u8(1);
  w.varint(tracks.stepMs);
  w.varint(tracks.units.length);
  for (const u of tracks.units) {
    w.str(u.guid);
    w.str(u.name || '');
    w.u8(u.kind === 'player' ? 0 : u.kind === 'enemy' ? 1 : 2);
    let flags = 0;
    if (u.owner != null) flags |= 1;
    if (u.estimatedFrom != null) flags |= 2;
    if (u.seen != null) flags |= 4;
    if (u.lastLine != null) flags |= 8;
    if (u.pickedAt != null) flags |= 16;
    w.u8(flags);
    if (flags & 1) w.str(u.owner!);
    if (flags & 2) w.svarint(u.estimatedFrom!);
    if (flags & 4) {
      w.varint(u.seen!.length);
      let prev = 0;
      for (const s of u.seen!) {
        w.varint(s - prev);
        prev = s;
      }
    }
    if (flags & 8) w.svarint(u.lastLine!);
    if (flags & 16) w.svarint(u.pickedAt!);

    w.varint(u.segs.length);
    for (const seg of u.segs) {
      w.svarint(seg.t0);
      const n = Math.floor(seg.xy.length / 2);
      w.varint(n);
      const { idxs, xs, ys } = rdpSimplify(seg.xy, epsTenths);
      w.varint(idxs.length);
      let pi = 0;
      for (const idx of idxs) {
        w.varint(idx - pi);
        pi = idx;
      }
      let px = 0;
      for (const x of xs) {
        w.svarint(x - px);
        px = x;
      }
      let py = 0;
      for (const y of ys) {
        w.svarint(y - py);
        py = y;
      }
    }
  }
}

function readTracks(r: BinReader): PullTracks | undefined {
  if (r.u8() === 0) return undefined;
  const stepMs = r.varint();
  const uLen = r.varint();
  const units = new Array<UnitTrack>(uLen);
  for (let ui = 0; ui < uLen; ui++) {
    const guid = r.str();
    const name = r.str();
    const kb = r.u8();
    const kind: UnitTrack['kind'] = kb === 0 ? 'player' : kb === 1 ? 'enemy' : 'ghost';
    const flags = r.u8();
    const u: UnitTrack = { guid, name, kind, segs: [] };
    if (flags & 1) u.owner = r.str();
    if (flags & 2) u.estimatedFrom = r.svarint();
    if (flags & 4) {
      const sl = r.varint();
      const seen = new Array<number>(sl);
      let prev = 0;
      for (let i = 0; i < sl; i++) {
        prev += r.varint();
        seen[i] = prev;
      }
      u.seen = seen;
    }
    if (flags & 8) u.lastLine = r.svarint();
    if (flags & 16) u.pickedAt = r.svarint();
    const segLen = r.varint();
    for (let si = 0; si < segLen; si++) {
      const t0 = r.svarint();
      const n = r.varint();
      const k = r.varint();
      const idxs = new Array<number>(k);
      const xs = new Array<number>(k);
      const ys = new Array<number>(k);
      let pi = 0;
      for (let i = 0; i < k; i++) {
        pi += r.varint();
        idxs[i] = pi;
      }
      let px = 0;
      for (let i = 0; i < k; i++) {
        px += r.svarint();
        xs[i] = px;
      }
      let py = 0;
      for (let i = 0; i < k; i++) {
        py += r.svarint();
        ys[i] = py;
      }
      u.segs.push({ t0, xy: rdpReconstruct(n, idxs, xs, ys) });
    }
    units[ui] = u;
  }
  return { stepMs, units };
}

// ---------------------------------------------------------------- Replay (WCP1)

function rebucketDone(arr: [number, number, number, number][], bucket: number): [number, number, number, number][] {
  if (bucket <= 1) return arr;
  const m = new Map<string, [number, number, number, number]>();
  for (const [s, p, src, v] of arr) {
    const bs = Math.floor(s / bucket);
    const k = `${bs}:${p}:${src}`;
    const cur = m.get(k);
    if (cur) cur[3] += v;
    else m.set(k, [bs, p, src, v]);
  }
  return [...m.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
}

function rebucketMeter3(arr: [number, number, number][], bucket: number): [number, number, number][] {
  if (bucket <= 1) return arr;
  const m = new Map<string, [number, number, number]>();
  for (const [s, p, v] of arr) {
    const bs = Math.floor(s / bucket);
    const k = `${bs}:${p}`;
    const cur = m.get(k);
    if (cur) cur[2] += v;
    else m.set(k, [bs, p, v]);
  }
  return [...m.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

/** Codifica o replay de um pull no formato binário `WCP1` (antes da compressão Zstd). */
export function encodeReplay(fight: Pull, maxHpRef = 0): Uint8Array {
  const part = replayPart(fight, true);
  const w = new BinWriter(65536);
  writeMagic(w, MAGIC_REPLAY);
  w.u8(0); // flags reservados
  const tq = REPLAY_TIME_QUANTUM_MS;
  const hpStep = REPLAY_HP_STEP_MS;
  w.varint(tq);
  w.varint(hpStep);

  writeTracks(w, part.tracks, RDP_EPS_TENTHS);

  const f = part.fight;
  w.u8(f ? 1 : 0);
  if (f) {
    w.varint(f.players.length);
    for (const p of f.players) w.str(p);
    w.varint(f.sources.length);
    for (const s of f.sources) w.str(s);

    // Filtra apenas micro-dano não-mecânica (< 2% do HP mediano); todo ruleSpell, cura, cast, interrupt, dispel e rez fica.
    const minDmg = maxHpRef > 0 ? Math.round((maxHpRef * REPLAY_DMG_MIN_PCT) / 100) : 0;
    const ruleSpells = f.ruleSpells ?? {};
    const evs = minDmg > 0 ? f.events.filter((e) => e[1] !== 0 || e[4] >= minDmg || !!ruleSpells[e[3]]) : f.events;

    // Tabela de spells ordenada por frequência decrescente (top 128 -> 1 byte varint)
    const freq = new Map<number, number>();
    for (const id of Object.keys(f.spells)) freq.set(Number(id), 0);
    for (const e of evs) freq.set(e[3], (freq.get(e[3]) ?? 0) + 1);
    for (const a of f.auras) freq.set(a[1], (freq.get(a[1]) ?? 0) + 1);
    for (const s of f.stacks ?? []) freq.set(s[1], (freq.get(s[1]) ?? 0) + 1);
    const spellIds = [...freq.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([id]) => id);
    const spellMap = new Map(spellIds.map((id, i) => [id, i]));

    w.varint(spellIds.length);
    for (const id of spellIds) {
      w.varint(id);
      w.str(f.spells[id] ?? '');
    }

    // events (colunar)
    w.varint(evs.length);
    let pt = 0;
    for (const e of evs) {
      const qt = Math.round(e[0] / tq);
      w.svarint(qt - pt);
      pt = qt;
    }
    for (const e of evs) w.u8(e[1]);
    for (const e of evs) w.varint(e[2]);
    for (const e of evs) w.varint(spellMap.get(e[3]) ?? 0);
    for (const e of evs) w.varint(e[5] === NO_UNIT ? 0 : e[5] + 1);
    const dhAmts: number[] = [];
    const exAmts: number[] = [];
    for (const e of evs) {
      if (e[1] === 0 || e[1] === 1) dhAmts.push(e[4]);
      else if (e[1] !== 2) exAmts.push(e[4]);
    }
    writeAmt10(w, dhAmts);
    w.varint(exAmts.length);
    for (const v of exAmts) w.svarint(v);

    // hp em grade fixa de 250 ms
    let endMs = fight.durationMs ?? 0;
    for (const s of f.hp) {
      if (s.length) endMs = Math.max(endMs, s[s.length - 1][0]);
    }
    const gridLen = endMs > 0 || f.hp.some((s) => s.length > 0) ? Math.floor(endMs / hpStep) + 1 : 0;
    w.varint(f.hp.length);
    w.varint(gridLen);
    for (const s of f.hp) {
      w.u8(s.length ? 1 : 0);
      if (!s.length) continue;
      let idx = 0;
      let lv = 100;
      for (let g = 0; g < gridLen; g++) {
        const t = g * hpStep;
        while (idx + 1 < s.length && s[idx + 1][0] <= t) idx++;
        const v = s[idx][1];
        w.svarint(v - lv);
        lv = v;
      }
    }

    // done / healed / healIn (buckets de 2s + amt10)
    const bucket = REPLAY_METER_BUCKET_SEC;
    w.u8(bucket);
    const done = rebucketDone(f.done ?? [], bucket);
    w.varint(done.length);
    let ps = 0;
    for (const d of done) {
      w.varint(d[0] - ps);
      ps = d[0];
    }
    for (const d of done) w.varint(d[1]);
    for (const d of done) w.varint(d[2]);
    writeAmt10(w, done.map((d) => d[3]));

    for (const rawArr of [f.healed ?? [], f.healIn ?? []]) {
      const arr = rebucketMeter3(rawArr, bucket);
      w.varint(arr.length);
      ps = 0;
      for (const d of arr) {
        w.varint(d[0] - ps);
        ps = d[0];
      }
      for (const d of arr) w.varint(d[1]);
      writeAmt10(w, arr.map((d) => d[2]));
    }

    // auras
    w.varint(f.auras.length);
    for (const a of f.auras) w.varint(a[0]);
    for (const a of f.auras) w.varint(spellMap.get(a[1]) ?? 0);
    let la = 0;
    for (const a of f.auras) {
      const qt = Math.round(a[2] / tq);
      w.svarint(qt - la);
      la = qt;
    }
    for (const a of f.auras) {
      w.svarint(a[3] < 0 ? -1 : Math.round(a[3] / tq) - Math.round(a[2] / tq));
    }
    for (const a of f.auras) w.varint(a[4]);
    for (const a of f.auras) w.u8(a[5]);

    // stacks
    const stacks = f.stacks ?? [];
    w.varint(stacks.length);
    for (const s of stacks) w.varint(s[0]);
    for (const s of stacks) w.varint(spellMap.get(s[1]) ?? 0);
    let ls = 0;
    for (const s of stacks) {
      const qt = Math.round(s[2] / tq);
      w.svarint(qt - ls);
      ls = qt;
    }
    for (const s of stacks) w.varint(s[3]);

    // bosses e adds
    for (const list of [f.bosses ?? [], f.adds ?? []]) {
      w.varint(list.length);
      for (const b of list) {
        w.str(b.guid);
        w.str(b.name);
        w.varint(b.maxHp);
        w.varint(b.hp.length);
        let lt = 0;
        for (const [t] of b.hp) {
          const qt = Math.round(t / tq);
          w.svarint(qt - lt);
          lt = qt;
        }
        let lv = 1000;
        for (const [, v] of b.hp) {
          w.svarint(v - lv);
          lv = v;
        }
      }
    }

    const fRest = {
      ruleSpells: f.ruleSpells,
      ...(f.zones?.length ? { zones: f.zones } : {}),
      ...(f.cc?.length ? { cc: f.cc } : {}),
      ...(f.gateways?.length ? { gateways: f.gateways } : {}),
    };
    w.str(JSON.stringify(fRest, roundNumbers));
  }

  const rest: Partial<Pull> = { ...part };
  delete rest.tracks;
  delete rest.fight;
  w.str(JSON.stringify(rest, roundNumbers));
  return w.finish();
}

/** Reconstrói `Partial<Pull>` a partir do binário `WCP1` (já descomprimido do Zstd). */
export function decodeReplay(buf: Uint8Array): Partial<Pull> {
  const r = new BinReader(buf);
  assertMagic(r, MAGIC_REPLAY);
  r.u8(); // flags
  const tq = r.varint();
  const hpStep = r.varint();
  const tracks = readTracks(r);

  let fight: FightData | undefined;
  if (r.u8() === 1) {
    const pLen = r.varint();
    const players = new Array<string>(pLen);
    for (let i = 0; i < pLen; i++) players[i] = r.str();

    const sLen = r.varint();
    const sources = new Array<string>(sLen);
    for (let i = 0; i < sLen; i++) sources[i] = r.str();

    const spLen = r.varint();
    const spellIds = new Array<number>(spLen);
    const spells: Record<string, string> = {};
    for (let i = 0; i < spLen; i++) {
      const id = r.varint();
      const name = r.str();
      spellIds[i] = id;
      if (name) spells[id] = name;
    }

    // events
    const evLen = r.varint();
    const evT = new Array<number>(evLen);
    const evK = new Uint8Array(evLen);
    const evP = new Uint16Array(evLen);
    const evS = new Uint32Array(evLen);
    const evO = new Uint16Array(evLen);
    let pt = 0;
    for (let i = 0; i < evLen; i++) {
      pt += r.svarint();
      evT[i] = pt * tq;
    }
    let dhCount = 0;
    for (let i = 0; i < evLen; i++) {
      const k = r.u8();
      evK[i] = k;
      if (k === 0 || k === 1) dhCount++;
    }
    for (let i = 0; i < evLen; i++) evP[i] = r.varint();
    for (let i = 0; i < evLen; i++) evS[i] = spellIds[r.varint()];
    for (let i = 0; i < evLen; i++) {
      const o = r.varint();
      evO[i] = o === 0 ? NO_UNIT : o - 1;
    }
    const dhAmts = readAmt10(r, dhCount);
    const exLen = r.varint();
    const exAmts = new Array<number>(exLen);
    for (let i = 0; i < exLen; i++) exAmts[i] = r.svarint();
    const events = new Array<[number, number, number, number, number, number]>(evLen);
    let dhi = 0;
    let exi = 0;
    for (let i = 0; i < evLen; i++) {
      const k = evK[i];
      const amt = k === 0 || k === 1 ? dhAmts[dhi++] : k === 2 ? 0 : exAmts[exi++];
      events[i] = [evT[i], k, evP[i], evS[i], amt, evO[i]];
    }

    // hp
    const hpLen = r.varint();
    const gridLen = r.varint();
    const hp = new Array<[number, number][]>(hpLen);
    for (let pi = 0; pi < hpLen; pi++) {
      if (r.u8() === 0) {
        hp[pi] = [];
        continue;
      }
      const series: [number, number][] = [];
      let lv = 100;
      for (let g = 0; g < gridLen; g++) {
        const dv = r.svarint();
        lv += dv;
        if (g === 0 || dv !== 0 || g === gridLen - 1) series.push([g * hpStep, lv]);
      }
      hp[pi] = series;
    }

    // done / healed / healIn
    const bucket = r.u8();
    const dLen = r.varint();
    const dT = new Array<number>(dLen);
    const dP = new Uint16Array(dLen);
    const dS = new Uint16Array(dLen);
    let ps = 0;
    for (let i = 0; i < dLen; i++) {
      ps += r.varint();
      dT[i] = ps * bucket;
    }
    for (let i = 0; i < dLen; i++) dP[i] = r.varint();
    for (let i = 0; i < dLen; i++) dS[i] = r.varint();
    const dV = readAmt10(r, dLen);
    const done = new Array<[number, number, number, number]>(dLen);
    for (let i = 0; i < dLen; i++) done[i] = [dT[i], dP[i], dS[i], dV[i]];

    const read3 = (): [number, number, number][] => {
      const n = r.varint();
      const t = new Array<number>(n);
      const p = new Uint16Array(n);
      let s = 0;
      for (let i = 0; i < n; i++) {
        s += r.varint();
        t[i] = s * bucket;
      }
      for (let i = 0; i < n; i++) p[i] = r.varint();
      const v = readAmt10(r, n);
      const out = new Array<[number, number, number]>(n);
      for (let i = 0; i < n; i++) out[i] = [t[i], p[i], v[i]];
      return out;
    };
    const healed = read3();
    const healIn = read3();

    // auras
    const aLen = r.varint();
    const aP = new Uint16Array(aLen);
    const aS = new Uint32Array(aLen);
    const aT0 = new Array<number>(aLen);
    const aT1 = new Array<number>(aLen);
    const aSt = new Uint32Array(aLen);
    for (let i = 0; i < aLen; i++) aP[i] = r.varint();
    for (let i = 0; i < aLen; i++) aS[i] = spellIds[r.varint()];
    let la = 0;
    for (let i = 0; i < aLen; i++) {
      la += r.svarint();
      aT0[i] = la;
    }
    for (let i = 0; i < aLen; i++) {
      const d = r.svarint();
      aT1[i] = d < 0 ? -1 : (aT0[i] + d) * tq;
      aT0[i] *= tq;
    }
    for (let i = 0; i < aLen; i++) aSt[i] = r.varint();
    const auras = new Array<[number, number, number, number, number, number]>(aLen);
    for (let i = 0; i < aLen; i++) auras[i] = [aP[i], aS[i], aT0[i], aT1[i], aSt[i], r.u8()];

    // stacks
    const stLen = r.varint();
    const stP = new Uint16Array(stLen);
    const stS = new Uint32Array(stLen);
    const stT = new Array<number>(stLen);
    for (let i = 0; i < stLen; i++) stP[i] = r.varint();
    for (let i = 0; i < stLen; i++) stS[i] = spellIds[r.varint()];
    let ls = 0;
    for (let i = 0; i < stLen; i++) {
      ls += r.svarint();
      stT[i] = ls * tq;
    }
    const stacks = new Array<[number, number, number, number]>(stLen);
    for (let i = 0; i < stLen; i++) stacks[i] = [stP[i], stS[i], stT[i], r.varint()];

    const readBossList = (): FightData['bosses'] => {
      const n = r.varint();
      const arr: FightData['bosses'] = new Array(n);
      for (let bi = 0; bi < n; bi++) {
        const guid = r.str();
        const name = r.str();
        const maxHp = r.varint();
        const hl = r.varint();
        const ts = new Array<number>(hl);
        let lt = 0;
        for (let i = 0; i < hl; i++) {
          lt += r.svarint();
          ts[i] = lt * tq;
        }
        const bhp = new Array<[number, number]>(hl);
        let lv = 1000;
        for (let i = 0; i < hl; i++) {
          lv += r.svarint();
          bhp[i] = [ts[i], lv];
        }
        arr[bi] = { guid, name, maxHp, hp: bhp };
      }
      return arr;
    };
    const bosses = readBossList();
    const adds = readBossList();
    const fRest = JSON.parse(r.str()) as Pick<FightData, 'ruleSpells' | 'zones' | 'cc' | 'gateways'>;

    fight = {
      players,
      sources,
      spells,
      hp,
      auras,
      stacks,
      events,
      bosses,
      done,
      healed,
      healIn,
      ...(adds.length ? { adds } : {}),
      ...fRest,
    };
  }

  const rest = JSON.parse(r.str()) as Partial<Pull>;
  return { ...rest, ...(tracks ? { tracks } : {}), ...(fight ? { fight } : {}) };
}

// ---------------------------------------------------------------- Pack de replays (WCK1)

/**
 * Empacota vários replays já comprimidos em Zstd num único blob (`WCK1`), reduzindo 20–30
 * gravações no Cloudflare KV para apenas 1.
 */
export function packReplays(items: { name: string; bytes: Uint8Array }[]): Uint8Array {
  const header = new BinWriter(Math.max(256, items.length * 40));
  writeMagic(header, MAGIC_PACK);
  header.u8(0); // flags reservados
  header.varint(items.length);
  let bodyLen = 0;
  for (const it of items) {
    header.str(it.name);
    header.varint(it.bytes.byteLength);
    bodyLen += it.bytes.byteLength;
  }
  const headBytes = header.finish();
  const out = new Uint8Array(headBytes.byteLength + bodyLen);
  out.set(headBytes, 0);
  let off = headBytes.byteLength;
  for (const it of items) {
    out.set(it.bytes, off);
    off += it.bytes.byteLength;
  }
  return out;
}

/**
 * Lê apenas o índice do pack `WCK1` e devolve views zero-copy para os bytes Zstd de cada pull.
 * Cada replay só é descomprimido quando o visitante abre aquele pull.
 */
export function indexReplayPack(buf: Uint8Array): Map<string, Uint8Array> {
  const r = new BinReader(buf);
  assertMagic(r, MAGIC_PACK);
  r.u8(); // flags
  const count = r.varint();
  const meta: [string, number][] = new Array(count);
  for (let i = 0; i < count; i++) meta[i] = [r.str(), r.varint()];
  const out = new Map<string, Uint8Array>();
  for (const [name, len] of meta) out.set(name, r.rawBytes(len));
  return out;
}

// ---------------------------------------------------------------- Report (WCR1)

const RECAP_KIND_TO_NUM: Record<RecapEntry['kind'], number> = { damage: 0, heal: 1, buff: 2, debuff: 3 };
const RECAP_NUM_TO_KIND: readonly RecapEntry['kind'][] = ['damage', 'heal', 'buff', 'debuff'];

type SlimSetup = { itemLevel: number; faction?: number; _i: number; _t: number; _s: number; _a?: [number, number, number][] };
type SlimRotation = Omit<RotationResult, 'keyPoints' | 'prioritySt' | 'priorityAoe' | 'sources' | 'buffs' | 'opener' | 'findings'> & {
  _keyPoints?: number;
  _prioritySt?: number;
  _priorityAoe?: number;
  _sources?: number;
  _bf?: number;
  opener: (Omit<NonNullable<RotationResult['opener']>, 'expected'> & { _exp?: number }) | null;
  findings: (Omit<RotationResult['findings'][number], 'title' | 'tip'> & { _ti?: number; _tp?: number })[];
};
type SlimPlayer = Omit<PlayerStats, 'setup' | 'rotation' | 'casts' | 'damageByTarget'> & {
  setup?: SlimSetup | null;
  rotation?: SlimRotation;
  _cs?: number;
  /** habilidades do guia da spec em `casts` (`SpellCasts.guide`) */
  _gd?: number[];
  _dt?: number;
};
type SlimDeath = Omit<Death, 'recap'> & { recap?: RecapEntry[]; _rc?: number };
type SlimMechanic = Omit<MechanicResult, 'tip'> & { _tp?: number };
type SlimPull = Omit<Pull, 'tracks' | 'players' | 'deaths' | 'mechanics'> & {
  _tr?: number;
  players: SlimPlayer[];
  deaths: SlimDeath[];
  mechanics: SlimMechanic[];
};
type SlimReport = Omit<LogReport, 'pulls'> & { pulls: SlimPull[] };

/** Codifica o relatório completo da noite no formato binário `WCR1` (antes da compressão Zstd). */
export function encodeReport(report: LogReport): Uint8Array {
  const w = new BinWriter(262144);
  writeMagic(w, MAGIC_REPORT);
  w.u8(0); // flags reservados

  const strPool: string[] = [];
  const strMap = new Map<string, number>();
  const internStr = (s: string | undefined | null): number => {
    const v = s ?? '';
    let i = strMap.get(v);
    if (i === undefined) {
      i = strPool.length;
      strPool.push(v);
      strMap.set(v, i);
    }
    return i;
  };

  const jsonPool: string[] = [];
  const jsonMap = new Map<string, number>();
  const internObj = (o: unknown): number => {
    const s = JSON.stringify(o, roundNumbers);
    let i = jsonMap.get(s);
    if (i === undefined) {
      i = jsonPool.length;
      jsonPool.push(s);
      jsonMap.set(s, i);
    }
    return i;
  };

  const binTracks: PullTracks[] = [];
  const binBuffs: BuffTrace[][] = [];
  const binCasts: SpellCasts[][] = [];
  const binDmgTargets: TargetDamage[][] = [];
  const binRecaps: RecapEntry[][] = [];

  const slim: SlimReport = {
    ...report,
    pulls: report.pulls.map((p): SlimPull => {
      const { tracks, players, deaths, mechanics, ...pRest } = p;
      const np: SlimPull = {
        ...pRest,
        ...(tracks ? { _tr: (binTracks.push(tracks), binTracks.length - 1) } : {}),
        players: (players ?? []).map((pl): SlimPlayer => {
          const { setup, rotation, casts, damageByTarget, ...plRest } = pl;
          const npl: SlimPlayer = { ...plRest };
          if (setup) {
            npl.setup = {
              itemLevel: setup.itemLevel,
              ...(setup.faction != null ? { faction: setup.faction } : {}),
              _i: internObj(setup.items),
              _t: internObj(setup.talents),
              _s: internObj(setup.stats),
              ...(setup.auras?.length ? { _a: setup.auras.map((a) => [a.spellId, a.name != null ? internStr(a.name) : -1, a.source != null ? internStr(a.source) : -1]) } : {}),
            };
          } else if (setup === null) {
            npl.setup = null;
          }
          if (rotation) {
            const { keyPoints, prioritySt, priorityAoe, sources, buffs, opener, findings, ...rRest } = rotation;
            const nrot: SlimRotation = {
              ...rRest,
              _keyPoints: internObj(keyPoints),
              _prioritySt: internObj(prioritySt),
              _priorityAoe: internObj(priorityAoe),
              _sources: internObj(sources),
              opener: opener
                ? (() => {
                    const { expected, ...oRest } = opener;
                    return { ...oRest, _exp: internObj(expected) };
                  })()
                : null,
              findings: findings.map((fn) => {
                const { title, tip, ...fRest } = fn;
                return { ...fRest, _ti: internObj(title), _tp: internObj(tip) };
              }),
              ...(buffs?.length ? { _bf: (binBuffs.push(buffs), binBuffs.length - 1) } : {}),
            };
            npl.rotation = nrot;
          }
          if (casts?.length) {
            npl._cs = binCasts.push(casts) - 1;
            const guide = casts.filter((c) => c.guide).map((c) => c.spellId);
            if (guide.length) npl._gd = guide;
          }
          if (damageByTarget?.length) {
            npl._dt = binDmgTargets.push(damageByTarget) - 1;
          }
          return npl;
        }),
        deaths: (deaths ?? []).map((d): SlimDeath => {
          const { recap, ...dRest } = d;
          if (!recap?.length || d.ignored) {
            return { ...dRest, recap: [] };
          }
          return { ...dRest, _rc: binRecaps.push(recap) - 1 };
        }),
        mechanics: (mechanics ?? []).map((m): SlimMechanic => {
          const { tip, ...mRest } = m;
          return { ...mRest, _tp: internObj(tip) };
        }),
      };
      return np;
    }),
  };

  // Internar strings usadas nas seções binárias antes de gravar o strPool
  for (const list of binBuffs) for (const b of list) internStr(b.name);
  for (const list of binCasts) for (const c of list) internStr(c.name);
  for (const list of binDmgTargets) for (const dt of list) internStr(dt.target);
  for (const list of binRecaps) {
    for (const e of list) {
      internStr(e.spellName);
      internStr(e.source);
      if (e.mechanic) internStr(e.mechanic);
    }
  }

  // Pools globais
  w.varint(strPool.length);
  for (const s of strPool) w.str(s);
  w.varint(jsonPool.length);
  for (const s of jsonPool) w.str(s);

  // 1. pull.tracks (RDP 0,25 yd)
  w.varint(binTracks.length);
  for (const tr of binTracks) writeTracks(w, tr, RDP_EPS_TENTHS);

  // 2. rotation.buffs (spans + drops em delta)
  w.varint(binBuffs.length);
  for (const list of binBuffs) {
    w.varint(list.length);
    for (const b of list) {
      w.varint(b.id);
      w.varint(internStr(b.name));
      w.varint(b.maxStacks || 0);
      w.varint(b.gains || 0);
      const spans = b.spans ?? [];
      w.varint(spans.length);
      let prev = 0;
      for (const [s] of spans) {
        w.svarint(s - prev);
        prev = s;
      }
      for (const [s, e] of spans) w.svarint(e - s);

      const drops = b.drops ?? [];
      w.varint(drops.length);
      prev = 0;
      for (const [t] of drops) {
        w.svarint(t - prev);
        prev = t;
      }
      for (const [, sp] of drops) w.varint(sp);
    }
  }

  // 3. player.casts (delta nos timestamps)
  w.varint(binCasts.length);
  for (const list of binCasts) {
    w.varint(list.length);
    for (const c of list) {
      w.varint(c.spellId);
      w.varint(internStr(c.name));
      w.varint(c.times.length);
      let prev = 0;
      for (const t of c.times) {
        w.svarint(t - prev);
        prev = t;
      }
    }
  }

  // 4. player.damageByTarget (esparso + amt10)
  w.varint(binDmgTargets.length);
  for (const list of binDmgTargets) {
    w.varint(list.length);
    for (const dt of list) {
      w.varint(internStr(dt.target));
      w.varint(dt.perSec.length);
      const nzIdx: number[] = [];
      const nzVal: number[] = [];
      for (let i = 0; i < dt.perSec.length; i++) {
        if (dt.perSec[i] !== 0) {
          nzIdx.push(i);
          nzVal.push(dt.perSec[i]);
        }
      }
      w.varint(nzIdx.length);
      let pi = 0;
      for (const i of nzIdx) {
        w.varint(i - pi);
        pi = i;
      }
      writeAmt10(w, nzVal);
    }
  }

  // 5. deaths.recap (colunar + amt10 + hpPct em passos de 0,5%)
  w.varint(binRecaps.length);
  for (const list of binRecaps) {
    w.varint(list.length);
    let pt = 0;
    for (const e of list) {
      w.svarint(e.t - pt);
      pt = e.t;
    }
    for (const e of list) w.u8(RECAP_KIND_TO_NUM[e.kind] ?? 0);
    for (const e of list) w.varint(e.spellId);
    for (const e of list) w.varint(internStr(e.spellName));
    for (const e of list) w.varint(internStr(e.source));
    writeAmt10(w, list.map((e) => e.amount));
    writeAmt10(w, list.map((e) => e.overkill));
    writeAmt10(w, list.map((e) => e.absorbed));
    for (const e of list) w.u8(e.hpPct == null ? 255 : Math.min(254, Math.max(0, Math.round(e.hpPct * 2))));
    for (const e of list) w.varint(e.mechanic ? internStr(e.mechanic) + 1 : 0);
  }

  // 6. esqueleto JSON arredondado
  w.str(JSON.stringify(slim, roundNumbers));
  return w.finish();
}

/** Reconstrói `LogReport` a partir do binário `WCR1` (já descomprimido do Zstd). */
export function decodeReport(buf: Uint8Array): LogReport {
  const r = new BinReader(buf);
  assertMagic(r, MAGIC_REPORT);
  r.u8(); // flags

  const strLen = r.varint();
  const strPool = new Array<string>(strLen);
  for (let i = 0; i < strLen; i++) strPool[i] = r.str();

  const jsonLen = r.varint();
  const jsonPool = new Array<unknown>(jsonLen);
  for (let i = 0; i < jsonLen; i++) jsonPool[i] = JSON.parse(r.str());

  const trLen = r.varint();
  const binTracks = new Array<PullTracks | undefined>(trLen);
  for (let i = 0; i < trLen; i++) binTracks[i] = readTracks(r);

  const bfLen = r.varint();
  const binBuffs = new Array<BuffTrace[]>(bfLen);
  for (let i = 0; i < bfLen; i++) {
    const n = r.varint();
    const list = new Array<BuffTrace>(n);
    for (let j = 0; j < n; j++) {
      const id = r.varint();
      const name = strPool[r.varint()];
      const maxStacks = r.varint();
      const gains = r.varint();
      const sl = r.varint();
      const starts = new Array<number>(sl);
      let prev = 0;
      for (let k = 0; k < sl; k++) {
        prev += r.svarint();
        starts[k] = prev;
      }
      const spans = new Array<[number, number]>(sl);
      for (let k = 0; k < sl; k++) spans[k] = [starts[k], starts[k] + r.svarint()];

      const dl = r.varint();
      const dropTs = new Array<number>(dl);
      prev = 0;
      for (let k = 0; k < dl; k++) {
        prev += r.svarint();
        dropTs[k] = prev;
      }
      const drops = new Array<[number, number]>(dl);
      for (let k = 0; k < dl; k++) drops[k] = [dropTs[k], r.varint()];
      list[j] = { id, name, maxStacks, gains, spans, drops };
    }
    binBuffs[i] = list;
  }

  const csLen = r.varint();
  const binCasts = new Array<SpellCasts[]>(csLen);
  for (let i = 0; i < csLen; i++) {
    const n = r.varint();
    const list = new Array<SpellCasts>(n);
    for (let j = 0; j < n; j++) {
      const spellId = r.varint();
      const name = strPool[r.varint()];
      const tl = r.varint();
      const times = new Array<number>(tl);
      let prev = 0;
      for (let k = 0; k < tl; k++) {
        prev += r.svarint();
        times[k] = prev;
      }
      list[j] = { spellId, name, times };
    }
    binCasts[i] = list;
  }

  const dtLen = r.varint();
  const binDmgTargets = new Array<TargetDamage[]>(dtLen);
  for (let i = 0; i < dtLen; i++) {
    const n = r.varint();
    const list = new Array<TargetDamage>(n);
    for (let j = 0; j < n; j++) {
      const target = strPool[r.varint()];
      const fullLen = r.varint();
      const nzLen = r.varint();
      const idxs = new Array<number>(nzLen);
      let pi = 0;
      for (let k = 0; k < nzLen; k++) {
        pi += r.varint();
        idxs[k] = pi;
      }
      const vals = readAmt10(r, nzLen);
      const perSec = new Array<number>(fullLen).fill(0);
      for (let k = 0; k < nzLen; k++) perSec[idxs[k]] = vals[k];
      list[j] = { target, perSec };
    }
    binDmgTargets[i] = list;
  }

  const rcLen = r.varint();
  const binRecaps = new Array<RecapEntry[]>(rcLen);
  for (let i = 0; i < rcLen; i++) {
    const n = r.varint();
    const ts = new Array<number>(n);
    const ks = new Uint8Array(n);
    const sids = new Uint32Array(n);
    const snames = new Array<string>(n);
    const srcs = new Array<string>(n);
    let pt = 0;
    for (let k = 0; k < n; k++) {
      pt += r.svarint();
      ts[k] = pt;
    }
    for (let k = 0; k < n; k++) ks[k] = r.u8();
    for (let k = 0; k < n; k++) sids[k] = r.varint();
    for (let k = 0; k < n; k++) snames[k] = strPool[r.varint()];
    for (let k = 0; k < n; k++) srcs[k] = strPool[r.varint()];
    const amts = readAmt10(r, n);
    const ovs = readAmt10(r, n);
    const abss = readAmt10(r, n);
    const hps = new Array<number | null>(n);
    for (let k = 0; k < n; k++) {
      const b = r.u8();
      hps[k] = b === 255 ? null : b / 2;
    }
    const list = new Array<RecapEntry>(n);
    for (let k = 0; k < n; k++) {
      const m = r.varint();
      list[k] = {
        t: ts[k],
        kind: RECAP_NUM_TO_KIND[ks[k]] ?? 'damage',
        spellId: sids[k],
        spellName: snames[k],
        source: srcs[k],
        amount: amts[k],
        overkill: ovs[k],
        absorbed: abss[k],
        hpPct: hps[k],
        ...(m > 0 ? { mechanic: strPool[m - 1] } : {}),
      };
    }
    binRecaps[i] = list;
  }

  const slim = JSON.parse(r.str()) as SlimReport;
  return {
    ...slim,
    pulls: slim.pulls.map((p): Pull => {
      const { _tr, players, deaths, mechanics, ...pRest } = p;
      const tracks = _tr !== undefined ? binTracks[_tr] : undefined;
      return {
        ...pRest,
        ...(tracks ? { tracks } : {}),
        players: (players ?? []).map((pl): PlayerStats => {
          const { setup, rotation, _cs, _gd, _dt, ...plRest } = pl;
          const out: PlayerStats = { ...plRest };
          if (setup) {
            const restored: Setup = {
              itemLevel: setup.itemLevel,
              ...(setup.faction != null ? { faction: setup.faction } : {}),
              items: jsonPool[setup._i] as Setup['items'],
              talents: jsonPool[setup._t] as Setup['talents'],
              stats: jsonPool[setup._s] as Setup['stats'],
              ...(setup._a
                ? {
                    auras: setup._a.map(([spellId, ni, si]) => ({
                      spellId,
                      ...(ni >= 0 ? { name: strPool[ni] } : {}),
                      ...(si >= 0 ? { source: strPool[si] } : {}),
                    })),
                  }
                : {}),
            };
            out.setup = restored;
          } else if (setup === null) {
            out.setup = null;
          }
          if (rotation) {
            const { _keyPoints, _prioritySt, _priorityAoe, _sources, _bf, opener, findings, ...rRest } = rotation;
            out.rotation = {
              ...rRest,
              keyPoints: (_keyPoints !== undefined ? jsonPool[_keyPoints] : []) as RotationResult['keyPoints'],
              prioritySt: (_prioritySt !== undefined ? jsonPool[_prioritySt] : []) as RotationResult['prioritySt'],
              priorityAoe: (_priorityAoe !== undefined ? jsonPool[_priorityAoe] : []) as RotationResult['priorityAoe'],
              sources: (_sources !== undefined ? jsonPool[_sources] : []) as RotationResult['sources'],
              opener: opener
                ? (() => {
                    const { _exp, ...oRest } = opener;
                    return { ...oRest, expected: (_exp !== undefined ? jsonPool[_exp] : []) as NonNullable<RotationResult['opener']>['expected'] };
                  })()
                : null,
              findings: findings.map((fn) => {
                const { _ti, _tp, ...fRest } = fn;
                return {
                  ...fRest,
                  title: (_ti !== undefined ? jsonPool[_ti] : '') as RotationResult['findings'][number]['title'],
                  tip: (_tp !== undefined ? jsonPool[_tp] : '') as RotationResult['findings'][number]['tip'],
                };
              }),
              ...(_bf !== undefined ? { buffs: binBuffs[_bf] } : {}),
            };
          }
          if (_cs !== undefined) out.casts = _gd ? binCasts[_cs].map((c) => (_gd.includes(c.spellId) ? { ...c, guide: true } : c)) : binCasts[_cs];
          if (_dt !== undefined) out.damageByTarget = binDmgTargets[_dt];
          return out;
        }),
        deaths: (deaths ?? []).map((d): Death => {
          const { _rc, recap, ...dRest } = d;
          return { ...dRest, recap: _rc !== undefined ? binRecaps[_rc] : (recap ?? []) };
        }),
        mechanics: (mechanics ?? []).map((m): MechanicResult => {
          const { _tp, ...mRest } = m;
          return { ...mRest, tip: (_tp !== undefined ? jsonPool[_tp] : '') as MechanicResult['tip'] };
        }),
      };
    }),
  };
}
