-- =============================================================
-- C6 schema additions — finance page support.
-- Adds a sector tag to positions for the allocation breakdown, and
-- backfills sectors for the seeded sample portfolio.
-- =============================================================

-- SQLite can't add a column with IF NOT EXISTS, so we guard by checking
-- pragma at the app layer. Here we attempt the ADD COLUMN; if it already
-- exists, the statement errors harmlessly and the rest of the file runs
-- because db.js executes each file with .exec (which stops on error).
-- To stay safe and idempotent, we use a separate guarded migration in db.js.
-- This file only seeds/updates sector values (safe to run repeatedly).

-- Backfill sectors for the sample portfolio. These map tickers to the
-- sector taxonomy from the original Canopy mockup.
UPDATE portfolio_positions SET notes = COALESCE(notes, '') WHERE 1=0; -- no-op anchor

-- Sector assignments (only applied if the sector column exists; see db.js).
-- We store them in a helper table that the route joins against, which avoids
-- needing ALTER TABLE entirely. Cleaner and fully idempotent.
CREATE TABLE IF NOT EXISTS position_sectors (
  symbol TEXT PRIMARY KEY,
  sector TEXT NOT NULL,
  color TEXT                       -- hex or CSS var for the allocation chart
);

INSERT OR REPLACE INTO position_sectors (symbol, sector, color) VALUES
  ('NVDA',  'Technology',    '#42b462'),
  ('AAPL',  'Technology',    '#42b462'),
  ('MSFT',  'Technology',    '#42b462'),
  ('GOOGL', 'Technology',    '#42b462'),
  ('TSLA',  'Auto / EV',     '#c4a035'),
  ('SMR',   'Nuclear / SMR', '#4a90d4'),
  ('PLTR',  'Software / AI', '#5cd47a'),
  ('SPY',   'Index ETF',     '#6a7e6e'),
  ('QQQ',   'Index ETF',     '#6a7e6e'),
  ('DIA',   'Index ETF',     '#6a7e6e'),
  ('IWM',   'Index ETF',     '#6a7e6e'),
  ('BTC',   'Crypto',        '#e08a3a'),
  ('ETH',   'Crypto',        '#e08a3a'),
  ('SOL',   'Crypto',        '#e08a3a');

INSERT OR REPLACE INTO meta (key, value, updated_at)
VALUES ('schema_version', '0.5', strftime('%s','now'));
