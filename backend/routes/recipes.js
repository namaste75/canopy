/**
 * /api/recipes — recipe library + LLM-assisted import + grocery list.
 *
 * Endpoints:
 *   GET    /                  list recipes (summary)
 *   GET    /:id               full recipe (ingredients + steps)
 *   POST   /                  create manually
 *   DELETE /:id               delete
 *   POST   /parse             parse a URL or pasted text → structured recipe (Anthropic)
 *   POST   /:id/cooked        mark cooked (sets last_cooked_at)
 *   POST   /:id/select        toggle selected_for_groceries
 *   GET    /groceries/list    aggregated grocery list from selected recipes
 *
 * Parsing uses Canopy's own Anthropic key via the existing llm client.
 * First tries to extract schema.org JSON-LD from a fetched URL (cheap, no
 * tokens); falls back to the LLM for messy pages or pasted text.
 */

import { Router } from 'express';
import { getDb } from '../db.js';
import { generate } from '../llm/anthropic.js';

const router = Router();
const now = () => Math.floor(Date.now() / 1000);

// ───────── list / read ─────────

router.get('/', (req, res) => {
  const db = getDb();
  const rows = db.prepare(`
    SELECT id, title, description, servings, total_time, category, tags, image_url,
           selected_for_groceries, last_cooked_at,
           (SELECT COUNT(*) FROM recipe_ingredients WHERE recipe_id = recipes.id) AS ingredient_count
      FROM recipes ORDER BY created_at DESC
  `).all();
  res.json({ recipes: rows });
});

router.get('/:id', (req, res) => {
  const db = getDb();
  const id = parseInt(req.params.id);
  const recipe = db.prepare('SELECT * FROM recipes WHERE id=?').get(id);
  if (!recipe) return res.status(404).json({ ok: false, error: 'not found' });
  recipe.ingredients = db.prepare('SELECT * FROM recipe_ingredients WHERE recipe_id=? ORDER BY display_order').all(id);
  recipe.steps = db.prepare('SELECT * FROM recipe_steps WHERE recipe_id=? ORDER BY step_number').all(id);
  res.json({ recipe });
});

// ───────── create / delete ─────────

