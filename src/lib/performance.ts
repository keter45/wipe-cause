// Comparação de desempenho entre dois players da mesma spec: rotação (casts por minuto),
// cooldowns (quando e quantas vezes), consumíveis e setup (ilvl, status, talentos, itens).
//
// Na progressão não há tempo de kill: tudo é comparado por minuto vivo, e os cooldowns só
// dentro da janela em que os dois estavam vivos (0 até o menor tempo vivo).

import type { GearItem, PlayerStats, Pull, SetupStats, SpellCasts } from '../types';
import { COMBAT_POTION_NAMES, isMajorCooldown, isUtility, knowsClass, listedCooldown, raceOfSpell } from './cooldowns';
import { messagesOf } from '../i18n';
import { perfMsg } from './performance.i18n';

export interface Sample {
  pull: Pull;
  player: PlayerStats;
  /**
   * Um top é lido só até o seu tempo vivo. Se você morreu, aqui vem ele um pouco além disso, para fechar a
   * janela em que você morreu. Só as janelas usam: o resto compara o mesmo tempo vivo.
   */
  beyond?: Sample;
}

/** Cooldowns longos: menor intervalo visto entre dois usos (por player) a partir disto. */
export const COOLDOWN_MIN_GAP_MS = 40_000;
/** Uso único num pull com pelo menos este tempo vivo também sugere cooldown longo. */
const SINGLE_USE_ALIVE_MS = 90_000;
/** Diferença de tempo que vale apontar no 1º uso de um cooldown. */
export const CD_LATE_MS = 5_000;

const aliveOf = (s: Sample) => Math.max(1, s.player.aliveMs ?? s.pull.analyzedMs);

/**
 * Casts por habilidade, juntando IDs diferentes com o mesmo nome (o log às vezes registra a
 * mesma magia com dois IDs: Charge, Flame Shock, Mutilate).
 */
export function castsOf(p: PlayerStats): SpellCasts[] {
  const byName = new Map<string, SpellCasts>();
  for (const c of p.casts ?? []) {
    const cur = byName.get(c.name);
    if (!cur) byName.set(c.name, { ...c, times: [...c.times] });
    else {
      // o ID com mais casts vira o principal (ícone)
      if (c.times.length > cur.times.length) cur.spellId = c.spellId;
      if (c.guide) cur.guide = true;
      cur.times = [...cur.times, ...c.times].sort((a, b) => a - b);
    }
  }
  return [...byName.values()];
}
const minutes = (ms: number) => ms / 60_000;

export const isHealer = (p: Pick<PlayerStats, 'role'>) => p.role === 'healer';

/** O que o player produz: HPS para healer, DPS para os outros (como o Warcraft Logs ranqueia). */
export const outputUnit = (p: Pick<PlayerStats, 'role'> | null | undefined) => (p && isHealer(p) ? 'HPS' : 'DPS');

/** Dano (ou cura, para healer) por segundo vivo. */
export function outputPerSec(s: Sample): number {
  const total = isHealer(s.player) ? s.player.healingDone : s.player.damageDone;
  return total / (aliveOf(s) / 1000);
}

const sameSample = (a: Sample, b: Sample) => a.pull.id === b.pull.id && a.player.guid === b.player.guid;

/**
 * Com quem comparar: a mesma spec neste pull e nos outros pulls do boss na noite
 * (inclusive o próprio player em outras tentativas), do maior para o menor output.
 */
export function candidates(me: Sample, nightPulls: Pull[]): Sample[] {
  const spec = me.player.specId;
  if (spec == null) return [];
  const pulls = nightPulls.some((p) => p.id === me.pull.id) ? nightPulls : [me.pull, ...nightPulls];
  const out: Sample[] = [];
  for (const pull of pulls) {
    if (pull.encounterId !== me.pull.encounterId || pull.difficultyId !== me.pull.difficultyId) continue;
    for (const player of pull.players) {
      const s = { pull, player };
      // pouco tempo vivo não dá base de comparação
      if (player.specId === spec && player.casts?.length && aliveOf(s) >= 30_000 && !sameSample(s, me)) out.push(s);
    }
  }
  return out.sort((a, b) => outputPerSec(b) - outputPerSec(a));
}

/**
 * Referência padrão: alguém que rendeu mais, de preferência neste mesmo pull; se ninguém
 * rendeu mais, o melhor da noite (a lista já vem do maior para o menor).
 */
