import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { TierMissing } from './TierPanels';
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
