/**
 * /api/discover — aggregates the Discover page's server-side feeds.
 *
 * Each feed is cached in discover_cache with its own TTL so the page loads
 * fast and we respect free-tier limits. All fetches are defensive: a failed
 * feed returns null for that section rather than failing the whole page.
 *
 * Feeds here (server-cached):
 *   apod         — NASA Astronomy Picture of the Day        (daily)
 *   launches     — upcoming US/FL rocket launches            (1h)
 *   earthquakes  — significant quakes, last 24h (USGS)       (15m)
 *   btc          — bitcoin block height + halving countdown  (10m)
 *   onthisday    — Wikipedia "on this day"                   (daily)
 *   flashback    — historical stock returns (reuses quotes)  (computed)
 *
 * Live/client-side (not here): ISS position, moon phase, mars comparison,
 * today's number, dad joke.
 */

import { Router } from 'express';
import { getDb } from '../db.js';

const router = Router();
const now = () => Math.floor(Date.now() / 1000);
const UA = { 'User-Agent': 'Canopy/1.0 (personal dashboard)' };

// ───────── cache helpers ─────────

function getCache(db, key) {
  const row = db.prepare('SELECT payload, expires_at FROM discover_cache WHERE key=?').get(key);
  if (!row) return null;
  if (row.expires_at && row.expires_at < now()) return null;
  try { return JSON.parse(row.payload); } catch { return null; }
}
function setCache(db, key, payload, ttlSec) {
  db.prepare(`
    INSERT INTO discover_cache (key, payload, fetched_at, expires_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET payload=excluded.payload, fetched_at=excluded.fetched_at, expires_at=excluded.expires_at
  `).run(key, JSON.stringify(payload), now(), ttlSec ? now() + ttlSec : null);
}

async function cached(db, key, ttlSec, fetcher) {
  const hit = getCache(db, key);
  if (hit !== null) return hit;
  try {
    const fresh = await fetcher();
    if (fresh !== null && fresh !== undefined) setCache(db, key, fresh, ttlSec);
    return fresh;
  } catch (err) {
    // On failure, return stale cache if any (even if expired), else null.
    const row = db.prepare('SELECT payload FROM discover_cache WHERE key=?').get(key);
    if (row) { try { return JSON.parse(row.payload); } catch {} }
    return { error: err.message };
  }
}

// ───────── individual feeds ─────────

async function fetchApod() {
  const key = process.env.NASA_API_KEY || 'DEMO_KEY';
  const r = await fetch(`https://api.nasa.gov/planetary/apod?api_key=${key}`, { headers: UA });
  if (!r.ok) throw new Error(`APOD ${r.status}`);
  const d = await r.json();
  return {
    title: d.title,
    date: d.date,
    explanation: d.explanation,
    media_type: d.media_type,           // 'image' | 'video'
    url: d.url,
    hdurl: d.hdurl || null,
    copyright: d.copyright || null,
  };
}

async function fetchLaunches() {
  // The Space Devs — Launch Library 2 (free, no key). Filter to US.
  // We pull upcoming launches and prioritize FL pads (Cape Canaveral / KSC).
  const url = 'https://ll.thespacedevs.com/2.2.0/launch/upcoming/?limit=12&mode=list';
  const r = await fetch(url, { headers: UA });
  if (!r.ok) throw new Error(`launches ${r.status}`);
  const d = await r.json();
  const results = Array.isArray(d.results) ? d.results : [];
  const mapped = results.map(L => {
    const padName = L.pad?.name || L.pad?.location?.name || '';
    const loc = L.pad?.location?.name || '';
    const isFL = /florida|canaveral|kennedy|cape/i.test(`${padName} ${loc}`);
    const isUS = isFL || /united states|usa|vandenberg|wallops|texas|boca chica|starbase/i.test(`${padName} ${loc}`);
    return {
      name: L.name,
      provider: L.launch_service_provider?.name || '',
      net: L.net,                        // ISO datetime
      status: L.status?.abbrev || L.status?.name || '',
      pad: padName,
      location: loc,
      is_florida: isFL,
      is_us: isUS,
      image: L.image || null,
    };
  });
  // Keep US launches; sort FL first, then by date.
  const us = mapped.filter(m => m.is_us);
  us.sort((a, b) => (b.is_florida - a.is_florida) || (new Date(a.net) - new Date(b.net)));
  return us.slice(0, 5);
}

