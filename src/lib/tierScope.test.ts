import { describe, expect, it } from 'vitest';
import { autoTier, resolveTier, scopeNights } from './tierScope';
import { TIERS } from './raids';

const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const entry = (encounterId: number | null, iso: string) => ({ encounterId, raidStartMs: day(iso), savedAt: day(iso) });
const s2 = TIERS.find((t) => t.id === 'midnight-2')!;
const s3 = TIERS.find((t) => t.id === 'midnight-3')!;

describe('tier do escopo', () => {
  const dec = day('2026-12-19');

  it('automático: a noite salva mais recente que não é PTR', () => {
    // noite do PTR da Worldcore depois da última noite da Venomous Abyss: continua na Temporada 2
    expect(autoTier([entry(3492, '2026-12-16'), entry(3540, '2026-12-18')], dec).id).toBe('midnight-2');
    // depois do lançamento, a noite da Worldcore troca o tier
    expect(autoTier([entry(3492, '2026-12-16'), entry(3540, '2027-02-24')], day('2027-02-25')).id).toBe('midnight-3');
    // sem noite de tier conhecido: o último lançado
    expect(autoTier([entry(null, '2026-12-16'), entry(1, '2026-12-17')], dec).id).toBe('midnight-2');
    expect(autoTier([], day('2027-03-01')).id).toBe('midnight-3');
  });

  it('a escolha manual vale; tier que saiu do registro volta para o automático', () => {
    const h = [entry(3492, '2026-12-16')];
    expect(resolveTier('midnight-3', h, dec).id).toBe('midnight-3');
    expect(resolveTier('nao-existe', h, dec).id).toBe('midnight-2');
    expect(resolveTier('auto', h, dec).id).toBe('midnight-2');
  });

  it('as noites só com os pulls do tier e sem PTR depois do lançamento', () => {
    const night = (id: string, pulls: [number, string][]) => ({ id, pulls: pulls.map(([encounterId, iso]) => ({ encounterId, startMs: day(iso) })) });
    const nights = [night('a', [[3492, '2026-12-16'], [3540, '2026-12-16']]), night('b', [[3540, '2027-01-10']]), night('c', [[3540, '2027-03-02']])];
    // Temporada 2: só o Ula'tek
    expect(scopeNights(nights, s2, dec).map((n) => [n.id, n.pulls.length])).toEqual([['a', 1]]);
    // Temporada 3 ainda em PTR: os testes ficam
    expect(scopeNights(nights, s3, dec).map((n) => n.id)).toEqual(['a', 'b', 'c']);
    // depois do lançamento: os do PTR saem
    expect(scopeNights(nights, s3, day('2027-03-05')).map((n) => n.id)).toEqual(['c']);
  });

  it('as raides do tier juntas; boss fora do registro e PTR da raide que saiu depois ficam de fora', () => {
    const night = (id: string, pulls: [number, string][]) => ({ id, pulls: pulls.map(([encounterId, iso]) => ({ encounterId, startMs: day(iso) })) });
    // Ula'tek (Venomous Abyss), Nymrissa (Tidebound Grotto), Kith'ix antes e depois do lançamento dele (13/10), boss desconhecido
    const nights = [night('a', [[3492, '2026-10-20'], [3379, '2026-10-20'], [3513, '2026-10-01'], [3513, '2026-10-20'], [99999, '2026-10-20']])];
    expect(scopeNights(nights, s2, dec)[0].pulls.map((p) => p.encounterId)).toEqual([3492, 3379, 3513]);
    expect(scopeNights(nights, s3, dec)).toEqual([]);
  });
});
