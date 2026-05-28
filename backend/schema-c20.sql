-- =============================================================
-- C20 schema — Philips Hue smart lighting.
--
--   hue_config   — bridge IP + API token (one row). Token obtained via
--                  one-time button-press pairing. Stored locally; never
--                  leaves the Mac.
--   hue_cache    — cached snapshot of lights/groups/scenes from the bridge
--                  so the page renders instantly; refreshed on load/poll.
--   canopy_scenes— user-defined multi-light scenes ("Movie", "Morning")
--                  that set several lights at once. These are Canopy's own,
--                  layered on top of whatever Hue scenes exist.
-- =============================================================

CREATE TABLE IF NOT EXISTS hue_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),  -- single row
  bridge_ip TEXT,
  token TEXT,
  bridge_id TEXT,
  paired_at INTEGER,
  last_seen INTEGER
);

CREATE TABLE IF NOT EXISTS hue_cache (
  key TEXT PRIMARY KEY,            -- 'lights' | 'groups' | 'scenes'
  payload TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS canopy_scenes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  icon TEXT DEFAULT '✦',
  display_order INTEGER DEFAULT 0,
  -- JSON array of actions: [{light_id, on, bri, hue, sat, ct}, ...]
  actions TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

INSERT OR REPLACE INTO meta (key, value, updated_at)
VALUES ('schema_version', '1.5', strftime('%s','now'));
