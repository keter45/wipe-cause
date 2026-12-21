// Setas do teclado em abas e seletores, uma vez só para o app inteiro: dentro de qualquer grupo com
// role="tablist" ou "radiogroup", as setas (e Home/End) levam o foco à opção vizinha e a escolhem, como
// o padrão ARIA pede. Antes só as abas do Desempenho tinham setas.

/** Para onde a tecla leva numa lista de `n` opções, dando a volta nas pontas; null = não é tecla do grupo. */
export function nextInGroup(key: string, at: number, n: number, tabs: boolean): number | null {
  if (n < 2) return null;
  if (key === 'Home') return 0;
  if (key === 'End') return n - 1;
  // nas abas, para cima e para baixo continuam rolando a página
  if (key === 'ArrowRight' || (key === 'ArrowDown' && !tabs)) return (at + 1) % n;
  if (key === 'ArrowLeft' || (key === 'ArrowUp' && !tabs)) return (at - 1 + n) % n;
  return null;
}

export function installGroupKeys(doc: Document = document): void {
  doc.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !(e.target instanceof Element)) return;
    const from = e.target.closest<HTMLElement>('[role="tab"], [role="radio"]');
    const group = from?.closest('[role="tablist"], [role="radiogroup"]');
    if (!from || !group) return;
    const role = from.getAttribute('role')!;
    const items = [...group.querySelectorAll<HTMLElement>(`[role="${role}"]:not(:disabled)`)];
    const to = nextInGroup(e.key, items.indexOf(from), items.length, role === 'tab');
    if (to == null) return;
    // a tecla é do grupo: o atalho de trocar de pull (← →), na janela, não pode responder também
    e.preventDefault();
    e.stopPropagation();
    items[to].focus();
    // o botão que abre um menu ("Mais") só recebe o foco; Enter abre
    if (!items[to].hasAttribute('aria-expanded')) items[to].click();
  });
}
