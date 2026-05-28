/**
 * /api/insights — Phase 1 "Canopy notices things" features.
 *
 *   Decision journal:
 *     GET    /decisions            list (open + recently reviewed)
 *     POST   /decisions            log a decision
 *     POST   /decisions/:id/review record how it went
 *     DELETE /decisions/:id
 *     GET    /decisions/due        decisions ready to resurface for review
 *
 *   Anomaly digest:
 *     GET    /anomalies            today's "what's unusual" feed (computed live)
 *
 *   Celebrations:
 *     GET    /celebrations         unseen milestones (also runs detection)
 *     POST   /celebrations/seen    mark milestones acknowledged
 *
 * Anomaly + celebration detection read existing tables; nothing here
 * fabricates data, and detectors stay quiet when there isn't enough signal.
 */

import { Router } from 'express';
import { getDb } from '../db.js';

const router = Router();
const now = () => Math.floor(Date.now() / 1000);
const today = () => new Date().toISOString().slice(0, 10);

// ─────────────── DECISION JOURNAL ───────────────

router.get('/decisions', (req, res) => {
  const db = getDb();
  const rows = db.prepare(`
    SELECT * FROM decisions ORDER BY
      CASE status WHEN 'open' THEN 0 ELSE 1 END, decided_at DESC
  `).all();
  res.json({ decisions: rows });
});

router.post('/decisions', (req, res) => {
  const db = getDb();
  const { title, category, reasoning, expected_outcome, confidence, review_in_days } = req.body || {};
  if (!title || !title.trim()) return res.status(400).json({ ok: false, error: 'title required' });
  const reviewAt = review_in_days ? now() + parseInt(review_in_days) * 86400 : null;
  const info = db.prepare(`
    INSERT INTO decisions (title, category, reasoning, expected_outcome, confidence, decided_at, review_at, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'open')
  `).run(title.trim(), category || 'general', reasoning || null, expected_outcome || null,
         confidence ? parseInt(confidence) : null, now(), reviewAt);
  res.json({ ok: true, id: info.lastInsertRowid });
});

router.post('/decisions/:id/review', (req, res) => {
  const db = getDb();
  const { outcome_note, outcome_rating } = req.body || {};
  db.prepare(`
    UPDATE decisions SET reviewed_at=?, outcome_note=?, outcome_rating=?, status='reviewed' WHERE id=?
  `).run(now(), outcome_note || null, outcome_rating || null, parseInt(req.params.id));
  res.json({ ok: true });
});

router.delete('/decisions/:id', (req, res) => {
  const db = getDb();
  db.prepare('DELETE FROM decisions WHERE id=?').run(parseInt(req.params.id));
  res.json({ ok: true });
});

router.get('/decisions/due', (req, res) => {
  const db = getDb();
  const due = db.prepare(`
    SELECT * FROM decisions WHERE status='open' AND review_at IS NOT NULL AND review_at <= ?
    ORDER BY review_at ASC
  `).all(now());
  res.json({ due });
});

// ─────────────── ANOMALY DIGEST ───────────────
// Compares today/recent to typical, surfacing only genuinely notable items.

