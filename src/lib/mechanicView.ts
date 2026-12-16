// Como cada mecânica aparece (docs/designs/mechanic-customization.md): o nível (Causa do wipe, Grave,
// Leve, Só dados, Escondida), o apelido e o foco que o usuário escolheu, por cima do padrão da regra
// do boss. É uma camada de leitura: os pulls guardados não mudam; cada tela recebe o pull já com o
// nível e o nome valendo (`viewPull`), então a troca vale na hora e para todas as noites do histórico.
//
// Fonte: os ajustes das regras (`rule-tuning/<encounter>.json` no app, IndexedDB no site), que o
// núcleo também lê. Uma cópia só com a parte da tela fica no localStorage (`KEYS.mechanicView`), que
// vai junto no link de visualização e no site da guilda: quem vê usa os níveis e apelidos de quem
// compartilhou.

import { useMemo, useSyncExternalStore } from 'react';
import { invoke } from './backend';
import { hasBackend, readOnly } from './api';
import { KEYS, ls } from './storage';
import { messagesOf, tr, type Loc } from '../i18n';
import { levelMsg } from './mechanicLevels.i18n';
import type { MechanicResult, MechanicSeverity, Pull } from '../types';
import type { MechanicTuning, Tuning } from './rules';

import type { MechanicLevel } from './mechanicLevels';
import { rulesSaveTuning } from './rules';
export { LEVELS, LEVEL_RANK, type MechanicLevel } from './mechanicLevels';

/** O padrão de uma mecânica na regra do boss (`RuleBook::view_base` no núcleo). */
export interface BaseMechanic {
  key: string;
  name: string;
  callout?: Loc;
  severity: MechanicSeverity;
  /** gravidade por dificuldade (`normal`, `heroic`, `mythic`) */
  bySeverity?: Record<string, MechanicSeverity>;
}

/** A parte do ajuste que muda só a tela (sem reanalisar). */
export interface MechanicViewTuning {
  severity?: MechanicSeverity;
  alias?: string;
  hidden?: boolean;
  focus?: boolean;
}

type Views = Record<string, Record<string, MechanicViewTuning>>;

const VIEW_FIELDS = ['severity', 'alias', 'hidden', 'focus'] as const;

// ---------------------------------------------------------------- estado

let base = new Map<number, Map<string, BaseMechanic>>();
/** Ajustes completos de cada boss (para salvar sem perder os campos do Avançado). */
let tunings = new Map<number, Tuning>();
let viewsRaw: string | null = null;
let viewsCache: Views = {};
let version = 0;
const listeners = new Set<() => void>();

function bump() {
  version++;
  viewCache = new WeakMap();
  for (const l of listeners) l();
}

/** Os ajustes de tela valendo: lidos da cópia no localStorage (no link de visualização, a de quem compartilhou). */
function views(): Views {
  const raw = ls.get(KEYS.mechanicView);
  if (raw !== viewsRaw) {
    viewsRaw = raw;
    try {
      viewsCache = raw ? (JSON.parse(raw) as Views) : {};
    } catch {
      viewsCache = {};
    }
  }
  return viewsCache;
}

function viewPart(t: MechanicTuning): MechanicViewTuning | null {
  const out: MechanicViewTuning = {};
  for (const f of VIEW_FIELDS) if (t[f] !== undefined && t[f] !== null && t[f] !== '') (out as Record<string, unknown>)[f] = t[f];
  return Object.keys(out).length ? out : null;
}

/** Reescreve a cópia da tela a partir dos ajustes completos. */
function writeViews() {
  const out: Views = {};
  for (const [enc, t] of tunings) {
    const per: Record<string, MechanicViewTuning> = {};
    for (const [key, ov] of Object.entries(t.mechanics ?? {})) {
      const v = viewPart(ov);
      if (v) per[key] = v;
    }
    if (Object.keys(per).length) out[enc] = per;
  }
  ls.setJson(KEYS.mechanicView, Object.keys(out).length ? out : null);
}

let loading: Promise<void> | null = null;

/** Lê os padrões das regras e os ajustes (uma vez; `force` relê). */
/** Os ajustes do usuário já foram lidos (sem isso, salvar apagaria os outros do mesmo boss). */
let loaded = false;

