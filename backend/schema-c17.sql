-- =============================================================
-- C17 schema — Phase 1 insight features.
--
--   decisions        — decision journal: what you decided, why, expected
--                      outcome, and a later review. Resurfaces over time.
--   celebrations     — log of milestones already celebrated, so the same
--                      streak/goal/net-worth milestone doesn't re-fire every
--                      page load. Also becomes an "achievements" history.
--
-- The anomaly digest reads existing tables (market, habits, bills, networth)
-- and needs no storage of its own beyond dismissals, which we keep in
-- settings as a simple JSON list.
-- =============================================================

CREATE TABLE IF NOT EXISTS decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,                    -- 'Disable REAP_01', 'Offer on the Cape Coral house'
  category TEXT DEFAULT 'general',        -- 'trading' | 'finance' | 'career' | 'personal' | 'general'
  reasoning TEXT,                         -- why you're making this call
  expected_outcome TEXT,                  -- what you think will happen
  confidence INTEGER,                     -- 1-5 optional
  decided_at INTEGER NOT NULL,
  review_at INTEGER,                      -- when to resurface for review (optional)
  reviewed_at INTEGER,                    -- when you actually reviewed it
  outcome_note TEXT,                      -- how it actually went
  outcome_rating TEXT,                    -- 'better' | 'as_expected' | 'worse' | null
  status TEXT DEFAULT 'open'              -- 'open' | 'reviewed'
);
CREATE INDEX IF NOT EXISTS idx_decisions_review ON decisions(status, review_at);
CREATE INDEX IF NOT EXISTS idx_decisions_decided ON decisions(decided_at DESC);

CREATE TABLE IF NOT EXISTS celebrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,                     -- 'habit_streak' | 'goal' | 'networth' | 'task_milestone'
  ref_key TEXT NOT NULL,                  -- unique key per milestone, e.g. 'habit:3:streak:30'
  title TEXT NOT NULL,                    -- 'Workout — 30 day streak!'
  detail TEXT,
  value REAL,                             -- the milestone number (streak days, $ amount)
  achieved_at INTEGER NOT NULL,
  seen INTEGER DEFAULT 0,                 -- 0 until shown to the user
  UNIQUE(ref_key)                         -- never celebrate the same milestone twice
);
CREATE INDEX IF NOT EXISTS idx_celebrations_seen ON celebrations(seen, achieved_at DESC);

INSERT OR REPLACE INTO meta (key, value, updated_at)
VALUES ('schema_version', '1.3', strftime('%s','now'));
