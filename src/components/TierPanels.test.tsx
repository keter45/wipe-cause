import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { TierMissing, TierVersus } from './TierPanels';
import { messagesOf } from '../i18n';
import { tierMsg } from './TierView.i18n';

const nights = [
  { night: '2026-08-24', path: 'wcl:AAA', pulls: 3, bosses: [3470] },
  { night: '2026-09-03', path: 'wcl:BBB,CCC', pulls: 29, bosses: [3445, 3497] },
];

describe('noites da prog só no Warcraft Logs', () => {
  it('mostra quantas noites, os bosses de cada uma e o botão de analisar', () => {
    const t = messagesOf(tierMsg);
    const html = renderToStaticMarkup(<TierMissing nights={nights} busy={false} onAnalyze={() => {}} />);
    expect(html).toContain(t.missingTitle(2));
    expect(html).toContain(t.missingAnalyze(2));
    expect(html.match(/tier-missing-night /g)).toHaveLength(2);
    expect(html.match(/boss-icon/g)).toHaveLength(3);
  });

  it('sem como analisar (link de visualização), só o aviso; sem noites, nada', () => {
    const html = renderToStaticMarkup(<TierMissing nights={nights} busy={false} onAnalyze={null} />);
    expect(html).not.toContain('<button');
    expect(renderToStaticMarkup(<TierMissing nights={[]} busy={false} onAnalyze={() => {}} />)).toBe('');
  });
});

describe('TierVersus densidade de pontos', () => {
  const baseProps = {
    realm: 'Azralon',
    region: 'us',
    guild: 'Us',
    group: 'world' as const,
    onGroup: () => {},
    best: null,
    typical: new Map(),
    names: new Map([[10, 'Alpha']]),
    state: 'ready' as const,
    error: null,
  };

  it('usa spans .tier-dot quando há poucos pontos (<= 200)', () => {
    const html = renderToStaticMarkup(
      <TierVersus
        {...baseProps}
        peers={21}
        versus={[{ encounterId: 10, slug: 'alpha', order: 5, killers: 21, ours: 40, others: Array.from({ length: 20 }, (_, i) => i * 5 + 10), median: 55, more: 12, killDelta: -2, medianKillMs: null }]}
      />,
    );
    expect(html.match(/class="tier-dot"/g)).toHaveLength(20);
    expect(html).not.toContain('tier-dots-density');
    expect(html).toContain('class="tier-dot us"');
  });

  it('usa SVG de densidade compacto quando há muitos pontos (> 200)', () => {
    const others = Array.from({ length: 2000 }, (_, i) => (i % 150) + 1);
    const html = renderToStaticMarkup(
      <TierVersus
        {...baseProps}
        peers={2001}
        versus={[{ encounterId: 10, slug: 'alpha', order: 50, killers: 2001, ours: 40, others, median: 75, more: 1200, killDelta: -2, medianKillMs: null }]}
      />,
    );
    expect(html).toContain('class="tier-dots-density"');
    expect(html.match(/class="tier-dot"/g)).toBeNull();
    expect((html.match(/<path /g) ?? []).length).toBeLessThanOrEqual(4);
    expect(html).toContain('class="tier-dot us"');
    expect(html).toContain('class="tier-dots-median"');
  });
});