export function loadMechanicViews(force = false): Promise<void> {
  if (loading && !force) return loading;
  loading = (async () => {
    if (hasBackend) {
      const list = await invoke<{ encounterId: number; mechanics: BaseMechanic[] }[]>('rules_view_base').catch(() => []);
      base = new Map(list.map((s) => [s.encounterId, new Map(s.mechanics.map((m) => [m.key, m]))]));
    }
    // quem só vê usa os ajustes de quem compartilhou (a cópia que veio no link)
    if (!readOnly) {
      const list = hasBackend ? await invoke<(Tuning | null)[]>('rules_tunings').catch(() => null) : demoTunings();
      loaded = !!list;
      if (list) {
        tunings = new Map(list.filter((t): t is Tuning => !!t && typeof t.encounter_id === 'number').map((t) => [t.encounter_id, t]));
        await migrateReplayWeights();
        writeViews();
      }
    }
    bump();
  })();
  return loading;
}

/** No navegador sem backend (desenvolvimento da UI): os ajustes de exemplo do localStorage. */
function demoTunings(): Tuning[] {
  const out: Tuning[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(KEYS.demoTuning)) {
        const t = ls.getJson<Tuning>(k);
        if (t) out.push(t);
      }
    }
  } catch {
    /* sem storage */
  }
  return out;
}

/** Os Pesos antigos do replay (`replay-prefs.mechanicWeights`) viram o ajuste comum, uma vez. */
async function migrateReplayWeights() {
  const prefs = ls.getJson<{ mechanicWeights?: Record<string, Record<string, string>> } & Record<string, unknown>>(KEYS.replayPrefs);
  const old = prefs?.mechanicWeights;
  if (!old || !Object.keys(old).length) return;
  const keep: Record<string, Record<string, string>> = {};
  for (const [encStr, weights] of Object.entries(old)) {
    const enc = Number(encStr);
    const t: Tuning = structuredClone(tunings.get(enc) ?? { encounter_id: enc, mechanics: {}, custom: [] });
    let changed = false;
    for (const [key, w] of Object.entries(weights)) {
      // a faixa dos orbs no chão é do replay, não uma mecânica
      if (key === 'orbs') {
        (keep[encStr] ??= {})[key] = w;
        continue;
      }
      const cur = (t.mechanics[key] ??= {});
      if (w === 'hidden') {
        if (cur.hidden === undefined) cur.hidden = true;
      } else if (cur.severity === undefined && (w === 'wipe' || w === 'major' || w === 'minor')) cur.severity = w;
      changed = true;
    }
    if (!changed) continue;
    try {
      await rulesSaveTuning(t);
      tunings.set(enc, t);
    } catch {
      keep[encStr] = weights;
    }
  }
  ls.setJson(KEYS.replayPrefs, { ...prefs, mechanicWeights: keep });
}

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};
const getVersion = () => version;

/** Versão dos ajustes de tela: muda quando o usuário troca um nível ou apelido. */
export function useMechanicViewVersion(): number {
  return useSyncExternalStore(subscribe, getVersion, getVersion);
}

// ---------------------------------------------------------------- leitura

const DIFFICULTY: Record<number, string> = { 14: 'normal', 17: 'normal', 15: 'heroic', 16: 'mythic' };

export function baseMechanic(encounterId: number, key: string): BaseMechanic | undefined {
  return base.get(encounterId)?.get(key) ?? base.get(0)?.get(key);
}

export function bossBase(encounterId: number): BaseMechanic[] {
  return [...(base.get(encounterId)?.values() ?? [])];
}

/** O usuário criou regras próprias para o boss. */
export const hasCustomRules = (encounterId: number) => (tunings.get(encounterId)?.custom.length ?? 0) > 0;

export function viewTuning(encounterId: number, key: string): MechanicViewTuning | undefined {
  return views()[encounterId]?.[key];
}

/** Gravidade padrão da regra nesta dificuldade (sem o ajuste do usuário). */
export function defaultSeverity(b: BaseMechanic | undefined, difficultyId: number | null, fallback: MechanicSeverity): MechanicSeverity {
  if (!b) return fallback;
  const d = difficultyId != null ? DIFFICULTY[difficultyId] : undefined;
  return (d && b.bySeverity?.[d]) || b.severity;
}

/** O nível escolhido para uma mecânica (Escondida acima da gravidade). */
export function levelOf(encounterId: number, key: string, difficultyId: number | null, fallback: MechanicSeverity): MechanicLevel {
  const t = viewTuning(encounterId, key);
  if (t?.hidden) return 'hidden';
  return t?.severity ?? defaultSeverity(baseMechanic(encounterId, key), difficultyId, fallback);
}

