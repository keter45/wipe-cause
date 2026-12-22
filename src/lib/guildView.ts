// Noites da guilda, só para ver (`?g=<guilda>#k=<chave>`, docs/designs/guild-share.md): a mesma
// interface do link de visualização, com as noites vindas do site em vez do PC de quem compartilha.
// O histórico, a noite, os replays e as escolhas de tela vêm da API; o resto (regras, Raider.IO,
// login do WCL) é o do próprio site, com o núcleo em WASM.

import { messagesOf } from '../i18n';
import { guildMsg } from './guild.i18n';
import { api, authHeader, ensureSession, forgetSession, GuildError, pullName, savedSession, withReplay } from './guild';
import { decodeReplay, decodeReport, indexReplayPack } from './guildCodec';
import { decompressZstd } from './guildZstd';
import { viewerGuild } from './backend';
import { KEYS } from './storage';
import { groupParts, mergeEntries, mergeReports, type ListedNight, type ListedPart } from './nightParts';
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

async function headers(): Promise<Record<string, string>> {
  const h: Record<string, string> = { 'x-wipe-guild': String(viewerGuild ?? '') };
  if (linkKey) h['x-wipe-guild-key'] = linkKey;
  let s = savedSession();
  if (!s) s = await ensureSession().catch(() => null);
  if (s) Object.assign(h, authHeader(s));
  return h;
}

async function call<T>(cmd: string, args: Record<string, unknown> = {}, decode?: (buf: Uint8Array) => T): Promise<T> {
  try {
    return await api<T>('/api/invoke', { body: { cmd, args }, headers: await headers(), decode });
  } catch (e) {
    if (e instanceof GuildError && e.code === 'login') forgetSession();
    throw e;
  }
}

/** Noite aberta agora: o replay completo de um pull é guardado junto da noite. */
let currentNight = '';
/** A análise da noite aberta: o replay no site leva só o que ela não tem, e volta junto com o pull dela. */
let currentReport: Promise<LogReport> | null = null;
/** Noites que têm pack único de replays (`WCK1`), conhecido pela `history_list`. */
const packedNights = new Set<string>();
let listLoaded = false;
type Pack = Map<string, Uint8Array> | null;
/** Cache em memória dos packs da noite aberta, um por parte: os demais pulls abrem com 0 requests extras. */
const packs = new Map<string, Promise<Pack>>();
/** A parte de cada pull da noite aberta (o replay fica nos arquivos dela). */
let partOfPull = new Map<string, string>();

/** As raides da lista: cada uma com as partes em que foi publicada (docs/designs/raid-turn.md). */
let runs = new Map<string, ListedPart[]>();

async function listNights(): Promise<ListedNight[]> {
  const list = await call<ListedPart[]>('history_list');
  packedNights.clear();
  for (const e of list) if (e.packed) packedNights.add(e.id);
  runs = groupParts(list);
  listLoaded = true;
  return [...runs].map(([run, parts]) => mergeEntries(run, parts));
}

/** Os ids das partes de uma noite, pelo id dela ou de qualquer parte. */
async function partsOf(night: string): Promise<string[]> {
  if (!listLoaded) await listNights().catch(() => []);
  for (const [run, parts] of runs) if (run === night || parts.some((p) => p.id === night)) return parts.map((p) => p.id);
  return [night];
}

function loadPack(part: string): Promise<Pack> {
  if (listLoaded && !packedNights.has(part)) return Promise.resolve(null);
  let pack = packs.get(part);
  if (!pack) {
    pack = call<Map<string, Uint8Array>>('fight_replays', { night: part }, indexReplayPack).catch((err) => {
      if (err instanceof GuildError && err.code === 'no_replay') return null;
      // erro transitório: limpa para tentar de novo
      packs.delete(part);
      throw err;
    });
    packs.set(part, pack);
  }
  return pack;
}

