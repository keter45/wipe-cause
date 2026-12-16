// Guia da primeira regra: um boss de raide sem regra do app e sem regra do usuário leva o usuário
// até a aba Habilidades do boss, com as habilidades que mais pesaram na raide marcadas.

import type { EnemySpell, Pull } from '../types';
import { isDungeon } from './content';
import { bossBase, hasCustomRules } from './mechanicView';
import { KEYS, ls } from './storage';

/** `default`: o app tem regra para o boss; `custom`: só as do usuário; `none`: nenhuma. */
export type BossRuleState = 'default' | 'custom' | 'none';

/** Arquivo das regras gerais (valem em todo boss): não conta como regra do boss. */
export const isGlobalRules = (file: string | null | undefined) => !!file && file.startsWith('_global/');

export function bossRuleState(pull: Pull): BossRuleState {
  const f = pull.rulesFile;
  // o núcleo põe as regras do boss antes das gerais; só ajustes do usuário viram "ajustes/<id>"
  const fromFile = !!f && !isGlobalRules(f) && !f.startsWith('ajustes/');
  if (fromFile || bossBase(pull.encounterId).length > 0) return 'default';
  return hasCustomRules(pull.encounterId) || pull.mechanics.some((m) => m.custom) ? 'custom' : 'none';
}

/** O boss tem alguma regra de mecânica (do app ou do usuário). */
export const hasBossRules = (pull: Pull) => bossRuleState(pull) !== 'none';

/** Mostrar o guia: boss de raide sem regra nenhuma e o usuário não disse "agora não". */
export function showRulesGuide(pull: Pull): boolean {
  return !isDungeon(pull) && pull.enemySpells?.length > 0 && bossRuleState(pull) === 'none' && !guideDismissed(pull.encounterId);
}

const dismissedList = () => ls.getJson<number[]>(KEYS.rulesGuideDismissed) ?? [];
export const guideDismissed = (encounterId: number) => dismissedList().includes(encounterId);
export function dismissGuide(encounterId: number) {
  ls.setJson(KEYS.rulesGuideDismissed, [...new Set([...dismissedList(), encounterId])]);
}

const MELEE = 1;

/** Por que a habilidade foi sugerida (o número que mais pesou). */
export type Suggestion = { spell: EnemySpell; reason: 'damage' | 'hits' | 'interrupt' };

/**
 * As habilidades por onde começar: as que mais machucaram a raide e as que dá para cortar.
 * Sem as que já têm regra (`covered`).
 */
export function suggestedSpells(pull: Pull, covered: Set<number> = new Set(), n = 3): Suggestion[] {
  // o corpo a corpo do boss (spell 1) é o tank apanhando: não é por onde começar
  const cands = (pull.enemySpells ?? []).filter((s) => s.spellId !== MELEE && !covered.has(s.spellId) && (s.hitsOnPlayers > 0 || (s.interruptible && s.casts > 0)));
  const byDamage = [...cands].sort((a, b) => b.damageToPlayers - a.damageToPlayers || b.hitsOnPlayers - a.hitsOnPlayers);
  const out: Suggestion[] = [];
  const add = (s: EnemySpell | undefined, reason: Suggestion['reason']) => {
    if (s && !out.some((x) => x.spell.spellId === s.spellId)) out.push({ spell: s, reason });
  };
  // uma cortável entre as sugeridas, se houver: é o tipo de regra mais fácil de acertar
  const kick = [...cands].filter((s) => s.interruptible && s.casts > 0).sort((a, b) => b.casts - a.casts)[0];
  for (const s of byDamage) {
    if (out.length >= (kick ? n - 1 : n)) break;
    add(s, s.damageToPlayers > 0 ? 'damage' : 'hits');
  }
  add(kick, 'interrupt');
  for (const s of byDamage) {
    if (out.length >= n) break;
    add(s, s.damageToPlayers > 0 ? 'damage' : 'hits');
  }
  return out.slice(0, n);
}
