// Resumo do tier (docs/designs/tier-review.md): a raide inteira numa tela. Tudo aqui é cálculo
// puro sobre os pulls (do histórico e dos reports da guilda no Warcraft Logs) e sobre as respostas
// do Raider.IO e do progstats.io; a busca fica em tierSources.ts.

import type { Pull } from '../types';
import { raidOnly } from './content';
import { lowestBossHpAtEnd } from './verdict';
import { MIN_PULL_MS, nightDate, PullStartIndex } from './samePull';
import { WCL_DIFFICULTY } from './wcl';
import type { PullAnalysisCache } from './night';
import { buildTrends, tierBoard, trendBosses, type Board, type BoardPlayer, type NightInput, type ProgAwardWinner, type Trends } from './trends';
import { groupNights, type GuildReport } from './guildNights';
import type { TierRaid } from './raids';
import { median } from './stats';

/** Estrela e prêmios só contam quem jogou ao menos isso dos pulls da prog do boss (a Evolução usa 30%). */
export const TIER_MIN_SHARE = 0.5;
/** Dificuldades do Warcraft Logs. */
export const WCL_MYTHIC = 5;
export const WCL_HEROIC = 4;
const WCL_NORMAL = 3;
const DAY_MS = 86_400_000;

/** Um pull da raide, venha do log, do histórico ou do Warcraft Logs. */
export interface TierPull {
  encounterId: number;
  name: string;
  /** dificuldade do Warcraft Logs (5 Mythic, 4 Heroic, 3 Normal, 1 LFR) */
  difficulty: number;
  startMs: number;
  durationMs: number;
  kill: boolean;
  /** vida que sobrou no fim (0 na kill); null = desconhecida */
  pct: number | null;
  /** noite do pull (YYYY-MM-DD; a madrugada conta para o dia anterior) */
  night: string;
}

const keep = (p: TierPull) => p.kill || p.durationMs >= MIN_PULL_MS;

export function pullsFromNights(nights: NightInput[]): TierPull[] {
  return nights.flatMap((n) =>
    raidOnly(n.pulls).map((p: Pull) => ({
      encounterId: p.encounterId,
      name: p.encounterName,
      difficulty: WCL_DIFFICULTY[p.difficultyId] ?? 0,
      startMs: p.startMs,
      durationMs: p.durationMs,
      kill: p.success,
      pct: lowestBossHpAtEnd(p),
      night: nightDate(p.startMs, p.tzOffsetHours),
    })),
  ).filter(keep);
}

/** `tzHours`: fuso do PC (os reports do WCL não trazem o do log). */
export function pullsFromReports(reports: GuildReport[], tzHours: number): TierPull[] {
  const out: TierPull[] = [];
  // o report mais completo primeiro: a cópia dele de cada pull é a que fica
  for (const r of [...reports].sort((a, b) => b.fights.length - a.fights.length)) {
    for (const f of r.fights) {
      const startMs = r.startTime + f.startTime;
      out.push({
        encounterId: f.encounterID,
        name: f.name,
        difficulty: f.difficulty,
        startMs,
        durationMs: f.endTime - f.startTime,
        kill: f.kill,
        pct: f.kill ? 0 : (f.fightPercentage ?? null),
        night: nightDate(startMs, tzHours),
      });
    }
  }
  return out.filter(keep);
}

/** Junta as listas sem repetir pull (mesmo boss, dificuldade e começo); a primeira lista vence. */
export function mergePulls(...lists: TierPull[][]): TierPull[] {
  const seen = new PullStartIndex();
  const out: TierPull[] = [];
  for (const list of lists) {
    for (const p of list) {
      const key = `${p.encounterId}:${p.difficulty}`;
      if (seen.has(key, p.startMs)) continue;
      seen.add(key, p.startMs);
      out.push(p);
    }
  }
  return out.sort((a, b) => a.startMs - b.startMs);
}

/** A dificuldade mais alta com pulls nos bosses da raide (0 = nenhum pull). */
export function tierDifficulty(pulls: TierPull[], raid: TierRaid): number {
  const ds = pulls.filter((p) => raid.encounters.includes(p.encounterId) && p.difficulty >= WCL_NORMAL).map((p) => p.difficulty);
  return ds.length ? Math.max(...ds) : 0;
}

// ---------------------------------------------------------------- noites que faltam no histórico

/** Noite da prog que está nos reports do Warcraft Logs e não nas análises salvas. */
export interface MissingNight {
  night: string;
  /** caminho da análise (`wcl:A,B`), o mesmo da lista de logs */
  path: string;
  /** pulls da prog nesta noite que o histórico não tem */
  pulls: number;
  /** bosses da raide com pull nesta noite */
  bosses: number[];
}

/**
 * Noites com pulls da raide na dificuldade do tier, até o fim do tier, em que mais da metade desses
 * pulls não está no histórico (log que não existe mais no PC, noite nunca analisada). A noite que
 * está acontecendo agora fica de fora.
 */
