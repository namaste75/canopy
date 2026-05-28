/**
 * /api/tasks — CRUD for productivity tasks.
 *
 * Both the Productivity page AND George write through these endpoints
 * (or George can hit the DB directly; the API is the clean path).
 *
 * Lifecycle timestamps are always maintained:
 *   - created_at set on insert
 *   - completed_at set when status -> done, cleared when reopened
 * This is what makes the Excel export show history, not just current state.
 */

import { Router } from 'express';
import { getDb } from '../db.js';

const router = Router();
const now = () => Math.floor(Date.now() / 1000);

// List tasks. Optional filters: ?status=open&project=Vanta
router.get('/', (req, res) => {
  const db = getDb();
  const { status, project } = req.query;
  let sql = 'SELECT * FROM tasks WHERE 1=1';
  const params = [];
  if (status) { sql += ' AND status = ?'; params.push(status); }
  if (project) { sql += ' AND project = ?'; params.push(project); }
  // Order: open first (by due date, nulls last), then done by completion.
  sql += ` ORDER BY
    CASE status WHEN 'open' THEN 0 WHEN 'done' THEN 1 ELSE 2 END,
    CASE WHEN due_date IS NULL THEN 1 ELSE 0 END,
    due_date ASC,
    completed_at DESC,
    created_at DESC`;
  const tasks = db.prepare(sql).all(...params);

  // Summary stats for the page header.
  const openCount = db.prepare("SELECT COUNT(*) c FROM tasks WHERE status='open'").get().c;
  const doneToday = db.prepare(
    "SELECT COUNT(*) c FROM tasks WHERE status='done' AND completed_at >= ?"
  ).get(now() - 86400).c;
  const overdue = db.prepare(
    "SELECT COUNT(*) c FROM tasks WHERE status='open' AND due_date IS NOT NULL AND due_date < ?"
  ).get(now()).c;

  res.json({ tasks, summary: { open: openCount, done_today: doneToday, overdue } });
});

// Create a task.
router.post('/', (req, res) => {
  const db = getDb();
  const { title, notes, priority, project, due_date, source } = req.body || {};
  if (!title || !title.trim()) return res.status(400).json({ ok: false, error: 'title required' });

  const info = db.prepare(`
    INSERT INTO tasks (title, notes, status, priority, project, due_date, created_at, source)
    VALUES (?, ?, 'open', ?, ?, ?, ?, ?)
  `).run(
    title.trim(),
    notes || null,
    priority || 'normal',
    project || null,
    due_date || null,
    now(),
    source || 'canopy'
  );
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(info.lastInsertRowid);
  res.json({ ok: true, task });
});

// Toggle / set completion. POST /api/tasks/:id/toggle
router.post('/:id/toggle', (req, res) => {
  const db = getDb();
  const id = parseInt(req.params.id);
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
  if (!task) return res.status(404).json({ ok: false, error: 'not found' });

  if (task.status === 'done') {
    db.prepare("UPDATE tasks SET status='open', completed_at=NULL WHERE id=?").run(id);
  } else {
    db.prepare("UPDATE tasks SET status='done', completed_at=? WHERE id=?").run(now(), id);
  }
  res.json({ ok: true, task: db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) });
});

// Update fields. PATCH /api/tasks/:id
router.patch('/:id', (req, res) => {
  const db = getDb();
  const id = parseInt(req.params.id);
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
  if (!task) return res.status(404).json({ ok: false, error: 'not found' });

  const fields = ['title', 'notes', 'priority', 'project', 'due_date', 'status'];
  const updates = [];
  const params = [];
  for (const f of fields) {
    if (req.body[f] !== undefined) { updates.push(`${f} = ?`); params.push(req.body[f]); }
  }
  // Keep completed_at consistent if status changes.
  if (req.body.status === 'done' && task.status !== 'done') { updates.push('completed_at = ?'); params.push(now()); }
  if (req.body.status === 'open') { updates.push('completed_at = NULL'); }

  if (updates.length === 0) return res.json({ ok: true, task });
  params.push(id);
  db.prepare(`UPDATE tasks SET ${updates.join(', ')} WHERE id = ?`).run(...params);
  res.json({ ok: true, task: db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) });
});

// Delete. DELETE /api/tasks/:id
router.delete('/:id', (req, res) => {
  const db = getDb();
  const id = parseInt(req.params.id);
  db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
  res.json({ ok: true });
});

export default router;
