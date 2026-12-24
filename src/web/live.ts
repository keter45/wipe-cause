// Ao vivo no site: o mesmo contrato do app (`live_start`, `live_stop`, `live_status` e os eventos
// `live-status` e `live-report`), com o log da pasta escolhida (folder.ts). Como o `live.rs`: lê só
// o que o WoW acrescentou desde a última olhada e, no ENCOUNTER_END, reanalisa o log inteiro, para
// o resultado ser igual ao da análise normal. Vale com a aba aberta: escondida, o navegador espaça
// as olhadas, e ao voltar a leitura alcança o que faltou.

import type { LiveStatus } from '../lib/api';
import type { LogReport } from '../types';
import { messagesOf } from '../i18n';
import { webMsg } from './web.i18n';
import { emit } from './events';
import { folderFile, newestLiveLog } from './folder';

/** Intervalo entre as olhadas no arquivo (design: 3 s). */
export const POLL_MS = 3000;
/** O WoW grava em blocos: espera o fim do pull chegar ao arquivo. */
export const SETTLE_MS = 2000;

const STOPPED: LiveStatus = { active: false, state: 'stopped', file: null, encounter: null, analyzed: 0, message: null };

export type LiveEvent = { kind: 'start'; name: string } | { kind: 'end' };

/**
 * Inícios e fins de encontro nas linhas completas de `text`; a linha incompleta do fim volta em
 * `carry` para juntar com a próxima leitura.
 */
export function scanLines(text: string): { events: LiveEvent[]; carry: string } {
  const end = text.lastIndexOf('\n');
  if (end < 0) return { events: [], carry: text };
  const events: LiveEvent[] = [];
  for (const line of text.slice(0, end).split('\n')) {
    // o evento vem logo depois do timestamp: não precisa olhar a linha toda
    const at = line.slice(0, 64).indexOf('ENCOUNTER_');
    if (at < 0) continue;
    const rest = line.slice(at);
    if (rest.startsWith('ENCOUNTER_END')) events.push({ kind: 'end' });
    else if (rest.startsWith('ENCOUNTER_START')) events.push({ kind: 'start', name: (rest.split(',')[2] ?? '').replace(/^"|"$/g, '') });
  }
  return { events, carry: text.slice(end + 1) };
}

/** O que o ao vivo usa de fora (trocado nos testes). */
export interface LiveDeps {
  newest: () => Promise<File | null>;
  file: (name: string) => Promise<File | null>;
  analyze: (name: string, deathCutoff: number) => Promise<LogReport>;
  sleep: (ms: number) => Promise<void>;
}

const defaults = (analyze: LiveDeps['analyze']): LiveDeps => ({
  newest: newestLiveLog,
  file: folderFile,
  analyze,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
});

interface Session {
  deps: LiveDeps;
  cutoff: number;
  name: string;
  modified: number;
  offset: number;
  carry: string;
  decoder: TextDecoder;
  timer: ReturnType<typeof setInterval> | null;
  busy: boolean;
  stopped: boolean;
  status: LiveStatus;
}

let session: Session | null = null;

function set(s: Session, change: Partial<LiveStatus>) {
  s.status = { ...s.status, ...change };
  if (!s.stopped) emit('live-status', s.status);
}

/** Análise completa do log (salva no histórico, como no app) e o relatório para a tela. */
async function analyze(s: Session, afterPull: boolean) {
  set(s, { state: 'analyzing' });
  try {
    const report = await s.deps.analyze(s.name, s.cutoff);
    if (s.stopped) return;
    emit('live-report', report);
    set(s, { state: 'watching', encounter: null, message: null, analyzed: s.status.analyzed + (afterPull ? 1 : 0) });
  } catch (e) {
    set(s, { state: 'error', message: e instanceof Error ? e.message : String(e) });
  }
}

const restart = (s: Session, size: number) => {
  s.offset = size;
  s.carry = '';
  s.decoder = new TextDecoder();
};

/** Lê até o fim de `file` (como ele está agora) e devolve os encontros das linhas completas. */
async function readNew(s: Session, file: File): Promise<LiveEvent[]> {
  const bytes = await file.slice(s.offset, file.size).arrayBuffer();
  const scanned = scanLines(s.carry + s.decoder.decode(bytes, { stream: true }));
  s.offset = file.size;
  s.carry = scanned.carry;
  return scanned.events;
}

/** Uma olhada: troca para um log mais novo, lê o trecho novo e, no fim de um pull, reanalisa. */
export async function tick(s: Session = session!): Promise<void> {
  if (!s || s.busy || s.stopped) return;
  s.busy = true;
  try {
    // o WoW abre um arquivo novo ao religar o /combatlog ou relogar
    const newest = await s.deps.newest().catch(() => null);
    if (newest && newest.name !== s.name && newest.lastModified > s.modified) {
      s.name = newest.name;
      restart(s, 0);
      set(s, { file: s.name, encounter: null, state: 'watching' });
    }
    const file = newest?.name === s.name ? newest : await s.deps.file(s.name);
    if (!file) return set(s, { state: 'error', message: messagesOf(webMsg).liveLost(s.name) });
    s.modified = file.lastModified;
    if (file.size < s.offset) restart(s, 0); // arquivo recriado
    if (file.size === s.offset) return;
    for (const ev of await readNew(s, file)) {
      if (s.stopped) return;
      if (ev.kind === 'start') {
        set(s, { state: 'in_combat', encounter: ev.name, message: null });
        continue;
      }
      await s.deps.sleep(SETTLE_MS);
      if (s.stopped) return;
      // o que chegou na espera já entra nesta análise; o que chegar durante ela fica para a próxima
      // olhada (o `analyze_from` do live.rs)
      const settled = await s.deps.file(s.name).catch(() => null);
      if (settled && settled.size > s.offset) await readNew(s, settled).catch(() => []);
      if (s.stopped) return;
      await analyze(s, true);
      return;
    }
  } finally {
    s.busy = false;
  }
}

/** Começa a acompanhar `path` ou, sem ele, o log mais novo da pasta. */
export async function liveStart(path: string | null, deathCutoff: number, analyzeLog: LiveDeps['analyze'], deps?: Partial<LiveDeps>): Promise<LiveStatus> {
  liveStop();
  const d = { ...defaults(analyzeLog), ...deps };
  const file = path ? await d.file(path) : await d.newest();
  if (!file) throw messagesOf(webMsg).noLiveLog;
  const s: Session = {
    deps: d,
    cutoff: deathCutoff,
    name: file.name,
    modified: file.lastModified,
    offset: file.size,
    carry: '',
    decoder: new TextDecoder(),
    timer: null,
    busy: false,
    stopped: false,
    status: { active: true, state: 'watching', file: file.name, encounter: null, analyzed: 0, message: null },
  };
  session = s;
  // a raid pode já estar em andamento: mostra o que já aconteceu (como o app), sem travar o início
  void (async () => {
    s.busy = true;
    try {
      await analyze(s, false);
    } finally {
      s.busy = false;
    }
  })();
  s.timer = setInterval(() => void tick(s), POLL_MS);
  return s.status;
}

export function liveStop() {
  const s = session;
  if (!s) return;
  session = null;
  if (s.timer) clearInterval(s.timer);
  s.stopped = true;
  s.status = STOPPED;
  emit('live-status', STOPPED);
}

export const liveStatus = (): LiveStatus => session?.status ?? STOPPED;

/** Só para os testes: a sessão em andamento. */
export const currentSession = () => session;
