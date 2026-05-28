-- =============================================================
-- C16 schema additions — Florida gas prices (EIA weekly data).
--
-- EIA publishes Florida state-level regular gasoline weekly. We store
-- the latest reading plus a rolling history for the trend sparkline.
-- =============================================================

CREATE TABLE IF NOT EXISTS gas_prices (
  period TEXT PRIMARY KEY,          -- 'YYYY-MM-DD' (week ending date from EIA)
  price REAL NOT NULL,              -- dollars per gallon, regular
  area TEXT DEFAULT 'Florida',
  fetched_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gas_period ON gas_prices(period DESC);

INSERT OR REPLACE INTO meta (key, value, updated_at)
VALUES ('schema_version', '1.2', strftime('%s','now'));
