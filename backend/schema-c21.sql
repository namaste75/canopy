-- =============================================================
-- C21 schema — Quest System (gamified life tracker), Stage 1.
-- Example quests — edit or replace these with your own in the Quest System UI.
--   quests        — the quest library (daily/weekly/monthly), seeded.
--   quest_logs    — completion log (one row per quest per period done).
--   quest_skills  — the five skill categories with accumulated points.
--   quest_badges  — achievements (seeded; unlocked over time).
--   quest_goals   — quarterly + annual goals (seeded).
--   quest_config  — XP/level constants from the Settings sheet.
-- XP engine constants match the Excel exactly.
-- =============================================================

CREATE TABLE IF NOT EXISTS quests (
  id TEXT PRIMARY KEY,             -- 'D01', 'W03', 'M09'
  name TEXT NOT NULL,
  cadence TEXT NOT NULL,           -- 'daily' | 'weekly' | 'monthly'
  difficulty TEXT NOT NULL,        -- 'Easy' | 'Medium' | 'Hard' | 'Epic'
  base_xp REAL NOT NULL,
  skill TEXT NOT NULL,             -- 'Vitality'|'Intelligence'|'Charisma'|'Wisdom'|'Discipline'
  schedule TEXT DEFAULT 'All',     -- 'All'|'Weekday'|'Mon-Thu'|'Mon-Sat'|'3-4x/wk'
  active INTEGER DEFAULT 1,
  display_order INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS quest_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  quest_id TEXT NOT NULL,
  period_key TEXT NOT NULL,        -- daily: 'YYYY-MM-DD'; weekly: 'YYYY-Www'; monthly: 'YYYY-MM'
  done INTEGER DEFAULT 1,
  xp_awarded REAL DEFAULT 0,
  logged_at INTEGER NOT NULL,
  source TEXT DEFAULT 'canopy',
  UNIQUE(quest_id, period_key)
);
CREATE INDEX IF NOT EXISTS idx_quest_logs_period ON quest_logs(period_key);
CREATE INDEX IF NOT EXISTS idx_quest_logs_quest ON quest_logs(quest_id);

CREATE TABLE IF NOT EXISTS quest_skills (
  name TEXT PRIMARY KEY,
  icon TEXT,
  points REAL DEFAULT 0,
  display_order INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS quest_badges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  emoji TEXT,
  name TEXT NOT NULL,
  description TEXT,
  xp_bonus REAL DEFAULT 0,
  unlocked INTEGER DEFAULT 0,
  unlocked_at INTEGER,
  UNIQUE(name)
);

CREATE TABLE IF NOT EXISTS quest_goals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  period TEXT NOT NULL,            -- 'Q1'|'Q2'|'Q3'|'Q4'|'Annual'
  goal TEXT NOT NULL,
  category TEXT,                   -- Career|Financial|Health|Business|Personal
  xp REAL DEFAULT 10,
  done INTEGER DEFAULT 0,
  done_at INTEGER,
  display_order INTEGER DEFAULT 0,
  UNIQUE(period, goal)
);

CREATE TABLE IF NOT EXISTS quest_config (
  key TEXT PRIMARY KEY,
  value REAL NOT NULL
);

INSERT OR IGNORE INTO quest_config (key, value) VALUES
  ('xp_easy', 1),
  ('xp_medium', 2),
  ('xp_hard', 3),
  ('xp_epic', 5),
  ('mult_weekly', 3),
  ('mult_monthly', 5),
  ('mult_quarterly', 10),
  ('mult_annual', 25),
  ('streak_7', 10),
  ('streak_14', 25),
  ('streak_30', 75),
  ('streak_60', 200),
  ('streak_90', 500),
  ('level_base_xp', 100),
  ('level_scaling', 1.5),
  ('perk_points_per_level', 1);

INSERT OR IGNORE INTO quest_skills (name, icon, display_order) VALUES
  ('Vitality','🏃',1),
  ('Intelligence','🧠',2),
  ('Charisma','💬',3),
  ('Wisdom','📊',4),
  ('Discipline','⚡',5);

