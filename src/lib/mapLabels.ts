/**
 * Rótulos do mapa do replay sem um em cima do outro: cada nome tenta embaixo, em cima, à direita e à
 * esquerda de quem ele nomeia, na ordem de importância; o que não cabe some e vira "+N" no rótulo
 * mais perto que coube (como a colisão de rótulos dos mapas, com prioridade por item).
 */

/** Caixa na tela do mapa (unidades do viewBox). */
export interface LabelBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface LabelReq {
  key: string;
  /** ponto de quem leva o nome */
  x: number;
  y: number;
  /** raio do marcador: o texto começa depois dele */
  r: number;
  /** tamanho do texto */
  w: number;
  h: number;
  /** menor = mais importante (entra primeiro) */
  prio: number;
  /** entra mesmo cobrindo outro (o nome do boss: sem ele, dois bosses são iguais) */
  force?: boolean;
  /** o "+N" só junta nomes do mesmo grupo (players com players, adds com adds) */
  group?: string;
}

export type LabelSide = 'below' | 'above' | 'right' | 'left';

export interface PlacedLabel {
  key: string;
  /** onde o texto vai: x conforme `anchor`, y na linha de base */
  x: number;
  y: number;
  anchor: 'start' | 'middle' | 'end';
  side: LabelSide;
  box: LabelBox;
}

export interface LabelLayout {
  placed: Map<string, PlacedLabel>;
  /** os nomes escondidos que cada rótulo que coube representa (o "+N") */
  extra: Map<string, string[]>;
  hidden: string[];
}

/** Largura aproximada de um texto de `fontSize` (fonte da interface, sem medir no DOM). */
export const textWidth = (text: string, fontSize: number) => text.length * fontSize * 0.58;

const SIDES: LabelSide[] = ['below', 'above', 'right', 'left'];
/** Num nome que entra sem lugar livre, cobrir outro nome vale isto em pontos cobertos. */
const FORCE_LABEL_WEIGHT = 10;

function boxAt(q: LabelReq, side: LabelSide, gap: number): PlacedLabel {
  // linha de base a 80% da altura: o resto é a perna das letras
  const base = (top: number) => top + q.h * 0.8;
  switch (side) {
    case 'below': {
      const y0 = q.y + q.r + gap;
      return { key: q.key, x: q.x, y: base(y0), anchor: 'middle', side, box: { x0: q.x - q.w / 2, y0, x1: q.x + q.w / 2, y1: y0 + q.h } };
    }
    case 'above': {
      const y0 = q.y - q.r - gap - q.h;
      return { key: q.key, x: q.x, y: base(y0), anchor: 'middle', side, box: { x0: q.x - q.w / 2, y0, x1: q.x + q.w / 2, y1: y0 + q.h } };
    }
    case 'right': {
      const x0 = q.x + q.r + gap;
      const y0 = q.y - q.h / 2;
      return { key: q.key, x: x0, y: base(y0), anchor: 'start', side, box: { x0, y0, x1: x0 + q.w, y1: y0 + q.h } };
    }
    case 'left': {
      const x1 = q.x - q.r - gap;
      const y0 = q.y - q.h / 2;
      return { key: q.key, x: x1, y: base(y0), anchor: 'end', side, box: { x0: x1 - q.w, y0, x1, y1: y0 + q.h } };
    }
  }
}

export const overlaps = (a: LabelBox, b: LabelBox) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/**
 * Posiciona os rótulos. `blocked` é o que nenhum nome pode cobrir (marcadores dos outros, etiquetas das
 * mecânicas, a área de quem o replay acompanha); o próprio marcador de cada um não conta.
 * `groupDist`: até onde um nome escondido conta no "+N" de um vizinho.
 */
