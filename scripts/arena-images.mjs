// Imagens das arenas no projeto: grava public/arenas/<encounter>.webp de cada arena de data/arenas.json a
// partir do `source` (a URL do raidplan) e acerta `image`/`source` no arenas.json.
//
//   npm run arenas:images                  as arenas sem o arquivo
//   npm run arenas:images -- 3420 3455     só estas, mesmo com o arquivo (o raidplan trocou a versão)
//
// Uma arena nova já sai com a imagem pelo `arena-fit --write`. Design: docs/designs/web-clip-arena.md.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { patchArenaText } from './lib/arenaMath.mjs';
import { ARENA_IMAGE_WARN_KB, arenaImageFile, saveArenaImage } from './lib/arenaImage.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARENAS_JSON = path.join(ROOT, 'data', 'arenas.json');
const asked = process.argv.slice(2).filter((x) => /^\d+$/.test(x));

let text = fs.readFileSync(ARENAS_JSON, 'utf8');
const arenas = JSON.parse(text).arenas;
let failed = 0;
for (const [id, a] of Object.entries(arenas)) {
  if (asked.length && !asked.includes(id)) continue;
  // arena de antes do design: a URL do raidplan ainda está em `image`
  const source = a.source ?? (/^https?:/.test(a.image) ? a.image : null);
  if (!source) { console.log(`REVISAR ${id} ${a.name}: sem \`source\` (URL do raidplan) em data/arenas.json`); failed++; continue; }
  if (!asked.length && fs.existsSync(arenaImageFile(id)) && a.source) { console.log(`OK      ${id} ${a.name}: já tem a imagem`); continue; }
  try {
    const { image, kb } = await saveArenaImage(id, source);
    text = patchArenaText(text, id, { image, source }).text;
    console.log(`${kb > ARENA_IMAGE_WARN_KB ? 'ATENÇÃO' : 'OK     '} ${id} ${a.name}: ${image}, ${kb} KB${kb > ARENA_IMAGE_WARN_KB ? ` (acima de ${ARENA_IMAGE_WARN_KB} KB)` : ''}`);
  } catch (e) {
    console.log(`REVISAR ${id} ${a.name}: ${e.message}`);
    failed++;
  }
}
fs.writeFileSync(ARENAS_JSON, text);
if (failed) process.exitCode = 1;
