import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * IndexedDB mínimo: o `put` de um valor grande demais aborta a transação sem disparar nada no
 * pedido, como o Chrome faz acima de ~133 MB.
 */
function fakeIndexedDb(tooBig: number) {
  const data = new Map<string, unknown>();
  const db = {
    transaction: () => {
      const t: Record<string, unknown> = { error: null };
      t.objectStore = () => ({
        put: (value: unknown, key: string) => {
          const req: Record<string, unknown> = {};
          queueMicrotask(() => {
            if (typeof value === 'string' && value.length > tooBig) {
              t.error = new Error('The serialized keys and/or value are too large');
              (t.onabort as () => void)?.();
            } else {
              data.set(key, value);
              (req.onsuccess as () => void)?.();
            }
          });
          return req;
        },
        get: (key: string) => {
          const req: Record<string, unknown> = {};
          queueMicrotask(() => {
            req.result = data.get(key);
            (req.onsuccess as () => void)?.();
          });
          return req;
        },
      });
      return t;
    },
  };
  return {
    open: () => {
      const req: Record<string, unknown> = { result: db };
      queueMicrotask(() => (req.onsuccess as () => void)?.());
      return req;
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('IndexedDB do site', () => {
  it('valor grande demais falha em vez de deixar a análise parada em 100%', async () => {
    vi.stubGlobal('indexedDB', fakeIndexedDb(10));
    const { idbGet, idbSet } = await import('./store');
    await idbSet('pequeno', 'abc');
    expect(await idbGet('pequeno')).toBe('abc');
    await expect(idbSet('grande', 'x'.repeat(11))).rejects.toThrow('too large');
  });
});
