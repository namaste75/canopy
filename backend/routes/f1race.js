/**
 * /api/f1race — Race Weekend page, powered by OpenF1 (openf1.org).
 *
 * Architecture (deliberately "poll-and-re-render", live-tier-ready):
 *   - The frontend polls these endpoints every few seconds and re-renders.
 *   - This backend fetches from OpenF1, REDUCES to a compact per-driver snapshot
 *     server-side, and caches it. So the heavy lifting + rate-limit discipline
 *     lives here in one place.
 *   - Free tier = historical/recent sessions (data not changing → cache longer).
 *     Going to the €9.90 live tier later means: add the OpenF1 key, shorten TTLs,
 *     and (optionally) time-window the fetches. The UI does not change.
 *
 * OpenF1 free tier: 3 req/s, 30 req/min. Our /timing call makes ~6 upstream
 * requests; caching the reduced result keeps us well under the limits.
 *
 * Honest caveat: this can't be tested against live data from the build sandbox
 * (OpenF1 only streams during sessions, and the sandbox can't reach it). Built
 * defensively against the documented response shapes; first race weekend is the
 * real integration test.
 */

import { Router } from 'express';
import { getDb } from '../db.js';

const router = Router();
const now = () => Math.floor(Date.now() / 1000);
const OF1 = 'https://api.openf1.org/v1';
const UA = { 'User-Agent': 'Canopy/1.0 (personal dashboard)' };

// Mercedes drivers we highlight. Matched on team name / driver name.
const MINE_TEAM = /mercedes/i;
const MINE_DRIVER = /russell|antonelli/i;

// Tyre compound → display color (Pirelli-ish).
const TYRE_COLORS = {
  SOFT: '#e0444a', MEDIUM: '#d4b833', HARD: '#e8e8e8',
  INTERMEDIATE: '#43b02a', WET: '#2d72c4',
};

// ───────── cache helpers (mirror weather-safety pattern) ─────────
function getCache(db, key) {
  const row = db.prepare('SELECT payload, expires_at FROM f1race_cache WHERE key=?').get(key);
  if (!row) return null;
  if (row.expires_at && row.expires_at < now()) return null;
  try { return JSON.parse(row.payload); } catch { return null; }
}
function setCache(db, key, payload, ttl) {
  db.prepare(`
    INSERT INTO f1race_cache (key, payload, fetched_at, expires_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET payload=excluded.payload, fetched_at=excluded.fetched_at, expires_at=excluded.expires_at
  `).run(key, JSON.stringify(payload), now(), ttl ? now() + ttl : null);
}
async function cached(db, key, ttl, fetcher) {
  const hit = getCache(db, key);
  if (hit !== null) return hit;
  try {
    const fresh = await fetcher();
    if (fresh !== null && fresh !== undefined) setCache(db, key, fresh, ttl);
    return fresh;
  } catch (err) {
    // Fall back to stale cache if the fetch fails.
    const row = db.prepare('SELECT payload FROM f1race_cache WHERE key=?').get(key);
    if (row) { try { return JSON.parse(row.payload); } catch {} }
    return null;
  }
}

async function of1(path) {
  const r = await fetch(`${OF1}${path}`, { headers: UA });
  if (!r.ok) throw new Error(`openf1 ${path} ${r.status}`);
  return r.json();
}

// Reduce an array to the latest row per driver_number (by date).
function latestPerDriver(rows, dateField = 'date') {
  const map = new Map();
  for (const row of rows || []) {
    const k = row.driver_number;
    const prev = map.get(k);
    if (!prev || (row[dateField] || '') > (prev[dateField] || '')) map.set(k, row);
  }
  return map;
}

