/**
 * Canopy — SQLite connection and initialization.
 * Schema migrations run in order; all idempotent.
 */

import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = process.env.CANOPY_DB_PATH || './data/canopy.db';

const SCHEMA_FILES = [
  'schema.sql',
  'schema-c2.sql',
  'schema-c3.sql',
  'schema-c5.sql',
  'schema-c6.sql',
  'schema-c7.sql',
  'schema-c8.sql',
  'schema-c11.sql',
  'schema-c12.sql',
  'schema-c13.sql',
  'schema-c14.sql',
  'schema-c16.sql',
  'schema-c17.sql',
  'schema-c19.sql',
  'schema-c20.sql',
  'schema-c21.sql',
  'schema-c24.sql',
  'schema-c31.sql',
];

let _db = null;

export function getDb() {
  if (_db) return _db;
  const dir = path.dirname(DB_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  _db = new Database(DB_PATH);
  _db.pragma('journal_mode = WAL');
  _db.pragma('synchronous = NORMAL');
  _db.pragma('foreign_keys = ON');
  for (const file of SCHEMA_FILES) {
    const p = path.join(__dirname, file);
    if (!fs.existsSync(p)) continue;
    _db.exec(fs.readFileSync(p, 'utf8'));
  }
  return _db;
}

export function closeDb() {
  if (_db) { _db.close(); _db = null; }
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv.includes('--init')) {
  const db = getDb();
  const version = db.prepare("SELECT value FROM meta WHERE key='schema_version'").get();
  console.log(`Canopy DB initialized at ${DB_PATH}`);
  console.log(`Schema version: ${version.value}`);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
  console.log(`Tables: ${tables.map(t => t.name).join(', ')}`);
  closeDb();
}
