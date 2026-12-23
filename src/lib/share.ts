// Compartilhar sem o app: gera um cartão (PNG ou HTML) a partir de um componente React
// renderizado fora da tela, e copia, salva ou envia ao Discord.

import { createElement, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { toPng } from 'html-to-image';
import { invoke } from './backend';
import { inDesktop } from './api';
import { EagerIcons } from '../components/SpellIcon';
import { getLocale, messagesOf } from '../i18n';
import { shareLibMsg } from './share.i18n';
import { bytesToB64, dataUrlB64, utf8ToB64 } from './bytes';
import { DISCORD_COLORS, DISCORD_USERNAME } from './discordConst';
import { inlineSvgStyles } from './svgStyles';
import { withGuildLink, type PostView } from './discordLink';

/** Renderiza `node` fora da tela e devolve o elemento pronto (e como desmontar). */
async function mount(node: ReactElement): Promise<{ el: HTMLElement; done: () => void }> {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-10000px;top:0;pointer-events:none;';
  document.body.appendChild(host);
  const root = createRoot(host);
  const done = () => {
    root.unmount();
    host.remove();
  };
  // monta na hora: no ao vivo a janela costuma estar na bandeja, e aí os frames de animação (e o
  // agendador do React) quase não rodam
  flushSync(() => root.render(createElement(EagerIcons.Provider, { value: true }, node)));
  let el = host.firstElementChild as HTMLElement | null;
  for (let i = 0; !el && i < 50; i++) {
    await new Promise((r) => setTimeout(r, 100));
    el = host.firstElementChild as HTMLElement | null;
  }
  if (!el) {
    done();
    throw new Error(messagesOf(shareLibMsg).notDrawn);
  }
  // um instante para o layout antes de medir/fotografar
  await new Promise((r) => setTimeout(r, 50));
  await iconsLoaded(el);
  return { el, done };
}

/**
 * Espera os ícones das habilidades: cada um busca o tooltip no Wowhead e depois a imagem.
 * Para quando nada novo aparece por alguns instantes (ou em até 5s).
 */
async function iconsLoaded(el: HTMLElement) {
  let stable = 0;
  let last = -1;
  for (let i = 0; i < 50 && stable < 4; i++) {
    await new Promise((r) => setTimeout(r, 100));
    const imgs = [...el.querySelectorAll('img')];
    const done = imgs.every((img) => img.complete);
    stable = done && imgs.length === last ? stable + 1 : 0;
    last = imgs.length;
  }
}

/**
 * O html-to-image espera um frame de animação por imagem; com a janela na bandeja os frames podem
 * não vir e o envio ao Discord ficaria parado. Enquanto `fn` roda, cada frame pedido também tem
 * um temporizador de reserva (vale o que vier primeiro).
 */
async function withFrameFallback<T>(fn: () => Promise<T>): Promise<T> {
  const raf = window.requestAnimationFrame;
  window.requestAnimationFrame = (cb) => {
    let fired = false;
    const once = (t: number) => {
      if (!fired) {
        fired = true;
        cb(t);
      }
    };
    const id = raf.call(window, once);
    setTimeout(() => once(performance.now()), 50);
    return id;
  };
  try {
    return await fn();
  } finally {
    window.requestAnimationFrame = raf;
  }
}

/**
 * Altura do cartão e de cada parte marcada com `data-share-part` (px de tela), para cortar uma página
 * alta em imagens que o Discord mostre legíveis (lib/pageShare).
 */
export async function measureParts(node: ReactElement): Promise<{ total: number; parts: number[] }> {
  const { el, done } = await mount(node);
  try {
    const parts = [...el.querySelectorAll<HTMLElement>('[data-share-part]')].map((x) => x.getBoundingClientRect().height);
    return { total: el.getBoundingClientRect().height, parts };
  } finally {
    done();
  }
}

/** PNG (data URL) do cartão, em 2x para ficar nítido no Discord. */
export async function cardPng(node: ReactElement): Promise<string> {
  const { el, done } = await mount(node);
  try {
    inlineSvgStyles(el);
    return await withFrameFallback(() => toPng(el, { pixelRatio: 2, cacheBust: true }));
  } finally {
    done();
  }
}

/** Página HTML sozinha (CSS do app embutido), para abrir em qualquer navegador. */
export async function cardHtml(node: ReactElement, title: string): Promise<string> {
  const { el, done } = await mount(node);
  try {
    const css = [...document.styleSheets]
      .map((ss) => {
        try {
          return [...ss.cssRules].map((r) => r.cssText).join('\n');
        } catch {
          return ''; // folha de outro domínio (fontes): fica de fora
        }
      })
      .join('\n');
    const esc = title.replace(/[<&>]/g, (c) => ({ '<': '&lt;', '&': '&amp;', '>': '&gt;' })[c]!);
    return `<!doctype html><html lang="${getLocale() === 'en' ? 'en' : 'pt-BR'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc}</title><style>${css}\nbody{display:flex;justify-content:center;padding:24px;}</style></head><body>${el.outerHTML}</body></html>`;
  } finally {
    done();
  }
}

/**
 * PDF: abre o diálogo de impressão do sistema com o cartão (escolher "Salvar como PDF"). O PDF
 * do Chromium/WebView2 mantém os links clicáveis e o texto selecionável.
 */
export async function printPdf(html: string): Promise<void> {
  // fundo escuro em toda a página, sem cortar seção de burst/tabela no meio da página
  const printCss = `<style>
@page { size: A4; margin: 0; }
html, body { background: #0f1115 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { display: block !important; padding: 10mm !important; margin: 0; }
.share-card { width: 100% !important; box-shadow: none !important; }
.perf-card-burst, .cd-row, tr, .perf-insights li { break-inside: avoid; }
h4 { break-after: avoid; }
</style>`;
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
  frame.srcdoc = html.replace('</head>', `${printCss}</head>`);
  const loaded = new Promise((r) => (frame.onload = r));
  document.body.appendChild(frame);
  await loaded;
  const win = frame.contentWindow!;
  // ícones já estavam carregados no cartão; espera só o navegador do iframe pegar do cache
  await Promise.all([...win.document.images].map((img) => (img.complete ? null : new Promise((r) => (img.onload = img.onerror = r)))));
  const cleanup = () => frame.remove();
  win.addEventListener('afterprint', () => setTimeout(cleanup, 500));
  setTimeout(cleanup, 10 * 60_000); // se o afterprint não vier
  win.focus();
  win.print();
}

/** Copia o texto; false se não deu (sem área de transferência ou permissão): quem chama mostra outro jeito. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export async function copyPng(dataUrl: string) {
  const blob = await (await fetch(dataUrl)).blob();
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
}

/** Salvar: no app, diálogo do sistema; no navegador, download. */
async function saveFile(name: string, ext: 'png' | 'html' | 'json' | 'webp', dataB64: string, mime: string): Promise<boolean> {
  if (!inDesktop) {
    const a = document.createElement('a');
    a.href = `data:${mime};base64,${dataB64}`;
    a.download = name;
    a.click();
    return true;
  }
  const { save } = await import('@tauri-apps/plugin-dialog');
  const path = await save({ defaultPath: name, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
  if (!path) return false;
  await invoke('save_file', { path, dataB64 });
  return true;
}

export const savePng = (dataUrl: string, name: string) => saveFile(name, 'png', dataUrlB64(dataUrl), 'image/png');
export const saveHtml = (html: string, name: string) => saveFile(name, 'html', utf8ToB64(html), 'text/html');
export const saveJson = (json: string, name: string) => saveFile(name, 'json', utf8ToB64(json), 'application/json');
export const saveClip = (clip: Uint8Array, name: string) => saveFile(name, 'webp', bytesToB64(clip), 'image/webp');

/**
 * Envia ao webhook configurado o cartão (PNG, como imagem do embed) e/ou o clipe do erro (WebP
 * animado, como anexo: o Discord mostra logo abaixo), com o link da guilda na primeira linha. `tone`:
 * a cor do embed. Todo envio de imagem passa por aqui.
 */
export async function sendToDiscord(
  { title, tone = 'info', view, fallback }: { title: string; tone?: keyof typeof DISCORD_COLORS; /** null: sem o link da guilda */ view?: PostView | null; /** o texto de quando não há link da guilda */ fallback?: string },
  files: { png?: { dataUrl: string; name: string }; clip?: { bytes: Uint8Array; name: string } },
) {
  const embed: Record<string, unknown> = { title, color: DISCORD_COLORS[tone] };
  if (files.png) embed.image = { url: `attachment://${files.png.name}` };
  const payload = await withGuildLink({ username: DISCORD_USERNAME, embeds: [embed] }, view);
  if (!payload.content && fallback) payload.content = fallback;
  const list = [
    ...(files.png ? [{ name: files.png.name, mime: 'image/png', dataB64: dataUrlB64(files.png.dataUrl) }] : []),
    ...(files.clip ? [{ name: files.clip.name, mime: 'image/webp', dataB64: bytesToB64(files.clip.bytes) }] : []),
  ];
  await invoke('discord_post_files', { payload, files: list, webhook: null });
}

/** Nome do arquivo do clipe: o título e o momento ("pull-12-the-coiled-altar-sever.webp"). */
export const clipFileName = (title: string, what = '') => `${fileSlug(`${title} ${what}`) || 'wipe-cause'}.webp`;

/** Nome de arquivo sem acentos/espaços: "pull-12-the-coiled-altar". */
export const fileSlug = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
