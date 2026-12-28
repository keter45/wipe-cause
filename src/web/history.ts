// Histórico do site (o `history.rs` do app): uma entrada por log ou report, no IndexedDB.

import type { HistoryEntry } from '../lib/api';
import type { LogReport } from '../types';
import { messagesOf } from '../i18n';
import { webMsg } from './web.i18n';
import { forgetFile, reopenableLogs } from './files';
import { idbDel, idbGet, idbSet } from './store';

/** O que o núcleo devolve junto com cada análise (`wipe_core::summary`). */
export interface Summary {
  raid: boolean;
  title: string;
  encounterId: number | null;
  bestHp: number | null;
  bestPhase?: string | null;
}

const INDEX = 'history:index';
const reportKey = (id: string) => `history:report:${id}`;
/** O corte atual (como `compact_path` no app): mudou o que `compact` tira, troque a chave. */
const compactKey = (id: string) => `history:trends:${id}`;
/** Cortes anteriores, com as posições do replay e a rotação inteira. */
const oldCompactKey = (id: string) => `history:compact:${id}`;
/** Da rotação, só o que a Evolução e o Solo usam (nota, achados, CDs, tempo parado). */
const ROTATION_KEEP = new Set(['specName', 'patch', 'tree', 'score', 'findings', 'downtimeMs', 'activeMs', 'cooldowns']);

const loadIndex = async () => (await idbGet<HistoryEntry[]>(INDEX)) ?? [];
const saveIndex = (index: HistoryEntry[]) => idbSet(INDEX, index);

/** Id estável por log (FNV-1a do caminho, como no app). */
export function entryId(logPath: string): string {
  let h = 0xcbf29ce484222325n;
  for (const b of new TextEncoder().encode(logPath.toLowerCase())) {
    h ^= BigInt(b);
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, '0');
}

async function remove(index: HistoryEntry[], id: string) {
  await idbDel(reportKey(id));
  await idbDel(compactKey(id));
  await idbDel(oldCompactKey(id));
  const path = index.find((e) => e.id === id)?.logPath;
  if (path && !path.startsWith('wcl:')) await forgetFile(path);
  return index.filter((e) => e.id !== id);
}

/** Salva (ou atualiza) a análise. `size` = tamanho do JSON. Log só de masmorra não entra. */
export async function saveAnalysis(report: LogReport, summary: Summary, logPath: string, size: number) {
  const id = entryId(logPath);
  let index = await loadIndex();
  if (!summary.raid) {
    if (index.some((e) => e.id === id)) await saveIndex(await remove(index, id));
    return;
  }
  await idbSet(reportKey(id), report);
  await idbDel(compactKey(id));
  await idbDel(oldCompactKey(id));
  const pinned = index.find((e) => e.id === id)?.pinned ?? false;
  index = index.filter((e) => e.id !== id);
  index.push({
    id,
    savedAt: Date.now(),
    title: summary.title,
    encounterId: summary.encounterId,
    raidStartMs: report.pulls[0]?.startMs ?? null,
    logPath,
    pulls: report.pulls.length,
    kills: report.pulls.filter((p) => p.success).length,
    bestHp: summary.bestHp,
    bestPhase: summary.bestPhase ?? null,
    deathCutoff: report.deathCutoff,
    pinned,
    size,
    logExists: true,
  });
  await saveIndex(index);
}

/** Fixadas primeiro, depois as mais recentes pela data da raid. */
export async function historyList(): Promise<HistoryEntry[]> {
  const index = await loadIndex();
  // o log local só dá para reler aberto nesta página ou com o acesso guardado (Chrome/Edge)
  const logs = await reopenableLogs();
  return index
    .map((e) => ({ ...e, logExists: e.logPath.startsWith('wcl:') || logs.has(e.logPath) }))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || (b.raidStartMs ?? b.savedAt) - (a.raidStartMs ?? a.savedAt));
}

export async function historyLoad(id: string): Promise<LogReport> {
  const r = await idbGet<LogReport>(reportKey(id));
  if (!r) throw messagesOf(webMsg).notInHistory;
  return r;
}

export async function historySetPinned(id: string, pinned: boolean) {
  await saveIndex((await loadIndex()).map((e) => (e.id === id ? { ...e, pinned } : e)));
}

export async function historyDelete(id: string) {
  await saveIndex(await remove(await loadIndex(), id));
}

export async function historyDeleteUnpinned(): Promise<number> {
  let index = await loadIndex();
  const ids = index.filter((e) => !e.pinned).map((e) => e.id);
  for (const id of ids) index = await remove(index, id);
  await saveIndex(index);
  return ids.length;
}

/** Versão enxuta para a Evolução (sem recap, eventos, posições): o mesmo corte do app. */
export function compact(report: LogReport): LogReport {
  const strip = <T extends object>(o: T, keys: readonly string[]): T => {
    const out: Record<string, unknown> = {};
    const src = o as Record<string, unknown>;
    for (const k of Object.keys(src)) {
      let drop = false;
      for (let i = 0; i < keys.length; i++) {
        if (keys[i] === k) {
          drop = true;
          break;
        }
      }
      if (!drop) out[k] = src[k];
    }
    return out as T;
  };
  return {
    ...report,
    pulls: report.pulls.map((p) => {
      const out = strip(p, ['raidSeries', 'enemyHits', 'tracks']);
      if (Array.isArray(p.deaths)) {
        out.deaths = p.deaths.map((d) => strip(d, ['recap', 'debuffs', 'mechanicDamage', 'positions']));
      }
      if (Array.isArray(p.mechanics)) {
        out.mechanics = p.mechanics.map((m) => strip(m, ['events', 'snapshots']));
      }
      if (Array.isArray(p.players)) {
        out.players = p.players.map((pl) => {
          const pOut = strip(pl, ['takenByAbility', 'interruptLog', 'casts', 'damageBySpell', 'healingBySpell', 'setup', 'cdHeals', 'damageByTarget', 'bursts']);
          const rot = pl.rotation as unknown as Record<string, unknown> | undefined;
          if (rot) {
            const rOut: Record<string, unknown> = {};
            for (const k of Object.keys(rot)) {
              if (ROTATION_KEEP.has(k)) rOut[k] = rot[k];
            }
            if (Array.isArray(rOut.findings)) {
              rOut.findings = rOut.findings.map((f) => (f && typeof f === 'object' ? strip(f, ['tip', 'detail']) : f));
            }
            pOut.rotation = rOut as unknown as typeof pl.rotation;
          }
          return pOut;
        });
      }
      return out;
    }),
  };
}

export async function historyTrends() {
  const index = (await loadIndex()).sort((a, b) => (a.raidStartMs ?? a.savedAt) - (b.raidStartMs ?? b.savedAt));
  const out: { id: string; title: string; raidStartMs: number | null; report: LogReport }[] = [];
  for (const e of index) {
    let report = await idbGet<LogReport>(compactKey(e.id));
    if (!report) {
      const full = await idbGet<LogReport>(reportKey(e.id));
      if (!full) continue;
      report = compact(full);
      await idbSet(compactKey(e.id), report);
      await idbDel(oldCompactKey(e.id));
    }
    out.push({ id: e.id, title: e.title, raidStartMs: e.raidStartMs, report });
  }
  return out;
}
