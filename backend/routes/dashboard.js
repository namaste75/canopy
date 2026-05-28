/**
 * /api/dashboard — main dashboard data API.
 *
 * Single endpoint that returns everything the main dashboard needs.
 * The frontend renders dumb; all assembly logic lives here.
 *
 * Widgets:
 *   - portfolio    — total value, daily change, all-time P&L, movers, crypto inset
 *   - weather      — current conditions + 5-day forecast (daily aggregated from hourly)
 *   - calendar     — today's events from calendar_events
 *   - bills        — upcoming bills in the next 14 days, computed from due_day
 *   - news         — top 4 financial headlines, freshest first
 *   - goals        — top 3 active goals by display_order
 *   - quote        — daily rotating quote, same all day
 *   - ticker_top   — watchlist symbols flagged show_on_ticker
 *   - ticker_bot   — news headlines + sports stub (sports added in C4/C5)
 *   - greeting     — "Good evening, Dwight"
 */

import { Router } from 'express';
import { getDb } from '../db.js';
import { todayKey } from '../llm/anthropic.js';

const router = Router();

// ---------- helpers ----------

function greeting(now) {
  const h = now.getHours();
  if (h < 5) return 'Up early, Dwight';
  if (h < 12) return 'Good morning, Dwight';
  if (h < 17) return 'Good afternoon, Dwight';
  if (h < 21) return 'Good evening, Dwight';
  return 'Late night, Dwight';
}

// Compute the next occurrence of a monthly due_day from today.
function nextDueFromDay(dueDay) {
  if (!dueDay) return null;
  const now = new Date();
  let target = new Date(now.getFullYear(), now.getMonth(), dueDay);
  if (target < now) {
    // Already passed this month — next month.
    target = new Date(now.getFullYear(), now.getMonth() + 1, dueDay);
  }
  return Math.floor(target.getTime() / 1000);
}

// Aggregate hourly weather into daily highs/lows for 5-day forecast.
function aggregateDaily(hourly) {
  const byDay = new Map();
  for (const h of hourly) {
    const d = new Date(h.hour_ts * 1000);
    const dayKey = d.toISOString().slice(0, 10);
    if (!byDay.has(dayKey)) {
      byDay.set(dayKey, {
        date: dayKey,
        day_name: d.toLocaleDateString('en-US', { weekday: 'short' }),
        high_f: h.temp_f,
        low_f: h.temp_f,
        conditions: h.conditions,
        icon: h.icon,
        rain_max: h.rain_chance || 0,
      });
    } else {
      const d2 = byDay.get(dayKey);
      d2.high_f = Math.max(d2.high_f, h.temp_f);
      d2.low_f = Math.min(d2.low_f, h.temp_f);
      d2.rain_max = Math.max(d2.rain_max, h.rain_chance || 0);
    }
  }
  return Array.from(byDay.values()).slice(0, 5);
}

// Deterministic quote-of-the-day: same all day, rotates daily.
function pickDailyQuote(db) {
  const quotes = db.prepare(`SELECT * FROM quotes WHERE active=1 ORDER BY id`).all();
  if (quotes.length === 0) return null;
  // Expand by weight, then pick by day-of-year modulo.
  const pool = [];
  for (const q of quotes) for (let i = 0; i < (q.weight || 1); i++) pool.push(q);
  const today = new Date();
  const start = new Date(today.getFullYear(), 0, 0);
  const dayOfYear = Math.floor((today - start) / 86400000);
  return pool[dayOfYear % pool.length];
}

// ---------- widget builders ----------

