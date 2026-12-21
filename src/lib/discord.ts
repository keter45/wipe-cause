// Mensagens do Discord (webhook): um embed por pull ou por boss, com o mesmo veredito da tela.
// Limites do Discord: título 256, descrição 4096, 25 campos, valor de campo 1024, total 6000.

import { withOriginal } from './mechanicView';
import type { Pull } from '../types';
import { clockOf, dayMonth, mmss, shortName } from './format';
import type { NightSummary } from './night';
import { analyzePull } from './verdict';
import { bossKey } from './night';
import { bossUrl } from './wcl';
import { assignmentsFor, checkAssignments } from './assignments';
import { messagesOf, tr } from '../i18n';
import { discordMsg } from './discord.i18n';
import { progressLabel } from './phases';
import { mechanicMistakes } from './blame';
import { DISCORD_COLORS, DISCORD_USERNAME } from './discordConst';

export interface DiscordEmbed {
  title: string;
  url?: string;
  description?: string;
  color: number;
  fields: { name: string; value: string; inline?: boolean }[];
  footer?: { text: string };
}

export interface DiscordPayload {
  username: string;
  embeds: DiscordEmbed[];
}

const { wipe: RED, kill: GREEN, info: BLUE } = DISCORD_COLORS;

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/** Linhas até caber no valor de um campo (sobra vira "+N"). */
function lines(items: string[], max = 1024): string {
  const out: string[] = [];
  let used = 0;
  for (const [i, it] of items.entries()) {
    const extra = messagesOf(discordMsg).more(items.length - i);
    if (used + it.length + 1 > max - extra.length - 1) {
      out.push(extra);
      break;
    }
    out.push(it);
    used += it.length + 1;
  }
  return out.join('\n');
}

function field(name: string, items: string[]) {
  return items.length ? [{ name, value: lines(items) }] : [];
}

/** Título de um pull em tudo que vai ao Discord (imagem, texto) e no aviso do ao vivo. */
export function pullTitle(p: Pull): string {
  const t = messagesOf(discordMsg);
  return p.success ? t.killTitle(bossKey(p)) : t.wipeTitle(p.pullNumber, bossKey(p), progressLabel(p));
}

/** Título do resumo de um boss na noite (`key` = bossKey): "Kill · …" se matou, senão "Resumo · …". */
export function bossTitle(key: string, killed: boolean): string {
  const t = messagesOf(discordMsg);
  return killed ? t.killTitle(key) : t.summaryTitle(key);
}

/** Título do cartão de um jogador num pull (desempenho e Solo). */
export const playerTitle = (name: string, p: Pull) => messagesOf(discordMsg).playerTitle(shortName(name), bossKey(p), p.pullNumber);

/** Resumo de um pull: o motivo, os erros de mecânica, as mortes decisivas (e quem não usou defensivo) e os interrupts. */
export function pullPayload(p: Pull, wclCode?: string | null): DiscordPayload {
  const v = analyzePull(p);
  const t = messagesOf(discordMsg);
  const title = pullTitle(p);

  const mechanics = p.mechanics
    .filter((m) => m.failures > 0 && m.severity === 'wipe')
    .map((m) => {
      const who = m.players
        .filter((x) => !x.credit)
        .slice(0, 5)
        .map((x) => shortName(x.name));
      return `**${withOriginal(m.name, m.originalName)}** · ${tr(m.summary) || `${mechanicMistakes(m)}×`}${who.length ? `: ${who.join(', ')}` : ''}`;
    });
  const deaths = v.decisiveDeaths.map((d) =>
    t.death(mmss(d.t), shortName(d.name), d.killingBlowMechanic ?? d.killingBlow?.spellName ?? '?', d.defensivesRecent.length === 0 && d.defensivesAvailable.length > 0),
  );
  const assignments = assignmentsFor(p);
  const passed = p.enemySpells.filter((e) => e.interruptible && e.casts > 0).map((e) => t.passed(e.name, e.casts));
  for (const m of p.mechanics.filter((m) => m.kind === 'interrupt')) {
    const groups = assignments.get(m.key);
    const missed = groups?.length ? checkAssignments(m, groups).kickers.filter((k) => k.missed) : [];
    if (missed.length) passed.push(t.missedTurn(withOriginal(m.name, m.originalName), missed.map((k) => k.name).join(', ')));
  }

  const counted = p.deaths.filter((d) => !d.ignored).length;
  return {
    username: DISCORD_USERNAME,
    embeds: [
      {
        title: clip(title, 256),
        url: wclCode ? bossUrl(wclCode, p) : undefined,
        // o resultado já está no título: aqui só o motivo (o kill não tem)
        description: v.cause ? clip(v.cause, 4096) : undefined,
        color: p.success ? GREEN : RED,
        fields: [
          ...field(t.mechanics, mechanics),
          ...field(t.deaths, deaths),
          ...field(t.interrupts, passed),
        ].slice(0, 25),
        footer: { text: t.footer(dayMonth(p), clockOf(p), mmss(p.durationMs), counted) },
      },
    ],
  };
}

/** Resumo de um boss na noite: pulls, melhor pull, maiores causas e quem mais errou. */
export function bossPayload(title: string, s: NightSummary): DiscordPayload {
  const t = messagesOf(discordMsg);
  const causes = s.causes
    .filter((c) => c.triggers > 0)
    .slice(0, 6)
    .map((c) => t.cause(withOriginal(c.name, c.original), c.triggers, s.wipes, c.deaths));
  const villains = [...s.players]
    .filter((p) => p.villainScore > 0)
    .sort((a, b) => b.villainScore - a.villainScore)
    .slice(0, 5)
    .map((p) => t.villain(shortName(p.name), p.decisiveDeaths, p.mechanicErrors));
  const heroes = [...s.players]
    .filter((p) => p.pulls > 0)
    .sort((a, b) => b.heroScore - a.heroScore)
    .slice(0, 3)
    .map((p) => t.hero(shortName(p.name), p.cleanPulls, p.pulls));
  return {
    username: DISCORD_USERNAME,
    embeds: [
      {
        title: clip(bossTitle(title, s.kills > 0), 256),
        description: !s.best ? undefined : s.kills ? t.killedAt(s.best.pull.pullNumber, s.wipes) : t.bestOf(s.pulls.length, s.best.pull.pullNumber, s.best.label),
        color: s.kills ? GREEN : BLUE,
        fields: [...field(t.causes, causes), ...field(t.villains, villains), ...field(t.heroes, heroes)],
        footer: { text: t.gap(s.pulls[0] ? dayMonth(s.pulls[0]) : '', s.avgGapMs ? mmss(s.avgGapMs) : null) },
      },
    ],
  };
}
