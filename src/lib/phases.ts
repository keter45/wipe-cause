// Fases cronometradas (regras `phase_duration`): intermissões em que o boss fica imune até o raid
// resolver a mecânica. Quanto mais rápido, melhor.

import type { MechanicResult, PhaseWindow, Pull } from '../types';
import { pct } from './format';
import { lowestBossHp } from './verdict';

/** Mortes numa fase que mostram que a mecânica deu errado (o mesmo limite do núcleo). */
export const PHASE_FAIL_DEATHS = 3;

export type PhaseTone = 'good' | 'mid' | 'bad' | 'none';

export const phaseMechanics = (p: Pull): MechanicResult[] => p.mechanics.filter((m) => m.kind === 'phase_duration' && (m.phases?.length ?? 0) > 0);

export const phaseMs = (w: PhaseWindow): number | null => (w.end != null ? w.end - w.start : null);

/** A aura sai no tick do servidor (segundo cheio + ms): compara e mostra em segundos arredondados. */
export const phaseSec = (w: PhaseWindow): number | null => {
  const ms = phaseMs(w);
  return ms == null ? null : Math.round(ms / 1000);
};

export const failedPhase = (w: PhaseWindow) => !!w.wiped || (w.deaths ?? 0) >= PHASE_FAIL_DEATHS;

/** Verde no tempo bom, amarelo até o máximo, vermelho acima (ou com o raid morrendo na fase). */
export function phaseTone(w: PhaseWindow, m: Pick<MechanicResult, 'targetMs' | 'maxMs'>): PhaseTone {
  if (failedPhase(w)) return 'bad';
  const s = phaseSec(w);
  if (s == null) return 'none';
  if (m.targetMs != null && s * 1000 <= m.targetMs) return 'good';
  if (m.maxMs != null && s * 1000 > m.maxMs) return 'bad';
  return m.targetMs != null || m.maxMs != null ? 'mid' : 'none';
}

/** "18s", "wipe", "?" */
export function phaseLabel(w: PhaseWindow): string {
  const s = phaseSec(w);
  if (s != null) return `${s}s`;
  return w.wiped ? 'wipe' : '?';
}

export interface PhaseNight {
  key: string;
  name: string;
  spellId: number | null;
  targetMs?: number;
  maxMs?: number;
  /** pulls com a fase, em ordem; `windows[i]` = a i-ésima vez no pull */
  pulls: { pull: Pull; windows: PhaseWindow[] }[];
  /** quantas vezes a fase aparece no pull mais longo */
  slots: number;
  /** melhor tempo (s) de cada vez (1ª, 2ª...), só das fases limpas */
  best: (number | null)[];
  /** média (s) de todas as fases limpas da noite */
  avg: number | null;
}

/** As fases cronometradas de um boss na noite: cada pull, o melhor de cada vez e a média. */
export function phasesOfNight(pulls: Pull[]): PhaseNight[] {
  const byKey = new Map<string, PhaseNight>();
  for (const pull of pulls) {
    for (const m of phaseMechanics(pull)) {
      const cur =
        byKey.get(m.key) ??
        byKey.set(m.key, { key: m.key, name: m.name, spellId: m.spellId, targetMs: m.targetMs, maxMs: m.maxMs, pulls: [], slots: 0, best: [], avg: null }).get(m.key)!;
      cur.pulls.push({ pull, windows: m.phases! });
      cur.slots = Math.max(cur.slots, m.phases!.length);
    }
  }
  for (const n of byKey.values()) {
    const clean = (i: number) => n.pulls.map((p) => p.windows[i]).filter((w): w is PhaseWindow => !!w && !failedPhase(w) && phaseSec(w) != null);
    n.best = Array.from({ length: n.slots }, (_, i) => {
      const xs = clean(i).map((w) => phaseSec(w)!);
      return xs.length ? Math.min(...xs) : null;
    });
    const all = n.pulls.flatMap((p) => p.windows).filter((w) => !failedPhase(w) && phaseSec(w) != null).map((w) => phaseSec(w)!);
    n.avg = all.length ? all.reduce((a, b) => a + b, 0) / all.length : null;
  }
  return [...byKey.values()];
}

/**
 * Fase a que o pull chegou (regra do boss com `phases`), quando passou da primeira: rótulo curto
 * (P2, Int., P3) e o nome. Num boss de várias fases o HP do boss da primeira não diz até onde o try foi.
 */
export function reachedPhase(p: Pick<Pull, 'phaseMarks'> & Partial<Pick<Pull, 'cutoffT'>>): { short: string; name: string; index: number } | null {
  // com o corte de mortes, a fase em que o corte caiu (a vida também é a do corte)
  const marks = (p.phaseMarks ?? []).filter((m) => p.cutoffT == null || m.t <= p.cutoffT);
  if (marks.length < 2) return null;
  const last = marks[marks.length - 1];
  return { short: phaseShort(last.key), name: last.name, index: marks.length - 1 };
}

/** "p2" → "P2", "int" → "Int." */
export function phaseShort(key: string): string {
  const n = /^p(\d+)$/i.exec(key);
  return n ? `P${n[1]}` : `${key.charAt(0).toUpperCase()}${key.slice(1, 3)}.`;
}

/**
 * Até onde o pull foi na luta toda (0 a 1): as fases já passadas mais o que foi da vida da fase em
 * que acabou. Kill = 1. Sem fases, só a vida do boss. Serve para ordenar ("melhor pull") e desenhar.
 */
export function pullProgress(p: Pull, phases: number = phaseCountOf([p])): number {
  if (p.success) return 1;
  const done = (100 - (lowestBossHp(p) ?? 100)) / 100;
  const phase = reachedPhase(p);
  if (phases < 2) return done;
  return Math.min(1, ((phase?.index ?? 0) + done) / phases);
}

/**
 * Quantas fases o boss tem: o que o núcleo diz ou, em análise antiga (sem isso), o máximo de
 * fases que algum dos pulls alcançou. Para comparar pulls entre si, passe todos.
 */
export function phaseCountOf(pulls: Pull[]): number {
  return Math.max(0, ...pulls.map((p) => p.phaseCount ?? p.phaseMarks?.length ?? 0));
}

/** "Kill", "P3 82%" ou "36.3%": o resultado do pull como o Warcraft Logs mostra. */
export function progressLabel(p: Pull): string {
  if (p.success) return 'Kill';
  const phase = reachedPhase(p);
  const hp = pct(lowestBossHp(p));
  return phase ? `${phase.short} ${hp}` : hp;
}

/** O melhor pull: o primeiro kill (`pulls` em ordem); sem kill, o wipe que mais avançou. */
export const bestPull = (pulls: Pull[]): Pull | null => pulls.find((p) => p.success) ?? bestWipe(pulls);

/** O wipe que mais avançou (fase, depois vida). */
export function bestWipe(pulls: Pull[]): Pull | null {
  const n = phaseCountOf(pulls);
  return pulls.filter((p) => !p.success).reduce<Pull | null>((b, p) => (!b || pullProgress(p, n) > pullProgress(b, n) ? p : b), null);
}
