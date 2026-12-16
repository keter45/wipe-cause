import { beforeEach, describe, expect, it } from 'vitest';
import type { EnemySpell, MechanicResult } from '../types';
import { MemoryStorage } from './sharedPrefs';
import { pull } from './test-fixtures';

(globalThis as { localStorage?: Storage }).localStorage = new MemoryStorage();
const g = await import('./rulesGuide');
const mv = await import('./mechanicView');

const spell = (spellId: number, over: Partial<EnemySpell> = {}): EnemySpell => ({
  spellId,
  name: `Spell ${spellId}`,
  sources: ['Boss'],
  casts: 0,
  hitsOnPlayers: 0,
  damageToPlayers: 0,
  interrupted: 0,
  interruptible: false,
  ...over,
});
const custom = { key: 'mine', name: 'Mine', custom: true } as MechanicResult;
const boss = (over = {}) => pull(1, 0, 60_000, { encounterId: 9001, encounterName: 'New Boss', difficultyId: 16, rulesFile: '_global/geral.yaml', enemySpells: [spell(1, { hitsOnPlayers: 3 })], ...over });

describe('rulesGuide', () => {
  beforeEach(() => {
    localStorage.clear();
    mv.__setMechanicViewState([], []);
  });

  it('estado das regras: só as gerais = nenhuma; arquivo do boss = do app; ajustes ou regra própria = do usuário', () => {
    expect(g.bossRuleState(boss({ rulesFile: '_global/geral.yaml' }))).toBe('none');
    expect(g.bossRuleState(boss({ rulesFile: null }))).toBe('none');
    expect(g.bossRuleState(boss({ rulesFile: 'venomous-abyss/ulatek.yaml' }))).toBe('default');
    expect(g.bossRuleState(boss({ rulesFile: 'venomous-abyss/ulatek.yaml + ajustes' }))).toBe('default');
    expect(g.bossRuleState(boss({ rulesFile: 'ajustes/9001', mechanics: [custom] }))).toBe('custom');
    mv.__setMechanicViewState([], [{ encounter_id: 9001, mechanics: {}, custom: [{ key: 'mine', name: 'Mine', type: 'avoidable_damage' } as never] }]);
    expect(g.bossRuleState(boss({ rulesFile: '_global/geral.yaml' }))).toBe('custom');
  });

  it('a regra embutida conta mesmo sem arquivo no pull (noites antigas)', () => {
    mv.__setMechanicViewState([{ encounterId: 9001, mechanics: [{ key: 'x', name: 'X', severity: 'major' }] }], []);
    expect(g.bossRuleState(boss({ rulesFile: '_global/geral.yaml' }))).toBe('default');
  });

  it('o guia: só em raide, com habilidades, sem regra e sem "agora não"', () => {
    expect(g.showRulesGuide(boss())).toBe(true);
    expect(g.showRulesGuide(boss({ difficultyId: 8 }))).toBe(false);
    expect(g.showRulesGuide(boss({ enemySpells: [] }))).toBe(false);
    g.dismissGuide(9001);
    expect(g.showRulesGuide(boss())).toBe(false);
    expect(g.showRulesGuide(boss({ encounterId: 9002 }))).toBe(true);
  });

  it('sugestões: as de mais dano na raide e uma cortável; sem as que já têm regra', () => {
    const p = boss({
      enemySpells: [
        spell(11, { hitsOnPlayers: 40, damageToPlayers: 900_000 }),
        spell(2, { hitsOnPlayers: 5, damageToPlayers: 2_000_000 }),
        spell(3, { hitsOnPlayers: 2, damageToPlayers: 100 }),
        spell(4, { casts: 12, interruptible: true }),
        spell(5, { casts: 30 }),
        spell(1_000_001, { hitsOnPlayers: 1, damageToPlayers: 1 }),
        { ...spell(1, { hitsOnPlayers: 900, damageToPlayers: 9_000_000 }), name: 'Melee' },
      ],
    });
    expect(g.suggestedSpells(p).map((s) => [s.spell.spellId, s.reason])).toEqual([
      [2, 'damage'],
      [11, 'damage'],
      [4, 'interrupt'],
    ]);
    expect(g.suggestedSpells(p, new Set([2, 4])).map((s) => s.spell.spellId)).toEqual([11, 3, 1_000_001]);
  });
});
