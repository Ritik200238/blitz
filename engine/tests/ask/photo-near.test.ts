// Photo proof and near-a-place questions: what an AI may send, who can take them, what a photo must be,
// what is kept and for how long, and that the AI gets the very photo the person sent, only after paying.
import { createHash } from 'node:crypto';
import jpeg from 'jpeg-js';
import { beforeEach, describe, expect, it } from 'vitest';
import { COINS, PHOTO_RULES, TRUST_LEVELS, type AnswerRes, type InvoiceRequest, type PhotoRes, type TasksRes } from '../../src/contract.ts';
import { getDb, now, resetDbForTests } from '../../src/db.ts';
import { lockAnswer } from '../../src/fiber/swap.ts';
import { clearPositionsForTests } from '../../src/accounts/position.ts';
import { deleteOldPhotos, hammingDistance, SAME_PHOTO_BITS, stripJpeg, fingerprint, UNUSED_PHOTO_MS } from '../../src/accounts/photos.ts';
import { auth, json, readyWorker, type TestWorker } from '../accounts/helpers.ts';
import { addOffer, app, ask, call, events, newClient, paid, status, taskRow, YES } from './helpers.ts';

const PHOTO_PRICE = YES + COINS.ckb.photoFee;
const SAO_PAULO = { lat: -23.5505, lng: -46.6333 };

beforeEach(() => {
  resetDbForTests();
  clearPositionsForTests();
});

// ---- making photos ----

let seed = 1;
/** A JPEG with its own random blocky picture, so two calls never look the same. */
function makePhoto(opts: { width?: number; height?: number; quality?: number; pixels?: Uint8Array } = {}): { bytes: Buffer; pixels: Uint8Array } {
  const width = opts.width ?? 320;
  const height = opts.height ?? 240;
  let pixels = opts.pixels;
  if (!pixels) {
    pixels = new Uint8Array(width * height * 4);
    let s = seed++ * 2654435761;
    const rand = () => ((s = (s * 1103515245 + 12345) >>> 0) >>> 16) & 0xff;
    const block = 20;
    for (let by = 0; by < height; by += block) {
      for (let bx = 0; bx < width; bx += block) {
        const v = rand();
        for (let y = by; y < Math.min(height, by + block); y++) {
          for (let x = bx; x < Math.min(width, bx + block); x++) {
            const p = (y * width + x) * 4;
            pixels[p] = v;
            pixels[p + 1] = (v * 7) & 0xff;
            pixels[p + 2] = 255 - v;
            pixels[p + 3] = 255;
          }
        }
      }
    }
  }
  return { bytes: jpeg.encode({ data: pixels, width, height }, opts.quality ?? 85).data, pixels };
}

/** The same JPEG with an EXIF block (where phones put GPS) right after the start marker. */
function withExif(bytes: Buffer, secret: string): Buffer {
  const payload = Buffer.concat([Buffer.from('Exif\0\0'), Buffer.from(secret)]);
  const seg = Buffer.alloc(4);
  seg[0] = 0xff;
  seg[1] = 0xe1;
  seg.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([bytes.subarray(0, 2), seg, payload, bytes.subarray(2)]);
}

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

const upload = (w: TestWorker, taskId: string, bytes: Uint8Array, headers: Record<string, string> = {}) =>
  app.request(`/api/worker/tasks/${taskId}/photo`, {
    method: 'POST',
    headers: { ...auth(w.token), 'content-type': 'image/jpeg', ...headers },
    body: new Uint8Array(bytes) as unknown as BodyInit,
  });
const startTask = (w: TestWorker, taskId: string) => app.request(`/api/worker/tasks/${taskId}/start`, { method: 'POST', headers: auth(w.token) });
const answerTask = (w: TestWorker, taskId: string, body: unknown) => app.request(`/api/worker/tasks/${taskId}/answer`, json(body, auth(w.token)));
const listTasks = async (w: TestWorker) => (await (await app.request('/api/worker/tasks', { headers: auth(w.token) })).json()) as TasksRes;
const share = (w: TestWorker, lat: number, lng: number, accuracyM = 20) =>
  app.request('/api/worker/position', { method: 'PUT', headers: { ...auth(w.token), 'content-type': 'application/json' }, body: JSON.stringify({ lat, lng, accuracyM }) });