export function missingNights(reports: GuildReport[], history: TierPull[], raid: TierRaid, difficulty: number, endMs: number, tzHours: number, now = Date.now()): MissingNight[] {
  const known = new PullStartIndex();
  for (const p of history) {
    if (p.difficulty === difficulty) known.add(p.encounterId, p.startMs);
  }
  const raidSet = new Set(raid.encounters);
  const out: MissingNight[] = [];
  for (const g of groupNights(reports, now)) {
    if (g.live) continue;
    const ps = pullsFromReports(g.reports, tzHours).filter((p) => raidSet.has(p.encounterId) && p.difficulty === difficulty && p.startMs <= endMs);
    if (!ps.length) continue;
    let absent = 0;
    for (const p of ps) {
      if (!known.has(p.encounterId, p.startMs)) absent++;
    }
    if (absent * 2 <= ps.length) continue;
    out.push({ night: ps[0].night, path: g.path, pulls: absent, bosses: [...new Set(ps.map((p) => p.encounterId))] });
  }
  return out.sort((a, b) => a.night.localeCompare(b.night));
}

// ---------------------------------------------------------------- tempo

export interface TierNight {
  night: string;
  pulls: number;
  combatMs: number;
  /** do começo do primeiro pull ao fim do último */
  raidMs: number;
  /** teve pull na dificuldade do tier (senão, só dificuldade menor) */
  top: boolean;
  /** bosses que caíram pela primeira vez nesta noite, na dificuldade do tier */
  firstKills: number[];
}

export interface TierTimes {
  firstPullMs: number;
  /** última primeira kill (tier fechado) ou o último pull */
  endMs: number;
  complete: boolean;
  elapsedDays: number;
  nights: TierNight[];
  raidMs: number;
  combatMs: number;
  /** tempo de noite fora de combate */
  betweenMs: number;
  /** noites por dia da semana (0 = domingo) */
  weekdays: number[];
  pulls: number;
  killed: number;
  total: number;
}

const weekday = (night: string) => new Date(`${night}T12:00:00Z`).getUTCDay();

export function tierTimes(pulls: TierPull[], raid: TierRaid, difficulty: number): TierTimes | null {
  const inRaid = pulls.filter((p) => raid.encounters.includes(p.encounterId) && p.difficulty >= Math.min(difficulty, WCL_HEROIC));
  const top = inRaid.filter((p) => p.difficulty === difficulty);
  if (!top.length) return null;
  const firstKill = new Map<number, TierPull>();
  for (const p of top) if (p.kill && !firstKill.has(p.encounterId)) firstKill.set(p.encounterId, p);
  const complete = raid.encounters.every((e) => firstKill.has(e));
  const firstPullMs = top[0].startMs;
  const endMs = complete ? Math.max(...[...firstKill.values()].map((p) => p.startMs + p.durationMs)) : Math.max(...top.map((p) => p.startMs + p.durationMs));
  // só o que veio até o fim do tier (farm depois da última kill fica de fora)
  const window = inRaid.filter((p) => p.startMs >= firstPullMs && p.startMs <= endMs);
  const byNight = new Map<string, TierPull[]>();
  for (const p of window) {
    const arr = byNight.get(p.night);
    if (arr) arr.push(p);
    else byNight.set(p.night, [p]);
  }
  const fkByNight = new Map<string, number[]>();
  for (const k of firstKill.values()) {
    const arr = fkByNight.get(k.night);
    if (arr) arr.push(k.encounterId);
    else fkByNight.set(k.night, [k.encounterId]);
  }
  const nights: TierNight[] = [...byNight.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([night, ps]) => ({
      night,
      pulls: ps.length,
      combatMs: ps.reduce((n, p) => n + p.durationMs, 0),
      raidMs: Math.max(...ps.map((p) => p.startMs + p.durationMs)) - Math.min(...ps.map((p) => p.startMs)),
      top: ps.some((p) => p.difficulty === difficulty),
      firstKills: fkByNight.get(night) ?? [],
    }));
  const raidMs = nights.reduce((n, x) => n + x.raidMs, 0);
  const combatMs = nights.reduce((n, x) => n + x.combatMs, 0);
  const weekdays = [0, 0, 0, 0, 0, 0, 0];
  for (const n of nights) weekdays[weekday(n.night)]++;
  return {
    firstPullMs,
    endMs,
    complete,
    elapsedDays: Math.round((endMs - firstPullMs) / DAY_MS),
    nights,
    raidMs,
    combatMs,
    betweenMs: Math.max(0, raidMs - combatMs),
    weekdays,
    pulls: window.length,
    killed: firstKill.size,
    total: raid.encounters.length,
  };
}

// ---------------------------------------------------------------- prog por boss

export interface BossNight {
  night: string;
  /** melhor % da noite (0 = kill) */
  best: number | null;
  pulls: number;
}

export interface BossProg {
  encounterId: number;
  name: string;
  firstPullMs: number;
  killMs: number | null;
  killNight: string | null;
  /** pulls até a primeira kill (com ela) */
  pulls: number;
  nights: BossNight[];
  combatMs: number;
  /** wipe mais perto da kill */
  closest: { pct: number; night: string } | null;
}

