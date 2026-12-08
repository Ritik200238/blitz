// Ask the public CKB endpoints so that one slow server does not cost the whole call.
//
// fnn v0.10.1 gives every CKB RPC call 10 seconds. The public endpoints normally answer in about 0.25 s but stall
// now and then, and a stalled call while a pay line is being funded cost over 30 s (hub log, 8 Dec 2026). So a call
// that only READS is also sent to the next endpoint when the first has not answered after a short wait; the first
// real answer wins. A call that writes (send_transaction) is never doubled: it goes on only if the one before failed.

/** Methods that change something. Everything else the nodes ask for only reads the chain. */
const WRITES = new Set(['send_transaction', 'send_alert', 'submit_block']);

/** May this request body be sent to two endpoints at once? */
export function onlyReads(parsed) {
  const calls = Array.isArray(parsed) ? parsed : [parsed];
  return calls.length > 0 && calls.every((c) => c && typeof c.method === 'string' && !WRITES.has(c.method));
}

/**
 * @returns {Promise<{status: number, body: Buffer}>} the first usable reply. An RPC error inside a reply is an answer;
 * an endpoint that cannot be reached, is overloaded (429) or broken (5xx) is not.
 */
export function forward(upstreams, text, { hedge, hedgeMs = 2_500, timeoutMs = 30_000, fetchImpl = fetch, log = () => {} }) {
  return new Promise((resolve, reject) => {
    let next = 0;
    let running = 0;
    let done = false;
    let lastError = new Error('no upstream configured');
    let timer;

    const finish = (settle, value) => {
      done = true;
      clearTimeout(timer);
      settle(value);
    };

    const ask = () => {
      clearTimeout(timer);
      if (done || next >= upstreams.length) return;
      const url = upstreams[next++];
      running++;
      if (hedge && next < upstreams.length) timer = setTimeout(ask, hedgeMs);
      (async () => {
        const res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: text, signal: AbortSignal.timeout(timeoutMs) });
        if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
        return { status: res.status, body: Buffer.from(await res.arrayBuffer()) };
      })().then(
        (reply) => {
          if (!done) finish(resolve, reply);
        },
        (error) => {
          running--;
          lastError = error;
          if (done) return;
          log(`upstream ${url} failed: ${error.message}`);
          if (next < upstreams.length) ask();
          else if (running === 0) finish(reject, lastError);
        },
      );
    };

    ask();
  });
}
