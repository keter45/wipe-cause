// Por que a referência bate mais: a diferença de dano por segundo entre dois da mesma spec dividida em
// causas que somam o total. docs/designs/burst-comparison.md, "As quatro causas".
//
// Para cada lado: D = dano por segundo vivo, n = casts por segundo das habilidades do guia, B = D sem o bônus
// do crítico. A razão D₁/D₂ é o produto de quatro razões (ritmo, casts, crítico, força); em logaritmo elas
// somam, e cada uma vira a sua parte da diferença.

import type { PlayerStats, SpellAmount } from '../types';
import { POWER_INFUSION } from './cooldowns';
import { damageBetween } from './bursts';
import { castsOf, combatPotions, comparableCast, compareRotation, detectCooldowns, isHealer, SECONDARY, statSplit, type Sample } from './performance';

export type CauseKey = 'rhythm' | 'casts' | 'crit' | 'power' | 'hits';

/** Um número seu ao lado do da referência. `better`: qual lado é bom (null = só contexto). */
export interface Fact {
  key: 'idle' | 'gap' | 'moving' | 'cpm' | 'score' | 'spell' | 'procs' | 'mainCd' | 'critRate' | 'critStat' | 'critBurst' | 'critShare' | 'ilvl' | 'stat' | 'burstShare' | 'potions' | 'infusion';
  you: number;
  ref: number;
  kind: 'rate' | 'secs' | 'perMin' | 'count' | 'points';
  better: 'more' | 'less' | null;
  spell?: { spellId: number; name: string };
  /** o status secundário (fact 'stat') */
  stat?: string;
}

export interface Cause {
  key: CauseKey;
  /** a parte da diferença, em dano por segundo: negativo = custou, positivo = a seu favor */
  perSec: number;
  facts: Fact[];
  /** crítico: a diferença cabe no acaso ('luck') ou os dois têm status de crítico diferente ('stats') */
  tag?: 'luck' | 'stats';
}

export interface CauseSplit {
  you: number;
  ref: number;
  /** (you − ref) / ref */
  diff: number;
  causes: Cause[];
}

/** Augmentation: boa parte do dano dela é creditada aos aliados. */
export const AUGMENTATION = 1473;
/** Com menos disto do dano da referência saindo de habilidade do guia, a causa Casts não é confiável (specs de pet). */
export const MIN_COVERAGE = 0.5;
/** Status de crítico mais perto que isto (relativo) conta como igual. */
const SAME_STAT = 0.05;
/** O crítico dobra o golpe: metade do dano dele é bônus. */
const CRIT_BONUS = 0.5;

const aliveMs = (s: Sample) => Math.max(1, s.player.aliveMs ?? s.pull.analyzedMs);
const sum = <T,>(list: T[], f: (x: T) => number) => list.reduce((n, x) => n + f(x), 0);

interface GuideSpell {
  ids: Set<number>;
  name: string;
  casts: number;
  /** dano das linhas com o nome do cast, sem o bônus do crítico */
  base: number;
}

const baseOf = (s: SpellAmount) => s.amount - (s.critAmount ?? 0) * CRIT_BONUS;

/** As habilidades do guia de cada um. O robô não marca as dele: valem as que o outro lado conhece. */
function guideIds(...ps: PlayerStats[]): Set<number> {
  const out = new Set<number>();
  for (const p of ps) {
    for (const c of p.casts ?? []) if (c.guide) out.add(c.spellId);
    const r = p.rotation;
    for (const s of [...(r?.prioritySt ?? []), ...(r?.priorityAoe ?? []), ...(r?.cooldowns ?? [])]) out.add(s.spellId);
  }
  return out;
}

function guideSpells(p: PlayerStats, guide: Set<number>): GuideSpell[] {
  const by = new Map<string, GuideSpell>();
  for (const c of p.casts ?? []) {
    if (!guide.has(c.spellId)) continue;
    const g = by.get(c.name) ?? { ids: new Set<number>(), name: c.name, casts: 0, base: 0 };
    g.ids.add(c.spellId);
    g.casts += c.times.length;
    by.set(c.name, g);
  }
  // o golpe costuma ter outro id que o cast: casa pelo nome, dentro do mesmo log
  for (const d of p.damageBySpell ?? []) {
    const g = by.get(d.name);
    if (g) g.base += baseOf(d);
  }
  return [...by.values()];
}

