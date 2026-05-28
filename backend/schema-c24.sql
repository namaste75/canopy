-- =============================================================
-- C24 schema — Quest System reward / perk catalog (Stage 2.5).
--
--   quest_rewards       — the catalog. Each reward has a category, a cost in
--                         perk points, and a repeatable flag (repeatable =
--                         buy as often as affordable; one-time = claim once).
--   quest_reward_claims — log of claims; each deducts its cost from available
--                         perk points (cost snapshotted at claim time).
--
-- Perk points are the currency: earned 1/level, spent on rewards.
-- Costs are calibrated LOW so rewards are usable early; all are editable,
-- so tune to taste.
-- =============================================================

CREATE TABLE IF NOT EXISTS quest_rewards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT,
  category TEXT NOT NULL,          -- Recharge | Experiences | Stuff | Entertainment | Self-investment | Milestone
  cost REAL NOT NULL,
  repeatable INTEGER DEFAULT 1,    -- 1 = repeatable, 0 = one-time
  icon TEXT DEFAULT '🎁',
  active INTEGER DEFAULT 1,
  display_order INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE(name)
);

CREATE TABLE IF NOT EXISTS quest_reward_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reward_id INTEGER NOT NULL,
  reward_name TEXT,                -- snapshot in case the reward is later edited/deleted
  cost REAL NOT NULL,              -- snapshot of cost at claim time
  claimed_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reward_claims ON quest_reward_claims(claimed_at DESC);

-- Seed the catalog (idempotent via UNIQUE(name)).
INSERT OR IGNORE INTO quest_rewards (name, description, category, cost, repeatable, icon, display_order, created_at) VALUES
  -- Recharge / rest
  ('Lazy morning', 'Sleep in, no alarm, no guilt.', 'Recharge', 1, 1, '😴', 10, strftime('%s','now')),
  ('Evening completely off', 'No work tonight — fully off.', 'Recharge', 1, 1, '🌙', 20, strftime('%s','now')),
  ('Agenda-free walk or hike', 'A long walk with nowhere to be.', 'Recharge', 1, 1, '🥾', 30, strftime('%s','now')),
  ('Full guilt-free rest day', 'A whole day of no shoulds.', 'Recharge', 3, 1, '🛌', 40, strftime('%s','now')),
  -- Entertainment / leisure
  ('Gaming or movie night', 'A guilt-free night in.', 'Entertainment', 1, 1, '🎮', 110, strftime('%s','now')),
  ('Weekend show binge', 'Permission to watch the whole thing.', 'Entertainment', 3, 1, '📺', 120, strftime('%s','now')),
  ('Concert or event ticket', 'Go see something live.', 'Entertainment', 6, 1, '🎟️', 130, strftime('%s','now')),
  -- Experiences / adventure
  ('Spontaneous yes token', 'Say yes to the unplanned thing.', 'Experiences', 2, 1, '✨', 210, strftime('%s','now')),
  ('Nice dinner out', 'A proper meal somewhere good.', 'Experiences', 3, 1, '🍽️', 220, strftime('%s','now')),
  ('Day trip somewhere new', 'Explore somewhere you have not been.', 'Experiences', 4, 1, '🗺️', 230, strftime('%s','now')),
  ('Weekend adventure', 'A bigger getaway.', 'Experiences', 8, 1, '⛰️', 240, strftime('%s','now')),
  -- Stuff / gear
  ('Non-alcohol treat', 'Nice coffee, dessert, something small.', 'Stuff', 1, 1, '☕', 310, strftime('%s','now')),
  ('A book you have been eyeing', 'Buy the book.', 'Stuff', 2, 1, '📖', 320, strftime('%s','now')),
  ('A piece of gear', 'Running, home, or hobby gear you want.', 'Stuff', 5, 1, '🎽', 330, strftime('%s','now')),
  ('Something for the future home', 'For the eventual dream home.', 'Stuff', 6, 1, '🏝️', 340, strftime('%s','now')),
  -- Self-investment
  ('Massage or recovery session', 'Bodywork, sauna, recovery.', 'Self-investment', 4, 1, '💆', 410, strftime('%s','now')),
  ('Coaching or consult session', 'A session toward a specific goal.', 'Self-investment', 5, 1, '🧭', 420, strftime('%s','now')),
  ('A course or workshop', 'Invest in a skill you want.', 'Self-investment', 6, 1, '🎓', 430, strftime('%s','now')),
  -- Milestone / big-ticket (save up)
  ('Weekend trip', 'A real trip — save up for it.', 'Milestone', 12, 1, '🧳', 510, strftime('%s','now')),
  ('Dream home fund contribution', 'Put money toward the dream.', 'Milestone', 15, 1, '🏔️', 520, strftime('%s','now')),
  ('Big goal fund contribution', 'Toward your biggest goal.', 'Milestone', 15, 1, '🌊', 530, strftime('%s','now')),
  ('Major purchase toward a dream', 'A big-ticket reward you have earned.', 'Milestone', 20, 1, '💎', 540, strftime('%s','now'));

INSERT OR REPLACE INTO meta (key, value, updated_at)
VALUES ('schema_version', '1.7', strftime('%s','now'));
