// O que cada "Compartilhar" gera, num lugar só: o menu Compartilhar (imagem, HTML, PDF, Discord)
// e o Discord automático do ao vivo usam os mesmos posts. Mudou um cartão, um título ou o que vai
// junto (clipe, métricas do grupo), muda nos dois.
//
// Um post = um cartão (e, no wipe, o clipe da try) = uma mensagem no Discord.

import type { ReactElement } from 'react';
import type { Pull } from '../types';
import type { Trends } from './trends';
import { discordGetConfig, shareStatus } from './api';
import { raidOnly } from './content';
import { groupByBoss, summarizeNight } from './night';
import { EMPTY_CLASSES, PlayerClassesContext, type PlayerClasses } from './players';
import { cardPng, clipFileName, fileSlug, sendToDiscord } from './share';
import { clipMoments, type ClipMoment } from './replayClip';
import { bossTitle, pullTitle } from './discord';
import { messagesOf } from '../i18n';
import { discordMsg } from './discord.i18n';
import type { DISCORD_COLORS } from './discordConst';
import { sameView, type PostView } from './discordLink';
import type { CardDetail } from '../components/share/common';
import { clockOf, dayMonth, longDuration } from './format';
import { intlLocale } from '../i18n';
import { shareMsg } from '../components/share/share.i18n';
import { pagePosts, pickedSections, type PageFrame } from './pageShare';
import { bossSections, nightSections } from '../components/SummaryPanels';
import { BossName } from '../components/Names';
import { PullShareCard } from '../components/share/PullCard';
import { EvolutionShareCard } from '../components/share/EvolutionCard';
import { TierShareCard, tierCardTitle, tierCards, type TierShareData } from '../components/share/TierCard';

export interface SharePost {
  /** título da mensagem no Discord e base do nome do arquivo */
  title: string;
  /** título do arquivo salvo, quando diz mais que o da mensagem ("(completo)") */
  fileTitle?: string;
  /** a cor da mensagem: vermelho no wipe, verde no kill, azul no resto */
  tone?: keyof typeof DISCORD_COLORS;
  card: ReactElement;
  /** o pull e os erros que levaram ao wipe: o clipe (WebP) vai junto */
  clip?: { pull: Pull; moments: ClipMoment[] } | null;
  /** a tela que o link da guilda abre (lib/discordLink) */
  view?: PostView;
  /** um vídeo (WebP animado) que vai junto, gerado só quando pedem (o do Resumo do tier) */
  video?: (classes: PlayerClasses) => Promise<{ bytes: Uint8Array; name: string }>;
  /** página alta: no Discord, vira estas imagens menores, uma por mensagem (lib/pageShare) */
  split?: () => Promise<SharePost[]>;
}

/** O clipe demorou demais (algo travou): vai só o cartão. */
const CLIP_TIMEOUT_MS = 3 * 60_000;

const msg = () => messagesOf(discordMsg);

/** Um pull: o cartão do wipe (com o clipe dos erros que o causaram) ou do kill. */
export function pullPosts(p: Pull, detail: CardDetail = 'summary'): SharePost[] {
  const moments = p.success ? [] : clipMoments(p);
  return [
    {
      title: pullTitle(p),
      card: <PullShareCard pull={p} detail={detail} />,
      clip: moments.length ? { pull: p, moments } : null,
      tone: p.success ? 'kill' : 'wipe',
      view: { kind: 'pull', at: p.startMs },
    },
  ];
}

/**
 * Um boss na noite: os cartões do resumo do boss como estão na tela (docs/designs/page-share.md).
 * `summary` = os marcados; `full` = a página inteira.
 */
export function bossPosts(key: string, pulls: Pull[], detail: CardDetail = 'summary'): SharePost[] {
  const all = bossSections(pulls);
  const sections = detail === 'full' ? all : pickedSections('boss', all);
  const killed = pulls.some((p) => p.success);
  return pagePosts(bossTitle(key, killed), bossFrame(key, pulls), sections, {
    tone: killed ? 'kill' : 'info',
    view: pulls[0] && { kind: 'boss', at: pulls[0].startMs, boss: key },
  });
}

/**
 * A noite (só raid): os cartões da visão geral como estão na tela. `withBosses` (o fim da noite no ao
 * vivo): também os marcados de cada boss sem kill, que não foram ao Discord no kill.
 */
export function nightPosts(all: Pull[], detail: CardDetail = 'summary', { withBosses = false }: { withBosses?: boolean } = {}): SharePost[] {
  const raid = raidOnly(all);
  if (!raid.length) return [];
  const sections = nightSections(all);
  const night = pagePosts(msg().nightTitle(dayMonth(raid[0])), nightFrame(raid), detail === 'full' ? sections : pickedSections('night', sections), {
    view: { kind: 'night', at: raid[0].startMs },
  });
  if (!withBosses) return night;
  const bosses = groupByBoss(raid)
    .filter((b) => !b.pulls.some((p) => p.success))
    .flatMap((b) => bossPosts(b.key, b.pulls, detail));
  return [...night, ...bosses];
}

/** Cabeçalho da imagem da noite: data, horário, tempo de raid e kills. */
function nightFrame(pulls: Pull[]): PageFrame {
  const t = messagesOf(shareMsg);
  const s = summarizeNight(pulls);
  const first = s.pulls[0];
  const end = new Date(s.endMs).toLocaleTimeString(intlLocale(), { hour: '2-digit', minute: '2-digit' });
  const combat = s.totalMs > 0 ? Math.round((s.combatMs / s.totalMs) * 100) : 0;
  return {
    tone: s.kills ? 'kill' : 'wipe',
    title: t.nightTitle,
    sub: t.nightSub(first ? `${dayMonth(first)} · ${clockOf(first)}–${end} · ` : '', longDuration(s.totalMs), combat, s.pulls.length),
    big: t.kills(s.kills),
    metricsTitle: t.groupMetrics,
  };
}

