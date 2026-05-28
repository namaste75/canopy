/**
 * /api/solari — assembles live Canopy data into "departure board" rows
 * for the Solari split-flap display. Pure read/aggregation over existing
 * tables and routes' data; no new external calls.
 *
 * Returns rows shaped for the flap renderer:
 *   { label, value, sub, tone }   tone: 'up'|'down'|'neutral'|'alert'
 */

import { Router } from 'express';
import { getDb } from '../db.js';

const router = Router();

router.get('/', (req, res) => {
  const db = getDb();
  const rows = [];

  // Markets — watchlist + a couple indices if present.
  let quotes = [];
  try {
    quotes = db.prepare(`
      SELECT q.symbol, q.price, q.change_pct
        FROM market_quotes q
       ORDER BY ABS(COALESCE(q.change_pct,0)) DESC
       LIMIT 8
    `).all();
  } catch { quotes = []; }
  for (const q of quotes) {
    const pct = q.change_pct;
    rows.push({
      label: q.symbol,
      value: q.price != null ? `$${Number(q.price).toLocaleString(undefined,{maximumFractionDigits:2})}` : '—',
      sub: pct != null ? `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%` : '',
      tone: pct == null ? 'neutral' : pct > 0 ? 'up' : pct < 0 ? 'down' : 'neutral',
    });
  }

  // Weather — current temp + condition.
  try {
    const w = db.prepare('SELECT temp_f, conditions FROM weather_current ORDER BY fetched_at DESC LIMIT 1').get();
    if (w) rows.push({ label: 'FT MYERS', value: w.temp_f != null ? `${Math.round(w.temp_f)}°` : '—', sub: (w.conditions||'').toUpperCase().slice(0,18), tone: 'neutral' });
  } catch {}

  // Next game from sports_games (soonest upcoming).
  try {
    const g = db.prepare(`
      SELECT home_abbr, away_abbr, home_name, away_name, home_is_mine, event_name, start_ts
        FROM sports_games
       WHERE state='pre' AND start_ts > strftime('%s','now')
       ORDER BY start_ts ASC LIMIT 1
    `).get();
    if (g) {
      const d = new Date(g.start_ts * 1000);
      const matchup = g.event_name
        ? g.event_name.toUpperCase().slice(0, 30)
        : `${(g.away_abbr||g.away_name||'').toUpperCase().slice(0,4)} @ ${(g.home_abbr||g.home_name||'').toUpperCase().slice(0,4)}`;
      rows.push({ label: 'NEXT GAME', value: matchup, sub: d.toLocaleDateString('en-US',{weekday:'short',hour:'numeric'}).toUpperCase(), tone: 'neutral' });
    }
  } catch {}

  // A headline.
  try {
    const n = db.prepare("SELECT title, source FROM news WHERE category IN ('financial','world','tech') ORDER BY COALESCE(published_at,fetched_at) DESC LIMIT 1").get();
    if (n) rows.push({ label: (n.source||'NEWS').toUpperCase().slice(0,10), value: n.title.toUpperCase().slice(0,42), sub: '', tone: 'neutral', wide: true });
  } catch {}

  // A goal progress line.
  try {
    const goal = db.prepare('SELECT name, current_amount, target_amount FROM goals WHERE active=1 ORDER BY display_order LIMIT 1').get();
    if (goal && goal.target_amount) {
      const pct = Math.round((goal.current_amount / goal.target_amount) * 100);
      rows.push({ label: goal.name.toUpperCase().slice(0,12), value: `${pct}%`, sub: `OF $${Number(goal.target_amount).toLocaleString()}`, tone: 'up' });
    }
  } catch {}

  res.json({ generated_at: Math.floor(Date.now()/1000), rows });
});

export default router;