function insertRecipe(db, r) {
  const info = db.prepare(`
    INSERT INTO recipes (title, source_url, description, servings, total_time, category, tags, image_url, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    r.title || 'Untitled Recipe', r.source_url || null, r.description || null,
    r.servings || null, r.total_time || null, r.category || 'other',
    Array.isArray(r.tags) ? r.tags.join(',') : (r.tags || null), r.image_url || null, now()
  );
  const rid = info.lastInsertRowid;
  const ing = db.prepare('INSERT INTO recipe_ingredients (recipe_id, display_order, raw, quantity, unit, item) VALUES (?, ?, ?, ?, ?, ?)');
  (r.ingredients || []).forEach((x, i) => {
    if (typeof x === 'string') ing.run(rid, i, x, null, null, null);
    else ing.run(rid, i, x.raw || `${x.quantity||''} ${x.unit||''} ${x.item||''}`.trim(), x.quantity||null, x.unit||null, x.item||null);
  });
  const stp = db.prepare('INSERT INTO recipe_steps (recipe_id, step_number, text) VALUES (?, ?, ?)');
  (r.steps || []).forEach((s, i) => stp.run(rid, i + 1, typeof s === 'string' ? s : (s.text || '')));
  return rid;
}

router.post('/', (req, res) => {
  const db = getDb();
  if (!req.body?.title) return res.status(400).json({ ok: false, error: 'title required' });
  const id = insertRecipe(db, req.body);
  res.json({ ok: true, id });
});

router.delete('/:id', (req, res) => {
  const db = getDb();
  const id = parseInt(req.params.id);
  db.prepare('DELETE FROM recipe_ingredients WHERE recipe_id=?').run(id);
  db.prepare('DELETE FROM recipe_steps WHERE recipe_id=?').run(id);
  db.prepare('DELETE FROM recipes WHERE id=?').run(id);
  res.json({ ok: true });
});

router.post('/:id/cooked', (req, res) => {
  const db = getDb();
  db.prepare('UPDATE recipes SET last_cooked_at=? WHERE id=?').run(now(), parseInt(req.params.id));
  res.json({ ok: true });
});

router.post('/:id/select', (req, res) => {
  const db = getDb();
  const id = parseInt(req.params.id);
  const cur = db.prepare('SELECT selected_for_groceries FROM recipes WHERE id=?').get(id);
  const next = cur && cur.selected_for_groceries ? 0 : 1;
  db.prepare('UPDATE recipes SET selected_for_groceries=? WHERE id=?').run(next, id);
  res.json({ ok: true, selected: !!next });
});

// ───────── parse (URL or text) ─────────

const PARSE_SYSTEM = `You extract structured recipe data. Given a recipe (as a URL's text content or pasted text), return ONLY valid JSON, no markdown, no commentary, in exactly this shape:
{"title":"","description":"","servings":4,"total_time":"45 min","category":"quick|grilling|mealprep|comfort|international|highprotein|other","tags":["",""],"ingredients":[{"raw":"2 cups flour","quantity":"2","unit":"cups","item":"flour"}],"steps":["step one","step two"]}
Rules: quantity/unit/item may be null if unclear. item is the core grocery noun (e.g. "chicken breast"). Pick the single best category. Keep steps concise. If the input is not a recipe, return {"error":"not a recipe"}.`;

async function tryJsonLd(url) {
  // Cheap path: fetch the page, look for schema.org Recipe JSON-LD.
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Canopy recipe importer)' } });
  if (!r.ok) throw new Error(`fetch ${r.status}`);
  const html = await r.text();
  const blocks = [...html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const b of blocks) {
    try {
      let data = JSON.parse(b[1].trim());
      const arr = Array.isArray(data) ? data : (data['@graph'] || [data]);
      const recipe = arr.find(x => {
        const t = x['@type'];
        return t === 'Recipe' || (Array.isArray(t) && t.includes('Recipe'));
      });
      if (recipe) return { recipe, html };
    } catch { /* keep looking */ }
  }
  return { recipe: null, html };
}

function fromJsonLd(j, url) {
  const ingredients = (j.recipeIngredient || []).map(s => ({ raw: s, quantity: null, unit: null, item: null }));
  let steps = [];
  const inst = j.recipeInstructions;
  if (Array.isArray(inst)) steps = inst.map(s => typeof s === 'string' ? s : (s.text || s.name || '')).filter(Boolean);
  else if (typeof inst === 'string') steps = inst.split(/\n+/).filter(Boolean);
  const img = Array.isArray(j.image) ? (j.image[0]?.url || j.image[0]) : (j.image?.url || j.image);
  return {
    title: j.name || 'Imported Recipe',
    description: typeof j.description === 'string' ? j.description.slice(0, 300) : null,
    servings: parseInt(j.recipeYield) || null,
    total_time: j.totalTime || null,
    source_url: url,
    image_url: typeof img === 'string' ? img : null,
    ingredients, steps,
    category: 'other',
  };
}

router.post('/parse', async (req, res) => {
  const db = getDb();
  const { url, text, save } = req.body || {};
  if (!url && !text) return res.status(400).json({ ok: false, error: 'provide url or text' });

  try {
    let parsed = null;
    let method = null;
    let pageText = text || '';

    // 1) URL → try JSON-LD first (free).
    if (url) {
      try {
        const { recipe, html } = await tryJsonLd(url);
        if (recipe) { parsed = fromJsonLd(recipe, url); method = 'json-ld'; }
        else {
          // Strip tags for the LLM fallback input (cap length to control tokens).
          pageText = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
                         .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 6000);
        }
      } catch (e) {
        return res.status(400).json({ ok: false, error: `couldn't fetch URL: ${e.message}` });
      }
    }

    // 2) LLM fallback (pasted text, or URL without JSON-LD).
    if (!parsed) {
      if (!process.env.ANTHROPIC_API_KEY) {
        return res.status(400).json({ ok: false, error: 'No JSON-LD found and ANTHROPIC_API_KEY not set for LLM fallback.' });
      }
      const result = await generate({
        system: PARSE_SYSTEM,
        prompt: `Extract the recipe from this content:\n\n${pageText.slice(0, 6000)}`,
        maxTokens: 1500,
      });
      let jsonText = result.content.trim().replace(/^```json\s*/i, '').replace(/```$/,'').trim();
      let obj;
      try { obj = JSON.parse(jsonText); }
      catch { return res.status(422).json({ ok: false, error: 'LLM returned unparseable output', raw: jsonText.slice(0, 200) }); }
      if (obj.error) return res.status(422).json({ ok: false, error: obj.error });
      parsed = obj; parsed.source_url = url || null; method = 'llm';
      // Log token spend for the spend tracker.
      db.prepare(`INSERT OR REPLACE INTO llm_content (key, content, model, tokens_in, tokens_out, generated_at)
                  VALUES (?, ?, ?, ?, ?, ?)`).run(
        `recipe.parse.${now()}`, jsonText.slice(0, 500), result.model, result.tokens_in, result.tokens_out, now());
    }

    // 3) Optionally save immediately.
    if (save) {
      const id = insertRecipe(db, parsed);
      return res.json({ ok: true, saved: true, id, method, recipe: parsed });
    }
    res.json({ ok: true, saved: false, method, recipe: parsed });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ───────── grocery list ─────────

router.get('/groceries/list', (req, res) => {
  const db = getDb();
  const selected = db.prepare('SELECT id, title FROM recipes WHERE selected_for_groceries=1').all();
  if (selected.length === 0) return res.json({ recipes: [], items: [] });
  const ids = selected.map(r => r.id);
  const placeholders = ids.map(() => '?').join(',');
  const ingredients = db.prepare(`
    SELECT recipe_id, raw, quantity, unit, item FROM recipe_ingredients
     WHERE recipe_id IN (${placeholders})
  `).all(...ids);

  // Aggregate by normalized item name. If an item appears in multiple recipes,
  // we list the combined raw lines (can't safely sum mixed units, so we group).
  const byItem = {};
  for (const ing of ingredients) {
    const key = (ing.item || ing.raw || '').toLowerCase().trim();
    if (!key) continue;
    if (!byItem[key]) byItem[key] = { item: ing.item || ing.raw, lines: [], count: 0 };
    byItem[key].lines.push(ing.raw);
    byItem[key].count++;
  }
  const items = Object.values(byItem).sort((a, b) => a.item.localeCompare(b.item));
  res.json({ recipes: selected, items });
});

export default router;
