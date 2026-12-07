// Read-only door to the database, for the Inside view.
//
// Why: the Inside view is shown to judges, who are not admins. Everything it reads from the database goes
// through roPrepare(), which asks SQLite itself whether the statement can change anything
// (better-sqlite3's `statement.readonly`) and refuses it if it can. So a mistake in an Inside view
// query can never write, delete or change a row.
import type Database from 'better-sqlite3';
import { getDb } from '../db.ts';

export class NotReadOnlySqlError extends Error {
  constructor() {
    super('The Inside view can only read the database.');
    this.name = 'NotReadOnlySqlError';
  }
}

export function roPrepare(sql: string): Database.Statement {
  const statement = getDb().prepare(sql);
  if (!statement.readonly) throw new NotReadOnlySqlError();
  return statement;
}

export const roGet = <T>(sql: string, ...params: unknown[]): T | undefined => roPrepare(sql).get(...params) as T | undefined;
export const roAll = <T>(sql: string, ...params: unknown[]): T[] => roPrepare(sql).all(...params) as T[];