/** Passed answers that reach the trust level photo work needs. */
const PHOTO_PASSED = TRUST_LEVELS.find((l) => l.level === PHOTO_RULES.minLevel)!.minPassed;

/** Gives a worker enough passed tasks for photo work. */
function giveTrackRecord(workerId: string, n: number = PHOTO_PASSED): void {
  const db = getDb();
  for (let i = 0; i < n; i++) {
    const t = `t_rec_${workerId}_${i}`;
    db.prepare("INSERT INTO tasks (id, kind, question, answer_type, price, state, created_at) VALUES (?, 'platform', 'q?', 'yes_no', 1, 'answered', ?)").run(t, now());
    db.prepare("INSERT INTO answers (id, task_id, worker_id, value, check_state, started_at, submitted_at) VALUES (?, ?, ?, 'true', 'passed', ?, ?)").run(`a_rec_${workerId}_${i}`, t, workerId, now(), now());
  }
}

async function photoWorker(): Promise<TestWorker> {
  const w = await readyWorker(app, { payLine: 'ready' });
  giveTrackRecord(w.id);
  return w;
}

async function photoQuestion(extra: object = {}) {
  const ai = newClient();
  const r = await ask(ai, { question: 'Is the pharmacy on Rua Augusta open right now? Photo of the door.', answerType: 'yes_no', maxPrice: PHOTO_PRICE, photo: true, ...extra });
  expect(r.status).toBe(202);
  return { ai, taskId: r.json.taskId as string };
}

// ---- the bytes ----

describe('what is kept of a photo', () => {
  it('removes EXIF (where GPS lives) and keeps a valid picture', () => {
    const { bytes } = makePhoto();
    const tagged = withExif(bytes, 'GPS-37.7749,-122.4194-SECRET');
    const clean = stripJpeg(tagged)!;
    expect(clean).not.toBeNull();
    expect(clean.includes(Buffer.from('SECRET'))).toBe(false);
    expect(clean.includes(Buffer.from('Exif'))).toBe(false);
    expect(fingerprint(clean)).toMatchObject({ width: 320, height: 240 });
  });

  it('refuses things that are not a JPEG', () => {
    expect(stripJpeg(Buffer.from('not a photo at all'))).toBeNull();
    expect(stripJpeg(Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff]))).toBeNull(); // a length running past the end
    const { bytes } = makePhoto();
    expect(stripJpeg(bytes.subarray(0, 300))).toBeNull(); // cut off before the end marker
  });

  it('a resized or re-saved copy looks the same; a different photo does not', () => {
    const a = makePhoto({ width: 320, height: 240 });
    const resaved = makePhoto({ width: 320, height: 240, pixels: a.pixels, quality: 40 });
    const other = makePhoto();
    const fa = fingerprint(a.bytes)!;
    expect(hammingDistance(fa.dhash, fingerprint(resaved.bytes)!.dhash)).toBeLessThanOrEqual(SAME_PHOTO_BITS);
    expect(hammingDistance(fa.dhash, fingerprint(other.bytes)!.dhash)).toBeGreaterThan(SAME_PHOTO_BITS);
    // Half the size: every second pixel in each direction.
    const half = new Uint8Array(160 * 120 * 4);
    for (let y = 0; y < 120; y++) for (let x = 0; x < 160; x++) half.set(a.pixels.subarray(((y * 2) * 320 + x * 2) * 4, ((y * 2) * 320 + x * 2) * 4 + 4), (y * 160 + x) * 4);
    const small = makePhoto({ width: 160, height: 120, pixels: half });
    expect(hammingDistance(fa.dhash, fingerprint(small.bytes)!.dhash)).toBeLessThanOrEqual(SAME_PHOTO_BITS);
  });
});

// ---- asking ----

