import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Burst } from '../../types';
import type { Sample } from '../../lib/performance';
import { lossMoments } from '../../lib/bursts';
import { mmss } from '../../lib/format';
import { player, pull } from '../../lib/test-fixtures';
import { Advantage } from './Advantage';
import { LossMoments } from './LossMoments';

const burst = (start: number, damage: number): Burst => ({ start, end: start + 20_000, cooldowns: [{ t: start, spellId: 191634, name: 'Stormkeeper', source: null }], damage, hits: 100, crits: 30, critAmount: 0, spells: [] });
const sample = (guid: string, bursts: Burst[], extra: Record<number, number> = {}): Sample => {
  const p = player(guid, { bursts, aliveMs: 200_000, damageTimeline: Array.from({ length: 40 }, (_, i) => extra[i] ?? 100), casts: [{ spellId: 191634, name: 'Stormkeeper', times: bursts.map((b) => b.start) }] });
  return { pull: pull(0, 0, 200_000, { players: [p] }), player: p };
};

describe('Onde perdeu dano: os mesmos momentos na aba e na página Você', () => {
  // a maior perda é o burst 2; depois um trecho fora de burst; depois o burst 1
  const me = sample('A', [burst(5_000, 950), burst(90_000, 400)]);
  const ref = sample('Fulano', [burst(5_000, 1_000), burst(90_000, 2_000)], { 30: 300, 31: 300, 32: 300 });
  const numbered = (html: string) => [...html.matchAll(/<strong[^>]*>(Burst \d+|\d+:\d\d–\d+:\d\d)<\/strong>/g)].map((x) => x[1]);
  const tab = (over = {}) => renderToStaticMarkup(<Advantage me={me} ref_={ref} refLabel="Fulano" unit="DPS" casts {...over} />);

  it('na mesma ordem, com o burst incluído', () => {
    const want = lossMoments(me, ref).map((m) => (m.burst ? `Burst ${m.burst.n}` : `${mmss(m.startMs)}–${mmss(m.endMs)}`));
    expect(want).toEqual(['Burst 2', '2:30–2:45', 'Burst 1']);
    expect(numbered(tab())).toEqual(want);
    expect(numbered(tab({ still: true }))).toEqual(want);
    expect(numbered(renderToStaticMarkup(<LossMoments me={me} ref_={ref} refName="Fulano" unit="DPS" />))).toEqual(want);
  });

  it('o burst abre com barras, crítico e casts; o trecho, sem crítico', () => {
    const first = tab({ pick: true });
    expect(numbered(first)).toEqual(['Burst 2']);
    for (const piece of ['window-damage', 'crit-dots', 'ctl-casts']) expect(first).toContain(piece);
    expect(tab({ still: true }).match(/crit-dots/g)).toHaveLength(2);
  });
});
