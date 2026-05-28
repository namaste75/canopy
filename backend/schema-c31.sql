-- C31: Race Weekend page. Caches OpenF1 responses so we respect the free-tier
-- rate limits (3 req/s, 30 req/min) and stay live-ready: the same cache keys
-- get short TTLs in live mode later. No other schema impact.

CREATE TABLE IF NOT EXISTS f1race_cache (
  key TEXT PRIMARY KEY,            -- e.g. 'session', 'timing', 'racecontrol', 'weather'
  payload TEXT NOT NULL,           -- JSON blob
  fetched_at INTEGER NOT NULL,
  expires_at INTEGER
);

INSERT OR REPLACE INTO meta (key, value, updated_at)
VALUES ('schema_version', '1.8', strftime('%s','now'));
