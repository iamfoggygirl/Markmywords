/**
 * CoinGecko data for the browser, with the API key kept on the server.
 *   GET /api/cg?op=search&q=<ticker, name or mint>   -> coins matching, deepest pools first
 *   GET /api/cg?op=token&addr=<mint>                 -> price, chart, pools, holders and the safety check
 *   GET /api/cg?op=trending                          -> trending Solana coins (24h)
 * Env: COINGECKO_API_KEY (required).
 */
import { cgReady, search, trending, token, isMint } from './_cg.js';

const out = (status, body, cache = 'no-store') => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': cache },
});

export async function GET(req) {
  if (!cgReady()) return out(503, { error: 'CoinGecko data is not configured' });
  const u = new URL(req.url), op = u.searchParams.get('op');
  try {
    if (op === 'trending') return out(200, { coins: await trending() }, 'public, s-maxage=120, stale-while-revalidate=600');
    if (op === 'search') {
      const q = String(u.searchParams.get('q') || '').trim().replace(/^\$/, '').slice(0, 64);
      if (q.length < 2) return out(400, { error: 'Type at least 2 letters' });
      if (isMint(q)) {
        const t = await token(q);
        return out(200, { coins: t ? [{ addr: t.addr, sym: t.sym, name: t.name, img: t.img, price: t.price, liq: t.liq }] : [] }, 'public, s-maxage=60');
      }
      return out(200, { coins: await search(q) }, 'public, s-maxage=60, stale-while-revalidate=300');
    }
    if (op === 'token') {
      const a = String(u.searchParams.get('addr') || '');
      if (!isMint(a)) return out(400, { error: 'Not a Solana token address' });
      const t = await token(a);
      if (!t) return out(404, { error: "CoinGecko doesn't track this token on Solana yet" });
      return out(200, t, 'public, s-maxage=30, stale-while-revalidate=120');
    }
    return out(400, { error: 'Unknown op' });
  } catch (e) {
    return out(502, { error: "Couldn't reach CoinGecko. Try again in a moment." });
  }
}