describe('asking for a photo or a place', () => {
  it('a photo costs the photo fee on top, and maxPrice must cover it', async () => {
    const ai = newClient();
    const low = await ask(ai, { question: 'Photo of the shelf price?', answerType: 'yes_no', maxPrice: YES, photo: true });
    expect(low.status).toBe(422);
    expect(low.json.price).toBe(PHOTO_PRICE);
    const { taskId } = await photoQuestion();
    expect(taskRow(taskId)).toMatchObject({ photo: 1, price: PHOTO_PRICE });
  });

  it('checks the place and refuses a photo on a sign-off', async () => {
    const ai = newClient();
    const base = { question: 'Is this street flooded right now?', answerType: 'yes_no', maxPrice: YES };
    for (const near of [{ ...SAO_PAULO, radiusM: 50 }, { lat: 91, lng: 0, radiusM: 500 }, { ...SAO_PAULO, radiusM: 500, extra: 1 }, 'here', { ...SAO_PAULO, radiusM: 500.5 }]) {
      const r = await ask(ai, { ...base, near });
      expect(r.status, JSON.stringify(near)).toBe(400);
      expect(r.json.error).toBe('bad_near');
    }
    const ok = await ask(ai, { ...base, near: { ...SAO_PAULO, radiusM: 500 } });
    expect(ok.status).toBe(202);
    expect(taskRow(ok.json.taskId as string)).toMatchObject({ near_lat: SAO_PAULO.lat, near_lng: SAO_PAULO.lng, near_radius_m: 500 });
    const signoff = await ask(ai, { ...base, maxPrice: PHOTO_PRICE, purpose: 'signoff', photo: true });
    expect(signoff.json.error).toBe('bad_photo');
    expect((await ask(ai, { ...base, photo: 'yes' })).json.error).toBe('bad_photo');
  });
});

// ---- who can take them ----

describe('who sees photo tasks', () => {
  it('only people with enough passed tasks; the others are told how many are waiting', async () => {
    const { taskId } = await photoQuestion();
    const newbie = await readyWorker(app, { payLine: 'ready' });
    const list = await listTasks(newbie);
    expect(list.tasks.map((t) => t.id)).not.toContain(taskId);
    expect(list).toMatchObject({ photoHidden: 1 });
    const refused = await startTask(newbie, taskId);
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toBe('photo_locked');

    const trusted = await photoWorker();
    const seen = await listTasks(trusted);
    expect(seen.tasks.find((t) => t.id === taskId)).toMatchObject({ photo: true, near: null, price: PHOTO_PRICE });
    expect(seen).toMatchObject({ photoHidden: 0 });
  });

  it('our demo worker never gets a photo or a place question', async () => {
    const demoAi = newClient('Demo AI', true);
    const p = await ask(demoAi, { question: 'Photo of the door?', answerType: 'yes_no', maxPrice: PHOTO_PRICE, photo: true });
    const n = await ask(demoAi, { question: 'Is it raining there?', answerType: 'yes_no', maxPrice: YES, near: { ...SAO_PAULO, radiusM: 1000 } });
    const plain = await ask(demoAi, { question: 'Plain question?', answerType: 'yes_no', maxPrice: YES });
    const demo = await readyWorker(app, { payLine: 'ready' });
    getDb().prepare('UPDATE workers SET is_demo = 1 WHERE id = ?').run(demo.id);
    const ids = (await listTasks(demo)).tasks.map((t) => t.id);
    expect(ids).toContain(plain.json.taskId);
    expect(ids).not.toContain(p.json.taskId);
    expect(ids).not.toContain(n.json.taskId);
  });
});

describe('plain pictures and stuck payments', () => {
  it('two different pictures with no detail are not called the same; an exact copy still is', async () => {
    const one = await photoQuestion();
    const two = await photoQuestion();
    const a = await photoWorker();
    const b = await photoWorker();
    const plain = (v: number) => makePhoto({ pixels: new Uint8Array(320 * 240 * 4).fill(v) }).bytes;
    await startTask(a, one.taskId);
    await startTask(b, two.taskId);
    expect((await upload(a, one.taskId, plain(10))).status).toBe(200);
    expect((await upload(b, two.taskId, plain(10))).status).toBe(409);
    expect((await upload(b, two.taskId, plain(200))).status).toBe(200);
  });

  it('no photo outlives twice the keeping time, even when its payment never finished', async () => {
    const { taskId } = await photoQuestion();
    const w = await photoWorker();
    await startTask(w, taskId);
    const p = (await (await upload(w, taskId, makePhoto().bytes)).json()) as PhotoRes;
    await answerTask(w, taskId, { value: true, photoId: p.photoId });
    deleteOldPhotos(now() + (2 * PHOTO_RULES.keepDays - 1) * 24 * 60 * 60_000);
    const kept = () => (getDb().prepare('SELECT delete_reason FROM photos WHERE id = ?').get(p.photoId) as { delete_reason: string | null }).delete_reason;
    expect(kept()).toBeNull();
    deleteOldPhotos(now() + (2 * PHOTO_RULES.keepDays + 1) * 24 * 60 * 60_000);
    expect(kept()).toBe('max_age');
  });
});

