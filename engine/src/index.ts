import { serve } from '@hono/node-server';
import { buildApp } from './app.ts';
import { config } from './config.ts';
import { getDb } from './db.ts';
import { startTicker } from './ticker.ts';

getDb();
const app = buildApp();
serve({ fetch: app.fetch, port: config.PORT, hostname: '127.0.0.1' }, (info) => {
  console.log(`[engine] listening on http://127.0.0.1:${info.port}`);
  if (config.TICKER !== '0') startTicker();
});
