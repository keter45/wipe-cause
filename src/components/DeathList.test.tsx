import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { DeathSummary } from './DeathList';
import { messagesOf } from '../i18n';
import { deathMsg } from './DeathList.i18n';
import type { Death, RecapEntry } from '../types';

const hit = (t: number, amount: number, hpPct: number, extra: Partial<RecapEntry> = {}): RecapEntry => ({
  t,
  kind: 'damage',
  spellId: 9001,
  spellName: 'Venom',
  source: 'Altar',
  amount,
  overkill: 0,
  absorbed: 0,
  hpPct,
  ...extra,
});

const death = (extra: Partial<Death> = {}): Death => ({
  order: 1,
  guid: 'Player-1-A',
  name: 'Kaelis',
  class: 'Hunter',
  role: 'dps',
  t: 20_000,
  ignored: false,
  killingBlow: hit(20_000, 600_000, 0, { mechanic: 'venom' }),
  killingBlowMechanic: 'venom',
  deathKind: 'spike',
  stats: { maxHp: 1_000_000, belowHalfMs: 1000, maxHpPctLast3s: 80, damageTaken10s: 1_100_000, healingReceived10s: 100_000, healingPctOfMax10s: 10, underhealed: true },
  debuffs: [],
  mechanicDamage: [{ key: 'venom', name: 'Venom', pct: 67, failT: 19_000 } as Death['mechanicDamage'][number]],
  causedBy: null,
  recap: [
    hit(12_000, 10_000, 99, { spellId: 9002, spellName: 'Scratch' }),
    hit(17_000, 450_000, 55, { spellId: 9003, spellName: 'Slam' }),
    { ...hit(18_000, 20_000, 57), kind: 'heal', spellName: 'Renew' },
    hit(20_000, 600_000, 0, { mechanic: 'venom' }),
  ],
  defensivesRecent: [],
  defensivesAvailable: [{ spellId: 108271, name: 'Astral Shift', kind: 'personal' }],
  usedHealthPotion: false,
  usedHealthstone: true,
  healthstoneKnown: true,
  ...extra,
});

describe('morte: o essencial junto', () => {
  const t = messagesOf(deathMsg);

  it('mostra como caiu, dano × cura e o que tinha na mão, com texto além da cor', () => {
    const html = renderToStaticMarkup(<DeathSummary death={death()} mechanicSpells={new Map([['venom', 9001]])} />);
    expect(html).toContain(t.howFell);
    expect(html).toContain(t.kind.spike.label);
    expect(html).toContain(t.peak3s(80));
    expect(html).toContain(t.ofDamage(67));
    // o nome ganha o ícone no meio da frase: confere o texto, sem as marcas
    expect(html.replace(/<[^>]+>/g, '')).toContain(t.defReady('Astral Shift'));
    expect(html).toContain(t.stoneUsed);
    expect(html).toContain(t.potUnused);
    expect(html).toContain(t.lowHeal);
    // a linha da vida termina em 0 na morte
    expect(html).toMatch(/class="death-hp-line"/);
    expect(html).toContain('100.00,100.00');
  });

  it('na faixa só os golpes que pesam e o da causa; nos maiores golpes os 3 maiores', () => {
    const html = renderToStaticMarkup(<DeathSummary death={death()} mechanicSpells={new Map()} />);
    // 10 mil (1% do HP) fica fora da faixa; 450 mil e o golpe final entram
    expect(html.match(/class="death-hit /g)).toHaveLength(2);
    expect(html).toContain('death-hit cause');
    expect(html.match(/class="dmg tabular"/g)).toHaveLength(3);
    // o maior primeiro: o golpe final (Venom) antes do Slam, e o Scratch por último
    const list = html.slice(html.indexOf('death-top-hits'));
    expect(list.indexOf('Venom')).toBeLessThan(list.indexOf('Slam'));
    expect(list.indexOf('Slam')).toBeLessThan(list.indexOf('Scratch'));
  });

  it('sem vida no log: sem gráfico, o resto continua', () => {
    const d = death({ recap: [], killingBlow: null, deathKind: 'unknown', stats: { ...death().stats, maxHpPctLast3s: null, belowHalfMs: null } });
    const html = renderToStaticMarkup(<DeathSummary death={d} mechanicSpells={new Map()} />);
    expect(html).not.toContain('death-hp-chart');
    expect(html).toContain(t.flowTitle);
    expect(html).toContain(t.atTheTime);
  });
});
