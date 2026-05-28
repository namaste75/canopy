/**
 * News fetcher — NewsAPI.
 *
 * Free tier: 100 calls/day. We fetch four categories on schedule, that's
 * 4 calls per run. Running every 2 hours = 48 calls/day. Comfortable.
 *
 * We dedupe on URL (UNIQUE constraint).
 */

import { register, nowSec } from './index.js';

const NAME = 'news';

const QUERIES = [
  { category: 'financial', endpoint: 'top-headlines', params: 'category=business&country=us&pageSize=20' },
  { category: 'world',     endpoint: 'top-headlines', params: 'category=general&country=us&pageSize=20' },
  { category: 'tech',      endpoint: 'top-headlines', params: 'category=technology&country=us&pageSize=10' },
  { category: 'politics',  endpoint: 'everything',    params: 'q=politics+OR+congress+OR+election&language=en&sortBy=publishedAt&pageSize=15' },
];

register({
  name: NAME,
  schedule: '15 */2 * * *',                 // 15 min past every 2nd hour
  requires: ['NEWSAPI_KEY'],
  enabledBy: 'FETCHER_NEWS_ENABLED',

  async run(db, log) {
    const key = process.env.NEWSAPI_KEY;
    const insert = db.prepare(`
      INSERT OR IGNORE INTO news
        (source, title, url, description, published_at, category, image_url, fetched_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    let total = 0;

    for (const q of QUERIES) {
      try {
        const url = `https://newsapi.org/v2/${q.endpoint}?${q.params}&apiKey=${key}`;
        const resp = await fetch(url);
        if (!resp.ok) {
          log(`${q.category} ${resp.status}; skipping`);
          continue;
        }
        const data = await resp.json();
        if (!data.articles) continue;

        const fetchedAt = nowSec();
        for (const a of data.articles) {
          if (!a.url || !a.title) continue;
          const publishedAt = a.publishedAt ? Math.floor(new Date(a.publishedAt).getTime() / 1000) : null;
          const result = insert.run(
            a.source?.name || 'Unknown',
            a.title,
            a.url,
            a.description || null,
            publishedAt,
            q.category,
            a.urlToImage || null,
            fetchedAt
          );
          if (result.changes > 0) total++;
        }
        log(`${q.category}: ${data.articles.length} fetched`);
      } catch (err) {
        log(`${q.category} error: ${err.message}`);
      }
      await new Promise(r => setTimeout(r, 100));
    }

    // Prune anything older than 14 days to keep DB lean.
    const cutoff = nowSec() - (14 * 86400);
    const pruned = db.prepare(
      `DELETE FROM news WHERE COALESCE(published_at, fetched_at) < ?`
    ).run(cutoff);
    if (pruned.changes) log(`pruned ${pruned.changes} stale articles`);

    return { records_written: total, message: `${total} new articles across ${QUERIES.length} categories` };
  },
});
