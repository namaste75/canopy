/**
 * /api/weather-safety — aggregates the Weather & Safety page feeds.
 *
 * All free, no-key US government / public sources, cached per-feed:
 *   nws.points    — NWS gridpoint lookup for Fort Myers (cached long)
 *   nws.forecast  — 7-day + hourly forecast                 (30m)
 *   nws.alerts    — active watches/warnings/advisories       (5m)
 *   nhc           — National Hurricane Center active storms  (30m)
 *   tides         — NOAA Tides & Currents, Ft Myers station  (1h)
 *   aqi           — OpenAQ air quality (keyless)             (30m)
 *   marine        — NOAA NDBC buoy near Ft Myers             (1h)
 *   quakes_fl     — USGS quakes near Florida                 (30m)
 *
 * Sun/moon times are computed client-side (no API).
 * Every feed is defensive: one failure returns null for that section.
 */

import { Router } from 'express';
import { getDb } from '../db.js';

const router = Router();
const now = () => Math.floor(Date.now() / 1000);
const UA = { 'User-Agent': 'Canopy/1.0 (personal weather dashboard)', 'Accept': 'application/geo+json' };

// Fort Myers, FL.
const LAT = 26.640, LON = -81.872;
// NOAA Tides station: Fort Myers (8725520). Marine buoy: 42013 (or nearest).
const TIDE_STATION = '8725520';
const NDBC_BUOY = '42099'; // SW Florida coastal buoy

function getCache(db, key) {
  const row = db.prepare('SELECT payload, expires_at FROM weather_safety_cache WHERE key=?').get(key);
  if (!row) return null;
  if (row.expires_at && row.expires_at < now()) return null;
  try { return JSON.parse(row.payload); } catch { return null; }
}
function setCache(db, key, payload, ttl) {
  db.prepare(`
    INSERT INTO weather_safety_cache (key, payload, fetched_at, expires_at)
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
    const row = db.prepare('SELECT payload FROM weather_safety_cache WHERE key=?').get(key);
    if (row) { try { return JSON.parse(row.payload); } catch {} }
    return { error: err.message };
  }
}

// ───────── NWS (two-step: points → forecast) ─────────

async function nwsPoints(db) {
  // The gridpoint mapping is stable for a location; cache it 30 days.
  return cached(db, 'nws.points', 30 * 86400, async () => {
    const r = await fetch(`https://api.weather.gov/points/${LAT},${LON}`, { headers: UA });
    if (!r.ok) throw new Error(`NWS points ${r.status}`);
    const d = await r.json();
    return {
      forecast: d.properties?.forecast,
      forecastHourly: d.properties?.forecastHourly,
      zone: d.properties?.forecastZone,           // for alerts
      county: d.properties?.county,
      city: d.properties?.relativeLocation?.properties?.city,
      state: d.properties?.relativeLocation?.properties?.state,
    };
  });
}

async function fetchForecast(db) {
  const pts = await nwsPoints(db);
  if (!pts || pts.error || !pts.forecast) throw new Error('no gridpoint');
  const [dailyR, hourlyR] = await Promise.all([
    fetch(pts.forecast, { headers: UA }),
    fetch(pts.forecastHourly, { headers: UA }),
  ]);
  if (!dailyR.ok) throw new Error(`forecast ${dailyR.status}`);
  const daily = await dailyR.json();
  let hourly = null;
  if (hourlyR.ok) { try { hourly = await hourlyR.json(); } catch {} }

  const periods = (daily.properties?.periods || []).slice(0, 14).map(p => ({
    name: p.name, is_daytime: p.isDaytime, temp: p.temperature, unit: p.temperatureUnit,
    wind: p.windSpeed, wind_dir: p.windDirection, short: p.shortForecast, detailed: p.detailedForecast,
    icon: p.icon, precip: p.probabilityOfPrecipitation?.value ?? null,
  }));
  const hours = hourly ? (hourly.properties?.periods || []).slice(0, 12).map(h => ({
    time: h.startTime, temp: h.temperature, unit: h.temperatureUnit,
    short: h.shortForecast, precip: h.probabilityOfPrecipitation?.value ?? null,
  })) : [];

  return { city: pts.city, state: pts.state, periods, hours };
}