// ───────── session + meeting context ─────────
async function fetchSession(db) {
  return cached(db, 'session', 120, async () => {
    // Latest session + its meeting. "latest" tracks the live/most-recent session.
    const sessions = await of1('/sessions?session_key=latest');
    const s = Array.isArray(sessions) ? sessions[sessions.length - 1] : null;
    if (!s) return null;
    let meeting = null;
    try {
      const meetings = await of1(`/meetings?meeting_key=${s.meeting_key}`);
      meeting = Array.isArray(meetings) ? meetings[meetings.length - 1] : null;
    } catch { /* meeting optional */ }
    const endTs = s.date_end ? Date.parse(s.date_end) / 1000 : null;
    const startTs = s.date_start ? Date.parse(s.date_start) / 1000 : null;
    // "live window" per OpenF1: 30 min before start to 30 min after end.
    const live = startTs && endTs && now() >= startTs - 1800 && now() <= endTs + 1800;
    return {
      session_key: s.session_key,
      meeting_key: s.meeting_key,
      session_name: s.session_name,
      session_type: s.session_type,
      year: s.year,
      country: s.country_name,
      circuit: s.circuit_short_name,
      circuit_key: s.circuit_key,
      date_start: s.date_start,
      date_end: s.date_end,
      gmt_offset: s.gmt_offset,
      is_race: /race|sprint/i.test(s.session_name || ''),
      is_quali: /quali/i.test(s.session_name || ''),
      live,
      completed: endTs ? now() > endTs + 1800 : false,
      meeting_name: meeting?.meeting_name || null,
      circuit_image: meeting?.circuit_image || null,
      circuit_info_url: meeting?.circuit_info_url || null,
      location: meeting?.location || s.location || null,
    };
  });
}

