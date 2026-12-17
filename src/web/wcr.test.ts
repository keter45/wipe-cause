import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  parseCloudVideo,
  parseLocalMetadata,
  resetWcrCloudCache,
  resolveCloudApiBase,
  scanEntries,
  wcrCloudGetConfig,
  wcrCloudSetConfig,
  wcrCloudVideos,
  webVideoSrc,
} from './wcr';
import { handleWcrProxyRequest } from '../../workers/wcr-proxy/src/index';

function makeLocalStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
    removeItem: (k: string) => {
      data.delete(k);
    },
    clear: () => data.clear(),
  };
}

describe('web wcr local videos', () => {
  it('parses Warcraft Recorder metadata matching wcr.rs', () => {
    const raw = JSON.stringify({
      category: 'Raids',
      encounterID: 3421,
      difficultyID: 16,
      duration: 53,
      result: false,
      player: { _name: 'Magozin' },
      start: 1790038180000,
      bossPercent: 88,
    });
    expect(parseLocalMetadata(raw, 'web-wcr:boss.mp4')).toEqual({
      videoPath: 'web-wcr:boss.mp4',
      encounterId: 3421,
      difficultyId: 16,
      startMs: 1790038180000,
      durationS: 53,
      result: false,
      bossPercent: 88,
      player: 'Magozin',
      cloud: false,
    });
    expect(parseLocalMetadata(JSON.stringify({ category: 'Mythic+' }), 'web-wcr:m.mp4')).toBeNull();
    expect(parseLocalMetadata('{invalid', 'web-wcr:x.mp4')).toBeNull();
  });

  it('pairs .json with .mp4/.mkv across root and subfolders and resolves blob URLs', async () => {
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => `blob:test/${(b as File).name}`);
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    try {
      const entries = new Map<string, File>([
        [
          'pull2.json',
          new File([JSON.stringify({ encounterID: 3421, start: 2000, duration: 40, player: { _name: 'B' } })], 'pull2.json'),
        ],
        ['pull2.mkv', new File(['mkv'], 'pull2.mkv')],
        ['pull2.mp4', new File(['mp4'], 'pull2.mp4')],
        [
          'sub/pull1.json',
          new File([JSON.stringify({ encounterID: 3421, start: 1000, duration: 30, result: true, player: { _name: 'A' } })], 'pull1.json'),
        ],
        ['sub/pull1.mkv', new File(['mkv1'], 'pull1.mkv')],
        ['orphan.json', new File([JSON.stringify({ encounterID: 1, start: 500 })], 'orphan.json')],
      ]);

      const videos = await scanEntries(entries);
      expect(videos).toHaveLength(2);
      expect(videos[0].videoPath).toBe('web-wcr:sub/pull1.mkv');
      expect(videos[0].player).toBe('A');
      // prefere mp4 quando mp4 e mkv existem juntos
      expect(videos[1].videoPath).toBe('web-wcr:pull2.mp4');
      expect(videos[1].player).toBe('B');

      expect(await webVideoSrc('web-wcr:pull2.mp4')).toBe('blob:test/pull2.mp4');
      expect(await webVideoSrc('web-wcr:missing.mp4')).toBe('');
    } finally {
      createUrl.mockRestore();
      revokeUrl.mockRestore();
    }
  });
});

