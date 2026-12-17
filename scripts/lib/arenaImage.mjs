// Imagem de fundo de uma arena no projeto (public/arenas/<encounter>.webp): vem do raidplan.io (o crédito
// fica no replay, no clipe e no README) e é servida pelo próprio app e pelo site, na mesma origem. Com a
// imagem na mesma origem, o clipe do replay pode desenhá-la no canvas (o CDN do raidplan não manda CORS).
// Design: docs/designs/web-clip-arena.md.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
/** Só imagens do raidplan (como a lista do antigo comando fetch_image do app). */
export const ARENA_SOURCE = 'https://cdn.raidplan.io/';
/**
 * Qualidade do WebP: 92 fica quase igual ao JPG do raidplan no zoom do replay (SSIM 0,99; ~220 KB numa
 * arena de 2448×1371). Vai em `-q:v`: o `-quality` do encoder libwebp do ffmpeg não muda a qualidade, e as
 * imagens saíam com ~17 KB, borradas em blocos.
 */
const QUALITY = 92;
/** Acima disto (KB) o relatório avisa (ATENÇÃO). */
export const ARENA_IMAGE_WARN_KB = 400;

/** Caminho da imagem como o app lê (em data/arenas.json, relativo a public/). */
export const arenaImagePath = (encounter) => `arenas/${encounter}.webp`;
/** Arquivo da imagem no projeto. */
export const arenaImageFile = (encounter, root = ROOT) => path.join(root, 'public', arenaImagePath(encounter));

/** Baixa a URL do raidplan num arquivo temporário. */
async function download(url) {
  if (!url.startsWith(ARENA_SOURCE) || url.includes('..')) throw new Error(`endereço fora do raidplan: ${url}`);
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  const type = r.headers.get('content-type') ?? '';
  if (!type.startsWith('image/')) throw new Error(`${url}: não é imagem (${type})`);
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'arena-')), path.basename(new URL(url).pathname));
  fs.writeFileSync(tmp, Buffer.from(await r.arrayBuffer()));
  return tmp;
}

/**
 * Grava public/arenas/<encounter>.webp a partir da imagem do raidplan: converte `local` (a imagem que o
 * arena-fit já leu) se existir, senão baixa `source`. Devolve o caminho para data/arenas.json e o tamanho.
 */
export async function saveArenaImage(encounter, source, { local, root = ROOT } = {}) {
  const input = local && fs.existsSync(local) ? local : await download(source);
  const out = arenaImageFile(encounter, root);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  // metadados fora (-map_metadata -1): o arquivo só tem a imagem; -compression_level 6: o encoder mais lento
  // e o arquivo menor na mesma qualidade
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', input, '-map_metadata', '-1', '-c:v', 'libwebp', '-q:v', String(QUALITY), '-compression_level', '6', out]);
  const kb = Math.round(fs.statSync(out).size / 1024);
  return { image: arenaImagePath(encounter), file: out, kb };
}
