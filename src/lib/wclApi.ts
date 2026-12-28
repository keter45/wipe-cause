// Top players da spec no Warcraft Logs (API v2, GraphQL). As consultas saem pelo backend,
// que guarda o client ID/secret no cofre do sistema e faz cache das respostas.
//
// Fluxo: rankings da spec no boss (com setup) -> escolhe quem tem ilvl parecido (e tempo de
// kill parecido, se já matamos) -> baixa os casts e o dano por habilidade daquele fight e
// monta um "player" no mesmo formato do nosso log, para a mesma comparação da aba.

import { invoke } from './backend';
import type { BuffTrace, GearItem, PlayerStats, Pull, Setup, SpellAmount, SpellCasts } from '../types';
import { buffTraces, type AuraChange } from './decisions';
import { BURST_WINDOW_MS, isHealer, type Sample } from './performance';
import { shortName } from './format';
import { SPEC_NAMES } from './specs';
import { WCL_DIFFICULTY } from './wcl';
import { messagesOf } from '../i18n';
import { wclMsg } from './wcl.i18n';
import { POWER_INFUSION } from './cooldowns';

export interface WclGuild {
  id: number;
  name: string;
  serverSlug: string;
  serverName: string;
  /** "US", "EU"... */
  region: string;
}

export interface WclUser {
  id: number;
  name: string;
  guilds: WclGuild[];
}

export interface WclConfig {
  /** dá para consultar a API (login ou client próprio) */
  configured: boolean;
  clientId: string | null;
  /** quem entrou com a conta do Warcraft Logs */
  user?: WclUser | null;
  /** esta versão tem o login com a conta */
  loginAvailable?: boolean;
}

export const wclGetConfig = () => invoke<WclConfig>('wcl_get_config');
export const wclSetConfig = (clientId: string, clientSecret: string) => invoke<void>('wcl_set_config', { clientId, clientSecret });
export const wclLogin = () => invoke<WclUser>('wcl_login');
export const wclLogout = () => invoke<void>('wcl_logout');

function query<T>(q: string, variables: Record<string, unknown>, cacheKey?: string): Promise<T> {
  return invoke<T>('wcl_query', { query: q, variables, cacheKey: cacheKey ?? null });
}

/** Consultas simultâneas à API (mesmo limite de `wcl_pool::WORKERS` e `wcl.rs`). */
const WCL_CONCURRENCY = 4;

/** Executa `fn` em todos os itens com no máximo `limit` chamadas simultâneas, preservando a ordem. */
async function mapPool<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      for (;;) {
        const i = next++;
        if (i >= items.length) return;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}

