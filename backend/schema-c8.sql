-- =============================================================
-- C8 schema additions — Personal Growth (habits).
--
-- Two habit types:
--   'check'  — binary did-it/didn't (e.g. "no phone after 10pm")
--   'count'  — numeric target (e.g. "8 glasses water", "3 workouts/week")
--
-- Design principle (same as tasks): log DATED rows in habit_logs, never
-- just a current boolean. That's what makes streaks, completion rates,
-- and the Excel history tab possible.
-- =============================================================

CREATE TABLE IF NOT EXISTS habits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'check',    -- 'check' | 'count'
  target REAL,                           -- for 'count' habits: daily/period target (e.g. 8 glasses)
  unit TEXT,                             -- 'glasses', 'workouts', 'pages', 'min'
  cadence TEXT DEFAULT 'daily',          -- 'daily' | 'weekly'
  color TEXT DEFAULT 'g6',               -- CSS var name for the ring/bar
  display_order INTEGER DEFAULT 0,
  active INTEGER DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS habit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  habit_id INTEGER NOT NULL,
  log_date TEXT NOT NULL,                -- 'YYYY-MM-DD' (local day), the unit of tracking
  value REAL NOT NULL DEFAULT 1,         -- check: 1=done. count: the amount logged that day
  logged_at INTEGER NOT NULL,            -- unix timestamp of when it was recorded
  source TEXT DEFAULT 'canopy',          -- 'canopy' | external
  UNIQUE(habit_id, log_date)             -- one row per habit per day; updates overwrite
);
CREATE INDEX IF NOT EXISTS idx_habit_logs_lookup ON habit_logs(habit_id, log_date DESC);

-- Example habits across both types — edit freely.
-- (sleep is a flagged health metric; introvert recharge; the gym).
INSERT OR IGNORE INTO habits (id, name, type, target, unit, cadence, color, display_order, created_at) VALUES
  (1, 'Sleep 7+ hours',        'count', 7,  'hours',    'daily',  'bl',   10, strftime('%s','now')),
  (2, 'Workout',               'check', NULL, NULL,     'daily',  'g6',   20, strftime('%s','now')),
  (3, 'No screens after 10pm', 'check', NULL, NULL,     'daily',  'gold', 30, strftime('%s','now')),
  (4, 'Water (glasses)',       'count', 8,  'glasses',  'daily',  'bl',   40, strftime('%s','now')),
  (5, 'Deep work',       'count', 3,  'hours',    'daily',  'g7',   50, strftime('%s','now')),
  (6, 'Read',                  'check', NULL, NULL,     'daily',  'g5',   60, strftime('%s','now'));

INSERT OR REPLACE INTO meta (key, value, updated_at)
VALUES ('schema_version', '0.7', strftime('%s','now'));
