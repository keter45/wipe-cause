// A mesma raide em várias noites publicadas (docs/designs/raid-turn.md, entrega A): quando duas
// linhas são partes da mesma noite, quando uma cobre a outra e quando há conflito. Só contas: quem
// grava é o api.ts.

import { samePullStart } from '../../src/lib/samePull';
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

const split = (key: string) => {
  const i = key.lastIndexOf(':');
  return { boss: key.slice(0, i), at: Number(key.slice(i + 1)) };
};
const samePull = (a: string, b: string) => {
  const x = split(a);
  const y = split(b);
  return x.boss === y.boss && samePullStart(x.at, y.at);
};

/** Os pulls de `keys` que também estão em `other`. */
export const shared = (keys: string[], other: string[]) => keys.filter((k) => other.some((o) => samePull(k, o)));

const span = (keys: string[]) => {
  const at = keys.map((k) => split(k).at);
  return [Math.min(...at), Math.max(...at)] as const;
};

/** Pelo menos metade do menor grupo em comum. */
export function sameGroup(a: string[], b: string[]) {
  const small = a.length <= b.length ? a : b;
  const big = new Set(small === a ? b : a);
  return small.length > 0 && small.filter((x) => big.has(x)).length * 2 >= small.length;
}

export const metaOf = (n: NightRow) => JSON.parse(n.entry) as NightMeta;
export const runOf = (n: NightRow) => metaOf(n).run ?? n.night_id;

/** O mesmo grupo com os pulls próximos no tempo; sem esses dados (versões antigas), o dia e um boss em comum. */
function sameRaid(e: NightMeta, b: NightKey) {
  if (e.pullKeys?.length && b.pullKeys?.length && e.roster?.length && b.roster?.length) {
    const [a0, a1] = span(e.pullKeys);
    const [b0, b1] = span(b.pullKeys);
    return sameGroup(e.roster, b.roster) && b0 - a1 < RAID_GAP_MS && a0 - b1 < RAID_GAP_MS;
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
  let published: string[] = [];
  for (const n of nights) {
    const mine = n.publisher_id === user;
    if (n.night_id === b.night) {
      if (mine) published = metaOf(n).pullKeys ?? [];
      else out.conflicts.push(n);
      continue;
    }
    const e = metaOf(n);
    if (!sameRaid(e, b)) continue;
    const both = e.pullKeys?.length && b.pullKeys?.length ? shared(e.pullKeys, b.pullKeys).length : null;
    if (mine) {
      // sem os pulls dos dois lados não dá para saber se a nova tem tudo: só sai a que começou no mesmo
      // pull. Contar um pull a mais é melhor que apagar replays
      const start = b.pullKeys?.length ? span(b.pullKeys)[0] : b.startMs;
      const covers = both != null ? both === e.pullKeys!.length : !!e.raidStartMs && !!start && samePullStart(e.raidStartMs, start);
      (covers ? out.drop : out.parts).push(n);
    } else (both === 0 || (auto && both != null) ? out.parts : out.conflicts).push(n);
  }
  const kept = out.parts.flatMap((n) => metaOf(n).pullKeys ?? []);
  out.covered = shared(b.pullKeys ?? [], kept);
  if (b.pullKeys?.length) out.behind = shared(published, [...b.pullKeys, ...kept]).length < published.length;
  return out;
}
