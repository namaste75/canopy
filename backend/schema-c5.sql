-- =============================================================
-- C5 schema additions — sports.
--
-- Two-table design:
--   sports_teams   — the registry of teams Dwight follows (seeded)
--   sports_games   — recent results + upcoming games per team
--
-- The sports fetcher hits ESPN's public (undocumented) site API,
-- which needs no key. For team sports we query each team's schedule
-- endpoint and store the latest completed game and next upcoming game.
-- For individual sports (F1, golf, UFC) we query the league scoreboard.
-- =============================================================

CREATE TABLE IF NOT EXISTS sports_teams (
  id TEXT PRIMARY KEY,             -- our internal id, e.g. 'nfl-min'
  sport TEXT NOT NULL,             -- ESPN sport path, e.g. 'football'
  league TEXT NOT NULL,            -- ESPN league path, e.g. 'nfl'
  espn_team_id TEXT,               -- ESPN's team id or abbreviation; null for league-level (F1, golf)
  display_name TEXT NOT NULL,      -- 'Minnesota Vikings'
  short_name TEXT,                 -- 'Vikings'
  priority TEXT DEFAULT 'follow',  -- 'primary' | 'secondary' | 'follow'
  kind TEXT DEFAULT 'team',        -- 'team' | 'league' (league = F1/golf/ufc scoreboard)
  display_order INTEGER DEFAULT 0,
  active INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS sports_games (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id TEXT NOT NULL,           -- FK to sports_teams.id
  espn_event_id TEXT,
  state TEXT NOT NULL,             -- 'pre' | 'in' | 'post'
  start_ts INTEGER,                -- unix seconds of event start
  status_detail TEXT,              -- 'Final', 'Q3 4:21', 'Sun 1:00 PM', etc.
  home_name TEXT, home_abbr TEXT, home_score INTEGER, home_is_mine INTEGER DEFAULT 0,
  away_name TEXT, away_abbr TEXT, away_score INTEGER, away_is_mine INTEGER DEFAULT 0,
  -- For individual sports (F1/golf/ufc) we store a free-form summary instead.
  event_name TEXT,                 -- 'Monaco Grand Prix', 'PGA Championship'
  event_summary TEXT,              -- 'Russell P3 · Verstappen win' or leader summary
  result_for_me TEXT,              -- 'W' | 'L' | 'T' | null (team sports only)
  fetched_at INTEGER NOT NULL,
  UNIQUE(team_id, espn_event_id)
);
CREATE INDEX IF NOT EXISTS idx_sports_games_team ON sports_games(team_id, start_ts DESC);

-- ---------- Seed Dwight's teams ----------
-- ESPN team ids/abbreviations:
--   NFL  Vikings = 'min',  Dolphins = 'mia'
--   NBA  Timberwolves = 'min'
--   MLB  Twins = 'min'
--   CFB  Miami Hurricanes = '2390' (ESPN numeric team id)
-- League-level (no team id): F1, PGA golf, LIV golf, UFC.

INSERT OR IGNORE INTO sports_teams
  (id, sport, league, espn_team_id, display_name, short_name, priority, kind, display_order) VALUES
  ('nfl-min',  'football',   'nfl',              'min',  'Minnesota Vikings',    'Vikings',     'primary',   'team',   10),
  ('f1',       'racing',     'f1',               NULL,   'Formula 1',            'F1',          'primary',   'league', 20),
  ('nfl-mia',  'football',   'nfl',              'mia',  'Miami Dolphins',       'Dolphins',    'secondary', 'team',   30),
  ('cfb-miami','football',   'college-football', '2390', 'Miami Hurricanes',     'Hurricanes',  'secondary', 'team',   40),
  ('mlb-min',  'baseball',   'mlb',              'min',  'Minnesota Twins',      'Twins',       'secondary', 'team',   50),
  ('nba-min',  'basketball', 'nba',              'min',  'Minnesota Timberwolves','Timberwolves','secondary','team',   60),
  ('golf-pga', 'golf',       'pga',              NULL,   'PGA Tour',             'PGA',         'follow',    'league', 70),
  ('ufc',      'mma',        'ufc',              NULL,   'UFC',                  'UFC',         'follow',    'league', 80);

INSERT OR REPLACE INTO meta (key, value, updated_at)
VALUES ('schema_version', '0.4', strftime('%s','now'));
