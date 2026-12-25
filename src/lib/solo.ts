// Modo solo: o pull, a noite e a evolução do ponto de vista de um player só.
//
// - "dano perdido": cada erro vira uma estimativa do quanto custou, para ordenar o que corrigir
//   primeiro (morte cedo, tempo parado, proc perdido, DoT fora do alvo; mecânica e cooldown sem
//   número, com peso fixo em segundos do próprio dano);
// - "onde a referência abriu vantagem": as janelas de 5s de dano lado a lado e os trechos com a
//   maior diferença, com o que cada um castou ali;
// - mecânicas do próprio player e dano que ele tomou muito mais que a referência.

import type { Death, Pull, PlayerStats, RotationFinding, RotationResult } from '../types';
import { extraHits, PERSONAL_BLAME, playerMistakes } from './blame';
import { bossKey } from './night';
import { CD_LATE_MS, COOLDOWN_MIN_GAP_MS, castsOf, combatPotions, comparableCast, compareCooldowns, compareRotation, isHealer, outputPerSec, pairUses, type CooldownInfo, type Sample } from './performance';
import type { BenchView } from './bench';
import type { DecisionFinding } from './decisions';
import { damageSource, wholeSecs } from './format';
import { meIn } from './mode';
import { messagesOf, tr } from '../i18n';
import { soloMsg } from './solo.i18n';
import { soloPullMsg } from '../components/SoloPullView.i18n';

/** Janela da linha do tempo do núcleo (TIMELINE_MS). */
export const BUCKET_MS = 5_000;

const aliveMs = (s: Sample) => Math.max(1, s.player.aliveMs ?? s.pull.analyzedMs);

// ---------------------------------------------------------------- dano perdido

export type LossKind = 'death' | 'downtime' | 'proc' | 'dot' | 'cooldown' | 'resource' | 'rotation' | 'mechanic' | 'avoidable';

export interface Loss {
  key: string;
  kind: LossKind;
  title: string;
  detail: string;
  tip: string;
  /** dano (ou cura) estimado que o erro custou; null = sem como estimar */
  lost: number | null;
  /** peso para ordenar, em segundos do próprio output */
  weightSec: number;
  /** mecânica: o nome, para agrupar o mesmo erro entre pulls */
  subject?: string;
  times: number[];
  spellId: number | null;
  /** você e a referência no mesmo número, para a barra (fração 0–1, contagem, por minuto ou segundos) */
  vs?: LossVs;
}

export interface LossVs {
  you: number;
  ref: number;
  kind: 'rate' | 'count' | 'perMin' | 'secs';
  /** `ref` é o máximo possível (usos do cooldown), não a referência */
  of?: boolean;
}

/** Peso fixo (s) quando não dá para estimar o dano: mecânica pela severidade, cooldown por uso perdido. */
const MECHANIC_SEC = { wipe: 60, major: 30, minor: 8, none: 0 } as const;
const COOLDOWN_USE_SEC = 12;
const FINDING_SEC = { high: 10, medium: 5, low: 2 } as const;

/** Dano médio por cast (sem auto-ataque): base para estimar o que um proc perdido valia. */
function damagePerCast(p: PlayerStats): number {
  const casts = (p.casts ?? []).filter((c) => c.spellId > 1).reduce((n, c) => n + c.times.length, 0);
  const out = isHealer(p) ? p.healingDone : p.damageDone;
  return casts > 0 ? out / casts : 0;
}

/** Dano de uma spell pelo id ou pelo nome (o DoT aparece com o id do debuff ou do cast). */
function spellAmount(p: PlayerStats, spellId: number | null, name: string): number {
  const list = (isHealer(p) ? p.healingBySpell : p.damageBySpell) ?? [];
  return list.filter((s) => s.spellId === spellId || s.name === name).reduce((n, s) => n + s.amount, 0);
}

/** "Flame Shock fora do alvo" -> "Flame Shock" */
const subject = (title: string) => title.replace(/ (fora do alvo|perdido|desperdiçad[oa]|parado)$/i, '');