describe('web wcr cloud', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', makeLocalStorage());
    resetWcrCloudCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('normalizes cloud API base URL', () => {
    expect(resolveCloudApiBase('https://proxy.example.workers.dev')).toBe('https://proxy.example.workers.dev/api');
    expect(resolveCloudApiBase('https://proxy.example.workers.dev/api/')).toBe('https://proxy.example.workers.dev/api');
  });

  it('parses cloud video payload matching wcr_cloud.rs', () => {
    expect(
      parseCloudVideo({
        signedVideoKey: 'https://r2.example/x.mp4?sig=1',
        encounterID: 3455,
        difficultyID: 16,
        start: 1790730000000,
        duration: 85.2,
        result: false,
        bossPercent: 74,
        player: { _name: 'Fulano', _realm: 'Azralon' },
      }),
    ).toEqual({
      videoPath: 'https://r2.example/x.mp4?sig=1',
      encounterId: 3455,
      difficultyId: 16,
      startMs: 1790730000000,
      durationS: 85.2,
      result: false,
      bossPercent: 74,
      player: 'Fulano',
      cloud: true,
    });
    expect(parseCloudVideo({ signedVideoKey: 'u', start: 1 })).toBeNull();
  });

  it('connects, fetches guild videos with caching, and disconnects', async () => {
    const calls: { url: string; auth: string | null }[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const auth = new Headers(init?.headers).get('Authorization');
      calls.push({ url, auth });
      if (url.endsWith('/user/affiliations')) {
        return Response.json([{ guildName: 'Dynamic Azralon' }]);
      }
      if (url.endsWith('/guild/Dynamic%20Azralon/video')) {
        return Response.json([
          { signedVideoKey: 'https://r2.example/b.mp4', encounterID: 3455, start: 2000, player: { _name: 'Beta' } },
          { signedVideoKey: 'https://r2.example/a.mp4', encounterID: 3455, start: 1000, player: { _name: 'Alpha' } },
        ]);
      }
      return new Response('Not found', { status: 404 });
    };

    const guilds = await wcrCloudSetConfig('raiduser', 's3cret', '', mockFetch, 'https://proxy.example');
    expect(guilds).toEqual(['Dynamic Azralon']);
    expect(wcrCloudGetConfig()).toEqual({ configured: true, user: 'raiduser', guild: 'Dynamic Azralon' });

    const videos = await wcrCloudVideos(mockFetch, 'https://proxy.example');
    expect(videos.map((v) => v.player)).toEqual(['Alpha', 'Beta']);
    expect(calls[0].auth).toBe(`Basic ${btoa('raiduser:s3cret')}`);

    // segunda chamada usa cache (sem novo fetch)
    const cached = await wcrCloudVideos(mockFetch, 'https://proxy.example');
    expect(cached).toHaveLength(2);
    expect(calls).toHaveLength(2);

    // desconecta limpando config
    await wcrCloudSetConfig('', '', '', mockFetch, 'https://proxy.example');
    expect(wcrCloudGetConfig()).toEqual({ configured: false, user: null, guild: null });
  });

  it('returns guilds to choose when account has multiple guilds and none specified', async () => {
    const mockFetch: typeof fetch = async () => Response.json([{ guildName: 'Guild A' }, { guildName: 'Guild B' }]);
    const guilds = await wcrCloudSetConfig('u', 'p', '', mockFetch, 'https://proxy.example');
    expect(guilds).toEqual(['Guild A', 'Guild B']);
    expect(wcrCloudGetConfig().configured).toBe(false);

    // escolhendo uma guilda com case diferente salva o nome canônico
    await wcrCloudSetConfig('u', 'p', 'guild b', mockFetch, 'https://proxy.example');
    expect(wcrCloudGetConfig()).toEqual({ configured: true, user: 'u', guild: 'Guild B' });
  });

  it('rejects 401 and unknown guilds cleanly', async () => {
    const unauthorized: typeof fetch = async () => new Response('Not Authorized', { status: 401 });
    await expect(wcrCloudSetConfig('u', 'bad', '', unauthorized, 'https://proxy.example')).rejects.toMatch(/401|recusou|rejected/i);

    const wrongGuild: typeof fetch = async () => Response.json([{ guildName: 'OnlyGuild' }]);
    await expect(wcrCloudSetConfig('u', 'p', 'OtherGuild', wrongGuild, 'https://proxy.example')).rejects.toMatch(/OnlyGuild/);
  });
});

describe('Cloudflare Worker CORS proxy (workers/wcr-proxy)', () => {
  const env = { ALLOWED_ORIGINS: 'https://keter45.github.io,http://localhost:1430' };

  it('handles CORS preflight for allowed origins and blocks disallowed origins', async () => {
    const ok = await handleWcrProxyRequest(
      new Request('https://proxy.example/api/user/affiliations', {
        method: 'OPTIONS',
        headers: { Origin: 'https://keter45.github.io' },
      }),
      env,
    );
    expect(ok.status).toBe(204);
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe('https://keter45.github.io');
    expect(ok.headers.get('Access-Control-Allow-Headers')).toBe('Authorization');

    const denied = await handleWcrProxyRequest(
      new Request('https://proxy.example/api/user/affiliations', {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil.example' },
      }),
      env,
    );
    expect(denied.status).toBe(403);
    expect(denied.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('restricts routes, methods, and Basic auth', async () => {
    const badPath = await handleWcrProxyRequest(
      new Request('https://proxy.example/api/other', {
        headers: { Origin: 'https://keter45.github.io', Authorization: 'Basic abc' },
      }),
      env,
    );
    expect(badPath.status).toBe(404);

    const traversal = await handleWcrProxyRequest(
      new Request('https://proxy.example/api/guild/%2e%2e/video', {
        headers: { Origin: 'https://keter45.github.io', Authorization: 'Basic abc' },
      }),
      env,
    );
    expect(traversal.status).toBe(404);

    const post = await handleWcrProxyRequest(
      new Request('https://proxy.example/api/user/affiliations', {
        method: 'POST',
        headers: { Origin: 'https://keter45.github.io', Authorization: 'Basic abc' },
      }),
      env,
    );
    expect(post.status).toBe(405);

    const noAuth = await handleWcrProxyRequest(
      new Request('https://proxy.example/api/user/affiliations', {
        headers: { Origin: 'https://keter45.github.io' },
      }),
      env,
    );
    expect(noAuth.status).toBe(401);
  });

  it('forwards allowed GET requests to api.warcraftrecorder.com and adds CORS headers', async () => {
    let forwardedUrl = '';
    let forwardedAuth = '';
    const mockFetch: typeof fetch = async (input, init) => {
      forwardedUrl = String(input);
      forwardedAuth = new Headers(init?.headers).get('Authorization') ?? '';
      return new Response(JSON.stringify([{ guildName: 'Dynamic' }]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const res = await handleWcrProxyRequest(
      new Request('https://proxy.example/api/guild/Dynamic%20Azralon/video', {
        headers: { Origin: 'https://keter45.github.io', Authorization: 'Basic dXNlcjpwYXNz' },
      }),
      env,
      mockFetch,
    );
    expect(forwardedUrl).toBe('https://api.warcraftrecorder.com/api/guild/Dynamic%20Azralon/video');
    expect(forwardedAuth).toBe('Basic dXNlcjpwYXNz');
    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://keter45.github.io');
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await res.json()).toEqual([{ guildName: 'Dynamic' }]);
  });
});
