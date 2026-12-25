import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Burst, PlayerStats } from '../../types';
import { detectCooldowns, type Sample } from '../../lib/performance';
import { player, pull } from '../../lib/test-fixtures';
import { PerfShareCard } from './PerfCard';
import { SoloShareCard } from './SoloCard';

const burst = (start: number, damage: number): Burst => ({ start, end: start + 20_000, cooldowns: [{ t: start, spellId: 191634, name: 'Stormkeeper', source: null }], damage, hits: 100, crits: 30, critAmount: 0, spells: [] });
const sample = (guid: string, damage: number, over: Partial<PlayerStats> = {}): Sample => {
  const p = player(guid, {
    bursts: [burst(10_000, damage * 4)],
    damageTimeline: Array.from({ length: 40 }, () => damage),
    damageDone: damage * 40,
    aliveMs: 200_000,
    casts: [{ spellId: 191634, name: 'Stormkeeper', times: [10_000, 100_000] }],
    damageBySpell: [{ spellId: 188196, name: 'Lightning Bolt', amount: damage * 40, pet: false, hits: 100, crits: 30, critAmount: 0 }],
    ...over,
  });
  return { pull: pull(0, 0, 200_000, { players: [p] }), player: p };
};

describe('imagens de compartilhar: o mesmo da tela, sem controles', () => {
  const [me, ref] = [sample('A', 100), sample('Fulano', 150)];
  const cds = detectCooldowns([me, ref]);
  const cards = (detail: 'summary' | 'full') => [
    renderToStaticMarkup(<SoloShareCard me={me} ref_={ref} refLabel="Fulano" cds={cds} detail={detail} />),
    renderToStaticMarkup(<PerfShareCard me={me} ref_={ref} refName="Fulano (top)" refShort="Fulano" cds={cds} detail={detail} />),
  ];

  it.each(['summary', 'full'] as const)('%s: tem o gráfico de dano e nenhum botão', (detail) => {
    for (const html of cards(detail)) {
      expect(html).toContain('out-chart');
      expect(html).not.toContain('<button');
    }
  });

  it('healer: o título fala de cura, não de dano', () => {
    const heal = (s: Sample): Sample => ({ ...s, player: { ...s.player, role: 'healer', specId: 264, healingTimeline: s.player.damageTimeline } });
    const [h, r] = [heal(me), heal(ref)];
    const html = renderToStaticMarkup(<PerfShareCard me={h} ref_={r} refName="Fulano (top)" refShort="Fulano" cds={cds} detail="summary" />);
    expect(html).toMatch(/Onde você perdeu cura|Where you lost healing/);
    expect(html).not.toMatch(/perdeu dano|lost damage/);
  });

  it('completo: bursts e cooldowns como na tela, com o nome da referência', () => {
    for (const html of cards('full')) {
      expect(html).toContain('burst-map');
      expect(html).toContain('cdt-row');
      expect(html).toContain('<span class="ctl-who small muted">Fulano</span>');
    }
  });
});