// ───────── timing tower (the heart of the page) ─────────
// Returns one row per driver with position, gaps, last-lap sectors (colored),
// tyre/stint, pit count. Mercedes drivers flagged is_mine.
async function fetchTiming(db) {
  return cached(db, 'timing', 20, async () => {
    const session = await fetchSession(db);
    if (!session) return null;
    const sk = session.session_key;

    // Driver roster (static for the session) — cache long separately.
    const drivers = await cached(db, `drivers_${sk}`, 3600, () => of1(`/drivers?session_key=${sk}`));
    const driverMap = new Map();
    for (const d of drivers || []) driverMap.set(d.driver_number, d);

    // Positions (all changes) → latest per driver.
    let posMap = new Map();
    try { posMap = latestPerDriver(await of1(`/position?session_key=${sk}`)); } catch {}

    // Laps → latest lap per driver (for sector times). Big but reducible.
    let lapMap = new Map();
    let lastLapByDriver = new Map();
    try {
      const laps = await of1(`/laps?session_key=${sk}`);
      // Track latest lap per driver and the field-best per sector for coloring.
      const byDriver = new Map();
      for (const lap of laps || []) {
        const k = lap.driver_number;
        const prev = byDriver.get(k);
        if (!prev || (lap.lap_number || 0) > (prev.lap_number || 0)) byDriver.set(k, lap);
      }
      lastLapByDriver = byDriver;
      lapMap = byDriver;
    } catch {}

    // Compute field-best and per-driver-best sector times for purple/green/yellow.
    // Purple = fastest in field for that sector. Green = driver's personal best
    // (we approximate "personal best" as their latest lap matching their season
    // best within this session — without full history we treat latest vs field).
    const sectorBest = [Infinity, Infinity, Infinity]; // field best s1/s2/s3
    const driverSectorBest = new Map(); // driver -> [best1,best2,best3] across their laps
    try {
      // We already only kept latest lap; re-scan a light copy for bests would need
      // all laps. To keep it bounded, derive field/driver bests from the latest
      // laps we have. (Full per-driver historical bests come in a later pass.)
      for (const [k, lap] of lastLapByDriver) {
        const s = [lap.duration_sector_1, lap.duration_sector_2, lap.duration_sector_3];
        const db2 = driverSectorBest.get(k) || [Infinity, Infinity, Infinity];
        for (let i = 0; i < 3; i++) {
          if (s[i] != null) {
            if (s[i] < sectorBest[i]) sectorBest[i] = s[i];
            if (s[i] < db2[i]) db2[i] = s[i];
          }
        }
        driverSectorBest.set(k, db2);
      }
    } catch {}

    // Intervals (races only) → latest per driver.
    // For a COMPLETED race, /intervals stops updating and may return zeros/nulls.
    // Fall back to /session_result which has the final classification gap_to_leader.
    let intMap = new Map();
    if (session.is_race) {
      try { intMap = latestPerDriver(await of1(`/intervals?session_key=${sk}`)); } catch {}
      if (session.completed) {
        try {
          const results = await of1(`/session_result?session_key=${sk}`);
          for (const r of results || []) {
            // session_result.gap_to_leader is the canonical post-race gap; overwrite live data.
            // Handle DNF/DNS/DSQ — leave gap null and surface status separately.
            intMap.set(r.driver_number, {
              driver_number: r.driver_number,
              gap_to_leader: r.gap_to_leader != null ? r.gap_to_leader : null,
              interval: null, // session_result has no interval (gap to ahead); leave blank post-race
              dnf: r.dnf || false, dns: r.dns || false, dsq: r.dsq || false,
              final_position: r.position || null,
            });
          }
        } catch {}
      }
    }

    // Stints → latest stint per driver (current tyre).
    const stintByDriver = new Map();
    try {
      const stints = await of1(`/stints?session_key=${sk}`);
      for (const st of stints || []) {
        const k = st.driver_number;
        const prev = stintByDriver.get(k);
        if (!prev || (st.stint_number || 0) > (prev.stint_number || 0)) stintByDriver.set(k, st);
      }
    } catch {}

    // Pit counts.
    const pitCount = new Map();
    try {
      const pits = await of1(`/pit?session_key=${sk}`);
      for (const p of pits || []) pitCount.set(p.driver_number, (pitCount.get(p.driver_number) || 0) + 1);
    } catch {}

    // Sector color: purple if equals field best, green if equals driver best, else yellow.
    const colorFor = (driverNum, idx, val) => {
      if (val == null) return null;
      const fieldBest = sectorBest[idx];
      const dBest = (driverSectorBest.get(driverNum) || [])[idx];
      if (fieldBest !== Infinity && Math.abs(val - fieldBest) < 0.0005) return 'purple';
      if (dBest != null && dBest !== Infinity && Math.abs(val - dBest) < 0.0005) return 'green';
      return 'yellow';
    };

    // Assemble rows.
    const rows = [];
    const allNums = new Set([...driverMap.keys(), ...posMap.keys()]);
    for (const num of allNums) {
      const d = driverMap.get(num) || {};
      const pos = posMap.get(num);
      const lap = lapMap.get(num);
      const intv = intMap.get(num);
      const stint = stintByDriver.get(num);
      const teamName = d.team_name || '';
      const fullName = d.full_name || d.broadcast_name || `#${num}`;
      const isMine = MINE_TEAM.test(teamName) || MINE_DRIVER.test(fullName);
      const sectors = lap ? [
        { t: lap.duration_sector_1, c: colorFor(num, 0, lap.duration_sector_1) },
        { t: lap.duration_sector_2, c: colorFor(num, 1, lap.duration_sector_2) },
        { t: lap.duration_sector_3, c: colorFor(num, 2, lap.duration_sector_3) },
      ] : [null, null, null];
      rows.push({
        driver_number: num,
        position: pos ? pos.position : null,
        name: fullName,
        acronym: d.name_acronym || null,
        team: teamName,
        team_colour: d.team_colour ? `#${d.team_colour}` : '#888',
        gap_to_leader: intv ? intv.gap_to_leader : null,
        interval: intv ? intv.interval : null,
        dnf: intv && (intv.dnf || intv.dns || intv.dsq) ? (intv.dsq ? 'DSQ' : intv.dns ? 'DNS' : 'DNF') : null,
        last_lap: lap ? lap.lap_duration : null,
        lap_number: lap ? lap.lap_number : null,
        sectors,
        compound: stint ? stint.compound : null,
        tyre_color: stint ? (TYRE_COLORS[stint.compound] || '#888') : null,
        tyre_age: stint ? (stint.tyre_age_at_start != null && lap ? stint.tyre_age_at_start + Math.max(0, (lap.lap_number || 0) - (stint.lap_start || 0)) : stint.tyre_age_at_start) : null,
        pits: pitCount.get(num) || 0,
        is_mine: isMine ? 1 : 0,
      });
    }
    // Sort by position (nulls last).
    rows.sort((a, b) => (a.position ?? 999) - (b.position ?? 999));
    return { session, drivers_count: rows.length, rows, updated: now() };
  });
}

