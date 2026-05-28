/**
 * /api/briefing — Morning Briefing data API.
 *
 * Returns everything the briefing UI needs in a single response:
 *   - panel 1: weather (greeting + current + hourly strip)
 *   - panel 2: market pre-open (key levels + LLM sentiment)
 *   - panel 3: portfolio overnight (positions, movers, total change)
 *   - panel 4: financial & market news
 *   - panel 5: world & politics news
 *
 * Each LLM call is cached per-day via llm_content. The first briefing
 * request of the day spends a few cents in Haiku tokens (market sentiment
 * + optional news curation); subsequent requests through the rest of the
 * day are free.
 */

import { Router } from 'express';
import { getDb } from '../db.js';
import { cachedGenerate, todayKey } from '../llm/anthropic.js';

const router = Router();

// ───────── helpers ─────────

function greeting(now) {
  const h = now.getHours();
  if (h < 5) return 'Up early, Dwight';
  if (h < 12) return 'Good morning, Dwight';
  if (h < 17) return 'Good afternoon, Dwight';
  if (h < 21) return 'Good evening, Dwight';
  return 'Late night, Dwight';
}

function buildWeatherPanel(db) {
  const cur = db.prepare(`SELECT * FROM weather_current ORDER BY fetched_at DESC LIMIT 1`).get();
  const hourly = db.prepare(`
    SELECT * FROM weather_hourly
     WHERE hour_ts >= strftime('%s','now') - 3600
     ORDER BY hour_ts ASC
     LIMIT 9
  `).all();

  return {
    greeting: greeting(new Date()),
    location: process.env.CANOPY_LOCATION_NAME || cur?.location || null,
    current: cur ? {
      temp_f: cur.temp_f,
      feels_like_f: cur.feels_like_f,
      conditions: cur.conditions,
      description: cur.description,
      humidity: cur.humidity,
      wind_mph: cur.wind_mph,
      wind_dir: cur.wind_dir,
      high_f: cur.high_f,
      low_f: cur.low_f,
      icon: cur.icon,
    } : null,
    hourly: hourly.map(h => ({
      hour_ts: h.hour_ts,
      temp_f: h.temp_f,
      conditions: h.conditions,
      icon: h.icon,
      rain_chance: h.rain_chance,
    })),
  };
}

function buildMarketPanel(db) {
  const keyTickers = ['SPY','QQQ','DIA','IWM'];
  const placeholders = keyTickers.map(() => '?').join(',');
  const futures = db.prepare(`
    SELECT symbol, name, price, change_abs, change_pct, fetched_at
      FROM market_quotes
     WHERE symbol IN (${placeholders})
     ORDER BY CASE symbol
       WHEN 'SPY' THEN 1 WHEN 'QQQ' THEN 2 WHEN 'DIA' THEN 3 WHEN 'IWM' THEN 4 END
  `).all(...keyTickers);
  const allQuotes = db.prepare(`SELECT symbol, name, price, change_pct FROM market_quotes`).all();
  return { futures, all_quotes: allQuotes };
}

function buildPortfolioPanel(db) {
  const rows = db.prepare(`
    SELECT
      p.symbol, p.shares, p.avg_cost, p.notes,
      q.name, q.price, q.change_abs, q.change_pct, q.prev_close, q.asset_class
    FROM portfolio_positions p
    LEFT JOIN market_quotes q ON q.symbol = p.symbol
    ORDER BY p.symbol
  `).all();

  let totalValue = 0, totalCost = 0, dailyChange = 0;
  const positions = rows.map(r => {
    const price = r.price ?? null;
    const value = price != null ? r.shares * price : null;
    const cost = r.shares * r.avg_cost;
    const pnl = value != null ? value - cost : null;
    const pnlPct = value != null && cost > 0 ? ((value - cost) / cost) * 100 : null;
    const dayChange = (price != null && r.change_abs != null) ? r.change_abs * r.shares : null;
    if (value != null) totalValue += value;
    totalCost += cost;
    if (dayChange != null) dailyChange += dayChange;
    return {
      symbol: r.symbol, name: r.name, shares: r.shares, avg_cost: r.avg_cost,
      price, value, pnl, pnl_pct: pnlPct,
      day_change: dayChange, day_change_pct: r.change_pct, notes: r.notes,
    };
  });

  const movers = positions
    .filter(p => p.day_change != null)
    .sort((a, b) => Math.abs(b.day_change) - Math.abs(a.day_change))
    .slice(0, 4);

  return {
    total_value: totalValue,
    total_cost: totalCost,
    total_pnl: totalValue - totalCost,
    total_pnl_pct: totalCost > 0 ? ((totalValue - totalCost) / totalCost) * 100 : null,
    daily_change: dailyChange,
    positions, movers,
  };
}

// ───────── news panels ─────────

/**
 * Pull recent articles in a given category (or set of categories),
 * dedupe near-duplicate titles, and return up to `limit` rows.
 *
 * Near-duplicate detection: lowercased, alphanumerics-only, take first
 * 50 chars. Crude but effective for NewsAPI's pattern of multiple
 * outlets carrying the same story.
 */
