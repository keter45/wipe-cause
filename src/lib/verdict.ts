// Heurísticas genéricas de "por que deu wipe". Regras específicas de boss virão de encounters/*.yaml.

import type { Death, MechanicPlayer, MechanicResult, Pull, PullTrigger } from '../types';
import { mmss, shortName, damageSource } from './format';
import { assignmentsFor, checkAssignments, type Assignments } from './assignments';
import { spellIdByName } from './spells';
import { getMarks } from './marks';
import { extraHits, mechanicMistakes, PERSONAL_BLAME, playerMistakes } from './blame';
import { messagesOf, tr } from '../i18n';
import { verdictMsg } from './verdict.i18n';
import { progressLabel } from './phases';
import { deathKey, massDeathKeys } from './massDeaths';
import { triggerText, wipeCallText } from './wipeCall';

export type Severity = 'wipe' | 'major' | 'minor' | 'info';

export interface Finding {
  severity: Severity;
  title: string;
  detail?: string;
  /** guid do player envolvido, para destacar na lista de mortes */
  player?: string;
  /** habilidade do achado (ícone) */
  spellId?: number | null;
  /** mecânica marcada como foco da progressão */
  focus?: boolean;
  /** importância da mecânica dentro do boss (regra) */
  priority?: number;
  /** como evitar (dica da regra): fica atrás de um (i), não na linha */
  tip?: string;
  /** mecânica do achado (regra do boss): o menu de nível e apelido */
  mechanicKey?: string;
}

/** Até quantos culpados a mensagem de cada um vale a linha; acima disso, só os nomes. */
const DETAIL_MESSAGES_MAX = 2;
const DETAIL_NAMES_MAX = 4;

export interface Verdict {
  headline: string;
  /** só o motivo, sem o resultado ("Gatilho: …"), para onde ele já está no título; null no kill e no wipe sem mortes */
  cause: string | null;
  findings: Finding[];
  /** Mortes que aconteceram antes do efeito cascata (as que importam) */
  decisiveDeaths: Death[];
}

/** Quantas mortes contam como "decisivas" antes de considerar o resto como cascata. */
export function cascadeThreshold(p: Pull): number {
  const raid = p.players.length || p.groupSize || 20;
  return Math.max(2, Math.ceil(raid * 0.2));
}

const CASCADE_WINDOW_MS = 20_000;
const MAX_DECISIVE = 6;

/**
 * Mortes que importam: as isoladas antes da cascata + as 2 primeiras da cascata.
 * Cascata = primeira janela de 20s com `threshold` mortes ou mais.
 */
export function decisiveDeaths(sorted: Death[], threshold: number): Death[] {
  const start = cascadeStart(sorted, threshold);
  if (start < 0) return sorted.slice(0, threshold);
  const isolated = sorted.slice(0, start).slice(0, MAX_DECISIVE - 2);
  return [...isolated, ...sorted.slice(start, start + 2)];
}

function cascadeStart(sorted: Death[], threshold: number): number {
  return sorted.findIndex((d) => sorted.filter((x) => x.t >= d.t && x.t - d.t <= CASCADE_WINDOW_MS).length >= threshold);
}

/** Mortes até a cascata: todas as de antes dela e as 2 primeiras dela (sem cascata, todas). */
export function deathsUntilCascade(sorted: Death[], threshold: number): Death[] {
  const start = cascadeStart(sorted, threshold);
  return start < 0 ? sorted : sorted.slice(0, start + 2);
}

/** Abaixo disso o boss de uma fase anterior conta como morto (a vida pode parar em 1 ponto na troca). */
const PHASE_DEAD_PCT = 0.1;

/**
 * HP do boss no fim do pull: no corte ("ignorar após N mortes"), se houver; kill = 0. Boss de várias
 * fases: a vida dos bosses da fase em que o pull acabou (P2 = 69%, não o boss da P1 a 0%).
 */
