// Textos do tier do escopo (docs/designs/raid-tiers.md): seletor, selos e estados.

import { defineMessages } from '../i18n';

export const tierScopeMsg = defineMessages(
  {
    label: (expansion: string, season: number) => `${expansion} · Temporada ${season}`,
    short: (season: number) => `T${season}`,
    status: { ptr: 'PTR', current: 'Atual', past: 'Anterior' } as Record<string, string>,
    auto: 'Automático',
    autoHint: 'O tier da última noite',
    picker: 'Tier',
    pickerTitle: (name: string) => `Tier: ${name}`,
    nights: (n: number) => (n === 1 ? '1 noite' : `${n} noites`),
    releases: (date: string) => `Lança em ${date}`,
    noDate: 'Sem data de lançamento',
    ptrNight: 'Noite no PTR: antes do lançamento da raide',
    ptrRules: 'Regras de PTR, podem mudar',
  },
  {
    label: (expansion: string, season: number) => `${expansion} · Season ${season}`,
    short: (season: number) => `S${season}`,
    status: { ptr: 'PTR', current: 'Current', past: 'Previous' } as Record<string, string>,
    auto: 'Automatic',
    autoHint: "The latest night's tier",
    picker: 'Tier',
    pickerTitle: (name: string) => `Tier: ${name}`,
    nights: (n: number) => (n === 1 ? '1 night' : `${n} nights`),
    releases: (date: string) => `Launches ${date}`,
    noDate: 'No launch date yet',
    ptrNight: 'PTR night: before the raid launched',
    ptrRules: 'PTR rules, may change',
  },
);
