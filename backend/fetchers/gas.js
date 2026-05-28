/**
 * Gas price fetcher — EIA weekly Florida regular gasoline.
 *
 * EIA API v2, petroleum prices, series for FL state regular gasoline.
 * Free key required (api_key), registered at eia.gov/opendata/register.php.
 * Florida is one of only 9 states EIA publishes state-level gas data for,
 * so this is a true FL average, not a regional proxy.
 *
 * Updates weekly (EIA releases Mondays), so we run daily at most and the
 * data simply won't change between weekly releases.
 */

import { register } from './index.js';

const now = () => Math.floor(Date.now() / 1000);

register({
  name: 'gas',
  schedule: '30 7 * * *',          // daily 7:30 AM — EIA data only changes weekly
  requires: ['EIA_API_KEY'],
  async run(db, log) {
    const key = process.env.EIA_API_KEY;
    // EIA v2 petroleum/pri/gnd — regular gasoline, Florida (duoarea SFL),
    // weekly frequency. EPMR = regular. Series: pull recent weeks, sorted desc.
    const url = `https://api.eia.gov/v2/petroleum/pri/gnd/data/?api_key=${key}`
      + `&frequency=weekly&data[0]=value`
      + `&facets[duoarea][]=SFL&facets[product][]=EPMR`
      + `&sort[0][column]=period&sort[0][direction]=desc&offset=0&length=60`;

    const r = await fetch(url, { headers: { 'User-Agent': 'Canopy/1.0' } });
    if (!r.ok) throw new Error(`EIA ${r.status}`);
    const d = await r.json();
    const rows = d?.response?.data;
    if (!Array.isArray(rows) || rows.length === 0) throw new Error('no EIA data returned');

    const ins = db.prepare(`
      INSERT INTO gas_prices (period, price, area, fetched_at)
      VALUES (?, ?, 'Florida', ?)
      ON CONFLICT(period) DO UPDATE SET price=excluded.price, fetched_at=excluded.fetched_at
    `);
    let written = 0;
    const tx = db.transaction(() => {
      for (const row of rows) {
        const period = row.period;                 // 'YYYY-MM-DD'
        const price = parseFloat(row.value);
        if (!period || !Number.isFinite(price)) continue;
        ins.run(period, price, now());
        written++;
      }
    });
    tx();
    const latest = rows[0];
    log(`FL regular $${parseFloat(latest.value).toFixed(3)} (week ${latest.period}), ${written} weeks stored`);
    return { records_written: written, message: `FL gas $${parseFloat(latest.value).toFixed(3)}` };
  },
});