export function lowestBossHp(p: Pull): number | null {
  if (p.success) return 0;
  const phase = p.cutoffT != null ? (p.phaseHpPctAtCutoff ?? p.phaseHpPct) : p.phaseHpPct;
  if (phase != null) return phase;
  const hps = p.bosses.map((b) => (p.cutoffT != null ? b.hpPctAtCutoff ?? b.hpPct : b.hpPct)).filter((x): x is number => x != null);
  // análise antiga (sem a vida por fase) de um pull que passou da primeira fase: o boss da P1 já
  // morreu (0%); vale o menor entre os que ainda estavam vivos
  const marks = (p.phaseMarks ?? []).filter((m) => p.cutoffT == null || m.t <= p.cutoffT);
  if (marks.length >= 2) {
    // sem nenhum boss vivo na lista (o da fase nem entrou nela): a vida da fase é desconhecida
    const alive = hps.filter((h) => h > PHASE_DEAD_PCT);
    return alive.length ? Math.min(...alive) : null;
  }
  return hps.length ? Math.min(...hps) : null;
}

/**
 * O que puxou o wipe, para o ícone na lista de pulls: o gatilho, quando ele explica as mortes
 * (2+ mortes ligadas a ele, ou a única morte). Mortes separadas sem uma causa comum: null.
 */
export function wipeCause(p: Pull): PullTrigger | null {
  if (p.success || !p.trigger) return null;
  const deaths = p.deaths.filter((d) => !d.ignored).length;
  return p.trigger.deaths >= 2 || deaths <= 1 ? p.trigger : null;
}

/** HP do boss mais baixo no fim do pull (depois da cascata), para referência. */
export function lowestBossHpAtEnd(p: Pull): number | null {
  // sem o corte: a vida no fim (da fase em que o pull acabou, num boss de várias fases)
  return lowestBossHp({ ...p, cutoffT: null });
}

/** A mecânica (regra do boss) de um achado: pela regra dele; achado sem regra (mortes), a da mesma habilidade que falhou. */
export const findingMechanic = (f: Pick<Finding, 'mechanicKey' | 'spellId'>, p: Pull): MechanicResult | undefined =>
  p.mechanics.find((m) => m.key === f.mechanicKey) ?? (f.spellId == null ? undefined : p.mechanics.find((m) => m.spellId === f.spellId && m.failures > 0));

export interface PullMistake {
  finding: Finding;
  spellId: number;
  name: string;
  /** jogadores que erraram */
  people: number;
  /** erros (ocorrências), a mesma conta das Métricas do grupo e da aba Mecânicas */
  times: number;
}

/** Os erros que pesaram no pull, um por habilidade: quantos jogadores e quantas vezes. */
export function pullMistakes(p: Pull, verdict: Pick<Verdict, 'findings' | 'decisiveDeaths'>, max = 5): PullMistake[] {
  const seen = new Set<number>();
  const out: PullMistake[] = [];
  for (const f of verdict.findings) {
    if (f.spellId == null || seen.has(f.spellId) || (f.severity !== 'wipe' && f.severity !== 'major')) continue;
    seen.add(f.spellId);
    const m = findingMechanic(f, p);
    const blamed = m ? m.players.filter((x) => !x.credit) : [];
    const byDeath = verdict.decisiveDeaths.filter((d) => d.killingBlow?.spellId === f.spellId);
    out.push({
      finding: f,
      spellId: f.spellId,
      name: m?.name ?? byDeath[0]?.killingBlow?.spellName ?? '',
      people: blamed.length || new Set(byDeath.map((d) => d.guid)).size,
      times: m ? mechanicMistakes(m) : byDeath.length,
    });
  }
  return out.slice(0, max);
}

/** O erro de um player: a mensagem da regra; com mais acertos que erros (a mensagem conta os acertos), os dois números. */
function mistakeText(m: MechanicResult, x: MechanicPlayer): string {
  const hits = extraHits(m, x);
  return hits != null ? messagesOf(verdictMsg).mistakesHits(shortName(x.name), playerMistakes(m, x), hits) : tr(x.message) || shortName(x.name);
}