const total = (p: PlayerStats) => Math.max(1, p.damageDone);
const critAmount = (p: PlayerStats) => sum(p.damageBySpell ?? [], (s) => s.critAmount ?? 0);
const hits = (p: PlayerStats) => sum(p.damageBySpell ?? [], (s) => s.hits ?? 0);
const crits = (p: PlayerStats) => sum(p.damageBySpell ?? [], (s) => s.crits ?? 0);

/** A análise do player tem os críticos (as antigas não têm). */
export const hasCrits = (p: PlayerStats) => hits(p) > 0;

/** Quanto o dano oscila só pela sorte do crítico (um desvio), como fração do dano: golpe grande pesa mais. */
function critNoise(p: PlayerStats): number {
  let v = 0;
  for (const s of p.damageBySpell ?? []) {
    if (!s.hits) continue;
    const rate = (s.crits ?? 0) / s.hits;
    v += s.hits * (baseOf(s) / s.hits) ** 2 * rate * (1 - rate);
  }
  return Math.sqrt(v) / total(p);
}

/** As parcelas de `you − ref` na proporção dos logaritmos das razões (somam exatamente a diferença). */
const shareOf = (you: number, ref: number) => {
  const factor = Math.abs(you - ref) < 1e-9 * ref ? you : (you - ref) / Math.log(you / ref);
  return (ratio: number) => factor * Math.log(ratio);
};

/**
 * A diferença dividida em causas, da que mais custou para a que mais ajudou. `null` quando não dá para
 * dividir: healer, Augmentation, análise antiga (sem casts do guia) ou alguém sem dano. Sem os críticos de um
 * dos dois (o robô), o crítico não aparece e fica dentro de Força.
 */
export function splitCauses(me: Sample, ref: Sample): CauseSplit | null {
  const [a, b] = [me.player, ref.player];
  if (isHealer(a) || a.specId === AUGMENTATION || a.damageDone <= 0 || b.damageDone <= 0) return null;
  const [sa, sb] = [aliveMs(me) / 1000, aliveMs(ref) / 1000];
  const guide = guideIds(a, b);
  const [ga, gb] = [guideSpells(a, guide), guideSpells(b, guide)];
  const [na, nb] = [sum(ga, (g) => g.casts), sum(gb, (g) => g.casts)];
  if (na === 0 || nb === 0) return null;

  const [you, other] = [a.damageDone / sa, b.damageDone / sb];
  const share = shareOf(you, other);
  const rhythm = share(na / sa / (nb / sb));

  const withCrit = hasCrits(a) && hasCrits(b);
  const bonus = (p: PlayerStats) => total(p) / Math.max(1, total(p) - critAmount(p) * CRIT_BONUS);
  const crit = withCrit ? share(bonus(a) / bonus(b)) : 0;

  // a sua escolha e a dela, as duas com o dano por cast dela
  const perCast = (g: GuideSpell) => {
    const same = gb.find((x) => [...g.ids].some((id) => x.ids.has(id))) ?? gb.find((x) => x.name === g.name);
    return same && same.casts > 0 ? same.base / same.casts : 0;
  };
  const mix = sum(ga, (g) => g.casts * perCast(g)) / na;
  const own = sum(gb, (g) => g.base) / nb;
  const covered = (own * nb) / Math.max(1, total(b) - (withCrit ? critAmount(b) * CRIT_BONUS : 0));
  const rest = you - other - rhythm - crit;

  const causes: Cause[] = [{ key: 'rhythm', perSec: rhythm, facts: rhythmFacts(me, ref, na / sa, nb / sb) }];
  const cds = detectCooldowns([me, ref]);
  if (covered >= MIN_COVERAGE && mix > 0) {
    const casts = share(mix / own);
    causes.push({ key: 'casts', perSec: casts, facts: castFacts(me, ref, cds) });
    causes.push({ key: 'power', perSec: rest - casts, facts: powerFacts(me, ref) });
  } else causes.push({ key: 'hits', perSec: rest, facts: [...castFacts(me, ref, cds).slice(0, 2), ...powerFacts(me, ref).slice(0, 2)] });
  if (withCrit) causes.push({ key: 'crit', perSec: crit, facts: critFacts(me, ref), tag: critTag(a, b, crit / other) });
  causes.sort((x, y) => x.perSec - y.perSec);
  return { you, ref: other, diff: (you - other) / other, causes };
}

