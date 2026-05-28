/**
 * /api/finance — full data for the Trading & Finance page.
 *
 * Returns:
 *   - holdings: every position with shares, cost, price, value, P&L, day change,
 *               sector, and a 30-day sparkline of that symbol's price history
 *   - totals:   aggregate value, cost, P&L, day change
 *   - sectors:  allocation breakdown by sector (value + percent)
 *   - stats:    best/worst performer, largest position, count
 *   - watchlist: all watchlist symbols with current quotes (incl. non-held)
 */

import { Router } from 'express';
import { getDb } from '../db.js';

const router = Router();

function buildSparkline(db, symbol, days = 30) {
  const cutoff = Math.floor(Date.now()/1000) - (days * 86400);
  const rows = db.prepare(`
    SELECT ts, price FROM market_quote_history
     WHERE symbol = ? AND ts >= ?
     ORDER BY ts ASC
  `).all(symbol, cutoff);
  // Downsample to ~30 points max for a clean sparkline.
  if (rows.length <= 30) return rows.map(r => r.price);
  const step = Math.ceil(rows.length / 30);
  const out = [];
  for (let i = 0; i < rows.length; i += step) out.push(rows[i].price);
  return out;
}

router.get('/', (req, res) => {
  const db = getDb();

  const rows = db.prepare(`
    SELECT
      p.symbol, p.shares, p.avg_cost, p.notes,
      q.name, q.price, q.change_abs, q.change_pct, q.asset_class,
      q.day_high, q.day_low,
      s.sector, s.color AS sector_color
    FROM portfolio_positions p
    LEFT JOIN market_quotes q ON q.symbol = p.symbol
    LEFT JOIN position_sectors s ON s.symbol = p.symbol
    ORDER BY p.symbol
  `).all();

  let totalValue = 0, totalCost = 0, dailyChange = 0;

  const holdings = rows.map(r => {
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
      symbol: r.symbol,
      name: r.name,
      shares: r.shares,
      avg_cost: r.avg_cost,
      price,
      value,
      cost,
      pnl,
      pnl_pct: pnlPct,
      day_change: dayChange,
      day_change_pct: r.change_pct,
      asset_class: r.asset_class,
      sector: r.sector || 'Other',
      sector_color: r.sector_color || '#6a7e6e',
      sparkline: buildSparkline(db, r.symbol),
      notes: r.notes,
    };
  });

  // Sector allocation.
  const sectorMap = new Map();
  for (const h of holdings) {
    if (h.value == null) continue;
    const key = h.sector;
    if (!sectorMap.has(key)) sectorMap.set(key, { sector: key, color: h.sector_color, value: 0 });
    sectorMap.get(key).value += h.value;
  }
  const sectors = Array.from(sectorMap.values())
    .map(s => ({ ...s, pct: totalValue > 0 ? (s.value / totalValue) * 100 : 0 }))
    .sort((a, b) => b.value - a.value);

  // Stats.
  const withPnl = holdings.filter(h => h.pnl_pct != null);
  const best = withPnl.length ? withPnl.reduce((a, b) => a.pnl_pct >= b.pnl_pct ? a : b) : null;
  const worst = withPnl.length ? withPnl.reduce((a, b) => a.pnl_pct <= b.pnl_pct ? a : b) : null;
  const withValue = holdings.filter(h => h.value != null);
  const largest = withValue.length ? withValue.reduce((a, b) => a.value >= b.value ? a : b) : null;

  // Watchlist (all symbols, including non-held).
  const watchlist = db.prepare(`
    SELECT w.symbol, w.name, w.asset_class, w.added_at, w.added_price,
           q.price, q.change_pct, q.change_abs
      FROM watchlist w
      LEFT JOIN market_quotes q ON q.symbol = w.symbol
     ORDER BY w.display_order
  `).all();

  res.json({
    generated_at: Math.floor(Date.now() / 1000),
    totals: {
      value: totalValue,
      cost: totalCost,
      pnl: totalValue - totalCost,
      pnl_pct: totalCost > 0 ? ((totalValue - totalCost) / totalCost) * 100 : null,
      daily_change: dailyChange,
      daily_change_pct: totalValue > 0 ? (dailyChange / (totalValue - dailyChange)) * 100 : null,
    },
    holdings,
    sectors,
    stats: {
      best_performer: best ? { symbol: best.symbol, pnl_pct: best.pnl_pct } : null,
      worst_performer: worst ? { symbol: worst.symbol, pnl_pct: worst.pnl_pct } : null,
      largest_position: largest ? { symbol: largest.symbol, value: largest.value } : null,
      position_count: holdings.length,
    },
    watchlist,
  });
});

export default router;
