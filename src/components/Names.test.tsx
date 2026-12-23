import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PlayerClassesContext, playerClasses } from '../lib/players';
import { player, pull } from '../lib/test-fixtures';
import { BossIcon, Colored } from './Names';

const pc = playerClasses([
  pull(0, 0, 60_000, { players: [player('A', { name: 'Darq-Azralon-US', class: 'Paladin', takenByAbility: [{ spellId: 1313531, name: 'Acidic Expulsion', source: 'Shrieker', amount: 1, hits: 1 }] })] }),
]);
const html = (node: React.ReactNode) => renderToStaticMarkup(<PlayerClassesContext.Provider value={pc}>{node}</PlayerClassesContext.Provider>);
const icons = (s: string) => s.split('class="spell-icon').length - 1;

describe('Colored: habilidade citada numa frase leva o ícone', () => {
  it('a que só aparece no dano tomado também', () => {
    const s = html(<Colored text="Wipe em P3: Adds ferveram (Acidic Expulsion), Darq morreu" />);
    expect(icons(s)).toBe(1);
    expect(s).toContain('data-spell-id="1313531"');
    expect(s).toContain('class="player-name"');
  });

  it('as que quem escreve já conhece, mesmo fora do log (Melee)', () => {
    expect(icons(html(<Colored text="depois de Melee" />))).toBe(0);
    expect(icons(html(<Colored text="depois de Melee" spells={[{ name: 'Melee', spellId: 1 }]} />))).toBe(1);
  });
});

describe('BossIcon', () => {
  it('pede a imagem sem CORS: a cópia que o mapa do replay deixa no cache não serve para um pedido com CORS', () => {
    const s = html(<BossIcon encounterId={3492} />);
    expect(s).toContain('3492-icon.jpg');
    expect(s.toLowerCase()).not.toContain('crossorigin');
  });
});
