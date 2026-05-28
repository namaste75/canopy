/**
 * /api/admin — management endpoints for user-owned data that until now
 * required hand-editing SQLite: portfolio positions, watchlist, bills, goals.
 *
 * Also handles CSV portfolio import (replace or merge sample holdings with
 * real ones). Everything writes to the existing tables; the finance and
 * dashboard pages reflect changes immediately.
 *
 * No auth: Canopy is single-user, bound to localhost/Tailscale. If that ever
 * changes, this is the file that needs a guard.
 */

import { Router } from 'express';
import { getDb } from '../db.js';

const router = Router();
const now = () => Math.floor(Date.now() / 1000);

/* ─────────────── PORTFOLIO POSITIONS ─────────────── */

router.get('/positions', (req, res) => {
  const db = getDb();
  const rows = db.prepare(`
    SELECT p.symbol, p.shares, p.avg_cost, p.notes, s.sector, s.color AS sector_color
      FROM portfolio_positions p
      LEFT JOIN position_sectors s ON s.symbol = p.symbol
     ORDER BY p.symbol
  `).all();
  res.json({ positions: rows });
});

// Upsert one position. body: { symbol, shares, avg_cost, sector?, notes? }
router.post('/positions', (req, res) => {
  const db = getDb();
  const { symbol, shares, avg_cost, sector, notes } = req.body || {};
  if (!symbol || shares == null || avg_cost == null) {
    return res.status(400).json({ ok: false, error: 'symbol, shares, avg_cost required' });
  }
  const sym = String(symbol).toUpperCase().trim();
  db.prepare(`
    INSERT INTO portfolio_positions (symbol, shares, avg_cost, added_at, notes)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(symbol) DO UPDATE SET shares=excluded.shares, avg_cost=excluded.avg_cost, notes=excluded.notes
  `).run(sym, Number(shares), Number(avg_cost), now(), notes || null);

  if (sector) {
    db.prepare(`
      INSERT INTO position_sectors (symbol, sector, color) VALUES (?, ?, ?)
      ON CONFLICT(symbol) DO UPDATE SET sector=excluded.sector
    `).run(sym, sector, sectorColor(sector));
  }
  res.json({ ok: true, symbol: sym });
});

router.delete('/positions/:symbol', (req, res) => {
  const db = getDb();
  const sym = req.params.symbol.toUpperCase();
  db.prepare('DELETE FROM portfolio_positions WHERE symbol = ?').run(sym);
  res.json({ ok: true });
});

/**
 * CSV portfolio import.
 * body: { csv: "<raw csv text>", mode: "replace" | "merge" }
 * Expected columns (case-insensitive, flexible order):
 *   symbol, shares, avg_cost  (also accepts: ticker, cost, cost_basis, price)
 *   optional: sector
 * Returns a summary of what was imported and any rows skipped.
 */
router.post('/positions/import', (req, res) => {
  const db = getDb();
  const { csv, mode = 'merge' } = req.body || {};
  if (!csv || typeof csv !== 'string') return res.status(400).json({ ok: false, error: 'csv text required' });

  const parsed = parseCsv(csv);
  if (parsed.rows.length === 0) return res.status(400).json({ ok: false, error: 'no data rows found' });

  // Map headers flexibly. Normalize: lowercase, and treat spaces/underscores
  // as equivalent so brokerage exports ("Avg Cost", "Cost Basis") match.
  const norm = (x) => x.toLowerCase().trim().replace(/[\s_]+/g, '_');
  const h = parsed.headers.map(norm);
  const col = (...names) => { for (const n of names) { const i = h.indexOf(norm(n)); if (i >= 0) return i; } return -1; };
  const iSym = col('symbol', 'ticker', 'stock');
  const iShares = col('shares', 'quantity', 'qty', 'units');
  const iCost = col('avg_cost', 'cost', 'cost_basis', 'avg_price', 'average_cost', 'price_paid', 'avg cost');
  const iSector = col('sector', 'category');

  if (iSym < 0 || iShares < 0 || iCost < 0) {
    return res.status(400).json({
      ok: false,
      error: `CSV must have symbol, shares, and cost columns. Found: ${parsed.headers.join(', ')}`,
    });
  }

  const imported = [];
  const skipped = [];
  const upsert = db.prepare(`
    INSERT INTO portfolio_positions (symbol, shares, avg_cost, added_at, notes)
    VALUES (?, ?, ?, ?, NULL)
    ON CONFLICT(symbol) DO UPDATE SET shares=excluded.shares, avg_cost=excluded.avg_cost
  `);
  const upsertSector = db.prepare(`
    INSERT INTO position_sectors (symbol, sector, color) VALUES (?, ?, ?)
    ON CONFLICT(symbol) DO UPDATE SET sector=excluded.sector
  `);

  const tx = db.transaction(() => {
    if (mode === 'replace') {
      db.prepare('DELETE FROM portfolio_positions').run();
    }
    for (const row of parsed.rows) {
      const sym = (row[iSym] || '').toUpperCase().trim();
      const shares = parseFloat(row[iShares]);
      const cost = parseFloat(row[iCost]);
      if (!sym || !Number.isFinite(shares) || !Number.isFinite(cost)) {
        skipped.push(row.join(',')); continue;
      }
      upsert.run(sym, shares, cost, now());
      if (iSector >= 0 && row[iSector]) upsertSector.run(sym, row[iSector].trim(), sectorColor(row[iSector].trim()));
      imported.push(sym);
    }
  });
  tx();

  res.json({ ok: true, mode, imported_count: imported.length, imported, skipped_count: skipped.length });
});

