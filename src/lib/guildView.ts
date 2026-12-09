// Noites da guilda, só para ver (`?g=<guilda>#k=<chave>`, docs/designs/guild-share.md): a mesma
// interface do link de visualização, com as noites vindas do site em vez do PC de quem compartilha.
// O histórico, a noite, os replays e as escolhas de tela vêm da API; o resto (regras, Raider.IO,
// login do WCL) é o do próprio site, com o núcleo em WASM.

import { messagesOf } from '../i18n';
import { guildMsg } from './guild.i18n';
import { api, authHeader, GuildError, pullName, savedSession, withReplay } from './guild';
import { viewerGuild } from './backend';
import { KEYS } from './storage';
import type { LogReport, Pull } from '../types';

/** A chave do link (`#k=`): sai da barra de endereço e fica guardada na aba. */
export function guildLinkKey(): string | null {
  if (typeof window === 'undefined') return null;
  const hash = new URLSearchParams(window.location.hash.slice(1));
  const fromUrl = hash.get('k');
  try {
    if (fromUrl) {
      sessionStorage.setItem(KEYS.guildKey, fromUrl);
      hash.delete('k');
      const rest = hash.toString();
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${rest ? `#${rest}` : ''}`);
    }
    return fromUrl ?? sessionStorage.getItem(KEYS.guildKey);
  } catch {
    return fromUrl;
  }
}

// lida já ao carregar o módulo, antes de algo mexer no hash (ex.: `#tier`)
const linkKey = guildLinkKey();

function headers(): Record<string, string> {
  const h: Record<string, string> = { 'x-wipe-guild': String(viewerGuild ?? '') };
  if (linkKey) h['x-wipe-guild-key'] = linkKey;
  const s = savedSession();
  if (s && s.guilds.some((g) => String(g.id) === viewerGuild)) Object.assign(h, authHeader(s));
  return h;
}

const call = <T>(cmd: string, args: Record<string, unknown> = {}) => api<T>('/api/invoke', { body: { cmd, args }, headers: headers() });

/** Noite aberta agora: o replay completo de um pull é guardado junto da noite. */
let currentNight = '';
/** A análise da noite aberta: o replay no site leva só o que ela não tem, e volta junto com o pull dela. */
let currentReport: Promise<LogReport> | null = null;

interface Listed {
  id: string;
  title: string;
  raidStartMs: number | null;
  savedAt: number;
  publishedAt: number;
}

/** Uma por vez em `n` filas: a Evolução de muitas noites não baixa todas as análises juntas. */
async function inQueues<T, R>(items: T[], n: number, run: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < items.length; i = next++) out[i] = await run(items[i]);
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}

/**
 * Evolução: a versão enxuta de cada noite, guardada no navegador por versão publicada. As noites
 * publicadas antes vêm prontas (`guild_trend`); as outras, da análise, enxugada aqui.
 */
async function trends() {
  const list = await call<Listed[]>('history_list');
  const { idbGet, idbSet } = await import('../web/store');
  const { compact } = await import('../web/history');
  const out = await inQueues(list, 3, async (e) => {
    const key = `guild-trend:${viewerGuild}:${e.id}:${e.publishedAt}`;
    let report = await idbGet<LogReport>(key).catch(() => undefined);
    if (!report) {
      report = await call<LogReport>('guild_trend', { id: e.id }).catch(async (err) => {
        if (!(err instanceof GuildError) || err.code !== 'gone') throw err;
        return compact(await call<LogReport>('history_load', { id: e.id }));
      });
      await idbSet(key, report).catch(() => {});
    }
    return { id: e.id, title: e.title, raidStartMs: e.raidStartMs, report };
  });
  return out.sort((a, b) => (a.raidStartMs ?? 0) - (b.raidStartMs ?? 0));
}

/** O replay de um pull: a parte do site por cima do pull da análise. */
async function replay(path: string, offset: number) {
  const part = await call<Partial<Pull>>('fight_replay', { night: currentNight, pull: pullName(path, offset) });
  const pull = (await currentReport?.catch(() => null))?.pulls.find((p) => p.logFile === path && p.logOffset === offset);
  return pull ? withReplay(pull, part) : (part as Pull);
}

/** O que muda alguma coisa: na guilda é só para ver. */
const WRITES = new Set(['history_set_pinned', 'history_delete', 'history_delete_unpinned', 'analyze_log', 'rules_save_tuning', 'rules_reset_tuning']);

export async function guildViewInvoke<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  switch (cmd) {
    case 'history_list':
      return call<T>('history_list');
    case 'history_load':
      currentNight = String(args.id ?? '');
      currentReport = call<LogReport>('history_load', { id: currentNight });
      return currentReport as Promise<T>;
    case 'fight_replay':
      return (await replay(String(args.path ?? ''), Number(args.offset))) as T;
    case 'history_trends':
      return (await trends()) as T;
    case 'share_prefs_get':
      return call<T>('share_prefs_get');
    case 'guild_info':
      return call<T>('guild_info');
    case 'live_status':
      return { active: false, state: 'stopped', file: null, encounter: null, analyzed: 0, message: null } as T;
  }
  if (WRITES.has(cmd)) throw new GuildError('read_only', messagesOf(guildMsg).readOnly);
  return import('../web/commands').then((w) => w.webInvoke<T>(cmd, args));
}
