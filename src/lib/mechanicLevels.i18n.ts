import { defineMessages } from '../i18n';
import type { LevelPlace, MechanicLevel } from './mechanicLevels';

export const levelMsg = defineMessages(
  {
    level: { wipe: 'Causa do wipe', major: 'Grave', minor: 'Leve', none: 'Só dados', hidden: 'Escondida' } as Record<MechanicLevel, string>,
    /** uma linha sobre o que o nível faz */
    levelHelp: {
      wipe: 'Causa principal do wipe no veredito, peso alto no placar.',
      major: 'Entra nos erros do veredito, peso médio no placar.',
      minor: 'Peso baixo no placar; no veredito só com a estrela de foco.',
      none: 'Não conta como erro: os números ficam nas Mecânicas, Métricas e Evolução.',
      hidden: 'Não aparece em nenhuma tela; o dado continua sendo medido.',
    } as Record<MechanicLevel, string>,
    place: { verdict: 'Veredito', score: 'Placar', metrics: 'Métricas e Evolução', timeline: 'Linha do tempo', discord: 'Discord e cartões' } as Record<LevelPlace, string>,
    cell: { yes: 'Aparece', part: 'Em parte', no: 'Não aparece' } as Record<'yes' | 'part' | 'no', string>,
    partNote: {
      major: 'Discord: no resumo completo',
      minor: 'Veredito e placar: só com foco ou peso baixo; linha do tempo: recolhida',
      none: 'Linha do tempo: recolhida',
    } as Partial<Record<MechanicLevel, string>>,
    defaultIs: (l: string) => `Padrão do boss: ${l}`,
    notLoaded: 'Não deu para ler os ajustes salvos das mecânicas; nada foi mudado. Tente de novo.',
  },
  {
    level: { wipe: 'Wipe cause', major: 'Severe', minor: 'Light', none: 'Data only', hidden: 'Hidden' } as Record<MechanicLevel, string>,
    levelHelp: {
      wipe: 'Main wipe cause in the verdict, high weight in the score.',
      major: 'Listed among the verdict’s mistakes, medium weight in the score.',
      minor: 'Low weight in the score; in the verdict only with the focus star.',
      none: 'Doesn’t count as a mistake: the numbers stay in Mechanics, Metrics and Evolution.',
      hidden: 'Doesn’t show on any screen; the data is still measured.',
    } as Record<MechanicLevel, string>,
    place: { verdict: 'Verdict', score: 'Score', metrics: 'Metrics and Evolution', timeline: 'Timeline', discord: 'Discord and cards' } as Record<LevelPlace, string>,
    cell: { yes: 'Shows', part: 'Partly', no: 'Doesn’t show' } as Record<'yes' | 'part' | 'no', string>,
    partNote: {
      major: 'Discord: in the full summary',
      minor: 'Verdict and score: only with focus or low weight; timeline: collapsed',
      none: 'Timeline: collapsed',
    } as Partial<Record<MechanicLevel, string>>,
    defaultIs: (l: string) => `Boss default: ${l}`,
    notLoaded: 'Could not read your saved mechanic settings; nothing was changed. Try again.',
  },
);
