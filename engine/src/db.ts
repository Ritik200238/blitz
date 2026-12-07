// One SQLite file. better-sqlite3 is synchronous, so a transaction can never interleave with another request.
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';
import { SCHEMA } from './schema.ts';

let db: Database.Database | undefined;

export function getDb(): Database.Database {
  if (db) return db;
  if (config.DB_PATH !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(config.DB_PATH)), { recursive: true });
  db = new Database(config.DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  return db;
}

/** Tests only: start from an empty in-memory database. */
export function resetDbForTests(): Database.Database {
  db?.close();
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  return db;
}

export const now = () => Date.now();