function fetchRecentArticles(db, categories, limit) {
  const placeholders = categories.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT id, source, title, url, description, published_at, category, image_url
      FROM news
     WHERE category IN (${placeholders})
       AND published_at IS NOT NULL
     ORDER BY published_at DESC
     LIMIT 80
  `).all(...categories);

  const seen = new Set();
  const out = [];
  for (const row of rows) {
    const key = row.title.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 50);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Optional LLM curation. When CANOPY_BRIEFING_CURATE_NEWS=true and an
 * Anthropic key is set, we ask Haiku to pick the top N most consequential
 * headlines from the pool and add a brief topic tag to each.
 *
 * Returns null on any failure or when disabled — the route falls back to
 * the recency-ranked list. Cached daily per category.
 */
async function curatedHeadlines(db, articles, panelKey, slotCount) {
  if (process.env.CANOPY_BRIEFING_CURATE_NEWS !== 'true') return null;
  if (!process.env.ANTHROPIC_API_KEY) return null;
  if (articles.length === 0) return null;

  const cacheKey = `briefing.${panelKey}.curated.${todayKey()}`;
  const candidates = articles.slice(0, 25).map((a, i) =>
    `${i}: [${a.source}] ${a.title}`
  ).join('\n');

  const system = `You curate news for a personal morning briefing. Audience: an analytical, quant-leaning retail investor (Dwight). Tone: J.A.R.V.I.S.-style, dry, no hype. Pick consequential stories, not clickbait. Skip celebrity news, sports, and weather. Prefer policy, markets, macro, geopolitics.`;
  const prompt = `Below are recent headlines. Pick the ${slotCount} most consequential. For each, return JSON:
{ "i": <index>, "tag": "<2-3 word topic tag e.g. Geopolitics, Policy, Fed, Earnings, Trade>" }

Return ONLY a JSON array of these objects, no prose. If fewer than ${slotCount} are worth surfacing, return fewer.

Candidates:
${candidates}`;

  try {
    const res = await cachedGenerate(cacheKey, { system, prompt, maxTokens: 500 });
    const match = res.content.match(/\[[\s\S]*\]/);
    if (!match) return null;
    const picks = JSON.parse(match[0]);
    if (!Array.isArray(picks)) return null;
    return picks
      .filter(p => Number.isInteger(p.i) && p.i >= 0 && p.i < articles.length)
      .map(p => ({ ...articles[p.i], topic_tag: p.tag }));
  } catch (err) {
    console.error(`[briefing.${panelKey}] curation failed:`, err.message);
    return null;
  }
}

async function buildFinancialNewsPanel(db) {
  const articles = fetchRecentArticles(db, ['financial', 'tech'], 8);
  const curated = await curatedHeadlines(db, articles, 'financial_news', 5);
  return {
    articles: (curated || articles).slice(0, 5),
    curated: curated != null,
  };
}

async function buildWorldNewsPanel(db) {
  const articles = fetchRecentArticles(db, ['world', 'politics'], 8);
  const curated = await curatedHeadlines(db, articles, 'world_news', 4);
  return {
    articles: (curated || articles).slice(0, 4),
    curated: curated != null,
  };
}

// ───────── market sentiment LLM ─────────

async function getMarketSentiment(market) {
  if (!process.env.ANTHROPIC_API_KEY) {
    return { content: null, cached: false, reason: 'no_api_key' };
  }
  const key = `briefing.market_sentiment.${todayKey()}`;
  const summary = market.futures
    .filter(f => f.change_pct != null)
    .map(f => `${f.symbol} ${f.change_pct >= 0 ? '+' : ''}${f.change_pct.toFixed(2)}%`)
    .join(', ');
  if (!summary) return { content: null, cached: false, reason: 'no_data' };

  const system = `You write the "market pre-open sentiment" line for a personal morning briefing.
Tone: dry, J.A.R.V.I.S.-style, two sentences max, no hype, no emoji, no preamble.
Audience: a quant-leaning retail investor who already sees the numbers.
Your job is to add context, not repeat the data. If the moves are mixed, say so. If sentiment is uncertain, say so.`;
  const prompt = `Today's pre-open levels: ${summary}.

Write the sentiment line. Two sentences. No greeting.`;

  try {
    const res = await cachedGenerate(key, { system, prompt, maxTokens: 200 });
    return { content: res.content, cached: res.cached };
  } catch (err) {
    return { content: null, cached: false, reason: 'error', error: err.message };
  }
}

// ───────── routes ─────────

router.get('/', async (req, res) => {
  const db = getDb();

  const weather = buildWeatherPanel(db);
  const market = buildMarketPanel(db);
  const portfolio = buildPortfolioPanel(db);
  const [sentiment, financialNews, worldNews] = await Promise.all([
    getMarketSentiment(market),
    buildFinancialNewsPanel(db),
    buildWorldNewsPanel(db),
  ]);

  res.json({
    generated_at: Math.floor(Date.now() / 1000),
    today: todayKey(),
    panels: {
      weather,
      market: { ...market, sentiment },
      portfolio,
      financial_news: financialNews,
      world_news: worldNews,
    },
  });
});

// Manually flush today's LLM cache (sentiment + curated headlines).
router.post('/flush-cache', (req, res) => {
  const db = getDb();
  const result = db.prepare(`DELETE FROM llm_content WHERE key LIKE ?`)
    .run(`briefing.%.${todayKey()}`);
  res.json({ ok: true, deleted: result.changes });
});

export default router;
