// Busca do Resumo do tier (docs/designs/tier-review.md): os reports da guilda na zona da raide
// (Warcraft Logs) e os dados públicos do Raider.IO e do progstats.io (comando `ext_stats`).

import { invoke } from './backend';
import { hasBackend } from './api';
import { toReport, type GuildReport } from './guildNights';
import type { WclGuild } from './wclApi';
import type { TierRaid } from './raids';
import { parseProgstats, parseRioProfile, parseRioRankings, parseRioStatic, rioDifficulty, type CompareGroup, type RioGuild, type RioRaid, type RioRanks, type TypicalRange } from './tierReview';

const TIER_REPORTS_QUERY = `query TierReports($guild: Int!, $zone: Int!, $page: Int!) {
  reportData { reports(guildID: $guild, zoneID: $zone, limit: 50, page: $page) {
    has_more_pages
    data { code title startTime endTime owner { name } zone { name }
      fights(killType: Encounters) { id encounterID name difficulty kill startTime endTime fightPercentage } }
  } }
}`;

/** Páginas de reports, no máximo (50 cada; 100 com os fights passa do limite de complexidade do WCL). */
const MAX_REPORT_PAGES = 20;

/** Todos os reports da guilda na zona da raide (com o login, inclui os não listados). */
export async function fetchTierReports(guild: WclGuild, raid: TierRaid): Promise<GuildReport[]> {
  const out: GuildReport[] = [];
  for (let page = 1; page <= MAX_REPORT_PAGES; page++) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const d = await invoke<any>('wcl_query', { query: TIER_REPORTS_QUERY, variables: { guild: guild.id, zone: raid.zoneId, page }, cacheKey: null });
    const r = d?.reportData?.reports;
    out.push(...(r?.data ?? []).map(toReport));
    if (!r?.has_more_pages) break;
  }
  return out;
}

// dev no navegador (sem backend, com ?demoTrends=history&demoGuild=...): a versão web do comando
const ext = <T,>(source: string, params: Record<string, unknown>): Promise<T> =>
  import.meta.env.DEV && !hasBackend ? import('../web/commands').then((m) => m.webInvoke<T>('ext_stats', { source, params })) : invoke<T>('ext_stats', { source, params });

/** Guilda no Raider.IO: região em minúsculas ("us"), reino pelo slug ("azralon"). */
export interface RioGuildRef {
  region: string;
  realm: string;
  name: string;
}

export const rioGuildOf = (g: WclGuild): RioGuildRef => ({ region: g.region.toLowerCase(), realm: g.serverSlug, name: g.name });

export async function fetchRioRaid(raid: TierRaid): Promise<RioRaid | null> {
  return parseRioStatic(await ext('rio_static', { expansionId: raid.rioExpansion }), raid.rioSlug);
}

export async function fetchRioRanks(g: RioGuildRef, raid: TierRaid, difficulty: number): Promise<RioRanks | null> {
  return parseRioProfile(await ext('rio_profile', { ...g }), raid.rioSlug, difficulty);
}

/** Páginas do ranking, no máximo: o realm tem 20 guildas por página; a região e o mundo, 50. */
const MAX_RANK_PAGES = 40;

/**
 * As guildas de um grupo no Raider.IO. Realm: todas (até a página vir vazia). Região e mundo: o
 * ranking vem em ordem de progresso, então basta ler até a primeira guilda que não fechou a raide
 * (`total` bosses); a tela compara só com as que fecharam.
 */
export async function fetchRioGroup(group: CompareGroup, g: RioGuildRef, raid: TierRaid, difficulty: number, total: number): Promise<RioGuild[]> {
  const pages: unknown[] = [];
  for (let page = 0; page < MAX_RANK_PAGES; page++) {
    const params: Record<string, unknown> = { raid: raid.rioSlug, difficulty: rioDifficulty(difficulty), region: group === 'world' ? 'world' : g.region, page };
    if (group === 'realm') params.realm = g.realm;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const p = await ext<any>('rio_rankings', params);
    const rows = p?.raidRankings ?? [];
    if (!rows.length) break;
    pages.push(p);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if (group !== 'realm' && rows.some((r: any) => (r?.encountersDefeated?.length ?? 0) < total)) break;
  }
  return parseRioRankings(pages);
}

export async function fetchTypical(encounterId: number, difficulty: number): Promise<TypicalRange | null> {
  return parseProgstats(await ext('progstats_encounter', { encounterId, difficulty }));
}
