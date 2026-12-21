import { defineMessages } from '../../i18n';

export const uiMsg = defineMessages(
  {
    hint: 'O que é isto?',
    more: 'mais',
    less: 'menos',
    sortBy: (col: string) => `Ordenar por ${col}`,
    refsLoading: 'Carregando as referências da spec…',
    refsFailed: 'As referências dos tops não baixaram: a comparação ficou de fora.',
    retry: 'Tentar de novo',
  },
  {
    hint: 'What is this?',
    more: 'more',
    less: 'less',
    sortBy: (col: string) => `Sort by ${col}`,
    refsLoading: 'Loading the spec references…',
    refsFailed: 'The top-player references did not download, so the comparison is missing.',
    retry: 'Try again',
  },
);