/** Mortes do player que contam (antes do corte) e o que ainda faltava do pull. */
export function myDeaths(s: Sample) {
  const end = s.pull.cutoffT ?? s.pull.analyzedMs;
  return s.pull.deaths.filter((d) => d.guid === s.player.guid && !d.ignored).map((d) => ({ death: d, remainingMs: Math.max(0, end - d.t) }));
}

/** A primeira morte do player depois do corte ("ignorar após N mortes" ou call de wipe): não conta, mas ele não sobreviveu. */
export const lateDeath = (s: Sample): Death | null =>
  s.pull.deaths.filter((d) => d.guid === s.player.guid && d.ignored).sort((a, b) => a.t - b.t)[0] ?? null;

/**
 * Falhas de mecânica em que o player é o culpado (dano evitável, posicionamento, stacks...).
 * `mistakes`: quantos erros (a mesma conta das outras telas); `hits`: os acertos, quando são mais que os erros.
 */
export function myMechanicFailures(s: Sample) {
  return s.pull.mechanics
    .filter((m) => PERSONAL_BLAME.has(m.kind) && m.evaluated)
    .flatMap((m) => {
      const me = m.players.find((p) => p.guid === s.player.guid && !p.credit && p.count > 0);
      // a versão compacta do histórico (Evolução) vem sem `events`: fica só o firstT do player
      return me ? [{ mechanic: m, player: me, mistakes: playerMistakes(m, me), hits: extraHits(m, me), times: (m.events ?? []).filter((e) => e.player === s.player.name || e.player === s.player.guid).map((e) => e.t) }] : [];
    });
}

/** O que corrigir primeiro: os erros do pull ordenados pelo que custaram. */
export function losses(s: Sample, bench: BenchView | null = null): Loss[] {
  const t = messagesOf(soloMsg);
  const p = s.player;
  const ops = outputPerSec(s);
  const perCast = damagePerCast(p);
  const out: Loss[] = [];

  for (const { death, remainingMs } of myDeaths(s)) {
    if (remainingMs < 10_000) continue;
    const unused = death.defensivesAvailable.filter((d) => d.kind === 'personal').map((d) => d.name);
    const tips = [
      unused.length ? t.hadAvailable(unused.join(', ')) : null,
      !death.usedHealthstone && death.healthstoneKnown ? t.noHealthstone : null,
      !death.usedHealthPotion ? t.noPotion : null,
    ].filter(Boolean);
    const kb = death.killingBlow ? `${death.killingBlow.spellName} (${damageSource(death.killingBlow.source)})` : t.unknownCause;
    const lost = ops * (remainingMs / 1000);
    out.push({
      key: `death:${death.t}`,
      kind: 'death',
      title: t.diedEarly(wholeSecs(remainingMs)),
      detail: t.killingBlow(kb, death.causedBy?.name ?? null),
      tip: tips.length ? t.atTheTime(tips.join('; ')) : t.watchVideo,
      lost,
      weightSec: remainingMs / 1000,
      times: [death.t],
      spellId: death.killingBlow?.spellId ?? null,
    });
  }

  const r = p.rotation;
  for (const f of r?.findings ?? []) {
    const l = findingLoss(f, s, ops, perCast);
    if (l) out.push(withVs(l, f, s, bench));
  }

  for (const { mechanic: m, player: mp, mistakes: n, times } of myMechanicFailures(s)) {
    out.push({
      key: `mech:${m.key}`,
      kind: m.kind === 'avoidable_damage' ? 'avoidable' : 'mechanic',
      title: t.mechanicErrors(m.name, n),
      subject: m.name,
      detail: tr(mp.message) || tr(m.summary),
      tip: tr(m.tip),
      lost: null,
      weightSec: MECHANIC_SEC[m.severity] * Math.min(3, n),
      times: times.length ? times : mp.firstT != null ? [mp.firstT] : [],
      spellId: m.spellId,
    });
  }
  return out.sort((a, b) => b.weightSec - a.weightSec);
}

