/**
 * /api/quests — Quest System (Stage 1): daily logging + XP/level engine.
 *
 * XP engine matches the Life Quest Tracker Settings sheet exactly:
 *   difficulty base XP: Easy 1, Medium 2, Hard 3, Epic 5
 *   cadence multipliers already baked into each quest's base_xp in the
 *   library (weekly/monthly quests carry their full XP), so we award base_xp.
 *   Levels: cumulative XP, level N requires sum of (100 * 1.5^(k-2)) ... we
 *   compute level from total XP using base 100 and scaling 1.5.
 */

import { Router } from 'express';
import { getDb } from '../db.js';

const router = Router();
const now = () => Math.floor(Date.now() / 1000);

// How many days back you can log a missed quest (catch-up, not history rewrite).
const BACKDATE_LIMIT_DAYS = 14;

// ───────── period keys ─────────
function localDateStr(d = new Date()) {
  // YYYY-MM-DD in local time.
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
function isoWeekKey(d = new Date()) {
  // ISO week: YYYY-Www
  const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - dayNum + 3);
  const firstThursday = new Date(Date.UTC(date.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((date - firstThursday) / 86400000 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
  return `${date.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}
function monthKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
function periodKeyFor(cadence, d = new Date()) {
  return cadence === 'daily' ? localDateStr(d) : cadence === 'weekly' ? isoWeekKey(d) : monthKey(d);
}

// ───────── schedule applicability ─────────
// Does a daily quest's schedule include the given weekday? (0=Sun..6=Sat)
function scheduleAppliesToday(schedule, d = new Date()) {
  const dow = d.getDay(); // 0 Sun .. 6 Sat
  switch ((schedule || 'All').trim()) {
    case 'All': return true;
    case 'Weekday': return dow >= 1 && dow <= 5;
    case 'Mon-Thu': return dow >= 1 && dow <= 4;
    case 'Mon-Sat': return dow >= 1 && dow <= 6;
    case '3-4x/wk': return true; // user's discretion — always show, it's a bonus
    default: return true;
  }
}

// ───────── XP / level ─────────
function getConfig(db) {
  const rows = db.prepare('SELECT key, value FROM quest_config').all();
  const c = {};
  for (const r of rows) c[r.key] = r.value;
  return c;
}
// Total XP needed to REACH a given level (level 1 = 0 XP).
// Excel: Base XP (Level 2) = 100, scaling 1.5. So XP to go from level n to n+1
// is 100 * 1.5^(n-1). Cumulative to reach level L = sum_{k=1}^{L-1} 100*1.5^(k-1).
function levelFromXp(totalXp, base, scaling) {
  let level = 1, need = base, acc = 0;
  while (acc + need <= totalXp) {
    acc += need;
    level++;
    need = base * Math.pow(scaling, level - 1);
  }
  return { level, xpIntoLevel: totalXp - acc, xpForNext: need, xpFloor: acc };
}

function computeTotals(db) {
  const cfg = getConfig(db);
  const base = cfg.level_base_xp || 100, scaling = cfg.level_scaling || 1.5;
  const totalXp = db.prepare('SELECT COALESCE(SUM(xp_awarded),0) AS x FROM quest_logs WHERE done=1').get().x;
  const lvl = levelFromXp(totalXp, base, scaling);
  const perkPoints = Math.floor((lvl.level - 1) * (cfg.perk_points_per_level || 1));
  // Perk points spent on rewards (C24).
  let spent = 0;
  try { spent = db.prepare('SELECT COALESCE(SUM(cost),0) AS s FROM quest_reward_claims').get().s; } catch { spent = 0; }
  // Skill points = sum of XP per skill.
  const skills = db.prepare(`
    SELECT s.name, s.icon, COALESCE(SUM(l.xp_awarded),0) AS pts
      FROM quest_skills s
      LEFT JOIN quests q ON q.skill = s.name
      LEFT JOIN quest_logs l ON l.quest_id = q.id AND l.done = 1
     GROUP BY s.name ORDER BY s.display_order
  `).all();
  return {
    total_xp: Math.round(totalXp * 10) / 10,
    level: lvl.level,
    xp_into_level: Math.round(lvl.xpIntoLevel * 10) / 10,
    xp_for_next: Math.round(lvl.xpForNext * 10) / 10,
    progress_pct: lvl.xpForNext ? Math.min(100, Math.round((lvl.xpIntoLevel / lvl.xpForNext) * 100)) : 0,
    perk_points: perkPoints,
    perk_points_spent: Math.round(spent * 10) / 10,
    perk_points_available: Math.round((perkPoints - spent) * 10) / 10,
    skills: skills.map(s => ({ name: s.name, icon: s.icon, points: Math.round(s.pts * 10) / 10 })),
  };
}

// ───────── streak engine (Stage 2) ─────────
function streakMilestones(db) {
  const cfg = getConfig(db);
  return [
    { days: 7, xp: cfg.streak_7 ?? 10 },
    { days: 14, xp: cfg.streak_14 ?? 25 },
    { days: 30, xp: cfg.streak_30 ?? 75 },
    { days: 60, xp: cfg.streak_60 ?? 200 },
    { days: 90, xp: cfg.streak_90 ?? 500 },
  ];
}

// Current streak for a daily quest, SCHEDULE-AWARE: only applicable days count,
// so a Mon-Thu quest doesn't "break" over the weekend. Today not-yet-done keeps
// the streak alive (doesn't reset just because it's early in the day).
function computeStreak(db, quest) {
  if (quest.cadence !== 'daily') return 0;
  const logs = db.prepare("SELECT period_key FROM quest_logs WHERE quest_id=? AND done=1 AND period_key LIKE '____-__-__'").all(quest.id);
  const done = new Set(logs.map(l => l.period_key));
  const todayStr = localDateStr(new Date());
  let streak = 0, safety = 0;
  const cursor = new Date();
  while (safety++ < 400) {
    if (scheduleAppliesToday(quest.schedule, cursor)) {
      const ds = localDateStr(cursor);
      if (done.has(ds)) streak++;
      else if (ds === todayStr) { /* today not done yet — streak still alive */ }
      else break;
    }
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

// Longest run ever, schedule-aware.
function computeBestStreak(db, quest) {
  if (quest.cadence !== 'daily') return 0;
  const logs = db.prepare("SELECT period_key FROM quest_logs WHERE quest_id=? AND done=1 AND period_key LIKE '____-__-__' ORDER BY period_key").all(quest.id);
  if (!logs.length) return 0;
  const done = new Set(logs.map(l => l.period_key));
  const start = new Date(logs[0].period_key + 'T00:00:00');
  const today = new Date();
  let run = 0, best = 0, safety = 0;
  const cursor = new Date(start);
  while (cursor <= today && safety++ < 1000) {
    if (scheduleAppliesToday(quest.schedule, cursor)) {
      if (done.has(localDateStr(cursor))) { run++; best = Math.max(best, run); }
      else run = 0;
    }
    cursor.setDate(cursor.getDate() + 1);
  }
  return best;
}

// Award streak-milestone bonuses (once per quest+milestone, lifetime). Stored as
// quest_logs rows with a 'streak:{id}:{days}' key so they count toward total XP
// and the quest's skill, dedupe via UNIQUE(quest_id, period_key), and never
// pollute the daily grid (key isn't a date).
function awardStreakBonuses(db, quest, streak) {
  const newly = [];
  for (const m of streakMilestones(db)) {
    if (streak >= m.days) {
      const key = `streak:${quest.id}:${m.days}`;
      const exists = db.prepare('SELECT 1 FROM quest_logs WHERE quest_id=? AND period_key=?').get(quest.id, key);
      if (!exists) {
        db.prepare('INSERT INTO quest_logs (quest_id, period_key, done, xp_awarded, logged_at, source) VALUES (?,?,1,?,?,?)')
          .run(quest.id, key, m.xp, now(), 'streak');
        newly.push({ days: m.days, xp: m.xp });
      }
    }
  }
  return newly;
}

// Today's applicable quests (daily filtered by schedule) + current week's weekly + current month's monthly.
// Optional ?date=YYYY-MM-DD to view/log a past day (back-dating, capped at 14 days).
router.get('/today', (req, res) => {
  const db = getDb();
  let d = new Date();
  let backdated = false;
  if (req.query.date && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)) {
    const requested = new Date(req.query.date + 'T12:00:00');
    const todayMid = new Date(localDateStr(new Date()) + 'T12:00:00');
    const daysBack = Math.round((todayMid - requested) / 86400000);
    if (daysBack >= 0 && daysBack <= BACKDATE_LIMIT_DAYS) { d = requested; backdated = daysBack > 0; }
  }
  const dayKey = localDateStr(d), wkKey = isoWeekKey(d), moKey = monthKey(d);

  const allQuests = db.prepare('SELECT * FROM quests WHERE active=1 ORDER BY display_order').all();
  const logsForDay = db.prepare('SELECT quest_id, done FROM quest_logs WHERE period_key IN (?,?,?)').all(dayKey, wkKey, moKey);
  const doneSet = new Set(logsForDay.filter(l => l.done).map(l => l.quest_id));

  const decorate = (q) => ({
    id: q.id, name: q.name, cadence: q.cadence, difficulty: q.difficulty,
    base_xp: q.base_xp, skill: q.skill, schedule: q.schedule,
    done: doneSet.has(q.id),
    period_key: periodKeyFor(q.cadence, d),
    streak: q.cadence === 'daily' ? computeStreak(db, q) : 0,
  });

  const daily = allQuests.filter(q => q.cadence === 'daily' && scheduleAppliesToday(q.schedule, d)).map(decorate);
  const weekly = allQuests.filter(q => q.cadence === 'weekly').map(decorate);
  const monthly = allQuests.filter(q => q.cadence === 'monthly').map(decorate);

  res.json({
    date: dayKey, week: wkKey, month: moKey,
    backdated, is_today: dayKey === localDateStr(new Date()),
    backdate_limit: BACKDATE_LIMIT_DAYS,
    daily, weekly, monthly,
    totals: computeTotals(db),
  });
});

// Toggle a quest for a given period. Optional body.date (YYYY-MM-DD) back-dates
// the completion (capped at BACKDATE_LIMIT_DAYS); defaults to today.
router.post('/:id/toggle', (req, res) => {
  const db = getDb();
  const quest = db.prepare('SELECT * FROM quests WHERE id=?').get(req.params.id);
  if (!quest) return res.status(404).json({ ok: false, error: 'quest not found' });

  // Resolve the target date (for back-dating).
  let targetDate = new Date();
  if (req.body?.date && /^\d{4}-\d{2}-\d{2}$/.test(req.body.date)) {
    const requested = new Date(req.body.date + 'T12:00:00');
    const todayMid = new Date(localDateStr(new Date()) + 'T12:00:00');
    const daysBack = Math.round((todayMid - requested) / 86400000);
    if (daysBack < 0 || daysBack > BACKDATE_LIMIT_DAYS) {
      return res.status(400).json({ ok: false, error: `date must be today or within the last ${BACKDATE_LIMIT_DAYS} days` });
    }
    targetDate = requested;
  }
  const pk = periodKeyFor(quest.cadence, targetDate);

  const existing = db.prepare('SELECT * FROM quest_logs WHERE quest_id=? AND period_key=?').get(quest.id, pk);
  let done;
  if (existing && existing.done) {
    db.prepare('DELETE FROM quest_logs WHERE quest_id=? AND period_key=?').run(quest.id, pk);
    done = false;
  } else {
    db.prepare(`
      INSERT INTO quest_logs (quest_id, period_key, done, xp_awarded, logged_at, source)
      VALUES (?, ?, 1, ?, ?, ?)
      ON CONFLICT(quest_id, period_key) DO UPDATE SET done=1, xp_awarded=excluded.xp_awarded, logged_at=excluded.logged_at
    `).run(quest.id, pk, quest.base_xp, now(), req.body?.source || 'canopy');
    done = true;
  }
  // Streak + bonus awards (daily quests only). Recomputes from full history, so
  // back-filling a missed day correctly repairs the streak.
  let streak = 0, bonuses = [];
  if (quest.cadence === 'daily') {
    streak = computeStreak(db, quest);
    if (done) bonuses = awardStreakBonuses(db, quest, streak);
  }
  // Badge auto-unlock check.
  const badges_unlocked = detectBadges(db);
  res.json({ ok: true, done, xp: done ? quest.base_xp : 0, streak, bonuses, badges_unlocked, totals: computeTotals(db) });
});

// Current totals only (for lightweight polling).
router.get('/totals', (req, res) => {
  res.json(computeTotals(getDb()));
});

// Character / stats view (Stage 2): level, skill tree, perks, streaks.
router.get('/character', (req, res) => {
  const db = getDb();
  const totals = computeTotals(db);
  const dailyQuests = db.prepare("SELECT * FROM quests WHERE active=1 AND cadence='daily' ORDER BY display_order").all();
  const streaks = dailyQuests.map(q => ({
    id: q.id, name: q.name, skill: q.skill,
    current: computeStreak(db, q),
    best: computeBestStreak(db, q),
  })).sort((a, b) => b.current - a.current || b.best - a.best);

  const bonusRows = db.prepare("SELECT period_key, xp_awarded FROM quest_logs WHERE source='streak'").all();
  const streak_xp = bonusRows.reduce((s, b) => s + b.xp_awarded, 0);

  // Next milestone hint based on the highest current streak.
  const milestones = streakMilestones(db);
  const topStreak = streaks.length ? streaks[0].current : 0;
  const nextMilestone = milestones.find(m => m.days > topStreak) || null;

  res.json({
    totals,
    streaks,
    streak_xp,
    milestones,
    next_milestone: nextMilestone,
    top_streak: topStreak,
  });
});

// Read-only month grid: quest x day completion for a given month (default current).
router.get('/grid', (req, res) => {
  const db = getDb();
  const month = (req.query.month && /^\d{4}-\d{2}$/.test(req.query.month)) ? req.query.month : monthKey(new Date());
  const [y, m] = month.split('-').map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();

  const daily = db.prepare("SELECT id, name, schedule FROM quests WHERE active=1 AND cadence='daily' ORDER BY display_order").all();
  // All daily logs in this month.
  const logs = db.prepare(`
    SELECT quest_id, period_key FROM quest_logs
     WHERE done=1 AND period_key LIKE ?
  `).all(`${month}-%`);
  const logMap = {};
  for (const l of logs) logMap[`${l.quest_id}|${l.period_key}`] = true;

  const grid = daily.map(q => {
    const days = [];
    for (let day = 1; day <= daysInMonth; day++) {
      const dk = `${month}-${String(day).padStart(2, '0')}`;
      days.push(!!logMap[`${q.id}|${dk}`]);
    }
    return { id: q.id, name: q.name, days };
  });

  // Per-day totals.
  const dayTotals = [];
  for (let day = 1; day <= daysInMonth; day++) {
    const dk = `${month}-${String(day).padStart(2, '0')}`;
    dayTotals.push(daily.reduce((n, q) => n + (logMap[`${q.id}|${dk}`] ? 1 : 0), 0));
  }

  res.json({ month, days_in_month: daysInMonth, grid, day_totals: dayTotals, quest_count: daily.length });
});

// Skills read.
router.get('/skills', (req, res) => {
  res.json({ skills: computeTotals(getDb()).skills });
});

// ── GOALS (Stage 3) ──
router.get('/goals', (req, res) => {
  const db = getDb();
  const goals = db.prepare('SELECT * FROM quest_goals ORDER BY period, display_order').all();
  // Group by period, with per-period progress.
  const periods = {};
  for (const g of goals) {
    (periods[g.period] = periods[g.period] || { period: g.period, goals: [], done: 0, total: 0 });
    periods[g.period].goals.push(g);
    periods[g.period].total++;
    if (g.done) periods[g.period].done++;
  }
  // Order periods sensibly.
  const order = ['Q1', 'Q2', 'Q3', 'Q4', 'Annual'];
  const grouped = Object.values(periods).sort((a, b) => (order.indexOf(a.period) + 99) - (order.indexOf(b.period) + 99) || a.period.localeCompare(b.period));
  res.json({ groups: grouped });
});

router.post('/goals/:id/toggle', (req, res) => {
  const db = getDb();
  const goal = db.prepare('SELECT * FROM quest_goals WHERE id=?').get(parseInt(req.params.id));
  if (!goal) return res.status(404).json({ ok: false, error: 'goal not found' });
  const key = `goal:${goal.id}`;
  let done;
  if (goal.done) {
    db.prepare('UPDATE quest_goals SET done=0, done_at=NULL WHERE id=?').run(goal.id);
    db.prepare("DELETE FROM quest_logs WHERE quest_id='GOAL' AND period_key=?").run(key);
    done = false;
  } else {
    db.prepare('UPDATE quest_goals SET done=1, done_at=? WHERE id=?').run(now(), goal.id);
    db.prepare("INSERT INTO quest_logs (quest_id, period_key, done, xp_awarded, logged_at, source) VALUES ('GOAL', ?, 1, ?, ?, 'goal') ON CONFLICT(quest_id, period_key) DO UPDATE SET done=1, xp_awarded=excluded.xp_awarded")
      .run(key, goal.xp, now());
    done = true;
  }
  const badges_unlocked = detectBadges(db);
  res.json({ ok: true, done, xp: done ? goal.xp : 0, badges_unlocked, totals: computeTotals(db) });
});

router.post('/goals', (req, res) => {
  const db = getDb();
  const { period, goal, category, xp } = req.body || {};
  if (!goal || !goal.trim()) return res.status(400).json({ ok: false, error: 'goal text required' });
  const p = period || 'Q1';
  const maxOrder = db.prepare('SELECT COALESCE(MAX(display_order),0) AS m FROM quest_goals WHERE period=?').get(p).m;
  try {
    const info = db.prepare('INSERT INTO quest_goals (period, goal, category, xp, display_order) VALUES (?, ?, ?, ?, ?)')
      .run(p, goal.trim(), category || 'Personal', Number(xp) || 10, maxOrder + 10);
    res.json({ ok: true, id: info.lastInsertRowid });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message.includes('UNIQUE') ? 'that goal already exists for this period' : e.message });
  }
});

router.patch('/goals/:id', (req, res) => {
  const db = getDb();
  const g = db.prepare('SELECT * FROM quest_goals WHERE id=?').get(parseInt(req.params.id));
  if (!g) return res.status(404).json({ ok: false, error: 'goal not found' });
  const { period, goal, category, xp } = req.body || {};
  db.prepare('UPDATE quest_goals SET period=?, goal=?, category=?, xp=? WHERE id=?').run(
    period || g.period, (goal && goal.trim()) ? goal.trim() : g.goal,
    category || g.category, (xp !== undefined && Number.isFinite(Number(xp))) ? Number(xp) : g.xp, g.id);
  res.json({ ok: true });
});

router.delete('/goals/:id', (req, res) => {
  const db = getDb();
  const id = parseInt(req.params.id);
  // If it was done, its XP log stays (earned stays earned).
  db.prepare('DELETE FROM quest_goals WHERE id=?').run(id);
  res.json({ ok: true });
});

// ── BADGES (Stage 3) ──
router.get('/badges', (req, res) => {
  const db = getDb();
  detectBadges(db); // catch up any newly-earned
  const badges = db.prepare('SELECT * FROM quest_badges ORDER BY unlocked DESC, id').all()
    .map(b => ({ ...b, unlocked: !!b.unlocked, manual: MANUAL_BADGES.has(b.name) }));
  const earned = badges.filter(b => b.unlocked).length;
  res.json({ badges, earned, total: badges.length });
});

// Manual unlock/relock for badges that can't be auto-detected.
router.post('/badges/:id/toggle', (req, res) => {
  const db = getDb();
  const b = db.prepare('SELECT * FROM quest_badges WHERE id=?').get(parseInt(req.params.id));
  if (!b) return res.status(404).json({ ok: false, error: 'badge not found' });
  if (b.unlocked) {
    db.prepare('UPDATE quest_badges SET unlocked=0, unlocked_at=NULL WHERE id=?').run(b.id);
    // XP from the badge stays earned (the badge:{id} log remains), consistent with our rule.
    res.json({ ok: true, unlocked: false });
  } else {
    db.prepare('UPDATE quest_badges SET unlocked=1, unlocked_at=? WHERE id=?').run(now(), b.id);
    awardBadgeXp(db, b);
    res.json({ ok: true, unlocked: true, totals: computeTotals(db) });
  }
});

// ── ANALYTICS (Stage 3) ──
router.get('/analytics', (req, res) => {
  const db = getDb();
  const totals = computeTotals(db);
  // Monthly XP by when it was earned (logged_at), all sources.
  const monthly = db.prepare(`
    SELECT strftime('%Y-%m', logged_at, 'unixepoch', 'localtime') AS mo,
           SUM(xp_awarded) AS xp, COUNT(*) AS n
      FROM quest_logs WHERE done=1 AND logged_at > 0
     GROUP BY mo ORDER BY mo
  `).all();
  const trackingDays = db.prepare("SELECT COUNT(DISTINCT period_key) AS n FROM quest_logs WHERE done=1 AND period_key LIKE '____-__-__'").get().n;
  const dailyDone = db.prepare("SELECT COUNT(*) AS n FROM quest_logs WHERE done=1 AND period_key LIKE '____-__-__'").get().n;
  const dailyQuests = db.prepare("SELECT * FROM quests WHERE cadence='daily'").all();
  let bestStreak = 0, bestName = null;
  for (const q of dailyQuests) { const b = computeBestStreak(db, q); if (b > bestStreak) { bestStreak = b; bestName = q.name; } }
  const { perfectDays } = computePerfect(db, dailyQuests);
  const goalsDone = db.prepare('SELECT COUNT(*) AS n FROM quest_goals WHERE done=1').get().n;
  const goalsTotal = db.prepare('SELECT COUNT(*) AS n FROM quest_goals').get().n;
  const badgesEarned = db.prepare('SELECT COUNT(*) AS n FROM quest_badges WHERE unlocked=1').get().n;

  res.json({
    level: totals.level, total_xp: totals.total_xp,
    skills: totals.skills,
    monthly,
    tracking_days: trackingDays,
    daily_completions: dailyDone,
    perfect_days: perfectDays,
    best_streak: bestStreak, best_streak_name: bestName,
    goals_done: goalsDone, goals_total: goalsTotal,
    badges_earned: badgesEarned,
    streak_xp: db.prepare("SELECT COALESCE(SUM(xp_awarded),0) AS x FROM quest_logs WHERE source='streak'").get().x,
    badge_xp: db.prepare("SELECT COALESCE(SUM(xp_awarded),0) AS x FROM quest_logs WHERE source='badge'").get().x,
    goal_xp: db.prepare("SELECT COALESCE(SUM(xp_awarded),0) AS x FROM quest_logs WHERE source='goal'").get().x,
  });
});

// ───────── quest management (C22) — past XP stays earned ─────────

const VALID_CADENCE = ['daily', 'weekly', 'monthly'];
const VALID_DIFFICULTY = ['Easy', 'Medium', 'Hard', 'Epic'];
const VALID_SCHEDULE = ['All', 'Weekday', 'Mon-Thu', 'Mon-Sat', '3-4x/wk'];

// Map difficulty + cadence to base XP using the config (Easy 1 / Med 2 / Hard 3 /
// Epic 5, then weekly x3, monthly x5 — matching the seeded library's values).
function xpForDifficulty(db, difficulty, cadence) {
  const cfg = getConfig(db);
  const baseMap = { Easy: cfg.xp_easy ?? 1, Medium: cfg.xp_medium ?? 2, Hard: cfg.xp_hard ?? 3, Epic: cfg.xp_epic ?? 5 };
  const base = baseMap[difficulty] ?? 2;
  const mult = cadence === 'weekly' ? (cfg.mult_weekly ?? 3) : cadence === 'monthly' ? (cfg.mult_monthly ?? 5) : 1;
  return base * mult;
}

// Generate the next quest id for a cadence (D14, W11, M13, ...).
function nextQuestId(db, cadence) {
  const prefix = cadence === 'daily' ? 'D' : cadence === 'weekly' ? 'W' : 'M';
  const rows = db.prepare(`SELECT id FROM quests WHERE id LIKE ?`).all(`${prefix}%`);
  let max = 0;
  for (const r of rows) {
    const n = parseInt(r.id.slice(1));
    if (Number.isFinite(n) && n > max) max = n;
  }
  return `${prefix}${String(max + 1).padStart(2, '0')}`;
}

router.post('/', (req, res) => {
  const db = getDb();
  const { name, cadence, difficulty, skill, schedule } = req.body || {};
  if (!name || !name.trim()) return res.status(400).json({ ok: false, error: 'name required' });
  if (!VALID_CADENCE.includes(cadence)) return res.status(400).json({ ok: false, error: 'invalid cadence' });
  const diff = VALID_DIFFICULTY.includes(difficulty) ? difficulty : 'Medium';
  const sched = VALID_SCHEDULE.includes(schedule) ? schedule : 'All';
  const skl = skill || 'Discipline';
  const id = nextQuestId(db, cadence);
  const base_xp = xpForDifficulty(db, diff, cadence);
  const maxOrder = db.prepare('SELECT COALESCE(MAX(display_order),0) AS m FROM quests').get().m;
  db.prepare(`
    INSERT INTO quests (id, name, cadence, difficulty, base_xp, skill, schedule, active, display_order)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
  `).run(id, name.trim(), cadence, diff, base_xp, skl, sched, maxOrder + 10);
  res.json({ ok: true, id, base_xp });
});

router.patch('/:id', (req, res) => {
  const db = getDb();
  const quest = db.prepare('SELECT * FROM quests WHERE id=?').get(req.params.id);
  if (!quest) return res.status(404).json({ ok: false, error: 'quest not found' });
  const { name, difficulty, skill, schedule, active } = req.body || {};

  const newDiff = (difficulty && VALID_DIFFICULTY.includes(difficulty)) ? difficulty : quest.difficulty;
  const newSched = (schedule && VALID_SCHEDULE.includes(schedule)) ? schedule : quest.schedule;
  const newSkill = skill || quest.skill;
  const newName = (name && name.trim()) ? name.trim() : quest.name;
  const newActive = active === undefined ? quest.active : (active ? 1 : 0);
  // Recompute base_xp only if difficulty changed. Past logs keep their xp_awarded
  // (we never touch quest_logs), so only FUTURE completions use the new value.
  const newXp = difficulty && difficulty !== quest.difficulty
    ? xpForDifficulty(db, newDiff, quest.cadence)
    : quest.base_xp;

  db.prepare(`
    UPDATE quests SET name=?, difficulty=?, base_xp=?, skill=?, schedule=?, active=? WHERE id=?
  `).run(newName, newDiff, newXp, newSkill, newSched, newActive, quest.id);
  res.json({ ok: true, base_xp: newXp });
});

router.delete('/:id', (req, res) => {
  const db = getDb();
  const quest = db.prepare('SELECT * FROM quests WHERE id=?').get(req.params.id);
  if (!quest) return res.status(404).json({ ok: false, error: 'quest not found' });
  // Past XP stays earned: we DELETE the quest definition but LEAVE quest_logs
  // intact, so historical totals and the level/skills don't shift.
  db.prepare('DELETE FROM quests WHERE id=?').run(quest.id);
  res.json({ ok: true, note: 'Quest removed; past completions and their XP are preserved.' });
});

// Full library list (for management view — includes inactive).
router.get('/library', (req, res) => {
  const db = getDb();
  const quests = db.prepare('SELECT * FROM quests ORDER BY cadence, display_order').all();
  const byCadence = { daily: [], weekly: [], monthly: [] };
  for (const q of quests) (byCadence[q.cadence] || (byCadence[q.cadence] = [])).push(q);
  res.json(byCadence);
});

// ───────── badges auto-unlock (Stage 3) ─────────

// Count days where every applicable daily quest was completed (perfect days),
// and months with >=28 perfect days (pragmatic "perfect month").
function computePerfect(db, dailyQuests) {
  const rows = db.prepare("SELECT quest_id, period_key FROM quest_logs WHERE done=1 AND period_key LIKE '____-__-__'").all();
  const doneByDate = {};
  for (const r of rows) (doneByDate[r.period_key] = doneByDate[r.period_key] || new Set()).add(r.quest_id);
  let perfectDays = 0;
  const monthPerfect = {};
  for (const date of Object.keys(doneByDate)) {
    const d = new Date(date + 'T00:00:00');
    const applicable = dailyQuests.filter(q => q.active && scheduleAppliesToday(q.schedule, d));
    if (!applicable.length) continue;
    const done = doneByDate[date];
    if (applicable.every(q => done.has(q.id))) {
      perfectDays++;
      const mk = date.slice(0, 7);
      monthPerfect[mk] = (monthPerfect[mk] || 0) + 1;
    }
  }
  const perfectMonths = Object.values(monthPerfect).filter(n => n >= 28).length;
  return { perfectDays, perfectMonths };
}

function badgeMetrics(db) {
  const totals = computeTotals(db);
  const trackingDays = db.prepare("SELECT COUNT(DISTINCT period_key) AS n FROM quest_logs WHERE done=1 AND period_key LIKE '____-__-__'").get().n;
  const totalCompletions = db.prepare("SELECT COUNT(*) AS n FROM quest_logs WHERE done=1 AND period_key LIKE '____-__-__'").get().n;
  const dailyQuests = db.prepare("SELECT * FROM quests WHERE cadence='daily'").all();
  const bestByQuest = {}; let anyBest = 0;
  for (const q of dailyQuests) { const b = computeBestStreak(db, q); bestByQuest[q.id] = b; anyBest = Math.max(anyBest, b); }
  const discQuests = dailyQuests.filter(q => q.skill === 'Discipline' && q.active);
  const allDisc30 = discQuests.length > 0 && discQuests.every(q => (bestByQuest[q.id] || 0) >= 30);
  const annualDone = db.prepare("SELECT COUNT(*) AS n FROM quest_goals WHERE period='Annual' AND done=1").get().n;
  const finTotal = db.prepare("SELECT COUNT(*) AS n FROM quest_goals WHERE category='Financial'").get().n;
  const finDone = db.prepare("SELECT COUNT(*) AS n FROM quest_goals WHERE category='Financial' AND done=1").get().n;
  const allFinancialDone = finTotal > 0 && finDone === finTotal;
  const { perfectDays, perfectMonths } = computePerfect(db, dailyQuests);
  return { level: totals.level, total_xp: totals.total_xp, trackingDays, totalCompletions, bestByQuest, anyBest, allDisc30, annualDone, allFinancialDone, perfectDays, perfectMonths };
}

// Names that can't be auto-detected from available data (no book/meditation
// tracking, no 'relationship' category) — these stay manual.
const MANUAL_BADGES = new Set(['Bookworm', 'Zen Master', 'Relationship Pro']);

function detectBadges(db) {
  const m = badgeMetrics(db);
  const rules = {
    'First Steps': m.totalCompletions >= 1,
    'Week Warrior': m.trackingDays >= 7,
    'Month Master': m.trackingDays >= 30,
    'Year Champion': m.trackingDays >= 365,
    'On Fire': m.anyBest >= 30,
    'Streak Legend': m.anyBest >= 90,
    'Fitness Fanatic': (m.bestByQuest['D01'] || 0) >= 60,
    'Early Bird': (m.bestByQuest['D09'] || 0) >= 30,
    'Iron Will': m.perfectDays >= 7,
    'Perfect Month': m.perfectMonths >= 1,
    'Goal Crusher': m.annualDone >= 10,
    'Money Wise': m.allFinancialDone,
    'Level 10': m.level >= 10,
    'Level 25': m.level >= 25,
    'Level 50': m.level >= 50,
    'Forest Guardian': m.total_xp >= 10000,
    'Discipline Master': m.allDisc30,
  };
  const newly = [];
  for (const b of db.prepare('SELECT * FROM quest_badges WHERE unlocked=0').all()) {
    if (rules[b.name] === true) {
      db.prepare('UPDATE quest_badges SET unlocked=1, unlocked_at=? WHERE id=?').run(now(), b.id);
      awardBadgeXp(db, b);
      newly.push({ emoji: b.emoji, name: b.name, xp_bonus: b.xp_bonus });
    }
  }
  return newly;
}

function awardBadgeXp(db, badge) {
  if (!(badge.xp_bonus > 0)) return;
  const key = `badge:${badge.id}`;
  const exists = db.prepare("SELECT 1 FROM quest_logs WHERE quest_id='BADGE' AND period_key=?").get(key);
  if (!exists) {
    db.prepare("INSERT INTO quest_logs (quest_id, period_key, done, xp_awarded, logged_at, source) VALUES ('BADGE', ?, 1, ?, ?, 'badge')")
      .run(key, badge.xp_bonus, now());
  }
}

// ───────── rewards / perks (C24) ─────────

const REWARD_CATEGORIES = ['Recharge', 'Experiences', 'Stuff', 'Entertainment', 'Self-investment', 'Milestone'];

router.get('/rewards', (req, res) => {
  const db = getDb();
  const totals = computeTotals(db);
  const available = totals.perk_points_available;
  const rewards = db.prepare('SELECT * FROM quest_rewards WHERE active=1 ORDER BY display_order').all();
  // Claim counts per reward.
  const claimCounts = {};
  for (const row of db.prepare('SELECT reward_id, COUNT(*) AS n FROM quest_reward_claims GROUP BY reward_id').all()) {
    claimCounts[row.reward_id] = row.n;
  }
  const decorated = rewards.map(r => {
    const claims = claimCounts[r.id] || 0;
    const claimed_out = !r.repeatable && claims > 0;
    return {
      id: r.id, name: r.name, description: r.description, category: r.category,
      cost: r.cost, repeatable: !!r.repeatable, icon: r.icon,
      claims, claimed_out,
      affordable: available >= r.cost && !claimed_out,
    };
  });
  res.json({ rewards: decorated, available, earned: totals.perk_points, spent: totals.perk_points_spent, categories: REWARD_CATEGORIES });
});

router.post('/rewards/:id/claim', (req, res) => {
  const db = getDb();
  const reward = db.prepare('SELECT * FROM quest_rewards WHERE id=? AND active=1').get(parseInt(req.params.id));
  if (!reward) return res.status(404).json({ ok: false, error: 'reward not found' });
  const totals = computeTotals(db);
  if (totals.perk_points_available < reward.cost) {
    return res.status(400).json({ ok: false, error: 'not enough perk points', available: totals.perk_points_available, cost: reward.cost });
  }
  if (!reward.repeatable) {
    const prior = db.prepare('SELECT COUNT(*) AS n FROM quest_reward_claims WHERE reward_id=?').get(reward.id).n;
    if (prior > 0) return res.status(400).json({ ok: false, error: 'one-time reward already claimed' });
  }
  db.prepare(`
    INSERT INTO quest_reward_claims (reward_id, reward_name, cost, claimed_at) VALUES (?, ?, ?, ?)
  `).run(reward.id, reward.name, reward.cost, now());
  res.json({ ok: true, claimed: reward.name, cost: reward.cost, totals: computeTotals(db) });
});

router.get('/rewards/claims', (req, res) => {
  const db = getDb();
  const claims = db.prepare('SELECT * FROM quest_reward_claims ORDER BY claimed_at DESC LIMIT 30').all();
  res.json({ claims });
});

router.post('/rewards', (req, res) => {
  const db = getDb();
  const { name, description, category, cost, repeatable, icon } = req.body || {};
  if (!name || !name.trim()) return res.status(400).json({ ok: false, error: 'name required' });
  const cat = REWARD_CATEGORIES.includes(category) ? category : 'Stuff';
  const c = Number(cost);
  if (!Number.isFinite(c) || c < 0) return res.status(400).json({ ok: false, error: 'valid cost required' });
  const maxOrder = db.prepare('SELECT COALESCE(MAX(display_order),0) AS m FROM quest_rewards').get().m;
  try {
    const info = db.prepare(`
      INSERT INTO quest_rewards (name, description, category, cost, repeatable, icon, display_order, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(name.trim(), description || null, cat, c, repeatable === false ? 0 : 1, icon || '🎁', maxOrder + 10, now());
    res.json({ ok: true, id: info.lastInsertRowid });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message.includes('UNIQUE') ? 'a reward with that name already exists' : e.message });
  }
});

