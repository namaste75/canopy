-- =============================================================
-- C3 schema additions — manually-managed entities for the
-- main dashboard. These will eventually be fed by integrations
-- (Plaid for bills, Google Calendar for events, etc.) but for
-- now they're seeded with sensible defaults and editable via
-- the API.
-- =============================================================

CREATE TABLE IF NOT EXISTS bills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  amount REAL NOT NULL,
  due_day INTEGER,                 -- day-of-month (1..31). Recurring monthly.
  due_date INTEGER,                -- specific unix timestamp (one-off bills)
  category TEXT,                   -- 'housing' | 'utilities' | 'insurance' | 'subscription' | 'other'
  notes TEXT,
  active INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS goals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  current_amount REAL NOT NULL,
  target_amount REAL NOT NULL,
  color TEXT,                      -- CSS var name or hex
  display_order INTEGER DEFAULT 0,
  active INTEGER DEFAULT 1,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS quotes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  author TEXT,
  category TEXT,                   -- 'investing' | 'business' | 'discipline' | 'motivation' | 'wisdom' | 'stoic' | 'humor' | 'custom'
  weight INTEGER DEFAULT 1,        -- higher = more likely to be picked
  active INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS calendar_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  starts_at INTEGER NOT NULL,
  ends_at INTEGER,
  title TEXT NOT NULL,
  category TEXT,                   -- 'work' | 'health' | 'social' | 'personal' | 'project'
  color TEXT,                      -- CSS var name (e.g. 'var(--g6)') or hex
  source TEXT DEFAULT 'manual',    -- 'manual' | 'google'
  external_id TEXT,                -- for future Google Calendar sync
  notes TEXT
);
CREATE INDEX IF NOT EXISTS idx_calendar_starts_at ON calendar_events(starts_at);

-- ---------- Seed data ----------

-- Bills — common monthly recurring. Replace with your actual bills.
INSERT OR IGNORE INTO bills (id, name, amount, due_day, category) VALUES
  (1, 'Rent / Mortgage',     2150, 1,  'housing'),
  (2, 'Car Insurance',        185, 3,  'insurance'),
  (3, 'Electric',             142, 8,  'utilities'),
  (4, 'Internet',              79, 12, 'utilities'),
  (5, 'Phone',                 85, 15, 'utilities'),
  (6, 'Streaming bundle',      45, 20, 'subscription');

-- Goals — placeholders. Edit via API later.
INSERT OR IGNORE INTO goals (id, name, current_amount, target_amount, color, display_order, updated_at) VALUES
  (1, 'Emergency Fund',        5000,  15000, 'g6',  10, strftime('%s','now')),
  (2, 'Investment Portfolio',  10000, 100000, 'g4',  20, strftime('%s','now')),
  (3, 'Dream Home Fund',        2000,  40000, 'bl',  30, strftime('%s','now'));

-- Quotes — small seed library, weighted. Add more via API or admin UI.
INSERT OR IGNORE INTO quotes (id, text, author, category, weight) VALUES
  (1, 'The stock market is a device for transferring money from the impatient to the patient.', 'Warren Buffett', 'investing', 3),
  (2, 'Risk comes from not knowing what you are doing.', 'Warren Buffett', 'investing', 3),
  (3, 'Build something 100 people love, not something 1 million people kind of like.', 'Paul Graham', 'business', 2),
  (4, 'Discipline is choosing between what you want now and what you want most.', 'Abraham Lincoln', 'discipline', 3),
  (5, 'The only way to do great work is to love what you work on.', 'Steve Jobs', 'motivation', 2),
  (6, 'The best time to plant a tree was 20 years ago. The second best time is now.', 'Chinese Proverb', 'wisdom', 2),
  (7, 'Fortune favors the bold.', 'Virgil', 'courage', 2),
  (8, 'Your network is your net worth.', 'Porter Gale', 'business', 1),
  (9, 'Waste no more time arguing what a good man should be. Be one.', 'Marcus Aurelius', 'stoic', 3),
  (10, 'The impediment to action advances action. What stands in the way becomes the way.', 'Marcus Aurelius', 'stoic', 3),
  (11, 'Slow is smooth, smooth is fast.', 'Navy SEAL adage', 'discipline', 2),
  (12, 'In the midst of chaos, there is also opportunity.', 'Sun Tzu', 'wisdom', 2);

-- Example calendar event for today (will be empty after today; that's fine).
-- A real Google Calendar integration will replace this in a later phase.

INSERT OR REPLACE INTO meta (key, value, updated_at)
VALUES ('schema_version', '0.3', strftime('%s','now'));
