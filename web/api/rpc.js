/**
 * Solana devnet RPC proxy. Keeps the Helius API key on the server: the browser POSTs JSON-RPC to
 * /api/rpc and this function forwards it to Helius with the key. When the key isn't set, or Helius
 * fails, it answers 503/502 and the client falls back to the public devnet RPC on its own.
 *
 * Read methods (get*), simulateTransaction and sendTransaction only; batches of at most 25 calls.
 * Env: HELIUS_API_KEY (optional; without it every request falls back to the public RPC).
 */
const ALLOWED = /^(get[A-Za-z]+|simulateTransaction|sendTransaction|isBlockhashValid)$/;
const MAX_BYTES = 256 * 1024;
const out = (status, body) => new Response(typeof body === 'string' ? body : JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
});

export async function POST(req) {
  const key = process.env.HELIUS_API_KEY;
  if (!key) return out(503, { error: 'RPC proxy is not configured' });
  const text = await req.text();
  if (text.length > MAX_BYTES) return out(413, { error: 'Request too large' });
  let body;
  try { body = JSON.parse(text); } catch (_) { return out(400, { error: 'Bad JSON' }); }
  const calls = Array.isArray(body) ? body : [body];
  if (!calls.length || calls.length > 25) return out(400, { error: 'Batch too large' });
  if (!calls.every((c) => c && c.jsonrpc === '2.0' && typeof c.method === 'string' && ALLOWED.test(c.method))) {
    return out(400, { error: 'Method not allowed' });
  }
  try {
    const r = await fetch(`https://devnet.helius-rpc.com/?api-key=${encodeURIComponent(key)}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: text,
    });
    return out(r.status, await r.text());
  } catch (_) {
    return out(502, { error: "Couldn't reach the RPC" });
  }
}
