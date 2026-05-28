-- =============================================================
-- C13 schema additions — Weather & Safety page.
--
-- Reuses the same generic cache pattern as Discover. The government
-- feeds (NWS, NHC, NOAA tides/buoys, OpenAQ) are polled server-side
-- with per-feed TTLs so the page loads fast and we stay polite to
-- free public endpoints. Sun/moon is computed locally (no cache).
-- =============================================================

CREATE TABLE IF NOT EXISTS weather_safety_cache (
  key TEXT PRIMARY KEY,            -- 'nws.forecast', 'nws.alerts', 'nhc', 'tides', 'aqi', 'marine'
  payload TEXT NOT NULL,           -- JSON blob
  fetched_at INTEGER NOT NULL,
  expires_at INTEGER
);

INSERT OR REPLACE INTO meta (key, value, updated_at)
VALUES ('schema_version', '1.0', strftime('%s','now'));
