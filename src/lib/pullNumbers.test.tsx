// O mesmo pull tem que dar os mesmos números em todas as telas: erros (Início × Métricas do grupo ×
// Mecânicas) e a vida do boss (lista de pulls × cabeçalho do pull).
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MechanicResult } from '../types';
import { death, player, pull } from './test-fixtures';
import { analyzePull, pullMistakes } from './verdict';
import { headerProgress } from './bossHeader';
import { metricNight } from './bossMetrics';
import { PullList } from '../components/PullList';

const waves: MechanicResult = {
  key: 'waves', name: 'Caustic Waves', spellId: 5, kind: 'avoidable_damage', severity: 'wipe', tip: '', evaluated: true, failures: 19, incidents: 16, summary: '',
  players: [
    { guid: 'A', name: 'A-Realm', count: 12, incidents: 10, amount: 0, firstT: 1000, credit: false, message: '' },
    { guid: 'B', name: 'B-Realm', count: 7, incidents: 6, amount: 0, firstT: 2000, credit: false, message: '' },
  ],
  events: [],
};

describe('os números de um pull', () => {
  it('erros: a mesma conta no Início e nas Métricas do grupo', () => {
    const p = pull(0, 0, 60_000, { mechanics: [waves] });
    const [m] = pullMistakes(p, analyzePull(p));
    expect(m).toMatchObject({ name: 'Caustic Waves', people: 2, times: 16 });
    expect(metricNight([p], 'waves')?.total).toBe(m.times);
    expect(m.finding.detail).toBe('A: 10 erros (12 acertos) · B: 6 erros (7 acertos)');
  });

  it('achado: a mecânica da regra dele, mesmo com outra regra na mesma habilidade', () => {
    const other: MechanicResult = { ...waves, key: 'other', name: 'Outra', severity: 'minor', failures: 3, incidents: 3 };
    const p = pull(0, 0, 60_000, { mechanics: [other, waves] });
    expect(pullMistakes(p, analyzePull(p))[0]).toMatchObject({ name: 'Caustic Waves', times: 16 });
  });

  it('vida do boss: lista e cabeçalho mostram a do corte, com a do fim à parte', () => {
    const p = pull(0, 0, 300_000, {
      cutoffT: 200_000,
      phaseCount: 3,
      phaseMarks: [{ key: 'p1', name: 'Fase 1', t: 0 }, { key: 'p2', name: 'Fase 2', t: 100_000 }, { key: 'p3', name: 'Fase 3', t: 250_000 }],
      phaseHpPct: 90.2,
      phaseHpPctAtCutoff: 41.5,
      players: [player('A'), player('B')],
      deaths: [death('A', 199_000)],
    } as Partial<Parameters<typeof PullList>[0]['pulls'][number]>);
    const list = renderToStaticMarkup(<PullList pulls={[p]} selected={p.id} onSelect={() => {}} summary={null} onSummary={() => {}} />);
    expect(list).toContain('<small>P2</small> 41%');
    expect(headerProgress(p)).toMatchObject({ big: { label: 'P2', hp: 41.5 }, small: [{ name: 'Boss' }], atEnd: 'P3 90.2%' });
    // o corte não mudou nada, ou não houve corte: sem a segunda leitura
    expect(headerProgress({ ...p, cutoffT: null }).atEnd).toBeNull();
    expect(headerProgress({ ...p, cutoffT: 260_000, phaseHpPctAtCutoff: 90.2 }).atEnd).toBeNull();
  });

  it('sem troca de fase, a vida somada da fase também manda no número grande', () => {
    const one = pull(0, 0, 60_000, { phaseMarks: [{ key: 'p1', name: 'Fase 1', t: 0 }], phaseHpPct: 84.9 } as Partial<Parameters<typeof PullList>[0]['pulls'][number]>);
    expect(headerProgress(one)).toMatchObject({ big: { label: 'P1', hp: 84.9 }, small: [{ name: 'Boss', hp: 50 }] });
    // a vida é a do boss principal: o nome dele no rótulo
    expect(headerProgress(pull(0, 0, 60_000))).toMatchObject({ big: { label: 'Boss', hp: 50, isPhase: false }, small: [] });
  });
});