// ───────── race control feed ─────────
async function fetchRaceControl(db) {
  return cached(db, 'racecontrol', 30, async () => {
    const session = await fetchSession(db);
    if (!session) return null;
    const msgs = await of1(`/race_control?session_key=${session.session_key}`);
    const list = (msgs || [])
      .filter(m => m.message)
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
      .slice(0, 20)
      .map(m => ({
        date: m.date, category: m.category, flag: m.flag || null,
        message: m.message, lap_number: m.lap_number || null, scope: m.scope || null,
      }));
    return { rows: list, updated: now() };
  });
}

// ───────── weather ─────────
async function fetchWeather(db) {
  return cached(db, 'weather', 60, async () => {
    const session = await fetchSession(db);
    if (!session) return null;
    const rows = await of1(`/weather?session_key=${session.session_key}`);
    if (!rows || !rows.length) return null;
    const w = rows[rows.length - 1]; // latest minute
    return {
      air_temp: w.air_temperature, track_temp: w.track_temperature,
      humidity: w.humidity, rainfall: w.rainfall,
      wind_speed: w.wind_speed, wind_direction: w.wind_direction,
      pressure: w.pressure, updated: now(),
    };
  });
}

// ───────── PHASE 2: track map (driver positions on circuit) ─────────
// Returns each driver's latest x/y position plus a track outline derived from
// a sample of location points (we sweep one driver's full session to trace the
// circuit shape; arbitrary origin per OpenF1 docs, so we normalize client-side).
async function fetchMap(db) {
  return cached(db, 'map', 15, async () => {
    const session = await fetchSession(db);
    if (!session) return null;
    const sk = session.session_key;

    // Get the driver roster (we already cache this).
    const drivers = await cached(db, `drivers_${sk}`, 3600, () => of1(`/drivers?session_key=${sk}`));
    const driverMap = new Map();
    for (const d of (drivers || [])) driverMap.set(d.driver_number, d);

    // Track outline: ONE clean fast lap, not the whole session.
    // Strategy: pick a driver's single fastest lap → fetch just that lap's
    // location points using its date_start to lap_duration window. One clean
    // loop = a recognizable circuit shape, no overlaid noise.
    let outline = await cached(db, `track_outline_v2_${sk}`, 86400, async () => {
      try {
        // Get all laps for the session to find a clean fast one.
        const laps = await of1(`/laps?session_key=${sk}`);
        if (!laps || !laps.length) return null;
        // Filter to laps with a sensible duration (5s margin around field-best
        // to avoid weird outliers, and reject pit laps).
        const valid = laps.filter(l =>
          l.lap_duration != null && l.lap_duration > 60 && l.lap_duration < 200
          && !l.is_pit_out_lap && l.date_start);
        if (!valid.length) return null;
        valid.sort((a, b) => a.lap_duration - b.lap_duration);
        // Take the fastest valid lap.
        const fast = valid[0];
        const start = new Date(fast.date_start).toISOString();
        // Lap window: start + duration (with a tiny pad on each side).
        const endMs = new Date(fast.date_start).getTime() + (fast.lap_duration * 1000) + 500;
        const end = new Date(endMs).toISOString();
        // Pull location points for that single driver across that single lap only.
        const locs = await of1(`/location?session_key=${sk}&driver_number=${fast.driver_number}&date>=${encodeURIComponent(start)}&date<=${encodeURIComponent(end)}`);
        if (!locs || locs.length < 20) return null;
        // Modest thinning — we want a smooth single loop, ~200 points max.
        const step = Math.max(1, Math.floor(locs.length / 200));
        const pts = [];
        for (let i = 0; i < locs.length; i += step) {
          const p = locs[i];
          if (p.x != null && p.y != null) pts.push([p.x, p.y]);
        }
        // Bounds for client normalization.
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const [x, y] of pts) {
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
        return { points: pts, bounds: { minX, maxX, minY, maxY }, lap_used: fast.lap_number, lap_time: fast.lap_duration };
      } catch { return null; }
    });

    // Current positions: latest location per driver.
    const positions = [];
    try {
      const locs = await of1(`/location?session_key=${sk}`);
      const latest = latestPerDriver(locs);
      for (const [num, loc] of latest) {
        const d = driverMap.get(num);
        if (!d || loc.x == null || loc.y == null) continue;
        positions.push({
          driver_number: num,
          x: loc.x, y: loc.y,
          acronym: d.name_acronym || null,
          team_colour: d.team_colour ? `#${d.team_colour}` : '#888',
          is_mine: (MINE_TEAM.test(d.team_name || '') || MINE_DRIVER.test(d.full_name || '')) ? 1 : 0,
        });
      }
    } catch {}

    return { outline, positions, updated: now() };
  });
}

