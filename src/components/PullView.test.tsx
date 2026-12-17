import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { secondaryTabKeys } from './PullView';
import { LevelsMenu } from './MechanicLevel';

describe('secondaryTabKeys (abas recolhidas em Mais)', () => {
  it('recolhe Interrupts, CDs de cura e Habilidades do boss para quem analisa logs (guild)', () => {
    expect([...secondaryTabKeys({ solo: false, readOnly: false, viewerPreset: 'dps' })].sort()).toEqual([
      'healcds',
      'interrupts',
      'spells',
    ]);
    // mesmo que viewerPrefs tenha healer salvo em localStorage, não vaza fora do modo visitante
    expect([...secondaryTabKeys({ solo: false, readOnly: false, viewerPreset: 'healer' })].sort()).toEqual([
      'healcds',
      'interrupts',
      'spells',
    ]);
  });

  it('recolhe Interrupts, Players e Habilidades do boss no modo solo', () => {
    expect([...secondaryTabKeys({ solo: true, readOnly: false, viewerPreset: 'dps' })].sort()).toEqual([
      'interrupts',
      'players',
      'spells',
    ]);
  });

  it('mantém CDs de cura visível no modo visitante apenas quando o perfil é healer', () => {
    expect([...secondaryTabKeys({ solo: false, readOnly: true, viewerPreset: 'healer' })].sort()).toEqual([
      'interrupts',
      'spells',
    ]);
    expect([...secondaryTabKeys({ solo: false, readOnly: true, viewerPreset: 'dps' })].sort()).toEqual([
      'healcds',
      'interrupts',
      'spells',
    ]);
  });
});

describe('LevelsMenu', () => {
  it('renderiza o botão Níveis com contagem de alterados e abre para baixo quando openDown está ativo', () => {
    const markup = renderToStaticMarkup(
      <LevelsMenu
        openDown
        items={[
          { key: 'a', name: 'Caustic Wave', spellId: 123, level: 'wipe', defaultLevel: 'major' },
          { key: 'b', name: 'Malice', spellId: 456, level: 'minor', defaultLevel: 'minor' },
        ]}
        onSet={() => {}}
      />,
    );
    expect(markup).toContain('weight-menu down');
    expect(markup).toContain('Níveis');
    expect(markup).toContain('>1<');
  });
});
