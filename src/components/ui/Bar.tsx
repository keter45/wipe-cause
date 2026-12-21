/** O que a cor da barra diz (styles.css, `.bar`): vermelho derrubou, laranja é erro grave, amarelo é atenção, verde é bom. */
export type BarTone = 'wipe' | 'major' | 'warn' | 'good' | 'accent' | 'info' | 'series';

/**
 * Quantidade em comprimento: a barra simples de todas as listas e cartões. O número fica sempre ao
 * lado, por isso ela não vai para o leitor de tela. Com a marca de uma referência, use CompareBar; o
 * progresso de um pull é o PullProgress.
 */
export function Bar({ value, max = 1, tone = 'accent', color, className = '' }: { value: number; max?: number; tone?: BarTone; /** no lugar do tom: a cor da classe do jogador */ color?: string; className?: string }) {
  const share = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  return (
    <span className={`bar tone-${tone} ${className}`} aria-hidden>
      <span style={{ width: `${share * 100}%`, background: color }} />
    </span>
  );
}
