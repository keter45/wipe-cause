import { defineMessages } from '../i18n';

export const liveToastMsg = defineMessages(
  {
    trigger: 'Gatilho:',
    see: 'Ver',
    close: 'Fechar',
    noteKill: 'Anotação (opcional)',
    noteWipe: 'Motivo do wipe ou anotação…',
    noteAria: 'Anotação do pull',
    ready: { analysis: 'Análise pronta', night: 'Noite nova' },
    open: 'Abrir',
    tookTitle: 'Você assumiu o envio',
    took: {
      silent: (who: string, n: number) => `${who} não mandou o pull ${n}`,
      stuck: (who: string, n: number) => `O envio de ${who} parou no pull ${n}`,
      log: (who: string) => `O seu log chega antes do Warcraft Logs de ${who}`,
    },
    lostTitle: (who: string) => `${who} assumiu o envio`,
    lost: (time: string) => `Às ${time}. O seu app fica de reserva`,
  },
  {
    trigger: 'Trigger:',
    see: 'View',
    close: 'Close',
    noteKill: 'Note (optional)',
    noteWipe: 'Reason for the wipe or a note…',
    noteAria: 'Pull note',
    ready: { analysis: 'Analysis ready', night: 'New night' },
    open: 'Open',
    tookTitle: 'You took over sending',
    took: {
      silent: (who: string, n: number) => `${who} didn't send pull ${n}`,
      stuck: (who: string, n: number) => `${who}'s upload stalled on pull ${n}`,
      log: (who: string) => `Your log arrives before ${who}'s Warcraft Logs`,
    },
    lostTitle: (who: string) => `${who} took over sending`,
    lost: (time: string) => `At ${time}. Your app stands by`,
  },
);