function widgetPortfolio(db) {
  const positions = db.prepare(`
    SELECT p.symbol, p.shares, p.avg_cost,
           q.name, q.price, q.change_abs, q.change_pct, q.asset_class
    FROM portfolio_positions p
    LEFT JOIN market_quotes q ON q.symbol = p.symbol
    ORDER BY p.symbol
  `).all();

  let totalValue = 0, totalCost = 0, dailyChange = 0;
  const enriched = positions.map(p => {
    const value = p.price != null ? p.shares * p.price : null;
    const cost = p.shares * p.avg_cost;
    const dayChange = (p.price != null && p.change_abs != null) ? p.change_abs * p.shares : null;
    if (value != null) totalValue += value;
    totalCost += cost;
    if (dayChange != null) dailyChange += dayChange;
    return {
      symbol: p.symbol, name: p.name, shares: p.shares, avg_cost: p.avg_cost,
      price: p.price, value, day_change: dayChange,
      day_change_pct: p.change_pct, asset_class: p.asset_class,
    };
  });

  // Top movers (4) by absolute dollar impact.
  const movers = enriched
    .filter(p => p.day_change != null)
    .sort((a, b) => Math.abs(b.day_change) - Math.abs(a.day_change))
    .slice(0, 4);

  // 30-day sparkline from market_quote_history — aggregate the portfolio's
  // total value over time. We approximate by summing each day's price *
  // current shares (positions weren't held forever, but this gives shape).
  const cutoff = Math.floor(Date.now()/1000) - (30 * 86400);
  const histRows = db.prepare(`
    SELECT symbol, ts, price FROM market_quote_history
     WHERE ts >= ?
     ORDER BY ts ASC
  `).all(cutoff);

  const sharesBySym = Object.fromEntries(positions.map(p => [p.symbol, p.shares]));
  const valueByDay = new Map();
  for (const row of histRows) {
    const day = Math.floor(row.ts / 86400) * 86400;
    const shares = sharesBySym[row.symbol] || 0;
    valueByDay.set(day, (valueByDay.get(day) || 0) + row.price * shares);
  }
  const sparkline = Array.from(valueByDay.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([ts, value]) => ({ ts, value }));

  // Crypto inset.
  const btc = db.prepare(`SELECT * FROM market_quotes WHERE symbol='BTC'`).get();
  const eth = db.prepare(`SELECT * FROM market_quotes WHERE symbol='ETH'`).get();

  return {
    total_value: totalValue,
    total_cost: totalCost,
    total_pnl: totalValue - totalCost,
    total_pnl_pct: totalCost > 0 ? ((totalValue - totalCost) / totalCost) * 100 : null,
    daily_change: dailyChange,
    daily_change_pct: totalValue > 0 ? (dailyChange / (totalValue - dailyChange)) * 100 : null,
    movers,
    sparkline,
    crypto: {
      btc: btc ? { price: btc.price, change_pct: btc.change_pct } : null,
      eth: eth ? { price: eth.price, change_pct: eth.change_pct } : null,
    },
  };
}

function widgetWeather(db) {
  const cur = db.prepare(`SELECT * FROM weather_current ORDER BY fetched_at DESC LIMIT 1`).get();
  const hourly = db.prepare(`
    SELECT * FROM weather_hourly
     WHERE hour_ts >= strftime('%s','now')
     ORDER BY hour_ts ASC
     LIMIT 40
  `).all();
  return {
    location: process.env.CANOPY_LOCATION_NAME || cur?.location || null,
    current: cur ? {
      temp_f: cur.temp_f, feels_like_f: cur.feels_like_f,
      conditions: cur.conditions, description: cur.description,
      humidity: cur.humidity, wind_mph: cur.wind_mph, wind_dir: cur.wind_dir,
      high_f: cur.high_f, low_f: cur.low_f, icon: cur.icon,
      uv_index: cur.uv_index,
    } : null,
    forecast: aggregateDaily(hourly),
  };
}

function widgetCalendar(db) {
  const startOfDay = Math.floor(new Date().setHours(0,0,0,0) / 1000);
  const endOfDay = startOfDay + 86400;
  const events = db.prepare(`
    SELECT * FROM calendar_events
     WHERE starts_at >= ? AND starts_at < ?
     ORDER BY starts_at ASC
  `).all(startOfDay, endOfDay);
  return { events };
}