/** `effect`: o efeito do crítico, como fração do dano da referência. */
function critTag(a: PlayerStats, b: PlayerStats, effect: number): Cause['tag'] {
  if (Math.abs(effect) < 0.005) return undefined;
  if (Math.abs(effect) <= 2 * Math.hypot(critNoise(a), critNoise(b))) return 'luck';
  const [x, y] = [a.setup?.stats.crit ?? 0, b.setup?.stats.crit ?? 0];
  return x > 0 && y > 0 && Math.abs(x - y) / Math.max(x, y) >= SAME_STAT && x > y === effect > 0 ? 'stats' : undefined;
}

// ---- os números de cada causa

const both = <T,>(f: (s: Sample) => T | null | undefined, me: Sample, ref: Sample, make: (you: T, ref: T) => Fact): Fact[] => {
  const [x, y] = [f(me), f(ref)];
  return x == null || y == null ? [] : [make(x, y)];
};

const idleShare = (s: Sample) => (s.player.rotation ? s.player.rotation.downtimeMs / aliveMs(s) : null);
const movingShare = (s: Sample) => (s.player.moveTimeline?.length ? sum(s.player.moveTimeline, (x) => x) / aliveMs(s) : null);

function rhythmFacts(me: Sample, ref: Sample, you: number, other: number): Fact[] {
  return [
    ...both(idleShare, me, ref, (y, r) => ({ key: 'idle', you: y, ref: r, kind: 'rate', better: 'less' })),
    { key: 'gap', you: 1 / you, ref: 1 / other, kind: 'secs', better: 'less' },
    ...both(movingShare, me, ref, (y, r) => ({ key: 'moving', you: y, ref: r, kind: 'rate', better: null })),
    { key: 'cpm', you: you * 60, ref: other * 60, kind: 'perMin', better: 'more' },
  ];
}

/** Quanto dos procs se perdeu, em média, nas checagens do guia que valem para os dois (as mesmas da lista de acertos). */
function procsLost(s: Sample, common: Set<string>): number | null {
  const list = procChecks(s).filter((f) => common.has(f.id));
  return list.length ? sum(list, (f) => 1 - f.rate) / list.length : null;
}
const procChecks = (s: Sample) => (s.player.rotation?.findings ?? []).filter((f) => f.kind === 'proc');

function castFacts(me: Sample, ref: Sample, cds: ReturnType<typeof detectCooldowns>): Fact[] {
  const out: Fact[] = both((s) => s.player.rotation?.score, me, ref, (y, r) => ({ key: 'score', you: y, ref: r, kind: 'points', better: 'more' }));
  // a habilidade com a maior falta, em dano que ela rende para a referência
  const worst = compareRotation(me, ref, cds)
    .filter((r) => r.refShare != null && r.refCpm > r.mineCpm && comparableCast(me, ref, r.spellId, r.name))
    .sort((x, y) => lack(y) - lack(x))[0];
  if (worst && lack(worst) >= 1) out.push({ key: 'spell', you: worst.mineCpm, ref: worst.refCpm, kind: 'perMin', better: 'more', spell: { spellId: worst.spellId, name: worst.name } });
  const mine = new Set(procChecks(me).map((f) => f.id));
  const common = new Set(procChecks(ref).filter((f) => mine.has(f.id)).map((f) => f.id));
  out.push(...both((s) => procsLost(s, common), me, ref, (y, r) => ({ key: 'procs', you: y, ref: r, kind: 'rate', better: 'less' })));
  const main = mainCooldown(ref) ?? mainCooldown(me);
  if (main) {
    const until = commonMs(me, ref);
    const uses = (s: Sample) => castsOf(s.player).find((c) => c.spellId === main.spellId || c.name === main.name)?.times.filter((t) => t < until).length ?? 0;
    out.push({ key: 'mainCd', you: uses(me), ref: uses(ref), kind: 'count', better: 'more', spell: main });
  }
  return out;
}