router.get('/anomalies', (req, res) => {
  const db = getDb();
  const items = [];

  // 1) Market moves — any holding/watchlist symbol that moved a lot today.
  try {
    const movers = db.prepare(`
      SELECT symbol, price, change_pct FROM market_quotes
       WHERE change_pct IS NOT NULL AND ABS(change_pct) >= 5
       ORDER BY ABS(change_pct) DESC LIMIT 5
    `).all();
    for (const m of movers) {
      items.push({
        kind: 'market', severity: Math.abs(m.change_pct) >= 10 ? 'high' : 'medium',
        icon: m.change_pct > 0 ? '📈' : '📉',
        text: `${m.symbol} ${m.change_pct > 0 ? 'up' : 'down'} ${Math.abs(m.change_pct).toFixed(1)}% today`,
        detail: `Now $${Number(m.price).toLocaleString()}`,
      });
    }
  } catch {}

  // 2) Symbol at a 30-day high/low (uses market_quote_history).
  try {
    const syms = db.prepare('SELECT symbol, price FROM market_quotes WHERE price IS NOT NULL').all();
    for (const s of syms) {
      const ext = db.prepare(`
        SELECT MAX(price) AS hi, MIN(price) AS lo, COUNT(*) AS n
          FROM market_quote_history WHERE symbol=? AND ts >= ?
      `).get(s.symbol, now() - 30 * 86400);
      if (!ext || ext.n < 10) continue; // need enough history
      if (s.price >= ext.hi) items.push({ kind: 'market', severity: 'medium', icon: '🔼', text: `${s.symbol} hit a 30-day high`, detail: `$${Number(s.price).toLocaleString()}` });
      else if (s.price <= ext.lo) items.push({ kind: 'market', severity: 'medium', icon: '🔽', text: `${s.symbol} hit a 30-day low`, detail: `$${Number(s.price).toLocaleString()}` });
    }
  } catch {}

  // 3) Habit lapse — a normally-consistent habit not logged in a while.
  try {
    const habits = db.prepare('SELECT id, name FROM habits WHERE active=1').all();
    for (const h of habits) {
      const stats = db.prepare(`
        SELECT COUNT(*) AS logged, MAX(log_date) AS last FROM habit_logs
         WHERE habit_id=? AND log_date >= ?
      `).get(h.id, new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10));
      if (!stats || stats.logged < 8) continue; // only flag habits you normally keep
      if (stats.last) {
        const daysSince = Math.floor((Date.now() - new Date(stats.last + 'T00:00:00').getTime()) / 86400000);
        if (daysSince >= 3) items.push({ kind: 'habit', severity: daysSince >= 5 ? 'high' : 'medium', icon: '⚠️', text: `No "${h.name}" logged in ${daysSince} days`, detail: `You usually keep this one up` });
      }
    }
  } catch {}

  // 4) Bill due very soon.
  try {
    const dom = new Date().getDate();
    const bills = db.prepare('SELECT name, amount, due_day FROM bills WHERE active=1 AND due_day IS NOT NULL').all();
    for (const b of bills) {
      const delta = b.due_day - dom;
      if (delta >= 0 && delta <= 2) items.push({ kind: 'bill', severity: delta === 0 ? 'high' : 'medium', icon: '💸', text: `${b.name} due ${delta === 0 ? 'today' : `in ${delta} day${delta > 1 ? 's' : ''}`}`, detail: `$${Number(b.amount).toLocaleString()}` });
    }
  } catch {}

  // 5) Net worth jump — notable day-over-day change in the latest snapshots.
  try {
    const snaps = db.prepare('SELECT total FROM networth_snapshots ORDER BY snapshot_date DESC LIMIT 2').all();
    if (snaps.length === 2 && snaps[1].total) {
      const pct = ((snaps[0].total - snaps[1].total) / snaps[1].total) * 100;
      if (Math.abs(pct) >= 3) items.push({ kind: 'networth', severity: 'medium', icon: pct > 0 ? '💹' : '📊', text: `Net worth ${pct > 0 ? 'up' : 'down'} ${Math.abs(pct).toFixed(1)}% since yesterday`, detail: `Now $${Math.round(snaps[0].total).toLocaleString()}` });
    }
  } catch {}

  // Order by severity.
  const rank = { high: 0, medium: 1, low: 2 };
  items.sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3));
  res.json({ date: today(), count: items.length, anomalies: items });
});

// ─────────────── CELEBRATIONS ───────────────

// Compute the current streak (consecutive days up to today) for a habit.
function habitStreak(db, habitId) {
  const logs = db.prepare(`
    SELECT log_date, value FROM habit_logs WHERE habit_id=? ORDER BY log_date DESC LIMIT 400
  `).all(habitId);
  if (logs.length === 0) return 0;
  const logged = new Set(logs.filter(l => l.value > 0).map(l => l.log_date));
  let streak = 0;
  let d = new Date();
  // Allow today to be unlogged yet (count from yesterday) — check today first.
  const iso = x => x.toISOString().slice(0, 10);
  if (!logged.has(iso(d))) d.setDate(d.getDate() - 1); // start from yesterday if today not yet logged
  while (logged.has(iso(d))) { streak++; d.setDate(d.getDate() - 1); }
  return streak;
}