/** Limita chamadas simultâneas dentro de uma mesma operação (sem depender da fila do backend). */
function createLimiter(max: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async <R>(run: () => Promise<R>): Promise<R> => {
    if (running < max) running++;
    else await new Promise<void>((go) => waiting.push(go));
    try {
      return await run();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
}

/** Chave curta e determinística para não estourar o limite de 120 chars do cache em disco (`wcl.rs`). */
function shortCacheKey(prefix: string, raw: string): string {
  const full = `${prefix}-${raw}`;
  if (full.length <= 120) return full;
  let h1 = 0x811c9dc5;
  let h2 = 0x85ebca6b;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x01000193) >>> 0;
  }
  return `${prefix}-${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

// ---- rankings

export interface TopRanking {
  name: string;
  server: string;
  region: string;
  /** DPS/HPS do parse */
  amount: number;
  durationMs: number;
  code: string;
  fightId: number;
  itemLevel: number | null;
  combatantInfo: unknown;
}

/** Entradas de `characterRankings` (JSON sem esquema fixo: lido com cuidado). */
export function parseRankings(json: unknown): TopRanking[] {
  const list = (json as { rankings?: unknown[] })?.rankings;
  if (!Array.isArray(list)) return [];
  return list.flatMap((r: any) => {
    if (!r?.report?.code || r.report.fightID == null || !r.name) return [];
    // os rankings trazem `gear` e `talents` ({talentID = entrada, points}) direto na entrada;
    // vira o mesmo formato do combatantInfo do playerDetails (os status só vêm de lá)
    const ci = {
      gear: r.gear,
      talentTree: Array.isArray(r.talents) ? r.talents.map((t: any) => ({ id: t?.talentID, rank: t?.points, nodeID: 0 })) : [],
    };
    const ilvl = Number(r.bracketData) || gearItemLevel(r.gear);
    return [
      {
        name: String(r.name),
        server: String(r.server?.name ?? ''),
        region: String(r.server?.region ?? ''),
        amount: Number(r.amount) || 0,
        durationMs: Number(r.duration) || 0,
        code: String(r.report.code),
        fightId: Number(r.report.fightID),
        itemLevel: ilvl,
        combatantInfo: ci,
      },
    ];
  });
}

/** Faixa de ilvl aceita na primeira tentativa; se ninguém cair nela, alarga. */
const ILVL_STEPS = [3, 6, 10, Infinity];
/** Quantos tops oferecer na lista. */
export const TOPS_SHOWN = 8;

/**
 * Tops comparáveis: ilvl parecido com o do player e, se o pull foi kill, tempo de kill parecido
 * (na progressão não há tempo de kill: só o ilvl filtra). Do maior para o menor parse.
 */
export function pickTops(list: TopRanking[], myIlvl: number | null, myKillMs: number | null, n = TOPS_SHOWN): TopRanking[] {
  let pool = list;
  if (myIlvl != null) {
    for (const step of ILVL_STEPS) {
      const near = list.filter((r) => r.itemLevel == null || Math.abs(r.itemLevel - myIlvl) <= step);
      if (near.length >= 3 || step === Infinity) {
        pool = near;
        break;
      }
    }
  }
  if (myKillMs != null) pool = [...pool].sort((a, b) => Math.abs(a.durationMs - myKillMs) - Math.abs(b.durationMs - myKillMs)).slice(0, n * 2);
  return [...pool].sort((a, b) => b.amount - a.amount).slice(0, n);
}

// Todos os parses: o filtro de buffs externos do WCL tira também quem jogou com Augmentation, e toda
// raid de topo tem um. Só o Power Infusion de outra pessoa tira um top da lista (withoutExternalPI).
const RANKINGS_QUERY = `query Rankings($id: Int!, $difficulty: Int!, $className: String!, $specName: String!, $metric: CharacterRankingMetricType, $page: Int) {
  worldData { encounter(id: $id) { characterRankings(difficulty: $difficulty, className: $className, specName: $specName, metric: $metric, page: $page, includeCombatantInfo: true) } }
}`;

const today = () => new Date().toISOString().slice(0, 10);

export async function fetchRankings(pull: Pull, specId: number, healer: boolean, pageList: number[] = [1, 2]): Promise<TopRanking[]> {
  const spec = SPEC_NAMES[specId];
  const difficulty = WCL_DIFFICULTY[pull.difficultyId];
  if (!spec || !difficulty) throw new Error(messagesOf(wclMsg).noRankings);
  const metric = healer ? 'hps' : 'dps';
  const vars = { id: pull.encounterId, difficulty, className: spec.class, specName: spec.spec, metric };
  // rankings mudam ao longo do dia: cache diário, 2 páginas (200 parses) por padrão
  const pages = await Promise.all(
    pageList.map((page) =>
      query<any>(RANKINGS_QUERY, { ...vars, page }, `rank-all-${pull.encounterId}-${difficulty}-${specId}-${metric}-p${page}-${today()}`).catch((e) => {
        if (page === 1) throw e;
        return null;
      }),
    ),
  );
  return pages.flatMap((d) => parseRankings(d?.worldData?.encounter?.characterRankings));
}

// ---- healer: logs de outras guildas com composição de healers parecida (docs/healer-analysis.md)

/** Composição mínima em comum para um log servir de comparação para healer. */
export const COMP_MIN_SIMILARITY = 0.7;
/** Posições do topo do ranking de cura que ficam de fora (onde a cura mais engana). */
const HEAL_SKIP_TOP = 10;
/** Candidatos conferidos (cada lote de COMP_BATCH custa uma consulta). */
const COMP_CANDIDATES = 40;
const COMP_BATCH = 10;
const HEAL_REGIONS = new Set(['US', 'EU']);

export interface CompCandidate extends TopRanking {
  /** specs dos healers do fight ("Holy Paladin") */
  healers: string[];
  /** fração da composição em comum (0–1) */
  similarity: number;
}

/** Healers em comum (cada spec conta tantas vezes quanto aparece) sobre o maior dos dois grupos. */
export function compSimilarity(ours: string[], theirs: string[]): number {
  const rest = [...theirs];
  let n = 0;
  for (const s of ours) {
    const i = rest.indexOf(s);
    if (i >= 0) {
      n++;
      rest.splice(i, 1);
    }
  }
  return n / Math.max(1, ours.length, theirs.length);
}

/** Candidatos espalhados pela lista (não só o começo). */
function spread<T>(list: T[], n: number): T[] {
  if (list.length <= n) return list;
  const step = list.length / n;
  return Array.from({ length: n }, (_, i) => list[Math.floor(i * step)]);
}

const healerSpecs = (details: any): string[] =>
  ((details?.healers ?? []) as any[]).map((h) => `${h?.specs?.[0]?.spec ?? '?'} ${h?.type ?? '?'}`).sort();

/**
 * Logs de kill de outras guildas para comparar um healer: várias páginas do ranking de cura, sem o
 * topo (a nota não entra na escolha), US e EU, e só os com pelo menos COMP_MIN_SIMILARITY da nossa
 * composição de healers. Do mais parecido para o menos, e pela duração mais perto da nossa.
 */
export async function healerCompCandidates(pull: Pull, specId: number, ourHealers: string[], n = TOPS_SHOWN): Promise<{ list: CompCandidate[]; checked: number }> {
  const all = await fetchRankings(pull, specId, true, [1, 2, 3, 4]);
  const pool = spread(
    all.slice(HEAL_SKIP_TOP).filter((r) => HEAL_REGIONS.has(r.region.toUpperCase())),
    COMP_CANDIDATES,
  );
  const batches: TopRanking[][] = [];
  for (let i = 0; i < pool.length; i += COMP_BATCH) batches.push(pool.slice(i, i + COMP_BATCH));
  const batchResults = await mapPool(batches, WCL_CONCURRENCY, async (batch) => {
    // uma consulta por lote: cada report com o seu apelido
    const q = `query { ${batch.map((r, k) => `r${k}: reportData { report(code: ${JSON.stringify(r.code)}) { playerDetails(fightIDs: [${r.fightId}]) } }`).join(' ')} }`;
    const key = shortCacheKey('comp', batch.map((r) => `${r.code}.${r.fightId}`).join(','));
    const d = await query<any>(q, {}, key).catch(() => null);
    const hits: CompCandidate[] = [];
    batch.forEach((r, k) => {
      const pd = d?.[`r${k}`]?.report?.playerDetails;
      const details = pd?.data?.playerDetails ?? pd?.playerDetails;
      if (!details) return;
      const healers = healerSpecs(details);
      const similarity = compSimilarity(ourHealers, healers);
      if (similarity >= COMP_MIN_SIMILARITY) hits.push({ ...r, healers, similarity });
    });
    return hits;
  });
  const found = batchResults.flat();
  const mine = pull.success ? pull.durationMs : null;
  found.sort((a, b) => b.similarity - a.similarity || (mine != null ? Math.abs(a.durationMs - mine) - Math.abs(b.durationMs - mine) : 0));
  // quem recebeu Power Infusion de outra pessoa sai (mesma regra dos tops)
  const list = (await withoutExternalPI(found.slice(0, n * 2), n)) as CompCandidate[];
  return { list, checked: pool.length };
}

// ---- fight de um top

// com o que o núcleo precisa para ler o fight (`wcl_reference`): actors com os pets, tipo das habilidades
const FIGHT_QUERY = `query Fight($code: String!, $fight: Int!) {
  reportData { report(code: $code) {
    code title startTime endTime
    fights(fightIDs: [$fight]) { id encounterID name difficulty kill startTime endTime size }
    masterData { actors { id gameID name server type subType petOwner } abilities { gameID name type } }
    playerDetails(fightIDs: [$fight], includeCombatantInfo: true)
  } }
}`;

// startTime sem endTime devolve lista vazia: os dois vão sempre juntos
// nas auras o WCL inverte: Buffs com sourceID = quem TEM a aura (o evento traz quem lançou em sourceID)
const BUFFS_QUERY = `query Buffs($code: String!, $fight: Int!, $source: Int!, $start: Float!, $end: Float!) {
  reportData { report(code: $code) {
    events(fightIDs: [$fight], sourceID: $source, dataType: Buffs, startTime: $start, endTime: $end, limit: 10000) { data nextPageTimestamp }
  } }
}`;

const CASTS_QUERY = `query Casts($code: String!, $fight: Int!, $source: Int!, $start: Float!, $end: Float!) {
  reportData { report(code: $code) {
    events(fightIDs: [$fight], sourceID: $source, dataType: Casts, startTime: $start, endTime: $end, limit: 10000) { data nextPageTimestamp }
  } }
}`;

const PI_QUERY = `query PI($code: String!, $fight: Int!, $target: Int!, $start: Float!, $end: Float!) {
  reportData { report(code: $code) {
    events(fightIDs: [$fight], targetID: $target, dataType: Buffs, abilityID: ${POWER_INFUSION}, startTime: $start, endTime: $end, limit: 1000) { data }
  } }
}`;

const queryFight = (top: Pick<TopRanking, 'code' | 'fightId'>) =>
  query<any>(FIGHT_QUERY, { code: top.code, fight: top.fightId }, `fight2-${top.code}-${top.fightId}`).then((d) => d?.reportData?.report);

function findActor(report: any, top: Pick<TopRanking, 'name' | 'server'>): any {
  const same: any[] = (report?.masterData?.actors ?? []).filter((a: any) => a.type === 'Player' && a.name === top.name);
  return same.find((a) => !top.server || !a.server || a.server === top.server) ?? same[0];
}

/** Candidatos conferidos por consulta GraphQL em lote (mesma ordem de grandeza de COMP_BATCH). */
const PI_BATCH = 8;

const hasExternalPI = (eventsData: any, actorId: number): boolean =>
  (Array.isArray(eventsData) ? eventsData : []).some((e: any) => e.type === 'applybuff' && Number(e.abilityGameID) === POWER_INFUSION && e.sourceID !== actorId);

/** O top recebeu Power Infusion de outra pessoa nessa luta? (o Priest dando PI em si mesmo vale) */
async function externalPI(top: TopRanking): Promise<boolean> {
  const key = `${top.code}-${top.fightId}`;
  const report = await queryFight(top);
  const fight = report?.fights?.[0];
  const actor = findActor(report, top);
  if (!fight || !actor) return false; // sem como conferir: o loadTop avisa depois
  const d = await query<any>(PI_QUERY, { code: top.code, fight: top.fightId, target: actor.id, start: fight.startTime, end: fight.endTime }, `pi-${key}-${actor.id}`);
  return hasExternalPI(d?.reportData?.report?.events?.data, actor.id);
}

/**
 * Confere um lote de tops com duas consultas GraphQL com apelidos (metadados leves -> eventos de PI).
 * Se um lote inteiro falhar (ex.: report privado ou apagado), cai para verificação individual com
 * concorrência limitada para preservar o filtro dos demais tops do lote.
 */
async function checkExternalPIBatch(batch: TopRanking[]): Promise<boolean[]> {
  if (batch.length === 0) return [];
  if (batch.length === 1) return [await externalPI(batch[0]).catch(() => false)];

  const metaQuery = `query { ${batch
    .map(
      (r, k) =>
        `r${k}: reportData { report(code: ${JSON.stringify(r.code)}) { fights(fightIDs: [${Number(r.fightId)}]) { id startTime endTime } masterData { actors(type: "Player") { id name server type } } } }`,
    )
    .join(' ')} }`;
  const metaKey = shortCacheKey('pi-meta', batch.map((r) => `${r.code}.${r.fightId}`).join(','));
  let meta: any;
  try {
    meta = await query<any>(metaQuery, {}, metaKey);
  } catch {
    return mapPool(batch, WCL_CONCURRENCY, (t) => externalPI(t).catch(() => false));
  }

  const targets: { index: number; top: TopRanking; actorId: number; start: number; end: number }[] = [];
  batch.forEach((top, index) => {
    const report = meta?.[`r${index}`]?.report;
    const fight = report?.fights?.[0];
    const actor = findActor(report, top);
    const start = Number(fight?.startTime);
    const end = Number(fight?.endTime);
    if (fight && actor && Number.isFinite(start) && Number.isFinite(end)) {
      targets.push({ index, top, actorId: Number(actor.id), start, end });
    }
  });

  const result = new Array<boolean>(batch.length).fill(false);
  if (targets.length === 0) return result;

  const piQuery = `query { ${targets
    .map(
      (t, k) =>
        `r${k}: reportData { report(code: ${JSON.stringify(t.top.code)}) { events(fightIDs: [${Number(t.top.fightId)}], targetID: ${t.actorId}, dataType: Buffs, abilityID: ${POWER_INFUSION}, startTime: ${t.start}, endTime: ${t.end}, limit: 1000) { data } } }`,
    )
    .join(' ')} }`;
  const piKey = shortCacheKey('pi-ev', targets.map((t) => `${t.top.code}.${t.top.fightId}.${t.actorId}`).join(','));
  try {
    const ev = await query<any>(piQuery, {}, piKey);
    targets.forEach((t, k) => {
      result[t.index] = hasExternalPI(ev?.[`r${k}`]?.report?.events?.data, t.actorId);
    });
  } catch {
    await mapPool(targets, WCL_CONCURRENCY, async (t) => {
      const key = `${t.top.code}-${t.top.fightId}`;
      const d = await query<any>(PI_QUERY, { code: t.top.code, fight: t.top.fightId, target: t.actorId, start: t.start, end: t.end }, `pi-${key}-${t.actorId}`).catch(() => null);
      result[t.index] = hasExternalPI(d?.reportData?.report?.events?.data, t.actorId);
    });
  }
  return result;
}

/** Até `n` tops sem Power Infusion de outra pessoa, na ordem em que vieram. */
export async function withoutExternalPI(tops: TopRanking[], n = TOPS_SHOWN): Promise<TopRanking[]> {
  if (n <= 0 || tops.length === 0) return [];
  const out: TopRanking[] = [];
  const waveSize = Math.max(n * 2, PI_BATCH);
  for (let offset = 0; offset < tops.length && out.length < n; offset += waveSize) {
    const wave = tops.slice(offset, offset + waveSize);
    const batches: TopRanking[][] = [];
    for (let i = 0; i < wave.length; i += PI_BATCH) batches.push(wave.slice(i, i + PI_BATCH));
    const flags = (await mapPool(batches, WCL_CONCURRENCY, checkExternalPIBatch)).flat();
    for (let i = 0; i < wave.length && out.length < n; i++) {
      if (!flags[i]) out.push(wave[i]);
    }
  }
  return out;
}

const TABLE_QUERY = `query Table($code: String!, $fight: Int!, $source: Int!, $type: TableDataType!, $start: Float!, $end: Float!) {
  reportData { report(code: $code) { table(fightIDs: [$fight], sourceID: $source, dataType: $type, startTime: $start, endTime: $end) } }
}`;

// gráfico do site (dano/cura por intervalo, com os pets): a linha do tempo do top no modo solo
const GRAPH_QUERY = `query Graph($code: String!, $fight: Int!, $source: Int!, $type: GraphDataType!, $start: Float!, $end: Float!) {
  reportData { report(code: $code) { graph(fightIDs: [$fight], sourceID: $source, dataType: $type, startTime: $start, endTime: $end) } }
}`;

/** Janela da linha do tempo do núcleo (TIMELINE_MS). */
const BUCKET_MS = 5_000;

/**
 * Gráfico do Warcraft Logs -> dano por janela de 5s desde o início do fight. As séries vêm em
 * "por segundo" a cada `pointInterval` ms; com uma série "Total" usa só ela, senão soma todas
 * (player e pets).
 */
export function graphTimeline(json: any, fightStart: number, durationMs: number): number[] {
  const series: any[] = json?.data?.series ?? json?.series ?? [];
  const total = series.find((x) => /^total$/i.test(String(x?.name ?? '')));
  const use = total ? [total] : series;
  const n = Math.ceil(durationMs / BUCKET_MS);
  const out = new Array<number>(n).fill(0);
  for (const se of use) {
    const interval = Number(se?.pointInterval) || 1000;
    const start = Number(se?.pointStart ?? fightStart);
    (se?.data ?? []).forEach((v: any, i: number) => {
      const [t, rate] = Array.isArray(v) ? [Number(v[0]), Number(v[1])] : [start + i * interval, Number(v)];
      const k = Math.floor((t - fightStart) / BUCKET_MS);
      if (k >= 0 && k < n && Number.isFinite(rate)) out[k] += (rate * interval) / 1000;
    });
  }
  return out.map(Math.round);
}

/** Tempo vivo do nosso player: a parte da luta que dá para comparar. */
const windowOf = (me: Sample) => Math.max(30_000, me.player.aliveMs ?? me.pull.analyzedMs);

/** COMBATANT_INFO do WCL -> nosso Setup. */
export function parseCombatantInfo(ci: any): Setup | null {
  if (!ci) return null;
  const st = (k: string) => Number(ci.stats?.[k]?.min ?? ci.stats?.[k] ?? 0) || 0;
  const gear: any[] = Array.isArray(ci.gear) ? ci.gear : [];
  const items: GearItem[] = gear.flatMap((g, i) =>
    g?.id
      ? [
          {
            slot: Number(g.slot ?? i),
            itemId: Number(g.id),
            ilvl: Number(g.itemLevel) || 0,
            enchant: Number(g.permanentEnchant) || null,
            gems: Array.isArray(g.gems) ? g.gems.map((x: any) => Number(x?.id)).filter(Boolean) : [],
          },
        ]
      : [],
  );
  const talents: [number, number, number][] = (Array.isArray(ci.talentTree) ? ci.talentTree : [])
    .filter((t: any) => t?.id)
    .map((t: any) => [Number(t.nodeID) || 0, Number(t.id), Number(t.rank) || 1]);
  return {
    stats: {
      strength: st('Strength'),
      agility: st('Agility'),
      stamina: st('Stamina'),
      intellect: st('Intellect'),
      crit: st('Crit'),
      haste: st('Haste'),
      mastery: st('Mastery'),
      versatility: st('Versatility'),
      leech: st('Leech'),
      avoidance: st('Avoidance'),
      speed: st('Speed'),
    },
    itemLevel: gearItemLevel(gear) ?? 0,
    items,
    talents,
  };
}

/** Média de ilvl como no jogo (sem camisa/tabardo; arma de duas mãos conta duas vezes). */
export function gearItemLevel(gear: any): number | null {
  if (!Array.isArray(gear)) return null;
  const items = gear.map((g, i) => ({ slot: Number(g?.slot ?? i), ilvl: Number(g?.itemLevel) || 0 })).filter((g) => g.ilvl > 0 && g.slot !== 3 && g.slot !== 18 && g.slot !== 17);
  if (items.length === 0) return null;
  let total = items.reduce((a, g) => a + g.ilvl, 0);
  if (!items.some((g) => g.slot === 16)) total += items.find((g) => g.slot === 15)?.ilvl ?? 0;
  return total / 16;
}

/** O que identifica o top e os links dele. */
export interface TopSource extends WclFightRef {
  server: string;
  /** us, eu, kr, tw, cn */
  region: string;
  amount: number;
}

/** `buffs`: os buffs curtos que o top se deu (para comparar as decisões; o top não tem leitura de rotação). */
export type TopSample = Sample & { source: TopSource; buffs: BuffTrace[] };

/**
 * Buffs que o próprio player se deu, em mudanças de cargas (ms desde o início do fight). O
 * `refreshbuff` não muda cargas.
 */
export function auraChanges(events: any[], actorId: number, startTime: number, names: Map<number, string>): AuraChange[] {
  const out: AuraChange[] = [];
  for (const e of events) {
    if (Number(e?.sourceID) !== actorId || Number(e?.targetID) !== actorId || !e.abilityGameID) continue;
    const stacks = e.type === 'applybuff' ? Number(e.stack ?? 1) : e.type === 'applybuffstack' || e.type === 'removebuffstack' ? Number(e.stack ?? 0) : e.type === 'removebuff' ? 0 : null;
    if (stacks == null) continue;
    const id = Number(e.abilityGameID);
    out.push({ t: Number(e.timestamp) - startTime, id, name: names.get(id) ?? `Spell ${id}`, stacks });
  }
  return out;
}

/** Um player num fight do Warcraft Logs: o bastante para os links (o fight, o filtro dele e trechos). */
export interface WclFightRef {
  code: string;
  fightId: number;
  actorId: number;
  /** início do fight em ms desde o começo do report (os trechos do link contam daí) */
  fightStart: number;
  name: string;
}

export type WclView = 'damage-done' | 'healing';

/**
 * O fight filtrado no player; com `from`/`to` (ms desde o início do fight), só aquele trecho — o
 * mesmo `start`/`end` que o site grava ao selecionar um pedaço do gráfico.
 */
export function wclRangeUrl(f: WclFightRef, type: WclView, from?: number, to?: number): string {
  const q = new URLSearchParams({ fight: String(f.fightId), type, source: String(f.actorId) });
  if (from != null && to != null) {
    q.set('start', String(Math.round(f.fightStart + from)));
    q.set('end', String(Math.round(f.fightStart + to)));
  }
  return `https://www.warcraftlogs.com/reports/${f.code}?${q}`;
}

