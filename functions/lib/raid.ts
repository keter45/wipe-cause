// A mesma raide em várias noites publicadas (docs/designs/raid-turn.md, entrega A): quando duas
// linhas são partes da mesma noite, quando uma cobre a outra e quando há conflito. Só contas: quem
// grava é o api.ts.

import { SAME_PULL_MS, samePullStart } from '../../src/lib/samePull';
import type { NightRow } from './stores';

/** O que o app diz de uma noite no `begin` e no `commit`. */
export interface NightKey {
  night: string;
  /** dia da raide (`AAAA-MM-DD`) e bosses (`encontro:dificuldade`): a regra das versões antigas */
  raidDay?: string;
  bosses?: string[];
  /** um por pull: `encontro:dificuldade:início` (ms) */
  pullKeys?: string[];
  /** hashes curtos dos nomes do grupo: duas raides da guilda ao mesmo tempo não se misturam */
  roster?: string[];
  /** a noite de outra pessoa que esta substitui (a escolha do conflito) */
  replace?: string;
  /** começo da noite, quando o app não manda `pullKeys` (versões antigas) */
  startMs?: number | null;
}

/** O que fica no `entry` de cada noite publicada, além da entrada do histórico. */
export interface NightMeta {
  raidDay?: string | null;
  bosses?: string[];
  pullKeys?: string[];
  roster?: string[];
  /** a raide de que esta noite é uma parte (o id da primeira) */
  run?: string;
  raidStartMs?: number | null;
  packed?: boolean;
  pulls?: number | null;
  kills?: number | null;
  bestHp?: number | null;
  bestPhase?: string | null;
}

/** Partes da mesma raide: o log novo começa no máximo isto depois do fim (ou antes do começo) do outro. */
export const RAID_GAP_MS = 6 * 3_600_000;

type PullIndex = Map<string, Map<number, number[]>>;

const split = (key: string) => {
  const i = key.lastIndexOf(':');
  return { boss: key.slice(0, i), at: Number(key.slice(i + 1)) };
};

/** Índice por boss e janela de `SAME_PULL_MS` para comparar pulls em O(|a| + |b|) sem perder exatidão. */
function buildPullIndex(keys: readonly string[]): PullIndex {
  const index: PullIndex = new Map();
  let bucketSets: WeakMap<number[], Set<number>> | null = null;
  for (const k of keys) {
    const { boss, at } = split(k);
    if (!Number.isFinite(at)) continue;
    const bucket = Math.floor(at / SAME_PULL_MS);
    let byBucket = index.get(boss);
    if (!byBucket) {
      byBucket = new Map();
      index.set(boss, byBucket);
    }
    let list = byBucket.get(bucket);
    if (!list) {
      byBucket.set(bucket, [at]);
      continue;
    }
    if (list[list.length - 1] === at) continue;
    let seen = bucketSets?.get(list);
    if (seen) {
      if (seen.has(at)) continue;
      seen.add(at);
      list.push(at);
    } else if (list.length < 8) {
      if (!list.includes(at)) list.push(at);
    } else {
      if (!bucketSets) bucketSets = new WeakMap();
      seen = new Set(list);
      bucketSets.set(list, seen);
      if (!seen.has(at)) {
        seen.add(at);
        list.push(at);
      }
    }
  }
  return index;
}

function hasPull(index: PullIndex, boss: string, at: number): boolean {
  if (!Number.isFinite(at)) return false;
  const byBucket = index.get(boss);
  if (!byBucket) return false;
  const bucket = Math.floor(at / SAME_PULL_MS);
  for (let d = -1; d <= 1; d++) {
    const list = byBucket.get(bucket + d);
    if (list) {
      for (let i = 0; i < list.length; i++) {
        if (samePullStart(list[i], at)) return true;
      }
    }
  }
  return false;
}

function countShared(keys: readonly string[], index: PullIndex): number {
  let count = 0;
  for (const k of keys) {
    const { boss, at } = split(k);
    if (hasPull(index, boss, at)) count++;
  }
  return count;
}

function filterShared(keys: readonly string[], index: PullIndex): string[] {
  const out: string[] = [];
  for (const k of keys) {
    const { boss, at } = split(k);
    if (hasPull(index, boss, at)) out.push(k);
  }
  return out;
}

/** Os pulls de `keys` que também estão em `other`. */
export const shared = (keys: string[], other: string[]) => {
  if (!keys.length || !other.length) return [];
  return filterShared(keys, buildPullIndex(other));
};

const span = (keys: string[]): readonly [number, number] => {
  let min = Infinity;
  let max = -Infinity;
  for (const k of keys) {
    const at = Number(k.slice(k.lastIndexOf(':') + 1));
    if (Number.isNaN(at)) return [NaN, NaN];
    if (at < min) min = at;
    if (at > max) max = at;
  }
  return [min, max];
};