export function defaultReference(me: Sample, list: Sample[]): Sample | null {
  const mine = outputPerSec(me);
  const better = list.filter((s) => outputPerSec(s) > mine);
  return better.find((s) => s.pull.id === me.pull.id) ?? better[0] ?? list[0] ?? null;
}

// ---- consumíveis

// nomes de item no log em inglês ou português (cliente pt-BR)
// "Flask of …" é o frasco; só "Flask" no nome pode ser berloque (Freightrunner's Flask)
const POTION = /potion|poção|pocao|elixir|flask of|frasco d/i; // i18n-ignore
const HEALTH = /health|healing|vida|cura|healthstone|pedra de vida/i; // i18n-ignore

export const isCombatPotion = (name: string) => (POTION.test(name) && !HEALTH.test(name)) || COMBAT_POTION_NAMES.includes(name);
const isHealthConsumable = (name: string) => HEALTH.test(name) && (POTION.test(name) || /healthstone|pedra de vida/i.test(name));

/** Magias fora da comparação de rotação: defensivos, interrupts e consumíveis. */
function utilityIds(p: PlayerStats): Set<number> {
  const ids = new Set<number>();
  p.defensivesUsed.forEach((d) => ids.add(d.spellId));
  p.interruptLog.forEach((u) => ids.add(u.spellId));
  for (const c of castsOf(p)) if (isCombatPotion(c.name) || isHealthConsumable(c.name)) ids.add(c.spellId);
  return ids;
}

// ---- cooldowns

export interface CooldownInfo {
  /** menor intervalo visto entre dois usos (≈ tempo de recarga); null se nunca repetiu */
  gapMs: number | null;
  /** fração dos pulls (da spec) em que foi usado: perto de 1 = faz parte do plano de dano/cura */
  usage: number;
  /** da lista da classe (maior ou menor): sempre acompanhado */
  listed: boolean;
  /** racial: quem a usou em algum dos pulls (o log não diz a raça; ter usado é a prova) */
  users?: ReadonlySet<string>;
}

/** Cooldown usado em pelo menos esta fração dos pulls da spec: não usar vira alerta. */
export const CORE_COOLDOWN_USAGE = 0.6;

/**
 * Cooldowns da spec: os da lista da classe (inclusive os menores, como Colossus Smash e
 * Stormkeeper) e os descobertos pelo padrão de uso na noite: nunca usados duas vezes em menos de
 * 40s, ou usados uma única vez em pulls longos. Utilidade (movimento, CC, buffs) fica de fora.
 */
export function detectCooldowns(samples: Sample[]): Map<number, CooldownInfo> {
  const acc = new Map<number, { gap: number | null; maxCount: number; longSingle: boolean; excluded: boolean; used: number; listed: { cdMs: number | null } | null; users: Set<string> }>();
  for (const s of samples) {
    const skip = utilityIds(s.player);
    for (const c of castsOf(s.player)) {
      const a = acc.get(c.spellId) ?? { gap: null, maxCount: 0, longSingle: false, excluded: false, used: 0, listed: null, users: new Set<string>() };
      a.used++;
      a.users.add(s.player.guid);
      if (skip.has(c.spellId) || isUtility(c.spellId, c.name)) a.excluded = true;
      a.listed ??= listedCooldown(s.player.class, s.player.role, c.spellId, c.name);
      const times = [...c.times].sort((x, y) => x - y);
      for (let i = 1; i < times.length; i++) {
        const g = times[i] - times[i - 1];
        a.gap = a.gap == null ? g : Math.min(a.gap, g);
      }
      a.maxCount = Math.max(a.maxCount, times.length);
      if (times.length === 1 && aliveOf(s) >= SINGLE_USE_ALIVE_MS) a.longSingle = true;
      acc.set(c.spellId, a);
    }
  }
  const out = new Map<number, CooldownInfo>();
  for (const [id, a] of acc) {
    const usage = a.used / Math.max(1, samples.length);
    const users = raceOfSpell(id) != null ? { users: a.users } : {};
    if (a.listed) {
      // recarga base, ou menos se o intervalo visto mostrar redução (talento, cargas)
      const gapMs = a.listed.cdMs != null ? Math.min(a.gap ?? Infinity, a.listed.cdMs) : a.gap;
      out.set(id, { gapMs, usage, listed: true, ...users });
      continue;
    }
    if (a.excluded) continue;
    const repeatedSlowly = a.gap != null && a.gap >= COOLDOWN_MIN_GAP_MS;
    const onlySingles = a.gap == null && a.maxCount === 1 && a.longSingle;
    if (repeatedSlowly || onlySingles) out.set(id, { gapMs: a.gap, usage, listed: false, ...users });
  }
  return out;
}