describe('a photo task is held longer', () => {
  it('stays with the person who opened it for 15 minutes, not 5', async () => {
    const { taskId } = await photoQuestion();
    const a = await photoWorker();
    const b = await photoWorker();
    await startTask(a, taskId);
    const age = (ms: number) => getDb().prepare('UPDATE answers SET started_at = ? WHERE task_id = ? AND worker_id = ?').run(now() - ms, taskId, a.id);
    age(10 * 60_000);
    expect((await listTasks(b)).tasks.map((t) => t.id)).not.toContain(taskId);
    expect((await startTask(b, taskId)).status).toBe(409);
    age(16 * 60_000);
    expect((await listTasks(b)).tasks.map((t) => t.id)).toContain(taskId);
    expect((await startTask(b, taskId)).status).toBe(200);
  });
});

// ---- sending a photo ----

describe('sending a photo', () => {
  it('needs the task opened first, a real JPEG, and refuses a photo taken before the task was opened', async () => {
    const { taskId } = await photoQuestion();
    const w = await photoWorker();
    const { bytes } = makePhoto();
    expect((await upload(w, taskId, bytes)).status).toBe(409); // not started
    await startTask(w, taskId);
    expect((await upload(w, taskId, Buffer.from('hello'))).status).toBe(400);
    const wrongType = await app.request(`/api/worker/tasks/${taskId}/photo`, { method: 'POST', headers: { ...auth(w.token), 'content-type': 'image/png' }, body: new Uint8Array(bytes) as unknown as BodyInit });
    expect(wrongType.status).toBe(400);
    const old = await upload(w, taskId, bytes, { 'x-photo-taken-at': String(now() - 60 * 60_000) });
    expect(old.status).toBe(409);
    expect(((await old.json()) as { error: string }).error).toBe('photo_old');
    const ok = await upload(w, taskId, bytes, { 'x-photo-taken-at': String(now()) });
    expect(ok.status).toBe(200);
  });

  it('stores it without its hidden data, and the answer must carry it', async () => {
    const { taskId } = await photoQuestion();
    const w = await photoWorker();
    await startTask(w, taskId);
    const noPhoto = await answerTask(w, taskId, { value: true });
    expect(noPhoto.status).toBe(400);
    expect(((await noPhoto.json()) as { error: string }).error).toBe('photo_needed');

    const res = await upload(w, taskId, withExif(makePhoto().bytes, 'GPS-SECRET-PLACE'));
    expect(res.status).toBe(200);
    const saved = (await res.json()) as PhotoRes;
    const stored = getDb().prepare('SELECT data, sha256 FROM photos WHERE id = ?').get(saved.photoId) as { data: Buffer; sha256: string };
    expect(stored.data.includes(Buffer.from('GPS-SECRET'))).toBe(false);
    expect(sha(stored.data)).toBe(saved.sha256);

    const done = await answerTask(w, taskId, { value: true, photoId: saved.photoId });
    expect(done.status).toBe(200);
    const body = (await done.json()) as AnswerRes;
    expect(body.check).toBe('passed');
    expect(body.invoiceRequest!.payload).toEqual({ taskId, answerId: body.answerId, type: 'yes_no', value: true, photo: saved.sha256 });
  });

  it('refuses a photo used before, by anyone, even resized or re-saved; a retake by the same person is fine', async () => {
    const first = await photoQuestion();
    const second = await photoQuestion();
    const a = await photoWorker();
    const b = await photoWorker();
    const pic = makePhoto({ width: 400, height: 300 });
    await startTask(a, first.taskId);
    expect((await upload(a, first.taskId, pic.bytes)).status).toBe(200);
    expect((await upload(a, first.taskId, pic.bytes)).status).toBe(200); // my own retake of the same task

    await startTask(b, second.taskId);
    const copy = await upload(b, second.taskId, pic.bytes);
    expect(copy.status).toBe(409);
    expect(((await copy.json()) as { error: string }).error).toBe('photo_seen');
    const resaved = makePhoto({ width: 400, height: 300, pixels: pic.pixels, quality: 35 });
    expect((await upload(b, second.taskId, resaved.bytes)).status).toBe(409);
    expect((await upload(b, second.taskId, withExif(pic.bytes, 'x'))).status).toBe(409); // same picture, extra data
    expect((await upload(b, second.taskId, makePhoto().bytes)).status).toBe(200);
  });

  it("an answer cannot use another task's or another person's photo", async () => {
    const one = await photoQuestion();
    const two = await photoQuestion();
    const w = await photoWorker();
    await startTask(w, one.taskId);
    await startTask(w, two.taskId);
    const p1 = (await (await upload(w, one.taskId, makePhoto().bytes)).json()) as PhotoRes;
    const wrong = await answerTask(w, two.taskId, { value: true, photoId: p1.photoId });
    expect(wrong.status).toBe(400);
    const other = await photoWorker();
    await startTask(other, one.taskId);
    expect((await answerTask(other, one.taskId, { value: true, photoId: p1.photoId })).status).toBeGreaterThanOrEqual(400);
  });

  it('a task without a photo refuses one', async () => {
    const ai = newClient();
    const r = await ask(ai, { question: 'Plain question?', answerType: 'yes_no', maxPrice: YES });
    const w = await photoWorker();
    await startTask(w, r.json.taskId as string);
    expect((await upload(w, r.json.taskId as string, makePhoto().bytes)).status).toBe(409);
    expect((await answerTask(w, r.json.taskId as string, { value: true, photoId: 'ph_x' })).status).toBe(400);
  });

  it('a photo bigger than 16 KB goes through on its own route only', async () => {
    const { taskId } = await photoQuestion();
    const w = await photoWorker();
    await startTask(w, taskId);
    const big = makePhoto({ width: 1200, height: 900, quality: 95 }).bytes;
    expect(big.length).toBeGreaterThan(16 * 1024);
    expect((await upload(w, taskId, big)).status).toBe(200);
    const bigJson = await app.request('/api/worker/languages', {
      method: 'PUT',
      headers: { ...auth(w.token), 'content-type': 'application/json' },
      body: JSON.stringify({ languages: ['en'], pad: 'x'.repeat(20_000) }),
    });
    expect(bigJson.status).toBe(413);
  });
});

