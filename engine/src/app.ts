// Builds the HTTP app. Tests import this and call app.request(...) without opening a port.
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { publicRoutes } from './routes/public.ts';
import { workerRoutes } from './routes/worker.ts';
import { moneyRoutes } from './routes/money.ts';
import { askRoutes } from './routes/ask.ts';
import { adminRoutes } from './routes/admin.ts';
import { insideRoutes } from './routes/inside.ts';
import { beTheAiRoutes } from './routes/be-the-ai.ts';

export function buildApp() {
  const app = new Hono().basePath('/api');
  app.get('/health', (c) => c.json({ ok: true }));
  app.route('/', publicRoutes);    // /config, /receipts/:id
  app.route('/worker', workerRoutes); // /worker/challenge, register, me, test, tasks, payments
  app.route('/worker', moneyRoutes);  // /worker/invoices, /worker/sync
  app.route('/ask', askRoutes);       // "ask a human"
  app.route('/admin', adminRoutes);
  app.route('/inside', insideRoutes);
  app.route('/be-the-ai', beTheAiRoutes);
  app.notFound((c) => c.json({ error: 'not_found', message: 'No such address.' }, 404));
  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse();
    console.error('[engine] unexpected error', err);
    return c.json({ error: 'server_error', message: 'Something went wrong on our side.' }, 500);
  });
  return app;
}
