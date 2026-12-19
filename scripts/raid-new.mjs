// Raide nova num comando (docs/designs/raid-tiers.md): lê a raide no Encounter Journal (wago.tools), põe no
// tier em data/raids.json (bosses na ordem do Journal, com os nomes) e cria a pasta das regras
// (encounters/<raide>/). Confere o slug e a data no Raider.IO. No fim, um relatório OK / ATENÇÃO / REVISAR.
//
//   npm run raid:new -- <journalInstance> --tier <id>                       tier que já existe
//   npm run raid:new -- 1327 --tier midnight-3 --branch wowxptr              raide do PTR
//   npm run raid:new -- <journalInstance> --tier <id> --expansion Midnight --season 3 [--release AAAA-MM-DD]
//                                                                            tier novo
//   --wcl-zone N   --rio-slug <slug>   --rio-expansion N (padrão: o do tier ou 11)   --fresh   --dry (só mostra)
//
// Depois, cada boss pelo `npm run boss:new -- <encounter> [--branch wowxptr]` (skill boss-new).

import fs from 'node:fs';
import path from 'node:path';
import { ROOT, writeReport } from './lib/checks.mjs';
import { loadDb2 } from './lib/bossSources.mjs';
import { addTier, formatRegistry, loadRegistry, raidFromJournal, REGISTRY, releaseOf, saveRegistry, upsertRaid } from './lib/raidRegistry.mjs';

const argv = process.argv.slice(2);
const opt = (n, d = null) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const flag = (n) => argv.includes(`--${n}`);
const instanceId = Number(argv.find((a, i) => /^\d+$/.test(a) && !argv[i - 1]?.startsWith('--')));
const tierId = opt('tier');
if (!instanceId || !tierId) {
  console.error('uso: npm run raid:new -- <journalInstance> --tier <id> [--branch wowxptr] [--expansion Midnight --season 3 --release AAAA-MM-DD] [--wcl-zone N] [--rio-slug slug] [--dry]');
  process.exit(1);
}
const branch = opt('branch');
const fresh = flag('fresh');
const items = [];
const RANK = { OK: 0, ATENÇÃO: 1, REVISAR: 2 };
const add = (level, text) => {
  items.push({ level, text });
  console.log(`  ${level} ${text}`);
};

const db2 = { fresh, branch };
const [instance] = await loadDb2('JournalInstance', { ...db2, filter: (r) => Number(r.ID) === instanceId });
if (!instance) {
  console.error(`a raide ${instanceId} não está no JournalInstance${branch ? ` (branch ${branch})` : ''}: confira o id ou passe --branch wowxptr para o PTR.`);
  process.exit(1);
}
const encounters = await loadDb2('JournalEncounter', { ...db2, filter: (r) => Number(r.JournalInstanceID) === instanceId });
console.log(`\n== ${instance.Name_lang} (Journal ${instanceId}${branch ? `, ${branch}` : ''}): ${encounters.length} bosses`);

const reg = loadRegistry();
if (!reg.tiers.some((t) => t.id === tierId)) {
  const expansion = opt('expansion');
  const season = Number(opt('season'));
  if (!expansion || !season) {
    console.error(`o tier ${tierId} é novo: passe --expansion e --season (e --release, se já tiver data).`);
    process.exit(1);
  }
  addTier(reg, { id: tierId, expansion, season, release: opt('release'), rioExpansion: Number(opt('rio-expansion', 11)) });
  add('OK', `tier novo: ${tierId} (${expansion} · Temporada ${season})`);
}
const tier = reg.tiers.find((t) => t.id === tierId);
if (opt('release')) tier.release = opt('release');
const keep = reg.tiers.flatMap((t) => t.raids).find((r) => r.journalInstance === instanceId) ?? null;
const raid = raidFromJournal(instance, encounters, keep);
if (opt('wcl-zone')) raid.wclZone = Number(opt('wcl-zone'));
if (opt('rio-slug')) raid.rioSlug = opt('rio-slug');
if (!raid.encounters.length) add('REVISAR', 'a raide não tem bosses no Journal: confira o id e o --branch.');
for (const id of raid.encounters) add('OK', `${id} ${raid.bosses[String(id)]}`);