/** Do que cada título de checagem fala: o título diz o erro ("Divine Purpose perdido"), e a linha do que foi bem diz o contrário. */
const FINE: [RegExp, 'lost' | 'wasted' | 'onTarget' | 'used' | 'busy'][] = [
  [/^(?:tempo sem (?:castar|atacar|atirar)|time not (?:casting|attacking|shooting))$/i, 'busy'],
  [/ (?:perdid[oa]s?|lost)$/i, 'lost'],
  [/ (?:desperdiçad[oa]s?|wasted)$/i, 'wasted'],
  [/ (?:fora do alvo|off the target)$/i, 'onTarget'],
  [/ (?:parad[oa]s?|sitting)$/i, 'used'],
];

/** O que está certo, dito como acerto ("Divine Purpose: nenhum perdido"); título sem padrão conhecido: "<erro>: nenhuma vez". */
export function fineTitle(title: string): string {
  const t = messagesOf(soloMsg).fine;
  for (const [re, kind] of FINE) if (re.test(title)) return kind === 'busy' ? t.busy : t[kind](title.replace(re, ''));
  return t.none(title);
}

/** As checagens da rotação sem erro, para a linha de ✓: a checagem ou a habilidade que já está na lista de erros (`ls`) fica de fora. */
export const fineChecks = (r: RotationResult | null | undefined, ls: Loss[]): string[] => {
  const wrong = new Set(ls.map((l) => l.key));
  const spells = new Set(ls.map((l) => l.spellId));
  return (r?.findings ?? [])
    .filter((f) => f.count === 0 && f.id !== 'cooldowns' && !wrong.has(`rot:${f.id}`) && (f.spellId == null || !spells.has(f.spellId)))
    .map((f) => fineTitle(tr(f.title)));
};

function findingLoss(f: RotationFinding, s: Sample, ops: number, perCast: number): Loss | null {
  const base = { key: `rot:${f.id}`, title: tr(f.title), detail: tr(f.detail), tip: tr(f.tip), times: f.times, spellId: f.spellId };
  // análises antigas não têm o tipo: os ids padrão das rotações escritas resolvem o principal
  const kind = f.kind ?? (f.id === 'cooldowns' ? 'cooldown' : f.id === 'always_be_casting' ? 'downtime' : '');
  if (kind === 'downtime') {
    const r = s.player.rotation!;
    if (r.downtimeMs < 3000) return null;
    return { ...base, kind: 'downtime', lost: ops * (r.downtimeMs / 1000), weightSec: r.downtimeMs / 1000 };
  }
  if (f.count === 0) return null;
  if (kind === 'proc') {
    const lost = perCast * f.count;
    return { ...base, kind: 'proc', lost, weightSec: ops > 0 ? lost / ops : f.count };
  }
  if (kind === 'dot_uptime') {
    // dano do DoT no tempo em que estava no alvo, estendido ao tempo em que faltou
    const dmg = spellAmount(s.player, f.spellId, subject(typeof f.title === 'string' ? f.title : f.title.pt));
    const lost = f.rate > 0.05 ? dmg * ((1 - f.rate) / f.rate) : null;
    return { ...base, kind: 'dot', lost, weightSec: lost != null && ops > 0 ? lost / ops : FINDING_SEC[f.importance] };
  }
  if (kind === 'cooldown') {
    const missing = (s.player.rotation?.cooldowns ?? []).reduce((n, c) => n + Math.max(0, c.possible - c.casts), 0);
    if (missing === 0) return null;
    return { ...base, kind: 'cooldown', lost: null, weightSec: missing * COOLDOWN_USE_SEC };
  }
  if (kind === 'resource_waste') return { ...base, kind: 'resource', lost: null, weightSec: (1 - f.rate) * 60 };
  return { ...base, kind: 'rotation', lost: null, weightSec: FINDING_SEC[f.importance] * Math.min(3, f.count) * (1 - f.rate + 0.2) };
}

/** A barra do erro: o aproveitamento contra o dos tops do boss, ou os usos dos cooldowns contra os possíveis. */
function withVs(l: Loss, f: RotationFinding, s: Sample, bench: BenchView | null): Loss {
  if (l.kind === 'cooldown') {
    const cds = s.player.rotation?.cooldowns ?? [];
    const possible = cds.reduce((n, c) => n + c.possible, 0);
    return possible > 0 ? { ...l, vs: { you: cds.reduce((n, c) => n + Math.min(c.casts, c.possible), 0), ref: possible, kind: 'count', of: true } } : l;
  }
  const tops = bench?.checks[f.id];
  return tops != null ? { ...l, vs: { you: f.rate, ref: tops, kind: 'rate' } } : l;
}

