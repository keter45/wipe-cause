// Os cinco níveis de uma mecânica (docs/designs/mechanic-customization.md), com o mesmo nome em todas
// as telas: Causa do wipe, Grave, Leve, Só dados e Escondida. Módulo puro (sem backend), para os
// cálculos e os testes.

import type { MechanicSeverity } from '../types';

export type MechanicLevel = MechanicSeverity | 'hidden';
export const LEVELS: readonly MechanicLevel[] = ['wipe', 'major', 'minor', 'none', 'hidden'];
export const LEVEL_RANK: Record<MechanicLevel, number> = { wipe: 0, major: 1, minor: 2, none: 3, hidden: 4 };

/** Aparece em destaque (faixa à vista, momento nos chips, veredito). */
export const isPrimaryLevel = (l: MechanicLevel) => l === 'wipe' || l === 'major';
/** Fica recolhida na linha do tempo (aparece ao abrir as leves). */
export const isCollapsedLevel = (l: MechanicLevel) => l === 'minor' || l === 'none';

/** Onde cada nível aparece (a tabela "O que cada nível faz"). */
export const LEVEL_PLACES = ['verdict', 'score', 'metrics', 'timeline', 'discord'] as const;
export type LevelPlace = (typeof LEVEL_PLACES)[number];
/** 'yes' aparece, 'part' aparece com condição (a nota diz qual), 'no' não aparece. */
export const LEVEL_TABLE: Record<MechanicLevel, Record<LevelPlace, 'yes' | 'part' | 'no'>> = {
  wipe: { verdict: 'yes', score: 'yes', metrics: 'yes', timeline: 'yes', discord: 'yes' },
  major: { verdict: 'yes', score: 'yes', metrics: 'yes', timeline: 'yes', discord: 'part' },
  minor: { verdict: 'part', score: 'part', metrics: 'yes', timeline: 'part', discord: 'no' },
  none: { verdict: 'no', score: 'no', metrics: 'yes', timeline: 'part', discord: 'no' },
  hidden: { verdict: 'no', score: 'no', metrics: 'no', timeline: 'no', discord: 'no' },
};

export { levelMsg } from './mechanicLevels.i18n';
