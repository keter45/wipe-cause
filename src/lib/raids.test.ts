import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { TIERS, isPtr, latestTier, raidOf, raidOrder, tierOf, tierStatus, wholeTier } from './raids';

const ROOT = path.resolve(__dirname, '../..');
const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`);

describe('registro dos tiers (data/raids.json)', () => {
  it('nenhum boss em duas raides', () => {
    const seen = new Map<number, string>();
    for (const t of TIERS)
      for (const r of t.raids)
        for (const e of r.encounters) {
          expect(seen.get(e), `encounter ${e} em ${seen.get(e)} e ${r.id}`).toBeUndefined();
          seen.set(e, r.id);
        }
  });

  it('cada regra de boss está na pasta da raide dela', () => {
    const dir = path.join(ROOT, 'encounters');
    for (const folder of fs.readdirSync(dir)) {
      if (folder.startsWith('_') || !fs.statSync(path.join(dir, folder)).isDirectory()) continue;
      for (const f of fs.readdirSync(path.join(dir, folder)).filter((x) => x.endsWith('.yaml'))) {
        const src = fs.readFileSync(path.join(dir, folder, f), 'utf8');
        const raid = /^raid:\s*(\S+)/m.exec(src)?.[1];
        const id = Number(/^encounter_id:\s*(\d+)/m.exec(src)?.[1]);
        expect(raid, `${folder}/${f}`).toBe(folder);
        expect(raidOf(id)?.id, `${folder}/${f} (encounter ${id})`).toBe(folder);
      }
    }
  });

  it('do tier mais novo para o mais antigo', () => {
    const dates = TIERS.map((t) => (t.release ? day(t.release) : Infinity));
    expect([...dates].sort((a, b) => b - a)).toEqual(dates);
  });
});

describe('raids', () => {
  it('a ordem segue o Journal e põe o tier mais novo antes', () => {
    // Venomous Abyss: The Lost Explorers (3497) antes de Vashnik (3455)
    expect(raidOrder(3497)).toBeLessThan(raidOrder(3455));
    // Temporada 3 antes da 2; dentro do tier, a raide principal antes da pequena
    expect(raidOrder(3547)).toBeLessThan(raidOrder(3470));
    expect(raidOrder(3492)).toBeLessThan(raidOrder(3379));
    expect(raidOrder(999999)).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('tier e raide de cada boss', () => {
    expect(tierOf(3513)?.id).toBe('midnight-2');
    expect(raidOf(3513)?.name).toBe("The Unbinding of Kith'ix");
    expect(tierOf(3540)?.id).toBe('midnight-3');
    expect(tierOf(1)).toBeNull();
  });

  it('estado pela data de lançamento', () => {
    const s3 = TIERS.find((t) => t.id === 'midnight-3')!;
    const s2 = TIERS.find((t) => t.id === 'midnight-2')!;
    const dec = day('2026-12-19');
    expect(tierStatus(s3, dec)).toBe('ptr');
    expect(tierStatus(s2, dec)).toBe('current');
    expect(latestTier(dec).id).toBe('midnight-2');
    const mar = day('2027-03-01');
    expect(tierStatus(s3, mar)).toBe('current');
    expect(tierStatus(s2, mar)).toBe('past');
    expect(latestTier(mar).id).toBe('midnight-3');
  });

  it('pull de PTR: antes do lançamento da raide dele', () => {
    expect(isPtr(3540, day('2027-01-10'))).toBe(true);
    expect(isPtr(3540, day('2027-02-24'))).toBe(false);
    // Kith'ix saiu depois do resto do tier
    expect(isPtr(3513, day('2026-09-01'))).toBe(true);
    expect(isPtr(3513, day('2026-10-20'))).toBe(false);
    expect(isPtr(3492, day('2026-09-01'))).toBe(false);
    // boss fora do registro e sem data nunca são PTR
    expect(isPtr(1, 0)).toBe(false);
    expect(isPtr(3540, null)).toBe(false);
  });

  it('o tier inteiro junta os bosses das raides', () => {
    const s2 = TIERS.find((t) => t.id === 'midnight-2')!;
    const all = wholeTier(s2);
    expect(all.encounters).toHaveLength(10);
    expect(all.name).toContain('The Venomous Abyss');
  });
});
