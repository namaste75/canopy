/**
 * /api/data/* — read endpoints for the dashboard frontend.
 *
 * These are intentionally simple SELECTs. As we wire up more sections,
 * we add more endpoints here rather than letting the frontend touch SQLite.
 */

import { Router } from 'express';
import { getDb } from '../db.js';

const router = Router();

router.get('/weather', (req, res) => {
  const db = getDb();
  const current = db.prepare('SELECT * FROM weather_current ORDER BY fetched_at DESC LIMIT 1').get();
  const hourly = db.prepare(`
    SELECT * FROM weather_hourly
     WHERE hour_ts >= strftime('%s','now') - 3600
     ORDER BY hour_ts ASC
     LIMIT 12
  `).all();
  res.json({ current: current || null, hourly });
});

router.get('/market', (req, res) => {
  const db = getDb();
  const quotes = db.prepare(`
    SELECT q.*, w.display_order, w.show_on_ticker, w.show_on_briefing
      FROM market_quotes q
      JOIN watchlist w ON w.symbol = q.symbol
     ORDER BY w.display_order
  `).all();
  res.json({ quotes });
});

router.get('/news', (req, res) => {
  const db = getDb();
  const category = req.query.category;
  const limit = Math.min(parseInt(req.query.limit) || 20, 100);

  const query = category
    ? db.prepare(`SELECT * FROM news WHERE category=? ORDER BY COALESCE(published_at, fetched_at) DESC LIMIT ?`)
    : db.prepare(`SELECT * FROM news ORDER BY COALESCE(published_at, fetched_at) DESC LIMIT ?`);
  const rows = category ? query.all(category, limit) : query.all(limit);
  res.json({ articles: rows });
});

router.get('/watchlist', (req, res) => {
  const db = getDb();
  const items = db.prepare('SELECT * FROM watchlist ORDER BY display_order').all();
  res.json({ items });
});

router.get('/gas', (req, res) => {
  const db = getDb();
  let history = [];
  try {
    history = db.prepare('SELECT period, price FROM gas_prices ORDER BY period DESC LIMIT 52').all();
  } catch { history = []; }
  if (history.length === 0) return res.json({ available: false });
  const latest = history[0];
  const prev = history[1] || null;
  const change = prev ? latest.price - prev.price : null;
  // Oldest in the window for a "vs a year ago" sense.
  const yearAgo = history[history.length - 1];
  res.json({
    available: true,
    area: 'Florida',
    price: latest.price,
    period: latest.period,
    change_week: change,
    change_week_pct: prev && prev.price ? (change / prev.price) * 100 : null,
    year_ago: yearAgo ? yearAgo.price : null,
    history: history.slice(0, 52).reverse(), // oldest→newest for sparkline
  });
});

export default router;