export interface CooldownRow {
  spellId: number;
  name: string;
  mine: number[];
  ref: number[];
  gapMs: number | null;
  /** usado na maioria dos pulls da spec (não é utilidade de ocasião) */
  core: boolean;
  /** 1º uso: meu - referência (ms); null se um dos dois não usou */
  firstDelta: number | null;
  /** usos que caberiam na janela, pelo intervalo visto */
  possible: number | null;
}

/**
 * Dá para comparar esta habilidade entre os dois? Racial, só se ambos são da raça: Blood Fury de um
 * orc não é "uso a menos" de um troll. Vale ter usado uma racial da raça neste pull ou esta racial
 * em outro pull da noite (o orc que esqueceu Blood Fury a luta toda ainda é cobrado).
 */
function bothCanUse(me: Sample, ref: Sample, spellId: number, info: CooldownInfo | undefined): boolean {
  const race = raceOfSpell(spellId);
  if (race == null) return true;
  return [me, ref].every((s) => info?.users?.has(s.player.guid) || (s.player.casts ?? []).some((c) => raceOfSpell(c.spellId) === race));
}

/**
 * O cast entra na comparação? Fora poção de vida e Healthstone, utilidade (a lista de cooldowns da classe vale
 * mais: Spirit Link Totem é cooldown do healer) e racial que um dos dois não tem.
 */
export const comparableCast = (me: Sample, ref: Sample, spellId: number, name: string): boolean =>
  !isHealthConsumable(name) && (!isUtility(spellId, name) || listedCooldown(me.player.class, me.player.role, spellId, name) != null) && bothCanUse(me, ref, spellId, undefined);

/** Cooldowns dos dois dentro da janela em que ambos estavam vivos (racial, só entre dois da mesma raça). */
export function compareCooldowns(me: Sample, ref: Sample, cds: Map<number, CooldownInfo>): { windowMs: number; rows: CooldownRow[] } {
  const windowMs = Math.min(aliveOf(me), aliveOf(ref));
  // por nome: o log e o Warcraft Logs às vezes usam IDs diferentes para a mesma magia
  const byName = new Map<string, { spellId: number; info: CooldownInfo }>();
  for (const s of [me, ref])
    for (const c of castsOf(s.player)) {
      const info = cds.get(c.spellId);
      if (info && !byName.has(c.name) && bothCanUse(me, ref, c.spellId, info)) byName.set(c.name, { spellId: c.spellId, info });
    }
  const timesOf = (s: Sample, name: string) =>
    castsOf(s.player).find((c) => c.name === name)?.times.filter((t) => t <= windowMs).sort((a, b) => a - b) ?? [];
  const rows: CooldownRow[] = [...byName].map(([name, { spellId, info }]) => {
    const mine = timesOf(me, name);
    const refT = timesOf(ref, name);
    const gapMs = info.gapMs;
    return {
      spellId,
      name,
      mine,
      ref: refT,
      gapMs,
      core: info.listed || info.usage >= CORE_COOLDOWN_USAGE,
      firstDelta: mine.length && refT.length ? mine[0] - refT[0] : null,
      possible: gapMs ? Math.floor(windowMs / gapMs) + 1 : null,
    };
  });
  // mais usados pela referência primeiro (os cooldowns principais da spec)
  rows.sort((a, b) => Number(b.core) - Number(a.core) || b.ref.length - a.ref.length || b.mine.length - a.mine.length || a.name.localeCompare(b.name));
  return { windowMs, rows };
}

/**
 * Os trechos em que o cooldown estava pronto e não foi usado: do começo (ou da recarga depois de cada
 * uso) até o uso seguinte, com uma folga de `CD_LATE_MS`. Recarga desconhecida ou curta (menos de
 * `COOLDOWN_MIN_GAP_MS`) não tem trechos: um uso de diferença ali é ruído.
 */
