-- =============================================================
-- C19 schema — Sports expansion (detail view + standings + news + F1).
--
--   sports_standings — cached standings rows per league (team sports) or
--                      driver/constructor positions (F1). Refreshed by the
--                      sports fetcher.
--   sports_news      — cached recent headlines per team (best-effort from
--                      ESPN's team news endpoint).
--
-- Also seeds Mercedes-AMG F1 as a primary entry with F1-specific handling.
-- =============================================================

CREATE TABLE IF NOT EXISTS sports_standings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id TEXT NOT NULL,           -- FK to sports_teams.id (the followed team this standing is shown under)
  scope TEXT NOT NULL,             -- 'division' | 'conference' | 'league' | 'constructors' | 'drivers'
  rank INTEGER,                    -- position
  entity_name TEXT NOT NULL,       -- team or driver/constructor name
  entity_abbr TEXT,
  is_mine INTEGER DEFAULT 0,       -- 1 if this row is the followed team/driver
  wins INTEGER, losses INTEGER, ties INTEGER,
  points REAL,                     -- generic: W-L pct, F1 points, etc.
  detail TEXT,                     -- free text e.g. 'GB 2.0', '+15 pts'
  display_order INTEGER DEFAULT 0,
  fetched_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_standings_team ON sports_standings(team_id, scope, display_order);

CREATE TABLE IF NOT EXISTS sports_news (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id TEXT NOT NULL,
  headline TEXT NOT NULL,
  description TEXT,
  published TEXT,
  link TEXT,
  fetched_at INTEGER NOT NULL,
  UNIQUE(team_id, headline)
);
CREATE INDEX IF NOT EXISTS idx_sportsnews_team ON sports_news(team_id, fetched_at DESC);

-- Seed Mercedes F1 as a primary team (constructor-level). The fetcher treats
-- league='f1' with a constructor filter to pull Mercedes + driver standings.
INSERT OR IGNORE INTO sports_teams
  (id, sport, league, espn_team_id, display_name, short_name, priority, kind, display_order, active) VALUES
  ('f1-mercedes', 'racing', 'f1', 'mercedes', 'Mercedes-AMG Petronas', 'Mercedes', 'primary', 'constructor', 15, 1);

INSERT OR REPLACE INTO meta (key, value, updated_at)
VALUES ('schema_version', '1.4', strftime('%s','now'));
