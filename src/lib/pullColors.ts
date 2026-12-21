import type { Pull } from '../types';
import { reachedPhase } from './phases';

/**
 * Cor de um pull pela proximidade do kill: kill = verde; wipe de boss de várias fases = a primeira em
 * âmbar, as do meio em violeta e a última em magenta; wipe de uma fase só = azul da série. É a mesma no
 * gráfico "Progresso por pull", na barra lateral, no cabeçalho do pull e no Início (ui/PullProgress).
 * As variáveis (--viz-series, --accent, --info, --phase-3, --kill) ficam em :root.
 */
export function pullColor(p: Pick<Pull, 'success' | 'phaseMarks' | 'phaseCount'> & Partial<Pick<Pull, 'cutoffT'>>): string {
  if (p.success) return 'var(--kill)';
  const phase = reachedPhase(p);
  const idx = phase ? phase.index : (p.phaseCount ?? 0) >= 2 ? 0 : -1;
  // análise antiga não diz quantas fases o boss tem: aí a quarta conta como a última
  const last = (p.phaseCount ?? 0) >= 2 ? p.phaseCount! - 1 : 3;
  if (idx === 0) return 'var(--accent)';
  if (idx >= last) return 'var(--phase-3)';
  if (idx > 0) return 'var(--info)';
  return 'var(--viz-series)';
}
