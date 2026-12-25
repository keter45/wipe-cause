import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { CastTimeline } from './CastTimeline';
import { messagesOf } from '../../i18n';
import { castTimelineMsg } from './timeline.i18n';

const bolt = (t: number) => ({ spellId: 188196, name: 'Lightning Bolt', t });

describe('linha do tempo dos casts', () => {
  const t = messagesOf(castTimelineMsg);
  const html = renderToStaticMarkup(
    <CastTimeline
      from={0}
      to={15_000}
      lanes={[
        { label: 'Você', casts: [bolt(1_000), bolt(12_000)], idle: [[-5_000, 4_000]], deadAt: 14_000 },
        { label: 'Referência', casts: [bolt(1_000), bolt(3_000), bolt(5_000), bolt(9_000)] },
      ]}
      fmt={(x) => `${x / 1000}s`}
      tick={(x) => `+${x / 1000}`}
    />,
  );

  it('régua com um rótulo a cada 5 s e uma marca por segundo', () => {
    for (const label of ['+0', '+5', '+10', '+15']) expect(html).toContain(`>${label}<`);
    expect(html.match(/ctl-minor/g)).toHaveLength(12);
  });

  it('o parado cortado no trecho, a morte e quantos casts cada um fez (menos que a referência em destaque)', () => {
    expect(html).toContain(`title="${t.idleFor(4_000)} · -5s"`);
    expect(html).toContain(t.died('14s'));
    expect(html).toContain(`ctl-count small tabular warn">${t.casts(2)}`);
    expect(html).toContain(`ctl-count small tabular muted">${t.casts(4)}`);
  });

  it('cada cast tem nome e instante para quem não vê o ícone', () => {
    expect(html).toContain(`aria-label="${t.cast('Lightning Bolt', '3s')}"`);
  });

  it('uma parada de Tab por linha; na imagem, nenhum botão', () => {
    expect(html.match(/<button[^>]*tabindex="0"/g)).toHaveLength(2);
    expect(html.match(/<button[^>]*tabindex="-1"/g)).toHaveLength(4);
    const still = renderToStaticMarkup(<CastTimeline still from={0} to={5_000} lanes={[{ label: 'Você', casts: [bolt(1_000)] }]} fmt={String} tick={String} />);
    expect(still).toContain('ctl-casts');
    expect(still).not.toContain('<button');
  });

  it('quem não usou mostra o aviso no lugar da linha', () => {
    const empty = renderToStaticMarkup(<CastTimeline from={0} to={5_000} lanes={[{ label: 'Você', casts: null, empty: 'não usou' }]} fmt={String} tick={String} />);
    expect(empty).toContain('não usou');
    expect(empty).not.toContain('ctl-track');
  });
});
