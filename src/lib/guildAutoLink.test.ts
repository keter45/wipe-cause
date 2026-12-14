import { describe, expect, it, vi } from 'vitest';
import { findActiveGuildLink, isBareWebEntry, orderedGuilds } from './guildAutoLink';
import { GuildError, type GuildInfo, type GuildSession, type GuildStatus } from './guild';

const guild = (id: number, name: string): GuildInfo => ({
  id,
  name,
  serverSlug: 'azralon',
  serverName: 'Azralon',
  region: 'US',
  rank: 'Member',
  admin: false,
});

const sessionWith = (guilds: GuildInfo[]): GuildSession => ({
  session: 'tok',
  expires: Date.now() + 3600_000,
  user: { id: 1, name: 'Test' },
  guilds,
});

const statusOf = (id: number, name: string, key: string | null, publishedAts: number[]): GuildStatus => ({
  guild: key ? { id, name, serverName: 'Azralon', region: 'US' } : null,
  key,
  admin: false,
  user: 1,
  used: 1000,
  quota: 1000000,
  nights: publishedAts.map((publishedAt, i) => ({
    id: `n${i}`,
    title: `Night ${i}`,
    logPath: `log-${i}.txt`,
    logExists: false,
    savedAt: publishedAt,
    raidStartMs: publishedAt,
    pulls: 10,
    kills: 1,
    bestHp: 12,
    encounterId: 1,
    deathCutoff: 4,
    size: 1000,
    pinned: false,
    publishedBy: 'Officer',
    publishedAt,
    publisherId: 2,
  })),
});

describe('guildAutoLink', () => {
  it('detecta entrada básica do site corretamente', () => {
    expect(isBareWebEntry('')).toBe(true);
    expect(isBareWebEntry('?utm_source=discord')).toBe(true);
    expect(isBareWebEntry('', true)).toBe(false);
    expect(isBareWebEntry('?g=123')).toBe(false);
    expect(isBareWebEntry('?v=abc')).toBe(false);
    expect(isBareWebEntry('?report=XYZ&fight=1')).toBe(false);
    expect(isBareWebEntry('?settings=guild')).toBe(false);
    expect(isBareWebEntry('?stay=1')).toBe(false);
    expect(isBareWebEntry('?viewer=1')).toBe(false);
    expect(isBareWebEntry('?demoTrends=1')).toBe(false);
  });

  it('limita e ordena guildas sem duplicatas', () => {
    const s = sessionWith([guild(1, 'A'), guild(2, 'B'), guild(3, 'C'), guild(4, 'D'), guild(5, 'E'), guild(6, 'F')]);
    const list = orderedGuilds(s);
    expect(list.map((g) => g.id)).toEqual([1, 2, 3, 4, 5]);
  });

  it('retorna o link ativo da primeira guilda com noites publicadas', async () => {
    const s = sessionWith([guild(10, 'EmptyGuild'), guild(20, 'Dynamic')]);
    const getStatus = vi.fn(async (id: number) =>
      id === 10 ? statusOf(10, 'EmptyGuild', null, []) : statusOf(20, 'Dynamic', 'abcKEY', [1000, 2500]),
    );
    const found = await findActiveGuildLink({
      getSession: async () => s,
      getStatus,
      makeLink: (id, key) => `https://wipe-cause.pages.dev/?g=${id}#k=${key}`,
    });
    expect(found).toEqual({
      guildId: 20,
      guildName: 'Dynamic',
      serverName: 'Azralon',
      key: 'abcKEY',
      url: 'https://wipe-cause.pages.dev/?g=20#k=abcKEY',
      nightsCount: 2,
      lastPublishedAt: 2500,
    });
    expect(getStatus).toHaveBeenCalledTimes(2);
  });

  it('ignora guilda com chave mas sem noites e retorna null quando nenhuma está ativa', async () => {
    const s = sessionWith([guild(10, 'Empty')]);
    const found = await findActiveGuildLink({
      getSession: async () => s,
      getStatus: async () => statusOf(10, 'Empty', 'staleKey', []),
      makeLink: (id, key) => `https://wipe-cause.pages.dev/?g=${id}#k=${key}`,
    });
    expect(found).toBeNull();
  });

  it('limpa a sessão em erro de token e não lança exceção', async () => {
    const onAuthReset = vi.fn();
    const found = await findActiveGuildLink({
      getSession: async () => {
        throw new GuildError('wcl', 'expired');
      },
      onAuthReset,
    });
    expect(found).toBeNull();
    expect(onAuthReset).toHaveBeenCalledTimes(1);
  });

  it('segue para a próxima guilda se uma falhar com erro pontual', async () => {
    const s = sessionWith([guild(1, 'Forbidden'), guild(2, 'Active')]);
    const found = await findActiveGuildLink({
      getSession: async () => s,
      getStatus: async (id) => {
        if (id === 1) throw new GuildError('member', 'not member');
        return statusOf(2, 'Active', 'k2', [500]);
      },
      makeLink: (id, key) => `https://wipe-cause.pages.dev/?g=${id}#k=${key}`,
    });
    expect(found?.guildId).toBe(2);
    expect(found?.url).toBe('https://wipe-cause.pages.dev/?g=2#k=k2');
  });
});
