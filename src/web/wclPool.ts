// Ordem dos downloads de uma noite do Warcraft Logs: `WORKERS` consultas sempre em andamento, de fight
// em fight, enquanto o núcleo recebe os fights inteiros e na ordem. Sem rede nem disco aqui (vêm em
// `PoolDeps`). O mesmo que src-tauri/src/wcl_pool.rs.

/** Consultas ao mesmo tempo: a API atende umas 4 por token. */
export const WORKERS = 4;
/** Páginas (10 mil eventos cada) baixadas e ainda não analisadas: pouco mais que o fight mais longo. */
export const MAX_PAGES = 40;
/** Os fights depois do próximo só baixam enquanto esperam menos páginas que isto: cada uma ocupa muita memória. */
export const LATER_PAGES = 12;

export interface PoolFight {
  /** início de cada fatia, em ordem */
  starts: number[];
  /** já está guardado: quantas páginas deve ocupar (0 = baixar) */
  stored: number;
}

export interface PoolDeps<T> {
  /** o fight guardado; `null` = não deu, baixa */
  load: (fight: number) => Promise<T | null>;
  fetch: (fight: number, slice: number, from: number) => Promise<{ page: T; next: number | null }>;
  /** chegou uma página do fight */
  onPage?: (fight: number) => void;
  /** o próximo fight, inteiro e em ordem */
  ready: (fight: number, pages: T[], stored: boolean) => Promise<void>;
  /** houve um erro: este fight já tinha baixado inteiro, mas não vai ser analisado */
  unused?: (fight: number, pages: T[]) => Promise<void>;
}

/** No máximo `max` de cada vez, por ordem de chegada. */
export function queue(max: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async <R>(run: () => Promise<R>): Promise<R> => {
    if (running < max) running++;
    else await new Promise<void>((go) => waiting.push(go));
    try {
      return await run();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
}

/** No primeiro erro nenhuma consulta nova sai, e é ele que volta. */
export async function runPool<T>(fights: PoolFight[], deps: PoolDeps<T>): Promise<void> {
  const tasks = fights.flatMap<{ fight: number; slice: number | null }>((f, fight) => (f.stored ? [{ fight, slice: null }] : f.starts.map((_, slice) => ({ fight, slice }))));
  const parts: T[][][] = fights.map((f) => f.starts.map(() => []));
  const left = fights.map((f) => (f.stored ? 1 : f.starts.length));
  const pages = fights.map(() => 0);
  const fromDisk = fights.map(() => false);
  let nextTask = 0;
  /** fight que o núcleo espera: baixa sempre, mesmo além de `MAX_PAGES` */
  let head = 0;
  let held = 0;
  let failure: { error: unknown } | null = null;
  let stop = false;

  let waiting: (() => void)[] = [];
  const limit = (fight: number) => (fight > head + 1 ? LATER_PAGES : MAX_PAGES);
  const change = () => new Promise<void>((r) => waiting.push(r));
  const changed = () => {
    const woken = waiting;
    waiting = [];
    for (const w of woken) w();
  };
  const hold = (fight: number, n: number) => {
    held += n;
    pages[fight] += n;
  };

  const work = async (fight: number, slice: number | null) => {
    let slices = slice == null ? fights[fight].starts.map((_, i) => i) : [slice];
    if (slice == null) {
      const all = await deps.load(fight);
      if (all != null) {
        parts[fight] = [[all]];
        fromDisk[fight] = true;
        slices = [];
      }
    }
    for (const s of slices) {
      let from: number | null = fights[fight].starts[s];
      while (from != null) {
        while (!stop && fight > head && held >= limit(fight)) await change();
        if (stop) return;
        const r: { page: T; next: number | null } = await deps.fetch(fight, s, from);
        from = r.next;
        parts[fight][s].push(r.page);
        hold(fight, 1);
        if (!stop) deps.onPage?.(fight);
      }
    }
    left[fight]--;
    changed();
  };

  const worker = async () => {
    for (;;) {
      const task = tasks[nextTask];
      if (stop || !task) return;
      const n = task.slice == null ? fights[task.fight].stored : 0;
      if (task.fight > head && held + n >= limit(task.fight)) {
        await change();
        continue;
      }
      nextTask++;
      hold(task.fight, n);
      await work(task.fight, task.slice);
    }
  };
  const fail = (error: unknown) => {
    failure ??= { error };
    stop = true;
    changed();
  };
  for (let i = 0; i < Math.min(WORKERS, tasks.length); i++) void worker().catch(fail);

  try {
    while (head < fights.length) {
      if (failure) throw (failure as { error: unknown }).error;
      if (left[head] > 0) {
        await change();
        continue;
      }
      const fight = head++;
      const whole = parts[fight].flat();
      parts[fight] = [];
      changed();
      await deps.ready(fight, whole, fromDisk[fight]);
      held -= pages[fight];
      changed();
    }
  } catch (e) {
    stop = true;
    changed();
    // o que já desceu inteiro ainda serve para o cache: tentar de novo não gasta os pontos outra vez
    for (let fight = head; fight < fights.length; fight++) if (left[fight] === 0 && !fromDisk[fight]) await deps.unused?.(fight, parts[fight].flat());
    throw e;
  }
}
