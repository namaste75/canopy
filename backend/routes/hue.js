/**
 * /api/hue — Philips Hue local control via the Bridge REST API.
 *
 * Flow:
 *   1. Discover the bridge IP (mDNS/N-UPnP via Philips' discovery URL, or
 *      user enters it manually).
 *   2. Pair: user presses the physical button on the bridge, then we POST
 *      to /api to get a token. Stored in hue_config.
 *   3. Control: GET lights/groups/scenes, PUT light state, activate scenes.
 *
 * All bridge calls are LOCAL HTTP on the user's network — no cloud. The
 * sandbox can't reach a real bridge, so this is built against the documented
 * Hue API v1 (the stable, widely-supported local API) and tested on the
 * user's hardware at install time.
 */

import { Router } from 'express';
import { getDb } from '../db.js';

const router = Router();
const now = () => Math.floor(Date.now() / 1000);

function getConfig(db) {
  return db.prepare('SELECT * FROM hue_config WHERE id=1').get() || null;
}
function bridgeBase(cfg) {
  // Hue local API v1 over http (bridge uses self-signed cert on https; v1 http is standard for local).
  return `http://${cfg.bridge_ip}/api/${cfg.token}`;
}

// ───────── discovery ─────────

router.get('/discover', async (req, res) => {
  // Philips' N-UPnP discovery endpoint returns bridges on the caller's network.
  try {
    const r = await fetch('https://discovery.meethue.com/', { headers: { 'User-Agent': 'Canopy/1.0' } });
    if (!r.ok) throw new Error(`discovery ${r.status}`);
    const list = await r.json();
    // [{ id, internalipaddress, port }]
    res.json({ ok: true, bridges: Array.isArray(list) ? list : [] });
  } catch (err) {
    res.json({ ok: false, error: err.message, bridges: [], note: 'Auto-discovery failed. You can enter the bridge IP manually (find it in the Hue app: Settings → My Bridge → network).' });
  }
});

// ───────── pairing ─────────
// Body: { bridge_ip }. User must press the bridge button within ~30s before calling.
router.post('/pair', async (req, res) => {
  const db = getDb();
  const { bridge_ip } = req.body || {};
  if (!bridge_ip) return res.status(400).json({ ok: false, error: 'bridge_ip required' });
  try {
    const r = await fetch(`http://${bridge_ip}/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ devicetype: 'canopy#dashboard' }),
    });
    const data = await r.json();
    // Hue returns [{success:{username}}] or [{error:{type:101,...}}] (button not pressed).
    const entry = Array.isArray(data) ? data[0] : data;
    if (entry?.error) {
      if (entry.error.type === 101) {
        return res.json({ ok: false, error: 'button_not_pressed', message: 'Press the round button on top of the Hue Bridge, then try again within 30 seconds.' });
      }
      return res.json({ ok: false, error: entry.error.description || 'pairing failed' });
    }
    const token = entry?.success?.username;
    if (!token) return res.json({ ok: false, error: 'no token returned' });
    db.prepare(`
      INSERT INTO hue_config (id, bridge_ip, token, paired_at, last_seen)
      VALUES (1, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET bridge_ip=excluded.bridge_ip, token=excluded.token, paired_at=excluded.paired_at, last_seen=excluded.last_seen
    `).run(bridge_ip, token, now(), now());
    res.json({ ok: true, message: 'Paired! Canopy can now control your Hue lights.' });
  } catch (err) {
    res.json({ ok: false, error: `couldn't reach bridge at ${bridge_ip}: ${err.message}` });
  }
});

router.get('/status', (req, res) => {
  const db = getDb();
  const cfg = getConfig(db);
  res.json({ paired: !!(cfg && cfg.token), bridge_ip: cfg?.bridge_ip || null, paired_at: cfg?.paired_at || null });
});

router.post('/unpair', (req, res) => {
  const db = getDb();
  db.prepare('DELETE FROM hue_config WHERE id=1').run();
  db.prepare('DELETE FROM hue_cache').run();
  res.json({ ok: true });
});

// ───────── read lights / groups / scenes ─────────

async function bridgeGet(cfg, path) {
  const r = await fetch(`${bridgeBase(cfg)}${path}`, { headers: { 'User-Agent': 'Canopy/1.0' } });
  if (!r.ok) throw new Error(`bridge ${r.status}`);
  return await r.json();
}

router.get('/lights', async (req, res) => {
  const db = getDb();
  const cfg = getConfig(db);
  if (!cfg?.token) return res.json({ paired: false });
  try {
    const [lights, groups, scenes] = await Promise.all([
      bridgeGet(cfg, '/lights'),
      bridgeGet(cfg, '/groups'),
      bridgeGet(cfg, '/scenes'),
    ]);
    db.prepare('UPDATE hue_config SET last_seen=? WHERE id=1').run(now());

    // Normalize lights to a clean array.
    const lightArr = Object.entries(lights || {}).map(([id, l]) => ({
      id,
      name: l.name,
      on: !!l.state?.on,
      reachable: l.state?.reachable !== false,
      bri: l.state?.bri ?? null,            // 1-254
      hue: l.state?.hue ?? null,            // 0-65535
      sat: l.state?.sat ?? null,            // 0-254
      ct: l.state?.ct ?? null,              // color temp mireds
      colormode: l.state?.colormode || null,
      type: l.type || '',
      // A light supports full color only if it has a hue channel. "Color
      // temperature" lights contain the word 'color' but only do warmth (ct),
      // so we key off the presence of a hue value, not the type string.
      supports_color: l.state?.hue !== undefined,
      supports_ct: l.state?.ct !== undefined,
    }));
    // Rooms/zones from groups (type Room or Zone).
    const groupArr = Object.entries(groups || {})
      .filter(([, g]) => g.type === 'Room' || g.type === 'Zone' || g.type === 'LightGroup')
      .map(([id, g]) => ({ id, name: g.name, type: g.type, lights: g.lights || [], any_on: !!g.state?.any_on, all_on: !!g.state?.all_on }));
    // Hue's own scenes (filter to GroupScene/LightScene that the app made).
    const sceneArr = Object.entries(scenes || {})
      .filter(([, s]) => s.version === 2 || s.type === 'GroupScene' || s.type === 'LightScene')
      .map(([id, s]) => ({ id, name: s.name, group: s.group || null, lights: s.lights || [] }))
      .slice(0, 40);

    // Cache for fast subsequent loads.
    const t = now();
    db.prepare(`INSERT INTO hue_cache (key,payload,fetched_at) VALUES ('lights',?,?) ON CONFLICT(key) DO UPDATE SET payload=excluded.payload, fetched_at=excluded.fetched_at`).run(JSON.stringify(lightArr), t);

    res.json({ paired: true, lights: lightArr, groups: groupArr, hue_scenes: sceneArr });
  } catch (err) {
    // Bridge unreachable — return cached lights if we have them, flagged stale.
    const cached = db.prepare("SELECT payload FROM hue_cache WHERE key='lights'").get();
    res.json({ paired: true, error: err.message, stale: true, lights: cached ? JSON.parse(cached.payload) : [], groups: [], hue_scenes: [] });
  }
});

// ───────── control a light ─────────
// Body: { on, bri, hue, sat, ct } — any subset.
router.put('/lights/:id', async (req, res) => {
  const db = getDb();
  const cfg = getConfig(db);
  if (!cfg?.token) return res.status(400).json({ ok: false, error: 'not paired' });
  const state = {};
  for (const k of ['on', 'bri', 'hue', 'sat', 'ct']) if (req.body[k] !== undefined) state[k] = req.body[k];
  try {
    const r = await fetch(`${bridgeBase(cfg)}/lights/${req.params.id}/state`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(state),
    });
    const data = await r.json();
    res.json({ ok: true, result: data });
  } catch (err) {
    res.status(502).json({ ok: false, error: err.message });
  }
});

// Control a whole group/room.
router.put('/groups/:id', async (req, res) => {
  const db = getDb();
  const cfg = getConfig(db);
  if (!cfg?.token) return res.status(400).json({ ok: false, error: 'not paired' });
  const state = {};
  for (const k of ['on', 'bri', 'hue', 'sat', 'ct']) if (req.body[k] !== undefined) state[k] = req.body[k];
  try {
    const r = await fetch(`${bridgeBase(cfg)}/groups/${req.params.id}/action`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(state),
    });
    res.json({ ok: true, result: await r.json() });
  } catch (err) {
    res.status(502).json({ ok: false, error: err.message });
  }
});