// Detect new milestones and insert un-seen celebration rows (idempotent via ref_key).
function detectCelebrations(db) {
  const STREAK_MILESTONES = [7, 14, 30, 60, 100, 180, 365];
  const NETWORTH_MILESTONES = [50000, 100000, 250000, 500000, 1000000];

  const ins = db.prepare(`
    INSERT OR IGNORE INTO celebrations (kind, ref_key, title, detail, value, achieved_at, seen)
    VALUES (?, ?, ?, ?, ?, ?, 0)
  `);

  // Habit streaks.
  try {
    const habits = db.prepare('SELECT id, name FROM habits WHERE active=1').all();
    for (const h of habits) {
      const s = habitStreak(db, h.id);
      for (const m of STREAK_MILESTONES) {
        if (s >= m) ins.run('habit_streak', `habit:${h.id}:streak:${m}`, `${h.name} — ${m}-day streak!`, `You've kept this up ${m} days running.`, m, now());
      }
    }
  } catch {}

  // Goals reaching 100% (or 25/50/75 thresholds).
  try {
    const goals = db.prepare('SELECT id, name, current_amount, target_amount FROM goals WHERE active=1').all();
    for (const g of goals) {
      if (!g.target_amount) continue;
      const pct = (g.current_amount / g.target_amount) * 100;
      for (const m of [25, 50, 75, 100]) {
        if (pct >= m) ins.run('goal', `goal:${g.id}:pct:${m}`, m === 100 ? `Goal reached: ${g.name}!` : `${g.name} — ${m}% there`, `$${Number(g.current_amount).toLocaleString()} of $${Number(g.target_amount).toLocaleString()}`, m, now());
      }
    }
  } catch {}

  // Net worth milestones.
  try {
    const snap = db.prepare('SELECT total FROM networth_snapshots ORDER BY snapshot_date DESC LIMIT 1').get();
    if (snap && snap.total) {
      for (const m of NETWORTH_MILESTONES) {
        if (snap.total >= m) ins.run('networth', `networth:${m}`, `Net worth crossed $${m.toLocaleString()}`, `A milestone worth noting.`, m, now());
      }
    }
  } catch {}

  // Task completion milestones (lifetime done count).
  try {
    const done = db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE status='done'").get().n;
    for (const m of [10, 50, 100, 250, 500]) {
      if (done >= m) ins.run('task_milestone', `tasks:done:${m}`, `${m} tasks completed`, `Lifetime tasks knocked out.`, m, now());
    }
  } catch {}
}

router.get('/celebrations', (req, res) => {
  const db = getDb();
  detectCelebrations(db);
  const unseen = db.prepare('SELECT * FROM celebrations WHERE seen=0 ORDER BY achieved_at DESC, value DESC').all();
  const recent = db.prepare('SELECT * FROM celebrations WHERE seen=1 ORDER BY achieved_at DESC LIMIT 20').all();
  res.json({ unseen, recent });
});

router.post('/celebrations/seen', (req, res) => {
  const db = getDb();
  const { ids } = req.body || {};
  if (Array.isArray(ids) && ids.length) {
    const stmt = db.prepare('UPDATE celebrations SET seen=1 WHERE id=?');
    const tx = db.transaction(() => { for (const id of ids) stmt.run(id); });
    tx();
  } else {
    db.prepare('UPDATE celebrations SET seen=1 WHERE seen=0').run();
  }
  res.json({ ok: true });
});

// ─────────────── CORRELATIONS (Phase 2) ───────────────
//
// Looks for relationships between daily series Canopy already logs:
//   - habit completion (per habit, daily 1/0 or count)
//   - net worth daily total
//   - tasks completed per day
//   - market direction (SPY or first watchlist symbol up/down day)
//   - sleep habit specifically (if one exists) vs other series
//
// Honest by design: requires a minimum overlap window before reporting
// anything, and only surfaces correlations above a meaningfulness threshold.
// Returns {ready:false, days_needed} until there's enough data.

const MIN_CORRELATION_DAYS = 30;

function pearson(xs, ys) {
  const n = xs.length;
  if (n < 3) return null;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    const a = xs[i] - mx, b = ys[i] - my;
    num += a * b; dx += a * a; dy += b * b;
  }
  if (dx === 0 || dy === 0) return null;
  return num / Math.sqrt(dx * dy);
}

// Build a map of date -> value for a daily series.
function dailyMap(rows, dateKey, valKey) {
  const m = new Map();
  for (const r of rows) m.set(r[dateKey], Number(r[valKey]));
  return m;
}

