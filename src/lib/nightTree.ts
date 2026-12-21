// Barra lateral: as noites do histórico que estão expandidas sem serem a aberta mostram os pulls lidos
// à parte. Regra pura do que falta ler, usada pela Sidebar.

import type { Pull } from '../types';

/** Pulls de cada noite por id, com a versão (`savedAt`) de que vieram. */
export type LoadedNights = Map<string, { savedAt: number; pulls: Pull[] | 'loading' | 'error' }>;

/** Expandidas, fora a aberta, sem os pulls (ou com os de uma versão anterior da noite). */
export function nightsToLoad<T extends { id: string; savedAt: number }>(history: readonly T[], expanded: ReadonlySet<string>, loaded: LoadedNights, isOpen: (e: T) => boolean): T[] {
  return history.filter((e) => expanded.has(e.id) && !isOpen(e) && loaded.get(e.id)?.savedAt !== e.savedAt);
}