/**
 * O que a referência (um log, ou os tops do boss pelo `bench`) mostra e a rotação não cobra: cooldown
 * com menos usos ou fora de hora, habilidade castada bem menos, decisão (proc, cooldown), mistura em
 * alvo único e AoE, aura mantida, poção de combate. Cada item vira um erro da lista "Para o próximo
 * pull", com peso fixo em segundos (não há como estimar o dano).
 */
export function referenceLosses(
  me: Sample,
  ref: Sample | null,
  cds: Map<number, CooldownInfo>,
  decisions: DecisionFinding[],
  bench: BenchView | null,
  who: string,
): Loss[] {
  const t = messagesOf(soloMsg);
  const out: Loss[] = [];
  const base = { detail: '', lost: null };
  if (ref) {
    for (const r of compareCooldowns(me, ref, cds).rows) {
      if (!r.core) continue; // utilidade de ocasião (Heroic Leap, Time Warp): sem alerta
      const short = r.gapMs != null && r.gapMs < COOLDOWN_MIN_GAP_MS;
      const fewer = r.ref.length - r.mine.length;
      if (fewer >= (short ? 2 : 1)) {
        const missed = pairUses(r.mine, r.ref).filter(([a]) => a == null).map(([, b]) => b!);
        out.push({
          ...base,
          key: `ref-cd:${r.name}`,
          kind: 'cooldown',
          title: t.fewerUses(r.name, fewer),
          tip: t.fewerUsesTip(who, r.ref.length),
          weightSec: fewer * COOLDOWN_USE_SEC,
          times: missed,
          spellId: r.spellId,
          vs: { you: r.mine.length, ref: r.ref.length, kind: 'count' },
        });
      } else if (!short && r.firstDelta != null && Math.abs(r.firstDelta) > CD_LATE_MS)
        out.push({
          ...base,
          key: `ref-cd-first:${r.name}`,
          kind: 'cooldown',
          title: t.firstUse(r.name, Math.round(Math.abs(r.firstDelta) / 1000), r.firstDelta > 0),
          tip: t.firstUseTip(who),
          weightSec: FINDING_SEC.low,
          times: r.mine.slice(0, 1),
          spellId: r.spellId,
          vs: { you: r.mine[0] / 1000, ref: r.ref[0] / 1000, kind: 'secs' },
        });
    }
    for (const r of compareRotation(me, ref, cds)) {
      if (r.flag !== 'missing' && r.flag !== 'low') continue;
      out.push({
        ...base,
        key: `ref-cpm:${r.name}`,
        kind: 'rotation',
        title: r.flag === 'missing' ? t.notUsed(r.name) : t.lowCpm(r.name),
        tip: t.cpmTip(who),
        weightSec: r.flag === 'missing' ? FINDING_SEC.medium : FINDING_SEC.low,
        times: [],
        spellId: r.spellId,
        vs: { you: r.mineCpm, ref: r.refCpm, kind: 'perMin' },
      });
    }
    if (combatPotions(ref).length > 0 && combatPotions(me).length === 0)
      out.push({ ...base, key: 'ref-potion', kind: 'rotation', title: t.noCombatPotion, tip: t.potionTip(who), weightSec: FINDING_SEC.low, times: [], spellId: null });
  }
  for (const d of decisions) {
    const spellId = 'buff' in d ? d.buff : d.spellId;
    const common = { ...base, key: `dec:${d.kind}:${spellId}`, weightSec: FINDING_SEC.medium, times: d.times, spellId };
    if (d.kind === 'proc_lost')
      out.push({ ...common, kind: 'proc', title: t.procLost(d.name), tip: t.spendWith(d.consumers.map((c) => c.name).join(', ')), vs: { you: 1 - d.you, ref: 1 - d.tops, kind: 'rate' } });
    else if (d.kind === 'proc_wait')
      out.push({ ...common, kind: 'proc', title: t.procWait(d.name), tip: t.procWaitTip(d.instead.name, d.consumers.map((c) => c.name).join(', ')), vs: { you: d.you, ref: d.tops, kind: 'count' } });
    else if (d.kind === 'cd_held')
      out.push({ ...common, kind: 'cooldown', title: t.cdHeld(d.name), tip: t.cdHeldTip, vs: { you: d.you / 1000, ref: d.tops / 1000, kind: 'secs' } });
    else out.push({ ...common, kind: 'cooldown', title: t.cdAlign(d.name, d.partnerName), tip: t.cdAlignTip(d.partnerName), vs: { you: d.you, ref: d.tops, kind: 'rate' } });
  }
  for (const c of bench?.context ?? []) {
    if (c.kind === 'mix')
      out.push({
        ...base,
        key: `ctx:${c.ctx}:${c.spellId}`,
        kind: 'rotation',
        title: t.ctxMix(c.name, c.ctx === 'aoe', c.tops > c.you),
        tip: t.ctxMixTip,
        weightSec: FINDING_SEC.low,
        times: [],
        spellId: c.spellId,
        vs: { you: c.you, ref: c.tops, kind: 'rate' },
      });
    else
      out.push({ ...base, key: `ctx:uptime:${c.id}`, kind: 'dot', title: t.ctxUptime(c.name), tip: t.ctxUptimeTip, weightSec: FINDING_SEC.low, times: [], spellId: c.id, vs: { you: c.you, ref: c.tops, kind: 'rate' } });
  }
  if (bench && bench.context == null)
    for (const m of bench.mix.slice(0, 4))
      out.push({
        ...base,
        key: `mix:${m.spellId}`,
        kind: 'rotation',
        title: t.ctxMix(m.name, null, m.tops > m.you),
        tip: t.ctxMixTip,
        weightSec: FINDING_SEC.low,
        times: [],
        spellId: m.spellId,
        vs: { you: m.you, ref: m.tops, kind: 'rate' },
      });
  for (const c of bench?.cooldowns ?? [])
    out.push({
      ...base,
      key: `bench-cd:${c.spellId}`,
      kind: 'cooldown',
      title: c.kind === 'held' ? t.cdHeld(c.name) : t.cdPull(c.name),
      tip: c.kind === 'held' ? t.cdHeldTip : t.cdPullTip,
      weightSec: FINDING_SEC.low,
      times: c.you != null ? [c.you] : [],
      spellId: c.spellId,
    });
  return out;
}

