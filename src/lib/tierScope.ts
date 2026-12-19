// Tier do escopo (docs/designs/raid-tiers.md): o tier que a Evolução, o Tier e os chips de boss da Nova
// análise mostram. "auto" (padrão) = o tier da noite salva mais recente que não é PTR; senão, o id do
// tier escolhido no seletor da lateral. Fica salvo e vai para o link de visualização (SHARED_KEYS).

import { useSyncExternalStore } from 'react';
import type { HistoryEntry } from './api';
import { KEYS, ls } from './storage';
import { TIERS, isPtr, latestTier, tierById, tierEncounters, tierOf, tierStatus, type Tier } from './raids';
import { messagesOf } from '../i18n';
import { tierScopeMsg } from './tierScope.i18n';

export { tierScopeMsg };

export type TierPref = 'auto' | string;

const listeners = new Set<() => void>();
const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => listeners.delete(f);
};

/** A escolha salva; 'auto' se não há ou se o tier saiu do registro. */
export const readTierPref = (): TierPref => {
  const v = ls.get(KEYS.tier);
  return v && tierById(v) ? v : 'auto';
};

export function setTierPref(pref: TierPref) {
  ls.set(KEYS.tier, pref === 'auto' ? null : pref);
  listeners.forEach((f) => f());
}

/** Lê a cada render: no link de visualização a escolha chega de quem compartilha. */
export const useTierPref = (): TierPref => useSyncExternalStore(subscribe, readTierPref, readTierPref);

/** Noite do histórico de PTR: o boss do título é de uma raide que ainda não tinha saído. */
export const isPtrEntry = (e: Pick<HistoryEntry, 'encounterId' | 'raidStartMs'>): boolean => isPtr(e.encounterId, e.raidStartMs);

/** Tier de uma noite salva (pelo boss do título); null em análise antiga sem `encounterId`. */
export const entryTier = (e: Pick<HistoryEntry, 'encounterId'>): Tier | null => tierOf(e.encounterId);

/** O tier automático: o da noite salva mais recente fora do PTR; sem nenhuma, o último lançado. */
export function autoTier(history: Pick<HistoryEntry, 'encounterId' | 'raidStartMs' | 'savedAt'>[], now = Date.now()): Tier {
  const when = (e: { raidStartMs: number | null; savedAt: number }) => e.raidStartMs ?? e.savedAt;
  const latest = [...history]
    .filter((e) => entryTier(e) && !isPtrEntry(e))
    .sort((a, b) => when(b) - when(a))[0];
  return (latest && entryTier(latest)) || latestTier(now);
}

export const resolveTier = (pref: TierPref, history: Pick<HistoryEntry, 'encounterId' | 'raidStartMs' | 'savedAt'>[], now = Date.now()): Tier =>
  (pref !== 'auto' && tierById(pref)) || autoTier(history, now);

/** O tier do escopo, já resolvido. */
export function useTier(history: Pick<HistoryEntry, 'encounterId' | 'raidStartMs' | 'savedAt'>[]): Tier {
  return resolveTier(useTierPref(), history);
}

/**
 * As noites só com os pulls do tier; depois do lançamento, sem os pulls de PTR (com o tier ainda em PTR,
 * os testes são tudo o que há e ficam). Noite que fica sem pull sai. Boss fora do registro não entra em
 * tier nenhum.
 */
export function scopeNights<N extends { pulls: { encounterId: number; startMs: number }[] }>(nights: N[], tier: Tier, now = Date.now()): N[] {
  const ids = new Set(tierEncounters(tier));
  const keepPtr = tierStatus(tier, now) === 'ptr';
  return nights
    .map((n) => {
      const pulls = n.pulls.filter((p) => ids.has(p.encounterId) && (keepPtr || !isPtr(p.encounterId, p.startMs)));
      return pulls.length === n.pulls.length ? n : { ...n, pulls };
    })
    .filter((n) => n.pulls.length > 0);
}


/** "Midnight · Temporada 3" no idioma atual. */
export const tierLabel = (tier: Tier): string => messagesOf(tierScopeMsg).label(tier.expansion, tier.season);

export { TIERS };
