// Builds the HTTP app. Tests import this and call app.request(...) without opening a port.
import { keyRoutes } from './routes/keys.ts';
import { supportRoutes } from './routes/support.ts';
import { limitRoutes } from './routes/limits.ts';
import { eventRoutes } from './routes/events.ts';
import { peopleRoutes } from './routes/people.ts';
import { Hono, type Context } from 'hono';
import { apiError, PHOTO_RULES } from './contract.ts';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import { publicRoutes } from './routes/public.ts';
import { workerRoutes } from './routes/worker.ts';
import { moneyRoutes } from './routes/money.ts';
import { askRoutes } from './routes/ask.ts';
import { prepaidRoutes } from './routes/prepaid.ts';
import { adminRoutes } from './routes/admin.ts';
import { insideRoutes } from './routes/inside.ts';
import { beTheAiRoutes } from './routes/be-the-ai.ts';
import { aiKeyRoutes } from './routes/ai-keys.ts';

/** The only route that takes a big body: POST /api/worker/tasks/:id/photo. */
const PHOTO_ROUTE = /^\/api\/worker\/tasks\/[^/]+\/photo$/;

export function buildApp() {
  const app = new Hono().basePath('/api');
  // One size limit for every call, read before any route: none needs more than a few KB (the biggest are an
  // invoice upload and a sync with 200 settled hashes, both under 14 KB). The one exception is a photo for a
  // photo task (PHOTO_RULES.maxBytes), and only on that one route.
  const tooLarge = (c: Context) => c.json(apiError(413, 'too_large', 'That request is too big.'), 413);
  const small = bodyLimit({ maxSize: 16 * 1024, onError: tooLarge });
  const photo = bodyLimit({ maxSize: PHOTO_RULES.maxBytes, onError: tooLarge });
  app.use('*', (c, next) => (c.req.method === 'POST' && PHOTO_ROUTE.test(c.req.path) ? photo(c, next) : small(c, next)));
  app.get('/health', (c) => c.json({ ok: true }));
  app.route('/', publicRoutes);    // /config, /receipts/:id
  app.route('/worker', workerRoutes); // /worker/challenge, register, me, test, tasks, payments
  app.route('/worker', moneyRoutes);  // /worker/invoices, /worker/sync
  app.route('/ask', askRoutes);       // "ask a human"
  app.route('/prepaid', prepaidRoutes); // prepaid AI keys: balance and top-ups
  app.route('/limits', limitRoutes);    // an AI key's own spending limits
  app.route('/support', supportRoutes);  // a problem for our team, from an AI key
  app.route('/keys', keyRoutes);        // an account's extra API keys
  app.route('/ai-keys', aiKeyRoutes);
  app.route('/people', peopleRoutes);  // anonymous profiles an AI can choose from
  app.route('/', eventRoutes);          // /events, /webhook: what happened to a key's questions   // a free test key for an outside AI builder
  app.route('/admin', adminRoutes);
  app.route('/inside', insideRoutes);
  app.route('/be-the-ai', beTheAiRoutes);
  app.notFound((c) => c.json(apiError(404, 'not_found', 'No such address.'), 404));
  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse();
    console.error('[engine] unexpected error', err);
    return c.json(apiError(500, 'server_error', 'Something went wrong on our side.'), 500);
  });
  return app;
}
