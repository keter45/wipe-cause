// Vídeo do Resumo do tier (docs/designs/tier-share.md): os cartões do resumo em sequência num WebP
// animado, como os clipes do replay. Cada cartão fica um tempo na tela; o mais alto que o quadro
// desce devagar do topo ao fim; entre um e outro, uma fusão. Quadro parado = um quadro só, com o
// tempo todo (o WebP guarda quanto cada quadro fica), então o arquivo fica leve.

import { muxWebpAnimation, type WebpFrame } from './webp';

/** Tamanho do quadro (px). Os cartões têm 1200 px de largura. */
export const VIDEO_W = 1200;
export const VIDEO_H = 900;
/** Quadros por segundo nas partes que se mexem. */
const FPS = 10;
const STEP_MS = 1000 / FPS;
/** Quanto cada cartão fica na tela (ms); no alto: parado no topo, descendo, parado no fim. */
const CARD_MS = 3_500;
const TOP_MS = 700;
const BOTTOM_MS = 700;
/** Fusão entre cartões: quadros de 100 ms. */
const FADE_FRAMES = 5;
/** Parado no fim do último cartão (ms), a mais. */
const END_MS = 1_500;
/** Qualidade de cada quadro (0-1) e o tamanho que o vídeo mira (o Discord recusa ~9,5 MB). */
const QUALITY = 0.85;
const MIN_QUALITY = 0.45;
const TARGET_BYTES = 7_000_000;

/**
 * Um quadro: o cartão `card` desenhado com o topo em `-y` (y > 0 = desceu; y < 0 = centralizado no
 * quadro) e, na fusão, o próximo por cima com a opacidade `alpha`.
 */
export interface VideoStep {
  card: number;
  y: number;
  next?: { card: number; y: number; alpha: number };
  delayMs: number;
}

/** Onde o cartão começa: o curto fica no meio do quadro; o alto, no topo. */
const startY = (h: number, frameH: number) => (h <= frameH ? -Math.round((frameH - h) / 2) : 0);
/** Onde o cartão termina: o alto mostra o fim. */
const endY = (h: number, frameH: number) => (h <= frameH ? startY(h, frameH) : h - frameH);

/** O plano de quadros para cartões com estas alturas (px, já na largura do vídeo). */
export function videoPlan(heights: number[], frameH = VIDEO_H): VideoStep[] {
  const out: VideoStep[] = [];
  heights.forEach((h, i) => {
    if (h <= frameH) {
      out.push({ card: i, y: startY(h, frameH), delayMs: CARD_MS });
    } else {
      // desce do topo ao fim no meio do tempo
      out.push({ card: i, y: 0, delayMs: TOP_MS });
      const n = Math.round((CARD_MS - TOP_MS - BOTTOM_MS) / STEP_MS);
      for (let k = 1; k <= n; k++) {
        const t = k / n;
        const ease = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
        out.push({ card: i, y: Math.round(ease * (h - frameH)), delayMs: k === n ? STEP_MS + BOTTOM_MS : STEP_MS });
      }
    }
    const next = heights[i + 1];
    if (next == null) {
      out[out.length - 1].delayMs += END_MS;
      return;
    }
    for (let k = 1; k <= FADE_FRAMES; k++) {
      out.push({ card: i, y: endY(h, frameH), next: { card: i + 1, y: startY(next, frameH), alpha: k / FADE_FRAMES }, delayMs: STEP_MS });
    }
  });
  return out;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((ok, fail) => {
    const img = new Image();
    img.onload = () => ok(img);
    img.onerror = () => fail(new Error('card image not loaded'));
    img.src = src;
  });
}

async function webpOf(canvas: HTMLCanvasElement, quality: number): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, 'image/webp', quality));
  if (!blob || blob.type !== 'image/webp') throw new Error('WebP encoding not supported here');
  return new Uint8Array(await blob.arrayBuffer());
}

/** O vídeo a partir dos cartões já desenhados (PNG em data URL, de `cardPng`). */
export async function tierVideo(pngs: string[], onProgress?: (done: number) => void): Promise<Uint8Array> {
  const imgs = await Promise.all(pngs.map(loadImage));
  // os cartões vêm em 2× (pixelRatio do cardPng): a altura na largura do vídeo
  const heights = imgs.map((img) => Math.round((img.naturalHeight * VIDEO_W) / img.naturalWidth));
  const plan = videoPlan(heights);
  const canvas = document.createElement('canvas');
  canvas.width = VIDEO_W;
  canvas.height = VIDEO_H;
  const ctx = canvas.getContext('2d')!;
  const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#131115';
  const draw = (card: number, y: number) => ctx.drawImage(imgs[card], 0, -y, VIDEO_W, heights[card]);

  const budget = TARGET_BYTES / plan.length;
  let quality = QUALITY;
  let bytes = 0;
  const frames: WebpFrame[] = [];
  for (const [i, step] of plan.entries()) {
    ctx.globalAlpha = 1;
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, VIDEO_W, VIDEO_H);
    draw(step.card, step.y);
    if (step.next) {
      ctx.globalAlpha = step.next.alpha;
      ctx.fillRect(0, 0, VIDEO_W, VIDEO_H);
      draw(step.next.card, step.next.y);
    }
    const webp = await webpOf(canvas, quality);
    frames.push({ webp, delayMs: step.delayMs });
    bytes += webp.length;
    const avg = bytes / frames.length;
    if (avg > budget) quality = Math.max(MIN_QUALITY, quality - 0.05);
    else if (avg < budget * 0.6 && quality < QUALITY) quality = Math.min(QUALITY, quality + 0.05);
    onProgress?.((i + 1) / plan.length);
  }
  return muxWebpAnimation(VIDEO_W, VIDEO_H, frames);
}