/** Bosses na ordem da raide (só os que têm pull na dificuldade do tier). */
export function bossProgs(pulls: TierPull[], raid: TierRaid, difficulty: number): BossProg[] {
  return raid.encounters.flatMap((id) => {
    const all = pulls.filter((p) => p.encounterId === id && p.difficulty === difficulty);
    if (!all.length) return [];
    const k = all.findIndex((p) => p.kill);
    const prog = k >= 0 ? all.slice(0, k + 1) : all;
    const nights: BossNight[] = [];
    for (const p of prog) {
      let n = nights.find((x) => x.night === p.night);
      if (!n) nights.push((n = { night: p.night, best: null, pulls: 0 }));
      n.pulls++;
      if (p.pct != null) n.best = n.best == null ? p.pct : Math.min(n.best, p.pct);
    }
    let closest: BossProg['closest'] = null;
    for (const p of prog) if (!p.kill && p.pct != null && (!closest || p.pct < closest.pct)) closest = { pct: p.pct, night: p.night };
    return [{
      encounterId: id,
      name: all[0].name,
      firstPullMs: all[0].startMs,
      killMs: k >= 0 ? all[k].startMs : null,
      killNight: k >= 0 ? all[k].night : null,
      pulls: prog.length,
      nights,
      combatMs: prog.reduce((n, p) => n + p.durationMs, 0),
      closest,
    }];
  });
}

/** Semana do tier (1 = a da abertura). */
export const tierWeek = (ms: number, raidStartMs: number) => Math.floor((ms - raidStartMs) / (7 * DAY_MS)) + 1;

/** Maior sequência de noites (sem kill) com o melhor % parado (dentro de `pts` do começo dela). */
export function plateau(nights: BossNight[], pts = 3): { nights: number; pct: number; endIndex: number } | null {
  let best: { nights: number; pct: number; endIndex: number } | null = null;
  for (let i = 0; i < nights.length; i++) {
    const base = nights[i].best;
    if (base == null || base <= 0) continue;
    let j = i;
    while (j + 1 < nights.length && nights[j + 1].best != null && nights[j + 1].best! > 0 && Math.abs(nights[j + 1].best! - base) <= pts) j++;
    const len = j - i + 1;
    if (!best || len > best.nights) best = { nights: len, pct: base, endIndex: j };
  }
  return best;
}

// ---------------------------------------------------------------- Raider.IO

/** Nome de boss → chave para casar com o Raider.IO ("Nek'zali the Soulcoiler" = "nekzali-the-soulcoiler"). */
export const nameKey = (s: string) => s.toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '');

export interface RioRaid {
  slug: string;
  name: string;
  /** abertura da raide por região ("us", "eu"...) */
  starts: Record<string, string>;
  encounters: { slug: string; name: string }[];
}

export function parseRioStatic(json: unknown, slug: string): RioRaid | null {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const r = (json as any)?.raids?.find((x: any) => x?.slug === slug);
  if (!r) return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { slug, name: String(r.name ?? slug), starts: r.starts ?? {}, encounters: (r.encounters ?? []).map((e: any) => ({ slug: String(e.slug), name: String(e.name) })) };
}

export interface RioRanks {
  world: number;
  region: number;
  realm: number;
  /** "8/8 M" */
  summary: string | null;
}

const RIO_DIFFICULTY: Record<number, string> = { 5: 'mythic', 4: 'heroic', 3: 'normal' };
export const rioDifficulty = (wclDifficulty: number) => RIO_DIFFICULTY[wclDifficulty] ?? 'mythic';

export function parseRioProfile(json: unknown, slug: string, difficulty: number): RioRanks | null {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const j = json as any;
  const r = j?.raid_rankings?.[slug]?.[rioDifficulty(difficulty)];
  if (!r || !(r.world > 0)) return null;
  return { world: r.world, region: r.region, realm: r.realm, summary: j?.raid_progression?.[slug]?.summary ?? null };
}

export interface RioGuild {
  name: string;
  /** slug do reino ("azralon"): há guildas com o mesmo nome em reinos diferentes */
  realm: string;
  /** primeira kill de cada boss (slug → ISO) */
  kills: Record<string, string>;
  /** pulls até a kill (ou até agora) de cada boss */
  pulls: Record<string, number>;
}

/** Junta as páginas do `raid-rankings` (uma guilda por linha). */
export function parseRioRankings(pages: unknown[]): RioGuild[] {
  const out: RioGuild[] = [];
  const seen = new Map<string, Set<string>>();
  for (const page of pages) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const g of ((page as any)?.raidRankings ?? []) as any[]) {
      const name = String(g?.guild?.name ?? '');
      const realm = String(g?.guild?.realm?.slug ?? '');
      if (!name) continue;
      let names = seen.get(realm);
      if (names?.has(name)) continue;
      if (!names) {
        names = new Set();
        seen.set(realm, names);
      }
      names.add(name);
      const kills: Record<string, string> = {};
      const pulls: Record<string, number> = {};
      for (const e of g.encountersDefeated ?? []) if (e?.slug && e.firstDefeated) kills[e.slug] = e.firstDefeated;
      for (const e of g.encountersPulled ?? []) if (e?.slug && Number.isFinite(e.numPulls)) pulls[e.slug] = e.numPulls;
      out.push({ name, realm, kills, pulls });
    }
  }
  return out;
}