/** Nome para mostrar: apelido do usuário, senão o apelido do boss, senão o nome da regra. */
export function displayName(encounterId: number, key: string, fallbackName: string, fallbackCallout?: Loc | null): { name: string; original: string; aliased: boolean } {
  const b = baseMechanic(encounterId, key);
  const original = b?.name ?? fallbackName;
  const name = viewTuning(encounterId, key)?.alias?.trim() || tr(b?.callout ?? fallbackCallout ?? null) || original;
  return { name, original, aliased: name !== original };
}

/** O nome sem o apelido do usuário: o apelido do boss (`callout`) ou o nome do jogo. */
export function defaultName(encounterId: number, key: string, fallbackName: string, fallbackCallout?: Loc | null): string {
  const b = baseMechanic(encounterId, key);
  return tr(b?.callout ?? fallbackCallout ?? null) || (b?.name ?? fallbackName);
}

let viewCache = new WeakMap<Pull, Pull>();

/** A mecânica como o usuário quer ver (null = escondida). */
export function viewMechanic(pull: Pull, m: MechanicResult): MechanicResult | null {
  const t = viewTuning(pull.encounterId, m.key);
  if (t?.hidden) return null;
  const b = baseMechanic(pull.encounterId, m.key);
  // regra criada pelo usuário: o que veio da análise é o padrão
  const severity = t?.severity ?? (m.custom ? m.severity : defaultSeverity(b, pull.difficultyId, m.severity));
  const { name, original } = displayName(pull.encounterId, m.key, m.originalName ?? m.name, m.callout);
  const focus = t?.focus ?? m.focus;
  if (severity === m.severity && name === m.name && original === (m.originalName ?? m.name) && !!focus === !!m.focus) return m;
  return { ...m, severity, name, originalName: original, focus };
}

/** O pull com o nível, o apelido e o foco valendo, sem as mecânicas escondidas. */
export function viewPull(pull: Pull): Pull {
  const hit = viewCache.get(pull);
  if (hit) return hit;
  const mechanics: MechanicResult[] = [];
  let changed = false;
  // nome guardado na análise -> nome para mostrar (golpe fatal, gatilho, causa da morte)
  const renamed = new Map<string, string>();
  const bySpell = new Map<number, string>();
  for (const m of pull.mechanics ?? []) {
    const v = viewMechanic(pull, m);
    if (v !== m) changed = true;
    if (v) mechanics.push(v);
    const shown = v?.name ?? displayName(pull.encounterId, m.key, m.originalName ?? m.name, m.callout).name;
    if (shown !== m.name) {
      renamed.set(m.name, shown);
      if (m.spellId != null) bySpell.set(m.spellId, shown);
    }
  }
  const rename = (key: string, name: string) => displayName(pull.encounterId, key, name, null).name;
  let trigger = pull.trigger;
  if (trigger) {
    const name = renamed.get(trigger.name) ?? rename(trigger.key, trigger.name);
    if (name !== trigger.name) {
      trigger = { ...trigger, name };
      changed = true;
    }
  }
  let deaths = pull.deaths;
  if (renamed.size || pull.deaths?.some((d) => d.causedBy)) {
    let touched = false;
    const next = (pull.deaths ?? []).map((d) => {
      const kb = d.killingBlowMechanic != null ? renamed.get(d.killingBlowMechanic) : d.killingBlow?.spellId != null ? bySpell.get(d.killingBlow.spellId) : undefined;
      const cb = d.causedBy ? (renamed.get(d.causedBy.name) ?? rename(d.causedBy.key, d.causedBy.name)) : null;
      if (!kb && (!d.causedBy || cb === d.causedBy.name)) return d;
      touched = true;
      return { ...d, ...(kb ? { killingBlowMechanic: kb } : {}), ...(d.causedBy && cb && cb !== d.causedBy.name ? { causedBy: { ...d.causedBy, name: cb } } : {}) };
    });
    if (touched) {
      deaths = next;
      changed = true;
    }
  }
  const out = changed ? { ...pull, mechanics, trigger, deaths } : pull;
  viewCache.set(pull, out);
  return out;
}

