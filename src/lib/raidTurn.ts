// De quem é a vez de enviar no ao vivo (docs/designs/raid-turn.md, entrega B). Com vários apps na mesma
// raide, o servidor da guilda escolhe um para o Discord e um para o site. Aqui fica o lado do app: pedir
// a vez antes de cada envio, a fila do Discord de quem espera, assumir, sair, e o estado que o topo mostra.
//
// Na dúvida, o Discord envia: sem login, sem guilda ou com o servidor fora do ar, sai como antes da vez
// existir. Melhor repetir uma mensagem do que perder.

import { useSyncExternalStore } from 'react';
import type { LogReport, Pull } from '../types';
import { discordChannel } from './api';
import { raidOnly } from './content';
import { api, authHeader, defaultGuild, ensureSession, GuildError, savedSession, type TurnProof } from './guild';
import { partKeys } from './nightParts';
import { KEYS, ls } from './storage';

export type Lane = 'site' | 'discord';
/** Sem resposta do servidor nisso, o Discord envia assim mesmo. */
const TIMEOUT_MS = 5_000;
/** Resumo da noite por falta de pull: quem é reserva espera isto a mais, para sair o do responsável. */
export const RECAP_WAIT_MS = 90_000;

/** O pull que se quer enviar, como o servidor o reconhece. */
export interface TurnPull {
  /** começo do pull (ms) */
  pull: number;
  /** o número dele, para o aviso ("não mandou o pull 9") */
  n: number;
  roster: string[];
  source: 'log' | 'wcl';
}

interface Answer {
  role: 'holder' | 'reserve';
  sent: boolean;
  by: string | null;
  at: number | null;
  since: number;
  waiting: boolean;
  retry: number | null;
  reserves: number;
  took?: { from: string | null; why: 'free' | 'log' | 'silent' | 'stuck' | 'claim' };
  turn: { day: string; slot: number; epoch: number };
}

/** Quem envia, para a tela. `none`: ainda não houve pull (ou a vez não vale aqui). */
export interface TurnInfo {
  role: 'none' | 'holder' | 'reserve';
  by: string | null;
  /** hora do último pull entregue */
  at: number | null;
  /** o responsável ainda não começou um pull que este app já tem */
  waiting: boolean;
  reserves: number;
}

/** A vez trocou sem a pessoa pedir: o aviso no canto. */
export type TurnNotice = { kind: 'took'; from: string; why: 'log' | 'silent' | 'stuck'; n: number } | { kind: 'lost'; by: string; at: number };

export interface TurnState {
  site: TurnInfo;
  discord: TurnInfo;
  notice: TurnNotice | null;
}