/**
 * Junta os erros do próprio pull com os que vêm da referência, sem repetir: o item da referência
 * sai quando a rotação já cobra a mesma habilidade no mesmo tipo de erro (o da rotação tem o custo
 * medido), ou quando é um cooldown que a checagem de cooldowns da rotação já mostra parado
 * (`coveredCds`). Entre os da referência, a mesma habilidade e o mesmo tipo entram uma vez.
 */
export function mergeLosses(own: Loss[], fromRef: Loss[], coveredCds: Iterable<number> = []): Loss[] {
  const seen = new Set(own.filter((l) => l.spellId != null).map((l) => `${l.kind}:${l.spellId}`));
  const cds = new Set(own.some((l) => l.kind === 'cooldown') ? coveredCds : []);
  const out = [...own];
  for (const l of fromRef) {
    const k = l.spellId != null ? `${l.kind}:${l.spellId}` : l.key;
    if (seen.has(k) || (l.kind === 'cooldown' && l.spellId != null && cds.has(l.spellId))) continue;
    seen.add(k);
    out.push(l);
  }
  return out.sort((a, b) => b.weightSec - a.weightSec);
}

/** Os cooldowns que a checagem da rotação já mostra com usos a menos (para `mergeLosses`). */
export const missedCooldowns = (s: Sample) => (s.player.rotation?.cooldowns ?? []).filter((c) => c.casts < c.possible).map((c) => c.spellId);

/** Os primeiros `n` erros à vista e o resto atrás do "Mais N". */
export function casesToFix(ls: Loss[], n = 3): { top: Loss[]; rest: Loss[] } {
  return { top: ls.slice(0, n), rest: ls.slice(n) };
}

