// Detecção automática do link ativo da guilda:
// 1. Ao entrar no link básico do site já logado no Warcraft Logs (ou logo após logar), checa se a
//    guilda do usuário tem noites publicadas com link ativo e redireciona para o modo "Só para ver".
// 2. Enquanto o usuário fica no app/site completo (analisando ou no desktop), confere de tempos em
//    tempos se existe um link ativo da guilda e mostra um aviso discreto para abrir em "Só para ver".
// 3. Quem saiu do modo visitante para analisar um log (`?stay=1` / flag no sessionStorage) não fica
//    preso em redirecionamento nesta aba.

import { useEffect, useRef, useState } from 'react';
import { hasBackend, inDesktop, inWeb, openExternal, readOnly } from './api';
import { defaultGuild, ensureSession, forgetSession, GuildError, guildLink, guildStatus, type GuildInfo, type GuildSession, type GuildStatus } from './guild';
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

const BLOCKING_PARAMS = ['g', 'v', 'report', 'fight', 'settings', 'stay', 'viewer'];

/** URL básica do site: sem parâmetros de entrada direta, visualização, configurações ou demo. */
export function isBareWebEntry(search: string, stayFull = false): boolean {
  if (stayFull) return false;
  const params = new URLSearchParams(search);
  for (const k of BLOCKING_PARAMS) {
    if (params.has(k)) return false;
  }
  for (const k of params.keys()) {
    if (k.startsWith('demo')) return false;
  }
  return true;
}

function tabStorage(): Storage | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch {
    return null;
  }
}

export function isStayFull(): boolean {
  return tabStorage()?.getItem(KEYS.guildStayFull) === '1';
}

export function markStayFull() {
  try {
    tabStorage()?.setItem(KEYS.guildStayFull, '1');
  } catch {
    /* modo privado */
  }
}

export function clearStayFull() {
  try {
    tabStorage()?.removeItem(KEYS.guildStayFull);
  } catch {
    /* modo privado */
  }
}

/** Se abriu com `?stay=1` (vindo do botão "Analisar" do modo visitante), fixa na aba e limpa a URL. */
export function consumeStayParam() {
  if (typeof window === 'undefined') return;
  const params = new URLSearchParams(window.location.search);
  if (!params.has('stay')) return;
  markStayFull();
  params.delete('stay');
  const qs = params.toString();
  const next = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`;
  window.history.replaceState(null, '', next);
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
          nightsCount: st.nights.length,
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

/** URL do analisador completo sem voltar automaticamente para o modo visitante nesta aba. */
export function fullAppUrl(): string {
  const base = `${window.location.origin}${import.meta.env.BASE_URL}`.replace(/\/$/, '');
  return `${base}/?stay=1`;
}

export interface UseGuildAutoLinkOptions {
  /** setup inicial já foi carregado (`setup.status != null`) */
  setupReady: boolean;
  /** usuário conectado no Warcraft Logs (`!!setup.status?.wcl?.user`) */
  loggedIn: boolean;
  /** já existe um relatório aberto na tela */
  hasReport: boolean;
  /** usuário está na página de Configurações */
  onSettings: boolean;
}

export interface GuildAutoLinkState {
  link: ActiveGuildLink | null;
  showBanner: boolean;
  dismiss: () => void;
  openViewOnly: () => void;
}

/**
 * Monitora o link ativo da guilda:
 * - No site, na entrada básica (ou logo ao logar no WCL fora de Configurações/sem relatório),
 *   redireciona automaticamente para o modo visitante da guilda.
 * - No restante do tempo (e periodicamente enquanto a aba estiver ativa), expõe o link para o
 *   banner e o atalho discreto no topo.
 */
export function useGuildAutoLink({ setupReady, loggedIn, hasReport, onSettings }: UseGuildAutoLinkOptions): GuildAutoLinkState {
  const [link, setLink] = useState<ActiveGuildLink | null>(null);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);

  // consome `?stay=1` uma vez na montagem antes de decidir redirecionamento
  const bareAtLoadRef = useRef<boolean | null>(null);
  if (bareAtLoadRef.current === null && typeof window !== 'undefined') {
    consumeStayParam();
    bareAtLoadRef.current = inWeb && !readOnly && hasBackend && isBareWebEntry(window.location.search, isStayFull());
  }

  const stateRef = useRef({ hasReport, onSettings });
  stateRef.current = { hasReport, onSettings };
  const prevLoggedInRef = useRef(false);
  const initialCheckedRef = useRef(false);
  const lastCheckAtRef = useRef(0);
  const inFlightRef = useRef(false);

  useEffect(() => {
    if (readOnly || !hasBackend || !setupReady) return;
    if (!loggedIn) {
      prevLoggedInRef.current = false;
      initialCheckedRef.current = true;
      setLink(null);
      return;
    }

    const justLoggedIn = !prevLoggedInRef.current && initialCheckedRef.current;
    const isInitialLoad = !initialCheckedRef.current;
    prevLoggedInRef.current = true;
    initialCheckedRef.current = true;

    let alive = true;

    async function check(allowRedirect: boolean) {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      lastCheckAtRef.current = Date.now();
      try {
        const found = await findActiveGuildLink();
        if (!alive) return;
        setLink(found);
        const { hasReport: reportOpen, onSettings: inSettings } = stateRef.current;
        if (found && allowRedirect && inWeb && !readOnly && !reportOpen && !inSettings && !isStayFull()) {
          window.location.replace(found.url);
        }
      } finally {
        inFlightRef.current = false;
      }
    }

    // redireciona só na entrada básica do site já logado, ou logo após logar no WCL sem relatório aberto
    const shouldAutoRedirect = (isInitialLoad && !!bareAtLoadRef.current) || (justLoggedIn && inWeb && !isStayFull());
    void check(shouldAutoRedirect);

    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void check(false);
    }, CHECK_INTERVAL_MS);

    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastCheckAtRef.current < FOCUS_THROTTLE_MS) return;
      void check(false);
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      alive = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [setupReady, loggedIn]);

  const currentKey = link ? `${link.guildId}:${link.key}` : null;
  const showBanner = !!link && dismissedKey !== currentKey;

  const dismiss = () => {
    if (currentKey) setDismissedKey(currentKey);
  };

  const openViewOnly = () => {
    if (!link) return;
    clearStayFull();
    if (inDesktop) {
      void openExternal(link.url);
    } else {
      window.location.assign(link.url);
    }
  };

  return { link, showBanner, dismiss, openViewOnly };
}
