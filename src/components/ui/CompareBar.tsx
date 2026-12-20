import type { Tone } from './Stat';

export interface CompareBarProps {
  /** o seu valor */
  value: number;
  /** o valor da referência (a marca); null = sem marca */
  mark: number | null;
  /** o fim da barra (o maior valor possível na escala) */
  max: number;
  /** cor do seu valor: o que ele significa */
  tone?: Tone;
  /** leitura para quem não vê a barra: os dois números */
  label: string;
  className?: string;
}

const pct = (v: number, max: number) => `${Math.max(0, Math.min(100, max > 0 ? (v / max) * 100 : 0))}%`;

/**
 * Barra de comparação: o seu valor pintado e a marca da referência (o top, a mediana dos tops ou
 * alguém da raide). Quantidade em comprimento, cor só com significado (docs/designs/performance-redesign.md).
 */
export function CompareBar({ value, mark, max, tone = 'neutral', label, className = '' }: CompareBarProps) {
  return (
    <span className={`cmp-bar tone-${tone} ${className}`} role="img" aria-label={label} title={label}>
      <span className="cmp-bar-fill" style={{ width: pct(value, max) }} />
      {mark != null && <span className="cmp-bar-mark" style={{ left: pct(mark, max) }} />}
    </span>
  );
}

/** Duas barras finas, uma sobre a outra (você e a referência), na mesma escala: tabela de casts. */
export function PairBars({ you, other, max, label }: { you: number; other: number; max: number; label: string }) {
  return (
    <span className="cmp-pair" role="img" aria-label={label} title={label}>
      <span className="cmp-pair-you" style={{ width: pct(you, max) }} />
      <span className="cmp-pair-ref" style={{ width: pct(other, max) }} />
    </span>
  );
}
