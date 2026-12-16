import { defineMessages } from '../i18n';

export const rulesGuideMsg = defineMessages(
  {
    title: (boss: string) => `${boss} ainda não tem regras`,
    short: 'Este boss ainda não tem regras: o veredito acima mostra como criar a primeira.',
    lead: 'Sem regras, o app vê quem morreu, mas não sabe o que foi erro de mecânica. A primeira regra leva um minuto.',
    steps: [
      { title: 'Escolha uma habilidade', text: 'As que mais pesaram na raide vêm marcadas.' },
      { title: 'Diga o que ela significa', text: 'Tomar é erro, tem que ser cortada, stack que mata…' },
      { title: 'Salve', text: 'O pull é reanalisado e os erros aparecem no veredito.' },
    ],
    startWith: 'Por onde começar',
    reason: {
      damage: (n: string) => `${n} de dano na raide`,
      hits: (n: string) => `${n} hits na raide`,
      interrupt: (n: string) => `cortável · ${n} casts`,
    } as Record<'damage' | 'hits' | 'interrupt', (n: string) => string>,
    start: 'Criar a primeira regra',
    notNow: 'Agora não',
    notNowTitle: 'Sai do veredito deste boss; o guia continua na aba Mecânicas',
    stepsAria: 'Passos para criar a primeira regra',
    stepOf: (n: number, total: number) => `Passo ${n} de ${total}`,
    now: [
      'Escolha uma habilidade na lista e clique em criar regra. As marcadas como sugeridas são as que mais pesaram neste pull.',
      'Escolha em palavras simples o que essa habilidade significa. A prévia mostra o que ela marcaria neste pull.',
      'Regra criada. O pull está sendo reanalisado: os erros dela aparecem no veredito e na aba Mecânicas.',
    ],
    another: 'Dá para criar outras do mesmo jeito; as sugeridas continuam marcadas.',
    suggested: 'Sugerida',
    suggestedTitle: 'Uma das habilidades que mais pesaram neste pull',
  },
  {
    title: (boss: string) => `${boss} has no rules yet`,
    short: 'This boss has no rules yet: the verdict above shows how to create the first one.',
    lead: "Without rules, the app sees who died but can't tell which deaths were mechanic mistakes. The first rule takes a minute.",
    steps: [
      { title: 'Pick an ability', text: 'The ones that hit the raid hardest are marked.' },
      { title: 'Say what it means', text: 'Taking it is a mistake, it must be interrupted, a stack that kills…' },
      { title: 'Save', text: 'The pull is re-analyzed and the mistakes show up in the verdict.' },
    ],
    startWith: 'Where to start',
    reason: {
      damage: (n: string) => `${n} damage to the raid`,
      hits: (n: string) => `${n} hits on the raid`,
      interrupt: (n: string) => `interruptible · ${n} casts`,
    } as Record<'damage' | 'hits' | 'interrupt', (n: string) => string>,
    start: 'Create the first rule',
    notNow: 'Not now',
    notNowTitle: "Leaves this boss's verdict; the guide stays in the Mechanics tab",
    stepsAria: 'Steps to create the first rule',
    stepOf: (n: number, total: number) => `Step ${n} of ${total}`,
    now: [
      'Pick an ability in the list and click create rule. The ones marked as suggested hit this pull the hardest.',
      'Choose in plain words what this ability means. The preview shows what it would flag in this pull.',
      'Rule created. The pull is being re-analyzed: its mistakes show up in the verdict and in the Mechanics tab.',
    ],
    another: 'You can create more the same way; the suggested ones stay marked.',
    suggested: 'Suggested',
    suggestedTitle: 'One of the abilities that weighed most in this pull',
  },
);