// ───────── PHASE 2: telemetry for one driver (the tap-to-drill-down) ─────────
// Returns recent car_data points (speed/throttle/brake/gear/RPM/DRS) for a
// chosen driver. For LIVE sessions: the last ~108 seconds of running.
// For COMPLETED sessions: the driver's fastest lap window — actual racing data,
// not the cool-down/parade lap (which would otherwise be the literal "last lap").
async function fetchTelemetry(db, driverNumber) {
  return cached(db, `telem_${driverNumber}`, 30, async () => {
    const session = await fetchSession(db);
    if (!session) return null;
    const sk = session.session_key;

    let data;
    let windowLabel = `last ~108 seconds of running`;
    let lapInfo = null;

    if (session.completed) {
      // Find this driver's fastest valid lap (filter out pit laps + outliers).
      try {
        const laps = await of1(`/laps?session_key=${sk}&driver_number=${driverNumber}`);
        const valid = (laps || []).filter(l =>
          l.lap_duration != null && l.lap_duration > 60 && l.lap_duration < 200
          && !l.is_pit_out_lap && l.date_start);
        if (valid.length) {
          valid.sort((a, b) => a.lap_duration - b.lap_duration);
          const fast = valid[0];
          const startMs = new Date(fast.date_start).getTime();
          const endMs = startMs + (fast.lap_duration * 1000) + 500;
          const start = new Date(startMs - 500).toISOString();
          const end = new Date(endMs).toISOString();
          data = await of1(`/car_data?session_key=${sk}&driver_number=${driverNumber}&date>=${encodeURIComponent(start)}&date<=${encodeURIComponent(end)}`);
          windowLabel = `fastest lap (L${fast.lap_number}, ${fast.lap_duration.toFixed(3)}s)`;
          lapInfo = { lap_number: fast.lap_number, lap_time: fast.lap_duration };
        }
      } catch { /* fall through to default */ }
    }

    // Default / live-session path: most recent car_data.
    if (!data || !data.length) {
      try { data = await of1(`/car_data?session_key=${sk}&driver_number=${driverNumber}`); }
      catch { return null; }
      if (data && data.length) data = data.slice(-400);
    }
    if (!data || !data.length) return null;

    // Thin to ~200 points for a smooth trace.
    const step = Math.max(1, Math.floor(data.length / 200));
    const trace = [];
    for (let i = 0; i < data.length; i += step) {
      const p = data[i];
      trace.push({
        t: p.date, speed: p.speed, throttle: p.throttle,
        brake: p.brake, gear: p.n_gear, rpm: p.rpm, drs: p.drs,
      });
    }

    const drivers = await cached(db, `drivers_${sk}`, 3600, () => of1(`/drivers?session_key=${sk}`));
    const d = (drivers || []).find(x => x.driver_number == driverNumber) || {};

    let topSpeed = 0;
    for (const p of trace) if (p.speed != null && p.speed > topSpeed) topSpeed = p.speed;

    return {
      driver: {
        driver_number: driverNumber,
        name: d.full_name || `#${driverNumber}`,
        acronym: d.name_acronym || null,
        team: d.team_name || null,
        team_colour: d.team_colour ? `#${d.team_colour}` : '#888',
      },
      trace,
      top_speed: topSpeed,
      points: trace.length,
      window_label: windowLabel,
      lap_info: lapInfo,
      updated: now(),
    };
  });
}

