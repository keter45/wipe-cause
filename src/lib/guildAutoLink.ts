// Detecção automática do link ativo da guilda:
// 1. Enquanto o usuário está no app/site completo logado no Warcraft Logs, checa se existe um link
//    ativo da guilda e mostra um aviso discreto para abrir em "Só para ver" (sem redirecionar sozinho).
// 2. Se o usuário fechar o aviso clicando no X, grava na sessão (sessionStorage) e para tanto de
//    mostrar a notificação quanto de checar por novos links até o fim da sessão.

import { useEffect, useRef, useState } from 'react';
import { hasBackend, inDesktop, openExternal, readOnly } from './api';
import { defaultGuild, ensureSession, forgetSession, GuildError, guildLink, guildStatus, type GuildInfo, type GuildSession, type GuildStatus } from './guild';
import { countRuns } from './nightParts';
import { KEYS } from './storage';

export interface ActiveGuildLink {
  guildId: number;
  guildName: string;
  serverName: string;
  key: string;
  url: string;
  nightsCount: number;
  lastPublishedAt: number;
}

/** Intervalo das checagens periódicas enquanto a aba está visível (5 min). */
export const CHECK_INTERVAL_MS = 5 * 60_000;
/** Tempo mínimo entre checagens disparadas por foco da aba (1 min). */
export const FOCUS_THROTTLE_MS = 60_000;
/** Máximo de guildas conferidas por sessão (a padrão sempre primeiro). */
const MAX_GUILDS_CHECKED = 5;

function tabStorage(): Storage | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch {
    return null;
  }
}

export function isLinkDismissed(): boolean {
  return tabStorage()?.getItem(KEYS.guildLinkDismissed) === '1';
}

export function markLinkDismissed() {
  try {
    tabStorage()?.setItem(KEYS.guildLinkDismissed, '1');
  } catch {
    /* modo privado */
  }
}

/** Decide se a verificação de link ativo da guilda deve rodar. */
export function shouldCheckGuildLink(opts: { readOnly: boolean; hasBackend: boolean; setupReady: boolean; loggedIn: boolean; dismissed: boolean }): boolean {
  return !opts.readOnly && opts.hasBackend && opts.setupReady && opts.loggedIn && !opts.dismissed;
}

/** Guildas do usuário ordenadas com a padrão primeiro (até `MAX_GUILDS_CHECKED`). */
export function orderedGuilds(session: GuildSession): GuildInfo[] {
  const first = defaultGuild(session);
  const out: GuildInfo[] = [];
  if (first) out.push(first);
  for (const g of session.guilds) {
    if (out.length >= MAX_GUILDS_CHECKED) break;
    if (!out.some((x) => x.id === g.id)) out.push(g);
  }
  return out;
}

export interface AutoLinkDeps {
  getSession?: () => Promise<GuildSession>;
  getStatus?: (guildId: number) => Promise<GuildStatus>;
  makeLink?: (guildId: number, key: string) => string;
  onAuthReset?: () => void;
}

/**
 * Procura se alguma guilda do usuário tem link de compartilhamento ativo (chave válida e ao menos
 * uma noite publicada). Nunca lança erro — falhas de rede/sessão apenas retornam `null`.
 */
export async function findActiveGuildLink(deps: AutoLinkDeps = {}): Promise<ActiveGuildLink | null> {
  const getSession = deps.getSession ?? ensureSession;
  const getStatus = deps.getStatus ?? guildStatus;
  const makeLink = deps.makeLink ?? guildLink;
  const onAuthReset = deps.onAuthReset ?? forgetSession;

  let session: GuildSession;
  try {
    session = await getSession();
  } catch (e) {
    if (e instanceof GuildError && (e.code === 'wcl' || e.code === 'token')) onAuthReset();
    return null;
  }

  for (const g of orderedGuilds(session)) {
    try {
      const st = await getStatus(g.id);
      if (st.key && st.nights.length > 0) {
        const lastPublishedAt = st.nights.reduce((max, n) => Math.max(max, n.publishedAt || 0), 0);
        return {
          guildId: g.id,
          guildName: st.guild?.name || g.name,
          serverName: st.guild?.serverName || g.serverName,
          key: st.key,
          url: makeLink(g.id, st.key),
          nightsCount: countRuns(st.nights),
          lastPublishedAt,
        };
      }
    } catch (e) {
      if (e instanceof GuildError && (e.code === 'wcl' || e.code === 'token')) {
        onAuthReset();
        return null;
      }
      // 403/offline em uma guilda: tenta a próxima ou encerra silenciosamente
    }
  }
  return null;
}

/** URL do analisador completo. */
export function fullAppUrl(): string {
  const base = `${window.location.origin}${import.meta.env.BASE_URL}`.replace(/\/$/, '');
  return `${base}/`;
}

export interface UseGuildAutoLinkOptions {
  /** setup inicial já foi carregado (`setup.status != null`) */
  setupReady: boolean;
  /** usuário conectado no Warcraft Logs (`!!setup.status?.wcl?.user`) */
  loggedIn: boolean;
}

export interface GuildAutoLinkState {
  link: ActiveGuildLink | null;
  showBanner: boolean;
  dismiss: () => void;
  openViewOnly: () => void;
}

/**
 * Monitora o link ativo da guilda enquanto a aba estiver ativa, exibindo o aviso discreto e o
 * atalho no topo (sem redirecionar automaticamente). Ao clicar no X, para de checar por novos
 * links e de mostrar a notificação pelo restante da sessão.
 */
export function useGuildAutoLink({ setupReady, loggedIn }: UseGuildAutoLinkOptions): GuildAutoLinkState {
  const [link, setLink] = useState<ActiveGuildLink | null>(null);
  const [dismissed, setDismissed] = useState<boolean>(isLinkDismissed);

  const lastCheckAtRef = useRef(0);
  const inFlightRef = useRef(false);

  useEffect(() => {
    if (!loggedIn) {
      setLink(null);
      return;
    }
    if (!shouldCheckGuildLink({ readOnly, hasBackend, setupReady, loggedIn, dismissed })) return;

    let alive = true;

    async function check() {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      lastCheckAtRef.current = Date.now();
      try {
        const found = await findActiveGuildLink();
        if (!alive) return;
        setLink(found);
      } finally {
        inFlightRef.current = false;
      }
    }

    void check();

    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void check();
    }, CHECK_INTERVAL_MS);

    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastCheckAtRef.current < FOCUS_THROTTLE_MS) return;
      void check();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      alive = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [setupReady, loggedIn, dismissed]);

  const showBanner = !!link && !dismissed;

  const dismiss = () => {
    markLinkDismissed();
    setDismissed(true);
  };

  const openViewOnly = () => {
    if (!link) return;
    if (inDesktop) {
      void openExternal(link.url);
    } else {
      window.location.assign(link.url);
    }
  };

  return { link, showBanner, dismiss, openViewOnly };
}
