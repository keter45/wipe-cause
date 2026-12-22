// A barra lateral em telas estreitas: uma gaveta por cima do conteúdo, aberta pelo botão do topo. Em
// telas largas ela está sempre aberta e nada disto vale (o corte é o mesmo do `styles.css`).

import { useCallback, useEffect, useRef, useState } from 'react';

export const NARROW = '(max-width: 760px)';

export function useNavDrawer() {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLElement>(null);

  const close = useCallback(() => {
    setOpen(false);
  }, []);
  const toggle = useCallback(() => setOpen((v) => !v), []);

  // abre com o foco no primeiro item; fecha devolvendo o foco ao botão
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) drawer.current?.querySelector<HTMLElement>('button, a[href], input')?.focus();
    else if (wasOpen.current) button.current?.focus();
    wasOpen.current = open;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      // o primeiro Esc fecha o que estiver aberto por cima (o seletor de tier, um painel do topo)
      if (e.key === 'Escape' && !document.querySelector('.tier-picker-list, .popover')) close();
    };
    // a janela ficou larga: a lateral volta a ser fixa, e o conteúdo não pode ficar travado
    const wide = window.matchMedia(NARROW);
    const onWide = () => !wide.matches && close();
    document.addEventListener('keydown', onKey, true);
    wide.addEventListener('change', onWide);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      wide.removeEventListener('change', onWide);
    };
  }, [open, close]);

  return { open, toggle, close, button, drawer };
}
export type NavDrawer = ReturnType<typeof useNavDrawer>;

/** Um item da lateral que troca de tela: fecha a gaveta e segue. */
export const closing =
  <A extends unknown[], R>(nav: Pick<NavDrawer, 'close'>, f: (...a: A) => R) =>
  (...a: A): R => {
    nav.close();
    return f(...a);
  };
