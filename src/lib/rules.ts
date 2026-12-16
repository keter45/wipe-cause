// Ajustes do usuário nas regras de boss: uma camada por cima da regra do app (só o que mudou),
// salva por boss. No navegador (desenvolvimento da UI) fica no localStorage.

import { invoke } from './backend';
import { hasBackend } from './api';
import type { MechanicSeverity, Pull } from '../types';
import { messagesOf, tr, type Loc } from '../i18n';
import { wclMsg } from './wcl.i18n';
import { KEYS, ls } from './storage';

/** Mecânica como está no YAML (o padrão). */
export interface RuleMechanic {
  key: string;
  name: string;
  type: string;
  severity?: MechanicSeverity;
  tolerance?: number;
  warn_stacks?: number;
  lethal_stacks?: number;
  max_delay?: number;
  target_s?: number;
  max_s?: number;
  roles?: string[];
  difficulty?: string[];
  /** nas regras do app: { pt, en }; nas do usuário: o texto que ele escreveu */
  tip?: Loc;
  message?: Loc;
  detect?: Record<string, unknown>;
  overrides?: Record<string, Record<string, unknown>>;
  /** texto livre; nas regras do app pode vir { pt, en } */
  notes?: Loc;
  [k: string]: unknown;
}

/** Campos ajustáveis de uma mecânica (+ `enabled: false` para desligar). */
export interface MechanicTuning {
  enabled?: boolean;
  severity?: MechanicSeverity;
  tolerance?: number;
  warn_stacks?: number;
  lethal_stacks?: number;
  max_delay?: number;
  target_s?: number;
  max_s?: number;
  roles?: string[];
  tip?: string;
  message?: string;
  focus?: boolean;
  /** apelido da mecânica (só a tela; o núcleo ignora) */
  alias?: string;
  /** Escondida: o dado continua sendo medido, mas não aparece (só a tela) */
  hidden?: boolean;
}

export interface Tuning {
  encounter_id: number;
  name?: string | null;
  mechanics: Record<string, MechanicTuning>;
  custom: RuleMechanic[];
}

export interface BossRules {
  encounterId: number;
  name: string;
  file: string | null;
  mechanics: RuleMechanic[];
  tuning: Tuning | null;
}

/** No navegador: monta a regra a partir das mecânicas do pull (só para ver a tela). */
function demoRules(pull: Pull): BossRules {
  const tuning = ls.getJson<Tuning>(KEYS.demoTuning + pull.encounterId);
  return {
    encounterId: pull.encounterId,
    name: pull.encounterName,
    file: pull.rulesFile ?? null,
    mechanics: pull.mechanics
      .filter((m) => !m.custom)
      // o pull pode vir com a camada de leitura: o nome do jogo e o nível guardado
      .map((m) => ({ key: m.key, name: m.originalName ?? m.name, callout: m.callout, type: m.kind, severity: m.severity, tip: tr(m.tip) })),
    tuning,
  };
}

export async function rulesGet(pull: Pull): Promise<BossRules> {
  if (!hasBackend) return demoRules(pull);
  return invoke<BossRules>('rules_get', { encounterId: pull.encounterId, name: pull.encounterName });
}

export async function rulesSaveTuning(tuning: Tuning): Promise<void> {
  if (!hasBackend) {
    ls.setJson(KEYS.demoTuning + tuning.encounter_id, tuning);
    return;
  }
  await invoke('rules_save_tuning', { tuning });
}

export async function rulesResetTuning(encounterId: number): Promise<void> {
  if (!hasBackend) {
    ls.remove(KEYS.demoTuning + encounterId);
    return;
  }
  await invoke('rules_reset_tuning', { encounterId });
}

/** Tira do ajuste os campos iguais ao padrão (e mecânicas sem ajuste nenhum). */
export function cleanTuning(t: Tuning, base: RuleMechanic[]): Tuning {
  const mechanics: Record<string, MechanicTuning> = {};
  for (const [key, ov] of Object.entries(t.mechanics)) {
    const b = base.find((m) => m.key === key);
    const out: MechanicTuning = {};
    for (const [k, v] of Object.entries(ov) as [keyof MechanicTuning, unknown][]) {
      if (v === undefined || v === null || v === '') continue;
      if (k === 'enabled' && v === true) continue;
      if (k === 'focus' && v === false) continue;
      if (b && k !== 'enabled' && k !== 'focus' && JSON.stringify(b[k]) === JSON.stringify(v)) continue;
      // texto igual ao da regra no idioma atual não é ajuste
      if (b && (k === 'tip' || k === 'message') && v === tr(b[k] as Loc | undefined)) continue;
      (out as Record<string, unknown>)[k] = v;
    }
    if (Object.keys(out).length) mechanics[key] = out;
  }
  return { ...t, mechanics };
}

/** Arquivo exportado: os ajustes e de qual boss são (para não importar no boss errado). */
export function exportTuning(t: Tuning, bossName: string): string {
  return JSON.stringify({ app: 'wipe-cause', kind: 'rule-tuning', boss: bossName, ...t }, null, 2);
}

/** Lê um arquivo exportado; erro se não for de ajustes ou for de outro boss. */
export function parseTuningFile(text: string, encounterId: number): Tuning {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(messagesOf(wclMsg).tuningNotJson);
  }
  const o = raw as Partial<Tuning> & { boss?: string };
  if (!o || typeof o !== 'object' || typeof o.encounter_id !== 'number' || typeof o.mechanics !== 'object')
    throw new Error(messagesOf(wclMsg).tuningNotOurs);
  if (o.encounter_id !== encounterId) throw new Error(messagesOf(wclMsg).tuningOtherBoss(o.boss ?? null));
  return { encounter_id: o.encounter_id, name: o.name ?? null, mechanics: o.mechanics ?? {}, custom: Array.isArray(o.custom) ? o.custom : [] };
}

/** Valor efetivo de um campo: o ajuste, senão o padrão. */
export function effective<K extends keyof MechanicTuning>(base: RuleMechanic, ov: MechanicTuning | undefined, k: K): MechanicTuning[K] | undefined {
  const v = ov?.[k] ?? (base as Record<string, unknown>)[k];
  // textos da regra do app vêm nas duas línguas: o campo mostra o do idioma atual
  if (k === 'tip' || k === 'message') return (v == null ? undefined : tr(v as Loc)) as MechanicTuning[K] | undefined;
  return v as MechanicTuning[K] | undefined;
}

/** Tipos em que cada hit é erro de quem tomou (a tolerância faz sentido). */
export const PER_HIT = new Set(['avoidable_damage', 'tank_range', 'positioning']);
