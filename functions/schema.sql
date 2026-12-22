-- Índice das análises da guilda (docs/designs/guild-share.md). Aplicar com:
--   npx wrangler d1 execute wipe-cause --remote --file functions/schema.sql
-- Migração em banco existente:
--   npx wrangler d1 execute wipe-cause --remote --command "ALTER TABLE guilds ADD COLUMN wcr_cloud TEXT;"
CREATE TABLE IF NOT EXISTS guilds (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  server TEXT NOT NULL DEFAULT '',
  region TEXT NOT NULL DEFAULT '',
  salt TEXT,
  prefs TEXT,
  wcr_cloud TEXT
);

CREATE TABLE IF NOT EXISTS nights (
  guild_id INTEGER NOT NULL,
  night_id TEXT NOT NULL,
  entry TEXT NOT NULL,
  pulls TEXT NOT NULL DEFAULT '[]',
  size INTEGER NOT NULL DEFAULT 0,
  publisher_id INTEGER NOT NULL,
  publisher_name TEXT NOT NULL,
  published_at INTEGER NOT NULL,
  PRIMARY KEY (guild_id, night_id)
);

-- Envios em andamento (docs/designs/raid-turn.md): de quem é a noite até o commit, e os arquivos a
-- limpar se ele não vier.
CREATE TABLE IF NOT EXISTS uploads (
  guild_id INTEGER NOT NULL,
  night_id TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  user_name TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  parts TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (guild_id, night_id)
);
