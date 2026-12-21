// Prepara os arquivos de uma release com atualização automática.
//
//   npm run release:build            # tauri build assinado (chave em ~/.tauri/wipe-cause.key)
//   node scripts/release.mjs notas.md   # seções "## Português" e "## English"
//
// Gera em target/release/upload/:
//   WipeCause_<versão>_x64-setup.exe   instalador (nome sem espaço: vira a URL do asset)
//   WipeCause_x64-setup.exe            a mesma cópia com nome fixo: o botão de download do README
//                                      aponta para releases/latest/download/ com este nome
//   latest.json                        o que o app instalado consulta para se atualizar
// e imprime o comando `gh release create` que publica os dois.
//
// Antes, confere o que vai para o PC de todo mundo: a versão igual em todos os arquivos, o código
// igual ao da `main` publicada, a versão ainda não lançada, os testes da `main` passando e o
// instalador feito depois do último commit. `--force` só avisa (ex.: GitHub fora do ar).

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const conf = JSON.parse(fs.readFileSync(path.join(root, 'src-tauri/tauri.conf.json'), 'utf8'));
const version = conf.version;
const repo = 'keter45/wipe-cause';

const args = process.argv.slice(2);
const force = args.includes('--force');
const run = (cmd, ...a) => execFileSync(cmd, a, { cwd: root, encoding: 'utf8' }).trim();
const problems = [];
/** `f` devolve o problema (texto) ou nada; se a própria conferência falhar, isso também é problema. */
const check = (what, f) => {
  try {
    const p = f();
    if (p) problems.push(p);
  } catch (e) {
    problems.push(`não deu para conferir ${what}: ${String(e.stderr || e.message).trim().split('\n')[0]}`);
  }
};

const nsis = path.join(root, 'target/release/bundle/nsis');
const exe = fs.readdirSync(nsis).find((f) => f.endsWith(`_${version}_x64-setup.exe`));
if (!exe) throw new Error(`instalador da versão ${version} não encontrado em ${nsis}: rode npm run release:build`);
const sigPath = path.join(nsis, `${exe}.sig`);
if (!fs.existsSync(sigPath)) throw new Error(`${exe}.sig não existe: o build não foi assinado (TAURI_SIGNING_PRIVATE_KEY)`);

check('as versões', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  const cargo = /^version = "(.+?)"/m.exec(fs.readFileSync(path.join(root, 'Cargo.toml'), 'utf8'))?.[1];
  if (pkg !== version || cargo !== version) return `versões diferentes: tauri.conf.json ${version}, package.json ${pkg}, Cargo.toml ${cargo}`;
});
check('o código', () => {
  if (run('git', 'status', '--porcelain', '--untracked-files=no')) return 'há mudanças sem commit: o instalador pode ter código que não está no GitHub';
  run('git', 'fetch', '--quiet', 'origin', 'main');
  if (run('git', 'rev-parse', 'HEAD') !== run('git', 'rev-parse', 'origin/main')) return 'este commit não é o último da main no GitHub';
});
check('o instalador', () => {
  if (fs.statSync(path.join(nsis, exe)).mtimeMs < Number(run('git', 'log', '-1', '--format=%ct')) * 1000) return 'o instalador é mais velho que o último commit: rode npm run release:build de novo';
});
check('a versão no GitHub', () => {
  if (run('git', 'ls-remote', '--tags', 'origin', `refs/tags/v${version}`)) return `a v${version} já foi lançada`;
});
check('os testes', () => {
  const runs = JSON.parse(run('gh', 'run', 'list', '-R', repo, '--workflow', 'pages.yml', '--commit', run('git', 'rev-parse', 'HEAD'), '--limit', '1', '--json', 'status,conclusion'));
  if (runs[0]?.conclusion !== 'success') return `os testes da main não passaram neste commit (${runs[0] ? runs[0].conclusion || runs[0].status : 'ainda não rodaram'})`;
});
if (problems.length) {
  console.error(problems.map((p) => `  - ${p}`).join('\n'));
  if (!force) {
    console.error('nada foi gerado. Resolva os itens acima (ou use --force, sabendo o que vai junto).');
    process.exit(1);
  }
}

const out = path.join(root, 'target/release/upload');
fs.mkdirSync(out, { recursive: true });
const asset = `WipeCause_${version}_x64-setup.exe`;
fs.copyFileSync(path.join(nsis, exe), path.join(out, asset));
const stable = 'WipeCause_x64-setup.exe';
fs.copyFileSync(path.join(nsis, exe), path.join(out, stable));

// notas nas duas línguas: uma seção "## Português" e uma "## English" (o app mostra a do idioma
// escolhido; o GitHub, as duas)
const notesFile = args.find((a) => !a.startsWith('--'));
if (!notesFile) throw new Error('falta o arquivo de notas (com as seções "## Português" e "## English")');
const notes = fs.readFileSync(notesFile, 'utf8').trim();
for (const h of ['## Português', '## English']) {
  if (!notes.split(/\r?\n/).some((l) => l.trim() === h)) throw new Error(`as notas precisam da seção "${h}": o app é sempre nas duas línguas`);
}
const latest = {
  version,
  notes,
  pub_date: new Date().toISOString(),
  platforms: {
    'windows-x86_64': {
      signature: fs.readFileSync(sigPath, 'utf8').trim(),
      url: `https://github.com/${repo}/releases/download/v${version}/${asset}`,
    },
  },
};
fs.writeFileSync(path.join(out, 'latest.json'), JSON.stringify(latest, null, 2) + '\n');

console.log(`pronto em ${path.relative(root, out)}:`);
console.log(`  ${asset}`);
console.log(`  ${stable}`);
console.log('  latest.json');
console.log('\npublicar:');
console.log(
  `  gh release create v${version} "${path.relative(root, path.join(out, asset))}" "${path.relative(root, path.join(out, stable))}" "${path.relative(root, path.join(out, 'latest.json'))}" --title "v${version}" --notes-file "${notesFile}"`,
);
