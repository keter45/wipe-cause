// A história das mortes de um pull, para a linha do tempo do Início: em que fase a luta estava, quem
// morreu para quê e onde a análise parou (call de wipe ou corte por mortes). Cálculo puro; o desenho
// está em components/viewer/DeathStory.

import type { Death, Pull } from '../types';
import { phaseShort } from './phases';

export interface PhaseBand {
  from: number;
  to: number;
  key: string;
  name: string;
  short: string;
  index: number;
}

/** As fases do pull, do começo ao fim; vazio quando o boss tem uma fase só (nada para mostrar). */
export function phaseBands(pull: Pick<Pull, 'phaseMarks' | 'durationMs'>): PhaseBand[] {
  const marks = [...(pull.phaseMarks ?? [])].filter((m) => m.t < pull.durationMs).sort((a, b) => a.t - b.t);
  if (marks.length < 2) return [];
  return marks.map((m, i) => ({
    // a primeira fase começa com o pull, mesmo que a marca venha uns segundos depois
    from: i === 0 ? 0 : m.t,
    to: marks[i + 1]?.t ?? pull.durationMs,
    key: m.key,
    name: m.name,
    short: phaseShort(m.key),
    index: i,
  }));
}

/** Um marco da luta: onde a análise parou ou onde o grupo desistiu. */
export interface StoryStop {
  kind: 'call' | 'possibleCall' | 'cutoff';
  t: number;
  /** call: quantos pararam de jogar juntos */
  stopped?: number;
  /** mortes depois dele, que não contam (só no marco que cortou a análise) */
  after: number;
}

export type StoryItem = { kind: 'death'; t: number; death: Death } | { kind: 'stop'; t: number; stop: StoryStop };

/**
 * Onde a análise parou e, quando não foi ela que cortou, a call de wipe percebida (o corte por mortes
 * pode vir antes dela): os dois aparecem, em ordem.
 */
export function storyStops(pull: Pick<Pull, 'cutoffT' | 'wipeCall' | 'success' | 'deaths'>): StoryStop[] {
  if (pull.success) return [];
  const after = pull.deaths.filter((d) => d.ignored).length;
  const out: StoryStop[] = [];
  const c = pull.wipeCall;
  if (c) out.push({ kind: c.confidence === 'certain' ? 'call' : 'possibleCall', t: c.t, stopped: c.stopped, after: pull.cutoffT === c.t ? after : 0 });
  if (pull.cutoffT != null && pull.cutoffT !== c?.t) out.push({ kind: 'cutoff', t: pull.cutoffT, after });
  return out.sort((a, b) => a.t - b.t);
}

/** Mortes que contam e os marcos, na ordem em que aconteceram (no mesmo instante, a morte vem antes). */
export function deathStory(pull: Pick<Pull, 'cutoffT' | 'wipeCall' | 'success' | 'deaths'>): StoryItem[] {
  const items: StoryItem[] = [
    ...pull.deaths.filter((d) => !d.ignored).map((death): StoryItem => ({ kind: 'death', t: death.t, death })),
    ...storyStops(pull).map((stop): StoryItem => ({ kind: 'stop', t: stop.t, stop })),
  ];
  return items.sort((a, b) => a.t - b.t || (a.kind === b.kind ? 0 : a.kind === 'death' ? -1 : 1));
}

/** Até quantas mortes coladas no tempo ficam uma embaixo da outra; mais que isso, viram uma marca só. */
export const STACK_MAX = 3;

/**
 * Mortes que não cabem lado a lado (cada uma a menos de `gapMs` da anterior), em grupos: até
 * `STACK_MAX` empilham; acima disso a tela mostra uma marca com o número, do começo ao fim do grupo.
 */
export function deathGroups(deaths: Death[], gapMs: number): Death[][] {
  const out: Death[][] = [];
  for (const d of [...deaths].sort((a, b) => a.t - b.t)) {
    const g = out[out.length - 1];
    if (g && d.t - g[g.length - 1].t < gapMs) g.push(d);
    else out.push([d]);
  }
  return out;
}

export type StoryRow = StoryItem | { kind: 'more'; count: number };

/**
 * A lista enxuta: as primeiras `max` mortes, quantas ficaram de fora (no lugar delas) e sempre todos
 * os marcos, que são o que mais importa saber. Esconder uma morte só não vale a linha do botão.
 */
export function shortStory(items: StoryItem[], max: number): StoryRow[] {
  const deaths = items.filter((i) => i.kind === 'death').length;
  if (deaths <= max + 1) return items;
  const out: StoryRow[] = [];
  let seen = 0;
  for (const it of items) {
    if (it.kind === 'stop' || ++seen <= max) out.push(it);
    else {
      const last = out[out.length - 1];
      if (last?.kind === 'more') last.count++;
      else out.push({ kind: 'more', count: 1 });
    }
  }
  return out;
}

/** Rótulos de tempo do eixo: começo, fim e o começo de cada fase que couber entre eles. */
export function axisTimes(pull: Pick<Pull, 'durationMs'>, bands: PhaseBand[], gapShare = 0.09): number[] {
  const end = Math.max(1, pull.durationMs);
  const out = [0];
  for (const b of bands.slice(1)) if (b.from - out[out.length - 1] >= gapShare * end && end - b.from >= gapShare * end) out.push(b.from);
  return [...out, end];
}
