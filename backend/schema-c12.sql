-- =============================================================
-- C12 schema additions — Discover page.
--
-- Most Discover widgets are fetched live by the frontend or cached
-- briefly server-side. We cache the slow/daily feeds (APOD, launches,
-- on-this-day, earthquakes) in a generic table so the page loads fast
-- and we stay within free-tier rate limits.
--
-- Live-moving widgets (ISS position) are fetched client-side on a timer
-- and not cached here.
-- =============================================================

CREATE TABLE IF NOT EXISTS discover_cache (
  key TEXT PRIMARY KEY,            -- e.g. 'apod', 'launches', 'onthisday.2026-05-21', 'earthquakes', 'btc'
  payload TEXT NOT NULL,           -- JSON blob
  fetched_at INTEGER NOT NULL,
  expires_at INTEGER               -- unix seconds; null = no expiry (daily keys rotate by date)
);

INSERT OR REPLACE INTO meta (key, value, updated_at)
VALUES ('schema_version', '0.9', strftime('%s','now'));
