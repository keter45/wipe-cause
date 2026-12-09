import { useEffect, useMemo, useRef, useState } from 'react';
import { historyTrends, type HistoryEntry } from './api';
import type { NightInput } from './trends';

/**
 * Cache das telas que montam tudo ao abrir (Evolução e Tier): o que foi lido ou baixado fica na
 * memória enquanto o app (ou a aba) está aberto. Voltar para a tela mostra o mesmo resultado na
 * hora; só relê quando a chave muda (uma análise nova muda o histórico) ou quando a pessoa pede
 * (o botão Atualizar, que passa `force`).
 */
const store = new Map<string, { value: unknown }>();
const pending = new Map<string, Promise<unknown>>();

/** O valor guardado, sem carregar (para a tela abrir já pronta). */
export function cacheGet<T>(key: string): T | undefined {
  return store.get(key)?.value as T | undefined;
}

/** Carrega uma vez por chave; com `force`, carrega de novo. Erro não fica guardado. */
export function cacheLoad<T>(key: string, load: () => Promise<T>, force = false): Promise<T> {
  if (!force) {
    if (store.has(key)) return Promise.resolve(store.get(key)!.value as T);
    const p = pending.get(key);
    if (p) return p as Promise<T>;
  }
  const p = load()
    .then((value) => {
      store.set(key, { value });
      return value;
    })
    .finally(() => {
      if (pending.get(key) === p) pending.delete(key);
    });
  pending.set(key, p);
  return p;
}

/** Só para os testes. */
export function cacheClear() {
  store.clear();
  pending.clear();
  slots.clear();
  sticky.clear();
}

export type Loadable<T> = { state: 'loading' | 'ready' | 'error'; data: T | null; error: string | null };

/**
 * `cacheLoad` numa tela: abre com o valor guardado (sem "carregando"); `key` null = nada a
 * carregar. `refresh` é o contador do botão Atualizar: quando sobe, carrega de novo.
 */
export function useCached<T>(key: string | null, load: () => Promise<T>, refresh = 0): Loadable<T> {
  const ready = (data: T | null): Loadable<T> => ({ state: 'ready', data, error: null });
  const [state, setState] = useState<Loadable<T>>(() => {
    if (key == null) return ready(null);
    const hit = store.get(key);
    return hit ? ready(hit.value as T) : { state: 'loading', data: null, error: null };
  });
  const forced = useRef(refresh);
  useEffect(() => {
    if (key == null) return setState(ready(null));
    const force = refresh !== forced.current;
    forced.current = refresh;
    const hit = store.get(key);
    if (hit && !force) return setState(ready(hit.value as T));
    let alive = true;
    // enquanto carrega, a tela continua com o que tinha (sem piscar "carregando" a cada análise nova)
    setState((s) => ({ state: 'loading', data: s.data, error: null }));
    cacheLoad(key, load, force)
      .then((data) => alive && setState(ready(data)))
      .catch((e) => alive && setState({ state: 'error', data: null, error: String(e) }));
    return () => {
      alive = false;
    };
    // a função de carregar muda a cada render; o que importa é a chave
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, refresh]);
  return state;
}

/**
 * `useMemo` que sobrevive à tela fechar: com as mesmas entradas (os mesmos objetos do cache), volta
 * o resultado já calculado em vez de refazer a conta.
 */
const slots = new Map<string, { deps: readonly unknown[]; value: unknown }>();
export function keep<T>(tag: string, deps: readonly unknown[], compute: () => T): T {
  const s = slots.get(tag);
  if (s && s.deps.length === deps.length && s.deps.every((d, i) => Object.is(d, deps[i]))) return s.value as T;
  const value = compute();
  slots.set(tag, { deps, value });
  return value;
}
export function useKept<T>(tag: string, deps: readonly unknown[], compute: () => T): T {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => keep(tag, deps, compute), deps);
}

/** Estado da tela que fica como a pessoa deixou (o boss escolhido, por exemplo). */
const sticky = new Map<string, unknown>();
export function useSticky<T>(tag: string, initial: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => (sticky.has(tag) ? (sticky.get(tag) as T) : initial));
  return [
    v,
    (next: T) => {
      sticky.set(tag, next);
      setV(next);
    },
  ];
}

/** Muda quando o histórico muda: noite nova, reanálise (savedAt) ou noite apagada. */
export const historyKey = (h: HistoryEntry[]) => `${h.length}:${Math.max(0, ...h.map((e) => e.savedAt ?? 0))}`;

/** As noites salvas com os pulls, para a Evolução e o Tier (a mesma leitura serve às duas). */
export const nightsKey = (h: HistoryEntry[]) => `nights:${historyKey(h)}`;
export const loadNights = (): Promise<NightInput[]> =>
  historyTrends().then((xs) => xs.map((x) => ({ id: x.id, title: x.title, raidStartMs: x.raidStartMs, pulls: x.report.pulls })));