/**
 * Com quem comparar: as guildas do realm (todas) ou as que fecharam a raide na região ou no mundo
 * (mesma conquista; a região e o mundo inteiros seriam milhares de guildas).
 */
export type CompareGroup = 'realm' | 'region' | 'world';
export const COMPARE_GROUPS: CompareGroup[] = ['realm', 'region', 'world'];

/** A guilda fechou a raide (matou todos os bosses dela). */
export const clearedRaid = (g: RioGuild, raid: RioRaid) => raid.encounters.length > 0 && raid.encounters.every((e) => g.kills[e.slug]);

export interface Versus {
  encounterId: number;
  slug: string;
  /** posição da nossa kill no grupo, por data (1 = primeira); null = sem kill */
  order: number | null;
  /** guildas do grupo que mataram */
  killers: number;
  /** nossos pulls no Raider.IO */
  ours: number | null;
  /** pulls das outras guildas que mataram, em ordem */
  others: number[];
  median: number | null;
  /** quantas das outras fizeram mais pulls */
  more: number | null;
  /** dias da nossa kill até a mediana das kills do realm (negativo = antes) */
  killDelta: number | null;
  /** mediana das datas de kill do realm */
  medianKillMs: number | null;
}

/** `us`: nome e reino da nossa guilda (o reino em slug; vazio = só pelo nome, no ranking do realm). */
export function versusRealm(guilds: RioGuild[], us0: { name: string; realm?: string }, bosses: { encounterId: number; name: string }[], raid: RioRaid): Versus[] {
  const us = guilds.find((g) => g.name.toLowerCase() === us0.name.toLowerCase() && (!us0.realm || !g.realm || g.realm === us0.realm)) ?? null;
  return bosses.flatMap((b) => {
    const slug = raid.encounters.find((e) => nameKey(e.slug) === nameKey(b.name) || nameKey(e.name) === nameKey(b.name))?.slug;
    if (!slug) return [];
    const killers = guilds.filter((g) => g.kills[slug]).sort((a, c) => a.kills[slug].localeCompare(c.kills[slug]));
    const others = killers.filter((g) => g !== us && g.pulls[slug] != null).map((g) => g.pulls[slug]).sort((a, c) => a - c);
    const ours = us?.pulls[slug] ?? null;
    const at = us && us.kills[slug] ? killers.indexOf(us) : -1;
    const killTimes = killers.map((g) => Date.parse(g.kills[slug]));
    const med = median(killTimes);
    return [{
      encounterId: b.encounterId,
      slug,
      order: at >= 0 ? at + 1 : null,
      killers: killers.length,
      ours,
      others,
      median: median(others),
      more: ours == null ? null : others.filter((v) => v > ours).length,
      killDelta: at >= 0 && med != null ? Math.round((Date.parse(us!.kills[slug]) - med) / DAY_MS) : null,
      medianKillMs: med,
    }];
  });
}

/** Precisa de ao menos isso de outras guildas para um boss contar como "o melhor". */
const BEST_MIN_OTHERS = 3;

/** O boss em que mais guildas do realm precisaram de mais pulls que nós (empate: a melhor ordem de kill). */
export function bestBoss(vs: Versus[]): Versus | null {
  const share = (v: Versus) => (v.more ?? 0) / v.others.length;
  const xs = vs.filter((v) => v.more != null && v.order != null && v.others.length >= BEST_MIN_OTHERS);
  return xs.sort((a, b) => share(b) - share(a) || a.order! - b.order!)[0] ?? null;
}

// ---------------------------------------------------------------- progstats.io

export interface TypicalRange {
  kills: number;
  pulls: [number, number];
  progHours: [number, number];
}

export function parseProgstats(json: unknown): TypicalRange | null {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const s = (json as any)?.data?.encounterStatSummary;
  if (!s || !Array.isArray(s.pullsRange) || s.pullsRange.length !== 2) return null;
  const ms = Array.isArray(s.progTimeRange) && s.progTimeRange.length === 2 ? s.progTimeRange : [0, 0];
  return { kills: s.killCount ?? 0, pulls: [Math.round(s.pullsRange[0]), Math.round(s.pullsRange[1])], progHours: [ms[0] / 3_600_000, ms[1] / 3_600_000] };
}

// ---------------------------------------------------------------- estrelas e prêmios

export interface BossBoard {
  encounterId: number;
  trends: Trends;
}

/** A Evolução de cada boss do tier, só com quem jogou ao menos 50% da prog. */
export function bossBoards(nights: NightInput[], raid: TierRaid, difficulty: number, analysisCache?: PullAnalysisCache): BossBoard[] {
  const diffId = Object.entries(WCL_DIFFICULTY).find(([, d]) => d === difficulty)?.[0];
  const list = trendBosses(nights).filter((b) => raid.encounters.includes(b.encounterId) && String(b.difficultyId) === diffId);
  const cache = analysisCache ?? new Map();
  return list.map((b) => ({ encounterId: b.encounterId, trends: buildTrends(nights, b.key, TIER_MIN_SHARE, cache) }));
}

