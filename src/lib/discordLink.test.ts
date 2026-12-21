import { afterEach, describe, expect, it, vi } from 'vitest';
import { nightAt, sameView, setGuildLinkLoader, viewLink, withGuildLink, type GuildLinkInfo } from './discordLink';
import { parseRoute } from './viewRoute';
import { countForm } from '../i18n';

const H = 3_600_000;
const T = 1_796_000_000_000;
const info: GuildLinkInfo = {
  url: 'https://site/?g=1#k=ab_c-1',
  nights: [
    { id: 'ontem', raidStartMs: T - 24 * H, publishedAt: 1 },
    { id: 'hoje', raidStartMs: T, publishedAt: 2 },
  ],
};
/** O que o site lê do `#` do link, depois de tirar a chave. */
const opened = (url: string) => {
  const q = new URLSearchParams(new URL(url).hash.slice(1));
  expect(q.get('k')).toBe('ab_c-1');
  q.delete('k');
  return parseRoute(`#${q}`, true);
};

afterEach(() => {
  setGuildLinkLoader(null);
  vi.useRealTimers();
});

describe('link da guilda no Discord', () => {
  it('abre a tela da mensagem', () => {
    expect(opened(viewLink(info, { kind: 'pull', at: T + H }).url)).toEqual({ page: 'home', night: 'hoje', pull: T + H });
    expect(opened(viewLink(info, { kind: 'boss', at: T + H, boss: "Ula'tek · Mythic" }).url)).toEqual({ page: 'analysis', night: 'hoje', boss: "Ula'tek · Mythic" });
    expect(opened(viewLink(info, { kind: 'night', at: T }).url)).toEqual({ page: 'analysis', night: 'hoje' });
    expect(opened(viewLink(info, { kind: 'trends' }).url)).toEqual({ page: 'trends' });
    expect(opened(viewLink(info, { kind: 'tier' }).url)).toEqual({ page: 'tier' });
  });

  it('noite que não está no site: o link geral, que abre a última raide', () => {
    expect(viewLink(info, { kind: 'pull', at: T - 60 * H })).toEqual({ url: info.url, kind: 'guild' });
    expect(nightAt(info.nights, T + 20 * H)).toBeNull();
    expect(nightAt(info.nights, T - 20 * H)?.id).toBe('ontem');
  });

  it('vai na primeira linha, antes do texto que já havia, e não mexe no cartão', async () => {
    setGuildLinkLoader(async () => info);
    const embeds = [{ title: 'Wipe 3' }];
    const out = await withGuildLink({ embeds, content: 'oi' }, { kind: 'pull', at: T });
    expect(out.content).toBe(`👁️ **[Abrir este pull no site da guilda](<https://site/?g=1#k=ab_c-1&night=hoje&pull=${T}>)**\noi`);
    expect(out.embeds).toBe(embeds);
  });

  it('a mesma tela em várias imagens: o link vai só na primeira', async () => {
    setGuildLinkLoader(async () => info);
    const boss = { kind: 'boss', at: T, boss: 'A' } as const;
    expect(sameView(boss, { ...boss })).toBe(true);
    expect(sameView(boss, { ...boss, boss: 'B' })).toBe(false);
    expect(sameView(undefined, undefined)).toBe(false);
    expect(await withGuildLink({ embeds: [] }, null)).toEqual({ embeds: [] });
  });

  it('sem guilda, sem login ou site lento: a mensagem vai sem o link', async () => {
    setGuildLinkLoader(async () => null);
    expect(await withGuildLink({ content: 'oi' })).toEqual({ content: 'oi' });
    setGuildLinkLoader(() => Promise.reject(new Error('sem login')));
    expect(await withGuildLink({ content: 'oi' })).toEqual({ content: 'oi' });
    vi.useFakeTimers();
    setGuildLinkLoader(() => new Promise(() => {}));
    const slow = withGuildLink({ content: 'oi' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await slow).toEqual({ content: 'oi' });
  });

  it('várias mensagens seguidas perguntam ao site uma vez; se ele cair, vale o último link', async () => {
    vi.useFakeTimers();
    const load = vi.fn(async () => info);
    setGuildLinkLoader(load);
    await withGuildLink({});
    await withGuildLink({});
    expect(load).toHaveBeenCalledTimes(1);
    load.mockRejectedValue(new Error('fora do ar'));
    vi.advanceTimersByTime(61_000);
    expect((await withGuildLink({})).content).toContain(info.url);
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe('countForm', () => {
  it('escolhe a forma pelo número', () => {
    expect(countForm('1 detonação(ões) de orb roxo (Venom Rupture em massa)')).toBe('1 detonação de orb roxo (Venom Rupture em massa)');
    expect(countForm('3 colisão(ões) de fantasmas')).toBe('3 colisões de fantasmas');
    expect(countForm('2 Helical Toxins touch(es) with the wrong sum')).toBe('2 Helical Toxins touches with the wrong sum');
    expect(countForm('Corpses rose 1 time(s) (Vessel of Awakening)')).toBe('Corpses rose 1 time (Vessel of Awakening)');
    expect(countForm('sem número(s)')).toBe('sem número(s)');
  });
});
