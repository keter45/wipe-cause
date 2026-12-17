/**
 * Stateless CORS proxy for the Warcraft Recorder Cloud read-only JSON API.
 *
 * `api.warcraftrecorder.com` only emits `Access-Control-Allow-Origin` for
 * `https://warcraftrecorder.com`, blocking browser calls from the Wipe Cause web
 * app. This Worker forwards only the two read-only endpoints needed by Wipe Cause
 * without storing or logging credentials, and streams the upstream response body.
 */

const UPSTREAM = 'https://api.warcraftrecorder.com';
const DEFAULT_ALLOWED_ORIGINS = ['https://wipe-cause.pages.dev', 'https://keter45.github.io', 'http://localhost:1430', 'http://127.0.0.1:1430'];

export interface WcrProxyEnv {
  ALLOWED_ORIGINS?: string;
}

type RouteKind = 'affiliations' | 'guild-videos';

function matchRoute(pathname: string): RouteKind | null {
  if (pathname === '/api/user/affiliations') return 'affiliations';
  const match = /^\/api\/guild\/([^/]+)\/video$/.exec(pathname);
  if (!match) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(match[1]);
  } catch {
    return null;
  }
  if (!decoded || decoded === '.' || decoded === '..' || decoded.includes('/') || decoded.includes('\\')) {
    return null;
  }
  return 'guild-videos';
}

function parseAllowedOrigins(raw?: string): Set<string> {
  if (!raw?.trim()) return new Set(DEFAULT_ALLOWED_ORIGINS);
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

function corsHeaders(origin: string | null): Headers {
  const headers = new Headers();
  headers.set('Vary', 'Origin');
  if (origin) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
    headers.set('Access-Control-Allow-Headers', 'Authorization');
    headers.set('Access-Control-Max-Age', '86400');
  }
  return headers;
}

export async function handleWcrProxyRequest(
  request: Request,
  env: WcrProxyEnv = {},
  fetchFn: typeof fetch = fetch,
): Promise<Response> {
  const allowed = parseAllowedOrigins(env.ALLOWED_ORIGINS);
  const origin = request.headers.get('Origin');
  const allowedOrigin = origin && allowed.has(origin) ? origin : null;

  if (origin && !allowedOrigin) {
    return new Response('Origin not allowed', { status: 403, headers: { Vary: 'Origin' } });
  }

  const url = new URL(request.url);
  const route = matchRoute(url.pathname);
  const cors = corsHeaders(allowedOrigin);

  if (request.method === 'OPTIONS') {
    if (!route) return new Response('Not found', { status: 404, headers: cors });
    return new Response(null, { status: 204, headers: cors });
  }

  if (request.method !== 'GET') {
    cors.set('Allow', 'GET, OPTIONS');
    return new Response('Method not allowed', { status: 405, headers: cors });
  }

  if (!route) {
    return new Response('Not found', { status: 404, headers: cors });
  }

  const auth = request.headers.get('Authorization');
  if (!auth || !auth.startsWith('Basic ')) {
    return new Response('Not Authorized', { status: 401, headers: cors });
  }

  let upstream: Response;
  try {
    upstream = await fetchFn(`${UPSTREAM}${url.pathname}`, {
      method: 'GET',
      headers: {
        Authorization: auth,
        Accept: 'application/json',
      },
    });
  } catch (err) {
    console.error(JSON.stringify({ event: 'wcr_proxy_error', route, message: err instanceof Error ? err.message : String(err) }));
    return new Response('Bad Gateway', { status: 502, headers: cors });
  }

  console.log(JSON.stringify({ event: 'wcr_proxy', route, status: upstream.status }));

  const headers = new Headers(cors);
  headers.set('Content-Type', upstream.headers.get('Content-Type') ?? 'application/json');
  headers.set('Cache-Control', 'private, no-store');

  return new Response(upstream.body, {
    status: upstream.status,
    headers,
  });
}

export default {
  fetch(request: Request, env: WcrProxyEnv): Promise<Response> {
    return handleWcrProxyRequest(request, env);
  },
};