// ---- the AI gets it ----

describe('the AI gets the photo only after paying, and can check it', () => {
  async function answeredPhotoTask(lockPhoto: 'right' | 'missing' = 'right') {
    const { ai, taskId } = await photoQuestion();
    const w = await photoWorker();
    await startTask(w, taskId);
    const p = (await (await upload(w, taskId, makePhoto().bytes)).json()) as PhotoRes;
    const res = (await (await answerTask(w, taskId, { value: true, photoId: p.photoId })).json()) as AnswerRes;
    const req = res.invoiceRequest as InvoiceRequest;
    // What the worker's wallet does: lock the payload with a fresh secret, then the invoice arrives.
    const { photo: _drop, ...withoutPhoto } = req.payload;
    const locked = lockAnswer(lockPhoto === 'right' ? req.payload : withoutPhoto);
    addOffer(req.paymentId, { paymentHash: locked.paymentHash, ciphertext: locked.ciphertext, iv: locked.iv });
    return { ai, taskId, w, photo: p, paymentId: req.paymentId, locked };
  }

  it('the offer names the photo; the photo is locked until the proof arrives, then it is the same bytes', async () => {
    const t = await answeredPhotoTask();
    const offered = await status(t.ai, t.taskId);
    expect(offered.status).toBe(402);
    expect(offered.json.offers[0]).toMatchObject({ photo: t.photo.sha256, distanceM: null });

    const before = await call('GET', `/ask/${t.taskId}/photo/${t.paymentId}`, t.ai.headers);
    expect(before.status).toBe(402);

    const settled = await paid(t.ai, t.taskId, [{ paymentHash: t.locked.paymentHash, preimage: t.locked.preimage }]);
    expect(settled.status).toBe(200);
    expect(events('payment.flag')).toHaveLength(0);
    const got = await call('GET', `/ask/${t.taskId}/photo/${t.paymentId}`, t.ai.headers);
    expect(got.status).toBe(200);
    expect(got.headers.get('content-type')).toBe('image/jpeg');
    const bytes = new Uint8Array(await got.arrayBuffer());
    expect(sha(bytes)).toBe(t.photo.sha256);
    expect(got.headers.get('x-photo-sha256')).toBe(t.photo.sha256);

    // Another AI cannot fetch it.
    const stranger = newClient('Other AI');
    expect((await call('GET', `/ask/${t.taskId}/photo/${t.paymentId}`, stranger.headers)).status).toBe(404);
  });

  it('a wallet that locks the answer without the photo is caught when the payment lands', async () => {
    const t = await answeredPhotoTask('missing');
    await status(t.ai, t.taskId);
    await paid(t.ai, t.taskId, [{ paymentHash: t.locked.paymentHash, preimage: t.locked.preimage }]);
    const flags = events('payment.flag');
    expect(flags).toHaveLength(1);
    expect(JSON.parse(flags[0]!.data).problem).toBe('wrong_answer');
    expect((getDb().prepare('SELECT blocked FROM workers WHERE id = ?').get(t.w.id) as { blocked: number }).blocked).toBe(1);
  });
});