router.get('/correlations', (req, res) => {
  const db = getDb();

  // Gather candidate daily series.
  const series = {}; // name -> Map(date->value)

  // Net worth.
  const nw = db.prepare('SELECT snapshot_date, total FROM networth_snapshots ORDER BY snapshot_date').all();
  if (nw.length) series['Net worth'] = dailyMap(nw, 'snapshot_date', 'total');

  // Tasks completed per day.
  const tc = db.prepare(`
    SELECT date(completed_at,'unixepoch','localtime') AS d, COUNT(*) AS n
      FROM tasks WHERE status='done' AND completed_at IS NOT NULL
     GROUP BY d
  `).all();
  if (tc.length) series['Tasks completed'] = dailyMap(tc, 'd', 'n');

  // Each active habit as its own series.
  const habits = db.prepare('SELECT id, name FROM habits WHERE active=1').all();
  for (const h of habits) {
    const logs = db.prepare('SELECT log_date, value FROM habit_logs WHERE habit_id=?').all(h.id);
    if (logs.length >= 10) series[h.name] = dailyMap(logs, 'log_date', 'value');
  }

  // Market direction: SPY (or first history symbol), daily close.
  const symRow = db.prepare(`SELECT symbol FROM market_quote_history WHERE symbol='SPY' LIMIT 1`).get()
    || db.prepare('SELECT symbol FROM market_quote_history LIMIT 1').get();
  if (symRow) {
    const hist = db.prepare(`
      SELECT date(ts,'unixepoch','localtime') AS d, AVG(price) AS p
        FROM market_quote_history WHERE symbol=? GROUP BY d ORDER BY d
    `).all(symRow.symbol);
    if (hist.length >= 10) series[`${symRow.symbol} price`] = dailyMap(hist, 'd', 'p');
  }

  // Determine the overlap window across all dates we have any data for.
  const allDates = new Set();
  for (const m of Object.values(series)) for (const d of m.keys()) allDates.add(d);
  const dateList = [...allDates].sort();
  const span = dateList.length;

  if (span < MIN_CORRELATION_DAYS || Object.keys(series).length < 2) {
    return res.json({
      ready: false,
      days_have: span,
      days_needed: MIN_CORRELATION_DAYS,
      series_count: Object.keys(series).length,
      note: `Correlations need at least ${MIN_CORRELATION_DAYS} days of overlapping data across two or more tracked series. Canopy has ${span} day${span===1?'':'s'} so far — keep logging and patterns will surface here.`,
    });
  }

  // Compute pairwise correlations over the shared dates of each pair.
  const names = Object.keys(series);
  const findings = [];
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      const A = series[names[i]], B = series[names[j]];
      const xs = [], ys = [];
      for (const d of dateList) {
        if (A.has(d) && B.has(d)) { xs.push(A.get(d)); ys.push(B.get(d)); }
      }
      if (xs.length < MIN_CORRELATION_DAYS) continue;
      const r = pearson(xs, ys);
      if (r == null) continue;
      if (Math.abs(r) >= 0.35) {
        findings.push({
          a: names[i], b: names[j], r: Math.round(r * 100) / 100,
          n: xs.length,
          direction: r > 0 ? 'positive' : 'negative',
          strength: Math.abs(r) >= 0.6 ? 'strong' : Math.abs(r) >= 0.45 ? 'moderate' : 'mild',
        });
      }
    }
  }
  findings.sort((a, b) => Math.abs(b.r) - Math.abs(a.r));
  res.json({ ready: true, days_have: span, findings, note: findings.length ? null : 'Enough data, but no notable correlations surfaced yet. That itself is fine — it means your tracked metrics move independently.' });
});

// ─────────────── ON THIS DAY (Phase 2) ───────────────
// Plays back what your data looked like at past intervals (1mo, 3mo, 6mo, 1yr ago).

router.get('/on-this-day', (req, res) => {
  const db = getDb();
  const intervals = [
    { label: '1 month ago', days: 30 },
    { label: '3 months ago', days: 91 },
    { label: '6 months ago', days: 182 },
    { label: '1 year ago', days: 365 },
  ];
  const out = [];
  for (const iv of intervals) {
    const target = new Date(Date.now() - iv.days * 86400000).toISOString().slice(0, 10);
    const snap = {};
    // Net worth nearest that date (within 5 days).
    const nw = db.prepare(`
      SELECT total, snapshot_date FROM networth_snapshots
       WHERE snapshot_date <= ? ORDER BY snapshot_date DESC LIMIT 1
    `).get(target);
    if (nw && Math.abs((new Date(nw.snapshot_date) - new Date(target)) / 86400000) <= 7) snap.networth = nw.total;
    // Tasks completed that day.
    const tasks = db.prepare(`
      SELECT COUNT(*) AS n FROM tasks
       WHERE status='done' AND date(completed_at,'unixepoch','localtime') = ?
    `).get(target);
    if (tasks && tasks.n > 0) snap.tasks_completed = tasks.n;
    // Habits logged that day.
    const habits = db.prepare(`
      SELECT h.name, hl.value FROM habit_logs hl JOIN habits h ON h.id=hl.habit_id
       WHERE hl.log_date = ?
    `).all(target);
    if (habits.length) snap.habits = habits.map(h => h.name);
    // Only include the interval if we actually have data and it's in range.
    if (Object.keys(snap).length) out.push({ ...iv, date: target, snapshot: snap });
  }
  const earliest = db.prepare('SELECT MIN(snapshot_date) AS d FROM networth_snapshots').get();
  res.json({
    entries: out,
    note: out.length ? null : 'Nothing to play back yet — this fills in as Canopy accumulates daily history. Your first "1 month ago" entry appears about a month after you started logging.',
    tracking_since: earliest?.d || null,
  });
});

