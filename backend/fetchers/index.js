/**
 * Fetcher framework.
 *
 * A fetcher is a job that pulls data from an external API and writes it to SQLite.
 * Each fetcher declares:
 *   - name:       short id, used for logging
 *   - schedule:   cron expression (or 'manual' for trigger-only)
 *   - requires:   array of env var names that must be set; if any is missing,
 *                 the fetcher is skipped (logged as 'skipped')
 *   - enabledBy:  optional env flag name (e.g., FETCHER_WEATHER_ENABLED)
 *   - run(db, log):  async function that does the work
 *
 * The framework handles:
 *   - skipping when keys/flags are missing
 *   - logging every run to fetcher_runs
 *   - catching errors so one bad fetcher doesn't crash the process
 */

import cron from 'node-cron';
import { getDb } from '../db.js';

const _registered = [];

export function register(fetcher) {
  _registered.push(fetcher);
}

export function listFetchers() {
  return _registered.map(f => ({
    name: f.name,
    schedule: f.schedule,
    requires: f.requires || [],
    enabledBy: f.enabledBy || null,
    state: _fetcherState(f),
  }));
}

function _fetcherState(f) {
  if (f.enabledBy && process.env[f.enabledBy] !== 'true') return 'disabled';
  const missing = (f.requires || []).filter(k => !process.env[k]);
  if (missing.length) return `waiting_for_keys:${missing.join(',')}`;
  return 'ready';
}

async function _runOne(fetcher) {
  const db = getDb();
  const state = _fetcherState(fetcher);

  if (state !== 'ready') {
    db.prepare(`
      INSERT INTO fetcher_runs (fetcher, started_at, finished_at, status, message)
      VALUES (?, ?, ?, 'skipped', ?)
    `).run(fetcher.name, nowSec(), nowSec(), state);
    console.log(`[fetcher:${fetcher.name}] skipped (${state})`);
    return;
  }

  const startedAt = nowSec();
  const runId = db.prepare(`
    INSERT INTO fetcher_runs (fetcher, started_at, status)
    VALUES (?, ?, 'running')
  `).run(fetcher.name, startedAt).lastInsertRowid;

  const log = (msg) => console.log(`[fetcher:${fetcher.name}] ${msg}`);

  try {
    const result = await fetcher.run(db, log);
    db.prepare(`
      UPDATE fetcher_runs
         SET finished_at = ?, status = 'success', records_written = ?, message = ?
       WHERE id = ?
    `).run(nowSec(), result?.records_written ?? 0, result?.message ?? null, runId);
    log(`success (${result?.records_written ?? 0} records)`);
  } catch (err) {
    db.prepare(`
      UPDATE fetcher_runs
         SET finished_at = ?, status = 'error', message = ?
       WHERE id = ?
    `).run(nowSec(), String(err?.message ?? err), runId);
    log(`error: ${err?.message ?? err}`);
  }
}

export async function runFetcher(name) {
  const f = _registered.find(x => x.name === name);
  if (!f) throw new Error(`No fetcher named ${name}`);
  await _runOne(f);
}

export function startScheduler() {
  for (const fetcher of _registered) {
    if (!fetcher.schedule || fetcher.schedule === 'manual') continue;

    if (!cron.validate(fetcher.schedule)) {
      console.error(`[scheduler] invalid cron for ${fetcher.name}: ${fetcher.schedule}`);
      continue;
    }

    cron.schedule(fetcher.schedule, () => { _runOne(fetcher); }, {
      timezone: process.env.CANOPY_TIMEZONE || 'America/New_York',
    });
    console.log(`[scheduler] registered ${fetcher.name} on "${fetcher.schedule}"`);
  }
}

export function nowSec() {
  return Math.floor(Date.now() / 1000);
}
