// A noite em partes (docs/designs/raid-turn.md, entrega A): a mesma raide pode chegar ao site em mais de
// um envio, porque o WoW reabriu e começou outro log ou porque outra pessoa continuou. Aqui ficam as
// contas dos dois lados: o que o app diz de cada noite ao publicar, e a junção que quem vê recebe como
// uma noite só. Duas partes nunca têm o mesmo pull: o app corta os que já estão no site.

import type { LogReport, Pull } from '../types';
import type { HistoryEntry } from './api';
import { reachedPhase } from './phases';
import { samePullStart } from './samePull';
import { lowestBossHp } from './verdict';

/** O que vai com a noite para o servidor achar as partes dela. */
export interface PartKeys {
  /** um por pull de raide: `encontro:dificuldade:início` (ms) */
  pullKeys: string[];
  /** hashes curtos dos nomes do grupo */
  roster: string[];
}

/** O que fica na entrada da noite no site, para o título e o melhor try da noite juntada. */
export interface PartInfo {
  /** "3421:16" → "Ula'tek Mythic" */
  bossNames?: Record<string, string>;
  /** quantas fases o melhor try passou */
  bestStep?: number;
}

/** Uma parte como a lista do site traz. */
export interface ListedPart extends HistoryEntry, PartInfo {
  run?: string;
  pullKeys?: string[];
  publishedBy: string;
  publishedAt: number;
  packed?: boolean;
}

/** A noite na lista de quem vê. */
export interface ListedNight extends HistoryEntry {
  publishedBy: string;
  publishedAt: number;
}

const raidPulls = (r: LogReport) => r.pulls.filter((p) => !p.dungeon);
const bossOf = (p: Pull) => `${p.encounterId}:${p.difficultyId}`;
export const pullKeyOf = (p: Pull) => `${bossOf(p)}:${p.startMs}`;

