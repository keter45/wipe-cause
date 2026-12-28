// Resumo da noite: causas dos wipes, placar dos players (vilões e mocinhos) e downtime.
// Tudo derivado do LogReport; nenhum dado novo do núcleo.

import type { Pull } from '../types';
import { assignmentsFor } from './assignments';
import { analyzePull, lowestBossHp, type Verdict } from './verdict';
import { bestPull, progressLabel } from './phases';
import { blameFactor, mechanicMistakes, PERSONAL_BLAME, playerMistakes } from './blame';
import { scorePull, type PlayerScore } from './score';
import { deathKey, massDeathKeys } from './massDeaths';
import { median } from './stats';

/** Intervalo entre trys acima disso vira "pausa" (break, troca de boss, reset de estratégia). */
export const BREAK_MS = 10 * 60_000;

/** Boss + dificuldade: a unidade dos resumos (causas e placar não se misturam entre bosses). */
export const bossKey = (p: Pull) => `${p.encounterName} · ${p.difficultyName}`;

export interface BossGroup {
  key: string;
  pulls: Pull[];
}

/** Cache por execução para evitar recalcular `analyzePull` e `scorePull` no mesmo pull. */
export interface PullAnalysis {
  verdict: Verdict;
  scores: Map<string, PlayerScore>;
}
export type PullAnalysisCache = Map<Pull, PullAnalysis>;

export function getPullAnalysis(p: Pull, cache?: PullAnalysisCache): PullAnalysis {
  const hit = cache?.get(p);
  if (hit) return hit;
  const assignments = assignmentsFor(p);
  const verdict = analyzePull(p, assignments);
  const scores = scorePull(p, assignments, verdict);
  const entry: PullAnalysis = { verdict, scores };
  cache?.set(p, entry);
  return entry;
}

/** Pulls por boss, na ordem em que o boss apareceu na noite. */
export function groupByBoss(pulls: Pull[]): BossGroup[] {
  const m = new Map<string, Pull[]>();
  for (const p of pulls) {
    const k = bossKey(p);
    const arr = m.get(k);
    if (arr) arr.push(p);
    else m.set(k, [p]);
  }
  return [...m.entries()].map(([key, ps]) => ({ key, pulls: ps }));
}

/** Peso de cada erro de mecânica pela severidade da regra. */
const SEVERITY_WEIGHT: Record<string, number> = { wipe: 3, major: 2, minor: 0.5, none: 0 };


export interface Gap {
  after: Pull;
  before: Pull;
  ms: number;
  isBreak: boolean;
}

export interface Cause {
  key: string;
  name: string;
  /** nome da regra, quando `name` é um apelido */
  original?: string;
  /** wipes em que foi o gatilho */
  triggers: number;
  /** mortes atribuídas à mecânica */
  deaths: number;
  /** falhas somadas nas regras do boss */
  failures: number;
}

export interface PlayerNight {
  guid: string;
  name: string;
  class: string | null;
  role: string | null;
  pulls: number;
  deaths: number;
  /** mortes entre as decisivas do pull (antes da cascata) */
  decisiveDeaths: number;
  /** erros de mecânica (hits evitáveis, stacks, alcance...) */
  mechanicErrors: number;
  mechanicErrorsWeighted: number;
  /** mortes decisivas sem defensivo tendo um disponível */
  deathsNoDefensive: number;
  interrupts: number;
  /** pulls em que casts interrompíveis passaram e o player, que podia, não cortou nada */
  idleInterruptPulls: number;
  /** ajudas em mecânica (soaks) */
  assists: number;
  /** pulls sem morte decisiva e sem erro de mecânica */
  cleanPulls: number;
  avgDps: number;
  avgHps: number;
  villainScore: number;
  heroScore: number;
  /** nota média (0-100) nos pulls em que jogou */
  avgScore: number;
  /** parse médio do Warcraft Logs nos kills da noite (0-100); null = sem kill ou sem parse buscado */
  avgPerf: number | null;
}

/**
 * Quem jogou ao menos essa fração dos pulls conta como da raide (entra em destaques, alertas e
 * tabelas); quem entrou em poucos fica de fora. A mesma nos cartões, na Evolução e na gravidade das mortes.
 */
export const REGULAR_SHARE = 0.3;

