// Noites da guilda, só para ver (`?g=<guilda>#k=<chave>`, docs/designs/guild-share.md): a mesma
// interface do link de visualização, com as noites vindas do site em vez do PC de quem compartilha.
// O histórico, a noite, os replays e as escolhas de tela vêm da API; o resto (regras, Raider.IO,
// login do WCL) é o do próprio site, com o núcleo em WASM.

import { messagesOf } from '../i18n';
import { guildMsg } from './guild.i18n';
import { api, authHeader, GuildError, pullName, savedSession } from './guild';
import { viewerGuild } from './backend';
import { KEYS } from './storage';
import type { LogReport } from '../types';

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

interface Listed {
  id: string;
  title: string;
  raidStartMs: number | null;
  savedAt: number;
  publishedAt: number;
}

/** Evolução: a versão enxuta de cada noite, baixada só quando a tela pede, e guardada no navegador. */
async function trends() {
  const list = await call<Listed[]>('history_list');
  const { idbGet, idbSet } = await import('../web/store');
  const out = await Promise.all(
    list.map(async (e) => {
      const key = `guild-trend:${viewerGuild}:${e.id}:${e.publishedAt}`;
      let report = await idbGet<LogReport>(key).catch(() => undefined);
      if (!report) {
        report = await call<LogReport>('guild_trend', { id: e.id });
        await idbSet(key, report).catch(() => {});
      }
      return { id: e.id, title: e.title, raidStartMs: e.raidStartMs, report };
    }),
  );
  return out.sort((a, b) => (a.raidStartMs ?? 0) - (b.raidStartMs ?? 0));
}

/** O que muda alguma coisa: na guilda é só para ver. */
const WRITES = new Set(['history_set_pinned', 'history_delete', 'history_delete_unpinned', 'analyze_log', 'rules_save_tuning', 'rules_reset_tuning']);

export async function guildViewInvoke<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  switch (cmd) {
    case 'history_list':
      return call<T>('history_list');
    case 'history_load':
      currentNight = String(args.id ?? '');
      return call<T>('history_load', { id: currentNight });
    case 'fight_replay':
      return call<T>('fight_replay', { night: currentNight, pull: pullName(String(args.path ?? ''), Number(args.offset)) });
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