/** Nome do reino na URL do Raider.IO e do Warcraft Logs: "Moon Guard" -> "moon-guard", "Mal'Ganis" -> "malganis". */
export const realmSlug = (realm: string) => realm.toLowerCase().replace(/['’]/g, '').trim().replace(/\s+/g, '-');

export type ProfileSite = 'raiderio' | 'wcl';

/**
 * O perfil do player no Raider.IO e no Warcraft Logs (que mostra as redes dele quando ele cadastrou;
 * nenhuma API expõe isso, então o app não linka rede social). Não cobrem a China.
 */
export function profileUrls(p: { name: string; server: string; region: string }): { site: ProfileSite; url: string }[] {
  const out: { site: ProfileSite; url: string }[] = [];
  const region = p.region.toLowerCase();
  if (['us', 'eu', 'kr', 'tw'].includes(region) && p.server) {
    const path = `${region}/${realmSlug(p.server)}/${encodeURIComponent(p.name)}`;
    out.push({ site: 'raiderio', url: `https://raider.io/characters/${path}` });
    out.push({ site: 'wcl', url: `https://www.warcraftlogs.com/character/${path}` });
  }
  return out;
}

/**
 * Os dois fights lado a lado na comparação do próprio Warcraft Logs (vale para reports diferentes).
 * Com `from`/`to` (ms desde o início do fight), o mesmo trecho nos dois: `start`/`end` levam um
 * valor por log, cada um contado do começo do próprio report.
 */
export function wclCompareUrl(a: WclFightRef, b: WclFightRef, type: WclView, from?: number, to?: number): string {
  const q = new URLSearchParams({ fight: `${a.fightId},${b.fightId}`, type, source: `${a.actorId},${b.actorId}` });
  if (from != null && to != null) {
    const at = (f: WclFightRef, ms: number) => Math.round(f.fightStart + ms);
    q.set('start', `${at(a, from)},${at(b, from)}`);
    q.set('end', `${at(a, to)},${at(b, to)}`);
  }
  return `https://www.warcraftlogs.com/reports/compare/${a.code}/${b.code}?${q}`;
}
export const wowAnalyzerUrl = (s: Pick<TopSource, 'code' | 'fightId' | 'name'>) =>
  `https://wowanalyzer.com/report/${s.code}/${s.fightId}/${encodeURIComponent(s.name)}/standard`;

/** Casts (só `cast`, sem `begincast`) em ms desde o início do fight, agrupados por habilidade. */
export function groupCasts(events: any[], startTime: number, names: Map<number, string>): SpellCasts[] {
  const by = new Map<number, number[]>();
  for (const e of events) {
    if (e?.type !== 'cast' || !e.abilityGameID) continue;
    const id = Number(e.abilityGameID);
    (by.get(id) ?? by.set(id, []).get(id)!).push(Number(e.timestamp) - startTime);
  }
  return [...by].map(([spellId, times]) => ({ spellId, name: names.get(spellId) ?? `Spell ${spellId}`, times }));
}

/** Linhas da tabela de dano/cura de uma fonte. */
export function tableAmounts(json: any): SpellAmount[] {
  const entries: any[] = json?.data?.entries ?? [];
  return entries
    .filter((e) => e?.guid && Number(e.total) > 0)
    .map((e) => ({ spellId: Number(e.guid), name: String(e.name ?? ''), amount: Number(e.total), pet: false }))
    .sort((a, b) => b.amount - a.amount);
}

/** A parte da luta que dá para comparar com o nosso pull: arredondada a 5s, para servir a pulls parecidos. */
export const compareCut = (me: Sample) => Math.ceil(windowOf(me) / 5000) * 5000;

/** Você morreu antes do fim: até onde ler o top para fechar a janela em que você morreu (null = não precisa). */
export function beyondCut(me: Sample): number | null {
  const to = Math.min(compareCut(me) + BURST_WINDOW_MS, me.pull.analyzedMs);
  return !isHealer(me.player) && to > compareCut(me) ? to : null;
}

/**
 * DPS e tank: os eventos do top passam pelo mesmo núcleo que lê a nossa noite, então ele vem com tudo o
 * que o nosso player tem (rotação, críticos, bursts, tempo parado). Baixa uma vez; outro corte só refaz a conta.
 */
async function loadReference(top: TopRanking, report: any, fight: any, actor: any, me: Sample, index: number): Promise<TopSample> {
  const details = report.playerDetails?.data?.playerDetails ?? report.playerDetails?.playerDetails ?? {};
  // o tank bate no boss a luta toda e gera poucos eventos (um DPS de DoT chega a 80% do download)
  const mate = [...(details.tanks ?? []), ...(details.dps ?? [])].find((p: any) => p?.name && p.name !== top.name)?.name ?? '';
  const fullMs = Number(fight.endTime) - Number(fight.startTime);
  const { playerDetails: _, ...forCore } = report;
  const upTo = async (cutMs: number): Promise<Sample> => {
    const got = await invoke<Pull>('wcl_reference', { report: forCore, fightId: top.fightId, name: top.name, mate, cutMs, tzHours: 0 });
    const found = got.players.find((p) => shortName(p.name) === top.name && (!!p.casts?.length || p.damageDone > 0));
    if (!found) throw new Error(messagesOf(wclMsg).actorMissing(top.name));
    const player: PlayerStats = {
      ...found,
      guid: `wcl:${top.code}-${top.fightId}:${actor.id}`,
      name: `${top.name}-${top.server}`,
      specId: found.specId ?? me.player.specId,
      class: found.class ?? me.player.class,
      setup: found.setup ?? parseCombatantInfo(top.combatantInfo),
    };
    // só o que é dele: os eventos dos outros não vieram, então mortes e mecânicas da raide não valem
    return { pull: { ...me.pull, id: -1 - index, pullNumber: 0, success: !!fight.kill, durationMs: fullMs, analyzedMs: cutMs, cutoffT: null, players: [player], deaths: [] }, player };
  };
  const cutMs = Math.min(fullMs, compareCut(me));
  const sample = await upTo(cutMs);
  // depois da primeira leitura, para achar os eventos guardados
  const further = Math.min(fullMs, beyondCut(me) ?? 0);
  const beyond = further > cutMs ? await upTo(further).catch(() => undefined) : undefined;
  return {
    ...sample,
    beyond,
    buffs: sample.player.rotation?.buffs ?? [],
    source: { code: top.code, fightId: top.fightId, actorId: Number(actor.id), fightStart: Number(fight.startTime), name: top.name, server: top.server, region: top.region, amount: top.amount },
  };
}

/** Baixa o fight do top e monta a amostra no formato do nosso log. */
export async function loadTop(top: TopRanking, me: Sample, index: number): Promise<TopSample> {
  const key = `${top.code}-${top.fightId}`;
  const report = await queryFight(top);
  const fight = report?.fights?.[0];
  if (!fight) throw new Error(messagesOf(wclMsg).topFightMissing);
  const actor = findActor(report, top);
  if (!actor) throw new Error(messagesOf(wclMsg).actorMissing(top.name));
  if (!isHealer(me.player)) return loadReference(top, report, fight, actor, me, index);
  const names = new Map<number, string>((report.masterData?.abilities ?? []).map((a: any) => [Number(a.gameID), String(a.name)]));

  const fullMs = Number(fight.endTime) - Number(fight.startTime);
  // mesma janela do nosso tempo vivo (arredondada a 5s, para o cache servir a pulls parecidos):
  // compara a mesma parte da luta, sem o execute e as fases que o wipe não viu
  const durationMs = Math.min(fullMs, compareCut(me));
  const range = { code: top.code, fight: top.fightId, source: actor.id, start: fight.startTime, end: fight.startTime + durationMs };
  const limit = createLimiter(WCL_CONCURRENCY);
  const lquery = <T>(q: string, variables: Record<string, unknown>, cacheKey?: string) => limit(() => query<T>(q, variables, cacheKey));
  let failed = false;
  const stopOnError = <T>(p: Promise<T>): Promise<T> =>
    p.catch((e) => {
      failed = true;
      throw e;
    });

  // healer daqui para baixo: as 5 consultas independentes rodam em paralelo (até WCL_CONCURRENCY)
  const [events, buffEvents, table, graph, takenTable] = await Promise.all([
    stopOnError(
      (async () => {
        const list: any[] = [];
        let start: number | null = fight.startTime;
        for (let page = 0; start != null && page < 10 && !failed; page++) {
          const d = await lquery<any>(CASTS_QUERY, { code: top.code, fight: top.fightId, source: actor.id, start, end: fight.endTime }, `casts2-${key}-${actor.id}-${page}`);
          const ev = d?.reportData?.report?.events;
          list.push(...(ev?.data ?? []));
          start = ev?.nextPageTimestamp ?? null;
        }
        return list;
      })(),
    ),
    // buffs que ele se deu (procs, janelas de cooldown): sem eles, só não dá para comparar as decisões
    (async () => {
      const list: any[] = [];
      let bstart: number | null = fight.startTime;
      for (let page = 0; bstart != null && page < 10 && !failed; page++) {
        const d = await lquery<any>(BUFFS_QUERY, { code: top.code, fight: top.fightId, source: actor.id, start: bstart, end: fight.endTime }, `buffs-${key}-${actor.id}-${page}`).catch(() => null);
        if (!d) break;
        const ev = d?.reportData?.report?.events;
        list.push(...(ev?.data ?? []));
        bstart = ev?.nextPageTimestamp ?? null;
      }
      return list;
    })(),
    stopOnError(lquery<any>(TABLE_QUERY, { ...range, type: 'Healing' }, `table2-${key}-${actor.id}-h-${durationMs}`)),
    // modo solo: dano ao longo do fight e dano tomado por habilidade (falha aqui não impede a comparação)
    lquery<any>(GRAPH_QUERY, { ...range, type: 'Healing' }, `graph-${key}-${actor.id}-h-${durationMs}`).catch(() => null),
    lquery<any>(TABLE_QUERY, { ...range, type: 'DamageTaken' }, `taken-${key}-${actor.id}-${durationMs}`).catch(() => null),
  ]);
  const amounts = tableAmounts(table?.reportData?.report?.table);
  const timeline = graph ? graphTimeline(graph?.reportData?.report?.graph, Number(fight.startTime), durationMs) : [];
  const taken = tableAmounts(takenTable?.reportData?.report?.table).map((x) => ({ spellId: x.spellId, name: x.name, source: '', amount: x.amount, hits: 0 }));

  const details = report.playerDetails?.data?.playerDetails ?? report.playerDetails?.playerDetails ?? {};
  const detail = [...(details.dps ?? []), ...(details.healers ?? []), ...(details.tanks ?? [])].find((p: any) => p?.id === actor.id);
  const setup = parseCombatantInfo(detail?.combatantInfo ?? top.combatantInfo);
  const total = amounts.reduce((a, x) => a + x.amount, 0) || (top.amount * durationMs) / 1000;
  const casts = groupCasts(events, Number(fight.startTime), names)
    .map((c) => ({ ...c, times: c.times.filter((t) => t <= durationMs) }))
    .filter((c) => c.times.length > 0);

  const player: PlayerStats = {
    ...me.player,
    guid: `wcl:${key}:${actor.id}`,
    name: `${top.name}-${top.server}`,
    damageDone: 0,
    healingDone: total,
    dps: 0,
    hps: total / (durationMs / 1000),
    deaths: 0,
    defensivesUsed: [],
    takenByAbility: taken,
    interruptLog: [],
    interrupts: 0,
    interruptAttempts: 0,
    casts,
    damageBySpell: [],
    healingBySpell: amounts,
    aliveMs: durationMs,
    setup,
    // a leitura da rotação do top não vem do WCL (não herda a sua)
    rotation: undefined,
    damageTimeline: [],
    healingTimeline: timeline,
  };
  const pull: Pull = {
    ...me.pull,
    id: -1 - index,
    pullNumber: 0,
    success: !!fight.kill,
    // duração real do kill (a janela comparada está em analyzedMs)
    durationMs: fullMs,
    analyzedMs: durationMs,
    cutoffT: null,
    players: [player],
    deaths: [],
  };
  const castList = casts.flatMap((c) => c.times.map((t) => ({ t, id: c.spellId })));
  const buffs = buffTraces(auraChanges(buffEvents, Number(actor.id), Number(fight.startTime), names), castList, durationMs);
  return { pull, player, buffs, source: { code: top.code, fightId: top.fightId, actorId: Number(actor.id), fightStart: Number(fight.startTime), name: top.name, server: top.server, region: top.region, amount: top.amount } };
}

// ---- o próprio pull no WCL (links do WoWAnalyzer)

const REPORT_FIGHTS_QUERY = `query Fights($code: String!, $encounter: Int!) {
  reportData { report(code: $code) { startTime fights(encounterID: $encounter) { id startTime endTime difficulty kill } masterData { actors(type: "Player") { id name server } } } }
}`;

export interface OwnFight {
  fightId: number;
  /** início do fight em ms desde o começo do report */
  fightStart: number;
  actors: { id: number; name: string; server: string }[];
}

/**
 * Qual fight do report é este pull: pelo horário (±2 min), senão pela ordem das tentativas
 * do boss na dificuldade (a numeração "Wipe N" do WCL conta os pulls curtos).
 */
export function matchFight(report: any, pull: Pull): number | null {
  const diff = WCL_DIFFICULTY[pull.difficultyId];
  const fights: any[] = (report?.fights ?? []).filter((f: any) => !diff || f.difficulty === diff);
  if (fights.length === 0) return null;
  const base = Number(report.startTime) || 0;
  const byTime = fights.find((f) => Math.abs(base + Number(f.startTime) - pull.startMs) <= 120_000);
  if (byTime) return Number(byTime.id);
  return Number(fights[pull.pullNumberAll - 1]?.id) || null;
}

export async function ownFight(code: string, pull: Pull): Promise<OwnFight | null> {
  // o report ainda pode receber pulls (log ao vivo): cache por dia
  const d = await query<any>(REPORT_FIGHTS_QUERY, { code, encounter: pull.encounterId }, `own-${code}-${pull.encounterId}-${today()}`);
  const report = d?.reportData?.report;
  const fightId = matchFight(report, pull);
  if (fightId == null) return null;
  const fightStart = Number(report.fights.find((f: any) => Number(f.id) === fightId)?.startTime) || 0;
  return { fightId, fightStart, actors: (report.masterData?.actors ?? []).map((a: any) => ({ id: Number(a.id), name: String(a.name), server: String(a.server ?? '') })) };
}