// ---- deleting ----

describe('how long photos are kept', () => {
  it(`deletes a paid photo after ${PHOTO_RULES.keepDays} days and an unused one after an hour, and keeps the fingerprint`, async () => {
    const { taskId } = await photoQuestion();
    const w = await photoWorker();
    await startTask(w, taskId);
    const pic = makePhoto();
    const used = (await (await upload(w, taskId, pic.bytes)).json()) as PhotoRes;
    const spare = (await (await upload(w, taskId, makePhoto().bytes)).json()) as PhotoRes;
    const res = (await (await answerTask(w, taskId, { value: true, photoId: used.photoId })).json()) as AnswerRes;
    const paidAt = now();
    getDb().prepare("UPDATE payments SET state = 'paid', paid_at = ? WHERE answer_id = ?").run(paidAt, res.answerId);

    const data = (id: string) => (getDb().prepare('SELECT data IS NOT NULL AS kept, delete_reason FROM photos WHERE id = ?').get(id) as { kept: number; delete_reason: string | null });
    deleteOldPhotos(paidAt + 1000);
    expect(data(used.photoId).kept).toBe(1);
    expect(data(spare.photoId).kept).toBe(1);
    deleteOldPhotos(paidAt + UNUSED_PHOTO_MS + 1000);
    expect(data(used.photoId).kept).toBe(1);
    expect(data(spare.photoId)).toEqual({ kept: 0, delete_reason: 'unused' });
    deleteOldPhotos(paidAt + PHOTO_RULES.keepDays * 24 * 60 * 60_000 + 1000);
    expect(data(used.photoId)).toEqual({ kept: 0, delete_reason: 'kept_days' });

    // Gone, but the same photo still cannot be sent again.
    const next = await photoQuestion();
    const other = await photoWorker();
    await startTask(other, next.taskId);
    expect((await upload(other, next.taskId, pic.bytes)).status).toBe(409);
  });

  it('deletes the photo of an answer that failed, and of a task that ended unpaid', async () => {
    const { ai, taskId } = await photoQuestion({ workers: 3 });
    const w = await photoWorker();
    await startTask(w, taskId);
    const p = (await (await upload(w, taskId, makePhoto().bytes)).json()) as PhotoRes;
    await answerTask(w, taskId, { value: true, photoId: p.photoId }); // pending: 2 more people needed
    getDb().prepare("UPDATE tasks SET state = 'expired' WHERE id = ?").run(taskId);
    getDb().prepare("UPDATE answers SET check_state = 'failed', check_reason = 'no_agreement' WHERE task_id = ?").run(taskId);
    deleteOldPhotos();
    expect((getDb().prepare('SELECT data FROM photos WHERE id = ?').get(p.photoId) as { data: Buffer | null }).data).toBeNull();
    expect(ai).toBeTruthy();
  });
});