export function placeLabels(reqs: LabelReq[], blocked: (LabelBox & { owner?: string })[] = [], gap = 2, groupDist = Infinity): LabelLayout {
  const order = reqs.map((q, i) => ({ q, i })).sort((a, b) => a.q.prio - b.q.prio || a.i - b.i);
  const taken: LabelBox[] = [];
  const placed = new Map<string, PlacedLabel>();
  const hidden: string[] = [];
  for (const { q } of order) {
    const free = (b: LabelBox) => !taken.some((o) => overlaps(o, b)) && !blocked.some((o) => o.owner !== q.key && overlaps(o, b));
    let pick: PlacedLabel | null = null;
    for (const side of SIDES) {
      const c = boxAt(q, side, gap);
      if (free(c.box)) {
        pick = c;
        break;
      }
    }
    if (!pick && q.force) {
      // sem lugar livre: o lado que cobre menos coisa; cobrir outro nome pesa mais que cobrir um ponto,
      // e há uma segunda linha embaixo e em cima (dois bosses no mesmo lugar ficam um sobre o outro)
      const cost = (b: LabelBox) => FORCE_LABEL_WEIGHT * taken.filter((o) => overlaps(o, b)).length + blocked.filter((o) => o.owner !== q.key && overlaps(o, b)).length;
      const shift = (c: PlacedLabel, dy: number): PlacedLabel => ({ ...c, y: c.y + dy, box: { ...c.box, y0: c.box.y0 + dy, y1: c.box.y1 + dy } });
      const options = [...SIDES.map((side) => boxAt(q, side, gap)), shift(boxAt(q, 'below', gap), q.h + gap), shift(boxAt(q, 'above', gap), -(q.h + gap))];
      pick = options.reduce((best, c) => (cost(c.box) < cost(best.box) ? c : best));
    }
    if (pick) {
      placed.set(q.key, pick);
      taken.push(pick.box);
    } else hidden.push(q.key);
  }
  const extra = new Map<string, string[]>();
  const at = new Map(reqs.map((q) => [q.key, q]));
  for (const k of hidden) {
    const h = at.get(k)!;
    let best: { key: string; d: number } | null = null;
    for (const p of placed.keys()) {
      const o = at.get(p)!;
      if (o.group !== h.group) continue;
      const d = Math.hypot(o.x - h.x, o.y - h.y);
      if (d <= groupDist && (!best || d < best.d)) best = { key: p, d };
    }
    if (best) extra.set(best.key, [...(extra.get(best.key) ?? []), k]);
  }
  return { placed, extra, hidden };
}

/**
 * Junta pontos iguais que estão perto (três adds do mesmo tipo lado a lado viram um nome com "×3").
 * Devolve grupos com o ponto do meio e os membros, na ordem em que apareceram.
 */
export function clusterPoints<T extends { x: number; y: number }>(items: T[], dist: number): { x: number; y: number; members: T[] }[] {
  const groups: { x: number; y: number; members: T[] }[] = [];
  for (const it of items) {
    const g = groups.find((c) => Math.hypot(c.members[0].x - it.x, c.members[0].y - it.y) <= dist);
    if (g) g.members.push(it);
    else groups.push({ x: it.x, y: it.y, members: [it] });
  }
  for (const g of groups) {
    g.x = g.members.reduce((s, m) => s + m.x, 0) / g.members.length;
    g.y = g.members.reduce((s, m) => s + m.y, 0) / g.members.length;
  }
  return groups;
}

export interface MarkerReq {
  key: string;
  x: number;
  y: number;
  r: number;
  /** Mais pesado anda menos (o boss fica no lugar e os adds saem da frente). */
  weight?: number;
}

/**
 * Marcadores que se cobrem no mapa saem um pouco do lugar, até no máximo `maxShift` vezes o raio deles,
 * para cada um ficar visível; quem sai do lugar ganha um fio até a posição real (quem desenha decide).
 * Determinístico: dois no mesmo ponto se abrem por um ângulo fixo pela ordem, não ao acaso.
 */
export function spreadMarkers(items: MarkerReq[], gap = 2, maxShift = 1.6, rounds = 40): Map<string, { x: number; y: number }> {
  const pos = items.map((m) => ({ x: m.x, y: m.y }));
  for (let round = 0; round < rounds; round++) {
    let moved = false;
    for (let i = 0; i < items.length; i++)
      for (let j = i + 1; j < items.length; j++) {
        const [a, b] = [items[i], items[j]];
        let [dx, dy] = [pos[j].x - pos[i].x, pos[j].y - pos[i].y];
        let d = Math.hypot(dx, dy);
        const need = a.r + b.r + gap;
        if (d >= need - 0.01) continue;
        if (d < 0.01) {
          // no mesmo ponto: abre pelo ângulo de ouro, pela ordem
          const ang = (i * 2.399963 + j * 1.3) % (2 * Math.PI);
          [dx, dy, d] = [Math.cos(ang), Math.sin(ang), 1];
        }
        const push = need - d;
        const [wa, wb] = [a.weight ?? 1, b.weight ?? 1];
        const [ka, kb] = [wb / (wa + wb), wa / (wa + wb)];
        pos[i].x -= (dx / d) * push * ka;
        pos[i].y -= (dy / d) * push * ka;
        pos[j].x += (dx / d) * push * kb;
        pos[j].y += (dy / d) * push * kb;
        moved = true;
      }
    // ninguém sai longe demais de onde está de verdade
    for (let i = 0; i < items.length; i++) {
      const m = items[i];
      const [dx, dy] = [pos[i].x - m.x, pos[i].y - m.y];
      const d = Math.hypot(dx, dy);
      const cap = m.r * maxShift;
      if (d > cap) [pos[i].x, pos[i].y] = [m.x + (dx / d) * cap, m.y + (dy / d) * cap];
    }
    if (!moved) break;
  }
  return new Map(items.map((m, i) => [m.key, pos[i]]));
}