INSERT OR IGNORE INTO quests (id,name,cadence,difficulty,base_xp,skill,schedule,active,display_order) VALUES
  ('D01','Move/train (workout or purposeful cardio)','daily','Hard',3.0,'Vitality','All',1,10),
  ('D02','Nutrition baseline (protein + water targets)','daily','Medium',2.0,'Vitality','All',1,20),
  ('D03','Money discipline (track + 24-hr rule)','daily','Medium',2.0,'Wisdom','All',1,30),
  ('D04','Career needle-mover (visibility/ownership)','daily','Hard',3.0,'Intelligence','Weekday',1,40),
  ('D05','Trading discipline (15-30 min study/journal)','daily','Medium',2.0,'Wisdom','Mon-Sat',1,50),
  ('D06','Side business progress (15-30 min)','daily','Medium',2.0,'Intelligence','All',1,60),
  ('D07','Home reset (10 min clean/organize)','daily','Easy',1.0,'Discipline','All',1,70),
  ('D08','Journal + tracker update (5 min reflection)','daily','Easy',1.0,'Discipline','All',1,80),
  ('D09','Consistent wake time (±30 min)','daily','Medium',2.0,'Vitality','All',1,90),
  ('D10','Read 10-15 minutes','daily','Easy',1.0,'Intelligence','All',1,100),
  ('D11','Screen boundaries (no phone after 9pm)','daily','Hard',3.0,'Discipline','All',1,110),
  ('D12','No alcohol','daily','Medium',2.0,'Vitality','Mon-Thu',1,120),
  ('D13','Language practice 10 min [BONUS]','daily','Easy',1.0,'Intelligence','3-4x/wk',1,130),
  ('W01','Training volume: 3-5 workouts completed','weekly','Hard',9.0,'Vitality','All',1,140),
  ('W02','Running: 2 runs completed','weekly','Medium',6.0,'Vitality','All',1,150),
  ('W03','Meal plan + groceries done','weekly','Medium',6.0,'Vitality','All',1,160),
  ('W04','Weekly review + plan (30-45 min)','weekly','Medium',6.0,'Intelligence','All',1,170),
  ('W05','Money review (15 min)','weekly','Medium',6.0,'Wisdom','All',1,180),
  ('W06','Deep-work block (90+ min)','weekly','Hard',9.0,'Intelligence','All',1,190),
  ('W07','Relationship touchpoint (family/friend)','weekly','Easy',3.0,'Charisma','All',1,200),
  ('W08','Home/environment task','weekly','Medium',6.0,'Discipline','All',1,210),
  ('W09','Adventure/experience slot','weekly','Medium',6.0,'Vitality','All',1,220),
  ('W10','Tracker hygiene (adjust system)','weekly','Easy',3.0,'Discipline','All',1,230),
  ('M01','Monthly review: XP + category balance','monthly','Medium',10.0,'Intelligence','All',1,240),
  ('M02','Net worth snapshot','monthly','Medium',10.0,'Wisdom','All',1,250),
  ('M03','Debt progress: extra principal payment','monthly','Hard',15.0,'Wisdom','All',1,260),
  ('M04','Emergency buffer contribution','monthly','Medium',10.0,'Wisdom','All',1,270),
  ('M05','Career capital move (visibility/mentor)','monthly','Hard',15.0,'Intelligence','All',1,280),
  ('M06','Trading system refinement','monthly','Medium',10.0,'Wisdom','All',1,290),
  ('M07','Side business milestone (deliverable)','monthly','Hard',15.0,'Intelligence','All',1,300),
  ('M08','Running milestone (distance PR)','monthly','Hard',15.0,'Vitality','All',1,310),
  ('M09','Boss Battle: main quest completed','monthly','Epic',25.0,'Intelligence','All',1,320),
  ('M10','Reward Bank update','monthly','Easy',5.0,'Discipline','All',1,330),
  ('M11','Adventure completed','monthly','Medium',10.0,'Vitality','All',1,340),
  ('M12','Home improvement completed','monthly','Medium',10.0,'Discipline','All',1,350);

INSERT OR IGNORE INTO quest_badges (emoji,name,description,xp_bonus) VALUES
  ('🌅','Early Bird','30-day wake up streak',100.0),
  ('💪','Iron Will','7 days 100% completion',150.0),
  ('📚','Bookworm','Read 12 books goal',200.0),
  ('🔥','On Fire','Any 30-day streak',75.0),
  ('⭐','Perfect Month','100% monthly completion',250.0),
  ('🏃','Fitness Fanatic','60-day exercise streak',200.0),
  ('🧘','Zen Master','30-day meditation streak',100.0),
  ('💰','Money Wise','All financial goals done',300.0),
  ('❤️','Relationship Pro','All relationship goals',200.0),
  ('🎯','Goal Crusher','10+ annual goals done',300.0),
  ('📈','Level 10','Reach Level 10',500.0),
  ('📈','Level 25','Reach Level 25',1000.0),
  ('📈','Level 50','Reach Level 50',2500.0),
  ('🌟','First Steps','First quest completed',10.0),
  ('📅','Week Warrior','7 days of tracking',25.0),
  ('🗓️','Month Master','30 days of tracking',50.0),
  ('⚡','Streak Legend','90-day streak achieved',500.0),
  ('🌳','Forest Guardian','10,000 total XP',250.0),
  ('👑','Year Champion','Full year of tracking',500.0),
  ('🎖️','Discipline Master','All discipline quests 30 days',300.0);

