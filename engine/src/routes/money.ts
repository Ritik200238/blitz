// The two calls the worker's page makes about money. Mounted at /api/worker.
//   POST /invoices  the wallet's invoice for one passed answer. Our own tasks are paid before we answer.
//   POST /sync      every ~2 s: "I am online", plus everything the page needs to show and do next.
//   POST /pay-line/recover  a restored wallet: close the pay line it no longer holds, so the money comes back.
import { PAY } from '../coin.ts';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { inFront, noteSync, noteVisible } from '../accounts/presence.ts';
import { invoiceRequestFor, paymentView, workerView } from '../accounts/views.ts';
import type { InvoiceReq, InvoiceRequest, InvoiceRes, PaymentView, SyncReq, SyncRes } from '../contract.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { recoverPayLine } from '../flows/recover.ts';
import { acceptInvoice, expireInvoices, noteSettledByWallet, payFromHub, Refusal } from '../flows/payout.ts';
import { fail, isPaused, requireWorker, type WorkerRow } from '../session.ts';

export const moneyRoutes = new Hono();

const hex = (bytes?: number) => (bytes === undefined ? /^0x([0-9a-fA-F]{2})+$/ : new RegExp(`^0x[0-9a-fA-F]{${bytes * 2}}$`));
const quantity = /^0x[0-9a-fA-F]+$/;

const invoiceBody = z.object({
  paymentId: z.string().min(1).max(64),
  invoice: z.string().min(1).max(4096),
  paymentHash: z.string().regex(hex(32)),
  // AES-GCM output: the locked answer plus a 16-byte tag. An answer is a few dozen bytes; 4 KB is far above any real one.
  ciphertext: z.string().regex(hex()).min(2 + 17 * 2).max(2 + 4096 * 2),
  iv: z.string().regex(hex(12)),
  lastHop: z.object({
    pubkey: z.string().regex(/^(0x)?[0-9a-fA-F]{66}$/),
    channel_outpoint: z.string().regex(hex(36)),
    fee_rate: z.string().regex(quantity),
    tlc_expiry_delta: z.string().regex(quantity),
  }),
  visible: z.boolean().optional(),
});

const syncBody = z.object({
  hubConnected: z.boolean(),
  payLine: z
    .object({ state: z.string().max(64), local: z.number(), remote: z.number(), outpoint: z.string().max(128).nullable() })
    .nullable(),
  utcOffsetMin: z.number().int().min(-12 * 60).max(14 * 60).optional(),
  settled: z.array(z.string().regex(hex(32))).max(200),
  visible: z.boolean().optional(),
});

async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return fail(400, 'bad_request', 'The request could not be read.');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return fail(400, 'bad_request', `The request is not in the expected form (${parsed.error.issues[0]?.path.join('.') || 'body'}).`);
  return parsed.data;
}

const freshWorker = (id: string) => getDb().prepare('SELECT * FROM workers WHERE id = ?').get(id) as WorkerRow;

moneyRoutes.post('/invoices', async (c) => {
  const w = requireWorker(c);
  const req: InvoiceReq = await body(c, invoiceBody);

  let accepted;
  try {
    accepted = await acceptInvoice(w, req);
  } catch (e) {
    if (e instanceof Refusal) return fail(e.status, e.error, e.message);
    throw e;
  }
  // Our own tasks and hidden checks: the hub pays now and we answer when the money has arrived (about 1 s).
  // AI tasks: stored; the "ask" part hands the offer to the AI.
  // Not while the page is off screen: a wallet frozen mid-payment gets its pay line closed by force. The invoice
  // stays stored, and the ticker pays it once the page is back in front (payStragglers).
  noteVisible(w.id, req.visible);
  if (!accepted.already && accepted.payment.payer === 'server' && inFront(w.id)) await payFromHub(accepted.payment.id);

  const view = paymentView(accepted.payment.id);
  if (!view) return fail(409, 'broken_payment', 'This payment has no answer attached.');
  const res: InvoiceRes = { payment: view };
  return c.json(res);
});

moneyRoutes.post('/sync', async (c) => {
  const w = requireWorker(c);
  const req: SyncReq = await body(c, syncBody);
  const db = getDb();

  noteSync(w.id, now(), req.hubConnected && (req.payLine === null || req.payLine.state === 'none'));
  noteVisible(w.id, req.visible, now());
  const connected = req.hubConnected ? 1 : 0;
  db.prepare('UPDATE workers SET hub_connected = ?, last_seen_at = ?, utc_offset_min = COALESCE(?, utc_offset_min) WHERE id = ?').run(connected, now(), req.utcOffsetMin ?? null, w.id);
  if (connected !== w.hub_connected) logEvent(connected ? 'worker.online' : 'worker.offline', { workerId: w.id });

  if (req.settled.length > 0) noteSettledByWallet(w, req.settled);
  try {
    await expireInvoices(w.id);
  } catch (e) {
    // The page must keep getting its sync even when our hub is not answering.
    console.warn(`[sync] could not check invoice expiry: ${(e as Error).message}`);
  }

  const waiting = db.prepare("SELECT id FROM payments WHERE worker_id = ? AND state = 'awaiting_invoice' AND coin = ? ORDER BY created_at, rowid").all(w.id, PAY.id) as { id: string }[];
  const recent = db.prepare('SELECT id FROM payments WHERE worker_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 10').all(w.id) as { id: string }[];

  const res: SyncRes = {
    worker: workerView(freshWorker(w.id)),
    // No new invoice while the page is off screen: an AI pays an invoice the moment it gets it.
    invoiceRequests: inFront(w.id) ? waiting.map((p) => invoiceRequestFor(p.id)).filter((r): r is InvoiceRequest => r !== null) : [],
    recentPayments: recent.map((p) => paymentView(p.id)).filter((v): v is PaymentView => v !== null),
    paused: isPaused(),
  };
  return c.json(res);
});

moneyRoutes.post('/pay-line/recover', async (c) => c.json(await recoverPayLine(requireWorker(c))));
