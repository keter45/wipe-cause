import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';

/**
 * O botão da primeira célula de uma linha de tabela que abre algo. A linha inteira responde ao mouse
 * (`onClick` no `<tr>`); pelo teclado e no leitor de tela, quem abre é este botão: o clique dele sobe
 * para a linha. Com `expanded`, a linha abre um detalhe embaixo e o botão mostra a seta.
 */
export function RowButton({ expanded, children }: { expanded?: boolean; children: ReactNode }) {
  return (
    <button type="button" className="row-btn" aria-expanded={expanded}>
      {expanded != null && <ChevronRight size={14} strokeWidth={1.75} className={`row-btn-chev ${expanded ? 'open' : ''}`} aria-hidden />}
      {children}
    </button>
  );
}
