import { defineMessages } from '../i18n';

export const mechLevelMsg = defineMessages(
  {
    howItShows: 'Como aparece',
    alias: 'Apelido',
    aliasHint: 'Enter salva; vazio volta ao nome do boss.',
    original: (name: string) => `Nome no jogo: ${name}`,
    quickTitle: (name: string) => `Como ${name} aparece`,
    more: 'Mais opções desta mecânica',
    seeAll: 'Ver todas as mecânicas do boss',
    changed: (level: string) => `Agora: ${level}. Vale em todas as noites.`,
    undo: 'Desfazer',
    tableTitle: 'O que cada nível faz',
    level: 'Nível',
  },
  {
    howItShows: 'How it shows',
    alias: 'Nickname',
    aliasHint: 'Enter saves; empty goes back to the boss name.',
    original: (name: string) => `In-game name: ${name}`,
    quickTitle: (name: string) => `How ${name} shows`,
    more: 'More options for this mechanic',
    seeAll: 'See all of the boss’s mechanics',
    changed: (level: string) => `Now: ${level}. Applies to every night.`,
    undo: 'Undo',
    tableTitle: 'What each level does',
    level: 'Level',
  },
);
