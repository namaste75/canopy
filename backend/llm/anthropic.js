/**
 * Anthropic client wrapper.
 *
 * Intentionally minimal — we don't pull in the @anthropic-ai/sdk since
 * we only make small HTTP calls and want to keep deps light.
 *
 * Every call goes through cachedGenerate(), which checks the llm_content
 * table first. If the cache key already exists for today, we return that
 * instead of making another API call. This is the spend-limit defense.
 */

import { getDb } from '../db.js';

const ENDPOINT = 'https://api.anthropic.com/v1/messages';
const API_VERSION = '2023-06-01';
const DEFAULT_MODEL = 'claude-haiku-4-5-20251001';

export function todayKey() {
  // YYYY-MM-DD in Canopy's configured timezone.
  const tz = process.env.CANOPY_TIMEZONE || 'America/New_York';
  return new Date().toLocaleDateString('en-CA', { timeZone: tz });
}

export async function generate({ system, prompt, model, maxTokens = 400 }) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY not set');

  const body = {
    model: model || process.env.ANTHROPIC_MODEL || DEFAULT_MODEL,
    max_tokens: maxTokens,
    messages: [{ role: 'user', content: prompt }],
  };
  if (system) body.system = system;

  const resp = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': API_VERSION,
    },
    body: JSON.stringify(body),
  });

  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`Anthropic ${resp.status}: ${text}`);
  }

  const data = await resp.json();
  const content = data.content?.[0]?.text || '';
  return {
    content,
    model: data.model,
    tokens_in: data.usage?.input_tokens ?? null,
    tokens_out: data.usage?.output_tokens ?? null,
  };
}

/**
 * Cached generation. Looks up llm_content by `key`; if found, returns
 * cached content. Otherwise calls Anthropic, stores the result, returns it.
 *
 * The caller decides the key — typically something like
 * `briefing.market_sentiment.2026-05-19` so it rolls over daily.
 */
export async function cachedGenerate(key, opts) {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM llm_content WHERE key = ?').get(key);
  if (existing) {
    return { content: existing.content, cached: true, generated_at: existing.generated_at };
  }

  const result = await generate(opts);
  db.prepare(`
    INSERT OR REPLACE INTO llm_content
      (key, content, model, tokens_in, tokens_out, generated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    key,
    result.content,
    result.model,
    result.tokens_in,
    result.tokens_out,
    Math.floor(Date.now() / 1000)
  );

  return { ...result, cached: false, generated_at: Math.floor(Date.now() / 1000) };
}