/** A análise da noite: a das partes, juntas. */
async function loadNight(night: string, again = true): Promise<LogReport> {
  const parts = await partsOf(night);
  let reports: LogReport[];
  try {
    reports = await Promise.all(parts.map((id) => call<LogReport>('history_load', { id }, decodeReport)));
  } catch (e) {
    // uma parte saiu do site depois que a lista foi lida (outro envio a substituiu): lê a lista de novo
    if (!again || !(e instanceof GuildError) || e.code !== 'gone') throw e;
    listLoaded = false;
    return loadNight(night, false);
  }
  if (currentNight === night)
    partOfPull = new Map(reports.flatMap((r, i) => r.pulls.filter((p) => p.logFile && p.logOffset != null).map((p) => [pullName(p.logFile!, p.logOffset!), parts[i]] as const)));
  return mergeReports(reports);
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
  const list = await listNights();
  const { idbGet, idbSet } = await import('../web/store');
  const { compact } = await import('../web/history');
  const parts = [...runs].flatMap(([run, ps]) => ps.map((e) => ({ run, e })));
  const reports = await inQueues(parts, 3, async ({ run, e }) => {
    const key = `guild-trend:${viewerGuild}:${e.id}:${e.publishedAt}`;
    let report = await idbGet<LogReport>(key).catch(() => undefined);
    if (!report) {
      report = await call<LogReport>('guild_trend', { id: e.id }, decodeReport).catch(async (err) => {
        if (!(err instanceof GuildError) || err.code !== 'gone') throw err;
        return compact(await call<LogReport>('history_load', { id: e.id }, decodeReport));
      });
      await idbSet(key, report).catch(() => {});
    }
    return { run, report };
  });
  const out = list.map((n) => ({ id: n.id, title: n.title, raidStartMs: n.raidStartMs, report: mergeReports(reports.filter((r) => r.run === n.id).map((r) => r.report)) }));
  return out.sort((a, b) => (a.raidStartMs ?? 0) - (b.raidStartMs ?? 0));
}

/** O replay de um pull: lê do pack WCK1 da noite (se houver) ou do blob individual; mescla por cima do pull. */
async function replay(path: string, offset: number) {
  const name = pullName(path, offset);
  const report = await currentReport?.catch(() => null);
  const night = partOfPull.get(name) ?? currentNight;
  const pack = await loadPack(night);
  const packed = pack?.get(name);
  const part = packed
    ? decodeReplay(decompressZstd(packed))
    : await call<Partial<Pull>>('fight_replay', { night, pull: name }, decodeReplay);
  const pull = report?.pulls.find((p) => p.logFile === path && p.logOffset === offset);
  if (!pull) return part as Pull;
  // o replay traz o número do pull no log dele: na noite juntada vale o da noite
  const { id, pullNumber, pullNumberAll } = pull;
  return { ...withReplay(pull, part), id, pullNumber, pullNumberAll };
}

/** O que muda alguma coisa: na guilda é só para ver. */
const WRITES = new Set(['history_set_pinned', 'history_delete', 'history_delete_unpinned', 'analyze_log', 'rules_save_tuning', 'rules_reset_tuning']);

export async function guildViewInvoke<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  switch (cmd) {
    case 'history_list':
      return (await listNights()) as T;
    case 'history_load':
      if (String(args.id ?? '') !== currentNight) {
        packs.clear();
        partOfPull = new Map();
      }
      currentNight = String(args.id ?? '');
      currentReport = loadNight(currentNight);
      return currentReport as Promise<T>;
    case 'fight_replay':
      return (await replay(String(args.path ?? ''), Number(args.offset))) as T;
    case 'history_trends':
      return (await trends()) as T;
    case 'share_prefs_get':
      return call<T>('share_prefs_get');
    case 'guild_info':
      return call<T>('guild_info');
    case 'wcr_cloud_get_config':
      return call<T>('wcr_cloud_get_config');
    case 'wcr_cloud_videos':
      return call<T>('wcr_cloud_videos');
    case 'live_status':
      return { active: false, state: 'stopped', file: null, encounter: null, analyzed: 0, message: null } as T;
  }
  if (WRITES.has(cmd)) throw new GuildError('read_only', messagesOf(guildMsg).readOnly);
  return import('../web/commands').then((w) => w.webInvoke<T>(cmd, args));
}