export function cooldownReadyIdle(times: number[], gapMs: number | null, startMs: number, endMs: number): [number, number][] {
  if (gapMs == null || gapMs < COOLDOWN_MIN_GAP_MS || endMs <= startMs) return [];
  const out: [number, number][] = [];
  let readyAt = startMs;
  for (const t of [...times].filter((x) => x >= startMs && x <= endMs).sort((a, b) => a - b)) {
    if (t - readyAt > CD_LATE_MS) out.push([readyAt, t]);
    readyAt = Math.max(readyAt, t + gapMs);
  }
  if (endMs - readyAt > CD_LATE_MS) out.push([readyAt, endMs]);
  return out;
}

// ---- janelas de burst

/** Cooldown "maior" (de burst): recarga de pelo menos isto (ou só um uso por pull). */
export const MAJOR_CD_GAP_MS = 90_000;
/** Duração da janela de burst a partir do uso do cooldown (a maioria dura 15-20s). */
export const BURST_WINDOW_MS = 20_000;
/** Casts um pouco antes do cooldown entram (pré-pot, preparação). */
export const BURST_LEAD_MS = 3_000;

export interface BurstCast {
  spellId: number;
  name: string;
  /** ms desde o uso do cooldown (negativo = antes) */
  dt: number;
}

export interface BurstSide {
  /** ms do pull em que o cooldown foi usado */
  start: number;
  casts: BurstCast[];
}

export interface BurstWindow {
  spellId: number;
  name: string;
  /** 1º, 2º… uso do cooldown */
  index: number;
  mine: BurstSide | null;
  ref: BurstSide | null;
}

export function burstSide(s: Sample, start: number): BurstSide {
  const casts: BurstCast[] = [];
  for (const c of castsOf((s.beyond ?? s).player))
    for (const t of c.times) if (t >= start - BURST_LEAD_MS && t <= start + BURST_WINDOW_MS) casts.push({ spellId: c.spellId, name: c.name, dt: t - start });
  casts.sort((a, b) => a.dt - b.dt || a.name.localeCompare(b.name));
  return { start, casts };
}

/**
 * Cada uso dos cooldowns maiores (os principais da spec, com recarga longa) vira uma janela:
 * a sequência de casts dos 3s antes aos 20s depois, lado a lado com o mesmo uso da referência.
 */
export interface BurstCandidate {
  spellId: number;
  name: string;
  /** vem marcado de início (cooldown de dano da lista da classe, ou recarga longa) */
  preset: boolean;
}

/**
 * Cooldowns que podem abrir janela: os cooldowns vistos nos dois (e os da lista da classe),
 * sem poções. O usuário escolhe quais quer ver; `preset` é só o ponto de partida.
 */
export function burstCandidates(me: Sample, ref: Sample, cds: Map<number, CooldownInfo>): BurstCandidate[] {
  const { class: cls, role } = me.player;
  const out = new Map<string, BurstCandidate>();
  for (const r of compareCooldowns(me, ref, cds).rows) {
    if (isCombatPotion(r.name)) continue;
    const preset = knowsClass(cls) ? isMajorCooldown(cls, role, r.spellId, r.name) : r.core && (r.gapMs == null || r.gapMs >= MAJOR_CD_GAP_MS);
    out.set(r.name, { spellId: r.spellId, name: r.name, preset });
  }
  // da lista da classe, mesmo que o padrão de uso não tenha visto como cooldown (cargas, 60s)
  for (const s of [me, ref])
    for (const c of castsOf(s.player))
      if (!out.has(c.name) && isMajorCooldown(cls, role, c.spellId, c.name) && bothCanUse(me, ref, c.spellId, cds.get(c.spellId))) out.set(c.name, { spellId: c.spellId, name: c.name, preset: true });
  return [...out.values()].sort((a, b) => Number(b.preset) - Number(a.preset) || a.name.localeCompare(b.name));
}