const lack = (r: { mineCpm: number; refCpm: number; refShare: number | null }) => ((r.refCpm - r.mineCpm) / Math.max(1e-9, r.refCpm)) * (r.refShare ?? 0);

/** Contagens só valem no tempo em que os dois estavam vivos (alguém da noite pode ter um pull mais longo). */
const commonMs = (me: Sample, ref: Sample) => Math.min(aliveMs(me), aliveMs(ref));

/** O cooldown que mais abre burst. */
function mainCooldown(s: Sample): { spellId: number; name: string } | null {
  const n = new Map<number, { spellId: number; name: string; n: number }>();
  for (const b of s.player.bursts ?? []) {
    const c = b.cooldowns[0];
    if (c) (n.get(c.spellId) ?? n.set(c.spellId, { spellId: c.spellId, name: c.name, n: 0 }).get(c.spellId)!).n++;
  }
  const best = [...n.values()].sort((x, y) => y.n - x.n)[0];
  return best ? { spellId: best.spellId, name: best.name } : null;
}

const rate = (c: number, h: number) => (h > 0 ? c / h : null);

function critFacts(me: Sample, ref: Sample): Fact[] {
  const inBursts = (s: Sample) => rate(sum(s.player.bursts ?? [], (b) => b.crits), sum(s.player.bursts ?? [], (b) => b.hits));
  return [
    // primeiro o que o ganho mede: um golpe forte que critica pesa mais que a taxa
    { key: 'critShare', you: critAmount(me.player) / total(me.player), ref: critAmount(ref.player) / total(ref.player), kind: 'rate', better: 'more' },
    ...both((s) => rate(crits(s.player), hits(s.player)), me, ref, (y, r) => ({ key: 'critRate', you: y, ref: r, kind: 'rate', better: 'more' })),
    ...both((s) => s.player.setup?.stats.crit || null, me, ref, (y, r) => ({ key: 'critStat', you: y, ref: r, kind: 'points', better: null })),
    ...both(inBursts, me, ref, (y, r) => ({ key: 'critBurst', you: y, ref: r, kind: 'rate', better: 'more' })),
  ];
}

function powerFacts(me: Sample, ref: Sample): Fact[] {
  const until = commonMs(me, ref);
  /** quanto do dano saiu dos bursts, no mesmo tempo de luta */
  const burstShare = (s: Sample) => {
    const list = (s.player.bursts ?? []).filter((b) => b.start < until);
    const all = damageBetween(s.player.damageTimeline, 0, until) ?? total(s.player);
    return list.length && all > 0 ? Math.min(1, sum(list, (b) => (b.end > until ? (damageBetween(s.player.damageTimeline, b.start, until) ?? b.damage) : b.damage)) / all) : null;
  };
  const out: Fact[] = both((s) => s.player.setup?.itemLevel || null, me, ref, (y, r) => ({ key: 'ilvl', you: y, ref: r, kind: 'points', better: 'more' }));
  const [ms, rs] = [me.player.setup, ref.player.setup];
  if (ms && rs) {
    // o crítico tem a causa dele
    const [x, y] = [statSplit(ms.stats), statSplit(rs.stats)];
    const worst = SECONDARY.map((s) => s.key).filter((k) => k !== 'crit' && y[k] > x[k]).sort((p, q) => y[q] - x[q] - (y[p] - x[p]))[0];
    if (worst) out.push({ key: 'stat', stat: worst, you: ms.stats[worst], ref: rs.stats[worst], kind: 'points', better: null });
  }
  out.push(
    ...both(burstShare, me, ref, (y, r) => ({ key: 'burstShare', you: y, ref: r, kind: 'rate', better: 'more' })),
  );
  const potions = (s: Sample) => sum(combatPotions(s), (c) => c.times.filter((t) => t < until).length);
  if (potions(me) + potions(ref) > 0) out.push({ key: 'potions', you: potions(me), ref: potions(ref), kind: 'count', better: 'more' });
  const pi = (s: Sample) => (s.player.buffsReceived ?? []).filter((b) => b.spellId === POWER_INFUSION && b.t < until).length;
  if (pi(me) !== pi(ref)) out.push({ key: 'infusion', you: pi(me), ref: pi(ref), kind: 'count', better: 'more', spell: { spellId: POWER_INFUSION, name: 'Power Infusion' } });
  return out;
}