/* ─────────────── WATCHLIST ─────────────── */

router.get('/watchlist', (req, res) => {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM watchlist ORDER BY display_order, symbol').all();
  res.json({ watchlist: rows });
});

router.post('/watchlist', (req, res) => {
  const db = getDb();
  const { symbol, name, asset_class } = req.body || {};
  if (!symbol) return res.status(400).json({ ok: false, error: 'symbol required' });
  const sym = String(symbol).toUpperCase().trim();
  const maxOrder = db.prepare('SELECT COALESCE(MAX(display_order),0) m FROM watchlist').get().m;
  db.prepare(`
    INSERT INTO watchlist (symbol, name, asset_class, display_order, added_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(symbol) DO UPDATE SET name=excluded.name, asset_class=excluded.asset_class
  `).run(sym, name || sym, asset_class || 'stock', maxOrder + 10, now());
  res.json({ ok: true, symbol: sym });
});

router.delete('/watchlist/:symbol', (req, res) => {
  const db = getDb();
  db.prepare('DELETE FROM watchlist WHERE symbol = ?').run(req.params.symbol.toUpperCase());
  res.json({ ok: true });
});

/* ─────────────── BILLS ─────────────── */

router.get('/bills', (req, res) => {
  const db = getDb();
  res.json({ bills: db.prepare('SELECT * FROM bills WHERE active=1 ORDER BY due_day').all() });
});

router.post('/bills', (req, res) => {
  const db = getDb();
  const { id, name, amount, due_day, category, notes } = req.body || {};
  if (!name || amount == null) return res.status(400).json({ ok: false, error: 'name, amount required' });
  if (id) {
    db.prepare('UPDATE bills SET name=?, amount=?, due_day=?, category=?, notes=? WHERE id=?')
      .run(name, Number(amount), due_day || null, category || null, notes || null, id);
    res.json({ ok: true, id });
  } else {
    const info = db.prepare('INSERT INTO bills (name, amount, due_day, category, notes, active) VALUES (?,?,?,?,?,1)')
      .run(name, Number(amount), due_day || null, category || null, notes || null);
    res.json({ ok: true, id: info.lastInsertRowid });
  }
});

router.delete('/bills/:id', (req, res) => {
  const db = getDb();
  db.prepare('UPDATE bills SET active=0 WHERE id=?').run(parseInt(req.params.id));
  res.json({ ok: true });
});

/* ─────────────── GOALS ─────────────── */

router.get('/goals', (req, res) => {
  const db = getDb();
  res.json({ goals: db.prepare('SELECT * FROM goals WHERE active=1 ORDER BY display_order').all() });
});

router.post('/goals', (req, res) => {
  const db = getDb();
  const { id, name, current_amount, target_amount, color } = req.body || {};
  if (!name || target_amount == null) return res.status(400).json({ ok: false, error: 'name, target_amount required' });
  if (id) {
    db.prepare('UPDATE goals SET name=?, current_amount=?, target_amount=?, color=?, updated_at=? WHERE id=?')
      .run(name, Number(current_amount) || 0, Number(target_amount), color || 'g6', now(), id);
    res.json({ ok: true, id });
  } else {
    const maxOrder = db.prepare('SELECT COALESCE(MAX(display_order),0) m FROM goals').get().m;
    const info = db.prepare('INSERT INTO goals (name, current_amount, target_amount, color, display_order, active, updated_at) VALUES (?,?,?,?,?,1,?)')
      .run(name, Number(current_amount) || 0, Number(target_amount), color || 'g6', maxOrder + 10, now());
    res.json({ ok: true, id: info.lastInsertRowid });
  }
});

router.delete('/goals/:id', (req, res) => {
  const db = getDb();
  db.prepare('UPDATE goals SET active=0 WHERE id=?').run(parseInt(req.params.id));
  res.json({ ok: true });
});

/* ─────────────── helpers ─────────────── */

// Minimal CSV parser: handles quoted fields, commas in quotes, \r\n.
function parseCsv(text) {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').filter(l => l.trim().length > 0);
  if (lines.length === 0) return { headers: [], rows: [] };
  const parseLine = (line) => {
    const out = []; let cur = ''; let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (inQ) {
        if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (c === '"') inQ = false;
        else cur += c;
      } else {
        if (c === '"') inQ = true;
        else if (c === ',') { out.push(cur); cur = ''; }
        else cur += c;
      }
    }
    out.push(cur);
    return out;
  };
  const headers = parseLine(lines[0]);
  const rows = lines.slice(1).map(parseLine);
  return { headers, rows };
}

// Map a sector name to a consistent color (matches the C6 taxonomy).
function sectorColor(sector) {
  const s = (sector || '').toLowerCase();
  if (s.includes('tech') || s.includes('software') || s.includes('ai')) return '#42b462';
  if (s.includes('nuclear') || s.includes('smr') || s.includes('energy')) return '#4a90d4';
  if (s.includes('crypto')) return '#e08a3a';
  if (s.includes('etf') || s.includes('index')) return '#6a7e6e';
  if (s.includes('auto') || s.includes('ev')) return '#c4a035';
  if (s.includes('space')) return '#8a6ad4';
  if (s.includes('fintech') || s.includes('financ')) return '#5cd47a';
  return '#6a7e6e';
}

export default router;