INSERT OR IGNORE INTO quest_goals (period,goal,category,xp,display_order) VALUES
  ('Q1','Set Q1 "Big Move" (debt, fitness, career, or business)','Personal',10,10),
  ('Q1','Career checkpoint: confirm career direction','Career',10,20),
  ('Q1','Financial checkpoint: debt + savings review','Financial',10,30),
  ('Q1','Trading checkpoint: plan adherence review','Financial',10,40),
  ('Q1','Business checkpoint: side business progress','Business',10,50),
  ('Q1','5K training: build running base','Health',10,60),
  ('Q1','Skill Tree checkpoint: identify weak areas','Personal',10,70),
  ('Q1','Tracker recalibration: adjust difficulty/weights','Personal',10,80),
  ('Q2','Set Q2 "Big Move"','Personal',10,90),
  ('Q2','Career checkpoint: leadership initiative started','Career',10,100),
  ('Q2','Financial checkpoint: debt trajectory on track','Financial',10,110),
  ('Q2','Trading checkpoint: journal consistency review','Financial',10,120),
  ('Q2','Business checkpoint: MVP progress','Business',10,130),
  ('Q2','Running checkpoint: 5K race ready or completed','Health',10,140),
  ('Q2','Real estate readiness: education progress','Financial',10,150),
  ('Q2','Quarterly review: patterns and pruning','Personal',10,160),
  ('Q3','Set Q3 "Big Move"','Personal',10,170),
  ('Q3','Career checkpoint: comp/promotion conversation prep','Career',10,180),
  ('Q3','Financial checkpoint: emergency buffer progress','Financial',10,190),
  ('Q3','Trading checkpoint: refine or simplify system','Financial',10,200),
  ('Q3','Business checkpoint: stabilize ops','Business',10,210),
  ('Q3','Running checkpoint: 10K ready or half prep started','Health',10,220),
  ('Q3','Real estate readiness: credit/reserves check','Financial',10,230),
  ('Q3','Quarterly review: what''s working vs delusion','Personal',10,240),
  ('Q4','Set Q4 "Big Move" (year-end push)','Personal',10,250),
  ('Q4','Career checkpoint: documented wins compiled','Career',10,260),
  ('Q4','Financial checkpoint: year-end debt/savings status','Financial',10,270),
  ('Q4','Trading checkpoint: full year process review','Financial',10,280),
  ('Q4','Business checkpoint: next-year business plan','Business',10,290),
  ('Q4','Running checkpoint: half marathon ready/completed','Health',10,300),
  ('Q4','Real estate readiness: 2027 action plan','Financial',10,310),
  ('Annual','Hit capstone level in tracker by year-end','Personal',25,320),
  ('Annual','Consistent training all year (no month <8 workouts)','Health',25,330),
  ('Annual','Complete a 5K race (registered event)','Health',25,340),
  ('Annual','Build half marathon base or complete race','Health',25,350),
  ('Annual','Reach a healthy weight goal','Health',25,360),
  ('Annual','Maintain budget + tracking all 12 months','Financial',25,370),
  ('Annual','Meaningful debt reduction (target TBD)','Financial',25,380),
  ('Annual','Progress toward 3-month emergency buffer','Financial',25,390),
  ('Annual','Reach an income target','Career',25,400),
  ('Annual','Execute one leadership initiative (documented)','Career',25,410),
  ('Annual','Have comp/promotion conversation with plan','Career',25,420),
  ('Annual','Trading: written plan + consistent journaling','Financial',25,430),
  ('Annual','Side business: launch MVP + stabilize basics','Business',25,440),
  ('Annual','12 meaningful adventures (1/month)','Personal',25,450),
  ('Annual','12 home improvements (1/month)','Personal',25,460),
  ('Annual','Dream home: advance readiness (research/savings)','Financial',25,470),
  ('Annual','Language: maintain practice (bonus goal)','Personal',25,480);

INSERT OR REPLACE INTO meta (key, value, updated_at) VALUES ('schema_version', '1.6', strftime('%s','now'));
