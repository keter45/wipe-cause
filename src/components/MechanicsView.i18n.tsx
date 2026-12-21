import { defineMessages } from '../i18n';
import { glossary as G } from '../i18n/glossary';

export const mechMsg = defineMessages(
  {
    severity: { wipe: 'Causa do wipe', major: 'Grave', minor: 'Leve', none: 'Só dados' } as Record<string, string>,
    tune: 'Mecânicas do boss: nível e apelido',
    noRules: (boss: string) => (
      <>
        Ainda não há regras para <strong>{boss}</strong>. Quem compartilhou pode criar na aba “Habilidades do boss”.
      </>
    ),
    yourAdjustments: 'Regras com ajustes seus.',
    expandAll: (open: boolean): string => (open ? 'Recolher todas' : 'Expandir todas'),
    cutoff: (t: string) => `Contando só até a morte que fechou o corte (${t}); o que veio depois é ignorado.`,
    noFailures: 'Nenhuma falha de mecânica detectada neste pull.',
    clean: (list: string) => `Sem falhas: ${list}`,
    notEvaluated: (list: string) => `Ainda não avaliadas automaticamente: ${list}`,
    rulesFile: (file: string) => `Regras: ${file}`,
    focus: G.pt.progressionFocus,
    focusMark: 'Foco',
    yourRule: 'sua regra',
    adjusted: 'ajustada',
    adjustedTitle: (fields: string) => `Ajustado: ${fields}`,
    howToAvoid: (tip: string) => `Como evitar: ${tip}`,
    stacks: (n: number) => `${n} stacks`,
    hits: (n: number) => `${n} acertos`,
    firstTime: (t: string) => `1ª vez ${t}`,
    dispels: 'Dispels: ',
    noDispel: 'sem dispel',
    interrupted: 'Cortaram: ',
    dispelled: 'Dispelaram: ',
    helped: 'Ajudaram: ',
    positionsAt: 'Posições na falha:',
    culpritRing: 'Anel laranja: quem carregava o que explodiu.',
    whereAtFailure: 'Onde cada um estava no instante da falha.',
    watchVideo: 'ver no vídeo',
    mapHint: 'Anéis a cada 10 jardas do boss. A orientação pode não bater com a do jogo; as distâncias batem.',
    timeline: (show: boolean, n: number) => `${show ? 'Esconder' : 'Ver'} linha do tempo (${n})`,
  },
  {
    severity: { wipe: 'Wipe cause', major: 'Severe', minor: 'Light', none: 'Data only' } as Record<string, string>,
    tune: 'Boss mechanics: level and nickname',
    noRules: (boss: string) => (
      <>
        There are no rules for <strong>{boss}</strong> yet. Whoever shared this can create them in the “Boss abilities” tab.
      </>
    ),
    yourAdjustments: 'Rules with your adjustments.',
    expandAll: (open: boolean): string => (open ? 'Collapse all' : 'Expand all'),
    cutoff: (t: string) => `Counting only up to the death that closed the cutoff (${t}); what came after is ignored.`,
    noFailures: 'No mechanic failures detected in this pull.',
    clean: (list: string) => `No failures: ${list}`,
    notEvaluated: (list: string) => `Not evaluated automatically yet: ${list}`,
    rulesFile: (file: string) => `Rules: ${file}`,
    focus: G.en.progressionFocus,
    focusMark: 'Focus',
    yourRule: 'your rule',
    adjusted: 'adjusted',
    adjustedTitle: (fields: string) => `Adjusted: ${fields}`,
    howToAvoid: (tip: string) => `How to avoid: ${tip}`,
    stacks: (n: number) => `${n} stacks`,
    hits: (n: number) => `${n} hits`,
    firstTime: (t: string) => `first at ${t}`,
    dispels: 'Dispels: ',
    noDispel: 'no dispel',
    interrupted: 'Interrupted: ',
    dispelled: 'Dispelled: ',
    helped: 'Helped: ',
    positionsAt: 'Positions at the failure:',
    culpritRing: 'Orange ring: whoever carried what exploded.',
    whereAtFailure: 'Where everyone was at the moment of the failure.',
    watchVideo: 'watch in the video',
    mapHint: "Rings every 10 yards from the boss. The orientation may not match the game's; the distances do.",
    timeline: (show: boolean, n: number) => `${show ? 'Hide' : 'Show'} timeline (${n})`,
  },
);
