import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = new Map<string, unknown>();
vi.mock('./store', () => ({
  idbGet: async (k: string) => db.get(k),
  idbSet: async (k: string, v: unknown) => void db.set(k, v),
  idbDel: async (k: string) => void db.delete(k),
  idbKeys: async (p: string) => [...db.keys()].filter((k) => k.startsWith(p)),
}));

const { reopenFile, reopenableLogs, forgetFile } = await import('./files');

/** Handle de mentira: `state` = permissão atual; `ask` = resposta ao pedido (ou erro sem clique). */
function handle(file: File, state: PermissionState, ask: PermissionState | 'no-click' = 'granted') {
  return {
    kind: 'file',
    getFile: async () => file,
    queryPermission: async () => state,
    requestPermission: async () => {
      if (ask === 'no-click') throw new DOMException('User activation is required', 'SecurityError');
      return ask;
    },
  };
}

const log = (name: string, size: number) => new File(['x'.repeat(size)], name);

describe('reabrir o log depois de recarregar (site)', () => {
  beforeEach(() => db.clear());

  it('sem acesso guardado: pede para abrir de novo', async () => {
    expect(await reopenFile('a.txt')).toBeNull();
  });

  it('com a permissão já dada, relê o arquivo e lista o log como relível', async () => {
    db.set('log-handle:b.txt', { handle: handle(log('b.txt', 10), 'granted'), size: 10 });
    expect((await reopenFile('b.txt'))?.size).toBe(10);
    expect((await reopenableLogs()).has('b.txt')).toBe(true);
  });

  it('log que cresceu (o WoW ainda escrevendo) vale; menor é outro arquivo', async () => {
    db.set('log-handle:c.txt', { handle: handle(log('c.txt', 20), 'granted'), size: 10 });
    expect((await reopenFile('c.txt'))?.size).toBe(20);
    db.set('log-handle:d.txt', { handle: handle(log('d.txt', 5), 'granted'), size: 10 });
    expect(await reopenFile('d.txt')).toBeNull();
  });

  it('sem clique recente o navegador não pergunta: avisa para clicar em Tentar de novo', async () => {
    db.set('log-handle:e.txt', { handle: handle(log('e.txt', 1), 'prompt', 'no-click'), size: 1 });
    await expect(reopenFile('e.txt')).rejects.toMatch(/e\.txt/);
  });

  it('permissão negada: abrir de novo', async () => {
    db.set('log-handle:f.txt', { handle: handle(log('f.txt', 1), 'prompt', 'denied'), size: 1 });
    expect(await reopenFile('f.txt')).toBeNull();
  });

  it('esquecer tira o log da lista', async () => {
    db.set('log-handle:g.txt', { handle: handle(log('g.txt', 1), 'granted'), size: 1 });
    await forgetFile('g.txt');
    expect((await reopenableLogs()).has('g.txt')).toBe(false);
  });
});