async function fetchAlerts(db) {
  // Active alerts for the point. NWS supports point-based alert query.
  const r = await fetch(`https://api.weather.gov/alerts/active?point=${LAT},${LON}`, { headers: UA });
  if (!r.ok) throw new Error(`alerts ${r.status}`);
  const d = await r.json();
  const feats = Array.isArray(d.features) ? d.features : [];
  const alerts = feats.map(f => {
    const p = f.properties || {};
    return {
      event: p.event, severity: p.severity, urgency: p.urgency, certainty: p.certainty,
      headline: p.headline, area: p.areaDesc,
      onset: p.onset, expires: p.expires,
      description: p.description ? p.description.slice(0, 600) : null,
      instruction: p.instruction ? p.instruction.slice(0, 400) : null,
    };
  });
  // Sort by severity rank.
  const rank = { Extreme: 0, Severe: 1, Moderate: 2, Minor: 3, Unknown: 4 };
  alerts.sort((a, b) => (rank[a.severity] ?? 5) - (rank[b.severity] ?? 5));
  return { count: alerts.length, alerts };
}

// ───────── NHC hurricanes ─────────

async function fetchNhc() {
  // NHC CurrentStorms JSON — Atlantic + Eastern Pacific active systems.
  const r = await fetch('https://www.nhc.noaa.gov/CurrentStorms.json', { headers: { 'User-Agent': UA['User-Agent'] } });
  if (!r.ok) throw new Error(`NHC ${r.status}`);
  const d = await r.json();
  const storms = Array.isArray(d.activeStorms) ? d.activeStorms : [];
  // Filter to Atlantic basin (AL) — the ones relevant to Florida.
  const atlantic = storms.filter(s => (s.binNumber || s.id || '').toString().toUpperCase().startsWith('AL') || (s.basin || '').toLowerCase().includes('atlantic'));
  const mapped = (atlantic.length ? atlantic : storms).map(s => ({
    name: s.name, classification: s.classification, intensity: s.intensity,
    pressure: s.pressure, basin: s.basin,
    lat: s.latitudeNumeric ?? null, lon: s.longitudeNumeric ?? null,
    movement: s.movementDir != null ? `${s.movementDir}° at ${s.movementSpeed} kt` : null,
    last_update: s.lastUpdate || null,
    advisory_url: s.publicAdvisory?.url || null,
  }));
  return { active: mapped.length, storms: mapped, season_note: seasonNote() };
}
function seasonNote() {
  const m = new Date().getMonth() + 1; // 1-12
  if (m >= 6 && m <= 11) return 'Atlantic hurricane season (Jun 1 – Nov 30) is active.';
  return 'Outside Atlantic hurricane season (Jun 1 – Nov 30).';
}

// ───────── NOAA tides ─────────

async function fetchTides() {
  const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  // High/low predictions for today.
  const hiloUrl = `https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?product=predictions&application=Canopy&datum=MLLW&station=${TIDE_STATION}&time_zone=lst_ldt&units=english&interval=hilo&format=json&begin_date=${today}&end_date=${today}`;
  // 6-minute curve for the chart (sample down client-side).
  const curveUrl = `https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?product=predictions&application=Canopy&datum=MLLW&station=${TIDE_STATION}&time_zone=lst_ldt&units=english&interval=h&format=json&begin_date=${today}&end_date=${today}`;
  const [hiloR, curveR] = await Promise.all([fetch(hiloUrl), fetch(curveUrl)]);
  if (!hiloR.ok) throw new Error(`tides ${hiloR.status}`);
  const hilo = await hiloR.json();
  let curve = null;
  if (curveR.ok) { try { curve = await curveR.json(); } catch {} }
  const events = (hilo.predictions || []).map(p => ({ t: p.t, v: parseFloat(p.v), type: p.type === 'H' ? 'high' : 'low' }));
  const series = curve && curve.predictions ? curve.predictions.map(p => ({ t: p.t, v: parseFloat(p.v) })) : [];
  return { station: 'Fort Myers', events, series };
}

