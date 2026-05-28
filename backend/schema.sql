-- =============================================================
-- Canopy database schema — v0.1
-- Idempotent: safe to run on a fresh or existing database.
-- New tables added in later phases; existing tables migrated explicitly.
-- =============================================================

-- ---------- Meta & operational ----------

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS fetcher_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fetcher TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  status TEXT NOT NULL,            -- 'running' | 'success' | 'error' | 'skipped'
  message TEXT,
  records_written INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_fetcher_runs_lookup
  ON fetcher_runs(fetcher, started_at DESC);

-- ---------- Weather ----------

CREATE TABLE IF NOT EXISTS weather_current (
  location TEXT PRIMARY KEY,
  temp_f REAL,
  feels_like_f REAL,
  conditions TEXT,
  description TEXT,
  humidity INTEGER,
  uv_index REAL,
  wind_mph REAL,
  wind_dir TEXT,
  rain_chance INTEGER,
  high_f REAL,
  low_f REAL,
  icon TEXT,
  raw_json TEXT,
  fetched_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS weather_hourly (
  location TEXT NOT NULL,
  hour_ts INTEGER NOT NULL,        -- unix seconds, hour-aligned
  temp_f REAL,
  conditions TEXT,
  icon TEXT,
  rain_chance INTEGER,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (location, hour_ts)
);

-- ---------- Market data ----------

CREATE TABLE IF NOT EXISTS market_quotes (
  symbol TEXT PRIMARY KEY,
  name TEXT,
  price REAL,
  change_abs REAL,
  change_pct REAL,
  prev_close REAL,
  day_high REAL,
  day_low REAL,
  volume INTEGER,
  market_cap REAL,
  asset_class TEXT,                -- 'stock' | 'etf' | 'crypto' | 'index' | 'futures'
  fetched_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS market_quote_history (
  symbol TEXT NOT NULL,
  ts INTEGER NOT NULL,             -- unix seconds
  price REAL NOT NULL,
  PRIMARY KEY (symbol, ts)
);
CREATE INDEX IF NOT EXISTS idx_market_history_recent
  ON market_quote_history(symbol, ts DESC);

CREATE TABLE IF NOT EXISTS watchlist (
  symbol TEXT PRIMARY KEY,
  name TEXT,
  asset_class TEXT NOT NULL,
  display_order INTEGER DEFAULT 0,
  show_on_ticker INTEGER DEFAULT 1,
  show_on_briefing INTEGER DEFAULT 1,
  added_at INTEGER NOT NULL,
  added_price REAL
);

-- ---------- News ----------

CREATE TABLE IF NOT EXISTS news (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT UNIQUE NOT NULL,
  description TEXT,
  published_at INTEGER,
  category TEXT,                   -- 'financial' | 'world' | 'politics' | 'sports' | 'tech'
  image_url TEXT,
  fetched_at INTEGER NOT NULL,
  used_in_briefing_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_news_category_recency
  ON news(category, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_news_unused
  ON news(category, fetched_at DESC) WHERE used_in_briefing_at IS NULL;

-- ---------- Seed data ----------

INSERT OR IGNORE INTO meta (key, value, updated_at)
VALUES ('schema_version', '0.1', strftime('%s','now'));

INSERT OR IGNORE INTO meta (key, value, updated_at)
VALUES ('installed_at', strftime('%s','now'), strftime('%s','now'));

-- Seed watchlist with symbols visible in the existing dashboard mockup.
-- Adjust freely via the API or directly in SQLite.
INSERT OR IGNORE INTO watchlist (symbol, name, asset_class, display_order, added_at) VALUES
  ('SPY',   'SPDR S&P 500 ETF',          'etf',    10, strftime('%s','now')),
  ('QQQ',   'Invesco QQQ Trust',         'etf',    20, strftime('%s','now')),
  ('DIA',   'SPDR Dow Jones ETF',        'etf',    30, strftime('%s','now')),
  ('IWM',   'iShares Russell 2000 ETF',  'etf',    40, strftime('%s','now')),
  ('NVDA',  'NVIDIA Corporation',        'stock',  50, strftime('%s','now')),
  ('AAPL',  'Apple Inc.',                'stock',  60, strftime('%s','now')),
  ('MSFT',  'Microsoft Corporation',     'stock',  70, strftime('%s','now')),
  ('GOOGL', 'Alphabet Inc.',             'stock',  80, strftime('%s','now')),
  ('TSLA',  'Tesla, Inc.',               'stock',  90, strftime('%s','now')),
  ('SMR',   'NuScale Power Corp.',       'stock', 100, strftime('%s','now')),
  ('PLTR',  'Palantir Technologies',     'stock', 110, strftime('%s','now')),
  ('BTC',   'Bitcoin',                   'crypto',200, strftime('%s','now')),
  ('ETH',   'Ethereum',                  'crypto',210, strftime('%s','now')),
  ('SOL',   'Solana',                    'crypto',220, strftime('%s','now'));
