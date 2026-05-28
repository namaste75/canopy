/**
 * /api/settings — the expanded settings/admin surface (C11).
 *
 * Sections:
 *   - settings KV       GET/PUT /              (theme, briefing config, etc.)
 *   - API health        GET /health           (fetcher last-run + key presence)
 *   - key updates       PUT /keys             (write to .env)
 *   - quotes            GET/POST/DELETE /quotes
 *   - net worth         GET /networth, POST /networth/snapshot
 *   - spend             GET /spend            (Anthropic token cost estimate)
 *   - retention         POST /retention/clean
 *   - George audit      GET /george-audit
 *   - backup / restore  GET /backup, POST /restore
 *
 * Single-user app on localhost/Tailscale: no auth, consistent with admin.js.
 */

import { Router } from 'express';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDb, closeDb } from '../db.js';

const router = Router();
const now = () => Math.floor(Date.now() / 1000);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const DB_PATH = process.env.CANOPY_DB_PATH || './data/canopy.db';
const ENV_PATH = path.resolve(process.cwd(), '.env');

// ─────────────── SETTINGS KV ───────────────

router.get('/', (req, res) => {
  const db = getDb();
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  res.json({ settings: out });
});

// Bulk update: body is { key: value, ... }
router.put('/', (req, res) => {
  const db = getDb();
  const body = req.body || {};
  const stmt = db.prepare(`
    INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at
  `);
  const tx = db.transaction(() => {
    for (const [k, v] of Object.entries(body)) {
      stmt.run(k, typeof v === 'string' ? v : JSON.stringify(v), now());
    }
  });
  tx();
  res.json({ ok: true, updated: Object.keys(body).length });
});

// ─────────────── API HEALTH ───────────────

// Known fetchers and the env key each needs (null = no key required).
const FETCHER_KEYS = {
  weather: 'OPENWEATHER_API_KEY',
  market: 'FINNHUB_API_KEY',
  news: 'NEWSAPI_KEY',
  sports: null,
  gas: 'EIA_API_KEY',
  networth: null,
  retention: null,
};

router.get('/health', (req, res) => {
  const db = getDb();
  // Last run per fetcher from fetcher_runs (created back in C1).
  let runs = [];
  try {
    runs = db.prepare(`
      SELECT fetcher, status, finished_at, message
        FROM fetcher_runs
       WHERE finished_at IN (
         SELECT MAX(finished_at) FROM fetcher_runs GROUP BY fetcher
       )
       ORDER BY fetcher
    `).all();
  } catch { runs = []; }

  const runByName = {};
  for (const r of runs) runByName[r.fetcher] = r;

  const health = Object.entries(FETCHER_KEYS).map(([name, envKey]) => {
    const run = runByName[name];
    const keyPresent = envKey ? !!process.env[envKey] : true;
    return {
      fetcher: name,
      key_required: !!envKey,
      key_present: keyPresent,
      last_status: run?.status ?? 'never run',
      last_finished: run?.finished_at ?? null,
      last_message: run?.message ?? null,
    };
  });
  res.json({ health });
});

// Update API keys in .env (masked on read; written on update).
router.get('/keys', (req, res) => {
  const present = {};
  for (const envKey of Object.values(FETCHER_KEYS)) {
    if (!envKey) continue;
    const v = process.env[envKey];
    present[envKey] = v ? `••••${v.slice(-4)}` : null;
  }
  res.json({ keys: present });
});

router.put('/keys', (req, res) => {
  const updates = req.body || {};
  let env = '';
  try { env = fs.readFileSync(ENV_PATH, 'utf8'); } catch { env = ''; }
  const lines = env.split('\n');
  for (const [k, v] of Object.entries(updates)) {
    if (!v) continue;
    const idx = lines.findIndex(l => l.startsWith(`${k}=`));
    const line = `${k}=${v}`;
    if (idx >= 0) lines[idx] = line;
    else lines.push(line);
    process.env[k] = v; // live for this process until restart
  }
  fs.writeFileSync(ENV_PATH, lines.join('\n'));
  res.json({ ok: true, note: 'Keys saved. Restart the service for all fetchers to pick them up.' });
});

// ─────────────── QUOTES ───────────────

router.get('/quotes', (req, res) => {
  const db = getDb();
  res.json({ quotes: db.prepare('SELECT * FROM quotes WHERE active=1 ORDER BY category, id').all() });
});

