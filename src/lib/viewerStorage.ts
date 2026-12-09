// Link de visualização: antes de qualquer outro módulo ler o localStorage, troca-o por um em memória.
// Importado primeiro no main.tsx. Fora do link não faz nada.

import { inViewer } from './backend';
import { MemoryStorage } from './sharedPrefs';

/** O localStorage de verdade, guardado antes da troca: a sessão da guilda (guild.ts) mora nele. */
export const realLocalStorage: Storage | null = (() => {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
})();

if (inViewer && typeof window !== 'undefined') {
  const memory = new MemoryStorage();
  try {
    Object.defineProperty(window, 'localStorage', { configurable: true, get: () => memory });
  } catch {
    // navegador que não deixa trocar: segue com o localStorage normal
  }
}
