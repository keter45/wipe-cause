// Envio sozinho para a guilda no ao vivo (docs/designs/guild-live-publish.md): cada pull novo da
// raide manda a análise, a versão da Evolução e só o replay que ainda não está no site. Um envio de
// cada vez: pulls que chegam no meio viram um envio só, com o estado mais novo. Se outra pessoa já
// publicou a noite, para e espera a escolha (botão Guilda).

import { useSyncExternalStore } from 'react';
import { historyList, sameLog, type HistoryEntry } from './api';
import { conflictOf, defaultGuild, ensureSession, GuildError, publishNight, savedSession, type Conflict, type GuildInfo, type PublishOptions } from './guild';
import { askTurn, leaveTurn, newestPull, setSiteClaim, turnDone, type TurnPull } from './raidTurn';
import { realLocalStorage } from './viewerStorage';
import { KEYS } from './storage';
import type { LogReport } from '../types';

export type GuildLiveState =
  | { state: 'idle' }
  | { state: 'sending'; night: string; file: string }
  | { state: 'sent'; night: string; file: string; at: number }
  | { state: 'error'; night: string; file: string; error: string }
  | { state: 'conflict'; night: string; file: string; conflict: Conflict };

const store = () => realLocalStorage ?? (typeof localStorage !== 'undefined' ? localStorage : null);

/** Ligado por padrão; Configurações → Guilda desliga. */
export const autoLiveOn = () => store()?.getItem(KEYS.guildAutoLive) !== '0';
export function setAutoLive(on: boolean) {
  store()?.setItem(KEYS.guildAutoLive, on ? '1' : '0');
  // desligou no meio da raide: quem está de reserva assume já
  if (!on) void leaveLive();
  emit();
}

let state: GuildLiveState = { state: 'idle' };
const listeners = new Set<() => void>();
function emit() {
  for (const l of listeners) l();
}
function set(s: GuildLiveState) {
  state = s;
  emit();
}

/** Replays já no site, por noite (nesta sessão do app; ao abrir de novo, o primeiro envio manda todos). */
const onSite = new Map<string, string[]>();
/** Noites em que a pessoa deixou a versão de outra: o ao vivo não publica sozinho. */
const declined = new Set<string>();

let pending: LogReport | null = null;
let running: Promise<void> | null = null;
/** Outro app está com a vez do site: a análise mais nova espera aqui até ele publicar, ou até a vez vir. */
let waiting: { report: LogReport; timer: ReturnType<typeof setTimeout> } | null = null;
function stopWaiting() {
  if (waiting) clearTimeout(waiting.timer);
  waiting = null;
}

export interface LiveDeps {
  list: () => Promise<HistoryEntry[]>;
  guild: () => Promise<GuildInfo | null>;
  publish: typeof publishNight;
}

const defaults: LiveDeps = {
  list: historyList,
  // sem a sessão do site (sem o login do WCL), nada a fazer
  guild: async () => {
    const s = savedSession() ?? (await ensureSession().catch(() => null));
    return s ? defaultGuild(s) : null;
  },
  publish: publishNight,
};
let deps = defaults;
/** Testes: troca o histórico, a guilda e o envio. */
export function setLiveDeps(d: Partial<LiveDeps> | null) {
  deps = d ? { ...defaults, ...d } : defaults;
  pending = null;
  running = null;
  stopWaiting();
  onSite.clear();
  declined.clear();
  state = { state: 'idle' };
}

/** Chamado a cada reanálise do ao vivo com pull novo da raide. */
export function publishLive(report: LogReport): Promise<void> {
  if (!autoLiveOn()) return Promise.resolve();
  stopWaiting();
  pending = report;
  if (running) return Promise.resolve();
  return (running = drain().finally(() => (running = null)));
}

async function drain() {
  for (let r = pending; r; r = pending) {
    pending = null;
    await once(r);
  }
}

// clicou em Assumir: o que estava esperando vai agora
setSiteClaim(() => {
  if (waiting) void publishLive(waiting.report);
});

/** Fim do ao vivo: termina o envio em andamento e passa a vez do site. */
export async function leaveLive() {
  stopWaiting();
  await running;
  stopWaiting();
  await leaveTurn('site');
}

/** Pede a vez do site. null = não é deste app: já saiu, ou espera o responsável. */
async function siteTurn(report: LogReport, pull: TurnPull): Promise<PublishOptions['turn'] | null> {
  const a = await askTurn('site', pull);
  if (a.go === 'send') return a.proof ? { proof: a.proof, still: async () => (await askTurn('site', pull).catch(() => a)).go === 'send' } : undefined;
  // chegou análise mais nova enquanto perguntava: é ela que pede a vez em seguida
  stopWaiting();
  if (a.go === 'wait' && !pending) waiting = { report, timer: setTimeout(() => void publishLive(report), a.ms) };
  if (state.state === 'sending' || state.state === 'error') set({ state: 'idle' });
  return null;
}

async function once(report: LogReport) {
  const guild = await deps.guild().catch(() => null);
  if (!guild) return;
  const entry = (await deps.list().catch(() => [] as HistoryEntry[])).find((e) => sameLog(e.logPath, report.file));
  if (!entry || declined.has(entry.id)) return;
  // conflito em aberto: espera a escolha no botão Guilda
  if (state.state === 'conflict' && state.night === entry.id) return;
  try {
    const pull = await newestPull(report);
    const turn = pull ? await siteTurn(report, pull) : undefined;
    if (turn === null) return;
    set({ state: 'sending', night: entry.id, file: report.file });
    const r = await deps.publish(entry, guild, () => {}, { published: onSite.get(entry.id), turn });
    // nada foi gravado (os pulls já estavam no site): quem marca a entrega é o app
    if (pull && turn) await turnDone('site', pull, !!r.covered);
    onSite.set(entry.id, r.onSite);
    set({ state: 'sent', night: entry.id, file: report.file, at: Date.now() });
  } catch (e) {
    // outro app assumiu no meio: pergunta de novo, e agora é reserva
    if (e instanceof GuildError && e.code === 'turn') {
      set({ state: 'idle' });
      pending ??= report;
      return;
    }
    const conflict = conflictOf(e);
    if (conflict) set({ state: 'conflict', night: entry.id, file: report.file, conflict });
    else set({ state: 'error', night: entry.id, file: report.file, error: String(e) });
  }
}

/** "Tentar de novo" depois de um erro: manda de novo o último estado da noite. */
export function retryLive(report: LogReport) {
  if (state.state === 'error') set({ state: 'idle' });
  return publishLive(report);
}

/** A escolha do conflito: substituiu (a noite segue com o envio sozinho) ou deixou a da outra pessoa. */
export function resolveLive(night: string, choice: { replaced: string[] } | 'kept') {
  if (choice === 'kept') declined.add(night);
  else {
    declined.delete(night);
    onSite.set(night, choice.replaced);
  }
  if (state.state !== 'idle' && state.night === night)
    set(choice === 'kept' ? { state: 'idle' } : { state: 'sent', night, file: state.file, at: Date.now() });
}

export const liveDeclined = (night: string) => declined.has(night);

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const snapshot = () => state;

/** O estado do envio sozinho, para o topo e o botão Guilda. */
export const useGuildLive = () => useSyncExternalStore(subscribe, snapshot);
export const useGuildAutoLive = () => useSyncExternalStore(subscribe, autoLiveOn);
