import { beforeEach, describe, expect, it } from 'vitest';
import { getViewerPrefs, resetViewerPrefs, setViewerMe, setViewerPreset, toggleViewerSection, VIEWER_PRESETS } from './viewerPrefs';

describe('preferências pessoais do visitante', () => {
  beforeEach(() => {
    resetViewerPrefs();
  });

  it('começa na visão completa (Staff) sem personagem fixado', () => {
    const p = getViewerPrefs();
    expect(p.preset).toBe('staff');
    expect(p.me).toBeNull();
    expect(p.sections).toEqual(VIEWER_PRESETS.staff);
  });

  it('trocar perfil atualiza os blocos visíveis', () => {
    setViewerPreset('essential');
    expect(getViewerPrefs().preset).toBe('essential');
    expect(getViewerPrefs().sections.night).toBe(false);
    expect(getViewerPrefs().sections.metrics).toBe(false);
    expect(getViewerPrefs().sections.why).toBe(true);
  });

  it('ligar/desligar um bloco muda para custom e restaurar volta ao padrão', () => {
    setViewerPreset('essential');
    toggleViewerSection('night', true);
    expect(getViewerPrefs().preset).toBe('custom');
    expect(getViewerPrefs().sections.night).toBe(true);
    resetViewerPrefs();
    expect(getViewerPrefs().preset).toBe('staff');
  });

  it('escolher Quem sou eu liga o bloco pessoal e voltar para Todos desliga', () => {
    setViewerMe('Kondzhila');
    expect(getViewerPrefs().me).toBe('Kondzhila');
    expect(getViewerPrefs().sections.me).toBe(true);
    setViewerMe(null);
    expect(getViewerPrefs().me).toBeNull();
    expect(getViewerPrefs().sections.me).toBe(false);
  });
});
