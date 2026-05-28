-- =============================================================
-- C11 schema additions — Settings, expanded.
--
-- Adds:
--   settings            — key/value store for app preferences (theme,
--                         briefing config, redirect window, retention,
--                         spend limit). One row per setting.
--   networth_snapshots  — dated rows of total portfolio + goals value,
--                         written daily by a scheduled job. The raw
--                         material for a net-worth-over-time chart.
--   george_audit        — explicit log of changes George makes, so the
--                         settings page can show a trust-but-verify feed.
-- =============================================================

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS networth_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  snapshot_date TEXT NOT NULL,          -- 'YYYY-MM-DD' (one per day)
  portfolio_value REAL,
  goals_total REAL,
  total REAL,
  created_at INTEGER NOT NULL,
  UNIQUE(snapshot_date)
);
CREATE INDEX IF NOT EXISTS idx_networth_date ON networth_snapshots(snapshot_date DESC);

CREATE TABLE IF NOT EXISTS george_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  action TEXT NOT NULL,                 -- 'create' | 'update' | 'complete' | 'delete' | other
  entity TEXT NOT NULL,                 -- 'task' | 'habit' | 'watchlist' | 'bill' | 'goal' | etc.
  detail TEXT,                          -- human-readable summary
  source TEXT DEFAULT 'george'
);
CREATE INDEX IF NOT EXISTS idx_george_audit_ts ON george_audit(ts DESC);

-- ---------- Default settings ----------
-- Stored as strings; JSON where structured. Idempotent via INSERT OR IGNORE
-- so re-running migration never clobbers user changes.
INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES
  ('theme', 'forest', strftime('%s','now')),
  ('briefing_redirect_enabled', 'true', strftime('%s','now')),
  ('briefing_redirect_start_hour', '5', strftime('%s','now')),
  ('briefing_redirect_end_hour', '8', strftime('%s','now')),
  -- Panel order + enabled flags. Keys match the briefing's internal panel ids.
  ('briefing_panels', '[{"key":"weather","on":true},{"key":"market","on":true},{"key":"portfolio","on":true},{"key":"financial","on":true},{"key":"world","on":true},{"key":"sports","on":true}]', strftime('%s','now')),
  ('retention_news_days', '30', strftime('%s','now')),
  ('retention_sports_days', '45', strftime('%s','now')),
  ('anthropic_weekly_limit_usd', '5', strftime('%s','now'));

INSERT OR REPLACE INTO meta (key, value, updated_at)
VALUES ('schema_version', '0.8', strftime('%s','now'));