async function fetchEarthquakes() {
  // USGS — significant + M4.5+ in last 24h, free, no key.
  const url = 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_day.geojson';
  const r = await fetch(url, { headers: UA });
  if (!r.ok) throw new Error(`USGS ${r.status}`);
  const d = await r.json();
  const feats = Array.isArray(d.features) ? d.features : [];
  const quakes = feats.map(f => ({
    mag: f.properties?.mag,
    place: f.properties?.place,
    time: f.properties?.time,            // ms epoch
    url: f.properties?.url,
    lon: f.geometry?.coordinates?.[0],
    lat: f.geometry?.coordinates?.[1],
    depth: f.geometry?.coordinates?.[2],
  })).filter(q => q.mag != null).sort((a, b) => b.time - a.time);
  return { count: quakes.length, quakes: quakes.slice(0, 8) };
}

async function fetchBtc() {
  // Block height from mempool.space (free, no key).
  const r = await fetch('https://mempool.space/api/blocks/tip/height', { headers: UA });
  if (!r.ok) throw new Error(`btc ${r.status}`);
  const height = parseInt(await r.text());
  if (!Number.isFinite(height)) throw new Error('bad height');
  // Halving every 210,000 blocks.
  const HALVING_INTERVAL = 210000;
  const nextHalvingBlock = Math.ceil((height + 1) / HALVING_INTERVAL) * HALVING_INTERVAL;
  const blocksRemaining = nextHalvingBlock - height;
  const halvingNumber = nextHalvingBlock / HALVING_INTERVAL;
  // ~10 min per block.
  const etaSeconds = blocksRemaining * 10 * 60;
  return {
    height,
    next_halving_block: nextHalvingBlock,
    blocks_remaining: blocksRemaining,
    halving_number: halvingNumber,
    eta_seconds: etaSeconds,
  };
}

async function fetchAsteroids() {
  // NASA NeoWs — near-earth objects with close approaches today.
  const key = process.env.NASA_API_KEY || 'DEMO_KEY';
  const today = new Date().toISOString().slice(0, 10);
  const url = `https://api.nasa.gov/neo/rest/v1/feed?start_date=${today}&end_date=${today}&api_key=${key}`;
  const r = await fetch(url, { headers: UA });
  if (!r.ok) throw new Error(`NeoWs ${r.status}`);
  const d = await r.json();
  const byDate = d.near_earth_objects || {};
  const list = byDate[today] || [];
  const objects = list.map(o => {
    const approach = (o.close_approach_data && o.close_approach_data[0]) || {};
    const dia = o.estimated_diameter?.meters || {};
    return {
      name: o.name?.replace(/[()]/g, '') || 'Unknown',
      hazardous: !!o.is_potentially_hazardous_asteroid,
      diameter_min_m: dia.estimated_diameter_min ? Math.round(dia.estimated_diameter_min) : null,
      diameter_max_m: dia.estimated_diameter_max ? Math.round(dia.estimated_diameter_max) : null,
      miss_km: approach.miss_distance?.kilometers ? Math.round(parseFloat(approach.miss_distance.kilometers)) : null,
      miss_lunar: approach.miss_distance?.lunar ? parseFloat(approach.miss_distance.lunar) : null,
      velocity_kph: approach.relative_velocity?.kilometers_per_hour ? Math.round(parseFloat(approach.relative_velocity.kilometers_per_hour)) : null,
      approach_time: approach.close_approach_date_full || approach.close_approach_date || null,
    };
  }).sort((a, b) => (a.miss_km ?? Infinity) - (b.miss_km ?? Infinity));
  return {
    count: list.length,
    hazardous_count: objects.filter(o => o.hazardous).length,
    closest: objects.slice(0, 6),
  };
}

