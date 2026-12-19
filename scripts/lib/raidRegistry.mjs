// Registro dos tiers e raides (data/raids.json, docs/designs/raid-tiers.md) para os scripts: ler,
// achar a raide de um boss, montar uma raide a partir do Encounter Journal e gravar no mesmo formato.

import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './checks.mjs';
import { slug } from './bossDraft.mjs';

export const REGISTRY = path.join(ROOT, 'data', 'raids.json');

export const loadRegistry = (file = REGISTRY) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** Grava com 2 espaços e a lista de bosses numa linha só (como o arquivo é escrito à mão). */
export function formatRegistry(reg) {
  const out = JSON.stringify(reg, null, 2).replace(/"encounters": \[\s+([^\]]*?)\s+\]/g, (_, list) => `"encounters": [${list.split(',').map((x) => x.trim()).join(', ')}]`);
  return `${out}\n`;
}
export const saveRegistry = (reg, file = REGISTRY) => fs.writeFileSync(file, formatRegistry(reg));

/** Tier e raide de um boss; null fora do registro. */
export function raidOf(reg, encounterId) {
  for (const tier of reg.tiers) for (const raid of tier.raids) if (raid.encounters.includes(Number(encounterId))) return { tier, raid };
  return null;
}

/** Lançamento da raide (o dela ou o do tier), AAAA-MM-DD; null = sem data (PTR). */
export const releaseOf = (tier, raid) => raid.release ?? tier.release ?? null;

/** A raide ainda não saiu (sem data ou data no futuro). */
export const isPtrRaid = (tier, raid, today = new Date().toISOString().slice(0, 10)) => {
  const rel = releaseOf(tier, raid);
  return !rel || rel > today;
};

/** id da raide (pasta das regras): o slug sem o "the-" do começo. */
export const raidId = (name) => slug(name).replace(/^the-/, '');
/** Slug do Raider.IO: o nome inteiro em kebab-case, sem apóstrofo ("the-unbinding-of-kithix"). */
export const rioSlugOf = (name) => slug(name);

/**
 * A raide a partir das linhas do Journal (`JournalInstance` e os `JournalEncounter` dela): bosses na
 * ordem do `OrderIndex`, com o nome de cada um. `keep`: a raide que já estava no registro (zona, slug e
 * data dela ficam).
 */
export function raidFromJournal(instance, encounters, keep = null) {
  const sorted = [...encounters].sort((a, b) => Number(a.OrderIndex) - Number(b.OrderIndex));
  const ids = sorted.map((e) => Number(e.DungeonEncounterID));
  const raid = {
    id: keep?.id ?? raidId(instance.Name_lang),
    name: instance.Name_lang,
    journalInstance: Number(instance.ID),
    wclZone: keep?.wclZone ?? null,
    rioSlug: keep?.rioSlug ?? rioSlugOf(instance.Name_lang),
    ...(keep?.release ? { release: keep.release } : {}),
    encounters: ids,
    bosses: Object.fromEntries(sorted.map((e) => [String(e.DungeonEncounterID), e.Name_lang])),
  };
  return raid;
}

/**
 * Põe a raide no tier (troca a que tem o mesmo Journal ou id; senão entra no fim, a principal vem antes).
 * Devolve os encounters que já estão em outra raide (conflito: nada muda).
 */
export function upsertRaid(reg, tierId, raid) {
  const tier = reg.tiers.find((t) => t.id === tierId);
  if (!tier) throw new Error(`tier ${tierId} não está no registro`);
  const conflicts = raid.encounters.filter((e) => {
    const r = raidOf(reg, e);
    return r && r.raid.id !== raid.id && r.raid.journalInstance !== raid.journalInstance;
  });
  if (conflicts.length) return { conflicts };
  const at = tier.raids.findIndex((r) => r.id === raid.id || (raid.journalInstance && r.journalInstance === raid.journalInstance));
  if (at >= 0) tier.raids[at] = raid;
  else tier.raids.push(raid);
  return { conflicts: [] };
}

/** Tier novo, na ordem do registro (do mais novo para o mais antigo; sem data, no topo). */
export function addTier(reg, tier) {
  if (reg.tiers.some((t) => t.id === tier.id)) return;
  const key = (t) => t.release ?? '9999-99-99';
  reg.tiers.push({ ...tier, raids: tier.raids ?? [] });
  reg.tiers.sort((a, b) => key(b).localeCompare(key(a)));
}
