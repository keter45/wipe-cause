import { createContext, useContext } from 'react';

/**
 * Modo parado: o painel desenhado para virar imagem (compartilhar a página, docs/designs/page-share.md).
 * Sem botões de recolher (o painel vai aberto) e sem controles; o CSS `.share-still` some com o resto.
 */
export const StillContext = createContext(false);

export const useStill = () => useContext(StillContext);
