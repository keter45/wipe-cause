// Tiers (temporadas) e raides, do registro data/raids.json (docs/designs/raid-tiers.md): a ordem dos
// bosses (a do Encounter Journal), a que tier e raide cada boss pertence, quando cada tier saiu e se um
// pull é de PTR (antes do lançamento da raide dele).

import file from '../../data/raids.json';

/** Uma raide do tier, como está no registro. */
export interface Raid {
  /** id da raide = pasta das regras (encounters/<id>/) */
  id: string;
  name: string;
  journalInstance: number | null;
  /** zona do Warcraft Logs com os reports da raide; null = o WCL ainda não abriu */
  wclZone: number | null;
  rioSlug: string | null;
  /** lançamento (EUA, AAAA-MM-DD) quando a raide saiu depois do tier */
  release?: string | null;
  /** bosses na ordem do Journal */
  encounters: number[];
  /** nome de cada boss (Journal, em inglês), pelo encounter */
  bosses?: Record<string, string>;
}

/** Um tier (temporada), com as raides dele; a raide principal primeiro. */
export interface Tier {
  id: string;
  expansion: string;
  season: number;
  /** lançamento nos EUA (AAAA-MM-DD); null = sem data (PTR) */
  release: string | null;
  rioExpansion: number;
  raids: Raid[];
}

/**
 * Raide para as buscas do Resumo do tier (docs/designs/tier-review.md): a zona do Warcraft Logs, o slug
 * e a expansão no Raider.IO e os bosses. A tela Tier também usa um "TierRaid" com os bosses de todas as
 * raides do tier, para o tempo e os cartões (`zoneId` e `rioSlug` nulos).
 */
export interface TierRaid {
  zoneId: number | null;
  name: string;
  rioSlug: string | null;
  rioExpansion: number;
  encounters: number[];
}

/** Do tier mais novo para o mais antigo. */
export const TIERS: Tier[] = (file as unknown as { tiers: Tier[] }).tiers;

export type TierStatus = 'ptr' | 'current' | 'past';

const RAID_OF = new Map<number, { tier: Tier; raid: Raid; tierIndex: number; raidIndex: number; index: number }>();
TIERS.forEach((tier, tierIndex) => tier.raids.forEach((raid, raidIndex) => raid.encounters.forEach((id, index) => RAID_OF.set(id, { tier, raid, tierIndex, raidIndex, index }))));

export const tierById = (id: string | null | undefined): Tier | null => TIERS.find((t) => t.id === id) ?? null;
export const raidOf = (encounterId: number | null | undefined): Raid | null => (encounterId == null ? null : (RAID_OF.get(encounterId)?.raid ?? null));
export const tierOf = (encounterId: number | null | undefined): Tier | null => (encounterId == null ? null : (RAID_OF.get(encounterId)?.tier ?? null));

/** Nome do boss no registro (inglês); null fora do registro. */
export const bossName = (encounterId: number): string | null => raidOf(encounterId)?.bosses?.[String(encounterId)] ?? null;

/** Os bosses do tier, raide por raide, na ordem do registro. */
export const tierEncounters = (tier: Tier): number[] => tier.raids.flatMap((r) => r.encounters);

/** Posição do boss: tier mais novo primeiro, depois a raide e o boss; boss fora do registro vem depois. */
export const raidOrder = (encounterId: number): number => {
  const r = RAID_OF.get(encounterId);
  return r ? r.tierIndex * 10_000 + r.raidIndex * 100 + r.index : Number.MAX_SAFE_INTEGER;
};

/** Meia-noite UTC do dia (AAAA-MM-DD); NaN se não houver data. */
const dayMs = (iso: string | null | undefined): number => (iso ? Date.parse(`${iso}T00:00:00Z`) : NaN);

/** Lançamento da raide (o dela, se saiu depois do tier; senão, o do tier), em ms; NaN = sem data. */
export const raidReleaseMs = (tier: Tier, raid: Raid): number => dayMs(raid.release ?? tier.release);
export const tierReleaseMs = (tier: Tier): number => dayMs(tier.release);

/** PTR (sem data ou data no futuro), Atual (o último lançado) ou Anterior. */
export function tierStatus(tier: Tier, now = Date.now()): TierStatus {
  const released = TIERS.filter((t) => tierReleaseMs(t) <= now);
  if (!released.includes(tier)) return 'ptr';
  return released[0] === tier ? 'current' : 'past';
}

/** Pull de PTR: de um boss do registro, antes do lançamento da raide dele (ou a raide ainda sem data). */
export function isPtr(encounterId: number | null | undefined, startMs: number | null | undefined): boolean {
  if (encounterId == null || startMs == null) return false;
  const r = RAID_OF.get(encounterId);
  if (!r) return false;
  const rel = raidReleaseMs(r.tier, r.raid);
  return !Number.isFinite(rel) || startMs < rel;
}

/** O tier lançado mais novo (o Atual); sem nenhum lançado, o mais antigo do registro. */
export const latestTier = (now = Date.now()): Tier => TIERS.find((t) => tierReleaseMs(t) <= now) ?? TIERS[TIERS.length - 1];

/** Raide do registro como `TierRaid` (as buscas do Raider.IO e do WCL). */
export const tierRaidOf = (tier: Tier, raid: Raid): TierRaid => ({ zoneId: raid.wclZone, name: raid.name, rioSlug: raid.rioSlug, rioExpansion: tier.rioExpansion, encounters: raid.encounters });

/** O tier inteiro como um `TierRaid` só (todos os bosses), para o tempo, a linha do tempo e os cartões. */
export const wholeTier = (tier: Tier, raids: Raid[] = tier.raids): TierRaid => ({
  zoneId: null,
  name: raids.map((r) => r.name).join(' · '),
  rioSlug: null,
  rioExpansion: tier.rioExpansion,
  encounters: raids.flatMap((r) => r.encounters),
});

/** Mythic, Heroic, Normal, LFR; o resto (masmorra, evento) por último. */
const DIFFICULTY_RANK: Record<number, number> = { 16: 0, 15: 1, 14: 2, 17: 3 };
export const difficultyRank = (difficultyId: number): number => DIFFICULTY_RANK[difficultyId] ?? 9;
