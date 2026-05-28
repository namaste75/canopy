-- =============================================================
-- C14 schema additions — Recipes / Food.
--
-- A recipe has structured ingredients and ordered steps. Recipes can
-- be added manually or parsed from a URL / pasted text via the
-- Anthropic fallback (Canopy's own key).
--
-- Grocery list is derived on demand from a set of selected recipe ids
-- (passed by the client), so no separate persisted list table is
-- needed for v1 — but we store a 'selected' flag for convenience.
-- =============================================================

CREATE TABLE IF NOT EXISTS recipes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  source_url TEXT,
  description TEXT,
  servings INTEGER,
  total_time TEXT,                 -- free text, e.g. '45 min'
  category TEXT,                   -- 'quick' | 'grilling' | 'mealprep' | 'comfort' | 'international' | 'highprotein' | 'other'
  tags TEXT,                       -- comma-separated
  image_url TEXT,
  selected_for_groceries INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_cooked_at INTEGER
);

CREATE TABLE IF NOT EXISTS recipe_ingredients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipe_id INTEGER NOT NULL,
  display_order INTEGER DEFAULT 0,
  raw TEXT NOT NULL,               -- original line, e.g. '2 cups flour, sifted'
  quantity TEXT,                   -- parsed amount, e.g. '2' (nullable)
  unit TEXT,                       -- 'cups' (nullable)
  item TEXT,                       -- 'flour' (nullable) — used for grocery aggregation
  FOREIGN KEY (recipe_id) REFERENCES recipes(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_ingredients_recipe ON recipe_ingredients(recipe_id);

CREATE TABLE IF NOT EXISTS recipe_steps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipe_id INTEGER NOT NULL,
  step_number INTEGER NOT NULL,
  text TEXT NOT NULL,
  FOREIGN KEY (recipe_id) REFERENCES recipes(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_steps_recipe ON recipe_steps(recipe_id);

-- Seed one example so the page isn't empty on first load.
INSERT OR IGNORE INTO recipes (id, title, description, servings, total_time, category, tags, created_at) VALUES
  (1, 'Sheet-Pan Chicken Fajitas', 'Fast weeknight dinner — everything roasts on one pan.', 4, '35 min', 'quick', 'chicken,weeknight,high-protein', strftime('%s','now'));
INSERT OR IGNORE INTO recipe_ingredients (id, recipe_id, display_order, raw, quantity, unit, item) VALUES
  (1, 1, 0, '1.5 lb chicken breast, sliced', '1.5', 'lb', 'chicken breast'),
  (2, 1, 1, '3 bell peppers, sliced', '3', null, 'bell peppers'),
  (3, 1, 2, '1 large onion, sliced', '1', null, 'onion'),
  (4, 1, 3, '2 tbsp olive oil', '2', 'tbsp', 'olive oil'),
  (5, 1, 4, '1 packet fajita seasoning', '1', 'packet', 'fajita seasoning'),
  (6, 1, 5, '8 flour tortillas', '8', null, 'flour tortillas');
INSERT OR IGNORE INTO recipe_steps (id, recipe_id, step_number, text) VALUES
  (1, 1, 1, 'Preheat oven to 425°F.'),
  (2, 1, 2, 'Toss chicken, peppers, and onion with olive oil and seasoning on a sheet pan.'),
  (3, 1, 3, 'Roast 20–25 minutes, stirring once, until chicken is cooked through.'),
  (4, 1, 4, 'Warm tortillas and serve.');

INSERT OR REPLACE INTO meta (key, value, updated_at)
VALUES ('schema_version', '1.1', strftime('%s','now'));
