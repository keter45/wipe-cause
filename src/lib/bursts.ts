// Os bursts da luta, seus e os da referência, pareados por ordem (1º com 1º, 2º com 2º), e os momentos em que
// você mais perdeu dano. As janelas vêm somadas do núcleo (crates/wipe-core/src/bursts.rs).
// docs/designs/burst-comparison.md

import type { Burst, PlayerStats, Pull } from '../types';
import { BURST_WINDOW_MS, burstSide, isHealer, type BurstWindow, type Sample } from './performance';
import { advantageWindows, BUCKET_MS, castDiff, castsIn, relevantSpells, timelineOf, type AdvantageWindow } from './solo';

/** Diferença de horário entre os dois bursts que vale avisar. */
export const BURST_SHIFT_MS = 5_000;
/** O que se mostra antes do cooldown: o preparo da janela. */
export const BURST_LEAD_MS = 3_000;
/** Janela mais curta que a do outro por mais que isto: a luta (ou a vida) acabou no meio. */
const CUT_SLACK_MS = 1_500;

export interface BurstPair {
  /** 1, 2, 3… */
  n: number;
  mine: Burst | null;
  ref: Burst | null;
  /** seu início − o dela; null sem os dois */
  shiftMs: number | null;
  /** o dano de cada um na janela; de quem não usou, o dano dele no mesmo trecho (null = sem linha do tempo ali) */
  you: number | null;
  other: number | null;
  /** (you − other) / other */
  diff: number | null;
  /** a janela de um dos dois acabou antes (`cutShort`): o dano não se compara */
  cut: boolean;
}

const aliveMs = (s: Sample) => s.player.aliveMs ?? s.pull.analyzedMs;
/** A referência como as janelas a veem: um top vai além do corte quando você morreu (`beyond`). */
const whole = (s: Sample) => s.beyond ?? s;

type Span = Pick<Burst, 'start' | 'end'>;
const diesIn = (s: Sample, w: Span) => s.pull.deaths.some((d) => d.guid === s.player.guid && d.t >= w.start && d.t < w.end - CUT_SLACK_MS);
/** O mesmo horário no pull do outro, que pode acabar antes. */
const sameTime = (s: Sample, w: Span): Span => ({ start: w.start, end: Math.min(w.end, s.pull.analyzedMs) });

/**
 * A luta de um dos dois acabou no meio da janela, ou a referência morreu na dela: a diferença seria falsa. A
 * sua morte não corta: é ela que explica o dano a menos.
 */
const cutShort = (ref: Sample, mine: Span, theirs: Span) => Math.abs(mine.end - mine.start - (theirs.end - theirs.start)) > CUT_SLACK_MS || diesIn(ref, theirs);

/** O dano de um trecho pela linha do tempo de 5 s, proporcional nas pontas; null se ela não cobre o trecho. */
export function damageBetween(timeline: number[] | undefined, from: number, to: number): number | null {
  if (!timeline?.length || from >= timeline.length * BUCKET_MS) return null;
  let sum = 0;
  for (let i = Math.floor(from / BUCKET_MS); i * BUCKET_MS < to && i < timeline.length; i++) {
    const [a, b] = [Math.max(from, i * BUCKET_MS), Math.min(to, (i + 1) * BUCKET_MS)];
    sum += timeline[i] * ((b - a) / BUCKET_MS);
  }
  return sum;
}

/** A análise já lia bursts. Quem não usou nenhum também vem sem a lista: aí os golpes contados mostram que ela é nova. */
export const burstsRead = (p: PlayerStats) => !!p.bursts || (p.damageBySpell ?? []).some((s) => (s.hits ?? 0) > 0);

/** Os dois têm bursts lidos (análise nova, spec de dano). Uma lista vazia dos dois lados não compara nada. */
export const canPairBursts = (me: Sample, ref: Sample) =>
  !isHealer(me.player) && burstsRead(me.player) && burstsRead(ref.player) && (me.player.bursts?.length ?? 0) + (ref.player.bursts?.length ?? 0) > 0;

