import { defineMessages } from '../i18n';

export const noteBoxMsg = defineMessages(
  {
    newVersion: 'Nova versão',
    newVersionHint: 'Clique antes de editar quando a note mudar entre os pulls: a versão de agora continua julgando os pulls em que valia.',
    versions: 'Versões da note',
    version: (i: number) => `Versão ${i}`,
    noNight: 'sem noite',
    fromPull: 'a partir do pull',
    judges: (n: number) => (n === 1 ? 'julga 1 pull' : `julga ${n} pulls`),
    judgesNone: 'não julga nenhum pull desta noite',
  },
  {
    newVersion: 'New version',
    newVersionHint: 'Click before editing when the note changes between pulls: the current version keeps judging the pulls it was used in.',
    versions: 'Note versions',
    version: (i: number) => `Version ${i}`,
    noNight: 'no night',
    fromPull: 'from pull',
    judges: (n: number) => (n === 1 ? 'judges 1 pull' : `judges ${n} pulls`),
    judgesNone: 'judges no pull of this night',
  },
);
