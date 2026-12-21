// Quem está acompanhando o ao vivo vai sozinho para o pull novo; quem está lendo outra coisa fica onde
// está e só recebe o aviso. Regras puras, usadas pelo App (ao vivo e link de visualização).

import type { Pull } from '../types';
import { raidOnly } from './content';

/** Igual ao `sameLog` do api.ts (sem trazer o backend para cá). */
const norm = (p: string) => p.replace(/\//g, '\\').toLowerCase();
const same = (a: string | null | undefined, b: string | null | undefined) => a != null && b != null && norm(a) === norm(b);

/** O pull novo do ao vivo abre sozinho? */
export function followsLive(v: {
  page: string;
  /** noite aberta (arquivo), se houver */
  open: string | null;
  /** arquivo da análise que chegou */
  live: string;
  /** arquivo da análise anterior do ao vivo (o log novo da mesma noite continua a acompanhar) */
  lastLive: string | null;
  /** no resumo da noite ou no último pull dela */
  atEnd: boolean;
}): boolean {
  if (v.page !== 'analysis' && v.page !== 'browse' && v.page !== 'home') return false;
  if (v.open == null || v.page === 'browse') return true;
  return (same(v.open, v.live) || same(v.open, v.lastLive)) && v.atEnd;
}

interface Night {
  raidStartMs: number | null;
  savedAt: number;
  /** falso = só masmorras (M+); entradas antigas não têm */
  raid?: boolean;
}

/** A última raide: a que começou por último, não a que foi salva por último (reanalisar uma antiga não a traz de volta). */
export function latestRaid<T extends Night>(history: readonly T[]): T | null {
  const raids = history.filter((e) => e.raid !== false);
  const at = (e: Night) => e.raidStartMs ?? e.savedAt;
  return (raids.length ? raids : history).reduce<T | null>((best, e) => (!best || at(e) > at(best) || (at(e) === at(best) && e.savedAt > best.savedAt) ? e : best), null);
}

/** Os pulls do Início, em ordem: só raide (a não ser que a noite não tenha). */
export function homePulls(all: readonly Pull[]): Pull[] {
  const raid = raidOnly(all as Pull[]);
  return (raid.length ? raid : [...all]).slice().sort((a, b) => a.startMs - b.startMs);
}

/** O pull a guardar para o Início: null = acompanhar o último. */
export function homeTarget(all: readonly Pull[], id: number | null): number | null {
  const pulls = homePulls(all);
  return id == null || id === pulls[pulls.length - 1]?.id || !pulls.some((p) => p.id === id) ? null : id;
}
