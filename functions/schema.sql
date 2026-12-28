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

CREATE INDEX IF NOT EXISTS idx_nights_guild_raid ON nights (guild_id, json_extract(entry, '$.raidStartMs') DESC, published_at DESC);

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

-- De quem é a vez de enviar em cada raide (docs/designs/raid-turn.md, entrega B). Horas do servidor, em
-- ms; pulls pelo começo deles.
CREATE TABLE IF NOT EXISTS turns (
  guild_id INTEGER NOT NULL,
  job TEXT NOT NULL,            -- 'site' ou 'discord:<hash do canal>'
  day TEXT NOT NULL,            -- data UTC do primeiro pull menos 12 h
  slot INTEGER NOT NULL,        -- 0, 1... raides diferentes no mesmo dia (split)
  roster TEXT NOT NULL,         -- hashes dos nomes do grupo
  epoch INTEGER NOT NULL,       -- cresce a cada troca de mão
  user_id INTEGER NOT NULL,
  device TEXT NOT NULL,         -- id aleatório do app; '' = ninguém tem a vez
  name TEXT NOT NULL,
  source TEXT NOT NULL,         -- 'log' ou 'wcl'
  taken_at INTEGER NOT NULL,    -- quando a pessoa pegou a vez
  last_pull INTEGER NOT NULL,   -- o pull mais novo que alguém pediu
  started_pull INTEGER,         -- último pull que o responsável começou
  started_at INTEGER,           -- último sinal dele
  done_pull INTEGER,            -- último pull entregue
  done_at INTEGER,
  waiting_pull INTEGER,         -- pull que um reserva está esperando
  waiting_since INTEGER,
  missed TEXT NOT NULL DEFAULT '[]', -- pulls que o responsável não entregou e pularam
  busy TEXT,                    -- envio de quem perdeu a vez no meio: {p, at, u, d}
  recap_pull INTEGER,           -- o resumo da noite já saiu até este pull
  reserves TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (guild_id, job, day, slot)
);