export const starOf = (b: BossBoard): ProgAwardWinner | null => b.trends.progAwards.bestScore?.[0] ?? null;

/** O placar do tier inteiro: a prog de todos os bosses somada, só com quem jogou ao menos 50% dela. */
export const tierBoardOf = (boards: BossBoard[], analysisCache?: PullAnalysisCache): Board =>
  tierBoard(boards.map((b) => b.trends.nights), TIER_MIN_SHARE, analysisCache);

export type TierAwardKey =
  | 'star'
  | 'immortal'
  | 'cleanRecord'
  | 'untouchable'
  | 'byTheBook'
  | 'lastStanding'
  | 'improved'
  | 'ironman'
  | 'killParse'
  | 'kamikaze'
  | 'firstToFall'
  | 'culprit'
  | 'punchingBag'
  | 'magnet'
  | 'pocketsFull'
  | 'worsened';

/** O que o valor mede (para o rótulo e a barra). */
export type TierMeasure = 'score' | 'deathsPerPull' | 'wipesPerPull' | 'damagePerPull' | 'errorsPerPull' | 'alive' | 'move' | 'pulls' | 'parse' | 'freePerPull' | 'firstPerPull';

export interface TierAwardWinner {
  name: string;
  class: string | null;
  value: number;
  from?: number;
  to?: number;
}

export interface TierAward {
  key: TierAwardKey;
  /** bom (elogio) ou ruim (zoeira) */
  good: boolean;
  measure: TierMeasure;
  /** do 1º ao 3º */
  winners: TierAwardWinner[];
  /** maior valor entre os candidatos: a barra é value/scale */
  scale: number;
}

/** Quantos aparecem em cada prêmio. */
export const TIER_AWARD_TOP = 3;

const short = (name: string) => name.split('-')[0];

/**
 * Prêmios do tier: tudo por pull na prog do tier inteiro (a soma da prog de cada boss), só entre quem
 * jogou ao menos 50% dela. Para caber mais gente, cada pessoa leva no máximo um prêmio de cada lado
 * (bom e ruim): quem já levou um sai dos seguintes, na ordem da lista. Nos ruins, ninguém que está no
 * top do bom do mesmo critério, e só quem tem valor acima de zero.
 */
export function tierAwards(board: Board): TierAward[] {
  const ps = board.players;
  if (!ps.length) return [];
  const good: TierAward[] = [];
  const bad: TierAward[] = [];
  const led = { good: new Set<string>(), bad: new Set<string>() };
  const key = (name: string) => short(name);
  const win = (p: BoardPlayer, value: number): TierAwardWinner => ({ name: p.name, class: p.class, value });
  const ranked = (pool: BoardPlayer[], metric: (p: BoardPlayer) => number, dir: 'asc' | 'desc') =>
    [...pool].sort((a, b) => (dir === 'asc' ? metric(a) - metric(b) : metric(b) - metric(a)) || b.pulls - a.pulls || a.name.localeCompare(b.name));
  const push = (side: 'good' | 'bad', a: TierAward) => {
    if (!a.winners.length) return;
    led[side].add(key(a.winners[0].name));
    (side === 'good' ? good : bad).push(a);
  };
  /** O par bom/ruim de um critério (um dos dois pode faltar). */
  const pair = (goodKey: TierAwardKey | null, badKey: TierAwardKey | null, measure: TierMeasure, metric: (p: BoardPlayer) => number, goodDir: 'asc' | 'desc', pool = ps, fixedScale?: number) => {
    if (!pool.length) return;
    const scale = fixedScale ?? Math.max(0, ...pool.map(metric));
    const top = ranked(pool, metric, goodDir).slice(0, TIER_AWARD_TOP);
    if (goodKey) {
      const list = ranked(pool.filter((p) => !led.good.has(key(p.name))), metric, goodDir).slice(0, TIER_AWARD_TOP);
      // todo mundo do top empatado no valor perfeito (0 mortes, 0 erros) não separa ninguém
      const perfect = goodDir === 'asc' && top.length >= 2 && top.every((p) => Math.round(metric(p) * 100) === 0);
      if (!perfect) push('good', { key: goodKey, good: true, measure, winners: list.map((p) => win(p, metric(p))), scale });
    }
    if (badKey) {
      const taken = new Set(top.map((p) => p.guid));
      const list = ranked(pool.filter((p) => !taken.has(p.guid) && !led.bad.has(key(p.name)) && metric(p) > 0), metric, goodDir === 'asc' ? 'desc' : 'asc').slice(0, TIER_AWARD_TOP);
      push('bad', { key: badKey, good: false, measure, winners: list.map((p) => win(p, metric(p))), scale });
    }
  };
  /** Um prêmio que já vem pronto dos destaques (melhora, parse), sem quem já levou um do mesmo lado. */
  const fromList = (side: 'good' | 'bad', k: TierAwardKey, measure: TierMeasure, list: ProgAwardWinner[] | undefined, scale: number) => {
    const ws = (list ?? []).filter((w) => !led[side].has(key(w.name))).slice(0, TIER_AWARD_TOP);
    push(side, { key: k, good: side === 'good', measure, winners: ws.map((w) => ({ name: w.name, class: w.class, value: w.value, from: w.from, to: w.to })), scale });
  };

  pair('star', null, 'score', (p) => p.score, 'desc', ps, 100);
  pair('immortal', 'kamikaze', 'deathsPerPull', (p) => p.deaths, 'asc');
  pair('cleanRecord', 'culprit', 'wipesPerPull', (p) => p.wipesCaused, 'asc');
  if (board.damageTracked) pair('untouchable', 'punchingBag', 'damagePerPull', (p) => p.damage, 'asc', ps.filter((p) => !p.tank));
  if (board.errorsTracked) pair('byTheBook', 'magnet', 'errorsPerPull', (p) => p.mechErrors, 'asc');
  pair('lastStanding', null, 'alive', (p) => p.alive, 'desc', ps, 1);
  fromList('good', 'improved', 'move', board.awards.mostImproved, board.awards.mostImproved?.[0]?.scale ?? 1);
  pair('ironman', null, 'pulls', (p) => p.pulls, 'desc', ps, board.pulls);
  fromList('good', 'killParse', 'parse', board.awards.bestKillParse, 100);
  pair(null, 'firstToFall', 'firstPerPull', (p) => p.first, 'asc');
  pair(null, 'pocketsFull', 'freePerPull', (p) => p.free, 'asc');
  fromList('bad', 'worsened', 'move', board.awards.mostWorsened, board.awards.mostWorsened?.[0]?.scale ?? 1);
  return [...good, ...bad];
}