/** Mínimo de pulls para contar como da raide, de `total` pulls. */
export const regularMin = (total: number) => Math.max(1, Math.ceil(total * REGULAR_SHARE));

/** Os players da raide na noite, da menor nota média para a maior. */
export const regularPlayers = (s: NightSummary) => s.players.filter((x) => x.pulls >= regularMin(s.pulls.length)).sort((a, b) => a.avgScore - b.avgScore);

export interface NightSummary {
  pulls: Pull[];
  wipes: number;
  kills: number;
  /** o melhor pull: o primeiro kill; sem kill, o wipe que mais avançou (fase, depois vida). `label` = "Kill" ou "P3 82.2%" */
  best: { pull: Pull; hp: number; label: string } | null;
  startMs: number;
  endMs: number;
  totalMs: number;
  combatMs: number;
  downtimeMs: number;
  gaps: Gap[];
  /** média/mediana só dos intervalos entre trys (sem as pausas) */
  avgGapMs: number;
  medianGapMs: number;
  longestGap: Gap | null;
  causes: Cause[];
  players: PlayerNight[];
}


export function summarizeNight(allPulls: Pull[], analysisCache?: PullAnalysisCache): NightSummary {
  const pulls = [...allPulls].sort((a, b) => a.startMs - b.startMs);
  const end = (p: Pull) => p.startMs + p.durationMs;

  // ---- tempo e downtime
  const gaps: Gap[] = [];
  for (let i = 1; i < pulls.length; i++) {
    const ms = Math.max(0, pulls[i].startMs - end(pulls[i - 1]));
    gaps.push({ after: pulls[i - 1], before: pulls[i], ms, isBreak: ms >= BREAK_MS });
  }
  const tryGaps = gaps.filter((g) => !g.isBreak).map((g) => g.ms);
  const startMs = pulls[0]?.startMs ?? 0;
  const endMs = pulls.length ? Math.max(...pulls.map(end)) : 0;
  const combatMs = pulls.reduce((n, p) => n + p.durationMs, 0);

  // ---- causas
  const causes = new Map<string, Cause>();
  const cause = (key: string, name: string) => {
    if (!causes.has(key)) causes.set(key, { key, name, triggers: 0, deaths: 0, failures: 0 });
    return causes.get(key)!;
  };
  for (const p of pulls) {
    if (p.trigger && !p.success) cause(p.trigger.key, p.trigger.name).triggers++;
    // mortes depois do corte ("ignorar após N mortes") não entram
    for (const d of p.deaths) if (d.causedBy && !d.ignored) cause(d.causedBy.key, d.causedBy.name).deaths++;
    for (const m of p.mechanics) {
      if (m.failures === 0 || m.severity === 'none') continue;
      const c = cause(m.key, m.name);
      c.failures += mechanicMistakes(m);
      if (m.originalName && m.originalName !== m.name) c.original = m.originalName;
    }
  }

  // ---- players
  const acc = new Map<string, PlayerNight & { dpsSum: number; hpsSum: number; scoreSum: number; perfSum: number; perfPulls: number }>();
  for (const p of pulls) {
    const { verdict, scores } = getPullAnalysis(p, analysisCache);
    const decisive = new Set(verdict.decisiveDeaths.map((d) => `${d.guid}:${d.t}`));
    // mortes num mass wipe não contam para o player
    const mass = massDeathKeys(p.deaths);
    const massByGuid = new Map<string, number>();
    const decisiveGuids = new Set<string>();
    for (const d of p.deaths) {
      if (!d.ignored && mass.has(deathKey(d))) massByGuid.set(d.guid, (massByGuid.get(d.guid) ?? 0) + 1);
      if (decisive.has(`${d.guid}:${d.t}`)) decisiveGuids.add(d.guid);
    }
    const passedInterruptible = p.enemySpells.some((e) => e.interruptible && e.casts > 0);
    const errorsThisPull = new Map<string, number>();
    const roleOf = new Map(p.players.map((x) => [x.guid, x.role]));

    for (const m of p.mechanics) {
      for (const mp of m.players) {
        const a = get(mp.guid, mp.name);
        if (mp.credit) {
          if (m.kind !== 'interrupt') a.assists += mp.count; // interrupts já contam à parte
          continue;
        }
        if (!PERSONAL_BLAME.has(m.kind)) continue;
        const n = playerMistakes(m, mp);
        a.mechanicErrors += n;
        a.mechanicErrorsWeighted += n * (SEVERITY_WEIGHT[m.severity] ?? 0) * blameFactor(m, roleOf.get(mp.guid));
        errorsThisPull.set(mp.guid, (errorsThisPull.get(mp.guid) ?? 0) + n);
      }
    }

    for (const ps of p.players) {
      const a = get(ps.guid, ps.name);
      a.class ??= ps.class;
      a.role ??= ps.role;
      a.pulls++;
      a.deaths += Math.max(0, ps.deaths - (massByGuid.get(ps.guid) ?? 0));
      a.interrupts += ps.interrupts;
      a.dpsSum += ps.dps;
      a.hpsSum += ps.hps;
      a.scoreSum += scores.get(ps.guid)?.score ?? 100;
      const perf = scores.get(ps.guid)?.perf;
      if (perf != null) {
        a.perfSum += perf;
        a.perfPulls++;
      }
      if (passedInterruptible && ps.canInterrupt && ps.interrupts === 0) a.idleInterruptPulls++;
      if (!decisiveGuids.has(ps.guid) && !errorsThisPull.get(ps.guid)) a.cleanPulls++;
    }

    for (const d of p.deaths) {
      if (!decisive.has(`${d.guid}:${d.t}`)) continue;
      const a = get(d.guid, d.name);
      a.decisiveDeaths++;
      if (d.defensivesRecent.length === 0 && d.defensivesAvailable.length > 0) a.deathsNoDefensive++;
    }
  }

  function get(guid: string, name: string) {
    let a = acc.get(guid);
    if (!a) {
      a = {
        guid, name, class: null, role: null, pulls: 0, deaths: 0, decisiveDeaths: 0, mechanicErrors: 0,
        mechanicErrorsWeighted: 0, deathsNoDefensive: 0, interrupts: 0, idleInterruptPulls: 0, assists: 0,
        cleanPulls: 0, avgDps: 0, avgHps: 0, villainScore: 0, heroScore: 0, avgScore: 0, avgPerf: null, dpsSum: 0, hpsSum: 0, scoreSum: 0, perfSum: 0, perfPulls: 0,
      };
      acc.set(guid, a);
    }
    return a;
  }

  const players: PlayerNight[] = [...acc.values()]
    .filter((a) => a.pulls > 0)
    .map(({ dpsSum, hpsSum, scoreSum, perfSum, perfPulls, ...a }) => {
      const out: PlayerNight = { ...a, avgDps: dpsSum / a.pulls, avgHps: hpsSum / a.pulls, avgScore: scoreSum / a.pulls, avgPerf: perfPulls ? perfSum / perfPulls : null };
      out.villainScore = 3 * a.decisiveDeaths + a.mechanicErrorsWeighted + a.deathsNoDefensive + 0.5 * a.idleInterruptPulls;
      // pulls limpos decidem; interrupts e ajudas só desempatam
      out.heroScore = a.cleanPulls / a.pulls + (a.interrupts + a.assists) / 1e6;
      return out;
    });

  const wipes = pulls.filter((p) => !p.success);
  const top = bestPull(pulls);
  const best = top ? { pull: top, hp: lowestBossHp(top) ?? 100, label: progressLabel(top) } : null;

  return {
    pulls,
    wipes: wipes.length,
    kills: pulls.length - wipes.length,
    best,
    startMs,
    endMs,
    totalMs: endMs - startMs,
    combatMs,
    downtimeMs: gaps.reduce((n, g) => n + g.ms, 0),
    gaps,
    avgGapMs: tryGaps.length ? tryGaps.reduce((a, b) => a + b, 0) / tryGaps.length : 0,
    medianGapMs: median(tryGaps) ?? 0,
    longestGap: gaps.reduce<Gap | null>((b, g) => (!b || g.ms > b.ms ? g : b), null),
    causes: [...causes.values()].sort((a, b) => b.triggers - a.triggers || b.deaths - a.deaths || b.failures - a.failures),
    players,
  };
}

export const topBy = <T,>(xs: T[], score: (x: T) => number, n = 3) =>
  [...xs].filter((x) => score(x) > 0).sort((a, b) => score(b) - score(a)).slice(0, n);