/** Os bursts pareados por ordem, até onde os dois estavam vivos. O que sobrar de um lado fica sem par. */
export function pairBursts(me: Sample, reference: Sample): BurstPair[] {
  const ref = whole(reference);
  const a = me.player.bursts ?? [];
  // o que a referência fez depois da sua morte (ou do fim do seu pull) não é um burst que você deixou de usar;
  // para faltar, metade da janela tem de caber no seu tempo vivo
  // (a janela pode estar cortada no fim do seu pull: a duração cheia é a da maior)
  const alive = aliveMs(me);
  const full = Math.max(0, ...[...a, ...(ref.player.bursts ?? [])].map((x) => x.end - x.start));
  const b = (ref.player.bursts ?? []).filter((x, i) => x.start + (i < a.length ? 0 : full / 2) < alive);
  return Array.from({ length: Math.max(a.length, b.length) }, (_, i) => {
    const [mine, theirs] = [a[i] ?? null, b[i] ?? null];
    const you = mine ? mine.damage : damageBetween(me.player.damageTimeline, theirs!.start, theirs!.end);
    const other = theirs ? theirs.damage : damageBetween(ref.player.damageTimeline, mine!.start, mine!.end);
    const cut = !!you && !!other && cutShort(ref, mine ?? sameTime(me, theirs!), theirs ?? sameTime(ref, mine!));
    return {
      n: i + 1,
      mine,
      ref: theirs,
      shiftMs: mine && theirs ? mine.start - theirs.start : null,
      you,
      other,
      diff: you != null && other && !cut ? (you - other) / other : null,
      cut,
    };
  });
}

export const critRate = (b: Pick<Burst, 'hits' | 'crits'> | null) => (b && b.hits > 0 ? b.crits / b.hits : null);

/** Os casts de um player numa janela, contados do cooldown (com o preparo antes), e o tempo parado dela. */
export function burstLane(sample: Sample, from: number, to: number) {
  const s = whole(sample);
  const start = Math.max(0, from - BURST_LEAD_MS);
  return {
    casts: castsIn(s.player, start, to).map((c) => ({ ...c, t: c.t + start - from })),
    idle: s.player.rotation?.idle?.map(([a, b]) => [a - from, b - from] as [number, number]),
  };
}

/** As habilidades que a referência usou mais vezes na janela dela. */
export function burstMissing(me: Sample, ref: Sample, p: BurstPair) {
  const [mine, theirs] = [p.mine ?? p.ref!, p.ref ?? p.mine!];
  const w = { myCasts: castsIn(me.player, mine.start, mine.end), refCasts: castsIn(whole(ref).player, theirs.start, theirs.end) } as AdvantageWindow;
  return castDiff(w, relevantSpells(me, ref));
}

// ---- a janela de um cooldown

export interface CooldownDamage {
  you: number | null;
  other: number | null;
  /** as janelas de burst que esse uso abriu, nos dois: dano exato, com golpes e críticos */
  bursts: { mine: Burst; ref: Burst } | null;
  /** quanto tempo se compara */
  ms: number;
  /** a luta de um dos dois acabou no meio da janela, ou a referência morreu nela: não se compara */
  cut: boolean;
}

/** O uso que abriu um burst seu se compara com o par dele na aba Bursts, e não com o uso mais perto no tempo. */
export function pairedWindow(me: Sample, ref: Sample, w: BurstWindow): BurstWindow {
  const theirs = canPairBursts(me, ref) ? pairBursts(me, ref).find((p) => p.mine && p.mine.start === w.mine?.start)?.ref : null;
  return theirs ? { ...w, ref: burstSide(ref, theirs.start) } : w;
}

/**
 * O dano dos dois na janela de um uso de cooldown. Se o uso abriu um burst nos dois, é o do burst; senão, o da
 * linha do tempo de 5 s nos 20 s seguintes (aproximado, sem golpes nem críticos). A sua morte não corta, como
 * nos bursts (`cutShort`).
 */
