import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MechanicResult } from '../types';
import { groupParts, isPicked, loadPicks, metricSectionId, pageBlocks, PageCard, pickedSections, savePicks, setPicked, type PageSection } from './pageShare';
import { bossSections, nightSections } from '../components/SummaryPanels';
import { saveBossMetrics } from './bossMetrics';
import { bossPosts, nightPosts } from './sharePosts';
import { player, pull } from './test-fixtures';

const sec = (id: string, byDefault = true, group?: 'metrics'): PageSection => ({ id, title: id, byDefault, group, render: () => <p>{id}</p> });

const mech = (over: Partial<MechanicResult>): MechanicResult => ({
  key: 'wave', name: 'Wave', spellId: 1, kind: 'avoidable_damage', severity: 'minor', tip: '', evaluated: true, failures: 0, summary: '', players: [], events: [], ...over,
});
const mp = (guid: string, count: number) => ({ guid, name: `${guid}-Realm`, count, amount: 0, firstT: 0, credit: false, message: '' });

// 3 players, A em todos os pulls (tomou em 2), B só nos 2 primeiros
const pulls = [
  pull(0, 0, 60_000, { players: [player('A'), player('B')], mechanics: [mech({ failures: 2, players: [mp('A', 1), mp('B', 1)] })] }),
  pull(1, 100_000, 60_000, { players: [player('A'), player('B')], mechanics: [mech({ failures: 1, players: [mp('A', 3)] })] }),
  pull(2, 200_000, 60_000, { players: [player('A')], mechanics: [mech({ failures: 0 })] }),
];

const store = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
beforeEach(() => store.clear());

describe('escolha de cartões', () => {
  it('guarda só a diferença do padrão; cartão novo entra pelo padrão dele', () => {
    const a = sec('a');
    const b = sec('b', false);
    let p = loadPicks('boss');
    expect([isPicked(p, a), isPicked(p, b)]).toEqual([true, false]);
    p = setPicked(p, a, false);
    p = setPicked(p, b, true);
    expect(p).toEqual({ off: ['a'], on: ['b'] });
    savePicks('boss', p);
    // métrica adicionada depois: marcada pelo padrão
    expect(pickedSections('boss', [a, b, sec('metric:1.novo', true, 'metrics')]).map((s) => s.id)).toEqual(['b', 'metric:1.novo']);
    // voltar ao padrão limpa a diferença
    expect(setPicked(setPicked(p, a, true), b, false)).toEqual({ off: [], on: [] });
    // a escolha é por tela
    expect(loadPicks('night')).toEqual({ off: [], on: [] });
  });

  it('métricas seguidas viram uma grade; o resto, um bloco por cartão', () => {
    const blocks = pageBlocks([sec('a'), sec('m1', true, 'metrics'), sec('m2', true, 'metrics'), sec('b'), sec('m3', true, 'metrics')]);
    expect(blocks.map((b) => b.map((s) => s.id))).toEqual([['a'], ['m1', 'm2'], ['b'], ['m3']]);
  });

  it('corta a página em imagens de até 1600 px; bloco maior vai sozinho', () => {
    expect(groupParts([500, 500, 500, 500], 120)).toEqual([[0, 1], [2, 3]]);
    expect(groupParts([2000, 300, 300], 120)).toEqual([[0], [1, 2]]);
    expect(groupParts([], 120)).toEqual([]);
  });
});

describe('cartões da noite e do boss', () => {
  it('o boss: números, progresso, uma seção por métrica escolhida, placar; padrão como no design', () => {
    saveBossMetrics(pulls[0].encounterId, ['wave']);
    const s = bossSections(pulls);
    const ids = s.map((x) => x.id);
    expect(ids).toContain('boss.stats');
    expect(ids).toContain(metricSectionId(pulls[0].encounterId, 'wave'));
    expect(s.filter((x) => x.byDefault).map((x) => x.id)).toEqual(['boss.stats', 'boss.topCause', 'boss.progress', metricSectionId(pulls[0].encounterId, 'wave'), 'boss.causes', 'boss.scoreboard']);
    expect(nightSections(pulls).filter((x) => x.byDefault).map((x) => x.id)).toEqual(['night.time', 'night.bosses', 'night.deaths']);
  });

  it('a imagem de uma métrica sozinha: estreita, sem botões, com "hits · em/jogou"', () => {
    saveBossMetrics(pulls[0].encounterId, ['wave']);
    const metric = bossSections(pulls).find((x) => x.group === 'metrics')!;
    const html = renderToStaticMarkup(<PageCard frame={{ tone: 'wipe', title: 'Boss', sub: '', metricsTitle: 'Métricas' }} sections={[metric]} />);
    expect(html).toContain('page-share narrow');
    expect(html).toContain('share-still');
    // A: 4 hits em 2 dos 3 pulls que jogou; B: 1 hit em 1 dos 2
    expect(html).toMatch(/4×<\/strong><span[^>]*>2\/3</);
    expect(html).toMatch(/1×<\/strong><span[^>]*>1\/2</);
    expect(html).toContain('4 hits em 2 dos 3 pulls que jogou');
  });

  it('posts: marcados ou a página inteira; nada marcado, nada para mandar', () => {
    saveBossMetrics(pulls[0].encounterId, ['wave']);
    expect(bossPosts('Boss', pulls, 'summary')).toHaveLength(1);
    const all = bossSections(pulls);
    savePicks('boss', all.reduce((p, s) => setPicked(p, s, false), loadPicks('boss')));
    expect(bossPosts('Boss', pulls, 'summary')).toHaveLength(0);
    expect(bossPosts('Boss', pulls, 'full')).toHaveLength(1);
    // o fim da noite no ao vivo leva também o boss sem kill (aqui com nada marcado no boss)
    expect(nightPosts(pulls, 'summary', { withBosses: true })).toHaveLength(1);
  });
});
