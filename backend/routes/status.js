/**
 * /api/status — health check and system snapshot.
 *
 * Returns enough state for the landing page to show what's alive,
 * what's waiting for keys, and when each data domain last updated.
 */

import { Router } from 'express';
import { getDb } from '../db.js';
import { listFetchers } from '../fetchers/index.js';

const router = Router();

router.get('/', (req, res) => {
  const db = getDb();

  const schemaVersion = db.prepare("SELECT value FROM meta WHERE key='schema_version'").get();
  const installedAt = db.prepare("SELECT value FROM meta WHERE key='installed_at'").get();

  // Last successful run per fetcher.
  const lastRuns = db.prepare(`
    SELECT fetcher,
           MAX(CASE WHEN status='success' THEN finished_at END) AS last_success,
           MAX(started_at) AS last_attempt,
           (SELECT status FROM fetcher_runs r2
              WHERE r2.fetcher = r1.fetcher
              ORDER BY started_at DESC LIMIT 1) AS last_status
      FROM fetcher_runs r1
     GROUP BY fetcher
  `).all();
  const runsByFetcher = Object.fromEntries(lastRuns.map(r => [r.fetcher, r]));

  const fetchers = listFetchers().map(f => ({
    ...f,
    last_success: runsByFetcher[f.name]?.last_success ?? null,
    last_attempt: runsByFetcher[f.name]?.last_attempt ?? null,
    last_status: runsByFetcher[f.name]?.last_status ?? null,
  }));

  // Row counts to show what's in the DB.
  const counts = {
    weather_current: db.prepare('SELECT COUNT(*) AS c FROM weather_current').get().c,
    weather_hourly: db.prepare('SELECT COUNT(*) AS c FROM weather_hourly').get().c,
    market_quotes: db.prepare('SELECT COUNT(*) AS c FROM market_quotes').get().c,
    market_quote_history: db.prepare('SELECT COUNT(*) AS c FROM market_quote_history').get().c,
    watchlist: db.prepare('SELECT COUNT(*) AS c FROM watchlist').get().c,
    news: db.prepare('SELECT COUNT(*) AS c FROM news').get().c,
  };

  res.json({
    status: 'ok',
    canopy_version: '0.1.0-c1',
    schema_version: schemaVersion?.value,
    installed_at: installedAt?.value ? Number(installedAt.value) : null,
    server_time: Math.floor(Date.now() / 1000),
    location: {
      name: process.env.CANOPY_LOCATION_NAME || null,
      lat: process.env.CANOPY_LATITUDE ? Number(process.env.CANOPY_LATITUDE) : null,
      lon: process.env.CANOPY_LONGITUDE ? Number(process.env.CANOPY_LONGITUDE) : null,
      tz: process.env.CANOPY_TIMEZONE || null,
    },
    fetchers,
    table_counts: counts,
  });
});

export default router;
