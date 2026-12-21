import { describe, expect, it } from 'vitest';
import { followsLive, homePulls, homeTarget, latestRaid } from './follow';
import { nightsToLoad, type LoadedNights } from './nightTree';
import { pull } from './test-fixtures';

describe('followsLive: quem vai sozinho para o pull novo', () => {
  const v = { page: 'analysis', open: 'C:\\Logs\\a.txt', live: 'c:/logs/a.txt', lastLive: null, atEnd: true };
  it('segue quem está no fim da noite do ao vivo', () => {
    expect(followsLive(v)).toBe(true);
    expect(followsLive({ ...v, atEnd: false })).toBe(false);
  });
  it('quem lê uma noite antiga não sai dela', () => {
    expect(followsLive({ ...v, open: 'velha.txt' })).toBe(false);
  });
  it('log novo na mesma noite: quem acompanhava o anterior continua', () => {
    expect(followsLive({ ...v, open: 'a.txt', lastLive: 'a.txt', live: 'b.txt' })).toBe(true);
  });
  it('sem noite aberta ou na lista de logs, abre; na Evolução, no Tier e nas Configurações, não', () => {
    expect(followsLive({ ...v, open: null })).toBe(true);
    expect(followsLive({ ...v, page: 'browse', open: 'velha.txt' })).toBe(true);
    for (const page of ['trends', 'tier', 'settings', 'donate']) expect(followsLive({ ...v, page })).toBe(false);
  });
});

describe('latestRaid', () => {
  const e = (id: string, raidStartMs: number | null, savedAt: number, raid?: boolean) => ({ id, raidStartMs, savedAt, raid });
  it('é a que começou por último, não a salva por último', () => {
    expect(latestRaid([e('30/11 reanalisada', 100, 999), e('07/12', 200, 210)])?.id).toBe('07/12');
  });
  it('sem horário usa o da gravação; noite só de masmorra fica de fora se houver raide', () => {
    expect(latestRaid([e('a', null, 50), e('b', 40, 45)])?.id).toBe('a');
    expect(latestRaid([e('raide', 100, 100), e('m+', 200, 200, false)])?.id).toBe('raide');
    expect(latestRaid([])).toBeNull();
  });
});

describe('pull do Início', () => {
  const pulls = [pull(2, 2_000, 60_000), pull(1, 1_000, 60_000)];
  it('em ordem, e o último (ou um que não existe) = acompanhar', () => {
    const [first, last] = homePulls(pulls);
    expect(first.startMs).toBeLessThan(last.startMs);
    expect(homeTarget(pulls, first.id)).toBe(first.id);
    expect(homeTarget(pulls, last.id)).toBeNull();
    expect(homeTarget(pulls, 99)).toBeNull();
  });
});

describe('nightsToLoad: noites expandidas na barra lateral', () => {
  const h = [{ id: 'a', savedAt: 1 }, { id: 'b', savedAt: 1 }, { id: 'c', savedAt: 1 }];
  const loaded = (id: string, savedAt: number): LoadedNights => new Map([[id, { savedAt, pulls: [] }]]);
  it('a que deixou de ser a aberta precisa ser lida', () => {
    expect(nightsToLoad(h, new Set(['a', 'b']), new Map(), (e) => e.id === 'b').map((e) => e.id)).toEqual(['a']);
  });
  it('lida, não repete; salva de novo, lê a versão nova', () => {
    expect(nightsToLoad(h, new Set(['a']), loaded('a', 1), () => false)).toEqual([]);
    expect(nightsToLoad(h, new Set(['a']), loaded('a', 0), () => false).map((e) => e.id)).toEqual(['a']);
  });
});