// ---------------------------------------------------------------- títulos (docs/designs/tier-titles.md)

/** Família de títulos: o critério e a direção. Cada família tem alguns nomes, do mais forte ao mais fraco. */
export type TitleFamily =
  | 'scoreHigh'
  | 'scoreLow'
  | 'deathsLow'
  | 'deathsHigh'
  | 'first'
  | 'free'
  | 'mechLow'
  | 'mechHigh'
  | 'dmgLow'
  | 'dmgHigh'
  | 'wipesHigh'
  | 'wipesLow'
  | 'attendance'
  | 'tankWall'
  | 'tankTour'
  | 'worsened'
  | 'bench'
  | 'cameo'
  | 'cog';

/** Quantos nomes cada família tem (os textos em TierView.i18n.ts têm o mesmo tamanho). */
export const TITLE_NAMES: Record<TitleFamily, number> = {
  scoreHigh: 3, scoreLow: 3, deathsLow: 3, deathsHigh: 3, first: 3, free: 3, mechLow: 3, mechHigh: 3, dmgLow: 3, dmgHigh: 3,
  wipesHigh: 3, wipesLow: 3, attendance: 3, tankWall: 2, tankTour: 2, worsened: 2, bench: 2, cameo: 9, cog: 1,
};

/** Bom, ruim ou neutro: o tom do cartão. */
export const TITLE_GOOD: Record<TitleFamily, boolean | null> = {
  scoreHigh: true, scoreLow: false, deathsLow: true, deathsHigh: false, first: false, free: false, mechLow: true, mechHigh: false, dmgLow: true, dmgHigh: false,
  wipesHigh: false, wipesLow: true, attendance: true, tankWall: true, tankTour: false, worsened: false, bench: true, cameo: null, cog: null,
};

/** Abaixo disto (fração dos pulls da prog), título de participação especial. */
export const TITLE_CAMEO_SHARE = 0.1;
/** Participação a partir da qual entra "Bateu ponto"; abaixo de 50%, família de reserva. */
const TITLE_ATTENDANCE = 0.9;

/** O número por trás do título: o do jogador e a média da raide (sem os de participação especial). */
export type TitleMetric = 'score' | 'deaths' | 'first' | 'free' | 'mechErrors' | 'damage' | 'wipesCaused' | 'share' | 'move' | 'pulls';

export interface TierTitle {
  guid: string;
  name: string;
  class: string | null;
  family: TitleFamily;
  /** qual nome da família (0 = o mais forte) */
  index: number;
  good: boolean | null;
  /** pulls da prog jogados e a fração do total */
  pulls: number;
  share: number;
  metric: TitleMetric;
  value: number;
  /** média da raide no mesmo número (null: sem comparação) */
  avg: number | null;
  /** caiu de rendimento: nota no começo e no fim */
  from?: number;
  to?: number;
}

const FAMILY_METRIC: Record<TitleFamily, TitleMetric> = {
  scoreHigh: 'score', scoreLow: 'score', deathsLow: 'deaths', deathsHigh: 'deaths', first: 'first', free: 'free', mechLow: 'mechErrors', mechHigh: 'mechErrors',
  dmgLow: 'damage', dmgHigh: 'damage', wipesHigh: 'wipesCaused', wipesLow: 'wipesCaused', attendance: 'share', tankWall: 'score', tankTour: 'mechErrors',
  worsened: 'move', bench: 'score', cameo: 'pulls', cog: 'score',
};