// ─────────────── CANOPY WRAPPED (Phase 2) ───────────────
// Year-in-review (or any date range). Designed for year-end but previewable anytime.

router.get('/wrapped', (req, res) => {
  const db = getDb();
  const year = parseInt(req.query.year) || new Date().getFullYear();
  const start = `${year}-01-01`, end = `${year}-12-31`;
  const startTs = Math.floor(new Date(start).getTime() / 1000);
  const endTs = Math.floor(new Date(`${year}-12-31T23:59:59`).getTime() / 1000);

  const stats = { year };

  // Tasks completed.
  const tasks = db.prepare(`
    SELECT COUNT(*) AS n FROM tasks WHERE status='done' AND completed_at BETWEEN ? AND ?
  `).get(startTs, endTs);
  stats.tasks_completed = tasks?.n || 0;

  // Top project by completed tasks.
  const topProj = db.prepare(`
    SELECT project, COUNT(*) AS n FROM tasks
     WHERE status='done' AND completed_at BETWEEN ? AND ? AND project IS NOT NULL
     GROUP BY project ORDER BY n DESC LIMIT 1
  `).get(startTs, endTs);
  if (topProj) stats.top_project = { name: topProj.project, count: topProj.n };

  // Habits: total logs + best streak per habit.
  const habitLogs = db.prepare(`
    SELECT COUNT(*) AS n FROM habit_logs WHERE log_date BETWEEN ? AND ?
  `).get(start, end);
  stats.habit_logs = habitLogs?.n || 0;

  const habits = db.prepare('SELECT id, name FROM habits WHERE active=1').all();
  let bestStreak = { name: null, days: 0 };
  for (const h of habits) {
    const days = db.prepare(`
      SELECT log_date FROM habit_logs WHERE habit_id=? AND log_date BETWEEN ? AND ? ORDER BY log_date
    `).all(h.id, start, end).map(r => r.log_date);
    // longest consecutive run
    let run = 0, best = 0, prev = null;
    for (const d of days) {
      if (prev && (new Date(d) - new Date(prev)) === 86400000) run++;
      else run = 1;
      best = Math.max(best, run); prev = d;
    }
    if (best > bestStreak.days) bestStreak = { name: h.name, days: best };
  }
  if (bestStreak.name) stats.best_streak = bestStreak;

  // Net worth change across the year.
  const nwStart = db.prepare(`SELECT total FROM networth_snapshots WHERE snapshot_date >= ? ORDER BY snapshot_date ASC LIMIT 1`).get(start);
  const nwEnd = db.prepare(`SELECT total FROM networth_snapshots WHERE snapshot_date <= ? ORDER BY snapshot_date DESC LIMIT 1`).get(end);
  if (nwStart && nwEnd) {
    stats.networth_start = nwStart.total;
    stats.networth_end = nwEnd.total;
    stats.networth_change = nwEnd.total - nwStart.total;
    stats.networth_change_pct = nwStart.total ? ((nwEnd.total - nwStart.total) / nwStart.total) * 100 : null;
  }

  // Recipes cooked.
  const cooked = db.prepare(`SELECT COUNT(*) AS n FROM recipes WHERE last_cooked_at BETWEEN ? AND ?`).get(startTs, endTs);
  stats.recipes_cooked = cooked?.n || 0;

  // Most-volatile holding (most 30-day-high/low events would need history; use simple count of price points).
  // Decisions logged + reviewed.
  const decisions = db.prepare(`SELECT COUNT(*) AS n FROM decisions WHERE decided_at BETWEEN ? AND ?`).get(startTs, endTs);
  stats.decisions_logged = decisions?.n || 0;

  // Celebrations earned.
  const celebs = db.prepare(`SELECT COUNT(*) AS n FROM celebrations WHERE achieved_at BETWEEN ? AND ?`).get(startTs, endTs);
  stats.milestones = celebs?.n || 0;

  // Honest data-sufficiency note.
  const dataPoints = stats.tasks_completed + stats.habit_logs + (stats.networth_start ? 1 : 0);
  stats.sparse = dataPoints < 20;
  stats.note = stats.sparse
    ? 'This is a preview — Canopy Wrapped is designed for year-end, and gets richer as a full year of data accumulates. Right now it reflects the weeks since you started.'
    : null;

  res.json({ wrapped: stats });
});

export default router;
