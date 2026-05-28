/**
 * Scheduled maintenance jobs, registered as fetchers so they get the same
 * scheduling, run-logging, and health-panel visibility as data fetchers.
 *
 *   networth  — once daily, record a net-worth snapshot (portfolio + goals)
 *   retention — once daily, prune old news/sports rows per settings
 *
 * Neither requires an API key or an enable flag; both always run.
 */

import { register } from './index.js';
import { computeNetWorth, runRetention } from '../routes/settings.js';

const todayStr = () => new Date().toISOString().slice(0, 10);
const nowSec = () => Math.floor(Date.now() / 1000);

register({
  name: 'networth',
  schedule: '15 6 * * *',   // 6:15 AM daily — after overnight prices settle
  requires: [],
  async run(db, log) {
    const nw = computeNetWorth(db);
    const today = todayStr();
    db.prepare(`
      INSERT INTO networth_snapshots (snapshot_date, portfolio_value, goals_total, total, created_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(snapshot_date) DO UPDATE SET
        portfolio_value=excluded.portfolio_value, goals_total=excluded.goals_total,
        total=excluded.total, created_at=excluded.created_at
    `).run(today, nw.portfolioValue, nw.goalsTotal, nw.total, nowSec());
    log(`snapshot ${today}: total $${Math.round(nw.total).toLocaleString()}`);
    return { records_written: 1, message: `net worth $${Math.round(nw.total).toLocaleString()}` };
  },
});

register({
  name: 'retention',
  schedule: '30 4 * * *',   // 4:30 AM daily — quiet hours
  requires: [],
  async run(db, log) {
    const deleted = runRetention(db);
    log(`pruned ${deleted} old rows`);
    return { records_written: 0, message: `pruned ${deleted} rows` };
  },
});
