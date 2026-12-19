import { expect, test } from 'vitest';
import { addTier, formatRegistry, isPtrRaid, raidFromJournal, raidId, raidOf, rioSlugOf, upsertRaid } from './raidRegistry.mjs';

const instance = { ID: '1327', Name_lang: 'The Worldcore' };
const encounters = [
  { DungeonEncounterID: '3544', OrderIndex: '6', Name_lang: 'The Oracle' },
  { DungeonEncounterID: '3540', OrderIndex: '1', Name_lang: 'Azhemoth' },
  { DungeonEncounterID: '3545', OrderIndex: '5', Name_lang: 'Gemellus Prime' },
];

test('slug da pasta e do Raider.IO', () => {
  expect(raidId('The Worldcore')).toBe('worldcore');
  expect(raidId("The Unbinding of Kith'ix")).toBe('unbinding-of-kithix');
  expect(rioSlugOf("The Unbinding of Kith'ix")).toBe('the-unbinding-of-kithix');
});

test('raide do Journal: ordem do OrderIndex e nomes', () => {
  const r = raidFromJournal(instance, encounters);
  expect(r.encounters).toEqual([3540, 3545, 3544]);
  expect(r.bosses['3545']).toBe('Gemellus Prime');
  expect(r.id).toBe('worldcore');
  expect(r.wclZone).toBe(null);
  // a que já estava guarda zona, slug e data
  const kept = raidFromJournal(instance, encounters, { id: 'worldcore', wclZone: 60, rioSlug: 'x', release: '2027-03-01' });
  expect(kept.wclZone).toBe(60);
  expect(kept.release).toBe('2027-03-01');
});

test('tier novo, raide nova, troca e conflito', () => {
  const reg = { tiers: [{ id: 's2', release: '2026-08-18', raids: [{ id: 'old', journalInstance: 1, encounters: [10] }] }] };
  addTier(reg, { id: 's3', expansion: 'Midnight', season: 3, release: null, rioExpansion: 11 });
  expect(reg.tiers.map((t) => t.id)).toEqual(['s3', 's2']);
  const r = raidFromJournal(instance, encounters);
  expect(upsertRaid(reg, 's3', r).conflicts).toEqual([]);
  expect(raidOf(reg, 3540).raid.id).toBe('worldcore');
  // de novo: troca, não duplica
  upsertRaid(reg, 's3', raidFromJournal(instance, encounters.slice(0, 2)));
  expect(reg.tiers[0].raids.length).toBe(1);
  // boss que já é de outra raide: conflito, nada muda
  const clash = { ...r, id: 'novo', journalInstance: 9, encounters: [10] };
  expect(upsertRaid(reg, 's3', clash).conflicts).toEqual([10]);
  expect(reg.tiers[0].raids.length).toBe(1);
});

test('PTR pela data', () => {
  const tier = { release: '2027-02-23' };
  expect(isPtrRaid(tier, {}, '2026-12-19')).toBe(true);
  expect(isPtrRaid(tier, {}, '2027-02-23')).toBe(false);
  expect(isPtrRaid({ release: null }, {}, '2030-01-01')).toBe(true);
  expect(isPtrRaid(tier, { release: '2027-04-01' }, '2027-03-01')).toBe(true);
});

test('formato: bosses numa linha', () => {
  const out = formatRegistry({ tiers: [{ id: 'x', raids: [{ encounters: [1, 2, 3] }] }] });
  expect(out).toMatch(/"encounters": \[1, 2, 3\]/);
});
