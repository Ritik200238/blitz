// Login without passwords. Two steps:
//   1. challenge: we hand out a random nonce for a wallet id (valid 5 minutes, works once).
//   2. register:  the wallet signs the nonce; we check the signature against the wallet id,
//                 then create the worker (or log the same wallet in again) and return a session token.
// We keep only the hash of the session token, so a copy of the database cannot be used to log in.
import type { Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { randomBytes } from 'node:crypto';
import type { RegisterRes } from '../contract.ts';
import { getDb, now } from '../db.ts';
import { logEvent } from '../events.ts';
import { clientIp, fail, type WorkerRow } from '../session.ts';
import { newId, newToken, normPubkey, sha256Hex } from '../util.ts';
import { addressMatchesLock, normLockScript } from './address.ts';
import { isWalletId, verifyLoginSignature } from './signature.ts';
import { workerView } from './views.ts';
import { findJudgeCode } from '../judge/access.ts';

export const LOGIN_NONCE_TTL_MS = 5 * 60_000;
/** A wallet asking again and again must not fill the table: only its newest few nonces are kept. */
const MAX_OPEN_NONCES_PER_WALLET = 5;

export const DEVICE_COOKIE = 'blitz_device';
const DEVICE_COOKIE_MAX_AGE_S = 365 * 24 * 60 * 60;
const DEVICE_ID_RE = /^d_[A-Za-z0-9_-]{24}$/;

const BAD_LOGIN = 'That did not work. Please start again.';

// ---- step 1 ----

export function createChallenge(pubkeyRaw: unknown): string {
  if (typeof pubkeyRaw !== 'string') return fail(400, 'bad_pubkey', 'The wallet id is missing.');
  const pubkey = normPubkey(pubkeyRaw);
  if (!isWalletId(pubkey)) return fail(400, 'bad_pubkey', 'That is not a wallet id.');

  const db = getDb();
  const at = now();
  const nonce = randomBytes(32).toString('hex');
  db.transaction(() => {
    db.prepare('DELETE FROM login_nonces WHERE created_at <= ?').run(at - LOGIN_NONCE_TTL_MS);
    db.prepare('INSERT INTO login_nonces (nonce, pubkey, created_at) VALUES (?, ?, ?)').run(nonce, pubkey, at);
    db.prepare(
      `DELETE FROM login_nonces WHERE pubkey = ? AND nonce NOT IN
         (SELECT nonce FROM login_nonces WHERE pubkey = ? ORDER BY created_at DESC, rowid DESC LIMIT ?)`,
    ).run(pubkey, pubkey, MAX_OPEN_NONCES_PER_WALLET);
  })();
  return nonce;
}

// ---- step 2 ----

/**
 * Uses the nonce up. It is deleted the moment it is looked at, whatever happens next, so one
 * nonce can never be tried twice (not even with a wrong signature first).
 */
function consumeNonce(nonce: string, pubkey: string): 'ok' | 'unknown' | 'expired' {
  const db = getDb();
  const row = db.prepare('SELECT pubkey, created_at FROM login_nonces WHERE nonce = ?').get(nonce) as
    | { pubkey: string; created_at: number }
    | undefined;
  if (!row) return 'unknown';
  db.prepare('DELETE FROM login_nonces WHERE nonce = ?').run(nonce);
  if (row.pubkey !== pubkey) return 'unknown';
  return now() - row.created_at > LOGIN_NONCE_TTL_MS ? 'expired' : 'ok';
}

/** One id per browser, in a cookie the page's scripts cannot read. Used for "one wallet per browser gets coins". */
function deviceIdFor(c: Context): string {
  const existing = getCookie(c, DEVICE_COOKIE);
  if (existing && DEVICE_ID_RE.test(existing)) return existing;
  const id = `d_${randomBytes(18).toString('base64url')}`;
  const https = c.req.header('x-forwarded-proto') === 'https' || c.req.url.startsWith('https:');
  setCookie(c, DEVICE_COOKIE, id, { httpOnly: true, sameSite: 'Lax', path: '/', maxAge: DEVICE_COOKIE_MAX_AGE_S, secure: https });
  return id;
}

/** We never store the address itself, only a salted hash (enough to spot many sign-ups from one place). */
function ipHashFor(c: Context): string | null {
  const ip = clientIp(c);
  // Our own machine or a proxy that does not say: not an address to count people by.
  if (ip === 'unknown' || ip === 'local' || ip === '::1' || /^(::ffff:)?127\./.test(ip)) return null;
  const db = getDb();
  let salt = (db.prepare("SELECT value FROM settings WHERE key = 'ip_salt'").get() as { value: string } | undefined)?.value;
  if (!salt) {
    salt = randomBytes(16).toString('hex');
    db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('ip_salt', ?)").run(salt);
  }
  return sha256Hex(`${salt}:${ip}`);
}

/** An invite code: 10 lower-case hex characters. */
export const INVITE_CODE = /^[0-9a-f]{10}$/;
const newInviteCode = () => randomBytes(5).toString('hex');

export async function register(c: Context, body: Record<string, unknown>): Promise<RegisterRes> {
  const { pubkey: pubkeyRaw, address, nonce, signature, judgeCode, ref } = body;
  if (typeof pubkeyRaw !== 'string' || typeof address !== 'string' || typeof nonce !== 'string' || typeof signature !== 'string') {
    return fail(400, 'bad_request', 'Some details are missing. Please start again.');
  }
  const pubkey = normPubkey(pubkeyRaw);
  if (!isWalletId(pubkey)) return fail(400, 'bad_pubkey', 'That is not a wallet id.');
  const lock = normLockScript(body.lockScript);
  if (!lock || !(await addressMatchesLock(address, lock))) {
    return fail(400, 'bad_address', 'The wallet address is not a test network address.');
  }

  const db = getDb();
  const token = newToken();
  // The nonce is used up before the signature is looked at (see consumeNonce).
  const nonceState = consumeNonce(nonce, pubkey);
  if (nonceState === 'expired') return fail(401, 'nonce_expired', 'That took too long. Please start again.');
  if (nonceState !== 'ok') return fail(401, 'bad_nonce', BAD_LOGIN);
  if (!verifyLoginSignature(pubkey, nonce, signature)) return fail(401, 'bad_signature', BAD_LOGIN);

  const deviceId = deviceIdFor(c);
  const ipHash = ipHashFor(c);
  // Same rule as everywhere else a judge code is typed: spaces and lower case are forgiven.
  const judge = typeof judgeCode === 'string' ? (findJudgeCode(judgeCode)?.code ?? null) : null;

  const workerId = db.transaction((): string => {
    const at = now();
    const existing = db.prepare('SELECT id FROM workers WHERE pubkey = ?').get(pubkey) as { id: string } | undefined;
    if (existing) {
      // Same wallet again (new tab, cleared storage, new browser): new session, same worker.
      // device_id stays the one from the first sign-up: that is the browser the coins rule was applied to.
      db.prepare('UPDATE workers SET session_hash = ?, last_seen_at = ?, judge_code = COALESCE(judge_code, ?) WHERE id = ?').run(
        sha256Hex(token),
        at,
        judge,
        existing.id,
      );
      logEvent('worker.login', { workerId: existing.id });
      return existing.id;
    }
    const id = newId('w');
    // Who shared the link this person came by, if anyone. Only counted: invites earn nothing (yet).
    // A second wallet in the same browser does not count as an invite. (Not the same address: people on one
    // mobile network or one Wi-Fi often share it, and their real invites would be lost.)
    const by =
      typeof ref === 'string' && INVITE_CODE.test(ref)
        ? (db.prepare('SELECT id, device_id, ip_hash FROM workers WHERE invite_code = ?').get(ref) as
            | { id: string; device_id: string; ip_hash: string | null }
            | undefined)
        : undefined;
    const inviter = by && by.device_id !== deviceId ? by.id : null;
    if (by && !inviter) logEvent('worker.self_invite', {}, { inviterId: by.id });
    // A fresh code nobody has (checked inside this transaction, so two sign-ups cannot take the same one).
    let inviteCode = newInviteCode();
    while (db.prepare('SELECT 1 FROM workers WHERE invite_code = ?').get(inviteCode)) inviteCode = newInviteCode();
    db.prepare(
      `INSERT INTO workers (id, pubkey, address, lock_script, device_id, ip_hash, session_hash, judge_code, created_at, last_seen_at, invite_code, invited_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, pubkey, address, JSON.stringify(lock), deviceId, ipHash, sha256Hex(token), judge, at, at, inviteCode, inviter);
    logEvent('worker.registered', { workerId: id }, { judge: judge != null, invited: inviter !== null });
    return id;
  })();

  const row = db.prepare('SELECT * FROM workers WHERE id = ?').get(workerId) as WorkerRow;
  return { token, worker: workerView(row) };
}
