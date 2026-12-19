'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function defaultDataDir() {
  if (process.platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'OraforgePOS');
  }
  const base = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'OraforgePOS');
}

const dataDir = path.resolve(process.env.POS_DATA_DIR || defaultDataDir());
const databasePath = path.resolve(process.env.POS_DATABASE_PATH || path.join(dataDir, 'pos.sqlite3'));
fs.mkdirSync(path.dirname(databasePath), { recursive: true, mode: 0o700 });

const database = new DatabaseSync(databasePath);
database.exec(\`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = FULL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS pos_records (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
\`);

try { fs.chmodSync(databasePath, 0o600); } catch (_) {}

const selectRecord = database.prepare(
  'SELECT key, value, revision, updated_at FROM pos_records WHERE key = ? LIMIT 1'
);
const insertRecord = database.prepare(\`
  INSERT INTO pos_records (key, value, revision, updated_at)
  VALUES (?, ?, 1, CURRENT_TIMESTAMP)
  ON CONFLICT(key) DO UPDATE SET
    value = excluded.value,
    revision = pos_records.revision + 1,
    updated_at = CURRENT_TIMESTAMP
\`);

function validateKey(key) {
  if (typeof key !== 'string' || !key.trim() || key.length > 1024) {
    throw new TypeError('A database key between 1 and 1024 characters is required.');
  }
  return key;
}

function serialize(value) {
  const json = JSON.stringify(value);
  if (json === undefined) throw new TypeError('Database values must be JSON serializable.');
  return json;
}

function validateRows(rows) {
  if (!Array.isArray(rows) || rows.length > 100000) {
    throw new TypeError('Database records must be an array containing at most 100,000 rows.');
  }
  const seen = new Set();
  return rows.map((row) => {
    if (!Array.isArray(row) || row.length !== 2) {
      throw new TypeError('Each database record must be a [key, value] pair.');
    }
    const key = validateKey(row[0]);
    if (seen.has(key)) throw new TypeError('Database records contain a duplicate key.');
    seen.add(key);
    return [key, serialize(row[1])];
  });
}

function getRecord(key) {
  validateKey(key);
  const row = selectRecord.get(key);
  if (!row) return { found: false, revision: 0 };
  return {
    found: true,
    revision: Number(row.revision),
    value: JSON.parse(row.value),
    updated_at: row.updated_at
  };
}

function setRecord(key, value) {
  validateKey(key);
  insertRecord.run(key, serialize(value));
  return getRecord(key);
}

function compareAndSet(key, expectedRevision, value) {
  validateKey(key);
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    throw new TypeError('expected_revision must be a non-negative safe integer.');
  }
  const json = serialize(value);
  database.exec('BEGIN IMMEDIATE');
  try {
    const current = selectRecord.get(key);
    const revision = current ? Number(current.revision) : 0;
    if (revision !== expectedRevision) {
      database.exec('COMMIT');
      return { ok: false, revision };
    }
    insertRecord.run(key, json);
    database.exec('COMMIT');
    return { ok: true, revision: revision + 1 };
  } catch (error) {
    try { database.exec('ROLLBACK'); } catch (_) {}
    throw error;
  }
}

function exportRecords() {
  return database.prepare('SELECT key, value FROM pos_records ORDER BY key').all()
    .map((row) => [row.key, JSON.parse(row.value)]);
}

function replaceRecords(rows) {
  const normalized = validateRows(rows);
  database.exec('BEGIN IMMEDIATE');
  try {
    database.exec('DELETE FROM pos_records');
    const insert = database.prepare(
      'INSERT INTO pos_records (key, value, revision, updated_at) VALUES (?, ?, 1, CURRENT_TIMESTAMP)'
    );
    for (const [key, value] of normalized) insert.run(key, value);
    database.exec('COMMIT');
    return { record_count: normalized.length };
  } catch (error) {
    try { database.exec('ROLLBACK'); } catch (_) {}
    throw error;
  }
}

function importIfEmpty(rows) {
  const normalized = validateRows(rows);
  database.exec('BEGIN IMMEDIATE');
  try {
    const count = Number(database.prepare('SELECT COUNT(*) AS count FROM pos_records').get().count);
    if (count > 0) {
      database.exec('COMMIT');
      return { imported: false, record_count: count };
    }
    const insert = database.prepare(
      'INSERT INTO pos_records (key, value, revision, updated_at) VALUES (?, ?, 1, CURRENT_TIMESTAMP)'
    );
    for (const [key, value] of normalized) insert.run(key, value);
    database.exec('COMMIT');
    return { imported: true, record_count: normalized.length };
  } catch (error) {
    try { database.exec('ROLLBACK'); } catch (_) {}
    throw error;
  }
}

function stats() {
  return {
    record_count: Number(database.prepare('SELECT COUNT(*) AS count FROM pos_records').get().count),
    database_path: databasePath
  };
}

module.exports = {
  dataDir,
  databasePath,
  getRecord,
  setRecord,
  compareAndSet,
  exportRecords,
  replaceRecords,
  importIfEmpty,
  stats
};