/** "Apelido (Nome original)" quando há apelido (Discord, texto copiado). */
export function withOriginal(name: string, original?: string | null): string {
  return original && original !== name ? `${name} (${original})` : name;
}

/** Os pulls como o usuário quer ver; acompanha a troca de nível e apelido. */
export function useViewedPulls<T extends Pull>(pulls: T[]): T[] {
  const v = useMechanicViewVersion();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => pulls.map((p) => viewPull(p) as T), [pulls, v]);
}

export function useViewedPull<T extends Pull>(pull: T | null): T | null {
  const v = useMechanicViewVersion();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => (pull ? (viewPull(pull) as T) : null), [pull, v]);
}

/** Noites (Evolução, Tier) com os pulls como o usuário quer ver. */
export function useViewedNights<T extends { pulls: Pull[] }>(nights: T[] | null | undefined): T[] | null {
  const v = useMechanicViewVersion();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => (nights ? nights.map((n) => ({ ...n, pulls: n.pulls.map(viewPull) })) : null), [nights, v]);
}

/** As escolhas de quem compartilhou mudaram (link de visualização): redesenha. */
export function mechanicViewsChanged() {
  bump();
}

// ---------------------------------------------------------------- escrita

/** Ajuste completo de um boss (cópia), para a tela de mecânicas. */
export function tuningOf(encounterId: number, name?: string | null): Tuning {
  return structuredClone(tunings.get(encounterId) ?? { encounter_id: encounterId, name: name ?? null, mechanics: {}, custom: [] });
}

/** Tira o que é igual ao padrão: gravidade igual à da regra, apelido vazio ou igual ao nome. */
function cleanView(encounterId: number, key: string, ov: MechanicTuning): MechanicTuning {
  const out = Object.fromEntries(Object.entries(ov).filter(([, v]) => v !== undefined)) as MechanicTuning;
  const b = baseMechanic(encounterId, key);
  // com gravidade diferente por dificuldade, escolher o nível de uma delas ainda é um ajuste
  if (out.severity && b && !b.bySeverity && out.severity === b.severity) delete out.severity;
  const alias = out.alias?.trim();
  if (!alias || alias === b?.name) delete out.alias;
  else out.alias = alias;
  if (!out.hidden) delete out.hidden;
  if (!out.focus) delete out.focus;
  return out;
}

/** Guarda o ajuste inteiro de um boss (tela de mecânicas, importar) e atualiza a tela. */
export async function saveTuning(t: Tuning): Promise<void> {
  const before = tunings.get(t.encounter_id);
  tunings.set(t.encounter_id, t);
  writeViews();
  bump();
  try {
    await rulesSaveTuning(t);
  } catch (e) {
    if (before) tunings.set(t.encounter_id, before);
    else tunings.delete(t.encounter_id);
    writeViews();
    bump();
    throw e;
  }
}

/** Ajustes de tela de uma mecânica: valem na hora. Devolve o que havia antes (para Desfazer). */
export async function setMechanicView(encounterId: number, key: string, patch: MechanicViewTuning, bossName?: string | null): Promise<MechanicViewTuning> {
  // o ajuste salvo substitui o do boss inteiro: só depois de ler os que já existem
  if (!loaded) await loadMechanicViews(true);
  if (!loaded) throw new Error(messagesOf(levelMsg).notLoaded);
  const t = tuningOf(encounterId, bossName);
  const cur = t.mechanics[key] ?? {};
  const prev: MechanicViewTuning = {};
  for (const f of VIEW_FIELDS) (prev as Record<string, unknown>)[f] = cur[f];
  const next = cleanView(encounterId, key, { ...cur, ...patch });
  if (Object.keys(next).length) t.mechanics[key] = next;
  else delete t.mechanics[key];
  await saveTuning(t);
  return prev;
}

/** O nível escolhido vira gravidade + escondida. */
export function levelPatch(level: MechanicLevel): MechanicViewTuning {
  return level === 'hidden' ? { hidden: true } : { severity: level, hidden: false };
}

/** Para testes. */
export function __setMechanicViewState(b: { encounterId: number; mechanics: BaseMechanic[] }[], t: Tuning[]) {
  base = new Map(b.map((s) => [s.encounterId, new Map(s.mechanics.map((m) => [m.key, m]))]));
  tunings = new Map(t.map((x) => [x.encounter_id, x]));
  loaded = true;
  writeViews();
  bump();
}
