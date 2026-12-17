// Pages Function: todas as rotas `/api/*` (docs/designs/guild-share.md).

import { handle } from '../lib/api';
import { d1, kv, r2, type D1Database, type KVNamespace, type R2Bucket } from '../lib/stores';

interface Bindings {
  DB: D1Database;
  /** R2 (preferido) */
  FILES?: R2Bucket;
  /** KV, quando o R2 não está ligado */
  FILES_KV?: KVNamespace;
  SESSION_SECRET: string;
  WCL_API?: string;
  WCR_API?: string;
  GUILD_QUOTA_BYTES?: string;
}

export const onRequest = ({ request, env }: { request: Request; env: Bindings }) => {
  const files = env.FILES ? r2(env.FILES) : env.FILES_KV ? kv(env.FILES_KV) : null;
  if (!files || !env.DB) return new Response(JSON.stringify({ error: 'config' }), { status: 500, headers: { 'content-type': 'application/json' } });
  return handle(request, { DB: d1(env.DB), FILES: files, SESSION_SECRET: env.SESSION_SECRET, WCL_API: env.WCL_API, WCR_API: env.WCR_API, GUILD_QUOTA_BYTES: env.GUILD_QUOTA_BYTES });
};
