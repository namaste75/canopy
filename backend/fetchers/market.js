/**
 * Market fetcher — Finnhub (stocks/ETFs) + CoinGecko (crypto).
 *
 * Finnhub free tier: 60 calls/min — generous, but we batch per-symbol calls.
 * CoinGecko free tier: ~10-30 calls/min, batched in one call.
 *
 * Schedule: every 5 min during US market hours, every 30 min off-hours.
 * For simplicity, v0.1 runs every 10 minutes flat. We tune later.
 */

import { register, nowSec } from './index.js';

const NAME = 'market';

// CoinGecko ids for our crypto symbols.
const CG_IDS = {
  BTC: 'bitcoin',
  ETH: 'ethereum',
  SOL: 'solana',
  BNB: 'binancecoin',
  XRP: 'ripple',
};

register({
  name: NAME,
  schedule: '*/10 * * * *',
  requires: ['FINNHUB_API_KEY'],          // CoinGecko works keyless for basic endpoints
  enabledBy: 'FETCHER_MARKET_ENABLED',

  async run(db, log) {
    const finnhubKey = process.env.FINNHUB_API_KEY;

    const watchlist = db.prepare('SELECT symbol, name, asset_class FROM watchlist ORDER BY display_order').all();
    const stocks = watchlist.filter(w => w.asset_class !== 'crypto');
    const cryptos = watchlist.filter(w => w.asset_class === 'crypto');

    const upsertQuote = db.prepare(`
      INSERT INTO market_quotes
        (symbol, name, price, change_abs, change_pct, prev_close,
         day_high, day_low, volume, asset_class, fetched_at)
      VALUES
        (@symbol, @name, @price, @change_abs, @change_pct, @prev_close,
         @day_high, @day_low, @volume, @asset_class, @fetched_at)
      ON CONFLICT(symbol) DO UPDATE SET
        name=excluded.name, price=excluded.price,
        change_abs=excluded.change_abs, change_pct=excluded.change_pct,
        prev_close=excluded.prev_close, day_high=excluded.day_high,
        day_low=excluded.day_low, volume=excluded.volume,
        asset_class=excluded.asset_class, fetched_at=excluded.fetched_at
    `);

    const insertHistory = db.prepare(`
      INSERT OR IGNORE INTO market_quote_history (symbol, ts, price) VALUES (?, ?, ?)
    `);

    let written = 0;

    // --- stocks via Finnhub ---
    for (const stock of stocks) {
      try {
        const url = `https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(stock.symbol)}&token=${finnhubKey}`;
        const resp = await fetch(url);
        if (!resp.ok) {
          log(`finnhub ${stock.symbol} ${resp.status}; skipping`);
          continue;
        }
        const q = await resp.json();
        if (q.c == null || q.c === 0) {
          log(`finnhub ${stock.symbol} returned empty quote; skipping`);
          continue;
        }
        const changeAbs = q.d ?? null;
        const changePct = q.dp ?? null;
        const fetchedAt = nowSec();
        upsertQuote.run({
          symbol: stock.symbol,
          name: stock.name,
          price: q.c,
          change_abs: changeAbs,
          change_pct: changePct,
          prev_close: q.pc ?? null,
          day_high: q.h ?? null,
          day_low: q.l ?? null,
          volume: null,
          asset_class: stock.asset_class,
          fetched_at: fetchedAt,
        });
        insertHistory.run(stock.symbol, fetchedAt, q.c);
        written++;
      } catch (err) {
        log(`error on ${stock.symbol}: ${err.message}`);
      }
      // tiny pause to stay polite under per-second limits
      await new Promise(r => setTimeout(r, 50));
    }

    // --- crypto via CoinGecko (single batched call) ---
    if (cryptos.length) {
      try {
        const ids = cryptos.map(c => CG_IDS[c.symbol]).filter(Boolean).join(',');
        const url = `https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=usd&include_24hr_change=true`;
        const resp = await fetch(url);
        if (!resp.ok) {
          log(`coingecko ${resp.status}; skipping crypto`);
        } else {
          const data = await resp.json();
          for (const crypto of cryptos) {
            const cgId = CG_IDS[crypto.symbol];
            const row = data[cgId];
            if (!row) continue;
            const fetchedAt = nowSec();
            const price = row.usd;
            const changePct = row.usd_24h_change ?? null;
            const changeAbs = changePct != null ? (price * changePct / 100) : null;
            upsertQuote.run({
              symbol: crypto.symbol,
              name: crypto.name,
              price,
              change_abs: changeAbs,
              change_pct: changePct,
              prev_close: changeAbs != null ? price - changeAbs : null,
              day_high: null,
              day_low: null,
              volume: null,
              asset_class: 'crypto',
              fetched_at: fetchedAt,
            });
            insertHistory.run(crypto.symbol, fetchedAt, price);
            written++;
          }
        }
      } catch (err) {
        log(`crypto error: ${err.message}`);
      }
    }

    return { records_written: written, message: `${stocks.length} stocks + ${cryptos.length} cryptos attempted, ${written} written` };
  },
});