const NONE: TurnInfo = { role: 'none', by: null, at: null, waiting: false, reserves: 0 };
let state: TurnState = { site: NONE, discord: NONE, notice: null };
const listeners = new Set<() => void>();
function set(patch: Partial<TurnState>) {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export const turnState = () => state;
export const useTurns = () => useSyncExternalStore(subscribe, turnState);
export const dismissNotice = () => set({ notice: null });

// ---------------------------------------------------------------- servidor

export interface TurnDeps {
  guild: () => Promise<{ id: number } | null>;
  /** hash do canal do webhook; null = não deu para ler */
  channel: () => Promise<string | null>;
  call: <T>(guild: number, body: object, keepalive?: boolean) => Promise<T>;
}

const defaults: TurnDeps = {
  guild: async () => {
    const s = savedSession() ?? (await ensureSession().catch(() => null));
    return s ? defaultGuild(s) : null;
  },
  channel: () => discordChannel().catch(() => null),
  call: async <T,>(guild: number, body: object, keepalive?: boolean) =>
    api<T>(`/api/g/${guild}/turn`, { body, headers: authHeader(await ensureSession()), timeoutMs: TIMEOUT_MS, keepalive }),
};
let deps = defaults;

/** O app, para o servidor: a mesma conta em dois PCs são dois. */
function device(): string {
  const saved = ls.get(KEYS.device);
  if (saved && /^[0-9a-f]{16}$/.test(saved)) return saved;
  const id = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');
  ls.set(KEYS.device, id);
  return id;
}

const soon = <T,>(p: Promise<T>, otherwise: T) => {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([p, new Promise<T>((r) => (timer = setTimeout(() => r(otherwise), TIMEOUT_MS)))]).finally(() => clearTimeout(timer));
};

/** O pull mais novo que cada serviço pediu: é por ele que o servidor acha a raide. */
const last: Record<Lane, TurnPull | null> = { site: null, discord: null };
/** Para onde foi o último pedido: fechando o app não dá tempo de perguntar de novo. */
const sentTo: Record<Lane, { guild: number; job: string } | null> = { site: null, discord: null };

const bodyOf = (action: string, job: string, p: TurnPull) => ({ action, job, pull: p.pull, device: device(), roster: p.roster, source: p.source });

/** O pedido ao servidor; null = a vez não vale aqui (sem login, sem guilda, sem canal). */
async function call<T>(lane: Lane, action: string, p: TurnPull): Promise<T | null> {
  const guild = await soon(deps.guild().catch(() => null), null);
  if (!guild) return null;
  const channel = lane === 'discord' ? await soon(deps.channel(), null) : null;
  if (lane === 'discord' && !channel) return null;
  const job = channel ? `discord:${channel}` : 'site';
  sentTo[lane] = { guild: guild.id, job };
  return deps.call<T>(guild.id, bodyOf(action, job, p));
}

function show(lane: Lane, r: Answer, p: TurnPull) {
  const before = state[lane];
  const info: TurnInfo = { role: r.role, by: r.by, at: r.at, waiting: r.role === 'reserve' && r.waiting, reserves: r.reserves };
  let notice = state.notice;
  const took = r.took;
  if (took?.from && took.why !== 'claim' && took.why !== 'free') notice = { kind: 'took', from: took.from, why: took.why, n: p.n };
  else if (before.role === 'holder' && r.role === 'reserve' && r.by) notice = { kind: 'lost', by: r.by, at: r.since };
  set({ [lane]: info, notice });
}

export type Go = { go: 'send'; proof: TurnProof | null } | { go: 'skip' } | { go: 'wait'; ms: number };

/** Pede a vez para um pull. No site, o servidor fora do ar é erro; no Discord, envia. */
export async function askTurn(lane: Lane, p: TurnPull): Promise<Go> {
  last[lane] = p;
  let r: Answer | null;
  try {
    r = await call<Answer>(lane, 'take', p);
  } catch (e) {
    if (lane === 'site' && !(e instanceof GuildError && e.code === 'route')) throw e;
    r = null;
  }
  if (!r) {
    set({ [lane]: NONE });
    return { go: 'send', proof: null };
  }
  show(lane, r, p);
  if (r.sent) return { go: 'skip' };
  if (r.role === 'holder' && r.retry == null) return { go: 'send', proof: { ...r.turn, device: device(), pull: p.pull } };
  return { go: 'wait', ms: r.retry ?? RECAP_WAIT_MS };
}

/** O pull foi entregue. No site, o `commit` já marca: aqui é só a tela (`mark` = avisar o servidor também). */
export async function turnDone(lane: Lane, p: TurnPull, mark = lane === 'discord') {
  if (state[lane].role === 'holder') set({ [lane]: { ...state[lane], at: Date.now() } });
  if (mark && state[lane].role !== 'none') await call(lane, 'done', p).catch(() => call(lane, 'done', p).catch(() => null));
}

/** Clique em Assumir. O que estava esperando sai em seguida. */
export async function claimTurn(lane: Lane): Promise<void> {
  const p = last[lane];
  if (!p) return;
  const r = await call<Answer>(lane, 'claim', p);
  if (!r) return;
  show(lane, r, p);
  if (lane === 'discord') void drainPosts();
  else onSiteClaim();
}
let onSiteClaim = () => {};
/** O site publica por outro módulo (guildLive), que diz aqui o que fazer ao assumir. */
export const setSiteClaim = (f: () => void) => {
  onSiteClaim = f;
};

/** Relê quem envia, sem pedir a vez (ao abrir o painel). */
export async function lookTurns() {
  for (const lane of ['site', 'discord'] as const) {
    const p = last[lane];
    if (!p || state[lane].role === 'none') continue;
    const r = await call<Answer>(lane, 'look', p).catch(() => null);
    if (r) show(lane, { ...r, waiting: state[lane].waiting && !r.sent }, p);
  }
}

/** Saiu do ao vivo: passa a vez. `true` = ficou alguém para continuar. `p`: o pull, se este app nunca pediu a vez. */
export async function leaveTurn(lane: Lane, p = last[lane]): Promise<boolean> {
  set({ [lane]: NONE });
  last[lane] = null;
  if (!p) return false;
  const r = await call<{ others: boolean }>(lane, 'leave', p).catch(() => null);
  return !!r?.others;
}

/** Fechando o app: avisa sem esperar a resposta. */
function leaveNow() {
  for (const lane of ['site', 'discord'] as const) {
    const p = last[lane];
    const to = sentTo[lane];
    if (p && to && state[lane].role !== 'none') void deps.call(to.guild, bodyOf('leave', to.job, p), true).catch(() => {});
  }
}
if (typeof window !== 'undefined') window.addEventListener?.('pagehide', leaveNow);

/** O resumo da noite sai uma vez por canal. Sem servidor, sai. */
export async function mayRecap(p: TurnPull): Promise<boolean> {
  const r = await call<Answer>('discord', 'recap', p).catch(() => null);
  return !r || r.role === 'holder';
}

// ---------------------------------------------------------------- o pull

/** O que o servidor precisa saber de cada pull; os da mesma análise têm o mesmo grupo. */
export async function turnPulls(r: LogReport, pulls: Pull[]): Promise<TurnPull[]> {
  const { roster } = await partKeys(r);
  const source = r.file.startsWith('wcl:') ? 'wcl' : 'log';
  return pulls.map((p) => ({ pull: p.startMs, n: p.pullNumber, roster, source }));
}
/** O pull de raide mais novo da análise. */
export const newestPull = async (r: LogReport) => (await turnPulls(r, raidOnly(r.pulls).slice(-1)))[0] ?? null;

// ---------------------------------------------------------------- fila do Discord

export interface TurnPost {
  pull: TurnPull;
  /** Manda. `confirm` é chamado logo antes da primeira mensagem; `false` = outro assumiu, não mandar. */
  send: (confirm: () => Promise<boolean>) => Promise<void>;
  onSent?: () => void;
  onError?: (e: unknown) => void;
}
let posts: TurnPost[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let run: Promise<void> | null = null;

/** Pulls para o canal, na ordem. Quem é reserva guarda até saber que saíram, ou assume e manda. */
export function queuePosts(items: TurnPost[]): Promise<void> {
  posts.push(...items);
  return drainPosts();
}

function drainPosts(): Promise<void> {
  run ??= drain().finally(() => (run = null));
  return run;
}

async function drain() {
  clearTimeout(timer);
  while (posts.length) {
    const item = posts[0];
    const a = await askTurn('discord', item.pull);
    if (a.go === 'wait') {
      timer = setTimeout(() => void drainPosts(), a.ms);
      return;
    }
    if (a.go === 'skip') {
      posts = posts.filter((x) => x !== item);
      continue;
    }
    let lost = false;
    try {
      await item.send(async () => {
        // desenhar as imagens leva segundos: a vez pode ter trocado no meio
        lost = !!a.proof && (await askTurn('discord', item.pull)).go !== 'send';
        return !lost;
      });
      if (lost) continue;
      item.onSent?.();
      await turnDone('discord', item.pull);
    } catch (e) {
      // um reserva manda no lugar
      item.onError?.(e);
      if (a.proof) await call('discord', 'fail', item.pull).catch(() => null);
    }
    posts = posts.filter((x) => x !== item);
  }
}

/** Fim do ao vivo: espera o envio em andamento, larga o que só estava esperando e passa a vez. */
export async function leaveDiscord(p?: TurnPull | null): Promise<boolean> {
  clearTimeout(timer);
  if (state.discord.role === 'reserve') posts = [];
  await run?.catch(() => {});
  clearTimeout(timer);
  posts = [];
  return leaveTurn('discord', last.discord ?? p ?? null);
}

/** Testes: troca o servidor e zera tudo. */
export function setTurnDeps(d: Partial<TurnDeps> | null) {
  deps = d ? { ...defaults, ...d } : defaults;
  clearTimeout(timer);
  posts = [];
  run = null;
  last.site = last.discord = sentTo.site = sentTo.discord = null;
  set({ site: NONE, discord: NONE, notice: null });
}