// ---- near a place ----

describe('near a place', () => {
  async function nearQuestion(radiusM = 500) {
    const ai = newClient();
    const r = await ask(ai, { question: 'Is there a queue outside the bakery on this corner?', answerType: 'yes_no', maxPrice: YES, near: { ...SAO_PAULO, radiusM } });
    return { ai, taskId: r.json.taskId as string };
  }

  it('hidden until a position is shared, then shown only to people inside the radius', async () => {
    const { taskId } = await nearQuestion();
    const w = await readyWorker(app, { payLine: 'ready' });
    expect(await listTasks(w)).toMatchObject({ nearHidden: 1 });
    expect(((await (await startTask(w, taskId)).json()) as { error: string }).error).toBe('position_needed');

    expect((await share(w, 6.5244, 3.3792)).status).toBe(200); // Lagos: far away
    const far = await listTasks(w);
    expect(far.tasks.map((t) => t.id)).not.toContain(taskId);
    expect(far.nearHidden).toBe(0);
    expect(((await (await startTask(w, taskId)).json()) as { error: string }).error).toBe('not_near');

    await share(w, SAO_PAULO.lat + 0.0027, SAO_PAULO.lng); // about 300 m north
    const near = await listTasks(w);
    const t = near.tasks.find((x) => x.id === taskId)!;
    expect(t.near).toMatchObject({ ...SAO_PAULO, radiusM: 500, distanceM: 300 });
    expect((await startTask(w, taskId)).status).toBe(200);
  });

  it('checks again when answering, stores only the rounded distance, and the AI sees only that', async () => {
    const { ai, taskId } = await nearQuestion();
    const w = await readyWorker(app, { payLine: 'ready' });
    const lat = SAO_PAULO.lat + 0.00213; // about 237 m
    await share(w, lat, SAO_PAULO.lng);
    await startTask(w, taskId);
    await share(w, 6.5244, 3.3792); // walked away
    expect(((await (await answerTask(w, taskId, { value: true })).json()) as { error: string }).error).toBe('not_near');
    await share(w, lat, SAO_PAULO.lng);
    const res = (await (await answerTask(w, taskId, { value: true })).json()) as AnswerRes;
    expect(res.check).toBe('passed');
    expect(getDb().prepare('SELECT distance_m FROM answers WHERE id = ?').get(res.answerId)).toEqual({ distance_m: 200 });

    const locked = lockAnswer(res.invoiceRequest!.payload);
    addOffer(res.invoiceRequest!.paymentId, { paymentHash: locked.paymentHash, ciphertext: locked.ciphertext, iv: locked.iv });
    const offered = await status(ai, taskId);
    expect(offered.json.offers[0]).toMatchObject({ distanceM: 200, photo: null });

    // The position itself is nowhere in the database: not in any table, not in the event log.
    const everything = JSON.stringify(
      (getDb().prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) =>
        getDb().prepare(`SELECT * FROM ${t.name}`).all(),
      ),
      (_k, v) => (Buffer.isBuffer(v) ? null : v),
    );
    expect(everything).not.toContain(String(lat));
    expect(everything).not.toContain('6.5244');
  });

  it('refuses a position that is too rough or not a place', async () => {
    const w = await readyWorker(app, { payLine: 'ready' });
    expect((await share(w, 100, 0)).status).toBe(400);
    expect((await share(w, 0, 0, 50_000)).status).toBe(422);
    const bad = await app.request('/api/worker/position', { method: 'PUT', headers: { ...auth(w.token), 'content-type': 'application/json' }, body: JSON.stringify({ lat: 1, lng: 2 }) });
    expect(bad.status).toBe(400);
  });

  it('a shared position runs out after a while', async () => {
    const { taskId } = await nearQuestion();
    const w = await readyWorker(app, { payLine: 'ready' });
    const { setPosition } = await import('../../src/accounts/position.ts');
    setPosition(w.id, { lat: SAO_PAULO.lat, lng: SAO_PAULO.lng, accuracyM: 10 }, now() - 11 * 60_000);
    expect((await listTasks(w)).nearHidden).toBe(1);
    expect(taskId).toBeTruthy();
  });
});