// Activate a Hue scene.
router.post('/scenes/:id/activate', async (req, res) => {
  const db = getDb();
  const cfg = getConfig(db);
  if (!cfg?.token) return res.status(400).json({ ok: false, error: 'not paired' });
  const group = req.body?.group || '0'; // 0 = all lights
  try {
    const r = await fetch(`${bridgeBase(cfg)}/groups/${group}/action`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scene: req.params.id }),
    });
    res.json({ ok: true, result: await r.json() });
  } catch (err) {
    res.status(502).json({ ok: false, error: err.message });
  }
});

// ───────── Canopy scenes (multi-light, our own) ─────────

router.get('/canopy-scenes', (req, res) => {
  const db = getDb();
  const scenes = db.prepare('SELECT * FROM canopy_scenes ORDER BY display_order, id').all()
    .map(s => ({ ...s, actions: JSON.parse(s.actions || '[]') }));
  res.json({ scenes });
});

router.post('/canopy-scenes', (req, res) => {
  const db = getDb();
  const { name, icon, actions } = req.body || {};
  if (!name || !Array.isArray(actions)) return res.status(400).json({ ok: false, error: 'name and actions[] required' });
  const info = db.prepare(`
    INSERT INTO canopy_scenes (name, icon, actions, created_at) VALUES (?, ?, ?, ?)
  `).run(name.trim(), icon || '✦', JSON.stringify(actions), now());
  res.json({ ok: true, id: info.lastInsertRowid });
});

router.delete('/canopy-scenes/:id', (req, res) => {
  const db = getDb();
  db.prepare('DELETE FROM canopy_scenes WHERE id=?').run(parseInt(req.params.id));
  res.json({ ok: true });
});

// Run a Canopy scene — applies each action to its light.
router.post('/canopy-scenes/:id/run', async (req, res) => {
  const db = getDb();
  const cfg = getConfig(db);
  if (!cfg?.token) return res.status(400).json({ ok: false, error: 'not paired' });
  const scene = db.prepare('SELECT * FROM canopy_scenes WHERE id=?').get(parseInt(req.params.id));
  if (!scene) return res.status(404).json({ ok: false, error: 'scene not found' });
  const actions = JSON.parse(scene.actions || '[]');
  const results = [];
  for (const a of actions) {
    const state = {};
    for (const k of ['on', 'bri', 'hue', 'sat', 'ct']) if (a[k] !== undefined) state[k] = a[k];
    try {
      await fetch(`${bridgeBase(cfg)}/lights/${a.light_id}/state`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(state),
      });
      results.push({ light_id: a.light_id, ok: true });
    } catch (e) {
      results.push({ light_id: a.light_id, ok: false, error: e.message });
    }
  }
  res.json({ ok: true, applied: results.length, results });
});

export default router;