router.post('/quotes', (req, res) => {
  const db = getDb();
  const { text, author, category, weight } = req.body || {};
  if (!text || !text.trim()) return res.status(400).json({ ok: false, error: 'text required' });
  const info = db.prepare(`
    INSERT INTO quotes (text, author, category, weight, active) VALUES (?, ?, ?, ?, 1)
  `).run(text.trim(), author || null, category || 'custom', weight || 1);
  res.json({ ok: true, id: info.lastInsertRowid });
});

router.delete('/quotes/:id', (req, res) => {
  const db = getDb();
  db.prepare('UPDATE quotes SET active=0 WHERE id=?').run(parseInt(req.params.id));
  res.json({ ok: true });
});

/**
 * Bulk quote import from CSV. POST /api/settings/quotes/import
 * Body: { csv: "<raw csv>", mode: "replace"|"merge", dedupe: true|false,
 *         favorite_weight: 3, normal_weight: 1 }
 *
 * Flexible headers — looks for: text/quote/quote text, author, category,
 * favorite/favorite?/fav. A "Yes" in the favorite column maps to the higher
 * weight so favorites are picked more often.
 */
router.post('/quotes/import', (req, res) => {
  const db = getDb();
  const { csv, mode = 'merge', dedupe = true, favorite_weight = 3, normal_weight = 1 } = req.body || {};
  if (!csv || typeof csv !== 'string') return res.status(400).json({ ok: false, error: 'csv text required' });

  const parsed = parseQuotesCsv(csv);
  if (parsed.rows.length === 0) return res.status(400).json({ ok: false, error: 'no data rows found' });

  const h = parsed.headers.map(x => x.toLowerCase().trim());
  const col = (...names) => { for (const n of names) { const i = h.indexOf(n); if (i !== -1) return i; } return -1; };
  const tIdx = col('text', 'quote', 'quote text');
  const aIdx = col('author');
  const cIdx = col('category');
  const fIdx = col('favorite?', 'favorite', 'fav', 'favourite');
  if (tIdx === -1) return res.status(400).json({ ok: false, error: `couldn't find a quote text column. Headers: ${parsed.headers.join(', ')}` });

  let imported = 0, skipped = 0;
  const seen = new Set();
  const tx = db.transaction(() => {
    if (mode === 'replace') db.prepare('DELETE FROM quotes').run();
    // Pre-load existing texts for dedupe in merge mode.
    if (dedupe) {
      for (const r of db.prepare('SELECT text FROM quotes').all()) seen.add(r.text.toLowerCase().trim());
    }
    const ins = db.prepare('INSERT INTO quotes (text, author, category, weight, active) VALUES (?, ?, ?, ?, 1)');
    const ncols = parsed.headers.length;
    for (let row of parsed.rows) {
      // If a row has MORE fields than headers, an unquoted comma likely split
      // the quote text. Re-merge the overflow back into the text column,
      // assuming the trailing columns (author, category, favorite) are intact.
      if (row.length > ncols && tIdx === 0) {
        const overflow = row.length - ncols;
        const merged = row.slice(0, 1 + overflow).join(',');
        row = [merged, ...row.slice(1 + overflow)];
      }
      const text = (row[tIdx] || '').trim();
      if (!text) { skipped++; continue; }
      const norm = text.toLowerCase().trim();
      if (dedupe && seen.has(norm)) { skipped++; continue; }
      seen.add(norm);
      const author = aIdx !== -1 ? (row[aIdx] || '').trim() || null : null;
      const category = cIdx !== -1 ? ((row[cIdx] || '').trim().toLowerCase() || 'custom') : 'custom';
      const isFav = fIdx !== -1 && /^(yes|y|true|1|★|✓)$/i.test((row[fIdx] || '').trim());
      ins.run(text, author, category, isFav ? favorite_weight : normal_weight);
      imported++;
    }
  });
  tx();
  const total = db.prepare('SELECT COUNT(*) AS n FROM quotes WHERE active=1').get().n;
  res.json({ ok: true, imported, skipped, mode, total_active: total });
});

