/**
 * Weather fetcher — OpenWeatherMap.
 *
 * Pulls current conditions + hourly forecast for the configured location.
 * Free tier: 1,000 calls/day. We run every 15 min = 96 calls/day. Comfortable.
 */

import { register, nowSec } from './index.js';

const NAME = 'weather';

register({
  name: NAME,
  schedule: '*/15 * * * *',                  // every 15 minutes
  requires: ['OPENWEATHERMAP_API_KEY'],
  enabledBy: 'FETCHER_WEATHER_ENABLED',

  async run(db, log) {
    const key = process.env.OPENWEATHERMAP_API_KEY;
    const lat = process.env.CANOPY_LATITUDE;
    const lon = process.env.CANOPY_LONGITUDE;
    const location = process.env.CANOPY_LOCATION_NAME || `${lat},${lon}`;

    if (!lat || !lon) throw new Error('CANOPY_LATITUDE / CANOPY_LONGITUDE not set');

    // OpenWeatherMap 2.5 endpoints (free tier).
    // /weather → current; /forecast → 5-day / 3-hour. We use both.
    const currentUrl = `https://api.openweathermap.org/data/2.5/weather?lat=${lat}&lon=${lon}&units=imperial&appid=${key}`;
    const forecastUrl = `https://api.openweathermap.org/data/2.5/forecast?lat=${lat}&lon=${lon}&units=imperial&appid=${key}`;

    log(`fetching current + forecast for ${location}`);
    const [curResp, fcResp] = await Promise.all([fetch(currentUrl), fetch(forecastUrl)]);
    if (!curResp.ok) throw new Error(`current ${curResp.status}: ${await curResp.text()}`);
    if (!fcResp.ok) throw new Error(`forecast ${fcResp.status}: ${await fcResp.text()}`);

    const cur = await curResp.json();
    const fc = await fcResp.json();

    // --- write current ---
    const upsertCurrent = db.prepare(`
      INSERT INTO weather_current
        (location, temp_f, feels_like_f, conditions, description, humidity,
         wind_mph, wind_dir, high_f, low_f, icon, raw_json, fetched_at)
      VALUES
        (@location, @temp_f, @feels_like_f, @conditions, @description, @humidity,
         @wind_mph, @wind_dir, @high_f, @low_f, @icon, @raw_json, @fetched_at)
      ON CONFLICT(location) DO UPDATE SET
        temp_f=excluded.temp_f, feels_like_f=excluded.feels_like_f,
        conditions=excluded.conditions, description=excluded.description,
        humidity=excluded.humidity, wind_mph=excluded.wind_mph,
        wind_dir=excluded.wind_dir, high_f=excluded.high_f, low_f=excluded.low_f,
        icon=excluded.icon, raw_json=excluded.raw_json, fetched_at=excluded.fetched_at
    `);

    upsertCurrent.run({
      location,
      temp_f: cur.main?.temp ?? null,
      feels_like_f: cur.main?.feels_like ?? null,
      conditions: cur.weather?.[0]?.main ?? null,
      description: cur.weather?.[0]?.description ?? null,
      humidity: cur.main?.humidity ?? null,
      wind_mph: cur.wind?.speed ?? null,
      wind_dir: degToCompass(cur.wind?.deg),
      high_f: cur.main?.temp_max ?? null,
      low_f: cur.main?.temp_min ?? null,
      icon: cur.weather?.[0]?.icon ?? null,
      raw_json: JSON.stringify(cur),
      fetched_at: nowSec(),
    });

    // --- write hourly forecast (next ~24h at 3hr intervals from free tier) ---
    const upsertHourly = db.prepare(`
      INSERT INTO weather_hourly
        (location, hour_ts, temp_f, conditions, icon, rain_chance, fetched_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(location, hour_ts) DO UPDATE SET
        temp_f=excluded.temp_f, conditions=excluded.conditions,
        icon=excluded.icon, rain_chance=excluded.rain_chance,
        fetched_at=excluded.fetched_at
    `);

    let hourlyCount = 0;
    for (const slot of (fc.list || []).slice(0, 8)) {
      upsertHourly.run(
        location,
        slot.dt,
        slot.main?.temp ?? null,
        slot.weather?.[0]?.main ?? null,
        slot.weather?.[0]?.icon ?? null,
        Math.round((slot.pop ?? 0) * 100),
        nowSec()
      );
      hourlyCount++;
    }

    return { records_written: 1 + hourlyCount, message: `current + ${hourlyCount}h forecast` };
  },
});

function degToCompass(deg) {
  if (deg == null) return null;
  const dirs = ['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW'];
  return dirs[Math.round(deg / 22.5) % 16];
}