// ───────── air quality (OpenAQ, keyless) ─────────

async function fetchAqi() {
  // OpenAQ v2 latest measurements near the coordinate.
  const url = `https://api.openaq.org/v2/latest?coordinates=${LAT},${LON}&radius=25000&limit=5&order_by=distance`;
  const r = await fetch(url, { headers: { 'User-Agent': UA['User-Agent'] } });
  if (!r.ok) throw new Error(`OpenAQ ${r.status}`);
  const d = await r.json();
  const results = Array.isArray(d.results) ? d.results : [];
  if (results.length === 0) return { available: false };
  // Flatten measurements, keep the nearest station's pollutants.
  const station = results[0];
  const measures = (station.measurements || []).map(m => ({
    parameter: m.parameter, value: m.value, unit: m.unit, updated: m.lastUpdated,
  }));
  return { available: true, location: station.location, measures };
}

// ───────── marine buoy (NOAA NDBC) ─────────

async function fetchMarine() {
  // NDBC realtime2 latest observation (plain-text .txt). Parse the most recent row.
  const r = await fetch(`https://www.ndbc.noaa.gov/data/realtime2/${NDBC_BUOY}.txt`, { headers: { 'User-Agent': UA['User-Agent'] } });
  if (!r.ok) throw new Error(`NDBC ${r.status}`);
  const text = await r.text();
  const lines = text.split('\n').filter(l => l.trim() && !l.startsWith('#'));
  if (lines.length === 0) return { available: false };
  // Header columns are in the first two #-lines; standard NDBC order:
  // YY MM DD hh mm WDIR WSPD GST WVHT DPD APD MWD PRES ATMP WTMP DEWP VIS PTDY TIDE
  const cols = lines[0].trim().split(/\s+/);
  const num = (i) => { const v = parseFloat(cols[i]); return Number.isFinite(v) && cols[i] !== 'MM' ? v : null; };
  return {
    available: true,
    buoy: NDBC_BUOY,
    wave_height_m: num(8),       // WVHT
    water_temp_c: num(14),       // WTMP
    air_temp_c: num(13),         // ATMP
    wind_speed_ms: num(6),       // WSPD
    wind_dir_deg: num(5),        // WDIR
    pressure_hpa: num(12),       // PRES
  };
}

// ───────── Florida-area earthquakes (USGS) ─────────

async function fetchQuakesFL() {
  // All M2.5+ in last 7 days, then filter to a Florida/Gulf bounding box.
  const r = await fetch('https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_week.geojson', { headers: { 'User-Agent': UA['User-Agent'] } });
  if (!r.ok) throw new Error(`USGS ${r.status}`);
  const d = await r.json();
  const feats = Array.isArray(d.features) ? d.features : [];
  const inBox = feats.filter(f => {
    const [lon, lat] = f.geometry?.coordinates || [];
    return lat > 24 && lat < 31 && lon > -88 && lon < -79; // FL + Gulf
  }).map(f => ({ mag: f.properties?.mag, place: f.properties?.place, time: f.properties?.time }));
  return { count: inBox.length, quakes: inBox.slice(0, 5) };
}

// ───────── route ─────────

router.get('/', async (req, res) => {
  const db = getDb();
  const [forecast, alerts, nhc, tides, aqi, marine, quakes] = await Promise.all([
    cached(db, 'nws.forecast', 30 * 60, () => fetchForecast(db)),
    cached(db, 'nws.alerts', 5 * 60, fetchAlerts),
    cached(db, 'nhc', 30 * 60, fetchNhc),
    cached(db, 'tides', 60 * 60, fetchTides),
    cached(db, 'aqi', 30 * 60, fetchAqi),
    cached(db, 'marine', 60 * 60, fetchMarine),
    cached(db, 'quakes_fl', 30 * 60, fetchQuakesFL),
  ]);
  res.json({
    generated_at: now(),
    location: { lat: LAT, lon: LON, name: 'Fort Myers, FL' },
    forecast, alerts, nhc, tides, aqi, marine, quakes,
  });
});

export default router;