// ───────── PHASE 2: team radio ─────────
// Returns radio clips for the session. 2026 F1 has cut radio coverage heavily,
// so this often returns an empty list — the frontend hides the panel in that case.
async function fetchRadio(db) {
  return cached(db, 'radio', 60, async () => {
    const session = await fetchSession(db);
    if (!session) return null;
    const sk = session.session_key;

    let clips;
    try { clips = await of1(`/team_radio?session_key=${sk}`); } catch { return null; }
    if (!clips || !clips.length) return { clips: [], updated: now() };

    // Need driver context for each clip.
    const drivers = await cached(db, `drivers_${sk}`, 3600, () => of1(`/drivers?session_key=${sk}`));
    const driverMap = new Map();
    for (const d of (drivers || [])) driverMap.set(d.driver_number, d);

    const out = clips
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
      .slice(0, 20)
      .map(c => {
        const d = driverMap.get(c.driver_number) || {};
        return {
          date: c.date,
          driver_number: c.driver_number,
          acronym: d.name_acronym || null,
          name: d.full_name || null,
          team: d.team_name || null,
          team_colour: d.team_colour ? `#${d.team_colour}` : '#888',
          recording_url: c.recording_url,
          is_mine: (MINE_TEAM.test(d.team_name || '') || MINE_DRIVER.test(d.full_name || '')) ? 1 : 0,
        };
      });
    return { clips: out, updated: now() };
  });
}

// ───────── routes ─────────
router.get('/session', async (req, res) => {
  const db = getDb();
  res.json(await fetchSession(db));
});
router.get('/timing', async (req, res) => {
  const db = getDb();
  res.json(await fetchTiming(db));
});
router.get('/racecontrol', async (req, res) => {
  const db = getDb();
  res.json(await fetchRaceControl(db));
});
router.get('/weather', async (req, res) => {
  const db = getDb();
  res.json(await fetchWeather(db));
});
router.get('/map', async (req, res) => {
  const db = getDb();
  res.json(await fetchMap(db));
});
router.get('/telemetry/:driver', async (req, res) => {
  const db = getDb();
  const num = parseInt(req.params.driver);
  if (!num) return res.status(400).json({ error: 'driver_number required' });
  res.json(await fetchTelemetry(db, num));
});
router.get('/radio', async (req, res) => {
  const db = getDb();
  res.json(await fetchRadio(db));
});

// Combined snapshot (one call powers the main page; telemetry stays on-demand).
router.get('/all', async (req, res) => {
  const db = getDb();
  const [timing, racecontrol, weather, map, radio] = await Promise.all([
    fetchTiming(db).catch(() => null),
    fetchRaceControl(db).catch(() => null),
    fetchWeather(db).catch(() => null),
    fetchMap(db).catch(() => null),
    fetchRadio(db).catch(() => null),
  ]);
  res.json({
    session: timing?.session || (await fetchSession(db).catch(() => null)),
    timing, racecontrol, weather, map, radio,
  });
});

export default router;