/** Pelo menos metade do menor grupo em comum. */
export function sameGroup(a: string[], b: string[]) {
  const small = a.length <= b.length ? a : b;
  const big = new Set(small === a ? b : a);
  return small.length > 0 && small.filter((x) => big.has(x)).length * 2 >= small.length;
}

function sameGroupWithSet(a: string[], b: string[], bSet: Set<string>) {
  if (!a.length || !b.length) return false;
  if (a.length <= b.length) {
    let hit = 0;
    for (const x of a) if (bSet.has(x)) hit++;
    return hit * 2 >= a.length;
  }
  const aSet = new Set(a);
  let hit = 0;
  for (const x of b) if (aSet.has(x)) hit++;
  return hit * 2 >= b.length;
}

export const metaOf = (n: NightRow) => JSON.parse(n.entry) as NightMeta;
export const runOf = (n: NightRow) => metaOf(n).run ?? n.night_id;

/** O mesmo grupo com os pulls próximos no tempo; sem esses dados (versões antigas), o dia e um boss em comum. */
function sameRaid(e: NightMeta, b: NightKey, bSpan: readonly [number, number] | null, bRosterSet: Set<string> | null) {
  if (e.pullKeys?.length && bSpan && e.roster?.length && bRosterSet) {
    const [a0, a1] = span(e.pullKeys);
    if (!(bSpan[0] - a1 < RAID_GAP_MS && a0 - bSpan[1] < RAID_GAP_MS)) return false;
    return sameGroupWithSet(e.roster, b.roster!, bRosterSet);
  }
  return !!b.raidDay && e.raidDay === b.raidDay && !!e.bosses?.some((x) => b.bosses?.includes(x));
}

export interface Relation {
  /** de outra pessoa, com pull repetido (ou o mesmo id): só com a escolha de substituir */
  conflicts: NightRow[];
  /** da mesma pessoa, e a nova tem tudo: saem */
  drop: NightRow[];
  /** outras partes da mesma raide: ficam */
  parts: NightRow[];
  /** pulls desta noite que já estão nas partes que ficam: o app não manda de novo */
  covered: string[];
  /** esta noite já está no site com mais pulls (outro PC da mesma conta, com a análise mais nova) */
  behind: boolean;
}

/**
 * A noite que chega diante das que a guilda já tem. `auto`: o ao vivo de quem tem a vez (entrega B), que
 * manda só o que o site não tem, em vez de perguntar.
 */
export function relate(nights: NightRow[], user: number, b: NightKey, auto = false): Relation {
  const out: Relation = { conflicts: [], drop: [], parts: [], covered: [], behind: false };
  const bKeys = b.pullKeys ?? [];
  const hasBKeys = bKeys.length > 0;
  const bIndex = hasBKeys ? buildPullIndex(bKeys) : null;
  const bSpan = hasBKeys ? span(bKeys) : null;
  const bRosterSet = b.roster?.length ? new Set(b.roster) : null;
  const kept: string[] = [];
  let published: string[] = [];
  for (const n of nights) {
    const mine = n.publisher_id === user;
    if (n.night_id === b.night) {
      if (mine) published = metaOf(n).pullKeys ?? [];
      else out.conflicts.push(n);
      continue;
    }
    const e = metaOf(n);
    if (!sameRaid(e, b, bSpan, bRosterSet)) continue;
    const both = e.pullKeys?.length && bIndex ? countShared(e.pullKeys, bIndex) : null;
    if (mine) {
      // sem os pulls dos dois lados não dá para saber se a nova tem tudo: só sai a que começou no mesmo
      // pull. Contar um pull a mais é melhor que apagar replays
      const start = bSpan ? bSpan[0] : b.startMs;
      const covers = both != null ? both === e.pullKeys!.length : !!e.raidStartMs && !!start && samePullStart(e.raidStartMs, start);
      if (covers) {
        out.drop.push(n);
      } else {
        out.parts.push(n);
        if (e.pullKeys?.length) for (const k of e.pullKeys) kept.push(k);
      }
    } else if (both === 0 || (auto && both != null)) {
      out.parts.push(n);
      if (e.pullKeys?.length) for (const k of e.pullKeys) kept.push(k);
    } else {
      out.conflicts.push(n);
    }
  }
  const keptIndex = kept.length ? buildPullIndex(kept) : null;
  if (hasBKeys) {
    out.covered = keptIndex ? filterShared(bKeys, keptIndex) : [];
    if (published.length) {
      let coveredPub = 0;
      for (const k of published) {
        const { boss, at } = split(k);
        if ((bIndex && hasPull(bIndex, boss, at)) || (keptIndex && hasPull(keptIndex, boss, at))) coveredPub++;
      }
      out.behind = coveredPub < published.length;
    }
  }
  return out;
}