/** `anchors`: nomes dos cooldowns escolhidos; sem ele, os marcados de início. */
export function burstWindows(me: Sample, ref: Sample, cds: Map<number, CooldownInfo>, anchors?: Set<string>): BurstWindow[] {
  const major = burstCandidates(me, ref, cds).filter((c) => (anchors ? anchors.has(c.name) : c.preset));
  const out: BurstWindow[] = [];
  for (const r of major) {
    // cada uso meu com o uso da referência mais perto no tempo (ela pode ter segurado o
    // cooldown para outro momento: aí cada um fica sozinho)
    for (const [i, [a, b]] of pairUses(castTimes(me, r.name), castTimes(ref, r.name)).entries())
      out.push({
        spellId: r.spellId,
        name: r.name,
        index: i + 1,
        mine: a != null ? burstSide(me, a) : null,
        ref: b != null ? burstSide(ref, b) : null,
      });
  }
  // cooldowns usados juntos (Trueshot + trinket) são a mesma janela: vira uma só
  const startOf = (w: BurstWindow) => w.mine?.start ?? w.ref?.start ?? 0;
  const near = (a: BurstSide | null, b: BurstSide | null) => a == null || b == null || Math.abs(a.start - b.start) <= BURST_MERGE_MS;
  const merged: BurstWindow[] = [];
  // o usado primeiro dá o nome e o início da janela
  for (const w of [...out].sort((a, b) => startOf(a) - startOf(b))) {
    const same = merged.find((m) => near(m.mine, w.mine) && near(m.ref, w.ref) && (m.mine ?? m.ref) != null && Math.abs(startOf(m) - startOf(w)) <= BURST_MERGE_MS);
    if (same) {
      same.name = `${same.name} + ${w.name}`;
      same.mine ??= w.mine;
      same.ref ??= w.ref;
    } else merged.push({ ...w });
  }
  return merged.sort((a, b) => startOf(a) - startOf(b));
}

/** Cooldowns usados com esta diferença contam como a mesma janela. */
const BURST_MERGE_MS = 6_000;

/** Usos a até esta distância são "o mesmo uso" nos dois. */
const PAIR_MAX_MS = 45_000;

/** Pareia usos pelo mais próximo no tempo; o que sobra fica sem par. Em ordem de tempo. */
export function pairUses(mine: number[], ref: number[]): [number | null, number | null][] {
  const pairs: [number | null, number | null][] = [];
  const free = new Set(ref.map((_, j) => j));
  for (const a of [...mine].sort((x, y) => x - y)) {
    let best: number | null = null;
    for (const j of free) if (Math.abs(ref[j] - a) <= PAIR_MAX_MS && (best == null || Math.abs(ref[j] - a) < Math.abs(ref[best] - a))) best = j;
    if (best != null) free.delete(best);
    pairs.push([a, best != null ? ref[best] : null]);
  }
  for (const j of free) pairs.push([null, ref[j]]);
  return pairs.sort((x, y) => (x[0] ?? x[1]!) - (y[0] ?? y[1]!));
}

const castTimes = (s: Sample, name: string) => castsOf(s.player).find((c) => c.name === name)?.times ?? [];

// ---- rotação

export type RotationFlag = 'missing' | 'low' | 'high' | 'extra' | null;

export interface RotationRow {
  spellId: number;
  name: string;
  mineCasts: number;
  refCasts: number;
  mineCpm: number;
  refCpm: number;
  /** % do dano (ou cura) total que veio da habilidade */
  mineShare: number | null;
  refShare: number | null;
  /** faz dano/cura ou é usada com frequência: entra na leitura da rotação */
  core: boolean;
  flag: RotationFlag;
}

/** Diferença de ritmo que vale apontar (fração da referência). */
const CPM_TOLERANCE = 0.25;
/** Ritmo mínimo (casts/min) da referência para uma habilidade contar como parte da rotação. */
const MIN_ROTATION_CPM = 0.5;
/** Sem dano/cura próprio, só conta como rotação se usada pelo menos isto por minuto. */
const FREQUENT_CPM = 3;
/** Fatia mínima do dano/cura para a habilidade contar como rotação. */
const MIN_SHARE = 1;

/** Fatia do dano/cura por nome da habilidade (o cast e o dano às vezes têm IDs diferentes: Rapid Fire). */
function shares(s: Sample): Map<string, number> {
  const list = (isHealer(s.player) ? s.player.healingBySpell : s.player.damageBySpell) ?? [];
  const total = list.reduce((a, x) => a + x.amount, 0);
  const m = new Map<string, number>();
  if (total > 0) for (const x of list) if (!x.pet) m.set(x.name, (m.get(x.name) ?? 0) + (x.amount / total) * 100);
  return m;
}