const { conflicts } = upsertRaid(reg, tierId, raid);
if (conflicts.length) add('REVISAR', `boss já em outra raide do registro: ${conflicts.join(', ')}. Nada foi gravado; tire de lá ou confira o id.`);

// Raider.IO: o slug existe? a data bate?
try {
  const res = await fetch(`https://raider.io/api/v1/raiding/static-data?expansion_id=${tier.rioExpansion}`, { headers: { 'User-Agent': 'wipe-cause-dev' } });
  const rio = (await res.json())?.raids?.find((r) => r.slug === raid.rioSlug);
  if (!rio) add('ATENÇÃO', `o Raider.IO não tem a raide \`${raid.rioSlug}\` na expansão ${tier.rioExpansion}: confira o slug (--rio-slug) quando ela aparecer lá.`);
  else {
    const us = String(rio.starts?.us ?? '').slice(0, 10);
    add('OK', `Raider.IO: \`${raid.rioSlug}\` (${rio.encounters?.length ?? '?'} bosses), abre ${us || 'sem data'} nos EUA`);
    if (us && !releaseOf(tier, raid)) add('ATENÇÃO', `o tier não tem data; o Raider.IO diz ${us}: passe --release ${us}.`);
    else if (us && releaseOf(tier, raid) !== us) add('ATENÇÃO', `data do registro (${releaseOf(tier, raid)}) diferente da do Raider.IO (${us}): confira; raide que sai depois do tier leva "release" própria.`);
    if (rio.encounters && rio.encounters.length !== raid.encounters.length) add('ATENÇÃO', `o Raider.IO lista ${rio.encounters.length} bosses e o Journal ${raid.encounters.length}.`);
  }
} catch (e) {
  add('ATENÇÃO', `Raider.IO não respondeu (${String(e.message).split('\n')[0]}): slug e data sem conferir.`);
}
if (raid.wclZone == null) add('ATENÇÃO', 'sem zona do Warcraft Logs (`wclZone`): preencha com --wcl-zone quando o WCL abrir a zona (a tela Tier usa as noites salvas até lá).');
if (!releaseOf(tier, raid)) add('ATENÇÃO', 'sem data de lançamento: o tier fica em PTR até ter --release.');

const status = items.reduce((s, i) => (RANK[i.level] > RANK[s] ? i.level : s), 'OK');
const folder = path.join(ROOT, 'encounters', raid.id);
if (!flag('dry') && !conflicts.length) {
  saveRegistry(reg);
  fs.mkdirSync(folder, { recursive: true });
  if (!fs.readdirSync(folder).length) fs.writeFileSync(path.join(folder, '.gitkeep'), '');
  console.log(`\ngravado: ${path.relative(ROOT, REGISTRY)} e encounters/${raid.id}/`);
} else if (flag('dry')) console.log(`\n--dry: nada gravado. O registro ficaria:\n${formatRegistry(reg)}`);

const md = [
  `# Raide nova: ${raid.name}`,
  '',
  `**${status}** · tier \`${tierId}\` · Journal ${instanceId}${branch ? ` (${branch})` : ''} · pasta \`encounters/${raid.id}/\``,
  '',
  ...items.map((i) => `- **${i.level}** ${i.text}`),
  '',
  `Próximo: \`npm run boss:new -- <encounter>${branch ? ` --branch ${branch}` : ''}\` para cada boss (skill boss-new).`,
].join('\n');
const out = writeReport(path.join(ROOT, 'samples', 'raid'), raid.id, md, { status, tier: tierId, raid, items });
console.log(`relatório: ${out}.md (${status})`);