// Self-contained CSV parser (handles quoted fields, commas/newlines in quotes).
function parseQuotesCsv(text) {
  const rows = [];
  let cur = '', field = [], inQ = false;
  const pushField = () => { field.push(cur); cur = ''; };
  const pushRow = () => { if (field.length || cur) { pushField(); rows.push(field); field = []; } };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') inQ = false;
      else cur += c;
    } else {
      if (c === '"') inQ = true;
      else if (c === ',') pushField();
      else if (c === '\r') { /* ignore */ }
      else if (c === '\n') pushRow();
      else cur += c;
    }
  }
  pushRow();
  const nonEmpty = rows.filter(r => r.some(x => x && x.trim()));
  if (nonEmpty.length === 0) return { headers: [], rows: [] };
  return { headers: nonEmpty[0].map(s => s.trim()), rows: nonEmpty.slice(1) };
}

// ─────────────── NET WORTH ───────────────

// Compute current net worth from positions (× live price) + goal balances.
export function computeNetWorth(db) {
  const positions = db.prepare(`
    SELECT p.shares, q.price FROM portfolio_positions p
      LEFT JOIN market_quotes q ON q.symbol = p.symbol
  `).all();
  let portfolioValue = 0;
  for (const p of positions) if (p.price != null) portfolioValue += p.shares * p.price;

  const goals = db.prepare('SELECT current_amount FROM goals WHERE active=1').all();
  const goalsTotal = goals.reduce((s, g) => s + (g.current_amount || 0), 0);

  return { portfolioValue, goalsTotal, total: portfolioValue + goalsTotal };
}

router.get('/networth', (req, res) => {
  const db = getDb();
  const days = Math.min(parseInt(req.query.days) || 90, 365);
  const cutoff = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  const history = db.prepare(`
    SELECT snapshot_date, portfolio_value, goals_total, total
      FROM networth_snapshots WHERE snapshot_date >= ? ORDER BY snapshot_date ASC
  `).all(cutoff);
  const current = computeNetWorth(db);
  res.json({ current, history });
});

router.post('/networth/snapshot', (req, res) => {
  const db = getDb();
  const nw = computeNetWorth(db);
  const today = new Date().toISOString().slice(0, 10);
  db.prepare(`
    INSERT INTO networth_snapshots (snapshot_date, portfolio_value, goals_total, total, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(snapshot_date) DO UPDATE SET
      portfolio_value=excluded.portfolio_value, goals_total=excluded.goals_total,
      total=excluded.total, created_at=excluded.created_at
  `).run(today, nw.portfolioValue, nw.goalsTotal, nw.total, now());
  res.json({ ok: true, snapshot: { date: today, ...nw } });
});

// ─────────────── SPEND TRACKER ───────────────

// Rough Anthropic cost estimate from the llm_content token log (C2).
// Prices are approximate per-million-token rates; adjust as needed.
const TOKEN_PRICES = {
  // model substring : [input $/Mtok, output $/Mtok]
  'haiku':  [0.80, 4.00],
  'sonnet': [3.00, 15.00],
  'opus':   [15.00, 75.00],
};
function priceFor(model) {
  const m = (model || '').toLowerCase();
  for (const [k, v] of Object.entries(TOKEN_PRICES)) if (m.includes(k)) return v;
  return TOKEN_PRICES.haiku; // default assume cheap model
}

router.get('/spend', (req, res) => {
  const db = getDb();
  let rows = [];
  try {
    rows = db.prepare(`
      SELECT model, tokens_in, tokens_out, generated_at FROM llm_content
       WHERE generated_at >= ?
    `).all(now() - 7 * 86400);
  } catch { rows = []; }

  let inTok = 0, outTok = 0, cost = 0;
  const byModel = {};
  for (const r of rows) {
    const [pi, po] = priceFor(r.model);
    const c = ((r.tokens_in || 0) / 1e6) * pi + ((r.tokens_out || 0) / 1e6) * po;
    inTok += r.tokens_in || 0; outTok += r.tokens_out || 0; cost += c;
    const k = r.model || 'unknown';
    byModel[k] = byModel[k] || { calls: 0, cost: 0 };
    byModel[k].calls++; byModel[k].cost += c;
  }
  const limitRow = db.prepare("SELECT value FROM settings WHERE key='anthropic_weekly_limit_usd'").get();
  const limit = limitRow ? parseFloat(limitRow.value) : 5;

  res.json({
    window_days: 7,
    tokens_in: inTok, tokens_out: outTok,
    estimated_cost_usd: Math.round(cost * 10000) / 10000,
    weekly_limit_usd: limit,
    pct_of_limit: limit > 0 ? Math.round((cost / limit) * 100) : null,
    by_model: byModel,
    call_count: rows.length,
  });
});