/** Casts por minuto vivo de cada habilidade (sem cooldowns longos, defensivos e consumíveis). */
export function compareRotation(me: Sample, ref: Sample, cds: Map<number, CooldownInfo>): RotationRow[] {
  const skip = new Set([...utilityIds(me.player), ...utilityIds(ref.player), ...cds.keys()]);
  const [mMin, rMin] = [minutes(aliveOf(me)), minutes(aliveOf(ref))];
  const [mShare, rShare] = [shares(me), shares(ref)];
  const rows = new Map<number, RotationRow>();
  const row = (spellId: number, name: string) =>
    rows.get(spellId) ??
    rows
      .set(spellId, { spellId, name, mineCasts: 0, refCasts: 0, mineCpm: 0, refCpm: 0, mineShare: null, refShare: null, core: false, flag: null })
      .get(spellId)!;
  // mesma magia com IDs diferentes entre os dois: casa pelo nome
  const idByName = new Map<string, number>();
  const skipNames = new Set([me, ref].flatMap((s) => castsOf(s.player).filter((c) => skip.has(c.spellId)).map((c) => c.name)));
  const add = (c: SpellCasts, k: 'mineCasts' | 'refCasts') => {
    if (skip.has(c.spellId) || skipNames.has(c.name)) return;
    const id = idByName.get(c.name) ?? c.spellId;
    idByName.set(c.name, id);
    row(id, c.name)[k] = c.times.length;
  };
  castsOf(ref.player).forEach((c) => add(c, 'refCasts'));
  castsOf(me.player).forEach((c) => add(c, 'mineCasts'));
  for (const r of rows.values()) {
    r.mineCpm = r.mineCasts / mMin;
    r.refCpm = r.refCasts / rMin;
    r.mineShare = mShare.get(r.name) ?? null;
    r.refShare = rShare.get(r.name) ?? null;
    r.core = comparableCast(me, ref, r.spellId, r.name) && (Math.max(r.mineShare ?? 0, r.refShare ?? 0) >= MIN_SHARE || Math.max(r.mineCpm, r.refCpm) >= FREQUENT_CPM);
    if (!r.core) continue;
    if (r.refCpm >= MIN_ROTATION_CPM && r.mineCasts === 0) r.flag = 'missing';
    else if (r.refCpm >= MIN_ROTATION_CPM && r.mineCpm < r.refCpm * (1 - CPM_TOLERANCE)) r.flag = 'low';
    else if (r.mineCpm >= MIN_ROTATION_CPM && r.refCasts === 0) r.flag = 'extra';
    else if (r.mineCpm >= MIN_ROTATION_CPM && r.mineCpm > r.refCpm * (1 + CPM_TOLERANCE)) r.flag = 'high';
  }
  return [...rows.values()].sort((a, b) => Number(b.core) - Number(a.core) || b.refCpm + b.mineCpm - (a.refCpm + a.mineCpm));
}

/** Casts por minuto de tudo (menos consumíveis): ritmo geral, "ABC" da rotação. */
export function totalCpm(s: Sample): number {
  const skip = utilityIds(s.player);
  const n = castsOf(s.player).filter((c) => !skip.has(c.spellId)).reduce((a, c) => a + c.times.length, 0);
  return n / minutes(aliveOf(s));
}

// ---- consumíveis

export interface ConsumableUse {
  spellId: number;
  name: string;
  times: number[];
}

export const combatPotions = (s: Sample): ConsumableUse[] =>
  castsOf(s.player).filter((c) => isCombatPotion(c.name)).map((c) => ({ spellId: c.spellId, name: c.name, times: c.times }));

// ---- setup

export const SECONDARY: { key: keyof SetupStats }[] = [{ key: 'crit' }, { key: 'haste' }, { key: 'mastery' }, { key: 'versatility' }];

/** Nome do status secundário no idioma do app. */
export const statLabel = (key: string) => messagesOf(perfMsg).stats[key] ?? key;

/** Cada secundário como % da soma dos quatro (a "distribuição de status"). */
export function statSplit(stats: SetupStats): Record<string, number> {
  const total = SECONDARY.reduce((a, s) => a + stats[s.key], 0) || 1;
  return Object.fromEntries(SECONDARY.map((s) => [s.key, (stats[s.key] / total) * 100]));
}

/** Nome do slot de equipamento (0 = cabeça … 17 = tabardo) no idioma do app. */
export const slotName = (slot: number) => messagesOf(perfMsg).slots[slot] ?? `#${slot}`;

export interface ItemRow {
  slot: number;
  mine: GearItem | null;
  ref: GearItem | null;
  /** a referência tem encantamento aqui e eu não */
  missingEnchant: boolean;
  missingGems: number;
}