function widgetBills(db) {
  const allBills = db.prepare(`SELECT * FROM bills WHERE active=1`).all();
  const now = Math.floor(Date.now() / 1000);
  const horizon = now + (14 * 86400);

  const upcoming = allBills
    .map(b => ({
      ...b,
      next_due: b.due_date || nextDueFromDay(b.due_day),
    }))
    .filter(b => b.next_due && b.next_due >= now && b.next_due <= horizon)
    .sort((a, b) => a.next_due - b.next_due);

  return { upcoming };
}

function widgetNews(db) {
  const articles = db.prepare(`
    SELECT id, source, title, url, description, published_at, category, image_url
      FROM news
     WHERE category='financial' OR category='tech'
     ORDER BY COALESCE(published_at, fetched_at) DESC
     LIMIT 4
  `).all();
  return { articles };
}

function widgetGoals(db) {
  const goals = db.prepare(`
    SELECT * FROM goals WHERE active=1 ORDER BY display_order ASC LIMIT 4
  `).all();
  return {
    goals: goals.map(g => ({
      ...g,
      progress_pct: g.target_amount > 0 ? (g.current_amount / g.target_amount) * 100 : 0,
    })),
  };
}

function widgetQuote(db) {
  const q = pickDailyQuote(db);
  return q ? { id: q.id, text: q.text, author: q.author, category: q.category } : null;
}

function widgetTickerTop(db) {
  return db.prepare(`
    SELECT q.symbol, q.price, q.change_pct, q.asset_class
      FROM market_quotes q
      JOIN watchlist w ON w.symbol = q.symbol
     WHERE w.show_on_ticker = 1
     ORDER BY w.display_order
  `).all();
}

function widgetTickerBot(db) {
  // For now, just news headlines. Sports headlines added in a later phase.
  const items = db.prepare(`
    SELECT 'news' AS type, source, title, url, published_at
      FROM news
     ORDER BY COALESCE(published_at, fetched_at) DESC
     LIMIT 12
  `).all();
  return items;
}

// ---------- main route ----------

router.get('/', (req, res) => {
  const db = getDb();
  res.json({
    generated_at: Math.floor(Date.now() / 1000),
    today: todayKey(),
    greeting: greeting(new Date()),
    location: process.env.CANOPY_LOCATION_NAME || null,
    widgets: {
      portfolio: widgetPortfolio(db),
      weather: widgetWeather(db),
      calendar: widgetCalendar(db),
      bills: widgetBills(db),
      news: widgetNews(db),
      goals: widgetGoals(db),
      quote: widgetQuote(db),
      gas: widgetGas(db),
      quest: widgetQuest(db),
      on_this_day: widgetOnThisDay(db),
      sports_next: widgetSportsNext(db),
      ticker_top: widgetTickerTop(db),
      ticker_bot: widgetTickerBot(db),
    },
  });
});

// Quest snapshot: today's daily progress + level + best current streak.
function widgetQuest(db) {
  try {
    const lvl = db.prepare("SELECT value FROM meta WHERE key='schema_version'").get();
    if (!lvl) return null;
    // Total XP → level via config.
    const cfg = {};
    for (const r of db.prepare('SELECT key, value FROM quest_config').all()) cfg[r.key] = r.value;
    if (!Object.keys(cfg).length) return null;
    const totalXp = db.prepare('SELECT COALESCE(SUM(xp_awarded),0) AS x FROM quest_logs WHERE done=1').get().x;
    const base = cfg.level_base_xp || 100, scaling = cfg.level_scaling || 1.5;
    let level = 1, need = base, acc = 0;
    while (acc + need <= totalXp) { acc += need; level++; need = base * Math.pow(scaling, level - 1); }
    // Today's daily quests applicable now.
    const dow = new Date().getDay();
    const applies = (s) => { s = (s || 'All').trim(); if (s === 'All' || s === '3-4x/wk') return true; if (s === 'Weekday') return dow >= 1 && dow <= 5; if (s === 'Mon-Thu') return dow >= 1 && dow <= 4; if (s === 'Mon-Sat') return dow >= 1 && dow <= 6; return true; };
    const dailies = db.prepare("SELECT * FROM quests WHERE active=1 AND cadence='daily'").all().filter(q => applies(q.schedule));
    const todayKeyStr = new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD local
    const doneToday = db.prepare("SELECT COUNT(*) AS n FROM quest_logs WHERE done=1 AND period_key=?").get(todayKeyStr).n;
    return {
      level,
      total_xp: Math.round(totalXp * 10) / 10,
      daily_done: Math.min(doneToday, dailies.length),
      daily_total: dailies.length,
    };
  } catch { return null; }
}