// ─────────────── RETENTION ───────────────

export function runRetention(db) {
  const get = (k, d) => {
    const r = db.prepare('SELECT value FROM settings WHERE key=?').get(k);
    return r ? parseInt(r.value) : d;
  };
  const newsDays = get('retention_news_days', 30);
  const sportsDays = get('retention_sports_days', 45);
  let deleted = 0;
  try {
    const c1 = db.prepare('DELETE FROM news WHERE COALESCE(published_at, fetched_at) < ?')
      .run(now() - newsDays * 86400);
    deleted += c1.changes;
  } catch {}
  try {
    const c2 = db.prepare('DELETE FROM sports_games WHERE start_ts IS NOT NULL AND start_ts < ?')
      .run(now() - sportsDays * 86400);
    deleted += c2.changes;
  } catch {}
  return deleted;
}

router.post('/retention/clean', (req, res) => {
  const db = getDb();
  const deleted = runRetention(db);
  res.json({ ok: true, deleted });
});

// ─────────────── GEORGE AUDIT ───────────────

router.get('/george-audit', (req, res) => {
  const db = getDb();
  const limit = Math.min(parseInt(req.query.limit) || 50, 200);

  // Explicit audit rows + anything George tagged as source='george'.
  const explicit = db.prepare('SELECT ts, action, entity, detail FROM george_audit ORDER BY ts DESC LIMIT ?').all(limit);

  const tasks = db.prepare(`
    SELECT created_at AS ts, 'create' AS action, 'task' AS entity, title AS detail
      FROM tasks WHERE source='george' ORDER BY created_at DESC LIMIT ?
  `).all(limit);

  let habits = [];
  try {
    habits = db.prepare(`
      SELECT hl.logged_at AS ts, 'log' AS action, 'habit' AS entity,
             h.name || ' = ' || hl.value AS detail
        FROM habit_logs hl JOIN habits h ON h.id=hl.habit_id
       WHERE hl.source='george' ORDER BY hl.logged_at DESC LIMIT ?
    `).all(limit);
  } catch { habits = []; }

  const all = [...explicit, ...tasks, ...habits]
    .sort((a, b) => b.ts - a.ts).slice(0, limit);
  res.json({ audit: all });
});

// ─────────────── BACKUP / RESTORE ───────────────

router.get('/backup', (req, res) => {
  const db = getDb();
  // Checkpoint WAL so the main db file is current, then stream it.
  try { db.pragma('wal_checkpoint(TRUNCATE)'); } catch {}
  const abs = path.resolve(process.cwd(), DB_PATH);
  if (!fs.existsSync(abs)) return res.status(404).json({ ok: false, error: 'db not found' });
  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="canopy-backup-${stamp}.db"`);
  fs.createReadStream(abs).pipe(res);
});

// Restore: accepts raw db bytes (octet-stream body). Backs up current first.
router.post('/restore', express.raw({ type: '*/*', limit: '200mb' }), (req, res) => {
  const incoming = req.body;
  if (!incoming || incoming.length < 100) return res.status(400).json({ ok: false, error: 'no db file received' });
  // Validate SQLite magic header.
  const header = incoming.slice(0, 16).toString('utf8');
  if (!header.startsWith('SQLite format 3')) {
    return res.status(400).json({ ok: false, error: 'not a valid SQLite database file' });
  }
  const abs = path.resolve(process.cwd(), DB_PATH);
  const backup = `${abs}.pre-restore-${Date.now()}`;
  try {
    closeDb();                          // release the current handle
    if (fs.existsSync(abs)) fs.copyFileSync(abs, backup);
    // Clear WAL/SHM siblings so the restored db isn't shadowed by old WAL.
    for (const ext of ['-wal', '-shm']) { try { fs.unlinkSync(abs + ext); } catch {} }
    fs.writeFileSync(abs, incoming);
    getDb();                            // reopen against restored file
    res.json({ ok: true, note: 'Database restored. Previous db backed up alongside.', backup: path.basename(backup) });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

export default router;
