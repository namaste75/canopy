/**
 * /api/habits — habit tracking with dated logs.
 *
 * Both the Personal Growth page and George write through these endpoints.
 * Every log is a dated row (one per habit per day), so streaks, completion
 * rates, and the Excel history tab all derive from real data.
 */

import { Router } from 'express';
import { getDb } from '../db.js';

const router = Router();
const now = () => Math.floor(Date.now() / 1000);

// Local YYYY-MM-DD for "today" in Canopy's timezone.
function todayStr() {
  const tz = process.env.CANOPY_TIMEZONE || 'America/New_York';
  return new Date().toLocaleDateString('en-CA', { timeZone: tz });
}

// Date string N days ago.
function dateStrDaysAgo(n) {
  const tz = process.env.CANOPY_TIMEZONE || 'America/New_York';
  const d = new Date(Date.now() - n * 86400000);
  return d.toLocaleDateString('en-CA', { timeZone: tz });
}

// Compute current streak of consecutive met-days ending today (or yesterday).
function computeStreak(db, habit) {
  const logs = db.prepare(`
    SELECT log_date, value FROM habit_logs WHERE habit_id = ? ORDER BY log_date DESC LIMIT 400
  `).all(habit.id);
  const byDate = new Map(logs.map(l => [l.log_date, l.value]));

  const isMet = (val) => {
    if (val == null) return false;
    if (habit.type === 'count') return val >= (habit.target || 1);
    return val >= 1;
  };

  let streak = 0;
  // Allow streak to count from today if logged, else from yesterday (grace for "not yet today").
  let startOffset = byDate.has(todayStr()) && isMet(byDate.get(todayStr())) ? 0 : 1;
  for (let i = startOffset; i < 400; i++) {
    const d = dateStrDaysAgo(i);
    const v = byDate.get(d);
    if (v != null && isMet(v)) streak++;
    else break;
  }
  return streak;
}

// 30-day completion rate.
function computeRate(db, habit) {
  const cutoff = dateStrDaysAgo(30);
  const logs = db.prepare(`
    SELECT log_date, value FROM habit_logs WHERE habit_id = ? AND log_date >= ?
  `).all(habit.id, cutoff);
  const isMet = (val) => habit.type === 'count' ? val >= (habit.target || 1) : val >= 1;
  const met = logs.filter(l => isMet(l.value)).length;
  return { met, days: 30, pct: Math.round((met / 30) * 100) };
}

// Last 14 days of values for the mini history strip.
function recentHistory(db, habit) {
  const out = [];
  const logs = db.prepare(`
    SELECT log_date, value FROM habit_logs WHERE habit_id = ? AND log_date >= ?
  `).all(habit.id, dateStrDaysAgo(13));
  const byDate = new Map(logs.map(l => [l.log_date, l.value]));
  for (let i = 13; i >= 0; i--) {
    const d = dateStrDaysAgo(i);
    const v = byDate.get(d) ?? null;
    const met = v != null && (habit.type === 'count' ? v >= (habit.target || 1) : v >= 1);
    out.push({ date: d, value: v, met });
  }
  return out;
}

// List habits with today's value + stats.
router.get('/', (req, res) => {
  const db = getDb();
  const habits = db.prepare(`SELECT * FROM habits WHERE active=1 ORDER BY display_order`).all();
  const today = todayStr();

  const enriched = habits.map(h => {
    const todayLog = db.prepare(`SELECT value FROM habit_logs WHERE habit_id=? AND log_date=?`).get(h.id, today);
    const todayValue = todayLog ? todayLog.value : (h.type === 'count' ? 0 : 0);
    const met = h.type === 'count' ? todayValue >= (h.target || 1) : todayValue >= 1;
    return {
      ...h,
      today_value: todayValue,
      today_met: met,
      streak: computeStreak(db, h),
      rate: computeRate(db, h),
      history: recentHistory(db, h),
    };
  });

  // Summary: how many of today's habits are met.
  const metToday = enriched.filter(h => h.today_met).length;
  res.json({
    today,
    summary: { total: enriched.length, met_today: metToday },
    habits: enriched,
  });
});

