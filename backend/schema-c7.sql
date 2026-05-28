-- =============================================================
-- C7 schema additions — Productivity (tasks).
--
-- Design principle: log lifecycle timestamps, never just a boolean.
-- created_at, completed_at, due_date are all stored so the Excel export
-- can show throughput and history, not just current state.
-- =============================================================

CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'open',   -- 'open' | 'done' | 'archived'
  priority TEXT DEFAULT 'normal',        -- 'low' | 'normal' | 'high'
  project TEXT,                          -- optional grouping, e.g. 'Work', 'Personal', 'Side project'
  due_date INTEGER,                      -- unix seconds, optional
  created_at INTEGER NOT NULL,
  completed_at INTEGER,                  -- set when status -> done; cleared when reopened
  source TEXT DEFAULT 'canopy'           -- 'canopy' (in-page) | external source
);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status, due_date);
CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project, status);

-- Seed a few example tasks so the page isn't empty on first load.
-- Example starter tasks — replace with your own.
INSERT OR IGNORE INTO tasks (id, title, status, priority, project, due_date, created_at, source) VALUES
  (1, 'Set up your watchlist in Trading & Finance', 'open', 'high', 'Canopy',
      strftime('%s','now','+2 days'), strftime('%s','now'), 'canopy'),
  (2, 'Add your own quests in the Quest System', 'open', 'high', 'Canopy',
      strftime('%s','now','+3 days'), strftime('%s','now'), 'canopy'),
  (3, 'Add API keys in .env for the sections you want', 'open', 'normal', 'Canopy',
      strftime('%s','now','+1 day'), strftime('%s','now'), 'canopy'),
  (4, 'Plan a personal project', 'open', 'normal', 'Personal',
      NULL, strftime('%s','now'), 'canopy'),
  (5, 'Try a weekend adventure', 'open', 'low', 'Personal',
      NULL, strftime('%s','now'), 'canopy');

INSERT OR REPLACE INTO meta (key, value, updated_at)
VALUES ('schema_version', '0.6', strftime('%s','now'));