// ---------------------------------------------------------------- onde a referência abriu vantagem

export const timelineOf = (p: PlayerStats) => (isHealer(p) ? p.healingTimeline : p.damageTimeline) ?? [];

export interface AdvantageWindow {
  startMs: number;
  endMs: number;
  mine: number;
  ref: number;
  /** casts de cada um no trecho (ms desde o início do trecho) */
  myCasts: { spellId: number; name: string; t: number }[];
  refCasts: { spellId: number; name: string; t: number }[];
  /** você morreu antes do fim do trecho */
  deadAt: number | null;
}

export const castsIn = (p: PlayerStats, from: number, to: number) =>
  castsOf(p)
    .flatMap((c) => c.times.filter((t) => t >= from && t < to).map((t) => ({ spellId: c.spellId, name: c.name, t: t - from })))
    .filter((c) => c.spellId > 1)
    .sort((a, b) => a.t - b.t);

/**
 * Trechos (de `span` janelas) em que a referência fez mais que você, maiores primeiro e sem
 * sobrepor. Compara pelo tempo desde o pull, até onde as duas linhas do tempo vão. `skip`: intervalos
 * comparados de outro jeito (os bursts da referência, por ordem); um trecho com metade ou mais neles não conta.
 */
export function advantageWindows(me: Sample, ref: Sample, span = 3, count = 3, skip: [number, number][] = []): AdvantageWindow[] {
  const [a, b] = [timelineOf(me.player), timelineOf(ref.player)];
  const n = Math.min(a.length, b.length);
  if (n < span) return [];
  const scored: { i: number; gap: number }[] = [];
  for (let i = 0; i + span <= n; i++) {
    const [from, to] = [i * BUCKET_MS, (i + span) * BUCKET_MS];
    const covered = skip.reduce((s, [x, y]) => s + Math.max(0, Math.min(y, to) - Math.max(x, from)), 0);
    if (covered >= (to - from) / 2) continue;
    let gap = 0;
    for (let k = i; k < i + span; k++) gap += b[k] - a[k];
    scored.push({ i, gap });
  }
  scored.sort((x, y) => y.gap - x.gap);
  const picked: number[] = [];
  for (const { i, gap } of scored) {
    if (gap <= 0 || picked.length >= count) break;
    if (picked.every((j) => Math.abs(j - i) >= span)) picked.push(i);
  }
  const death = myDeaths(me)[0]?.death.t ?? null;
  return picked.map((i) => {
    const [from, to] = [i * BUCKET_MS, (i + span) * BUCKET_MS];
    const sum = (v: number[]) => v.slice(i, i + span).reduce((x, y) => x + y, 0);
    return {
      startMs: from,
      endMs: to,
      mine: sum(a),
      ref: sum(b),
      myCasts: castsIn(me.player, from, to),
      refCasts: castsIn(ref.player, from, to),
      deadAt: death != null && death < to ? death : null,
    };
  });
}

/**
 * Habilidades que contam na comparação de casts: as que dão dano/cura para um dos dois ou estão na
 * rotação (fora movimento, trinket, consumível, utilidade e racial que um dos dois não tem).
 */
export function relevantSpells(me: Sample, ref: Sample): Set<string> {
  const out = new Set<string>();
  const both = [me.player, ref.player];
  for (const p of both) {
    for (const s of [...(p.damageBySpell ?? []), ...(p.healingBySpell ?? [])]) out.add(s.name);
    for (const s of [...(p.rotation?.prioritySt ?? []), ...(p.rotation?.priorityAoe ?? []), ...(p.rotation?.cooldowns ?? [])]) out.add(s.name);
  }
  for (const p of both) for (const c of castsOf(p)) if (!comparableCast(me, ref, c.spellId, c.name)) out.delete(c.name);
  return out;
}