export function cooldownDamage(me: Sample, reference: Sample, w: BurstWindow): CooldownDamage {
  const ref = whole(reference);
  const burstAt = (s: Sample, t?: number) => s.player.bursts?.find((b) => b.start === t) ?? null;
  const [mine, theirs] = [burstAt(me, w.mine?.start), burstAt(ref, w.ref?.start)];
  if (mine && theirs) return { you: mine.damage, other: theirs.damage, bursts: { mine, ref: theirs }, ms: Math.max(mine.end - mine.start, theirs.end - theirs.start), cut: cutShort(ref, mine, theirs) };
  const side = (s: Sample, start?: number) => (start == null ? null : damageBetween(timelineOf(s.player), start, start + BURST_WINDOW_MS));
  const window = (start: number): Span => ({ start, end: start + BURST_WINDOW_MS });
  const ends = (s: Sample, start?: number) => start != null && window(start).end - CUT_SLACK_MS > s.pull.analyzedMs;
  const cut = ends(me, w.mine?.start) || ends(ref, w.ref?.start) || (w.ref != null && diesIn(ref, window(w.ref.start)));
  return { you: side(me, w.mine?.start), other: side(ref, w.ref?.start), bursts: null, ms: BURST_WINDOW_MS, cut };
}

// ---- momentos

export type PerfTarget = { kind: 'burst'; n: number } | { kind: 'stretch'; startMs: number };

export interface LossMoment {
  target: PerfTarget;
  /** o trecho na sua luta */
  startMs: number;
  endMs: number;
  /** dano a menos que a referência ali */
  lost: number;
  /** o que há ali: um burst ou um trecho fora deles */
  burst?: BurstPair;
  stretch?: AdvantageWindow;
}

const overlaps = (a: [number, number], b: [number, number]) => a[0] < b[1] && b[0] < a[1];

/**
 * Os trechos fora de burst em que a referência fez mais que você. O burst dela se compara por ordem
 * (`pairBursts`), não pelo relógio: um burst seu feito antes do dela não vira perda aqui.
 */
export const lossStretches = (me: Sample, ref: Sample, count = 3): AdvantageWindow[] =>
  advantageWindows(me, ref, 3, count, canPairBursts(me, ref) ? (ref.player.bursts ?? []).map((b) => [b.start, b.end]) : []);

/** Onde você mais perdeu dano: bursts e trechos, os maiores primeiro, sem contar o mesmo tempo duas vezes. */
export function lossMoments(me: Sample, ref: Sample, count = 3): LossMoment[] {
  type Found = LossMoment & { spans: [number, number][] };
  const found: Found[] = [];
  if (canPairBursts(me, ref))
    for (const p of pairBursts(me, ref)) {
      if (p.cut || p.you == null || p.other == null || p.other <= p.you) continue;
      const w = p.mine ?? p.ref!;
      const spans = [p.mine, p.ref].filter((x): x is Burst => !!x).map((x) => [x.start, x.end] as [number, number]);
      found.push({ target: { kind: 'burst', n: p.n }, startMs: w.start, endMs: w.end, lost: p.other - p.you, burst: p, spans });
    }
  for (const w of lossStretches(me, ref, 6))
    found.push({ target: { kind: 'stretch', startMs: w.startMs }, startMs: w.startMs, endMs: w.endMs, lost: w.ref - w.mine, stretch: w, spans: [[w.startMs, w.endMs]] });
  const out: Found[] = [];
  for (const f of found.sort((a, b) => b.lost - a.lost)) {
    if (out.length === count) break;
    if (!out.some((o) => o.spans.some((x) => f.spans.some((y) => overlaps(x, y))))) out.push(f);
  }
  return out.map(({ spans: _, ...m }) => m);
}

// ---- a noite contra a mesma referência

export interface NightPoint {
  pull: Pull;
  /** o seu dano ÷ o da referência no mesmo tempo de luta; null = você não estava, ou sem linha do tempo */
  share: number | null;
}

/** Cada pull do boss na noite: a % da referência no mesmo tempo de luta (você vivo). */
export function nightAgainst(me: Sample, ref: Sample, nightPulls: Pull[]): NightPoint[] {
  const theirs = ref.player.damageTimeline ?? [];
  return nightPulls
    .filter((p) => p.encounterId === me.pull.encounterId && p.difficultyId === me.pull.difficultyId)
    .sort((a, b) => a.startMs - b.startMs)
    .map((pull) => {
      const p = pull.players.find((x) => x.guid === me.player.guid && x.specId === me.player.specId);
      const until = Math.min(p ? (p.aliveMs ?? pull.analyzedMs) : 0, theirs.length * BUCKET_MS);
      const [you, other] = [damageBetween(p?.damageTimeline, 0, until), damageBetween(theirs, 0, until)];
      return { pull, share: you != null && other ? you / other : null };
    });
}