/** `assignments`: escala de interrupts (padrão: a salva para o boss). */
export function analyzePull(p: Pull, assignments: Assignments = assignmentsFor(p)): Verdict {
  const t = messagesOf(verdictMsg);
  const findings: Finding[] = [];
  const deaths = [...p.deaths].sort((a, b) => a.t - b.t);
  // mass wipe (muita gente morrendo junto): consequência do wipe, não culpa de quem morreu. Essas
  // mortes não viram "morreu sem defensivo", "tank morreu" nem pesam na noite do player
  // todas as mortes: o corte de mortes marca como ignoradas as que vêm depois, mas o mass wipe é o mesmo
  const mass = massDeathKeys(deaths);
  // com "ignorar após N mortes" ligado, as decisivas são as N primeiras; senão, janela de cascata
  const decisive = (p.cutoffT != null ? deaths.filter((d) => !d.ignored) : decisiveDeaths(deaths, cascadeThreshold(p))).filter((d) => !mass.has(deathKey(d)));
  const bossHp = lowestBossHp(p);

  // 0. Regras do boss: falhas de mecânica graves entram primeiro (e as do foco, mesmo leves)
  for (const m of p.mechanics) {
    if (m.failures === 0 || m.severity === 'none' || (m.severity === 'minor' && !m.focus)) continue;
    // nas coletivas (soak, enrage...) a lista é de quem foi atingido, não de quem errou
    const blamed = PERSONAL_BLAME.has(m.kind) ? m.players.filter((x) => !x.credit) : [];
    findings.push({
      severity: m.severity === 'minor' ? 'major' : m.severity,
      focus: m.focus,
      priority: m.priority,
      spellId: m.spellId,
      mechanicKey: m.key,
      title: tr(m.summary) || t.mechanicPlayers(m.name, blamed.length),
      // poucos culpados: a mensagem de cada um (é específica); muitos: só os nomes
      detail:
        blamed.length === 0
          ? undefined
          : blamed.length <= DETAIL_MESSAGES_MAX
            ? blamed.map((x) => mistakeText(m, x)).join(' · ')
            : blamed
                .slice(0, DETAIL_NAMES_MAX)
                .map((x) => (playerMistakes(m, x) > 1 ? `${shortName(x.name)} (${playerMistakes(m, x)})` : shortName(x.name)))
                .join(', ') + (blamed.length > DETAIL_NAMES_MAX ? ` +${blamed.length - DETAIL_NAMES_MAX}` : ''),
      tip: tr(m.tip) || undefined,
    });
  }

  // 0b. Erros marcados à mão pelo raid leader (o que o log não prova)
  for (const mk of getMarks(p)) {
    findings.push({
      severity: mk.severity,
      spellId: mk.spellId ?? null,
      title: `${shortName(mk.name)}: ${mk.what}`,
      detail: t.markedByRaid(mk.t != null ? mmss(mk.t) : null),
      player: mk.guid,
    });
  }

  // 1. Mortes decisivas agrupadas pelo golpe final
  const byKiller = new Map<string, Death[]>();
  for (const d of decisive) {
    const key = d.killingBlowMechanic ?? d.killingBlow?.spellName ?? t.unknown;
    byKiller.set(key, [...(byKiller.get(key) ?? []), d]);
  }
  const ranked = [...byKiller.entries()].sort((a, b) => b[1].length - a[1].length);
  for (const [spell, ds] of ranked) {
    if (ds.length >= 2) {
      findings.push({
        severity: 'wipe',
        spellId: spellIdByName(p, spell) ?? ds[0].killingBlow?.spellId ?? null,
        title: t.firstDeathsBy(ds.length, spell),
        detail: ds.map((d) => `${shortName(d.name)} (${mmss(d.t)})`).join(', '),
      });
    }
  }

  // 2. Tank morrendo cedo costuma ser a causa direta
  for (const d of decisive.filter((d) => d.role === 'tank')) {
    findings.push({
      severity: 'wipe',
      spellId: d.killingBlow?.spellId ?? null,
      title: t.tankDied(shortName(d.name), mmss(d.t)),
      detail: d.killingBlow ? t.killingBlow(d.killingBlow.spellName, damageSource(d.killingBlow.source)) : undefined,
      player: d.guid,
    });
  }

  // 3. Sobrevivência de cada morte decisiva (uma vez por player, mesmo com battle rez)
  const seen = new Set<string>();
  for (const d of decisive) {
    if (seen.has(d.guid)) continue;
    seen.add(d.guid);
    const who = shortName(d.name);
    if (d.defensivesRecent.length === 0 && d.defensivesAvailable.length > 0) {
      findings.push({
        severity: 'major',
        title: t.noDefensive(who),
        detail: t.available(d.defensivesAvailable.map((a) => a.name).join(', ')),
        player: d.guid,
      });
    }
    const missing = [
      !d.usedHealthstone && d.healthstoneKnown ? t.healthstone : null,
      !d.usedHealthPotion ? t.healthPotion : null,
    ].filter((x): x is string => !!x);
    if (missing.length) {
      findings.push({ severity: 'minor', title: t.didNotUse(who, missing), player: d.guid });
    }
  }

  // 3b. Morte lenta: o player ficou muito tempo com pouca vida
  const seenSlow = new Set<string>();
  for (const d of decisive.filter((d) => d.deathKind === 'slow')) {
    if (seenSlow.has(d.guid)) continue;
    seenSlow.add(d.guid);
    const below = d.stats.belowHalfMs != null ? t.belowHalf(Math.round(d.stats.belowHalfMs / 1000)) : '';
    const heal = d.stats.healingPctOfMax10s != null ? t.healReceived(Math.round(d.stats.healingPctOfMax10s)) : '';
    findings.push({
      severity: d.stats.underhealed ? 'major' : 'minor',
      title: t.slowDeath(shortName(d.name), d.stats.underhealed),
      detail: [below, heal].filter(Boolean).join(' · '),
      player: d.guid,
    });
  }

  // 3c. Casts interrompíveis que passaram
  const passed = p.enemySpells.filter((e) => e.interruptible && e.casts > 0);
  if (passed.length) {
    const idle = p.players.filter((x) => x.canInterrupt && x.interrupts === 0).map((x) => shortName(x.name));
    // com escala: de quem era a vez em cada cast que passou
    const missed = new Map<string, number>();
    for (const m of p.mechanics.filter((m) => m.kind === 'interrupt')) {
      const groups = assignments.get(m.key);
      if (!groups?.length) continue;
      for (const k of checkAssignments(m, groups).kickers) if (k.missed) missed.set(k.name, (missed.get(k.name) ?? 0) + k.missed);
    }
    findings.push({
      severity: 'major',
      spellId: passed[0].spellId,
      title: t.castsPassed(
        passed.reduce((n, e) => n + e.casts, 0),
        passed.map((e) => `${e.name} ${e.casts}×`).join(', '),
      ),
      detail: missed.size ? t.missedTurn([...missed].map(([n, c]) => (c > 1 ? `${n} (${c})` : n)).join(', ')) : idle.length ? t.idle(idle.join(', ')) : undefined,
    });
  }

  // 4. Sem mortes relevantes e boss vivo: provavelmente dano (enrage/soft enrage) ou reset
  if (!p.success && deaths.length < 2 && bossHp != null && bossHp > 0) {
    findings.push({
      severity: 'info',
      title: t.fewDeaths(progressLabel(p)),
      detail: t.fewDeathsDetail,
    });
  }

  const first = deaths[0];
  let cause: string | null = null;
  // boss de várias fases: a fase e a vida dos bosses dela ("P3 82.2%")
  const boss = t.bossAt(bossHp != null ? progressLabel(p) : null);
  // call de wipe que cortou a análise: o que levou a ela explica o wipe melhor que a 1ª morte
  const call = p.success ? null : wipeCallText(p);
  if (p.success) {
    // o kill não tem motivo
  } else if (call && p.wipeCall) {
    cause = t.causeCall(mmss(p.wipeCall.t), p.wipeCall.trigger ? triggerText(p.wipeCall.trigger) : null);
  } else if (p.trigger) {
    const trig = p.trigger;
    cause = t.causeTrigger(trig.name, mmss(trig.t), trig.deaths);
  } else if (first) {
    cause = t.causeFirstDeath(shortName(first.name), first.killingBlow?.spellName ?? null, mmss(first.t));
  }
  const headline = p.success ? t.kill(mmss(p.durationMs), deaths.length) : cause ? t.wipe(boss, cause) : t.wipeNoDeaths(boss);

  const order: Record<Severity, number> = { wipe: 0, major: 1, minor: 2, info: 3 };
  // o foco da progressão vem antes de tudo; depois, pela gravidade e pela importância da mecânica no boss
  findings.sort((a, b) => Number(!!b.focus) - Number(!!a.focus) || order[a.severity] - order[b.severity] || (b.priority ?? 0) - (a.priority ?? 0));
  return { headline, cause: cause && cause[0].toUpperCase() + cause.slice(1), findings, decisiveDeaths: decisive };
}
