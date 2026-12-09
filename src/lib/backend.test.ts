// Para onde vai cada chamada ao backend. A v0.52.0 saiu com o app mandando tudo para o link de
// visualização (uma linha a mais no `invoke`): o histórico e as configurações pareciam apagados.

import { afterEach, describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({ tauri: [] as string[], viewer: [] as string[], guild: [] as string[] }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: async (cmd: string) => (calls.tauri.push(cmd), 'tauri') }));
vi.mock('./viewer', () => ({ viewerInvoke: async (cmd: string) => (calls.viewer.push(cmd), 'viewer') }));
vi.mock('./guildView', () => ({ guildViewInvoke: async (cmd: string) => (calls.guild.push(cmd), 'guild') }));

const g = globalThis as unknown as { window?: unknown };

afterEach(() => {
  vi.resetModules();
  calls.tauri.length = 0;
  calls.viewer.length = 0;
  calls.guild.length = 0;
  vi.unstubAllEnvs();
  delete g.window;
});

describe('invoke', () => {
  it('no app (Tauri), vai para o backend do app, não para o link de visualização', async () => {
    g.window = { __TAURI_INTERNALS__: {}, location: { search: '' } };
    const b = await import('./backend');
    expect(b.inDesktop).toBe(true);
    expect(b.inViewer).toBe(false);
    await expect(b.invoke('history_list')).resolves.toBe('tauri');
    expect(calls.tauri).toEqual(['history_list']);
    expect(calls.viewer).toEqual([]);
  });

  it('no site com ?g=, vai para as noites da guilda, e é só para ver', async () => {
    vi.stubEnv('VITE_TARGET', 'web');
    g.window = { location: { search: '?g=1001', hash: '' } };
    const b = await import('./backend');
    expect(b.viewerGuild).toBe('1001');
    expect(b.inViewer).toBe(true);
    await expect(b.invoke('history_list')).resolves.toBe('guild');
    expect(calls.guild).toEqual(['history_list']);
    expect(calls.viewer).toEqual([]);
  });

  it('no app, ?g= não liga o modo da guilda', async () => {
    g.window = { __TAURI_INTERNALS__: {}, location: { search: '?g=1001' } };
    const b = await import('./backend');
    expect(b.viewerGuild).toBe(null);
    await expect(b.invoke('history_list')).resolves.toBe('tauri');
  });
});