/**
 * Um título para cada jogador da prog, sem repetir. `all`: o placar do tier sem corte (todos os
 * jogadores); `worsened`: quem caiu de rendimento no placar de 50%. Cada critério vira um desvio da
 * média do grupo (z); os pares (jogador, família) com z > 0 são atribuídos do maior para o menor, cada
 * jogador leva o próximo nome livre da família. Quem jogou menos de 10% ganha título de participação.
 */
export function tierTitles(all: Board, worsened: ProgAwardWinner[] = []): TierTitle[] {
  const total = all.pulls || 1;
  const players = all.players.map((p) => ({ ...p, share: p.pulls / total, freeShare: p.deaths ? p.free / p.deaths : 0 }));
  type P = (typeof players)[number];
  const main = players.filter((p) => p.share >= TITLE_CAMEO_SHARE);
  const nonTank = main.filter((p) => !p.tank);
  const stat = (list: P[], f: (p: P) => number) => {
    const v = list.map(f);
    const m = v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0;
    const sd = Math.sqrt(v.length ? v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length : 0) || 1;
    return { avg: m, z: (p: P) => (f(p) - m) / sd };
  };
  const S = {
    score: stat(main, (p) => p.score),
    deaths: stat(main, (p) => p.deaths),
    first: stat(main, (p) => p.first),
    free: stat(main, (p) => p.freeShare),
    mechErrors: stat(main, (p) => p.mechErrors),
    damage: stat(nonTank, (p) => p.damage),
    wipesCaused: stat(main, (p) => p.wipesCaused),
    share: stat(main, (p) => p.share),
  };
  const worse = new Map(worsened.map((w) => [w.guid, w]));
  const NO = -Infinity;
  const fit: [TitleFamily, (p: P) => number][] = [
    ['scoreHigh', (p) => S.score.z(p)],
    ['scoreLow', (p) => -S.score.z(p)],
    ['deathsLow', (p) => -S.deaths.z(p)],
    ['deathsHigh', (p) => S.deaths.z(p)],
    ['first', (p) => S.first.z(p)],
    ['free', (p) => S.free.z(p)],
    ['mechLow', (p) => (p.tank ? NO : -S.mechErrors.z(p))],
    ['mechHigh', (p) => (p.tank ? NO : S.mechErrors.z(p))],
    ['dmgLow', (p) => (p.tank ? NO : -S.damage.z(p))],
    ['dmgHigh', (p) => (p.tank ? NO : S.damage.z(p))],
    ['wipesHigh', (p) => S.wipesCaused.z(p)],
    ['wipesLow', (p) => -S.wipesCaused.z(p)],
    ['attendance', (p) => (p.share >= TITLE_ATTENDANCE ? S.share.z(p) : NO)],
    ['tankWall', (p) => (p.tank ? S.score.z(p) + 0.5 : NO)],
    ['tankTour', (p) => (p.tank ? S.mechErrors.z(p) : NO)],
    ['worsened', (p) => (worse.has(p.guid) ? 1 : NO)],
    ['bench', (p) => (p.share < 0.5 ? S.score.z(p) + 0.3 : NO)],
  ];
  const pairs: { z: number; p: P; family: TitleFamily }[] = [];
  for (const p of main) for (const [family, f] of fit) {
    const z = f(p);
    if (z > 0) pairs.push({ z, p, family });
  }
  pairs.sort((a, b) => b.z - a.z || a.p.name.localeCompare(b.p.name) || a.family.localeCompare(b.family));
  const taken = new Map<string, { family: TitleFamily; index: number }>();
  const used = new Map<TitleFamily, number>();
  for (const { p, family } of pairs) {
    if (taken.has(p.guid)) continue;
    const k = used.get(family) ?? 0;
    if (k >= TITLE_NAMES[family]) continue;
    taken.set(p.guid, { family, index: k });
    used.set(family, k + 1);
  }
  // participação especial: o de maior nota leva o primeiro nome
  const cameos = players.filter((p) => p.share < TITLE_CAMEO_SHARE).sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  cameos.forEach((p, i) => taken.set(p.guid, { family: 'cameo', index: i % TITLE_NAMES.cameo }));

  const out: TierTitle[] = players.map((p) => {
    const t = taken.get(p.guid) ?? { family: 'cog' as const, index: 0 };
    const metric = FAMILY_METRIC[t.family];
    const w = worse.get(p.guid);
    const value =
      metric === 'free' ? p.freeShare : metric === 'share' ? p.share : metric === 'pulls' ? p.pulls : metric === 'move' ? (w?.to ?? p.score) : p[metric];
    const avg = metric === 'pulls' || metric === 'move' ? null : S[metric].avg;
    return {
      guid: p.guid, name: p.name, class: p.class, family: t.family, index: t.index, good: TITLE_GOOD[t.family], pulls: p.pulls, share: p.share,
      metric, value, avg, ...(metric === 'move' && w ? { from: w.from, to: w.to } : {}),
    };
  });
  return out.sort((a, b) => b.share - a.share || a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------- memes

export interface BossFacts {
  prog: BossProg;
  versus: Versus | null;
  isBest: boolean;
  week: number | null;
  /** mecânica que mais causou wipes na prog (das noites analisadas) e a parte dos wipes */
  nemesis: { name: string; spellId: number | null; wipes: number; share: number } | null;
}

export type MemeKey = 'oneShot' | 'bestBoss' | 'realmTop3' | 'nearMiss' | 'plateau' | 'median' | 'fast' | 'early' | 'slow' | 'nemesis' | 'week1' | 'long' | 'plain';

export interface Meme {
  key: MemeKey;
  /** números da frase (cada modelo usa os seus) */
  n: Record<string, number | string>;
}

/** Limiares dos memes (o texto de cada um fica em TierView.i18n.ts). */
export const MEME = { nearMissPct: 1, nearMissDays: 14, plateauNights: 4, medianTol: 0.03, fastRatio: 0.65, earlyDays: -14, slowRatio: 1.5, nemesisShare: 0.25, longNights: 10 };

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / DAY_MS);

/** A frase do cartão: a primeira regra (em ordem de prioridade) que os números cumprem. */
export function memeFor(f: BossFacts): Meme {
  const { prog, versus: v } = f;
  const med = v?.median ?? null;
  const ours = v?.ours ?? null;
  if (prog.killMs != null && prog.pulls <= 1) return { key: 'oneShot', n: {} };
  if (f.isBest && v && ours != null && med != null) return { key: 'bestBoss', n: { ours, median: med, fewer: v.others.length - (v.more ?? 0), killers: v.killers } };
  if (v?.order != null && v.order <= 3) return { key: 'realmTop3', n: { order: v.order } };
  if (prog.killNight && prog.closest && prog.closest.pct < MEME.nearMissPct) {
    const days = daysBetween(prog.closest.night, prog.killNight);
    if (days >= MEME.nearMissDays) return { key: 'nearMiss', n: { pct: prog.closest.pct, night: prog.closest.night, days } };
  }
  const pl = plateau(prog.nights);
  if (pl && pl.nights >= MEME.plateauNights) {
    const after = prog.killNight ? prog.nights.length - 1 - pl.endIndex : 0;
    return { key: 'plateau', n: { nights: pl.nights, pct: pl.pct, after } };
  }
  if (ours != null && med != null && Math.abs(ours - med) <= med * MEME.medianTol) return { key: 'median', n: { ours, median: med } };
  if (ours != null && med != null && ours <= med * MEME.fastRatio) return { key: 'fast', n: { ours, median: med } };
  if (v?.killDelta != null && v.killDelta <= MEME.earlyDays) return { key: 'early', n: { days: -v.killDelta } };
  if (ours != null && med != null && ours >= med * MEME.slowRatio) return { key: 'slow', n: { ours, median: med } };
  if (f.nemesis && f.nemesis.share >= MEME.nemesisShare) return { key: 'nemesis', n: { name: f.nemesis.name, wipes: f.nemesis.wipes } };
  if (f.week === 1) return { key: 'week1', n: {} };
  if (prog.nights.length >= MEME.longNights) return { key: 'long', n: { nights: prog.nights.length } };
  return { key: 'plain', n: { pulls: prog.pulls, nights: prog.nights.length } };
}

/** A mecânica que mais causou wipes na prog do boss (das noites analisadas). */
export function nemesisOf(b: BossBoard | undefined, progPulls: number): BossFacts['nemesis'] {
  const c = b?.trends.causes[0];
  if (!c || !c.total) return null;
  const wipes = b!.trends.progression?.pulls ?? progPulls;
  return { name: c.name, spellId: c.spellId, wipes: c.total, share: wipes ? c.total / wipes : 0 };
}

// ---------------------------------------------------------------- números do tier

export interface TierFacts {
  closest: { encounterId: number; pct: number; night: string } | null;
  longest: { encounterId: number; ms: number; kill: boolean } | null;
  /** a mecânica que mais causou wipes no tier */
  nemesis: { encounterId: number; name: string; spellId: number | null; wipes: number } | null;
  pullsPerNight: number;
}

export function tierFacts(pulls: TierPull[], progs: BossProg[], boards: BossBoard[], times: TierTimes, difficulty: number): TierFacts {
  let closest: TierFacts['closest'] = null;
  for (const b of progs) if (b.closest && (!closest || b.closest.pct < closest.pct)) closest = { encounterId: b.encounterId, ...b.closest };
  const inTier = pulls.filter((p) => p.difficulty === difficulty && p.startMs <= times.endMs && progs.some((b) => b.encounterId === p.encounterId));
  const long = inTier.reduce<TierPull | null>((a, p) => (!a || p.durationMs > a.durationMs ? p : a), null);
  let nemesis: TierFacts['nemesis'] = null;
  for (const b of boards) {
    const c = b.trends.causes[0];
    if (c && (!nemesis || c.total > nemesis.wipes)) nemesis = { encounterId: b.encounterId, name: c.name, spellId: c.spellId, wipes: c.total };
  }
  return {
    closest,
    longest: long ? { encounterId: long.encounterId, ms: long.durationMs, kill: long.kill } : null,
    nemesis,
    pullsPerNight: times.nights.length ? times.pulls / times.nights.length : 0,
  };
}
