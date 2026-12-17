// Armazenamento do site: IndexedDB para o que é grande (análises, eventos do Warcraft Logs,
// cache da API) e localStorage para configurações pequenas. Fica tudo no navegador de quem usa.

const DB = 'wipe-cause';
const STORE = 'kv';

let opened: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  opened ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      opened = null;
      reject(req.error);
    };
  });
  return opened;
}

/**
 * Uma operação numa transação. Também ouve a transação: um valor grande demais (o Chrome recusa
 * acima de ~133 MB, como os eventos de um fight longo do WCL) aborta a transação sem nada no
 * pedido, e a Promise ficaria parada para sempre (a análise parava em "100%").
 */
async function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    const fail = () => reject(t.error ?? new Error('IndexedDB transaction aborted'));
    t.onabort = fail;
    t.onerror = fail;
    const req = run(t.objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export const idbGet = <T>(key: string) => tx<T | undefined>('readonly', (s) => s.get(key) as IDBRequest<T | undefined>);
export const idbSet = (key: string, value: unknown) => tx('readwrite', (s) => s.put(value, key)).then(() => {});
export const idbDel = (key: string) => tx('readwrite', (s) => s.delete(key)).then(() => {});
/** Chaves que começam com `prefix`. */
export const idbKeys = (prefix: string) => tx('readonly', (s) => s.getAllKeys(IDBKeyRange.bound(prefix, `${prefix}￿`))).then((k) => k.map(String));
/** Apaga tudo que começa com `prefix`. */
export const idbDelPrefix = (prefix: string) => tx('readwrite', (s) => s.delete(IDBKeyRange.bound(prefix, `${prefix}￿`))).then(() => {});

import { inViewer } from '../lib/backend';
import { realLocalStorage } from '../lib/viewerStorage';

const LS = 'wipe-cause:web:';

/** No link "Só para ver", o localStorage global é trocado por um em memória: credenciais usam o real. */
const ls = () => (inViewer ? realLocalStorage : null) ?? (typeof localStorage !== 'undefined' ? localStorage : null);

export function lsGet<T>(key: string): T | null {
  try {
    const v = ls()?.getItem(LS + key);
    return v == null ? null : (JSON.parse(v) as T);
  } catch {
    return null;
  }
}

export function lsSet(key: string, value: unknown) {
  try {
    if (value == null) ls()?.removeItem(LS + key);
    else ls()?.setItem(LS + key, JSON.stringify(value));
  } catch {
    /* sem storage: vale só nesta sessão */
  }
}
