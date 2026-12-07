// Run from engine/:  npx tsx src/seed/run.ts
// Fills the database named by DB_PATH with the starter questions. Running it twice changes nothing.
import { config } from '../config.ts';
import { seedAll } from './seed.ts';

const s = seedAll();
console.log(`[seed] database: ${config.DB_PATH}`);
console.log(`[seed] test questions: ${s.test}, hidden checks: ${s.hidden}, our own tasks: ${s.platform}`);
console.log(s.added === 0 ? '[seed] nothing new: everything was already there' : `[seed] added ${s.added} new`);
