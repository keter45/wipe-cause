// Envio sozinho para a guilda no ao vivo (docs/designs/guild-live-publish.md): cada pull novo da
// raide manda a análise, a versão da Evolução e só o replay que ainda não está no site. Um envio de
// cada vez: pulls que chegam no meio viram um envio só, com o estado mais novo. Se outra pessoa já
// publicou a noite, para e espera a escolha (botão Guilda).

import { useSyncExternalStore } from 'react';
import { historyList, sameLog, type HistoryEntry } from './api';
import { conflictOf, defaultGuild, ensureSession, publishNight, savedSession, type Conflict, type GuildInfo } from './guild';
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
let running = false;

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
  running = false;
  onSite.clear();
  declined.clear();
  state = { state: 'idle' };
}

/** Chamado a cada reanálise do ao vivo com pull novo da raide. */
export function publishLive(report: LogReport): Promise<void> {
  if (!autoLiveOn()) return Promise.resolve();
  pending = report;
  return running ? Promise.resolve() : drain();
}

async function drain() {
  running = true;
  try {
    for (let r = pending; r; r = pending) {
      pending = null;
      await once(r);
    }
  } finally {
    running = false;
  }
}

async function once(report: LogReport) {
  const guild = await deps.guild().catch(() => null);
  if (!guild) return;
  const entry = (await deps.list().catch(() => [] as HistoryEntry[])).find((e) => sameLog(e.logPath, report.file));
  if (!entry || declined.has(entry.id)) return;
  // conflito em aberto: espera a escolha no botão Guilda
  if (state.state === 'conflict' && state.night === entry.id) return;
  set({ state: 'sending', night: entry.id, file: report.file });
  try {
    const r = await deps.publish(entry, guild, () => {}, { published: onSite.get(entry.id) });
    onSite.set(entry.id, r.onSite);
    set({ state: 'sent', night: entry.id, file: report.file, at: Date.now() });
  } catch (e) {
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
