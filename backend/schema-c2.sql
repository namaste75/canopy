-- =============================================================
-- C2 schema additions
-- =============================================================

-- Portfolio positions. CSV import is a later phase; for now we seed
-- a sample portfolio that roughly mirrors the existing watchlist so
-- Panel 3 has something to render.
CREATE TABLE IF NOT EXISTS portfolio_positions (
  symbol TEXT PRIMARY KEY,
  shares REAL NOT NULL,
  avg_cost REAL NOT NULL,
  added_at INTEGER NOT NULL,
  notes TEXT
);

-- LLM-generated content cache. Avoids re-calling Anthropic for the
-- same briefing multiple times in one day.
CREATE TABLE IF NOT EXISTS llm_content (
  key TEXT PRIMARY KEY,            -- e.g. 'briefing.market_sentiment.2026-05-19'
  content TEXT NOT NULL,
  model TEXT,
  tokens_in INTEGER,
  tokens_out INTEGER,
  generated_at INTEGER NOT NULL
);

-- Seed a sample portfolio. These are not real positions — they're a
-- plausible mix matching what a tech-leaning retail portfolio might
-- look like. Replace via the API or CSV import later.
INSERT OR IGNORE INTO portfolio_positions (symbol, shares, avg_cost, added_at, notes) VALUES
  ('NVDA',  35,  142.50, strftime('%s','now'), 'core position'),
  ('AAPL',  60,  165.20, strftime('%s','now'), null),
  ('MSFT',  25,  378.10, strftime('%s','now'), null),
  ('GOOGL', 40,  148.30, strftime('%s','now'), null),
  ('TSLA',  20,  215.40, strftime('%s','now'), 'speculative'),
  ('SMR',  500,   12.80, strftime('%s','now'), 'high conviction'),
  ('PLTR', 300,   18.90, strftime('%s','now'), null),
  ('SPY',   40,  485.00, strftime('%s','now'), 'core index'),
  ('BTC',  0.5, 58000.00, strftime('%s','now'), null),
  ('ETH',  4.0,  2900.00, strftime('%s','now'), null);

-- Bump schema version.
INSERT OR REPLACE INTO meta (key, value, updated_at)
VALUES ('schema_version', '0.2', strftime('%s','now'));