export function compareItems(mine: GearItem[], ref: GearItem[]): ItemRow[] {
  const slots = [...new Set([...mine, ...ref].map((i) => i.slot))].filter((s) => s !== 3 && s !== 17).sort((a, b) => a - b);
  return slots.map((slot) => {
    const m = mine.find((i) => i.slot === slot) ?? null;
    const r = ref.find((i) => i.slot === slot) ?? null;
    return {
      slot,
      mine: m,
      ref: r,
      missingEnchant: !!r?.enchant && !m?.enchant,
      missingGems: Math.max(0, (r?.gems.length ?? 0) - (m?.gems.length ?? 0)),
    };
  });
}

type Talent = [number, number, number];

/** Talentos (entradas) que só um dos dois tem, e os que os dois têm com rank diferente. */
export function talentDiff(mine: Talent[], ref: Talent[]) {
  const m = new Map(mine.map((t) => [t[1], t]));
  const r = new Map(ref.map((t) => [t[1], t]));
  return {
    onlyMine: mine.filter((t) => !r.has(t[1])),
    onlyRef: ref.filter((t) => !m.has(t[1])),
    /** [meu, da referência] */
    rank: mine.filter((t) => r.has(t[1]) && r.get(t[1])![2] !== t[2]).map((t) => [t, r.get(t[1])!] as [Talent, Talent]),
  };
}

// ---- resumo

export interface PerfInsight {
  tone: 'bad' | 'warn' | 'good';
  text: string;
  spellId?: number;
}

const sec = (ms: number) => `${Math.round(Math.abs(ms) / 1000)}s`;

/** Os pontos que mais importam, na ordem de impacto. */
export function perfInsights(me: Sample, ref: Sample, cds: Map<number, CooldownInfo>): PerfInsight[] {
  const t = messagesOf(perfMsg);
  const out: PerfInsight[] = [];
  const [mo, ro] = [outputPerSec(me), outputPerSec(ref)];
  if (ro > 0) {
    const diff = ((mo - ro) / ro) * 100;
    if (Math.abs(diff) >= 3)
      out.push({ tone: diff < 0 ? (diff < -15 ? 'bad' : 'warn') : 'good', text: t.outputDiff(isHealer(me.player), Math.round(Math.abs(diff)), diff < 0) });
  }
  for (const r of compareCooldowns(me, ref, cds).rows) {
    if (!r.core) continue; // utilidade de ocasião (Heroic Leap, Time Warp): sem alerta
    // recarga curta (20-30s): um uso de diferença e o 1º uso fora de hora são ruído
    const short = r.gapMs != null && r.gapMs < COOLDOWN_MIN_GAP_MS;
    if (r.ref.length - r.mine.length >= (short ? 2 : 1))
      out.push({ tone: 'bad', spellId: r.spellId, text: t.fewerUses(r.name, r.mine.length, r.ref.length) });
    else if (short) continue;
    else if (r.firstDelta != null && r.firstDelta > CD_LATE_MS)
      out.push({ tone: 'warn', spellId: r.spellId, text: t.firstLate(r.name, sec(r.firstDelta)) });
    else if (r.firstDelta != null && r.firstDelta < -CD_LATE_MS)
      out.push({ tone: 'warn', spellId: r.spellId, text: t.firstEarly(r.name, sec(r.firstDelta)) });
  }
  for (const r of compareRotation(me, ref, cds)) {
    if (r.flag === 'missing') out.push({ tone: 'bad', spellId: r.spellId, text: t.notUsed(r.name, r.refCpm.toFixed(1)) });
    else if (r.flag === 'low') out.push({ tone: 'warn', spellId: r.spellId, text: t.lowCpm(r.name, r.mineCpm.toFixed(1), r.refCpm.toFixed(1)) });
  }
  if (combatPotions(ref).length > 0 && combatPotions(me).length === 0) out.push({ tone: 'warn', text: t.noCombatPotion });
  const [ms, rs] = [me.player.setup, ref.player.setup];
  if (ms && rs) {
    const enchants = compareItems(ms.items, rs.items).filter((i) => i.missingEnchant);
    if (enchants.length) out.push({ tone: 'warn', text: t.noEnchant(enchants.map((i) => slotName(i.slot)).join(', ')) });
    const td = talentDiff(ms.talents, rs.talents);
    if (td.onlyRef.length) out.push({ tone: 'warn', text: t.talents(td.onlyRef.length) });
  }
  const rank = { bad: 0, warn: 1, good: 2 } as const;
  return out.sort((a, b) => rank[a.tone] - rank[b.tone]);
}
