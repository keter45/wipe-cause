// O link da guilda antes de cada mensagem do Discord: quem não tem o app abre dali o pull, o boss ou a
// noite da mensagem no site da guilda (docs/designs/guild-share.md). O link só abre para quem entra com
// o Warcraft Logs e tem personagem na guilda. Sem guilda, sem noite publicada ou sem resposta do site, a
// mensagem vai sem ele: o link nunca segura o envio.

import { useSyncExternalStore } from 'react';
import { defaultGuild, ensureSession, guildLink, guildStatus, type GuildStatus } from './guild';
import { routeHash, type Page } from './viewRoute';
import { KEYS } from './storage';
import { realLocalStorage } from './viewerStorage';
import { messagesOf } from '../i18n';
import { discordMsg } from './discord.i18n';

/** A tela que a mensagem abre. `at`: começo de um pull da noite (epoch ms), para achar a noite no site. */
export type PostView = { kind: 'pull' | 'boss' | 'night'; at: number; boss?: string } | { kind: 'trends' | 'tier' };

type Night = Pick<GuildStatus['nights'][number], 'id' | 'raidStartMs' | 'publishedAt'>;
export interface GuildLinkInfo {
  url: string;
  nights: Night[];
}

/** O estado da guilda vale por isto: uma noite manda várias mensagens seguidas. */
const FRESH_MS = 60_000;
/** O site demorou mais que isto: vale o último link conhecido, ou nenhum. */
const TIMEOUT_MS = 5_000;
/** Uma raide não passa disto: pull mais longe do começo da noite é de outra noite. */
const NIGHT_MS = 16 * 3_600_000;

const store = () => realLocalStorage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
const listeners = new Set<() => void>();

/** Ligado por padrão; Configurações → Discord desliga. */
export const guildLinkOn = () => store()?.getItem(KEYS.discordGuildLink) !== '0';
export function setGuildLinkOn(on: boolean) {
  store()?.setItem(KEYS.discordGuildLink, on ? '1' : '0');
  for (const l of listeners) l();
}
export const useGuildLinkOn = () =>
  useSyncExternalStore((l) => {
    listeners.add(l);
    return () => listeners.delete(l);
  }, guildLinkOn);

/** Só a guilda padrão (a mesma em que o app publica): o canal é dela, e não de outra guilda da conta. */
async function fetchInfo(): Promise<GuildLinkInfo | null> {
  const g = defaultGuild(await ensureSession());
  if (!g) return null;
  const st = await guildStatus(g.id);
  return st.key && st.nights.length ? { url: guildLink(g.id, st.key), nights: st.nights } : null;
}

let load = fetchInfo;
let last: { at: number; info: GuildLinkInfo | null } | null = null;
/** Testes: troca a busca e esquece o último link. */
export function setGuildLinkLoader(f: typeof fetchInfo | null) {
  load = f ?? fetchInfo;
  last = null;
}

async function info(): Promise<GuildLinkInfo | null> {
  if (last && Date.now() - last.at < FRESH_MS) return last.info;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error('timeout')), TIMEOUT_MS)));
  try {
    last = { at: Date.now(), info: await Promise.race([load(), timeout]) };
  } catch {
    // sem login, sem internet ou lento: o último link serve; não insiste a cada mensagem da mesma leva
    last = { at: Date.now(), info: last?.info ?? null };
  } finally {
    clearTimeout(timer);
  }
  return last.info;
}

/** A noite publicada em que está o instante: a que começou por último antes dele. */
export function nightAt(nights: Night[], at: number): Night | null {
  const before = nights.filter((n) => n.raidStartMs != null && n.raidStartMs <= at && at - n.raidStartMs < NIGHT_MS);
  return before.sort((a, b) => b.raidStartMs! - a.raidStartMs! || b.publishedAt - a.publishedAt)[0] ?? null;
}

/** O endereço da tela no link da guilda; a noite que ainda não está no site cai no link geral. */
export function viewLink({ url, nights }: GuildLinkInfo, view?: PostView): { url: string; kind: PostView['kind'] | 'guild' } {
  if (!view) return { url, kind: 'guild' };
  let hash: string;
  if ('at' in view) {
    const night = nightAt(nights, view.at)?.id;
    if (!night) return { url, kind: 'guild' };
    const page: Page = view.kind === 'pull' ? 'home' : 'analysis';
    hash = routeHash({ page, night, ...(view.kind === 'pull' ? { pull: view.at } : view.kind === 'boss' ? { boss: view.boss } : {}) }, true);
  } else hash = routeHash({ page: view.kind }, true);
  // a chave (`#k=`) já é o hash do link: a tela vai depois dela
  return { url: `${url}&${hash.slice(1)}`, kind: view.kind };
}

/** As duas mensagens abrem a mesma tela? */
export const sameView = (a?: PostView, b?: PostView) => a != null && b != null && JSON.stringify(a) === JSON.stringify(b);

/** A mensagem com o link da guilda na primeira linha (em cima do cartão), se houver e estiver ligado; `view` null = sem ele. */
export async function withGuildLink<T extends object>(payload: T & { content?: string }, view?: PostView | null): Promise<T & { content?: string }> {
  if (view === null || !guildLinkOn()) return payload;
  const i = await info();
  if (!i) return payload;
  const link = viewLink(i, view);
  const line = messagesOf(discordMsg).guildLine[link.kind](link.url);
  return { ...payload, content: payload.content ? `${line}\n${payload.content}` : line };
}