// On this day: one historical event (from the Wikipedia cache the Discover page uses).
function widgetOnThisDay(db) {
  try {
    const key = `onthisday.${new Date().toISOString().slice(0, 10)}`;
    const row = db.prepare('SELECT payload FROM discover_cache WHERE key=?').get(key);
    if (!row) return null;
    const data = JSON.parse(row.payload);
    const events = (data && data.events) || (Array.isArray(data) ? data : []);
    if (!events.length) return null;
    // Prefer an event with a year; pick one deterministically per day.
    const withYear = events.filter(e => e.year && e.text);
    if (!withYear.length) return null;
    const idx = new Date().getDate() % withYear.length;
    const e = withYear[idx];
    return { year: e.year, text: e.text };
  } catch { return null; }
}

// Sports next-up: the soonest upcoming game across my teams.
function widgetSportsNext(db) {
  try {
    const nowTs = Math.floor(Date.now() / 1000);
    const g = db.prepare(`
      SELECT g.*, t.short_name AS team_short, t.display_name AS team_name
        FROM sports_games g JOIN sports_teams t ON t.id = g.team_id
       WHERE g.state != 'post' AND g.start_ts > ?
       ORDER BY g.start_ts ASC LIMIT 1
    `).get(nowTs);
    if (!g) return null;
    const mine = g.home_is_mine ? g.home_abbr : g.away_abbr;
    const opp = g.home_is_mine ? g.away_abbr : g.home_abbr;
    const home = !!g.home_is_mine;
    return {
      team: g.team_short || g.team_name,
      mine, opp, home,
      opp_name: g.home_is_mine ? g.away_name : g.home_name,
      start_ts: g.start_ts,
      event_name: g.event_name || null,
    };
  } catch { return null; }
}

// Florida gas: latest weekly price + week-over-week change + sparkline history.
function widgetGas(db) {
  let history = [];
  try { history = db.prepare('SELECT period, price FROM gas_prices ORDER BY period DESC LIMIT 26').all(); }
  catch { return null; }
  if (history.length === 0) return null;
  const latest = history[0], prev = history[1] || null;
  return {
    price: latest.price,
    period: latest.period,
    change_week: prev ? latest.price - prev.price : null,
    history: history.slice(0, 26).reverse().map(h => h.price),
  };
}

// Random quote (for the manual "give me another" switch on the dashboard).
// Weighted by quote weight; avoids repeating the passed-in current id when possible.
router.get('/quote/random', (req, res) => {
  const db = getDb();
  const exclude = req.query.exclude ? parseInt(req.query.exclude) : null;
  const quotes = db.prepare('SELECT * FROM quotes WHERE active=1').all();
  if (!quotes.length) return res.json(null);
  const pool = [];
  for (const q of quotes) {
    if (exclude && q.id === exclude && quotes.length > 1) continue;
    for (let i = 0; i < (q.weight || 1); i++) pool.push(q);
  }
  const q = pool[Math.floor(Math.random() * pool.length)] || quotes[0];
  res.json({ id: q.id, text: q.text, author: q.author, category: q.category });
});

export default router;
