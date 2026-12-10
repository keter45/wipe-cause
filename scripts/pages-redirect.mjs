// Site antigo (GitHub Pages) depois da mudança para o Cloudflare Pages: uma página só, que leva
// para o mesmo caminho no endereço novo, com a busca e o hash (link fixo `?v=`, guilda `?g=…#k=`).
// Uso: node scripts/pages-redirect.mjs <pasta de saída> <endereço novo>

import fs from 'node:fs';
import path from 'node:path';

const [out, target] = process.argv.slice(2);
if (!out || !target) {
  console.error('uso: node scripts/pages-redirect.mjs <pasta de saída> <endereço novo>');
  process.exit(1);
}
const to = JSON.stringify(target.replace(/\/$/, ''));
const html = `<!doctype html>
<meta charset="utf-8" />
<meta name="google-site-verification" content="oMFeCBoT1KO8JlfRZKwT1k0vYpSq7QtejjdgPfSb2lc" />
<title>Wipe Cause</title>
<meta name="robots" content="noindex" />
<script>
  // /wipe-cause/<resto> -> <endereço novo>/<resto>, guardando ?busca e #hash
  var rest = location.pathname.replace(/^\\/wipe-cause\\/?/, '');
  location.replace(${to} + '/' + rest + location.search + location.hash);
</script>
<noscript><a href=${to}>Wipe Cause</a></noscript>
`;
fs.mkdirSync(out, { recursive: true });
for (const f of ['index.html', '404.html']) fs.writeFileSync(path.join(out, f), html);
if (fs.existsSync('site')) {
  for (const f of fs.readdirSync('site')) {
    if (/^google[a-f0-9]+\.html$/.test(f)) fs.copyFileSync(path.join('site', f), path.join(out, f));
  }
}
console.log(`redirecionamento para ${target} em ${out}`);
