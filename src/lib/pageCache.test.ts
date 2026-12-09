import { beforeEach, describe, expect, it } from 'vitest';
import { cacheClear, cacheGet, cacheLoad, historyKey, keep } from './pageCache';
import type { HistoryEntry } from './api';

beforeEach(() => cacheClear());

describe('cache das telas (Evolução e Tier)', () => {
  it('carrega uma vez por chave; voltar para a tela não carrega de novo', async () => {
    let calls = 0;
    const load = async () => ++calls;
    expect(await cacheLoad('a', load)).toBe(1);
    expect(await cacheLoad('a', load)).toBe(1);
    expect(cacheGet('a')).toBe(1);
    expect(await cacheLoad('b', load)).toBe(2);
  });

  it('duas telas pedindo ao mesmo tempo dividem a mesma leitura', async () => {
    let calls = 0;
    const load = () => new Promise<number>((r) => setTimeout(() => r(++calls), 5));
    const [x, y] = await Promise.all([cacheLoad('n', load), cacheLoad('n', load)]);
    expect([x, y, calls]).toEqual([1, 1, 1]);
  });

  it('o Atualizar (force) carrega de novo e troca o guardado', async () => {
    let calls = 0;
    const load = async () => ++calls;
    await cacheLoad('a', load);
    expect(await cacheLoad('a', load, true)).toBe(2);
    expect(cacheGet('a')).toBe(2);
  });

  it('erro não fica guardado: a próxima vez tenta de novo', async () => {
    let fail = true;
    const load = async () => {
      if (fail) throw new Error('rede');
      return 'ok';
    };
    await expect(cacheLoad('a', load)).rejects.toThrow('rede');
    expect(cacheGet('a')).toBeUndefined();
    fail = false;
    expect(await cacheLoad('a', load)).toBe('ok');
  });

  it('keep: com as mesmas entradas, devolve a conta já feita', () => {
    const nights = [{ id: 'x' }];
    let runs = 0;
    const a = keep('t', [nights, 'guild'], () => ({ runs: ++runs }));
    const b = keep('t', [nights, 'guild'], () => ({ runs: ++runs }));
    expect(b).toBe(a);
    keep('t', [[...nights], 'guild'], () => ({ runs: ++runs }));
    expect(runs).toBe(2);
  });

  it('a chave do histórico muda com noite nova, reanálise ou noite apagada', () => {
    const e = (id: string, savedAt: number) => ({ id, savedAt }) as HistoryEntry;
    const base = historyKey([e('a', 10), e('b', 20)]);
    expect(historyKey([e('a', 10), e('b', 20)])).toBe(base);
    expect(historyKey([e('a', 10), e('b', 20), e('c', 30)])).not.toBe(base);
    expect(historyKey([e('a', 10), e('b', 25)])).not.toBe(base);
    expect(historyKey([e('a', 10)])).not.toBe(base);
  });
});
