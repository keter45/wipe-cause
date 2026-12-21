import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

/**
 * O lugar de uma lista ou aba sem nada para mostrar: ícone e uma frase.
 * `good`: vazio é boa notícia (ninguém morreu, nenhuma falha). Carregando não é vazio: não usa esta peça.
 */
export function EmptyState({ icon: Icon, good = false, children }: { icon: LucideIcon; good?: boolean; children: ReactNode }) {
  return (
    <div className="empty-state">
      <Icon size={24} strokeWidth={1.5} className={good ? 'good' : 'muted'} aria-hidden />
      <p className={good ? '' : 'muted'}>{children}</p>
    </div>
  );
}
