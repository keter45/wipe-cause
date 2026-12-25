import { defineMessages } from '../../i18n';

const secs = (ms: number, comma: boolean) => {
  const v = (ms / 1000).toFixed(1);
  return `${comma ? v.replace('.', ',') : v}s`;
};

export const castTimelineMsg = defineMessages(
  {
    idle: 'parado',
    death: 'morte',
    idleFor: (ms: number) => `parado ${secs(ms, true)}`,
    died: (at: string) => `morreu em ${at}`,
    casts: (n: number) => `${n} ${n === 1 ? 'cast' : 'casts'}`,
    hint: 'clique ou use ← → nos ícones para destacar uma habilidade nas duas linhas',
    cast: (name: string, at: string) => `${name} em ${at}`,
    clear: 'Mostrar todas',
  },
  {
    idle: 'idle',
    death: 'death',
    idleFor: (ms: number) => `idle ${secs(ms, false)}`,
    died: (at: string) => `died at ${at}`,
    casts: (n: number) => `${n} ${n === 1 ? 'cast' : 'casts'}`,
    hint: 'click or use ← → on the icons to highlight an ability on both rows',
    cast: (name: string, at: string) => `${name} at ${at}`,
    clear: 'Show all',
  },
);