/** O começo do nome, sem o reino: o log e o Warcraft Logs escrevem o reino de jeitos diferentes. */
async function nameHash(name: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(name.split('-')[0].toLowerCase()));
  return [...new Uint8Array(bytes, 0, 4)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function partKeys(r: LogReport): Promise<PartKeys> {
  const pulls = raidPulls(r);
  const names = [...new Set(pulls.flatMap((p) => p.players.map((x) => x.name)))].slice(0, 80);
  return { pullKeys: pulls.map(pullKeyOf).slice(0, 300), roster: [...new Set(await Promise.all(names.map(nameHash)))] };
}

const samePull = (p: Pull, key: string) => {
  const i = key.lastIndexOf(':');
  return bossOf(p) === key.slice(0, i) && samePullStart(p.startMs, Number(key.slice(i + 1)));
};

/** A análise sem os pulls que já estão no site (de outra parte da mesma raide). */
export const withoutPulls = (r: LogReport, covered: string[]): LogReport =>
  covered.length ? { ...r, pulls: r.pulls.filter((p) => p.dungeon || !covered.some((k) => samePull(p, k))) } : r;

export const hasRaid = (r: LogReport) => raidPulls(r).length > 0;

type Best = { bestHp: number | null; bestPhase?: string | null; bestStep?: number };
/** Mais longe na luta: passou de mais fases; na mesma, menos vida. */
const further = (a: Best, b: Best) => (a.bestStep ?? 0) - (b.bestStep ?? 0) || (b.bestHp ?? 101) - (a.bestHp ?? 101);

export function partInfo(r: LogReport): PartInfo {
  const bossNames = Object.fromEntries(raidPulls(r).map((p) => [bossOf(p), `${p.encounterName} ${p.difficultyName}`]));
  return { bossNames, bestStep: bestOf(r)?.bestStep ?? 0 };
}

function bestOf(r: LogReport): Best | null {
  const tries = r.pulls
    .filter((p) => !p.success)
    .map((p): Best => {
      const phase = reachedPhase(p);
      return { bestHp: lowestBossHp(p), bestPhase: phase?.short ?? null, bestStep: phase?.index ?? 0 };
    })
    .filter((b) => b.bestHp != null);
  return tries.sort((a, b) => further(b, a))[0] ?? null;
}

/** "02/12 · Ula'tek Mythic +1": a data do título da primeira parte e o boss com mais pulls, como no app. */
function titleOf(date: string, keys: string[], names: Record<string, string>): string | null {
  const count = new Map<string, number>();
  for (const k of keys) {
    const name = names[k.slice(0, k.lastIndexOf(':'))];
    if (name) count.set(name, (count.get(name) ?? 0) + 1);
  }
  const ranked = [...count].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  return ranked.length ? `${date} · ${ranked[0][0]}${ranked.length > 1 ? ` +${ranked.length - 1}` : ''}` : null;
}
const dateOf = (title: string) => title.split(' · ')[0];

function mainEncounter(keys: string[]): number | null {
  const count = new Map<number, number>();
  for (const k of keys) count.set(Number(k.split(':')[0]), (count.get(Number(k.split(':')[0])) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? null;
}

/** A entrada do histórico para uma análise que perdeu os pulls já publicados. */
export function partEntry(e: HistoryEntry, r: LogReport): HistoryEntry {
  const keys = raidPulls(r).map(pullKeyOf);
  const best = bestOf(r);
  return {
    ...e,
    title: titleOf(dateOf(e.title), keys, partInfo(r).bossNames ?? {}) ?? e.title,
    encounterId: mainEncounter(keys) ?? e.encounterId,
    raidStartMs: r.pulls[0]?.startMs ?? e.raidStartMs,
    pulls: r.pulls.length,
    kills: r.pulls.filter((p) => p.success).length,
    bestHp: best?.bestHp ?? null,
    bestPhase: best?.bestPhase ?? null,
  };
}

const byStart = (a: ListedPart, b: ListedPart) => (a.raidStartMs ?? a.savedAt) - (b.raidStartMs ?? b.savedAt);

/** As partes de cada raide, a primeira parte antes; a ordem das raides é a da lista. */
export function groupParts(list: ListedPart[]): Map<string, ListedPart[]> {
  const runs = new Map<string, ListedPart[]>();
  for (const n of list) {
    const run = n.run ?? n.id;
    runs.set(run, [...(runs.get(run) ?? []), n]);
  }
  for (const [run, parts] of runs) runs.set(run, [...parts].sort(byStart));
  return runs;
}

/** As partes de uma raide como uma noite só. `parts` vem na ordem do `groupParts`. */
export function mergeEntries(run: string, parts: ListedPart[]): ListedNight {
  const [first] = parts;
  const { run: _r, pullKeys: _k, bossNames: _n, bestStep: _s, packed: _p, ...entry } = first;
  const ids = parts.map((p) => p.id);
  if (parts.length === 1) return { ...entry, id: run, parts: ids };
  const keys = parts.flatMap((p) => p.pullKeys ?? []);
  const best = [...parts].filter((p) => p.bestHp != null).sort((a, b) => further(b, a))[0];
  const sum = (of: 'pulls' | 'kills' | 'size') => parts.reduce((s, p) => s + p[of], 0);
  // uma parte de versão antiga não diz os pulls: fica o título da primeira
  const complete = parts.every((p) => p.pullKeys?.length && p.bossNames);
  return {
    ...entry,
    id: run,
    parts: ids,
    title: (complete && titleOf(dateOf(first.title), keys, Object.assign({}, ...parts.map((p) => p.bossNames)))) || first.title,
    encounterId: complete ? mainEncounter(keys) : first.encounterId,
    pulls: sum('pulls'),
    kills: sum('kills'),
    size: sum('size'),
    bestHp: best?.bestHp ?? null,
    bestPhase: best?.bestPhase ?? null,
    savedAt: Math.max(...parts.map((p) => p.savedAt)),
    publishedAt: Math.max(...parts.map((p) => p.publishedAt)),
    publishedBy: [...new Set(parts.map((p) => p.publishedBy))].join(', '),
  };
}

/**
 * As análises das partes numa só, com os pulls por horário e a numeração refeita por boss, como o
 * `merge_pulls` do núcleo. O "pull do Warcraft Logs" segue o da própria parte, depois das de antes.
 */
export function mergeReports(reports: LogReport[]): LogReport {
  const [first] = reports;
  if (reports.length === 1) return first;
  const pulls: Pull[] = [];
  const seen = new Map<string, number>();
  const offsets = new Map<string, number>();
  const all = reports.flatMap((r, part) => r.pulls.map((p) => ({ p, part }))).sort((a, b) => a.p.startMs - b.p.startMs);
  const lastAll = new Map<string, number>();
  for (const { p, part } of all) {
    const boss = bossOf(p);
    // de partes antigas (sem o corte), o mesmo pull pode vir duas vezes: fica o primeiro
    if (pulls.some((x) => bossOf(x) === boss && samePullStart(x.startMs, p.startMs))) continue;
    const n = (seen.get(boss) ?? 0) + 1;
    seen.set(boss, n);
    const at = `${part}:${boss}`;
    if (!offsets.has(at)) offsets.set(at, p.pullNumberAll > (lastAll.get(boss) ?? 0) ? 0 : (lastAll.get(boss) ?? 0));
    const pullNumberAll = p.pullNumberAll + offsets.get(at)!;
    lastAll.set(boss, Math.max(lastAll.get(boss) ?? 0, pullNumberAll));
    pulls.push({ ...p, id: pulls.length, pullNumber: n, pullNumberAll });
  }
  return {
    ...first,
    pulls,
    lines: reports.reduce((s, r) => s + r.lines, 0),
    ignoredShortPulls: reports.reduce((s, r) => s + r.ignoredShortPulls, 0),
    ruleErrors: [...new Set(reports.flatMap((r) => r.ruleErrors))],
  };
}

/** A noite de um link: pelo id dela ou pelo de qualquer parte. */
export const isNight = (e: HistoryEntry, id: string | null | undefined) => !!id && (e.id === id || !!e.parts?.includes(id));

/** Quantas raides há na lista do site, sem contar cada parte. */
export const countRuns = (nights: { id: string; run?: string }[]) => new Set(nights.map((n) => n.run ?? n.id)).size;