/** Cabeçalho da imagem do boss: data, pulls, wipes e Kill ou melhor %. */
function bossFrame(key: string, pulls: Pull[]): PageFrame {
  const t = messagesOf(shareMsg);
  const s = summarizeNight(pulls);
  const first = s.pulls[0];
  return {
    tone: s.kills ? 'kill' : 'wipe',
    title: <BossName encounterId={first?.encounterId} name={key} size={22} />,
    sub: t.bossSub(first ? `${dayMonth(first)} · ` : '', s.pulls.length, s.wipes, s.kills),
    big: s.kills ? 'Kill' : (s.best?.label ?? '—'),
    metricsTitle: t.groupMetrics,
  };
}

/** A Evolução de um boss entre as noites. */
export function evolutionPosts(tr: Trends, boss: string, detail: CardDetail = 'summary'): SharePost[] {
  if (!tr.nights.length) return [];
  return [{ title: msg().evolutionTitle(boss), card: <EvolutionShareCard tr={tr} boss={boss} detail={detail} />, view: { kind: 'trends' } }];
}

/** O Resumo do tier: um cartão por seção (docs/designs/tier-share.md); a mensagem abre o Tier no link. */
export function tierPosts(d: TierShareData, detail: CardDetail = 'summary'): SharePost[] {
  const posts: SharePost[] = tierCards(d, detail).map((kind) => ({ title: msg().tierTitle(tierCardTitle(kind)), card: <TierShareCard d={d} kind={kind} detail={detail} />, view: { kind: 'tier' } }));
  // o vídeo é sempre o resumo, e vai junto da primeira mensagem
  if (posts[0]) posts[0].video = (classes) => tierVideoOf(d, classes);
  return posts;
}

/** Os cartões do resumo em sequência (lib/tierVideo). */
async function tierVideoOf(d: TierShareData, classes: PlayerClasses) {
  const pngs: string[] = [];
  // o vídeo fica com os 4 cartões de antes dos títulos (docs/designs/tier-titles.md)
  for (const kind of tierCards(d, 'summary').filter((k) => k !== 'titles')) pngs.push(await cardPng(withClasses(<TierShareCard d={d} kind={kind} />, classes)));
  const { tierVideo } = await import('./tierVideo');
  return { bytes: await tierVideo(pngs), name: clipFileName(`tier ${d.raidName}`) };
}

/** Nome do arquivo de um post (sem extensão). */
export const postFile = (post: SharePost) => fileSlug(post.fileTitle ?? post.title) || 'wipe-cause';

/** O cartão com as cores de classe de quem aparece nele. */
export const withClasses = (card: ReactElement, classes: PlayerClasses) => <PlayerClassesContext.Provider value={classes}>{card}</PlayerClassesContext.Provider>;

/** O clipe do post (o motor do replay só carrega aqui) ou o vídeo; null se não tem ou se demorou demais. */
export async function postClip(post: SharePost, classes: PlayerClasses = EMPTY_CLASSES): Promise<{ bytes: Uint8Array; name: string } | null> {
  if (post.video) return post.video(classes);
  const c = post.clip;
  if (!c) return null;
  const { replayClip } = await import('./replayClip');
  const bytes = await Promise.race([
    replayClip(c.pull, c.moments, { title: `Pull ${c.pull.pullNumber} · ${c.pull.encounterName}` }),
    new Promise<null>((ok) => setTimeout(() => ok(null), CLIP_TIMEOUT_MS)),
  ]);
  if (!bytes) return null;
  const what = c.moments.length === 1 ? c.moments[0].label : '';
  return { bytes, name: clipFileName(post.title, what) };
}

/**
 * Manda os posts ao webhook, um por mensagem, na ordem. O clipe vai junto do cartão se o Discord
 * estiver com o clipe ligado; se não der para desenhar, vai só o cartão.
 * `confirm` é chamado logo antes da primeira mensagem, com a imagem pronta; `false` = não mandar nada.
 */
export async function sendPosts(input: SharePost[], classes: PlayerClasses, confirm?: () => Promise<boolean>) {
  // página alta: cortada em imagens que o Discord mostra legíveis
  const posts: SharePost[] = [];
  for (const p of input) posts.push(...(p.split ? await p.split().catch(() => [p]) : [p]));
  const cfg = posts.some((p) => p.clip || p.video) ? await discordGetConfig().catch(() => null) : null;
  // sem o link da guilda, o Tier leva o link de visualização direto na tela (o app não põe o genérico de novo)
  const st = posts.some((p) => p.view?.kind === 'tier') ? await shareStatus().catch(() => null) : null;
  const link = st?.active ? (st.fixedUrl ?? st.url) : null;
  for (const [i, post] of posts.entries()) {
    const png = await cardPng(withClasses(post.card, classes));
    const name = `${postFile(post)}.png`;
    const clip = cfg?.clip === false ? null : await postClip(post, classes).catch(() => null);
    const fallback = link && post.view?.kind === 'tier' ? msg().tierLink(`${link}#tier`) : undefined;
    // a mesma tela em várias imagens seguidas (1/4, 2/4...): o link da guilda vai só na primeira
    const view = i > 0 && sameView(posts[i - 1].view, post.view) ? null : post.view;
    if (i === 0 && confirm && !(await confirm())) return;
    await sendToDiscord({ title: post.title, tone: post.tone, view, fallback }, { png: { dataUrl: png, name }, clip: clip ?? undefined });
  }
}