async function fetchEpic() {
  // NASA EPIC — natural-color full-disk Earth images from DSCOVR.
  const key = process.env.NASA_API_KEY || 'DEMO_KEY';
  const r = await fetch(`https://api.nasa.gov/EPIC/api/natural?api_key=${key}`, { headers: UA });
  if (!r.ok) throw new Error(`EPIC ${r.status}`);
  const d = await r.json();
  if (!Array.isArray(d) || d.length === 0) return null;
  const latest = d[0];
  // Build the archive image URL from the date in the record.
  // identifier date like '2026-05-21 00:00:00' → path YYYY/MM/DD.
  const dateStr = (latest.date || '').slice(0, 10);     // YYYY-MM-DD
  const [yy, mm, dd] = dateStr.split('-');
  const imgUrl = (yy && mm && dd && latest.image)
    ? `https://api.nasa.gov/EPIC/archive/natural/${yy}/${mm}/${dd}/png/${latest.image}.png?api_key=${key}`
    : null;
  return {
    caption: latest.caption || 'Earth from DSCOVR, ~1.5 million km away',
    date: latest.date || null,
    image_url: imgUrl,
    available: d.length,
  };
}

async function fetchOnThisDay() {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const url = `https://api.wikimedia.org/feed/v1/wikipedia/en/onthisday/all/${mm}/${dd}`;
  const r = await fetch(url, { headers: UA });
  if (!r.ok) throw new Error(`onthisday ${r.status}`);
  const data = await r.json();
  const events = (data.events || []).slice(0, 12).map(e => ({
    year: e.year,
    text: e.text,
    page: e.pages?.[0]?.content_urls?.desktop?.page || null,
  })).sort((a, b) => b.year - a.year);
  const births = (data.births || []).slice(0, 5).map(b => ({ year: b.year, text: b.text }));
  return { date: `${mm}-${dd}`, events, births };
}

// Historical stock flashback — "$1000 N years ago". Uses market_quote_history
// if we have enough history; otherwise returns null (history accrues over time).
function computeFlashback(db) {
  const symbols = ['NVDA', 'AAPL', 'MSFT', 'TSLA', 'BTC'];
  const out = [];
  for (const sym of symbols) {
    const current = db.prepare('SELECT price FROM market_quotes WHERE symbol=?').get(sym);
    if (!current?.price) continue;
    // Oldest price we have on record.
    const oldest = db.prepare(`
      SELECT price, ts FROM market_quote_history WHERE symbol=? ORDER BY ts ASC LIMIT 1
    `).get(sym);
    if (!oldest?.price) {
      out.push({ symbol: sym, current: current.price, has_history: false });
      continue;
    }
    const days = Math.max(1, Math.round((now() - oldest.ts) / 86400));
    const multiple = current.price / oldest.price;
    out.push({
      symbol: sym,
      current: current.price,
      then: oldest.price,
      days_ago: days,
      multiple,
      value_of_1000: Math.round(1000 * multiple),
      has_history: true,
    });
  }
  return out;
}

// ───────── route ─────────

router.get('/', async (req, res) => {
  const db = getDb();
  const [apod, launches, earthquakes, btc, onthisday, asteroids, epic] = await Promise.all([
    cached(db, 'apod', 6 * 3600, fetchApod),
    cached(db, 'launches', 3600, fetchLaunches),
    cached(db, 'earthquakes', 15 * 60, fetchEarthquakes),
    cached(db, 'btc', 10 * 60, fetchBtc),
    cached(db, `onthisday.${new Date().toISOString().slice(0,10)}`, 24 * 3600, fetchOnThisDay),
    cached(db, `asteroids.${new Date().toISOString().slice(0,10)}`, 6 * 3600, fetchAsteroids),
    cached(db, 'epic', 2 * 3600, fetchEpic),
  ]);
  const flashback = computeFlashback(db);

  res.json({
    generated_at: now(),
    nasa_key_set: !!process.env.NASA_API_KEY,
    apod, launches, earthquakes, btc, onthisday, flashback, asteroids, epic,
  });
});

export default router;
