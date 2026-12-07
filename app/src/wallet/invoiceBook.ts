// Remembers the payment hashes of invoices this wallet made, so takeSettled() can report the ones that got paid.
// Kept in localStorage so a payment that lands just before a refresh is still reported after it.
// Payment hashes are not secret (the payer sees them). The invoice secrets are NOT kept here: the node keeps those.

const STORAGE_KEY = 'blitz.wallet.invoices.v1';
/** Stop tracking an invoice this long after it expired. */
const EXPIRY_GRACE_MS = 5 * 60_000;
/** Stop asking about an invoice after this many failed look-ups in a row. */
const MAX_LOOKUP_FAILURES = 5;
const MAX_TRACKED = 500;

interface Saved {
  v: 1;
  owner: string; // wallet id these invoices belong to
  open: Record<string, number>; // payment hash -> expiry time (ms)
  settled: string[];
}

export class InvoiceBook {
  private open = new Map<string, number>();
  private settled: string[] = [];
  private failures = new Map<string, number>();

  constructor(private readonly owner: string) {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const saved = raw ? (JSON.parse(raw) as Partial<Saved>) : null;
      if (saved && saved.v === 1 && saved.owner === owner && saved.open && Array.isArray(saved.settled)) {
        for (const [hash, expiry] of Object.entries(saved.open)) if (typeof expiry === 'number') this.open.set(hash, expiry);
        this.settled = saved.settled.filter((h): h is string => typeof h === 'string');
      }
    } catch {
      // Unreadable list: start empty. Only the "it got paid" backstop is affected; the server also knows.
    }
  }

  private save(): void {
    const data: Saved = { v: 1, owner: this.owner, open: Object.fromEntries(this.open), settled: this.settled };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
      /* storage full: keep working from memory */
    }
  }

  add(paymentHash: string, expiresAtMs: number): void {
    this.open.set(paymentHash.toLowerCase(), expiresAtMs);
    // Never grow without limit: forget the oldest.
    while (this.open.size > MAX_TRACKED) {
      const oldest = this.open.keys().next().value;
      if (oldest === undefined) break;
      this.open.delete(oldest);
    }
    this.save();
  }

  get openCount(): number {
    return this.open.size;
  }

  openHashes(): string[] {
    return [...this.open.keys()];
  }

  /** Call with what the node says about one open invoice. */
  report(paymentHash: string, status: string | null): void {
    const hash = paymentHash.toLowerCase();
    if (!this.open.has(hash)) return;
    const s = (status ?? '').toLowerCase();
    if (s === 'paid') {
      this.open.delete(hash);
      this.failures.delete(hash);
      if (!this.settled.includes(hash)) this.settled.push(hash);
      this.save();
      return;
    }
    if (s === 'expired' || s === 'cancelled') {
      this.forget(hash);
      return;
    }
    if (status === null) {
      const n = (this.failures.get(hash) ?? 0) + 1;
      this.failures.set(hash, n);
      if (n >= MAX_LOOKUP_FAILURES) this.forget(hash);
      return;
    }
    this.failures.delete(hash);
    // Still open (or money on its way). Give up only well after the invoice's own expiry.
    const expiry = this.open.get(hash) ?? 0;
    if (Date.now() > expiry + EXPIRY_GRACE_MS) this.forget(hash);
  }

  private forget(hash: string): void {
    this.open.delete(hash);
    this.failures.delete(hash);
    this.save();
  }

  /** Hashes that settled since the last call. */
  take(): string[] {
    if (this.settled.length === 0) return [];
    const out = this.settled;
    this.settled = [];
    this.save();
    return out;
  }
}
