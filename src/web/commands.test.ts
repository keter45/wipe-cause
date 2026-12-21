import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LogReport } from '../types';

const saveAnalysis = vi.fn();
vi.mock('./history', () => ({ saveAnalysis: (...a: unknown[]) => saveAnalysis(...a) }));
vi.mock('./engine', () => ({ call: async () => JSON.stringify({ report: { file: 'a.txt', pulls: [] }, summary: { raid: true } }), setEngineEnglish: () => {} }));
vi.mock('./files', () => ({ reopenFile: async () => new File(['x'], 'a.txt') }));
vi.mock('./store', () => ({ idbKeys: async () => [], idbGet: async () => undefined, idbSet: async () => {}, idbDel: async () => {} }));

const { webInvoke } = await import('./commands');
const analyze = () => webInvoke<LogReport>('analyze_log', { path: 'a.txt', deathCutoff: 4 });

describe('análise que não entrou no histórico', () => {
  beforeEach(() => void saveAnalysis.mockReset());

  it('volta para a tela com o motivo, em vez de sumir calada', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    saveAnalysis.mockRejectedValue(new Error('QuotaExceededError'));
    expect((await analyze()).saveError).toContain('QuotaExceededError');
  });

  it('salva: sem aviso', async () => {
    saveAnalysis.mockResolvedValue(undefined);
    expect(await analyze()).not.toHaveProperty('saveError');
  });
});
