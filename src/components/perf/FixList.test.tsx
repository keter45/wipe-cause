import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { FixList, vsText } from './FixList';
import { CompareBar } from '../ui/CompareBar';
import { messagesOf } from '../../i18n';
import { perfPageMsg } from './page.i18n';
import type { Loss } from '../../lib/solo';

const loss = (key: string, weightSec: number, extra: Partial<Loss> = {}): Loss => ({
  key,
  kind: 'cooldown',
  title: key,
  detail: '',
  tip: '',
  lost: null,
  weightSec,
  times: [],
  spellId: null,
  ...extra,
});

describe('para o próximo pull: a lista', () => {
  const t = messagesOf(perfPageMsg);

  it('mostra só os 3 de maior custo, com o resto atrás do "Mais N", e o que está certo com ✓', () => {
    const ls = [loss('a', 40), loss('b', 20), loss('c', 10), loss('d', 5), loss('e', 2)];
    const html = renderToStaticMarkup(<FixList losses={ls} healer={false} who="tops" fine={['Wither fora do alvo']} seek={null} />);
    expect(html.match(/class="fix-row /g)).toHaveLength(3);
    expect(html).toContain(t.more(2));
    expect(html).toContain('Wither fora do alvo');
    // o número de cada linha leva a cor do custo
    expect(html).toContain('fix-row cost-high');
    expect(html).toContain('fix-row cost-mid');
  });

  it('com a comparação, a barra lê os dois números; contra o possível, diz "possíveis"', () => {
    const ls = [loss('cd', 30, { vs: { you: 3, ref: 5, kind: 'count', of: true } }), loss('abc', 20, { kind: 'downtime', vs: { you: 0.83, ref: 0.98, kind: 'rate' } })];
    const html = renderToStaticMarkup(<FixList losses={ls} healer={false} who="tops" seek={null} />);
    expect(html).toContain(`aria-label="${t.barLabel('3', t.possible, '5')}"`);
    expect(html).toContain(`aria-label="${t.barLabel('83%', 'tops', '98%')}"`);
  });

  it('sem erros, a frase de nada sério', () => {
    expect(renderToStaticMarkup(<FixList losses={[]} healer={false} who="tops" seek={null} />)).toContain(t.nothing);
  });

  it('formata cada tipo de número', () => {
    expect(vsText(0.5, 'rate')).toBe('50%');
    expect(vsText(2.25, 'perMin')).toBe('2.3/min');
    expect(vsText(65, 'secs')).toBe('1:05');
    expect(vsText(4, 'count')).toBe('4');
  });
});

describe('barra de comparação', () => {
  it('pinta o seu valor e põe a marca da referência na mesma escala; sem referência, sem marca', () => {
    const html = renderToStaticMarkup(<CompareBar value={50} mark={80} max={100} tone="bad" label="Você: 50. tops: 80." />);
    expect(html).toContain('width:50%');
    expect(html).toContain('left:80%');
    expect(html).toContain('tone-bad');
    expect(renderToStaticMarkup(<CompareBar value={120} mark={null} max={100} label="x" />)).not.toContain('cmp-bar-mark');
    expect(renderToStaticMarkup(<CompareBar value={120} mark={null} max={100} label="x" />)).toContain('width:100%');
  });
});