/** O que mais diferencia os casts de um trecho: spells que a referência usou mais vezes. */
export function castDiff(w: AdvantageWindow, relevant?: Set<string>): { spellId: number; name: string; mine: number; ref: number }[] {
  const m = new Map<string, { spellId: number; name: string; mine: number; ref: number }>();
  for (const c of w.myCasts) (m.get(c.name) ?? m.set(c.name, { spellId: c.spellId, name: c.name, mine: 0, ref: 0 }).get(c.name)!).mine++;
  for (const c of w.refCasts) (m.get(c.name) ?? m.set(c.name, { spellId: c.spellId, name: c.name, mine: 0, ref: 0 }).get(c.name)!).ref++;
  return [...m.values()].filter((x) => x.ref - x.mine >= 1 && (!relevant || relevant.has(x.name))).sort((x, y) => y.ref - y.mine - (x.ref - x.mine)).slice(0, 4);
}

// ---------------------------------------------------------------- dano tomado a mais que a referência

export interface TakenRow {
  spellId: number;
  name: string;
  source: string;
  /** por minuto vivo */
  minePerMin: number;
  refPerMin: number;
  /** fração do seu dano tomado */
  share: number;
}

/** Habilidades em que você tomou bem mais dano (por minuto vivo) que a referência: candidatas a evitáveis. */
export function takenMoreThan(me: Sample, ref: Sample, ratio = 2, minShare = 0.03): TakenRow[] {
  const total = me.player.takenByAbility.reduce((n, x) => n + x.amount, 0) || 1;
  const [ma, ra] = [aliveMs(me) / 60_000, aliveMs(ref) / 60_000];
  const refBy = new Map<string, number>();
  for (const x of ref.player.takenByAbility) refBy.set(x.name, (refBy.get(x.name) ?? 0) + x.amount);
  const mine = new Map<string, TakenRow>();
  for (const x of me.player.takenByAbility) {
    if (x.spellId <= 1) continue; // corpo a corpo
    const row = mine.get(x.name) ?? { spellId: x.spellId, name: x.name, source: x.source, minePerMin: 0, refPerMin: (refBy.get(x.name) ?? 0) / ra, share: 0 };
    row.minePerMin += x.amount / ma;
    row.share += x.amount / total;
    mine.set(x.name, row);
  }
  return [...mine.values()].filter((r) => r.share >= minShare && r.minePerMin >= ratio * Math.max(1, r.refPerMin)).sort((a, b) => b.minePerMin - b.refPerMin - (a.minePerMin - a.refPerMin));
}

// ---------------------------------------------------------------- noite e evolução

export interface SoloPull {
  pull: Pull;
  player: PlayerStats;
  output: number;
  score: number | null;
  died: number | null;
  /** morte depois do corte (não conta) */
  diedLate: number | null;
  mechFails: number;
  losses: Loss[];
}

export interface SoloBoss {
  key: string;
  encounterId: number;
  pulls: SoloPull[];
  best: SoloPull | null;
  /** erros que aparecem em metade ou mais dos pulls (2+) */
  recurring: { key: string; title: string; kind: LossKind; pulls: number; spellId: number | null; tip: string }[];
}

export function soloPull(pull: Pull, chosen: string | null): SoloPull | null {
  const player = meIn(pull, chosen);
  if (!player) return null;
  const s = { pull, player };
  const ls = losses(s);
  return {
    pull,
    player,
    output: outputPerSec(s),
    score: player.rotation?.score ?? null,
    died: myDeaths(s)[0]?.death.t ?? null,
    diedLate: lateDeath(s)?.t ?? null,
    mechFails: myMechanicFailures(s).reduce((n, f) => n + f.mistakes, 0),
    losses: ls,
  };
}

/** Por boss: os seus pulls, o melhor e os erros que se repetem. */
export function soloNight(pulls: Pull[], chosen: string | null): SoloBoss[] {
  const groups = new Map<string, SoloPull[]>();
  for (const p of pulls) {
    if (p.dungeon) continue;
    const sp = soloPull(p, chosen);
    if (!sp) continue;
    groups.set(bossKey(p), [...(groups.get(bossKey(p)) ?? []), sp]);
  }
  return [...groups.entries()].map(([key, ps]) => {
    const best = [...ps].sort((a, b) => b.output - a.output)[0] ?? null;
    const seen = new Map<string, { key: string; title: string; kind: LossKind; pulls: number; spellId: number | null; tip: string }>();
    for (const sp of ps) {
      for (const l of new Set(sp.losses.map((x) => recurringKey(x)))) {
        const ex = sp.losses.find((x) => recurringKey(x) === l)!;
        const cur = seen.get(l) ?? { key: l, title: recurringTitle(ex), kind: ex.kind, pulls: 0, spellId: ex.spellId, tip: ex.tip };
        cur.pulls++;
        seen.set(l, cur);
      }
    }
    const recurring = [...seen.values()].filter((r) => r.pulls >= 2 && r.pulls >= ps.length / 2).sort((a, b) => b.pulls - a.pulls);
    return { key, encounterId: ps[0].pull.encounterId, pulls: ps, best, recurring };
  });
}

