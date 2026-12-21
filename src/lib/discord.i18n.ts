import { defineMessages } from '../i18n';

/** `[texto](<link>)`: o texto clicável, sem a prévia grande do site embaixo. */
const link = (text: string, url: string) => `👁️ **[${text}](<${url}>)**`;

const s = (n: number, one: string, many: string) => (n === 1 ? one : many);

export const discordMsg = defineMessages(
  {
    /** a primeira linha de toda mensagem: abre a tela dela no site da guilda (discordLink.ts) */
    guildLine: {
      pull: (url: string) => link('Abrir este pull no site da guilda', url),
      boss: (url: string) => link('Abrir este boss no site da guilda', url),
      night: (url: string) => link('Abrir esta noite no site da guilda', url),
      trends: (url: string) => link('Abrir a Evolução no site da guilda', url),
      tier: (url: string) => link('Abrir o Tier no site da guilda', url),
      guild: (url: string) => link('Abrir as noites da guilda no site', url),
    },
    more: (n: number) => `+${n} mais`,
    passed: (name: string, n: number) => `**${name}** · ${n} ${s(n, 'cast passou', 'casts passaram')}`,
    missedTurn: (name: string, who: string) => `**${name}** · perderam a vez: ${who}`,
    mechanics: 'Erros de mecânica',
    deaths: 'Mortes decisivas',
    death: (time: string, who: string, what: string, unused: boolean) => `\`${time}\` **${who}** · ${what}${unused ? ' · não usou defensivo' : ''}`,
    interrupts: 'Interrupts que passaram',
    footer: (day: string, time: string, dur: string, deaths: number) => `${[day, time].filter(Boolean).join(' às ')} · ${dur} de luta · ${deaths ? `${deaths} ${s(deaths, 'morte', 'mortes')}` : 'sem mortes'}`,
    cause: (name: string, triggers: number, wipes: number, deaths: number) => `**${name}** · causou ${triggers} de ${wipes} ${s(wipes, 'wipe', 'wipes')} · ${deaths} ${s(deaths, 'morte', 'mortes')}`,
    villain: (who: string, decisive: number, errors: number) =>
      [`**${who}**`, errors && `${errors} ${s(errors, 'erro', 'erros')}`, decisive && `${decisive} ${s(decisive, 'morte decisiva', 'mortes decisivas')}`].filter(Boolean).join(' · '),
    hero: (who: string, clean: number, pulls: number) => `**${who}** · ${clean} de ${pulls} ${s(pulls, 'pull', 'pulls')} sem erro`,
    summaryTitle: (title: string) => `Resumo · ${title}`,
    killedAt: (pull: number, wipes: number) => `Kill no pull ${pull} · ${wipes ? `${wipes} ${s(wipes, 'wipe', 'wipes')}` : 'sem wipes'}`,
    bestOf: (pulls: number, pull: number, hp: string) => `${pulls} ${s(pulls, 'pull', 'pulls')} · melhor: pull ${pull} com o boss em ${hp}`,
    causes: 'O que mais causou wipe',
    villains: 'Quem mais errou',
    heroes: 'Mais consistentes',
    gap: (day: string, avg: string | null) => [day, avg && `${avg} em média entre os pulls`].filter(Boolean).join(' · '),
    wipeTitle: (n: number, boss: string, hp: string) => `Wipe ${n} · ${boss} · ${hp}`,
    playerTitle: (who: string, boss: string, pull: number) => `${who} · ${boss} · pull ${pull}`,
    nightTitle: (day: string) => `Resumo da noite · ${day}`,
    killTitle: (boss: string) => `Kill · ${boss}`,
    evolutionTitle: (boss: string) => `Evolução · ${boss}`,
    tierTitle: (section: string) => `Tier · ${section}`,
    tierLink: (link: string) => `🏆 Ver o tier inteiro: <${link}>`,
  },
  {
    guildLine: {
      pull: (url: string) => link('Open this pull on the guild site', url),
      boss: (url: string) => link('Open this boss on the guild site', url),
      night: (url: string) => link('Open this night on the guild site', url),
      trends: (url: string) => link('Open Progress on the guild site', url),
      tier: (url: string) => link('Open the Tier on the guild site', url),
      guild: (url: string) => link("Open the guild's nights on the site", url),
    },
    more: (n: number) => `+${n} more`,
    passed: (name: string, n: number) => `**${name}** · ${n} ${s(n, 'cast', 'casts')} went through`,
    missedTurn: (name: string, who: string) => `**${name}** · missed their turn: ${who}`,
    mechanics: 'Mechanic mistakes',
    deaths: 'Decisive deaths',
    death: (time: string, who: string, what: string, unused: boolean) => `\`${time}\` **${who}** · ${what}${unused ? ' · no defensive used' : ''}`,
    interrupts: 'Missed interrupts',
    footer: (day: string, time: string, dur: string, deaths: number) => `${[day, time].filter(Boolean).join(' at ')} · ${dur} fight · ${deaths ? `${deaths} ${s(deaths, 'death', 'deaths')}` : 'no deaths'}`,
    cause: (name: string, triggers: number, wipes: number, deaths: number) => `**${name}** · caused ${triggers} of ${wipes} ${s(wipes, 'wipe', 'wipes')} · ${deaths} ${s(deaths, 'death', 'deaths')}`,
    villain: (who: string, decisive: number, errors: number) =>
      [`**${who}**`, errors && `${errors} ${s(errors, 'mistake', 'mistakes')}`, decisive && `${decisive} decisive ${s(decisive, 'death', 'deaths')}`].filter(Boolean).join(' · '),
    hero: (who: string, clean: number, pulls: number) => `**${who}** · ${clean} of ${pulls} ${s(pulls, 'pull', 'pulls')} without a mistake`,
    summaryTitle: (title: string) => `Summary · ${title}`,
    killedAt: (pull: number, wipes: number) => `Killed on pull ${pull} · ${wipes ? `${wipes} ${s(wipes, 'wipe', 'wipes')}` : 'no wipes'}`,
    bestOf: (pulls: number, pull: number, hp: string) => `${pulls} ${s(pulls, 'pull', 'pulls')} · best: pull ${pull} with the boss at ${hp}`,
    causes: 'What caused the most wipes',
    villains: 'Most mistakes',
    heroes: 'Most consistent',
    gap: (day: string, avg: string | null) => [day, avg && `${avg} average between pulls`].filter(Boolean).join(' · '),
    wipeTitle: (n: number, boss: string, hp: string) => `Wipe ${n} · ${boss} · ${hp}`,
    playerTitle: (who: string, boss: string, pull: number) => `${who} · ${boss} · pull ${pull}`,
    nightTitle: (day: string) => `Night summary · ${day}`,
    killTitle: (boss: string) => `Kill · ${boss}`,
    evolutionTitle: (boss: string) => `Progress · ${boss}`,
    tierTitle: (section: string) => `Tier · ${section}`,
    tierLink: (link: string) => `🏆 See the whole tier: <${link}>`,
  },
);
