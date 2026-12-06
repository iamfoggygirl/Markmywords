/**
 * Pyth Hermes proxy. Since Pyth's Core upgrade (Aug 2026) Hermes needs an API key; this keeps the
 * key on the server. The browser calls /hermes/v2/updates/price/<latest|unix-ts>?ids[]=...; vercel.json
 * rewrites that to /api/hermes?path=... and this function forwards it with the key.
 *
 * Only price-update reads are allowed (no other Hermes routes), at most 8 feed ids per request.
 * Env: PYTH_API_KEY (required), PYTH_HERMES_URL (optional, default https://pyth.dourolabs.app/hermes).
 */
const BASE = () => (process.env.PYTH_HERMES_URL || 'https://pyth.dourolabs.app/hermes').replace(/\/+$/, '');
const ROUTE = /^v2\/updates\/price\/(latest|\d{9,11})$/;
const FEED = /^(0x)?[0-9a-fA-F]{64}$/;
const out = (status, body, cache = 'no-store') => new Response(typeof body === 'string' ? body : JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': cache, 'access-control-allow-origin': '*' },
});

export async function GET(req) {
  const key = process.env.PYTH_API_KEY;
  if (!key) return out(503, { error: 'Pyth price access is not configured' });
  const u = new URL(req.url);
  const path = String(u.searchParams.get('path') || '').replace(/^\/+/, '');
  const m = ROUTE.exec(path);
  if (!m) return out(400, { error: 'Only price updates are available here' });
  const ids = u.searchParams.getAll('ids[]');
  if (!ids.length || ids.length > 8 || !ids.every((i) => FEED.test(i))) return out(400, { error: 'Bad feed ids' });
  const q = new URLSearchParams();
  ids.forEach((i) => q.append('ids[]', i));
  for (const k of ['encoding', 'parsed']) { const v = u.searchParams.get(k); if (v && /^(hex|base64|true|false)$/.test(v)) q.set(k, v); }
  try {
    const r = await fetch(`${BASE()}/${path}?${q}`, { headers: { authorization: `Bearer ${key}` } });
    const text = await r.text();
    // Latest prices change every second; historical updates never change.
    const cache = r.ok ? (m[1] === 'latest' ? 'public, s-maxage=5' : 'public, s-maxage=86400') : 'no-store';
    return out(r.status, text, cache);
  } catch (e) {
    return out(502, { error: "Couldn't reach Pyth" });
  }
}