// Toggle a 'check' habit for today (or any date via body.date).
router.post('/:id/check', (req, res) => {
  const db = getDb();
  const id = parseInt(req.params.id);
  const habit = db.prepare('SELECT * FROM habits WHERE id=?').get(id);
  if (!habit) return res.status(404).json({ ok: false, error: 'not found' });

  const date = req.body?.date || todayStr();
  const existing = db.prepare('SELECT value FROM habit_logs WHERE habit_id=? AND log_date=?').get(id, date);

  if (existing && existing.value >= 1) {
    // Uncheck — remove the log row.
    db.prepare('DELETE FROM habit_logs WHERE habit_id=? AND log_date=?').run(id, date);
  } else {
    db.prepare(`
      INSERT INTO habit_logs (habit_id, log_date, value, logged_at, source)
      VALUES (?, ?, 1, ?, ?)
      ON CONFLICT(habit_id, log_date) DO UPDATE SET value=1, logged_at=excluded.logged_at, source=excluded.source
    `).run(id, date, now(), req.body?.source || 'canopy');
  }
  res.json({ ok: true });
});

// Set a 'count' habit value for today (or body.date). body.value required.
router.post('/:id/count', (req, res) => {
  const db = getDb();
  const id = parseInt(req.params.id);
  const habit = db.prepare('SELECT * FROM habits WHERE id=?').get(id);
  if (!habit) return res.status(404).json({ ok: false, error: 'not found' });

  const date = req.body?.date || todayStr();
  const value = Number(req.body?.value);
  if (!Number.isFinite(value)) return res.status(400).json({ ok: false, error: 'value required' });

  if (value <= 0) {
    db.prepare('DELETE FROM habit_logs WHERE habit_id=? AND log_date=?').run(id, date);
  } else {
    db.prepare(`
      INSERT INTO habit_logs (habit_id, log_date, value, logged_at, source)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(habit_id, log_date) DO UPDATE SET value=excluded.value, logged_at=excluded.logged_at, source=excluded.source
    `).run(id, date, value, now(), req.body?.source || 'canopy');
  }
  res.json({ ok: true });
});

// Increment a count habit by a delta (handy for "+1 glass"). body.delta default 1.
router.post('/:id/increment', (req, res) => {
  const db = getDb();
  const id = parseInt(req.params.id);
  const habit = db.prepare('SELECT * FROM habits WHERE id=?').get(id);
  if (!habit) return res.status(404).json({ ok: false, error: 'not found' });
  const date = todayStr();
  const delta = Number(req.body?.delta ?? 1);
  const existing = db.prepare('SELECT value FROM habit_logs WHERE habit_id=? AND log_date=?').get(id, date);
  const newVal = Math.max(0, (existing?.value || 0) + delta);
  if (newVal <= 0) {
    db.prepare('DELETE FROM habit_logs WHERE habit_id=? AND log_date=?').run(id, date);
  } else {
    db.prepare(`
      INSERT INTO habit_logs (habit_id, log_date, value, logged_at, source)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(habit_id, log_date) DO UPDATE SET value=excluded.value, logged_at=excluded.logged_at
    `).run(id, date, newVal, now(), req.body?.source || 'canopy');
  }
  res.json({ ok: true, value: newVal });
});

// Create a habit.
router.post('/', (req, res) => {
  const db = getDb();
  const { name, type, target, unit, cadence, color } = req.body || {};
  if (!name || !name.trim()) return res.status(400).json({ ok: false, error: 'name required' });
  const info = db.prepare(`
    INSERT INTO habits (name, type, target, unit, cadence, color, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(name.trim(), type || 'check', target || null, unit || null, cadence || 'daily', color || 'g6', now());
  res.json({ ok: true, id: info.lastInsertRowid });
});

router.delete('/:id', (req, res) => {
  const db = getDb();
  const id = parseInt(req.params.id);
  db.prepare('UPDATE habits SET active=0 WHERE id=?').run(id); // soft delete, keep history
  res.json({ ok: true });
});

export default router;