router.patch('/rewards/:id', (req, res) => {
  const db = getDb();
  const reward = db.prepare('SELECT * FROM quest_rewards WHERE id=?').get(parseInt(req.params.id));
  if (!reward) return res.status(404).json({ ok: false, error: 'reward not found' });
  const { name, description, category, cost, repeatable, icon } = req.body || {};
  const newName = (name && name.trim()) ? name.trim() : reward.name;
  const newCat = REWARD_CATEGORIES.includes(category) ? category : reward.category;
  const newCost = (cost !== undefined && Number.isFinite(Number(cost))) ? Number(cost) : reward.cost;
  const newRepeat = repeatable === undefined ? reward.repeatable : (repeatable ? 1 : 0);
  const newIcon = icon || reward.icon;
  const newDesc = description !== undefined ? description : reward.description;
  try {
    db.prepare('UPDATE quest_rewards SET name=?, description=?, category=?, cost=?, repeatable=?, icon=? WHERE id=?')
      .run(newName, newDesc, newCat, newCost, newRepeat, newIcon, reward.id);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message.includes('UNIQUE') ? 'a reward with that name already exists' : e.message });
  }
});

router.delete('/rewards/:id', (req, res) => {
  const db = getDb();
  // Past claims stay (they spent points that stay spent); just remove the catalog item.
  db.prepare('DELETE FROM quest_rewards WHERE id=?').run(parseInt(req.params.id));
  res.json({ ok: true });
});

export default router;
