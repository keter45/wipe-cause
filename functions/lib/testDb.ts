// Só testes: o D1 trocado por um SQLite de verdade com o `schema.sql`, porque a disputa é decidida pelo SQL.

import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { d1, type D1Database, type D1Statement, type Db } from './stores';

export function sqliteDb(): Db {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync('functions/schema.sql', 'utf8'));
  const prepare = (sql: string): D1Statement => {
    let args: SQLInputValue[] = [];
    const st: D1Statement = {
      bind: (...v: unknown[]) => ((args = v as SQLInputValue[]), st),
      first: async <T>() => (db.prepare(sql).get(...args) as T | undefined) ?? null,
      all: async <T>() => ({ results: db.prepare(sql).all(...args) as T[] }),
      run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
    };
    return st;
  };
  // no D1 o `batch` é uma transação
  const batch = async (list: D1Statement[]) => {
    db.exec('BEGIN');
    try {
      const out = [];
      for (const st of list) out.push(await st.run());
      db.exec('COMMIT');
      return out;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  };
  return d1({ prepare, batch } as D1Database);
}

/** O D1 local do `wrangler` (`WRANGLER=<pasta do pacote> npx vitest run functions/lib/turn.test.ts`). */
export async function localD1(wrangler: string): Promise<{ make: () => Promise<Db>; close: () => Promise<void> }> {
  const { pathToFileURL } = await import('node:url');
  const { getPlatformProxy } = (await import(/* @vite-ignore */ pathToFileURL(`${wrangler}/wrangler-dist/cli.js`).href)) as {
    getPlatformProxy: (o: object) => Promise<{ env: { DB: D1Database }; dispose: () => Promise<void> }>;
  };
  const proxy = await getPlatformProxy({ configPath: 'wrangler.toml', persist: false });
  const { DB } = proxy.env;
  const sql = readFileSync('functions/schema.sql', 'utf8').replace(/--.*$/gm, '');
  const make = async () => {
    for (const st of sql.split(';').map((x) => x.trim()).filter(Boolean)) await DB.prepare(st).run();
    for (const t of ['guilds', 'nights', 'uploads', 'turns']) await DB.prepare(`DELETE FROM ${t}`).run();
    return d1(DB);
  };
  return { make, close: () => proxy.dispose() };
}
