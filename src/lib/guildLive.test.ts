import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { publishLive, resolveLive, setLiveDeps, useGuildLive } from './guildLive';
import { GuildError, type GuildInfo, type PublishOptions } from './guild';
import type { HistoryEntry } from './api';
import type { LogReport } from '../types';

const entry = { id: 'n1', logPath: 'C:/Logs/WoWCombatLog-1.txt', raidStartMs: 1 } as HistoryEntry;
const report = { file: 'C:/Logs/WoWCombatLog-1.txt', pulls: [] } as unknown as LogReport;
const guild = { id: 7 } as GuildInfo;

beforeEach(() => {
  const m = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => m.set(k, v), removeItem: (k: string) => m.delete(k) });
});
afterEach(() => {
  setLiveDeps(null);
  vi.unstubAllGlobals();
});

describe('envio sozinho para a guilda no ao vivo', () => {
  it('pulls seguidos viram um envio, e o seguinte manda só o replay novo', async () => {
    const calls: (string[] | undefined)[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let n = 0;
    setLiveDeps({
      list: async () => [entry],
      guild: async () => guild,
      publish: vi.fn(async (_e, _g, _s, opts: PublishOptions = {}) => {
        calls.push(opts.published);
        n++;
        if (n === 1) await gate;
        return { key: 'k', failedReplays: 0, onSite: [...(opts.published ?? []), `p${n}`] };
      }),
    });
    const first = publishLive(report);
    void publishLive(report);
    void publishLive(report);
    release();
    await first;
    expect(calls).toEqual([undefined, ['p1']]);
  });

  it('conflito para o envio até a escolha; substituir volta a enviar', async () => {
    const publish = vi.fn(async () => {
      throw new GuildError('conflict', 'x', { conflict: { night: 'outra', by: 'Fulano' } });
    });
    setLiveDeps({ list: async () => [entry], guild: async () => guild, publish });
    await publishLive(report);
    expect(publish).toHaveBeenCalledTimes(1);
    await publishLive(report);
    expect(publish).toHaveBeenCalledTimes(1);
    resolveLive('n1', { replaced: ['p1'] });
    publish.mockResolvedValueOnce({ key: 'k', failedReplays: 0, onSite: ['p1', 'p2'] } as never);
    await publishLive(report);
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it('deixar a versão da outra pessoa desliga a noite; desligado nas configurações não envia', async () => {
    const publish = vi.fn(async () => ({ key: 'k', failedReplays: 0, onSite: [] }));
    setLiveDeps({ list: async () => [entry], guild: async () => guild, publish });
    resolveLive('n1', 'kept');
    await publishLive(report);
    expect(publish).not.toHaveBeenCalled();
    setLiveDeps({ list: async () => [entry], guild: async () => guild, publish });
    localStorage.setItem('wipe-cause:guild-auto-live', '0');
    await publishLive(report);
    expect(publish).not.toHaveBeenCalled();
  });

  it('sem a guilda (sem login) não faz nada', async () => {
    const publish = vi.fn();
    setLiveDeps({ list: async () => [entry], guild: async () => null, publish });
    await publishLive(report);
    expect(publish).not.toHaveBeenCalled();
    expect(useGuildLive).toBeTypeOf('function');
  });
});