/** Referência justa: viveu pelo menos esta fração do seu tempo vivo (um pull curto só tem o burst do começo). */
export const FAIR_ALIVE = 0.6;
export const fairReference = (me: Sample, s: Sample) => (s.player.aliveMs ?? s.pull.analyzedMs) >= FAIR_ALIVE * aliveMs(me);

/** Mortes viram uma chave só (a hora muda de pull para pull). */
const recurringKey = (l: Loss) => (l.kind === 'death' ? 'death' : l.key);
const recurringTitle = (l: Loss) => (l.kind === 'death' ? messagesOf(soloMsg).diesBeforeEnd : (l.subject ?? l.title));

export interface SoloNightPoint {
  id: string;
  title: string;
  raidStartMs: number;
  pulls: number;
  bestOutput: number;
  /** mediana do aproveitamento da rotação */
  score: number | null;
  deathsPerPull: number;
  mechPerPull: number;
}

/** Um boss ao longo das noites salvas: o seu melhor output, rotação, mortes e erros por pull. */
export function soloEvolution(nights: { id: string; title: string; raidStartMs: number; pulls: Pull[] }[], boss: string, chosen: string | null): SoloNightPoint[] {
  const out: SoloNightPoint[] = [];
  for (const n of nights) {
    const sps = n.pulls.filter((p) => bossKey(p) === boss).flatMap((p) => soloPull(p, chosen) ?? []);
    if (!sps.length) continue;
    const scores = sps.map((x) => x.score).filter((x): x is number => x != null).sort((a, b) => a - b);
    out.push({
      id: n.id,
      title: n.title,
      raidStartMs: n.raidStartMs,
      pulls: sps.length,
      bestOutput: Math.max(...sps.map((x) => x.output)),
      score: scores.length ? scores[Math.floor(scores.length / 2)] : null,
      deathsPerPull: sps.filter((x) => x.died != null).length / sps.length,
      mechPerPull: sps.reduce((n2, x) => n2 + x.mechFails, 0) / sps.length,
    });
  }
  return out.sort((a, b) => a.raidStartMs - b.raidStartMs);
}

/** Bosses em que o personagem aparece nas noites salvas. */
export function soloBosses(nights: { pulls: Pull[] }[], chosen: string | null): { key: string; encounterId: number; nights: number }[] {
  const m = new Map<string, { key: string; encounterId: number; nights: number }>();
  for (const n of nights) {
    const keys = new Set(n.pulls.filter((p) => !p.dungeon && meIn(p, chosen)).map((p) => bossKey(p)));
    for (const k of keys) {
      const p = n.pulls.find((x) => bossKey(x) === k)!;
      const cur = m.get(k) ?? { key: k, encounterId: p.encounterId, nights: 0 };
      cur.nights++;
      m.set(k, cur);
    }
  }
  return [...m.values()].sort((a, b) => b.nights - a.nights);
}

/** Peso de uma perda sem estimativa de dano: alto, médio ou baixo (a tela do pull e o cartão Solo). */
export const costTier = (l: Pick<Loss, 'weightSec'>): 'high' | 'mid' | 'low' => (l.weightSec >= 25 ? 'high' : l.weightSec >= 8 ? 'mid' : 'low');

/** "custo alto" / "custo médio" / "custo baixo". */
export function costLabel(l: Pick<Loss, 'weightSec'>): string {
  const t = messagesOf(soloPullMsg);
  return { high: t.costHigh, mid: t.costMid, low: t.costLow }[costTier(l)];
}
