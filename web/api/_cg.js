/**
 * CoinGecko helpers shared by /api/cg (token data for the browser) and /api/cgcall (coin calls and
 * their settlement). The API key lives only in the server environment: COINGECKO_API_KEY.
 * Uses the CoinGecko Pro API onchain (GeckoTerminal) endpoints for Solana.
 */
const BASE = 'https://pro-api.coingecko.com/api/v3';
export const cgReady = () => Boolean(process.env.COINGECKO_API_KEY);

export async function cg(path, params = {}) {
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== ''));
  const r = await fetch(`${BASE}${path}${q.toString() ? '?' + q : ''}`, {
    headers: { accept: 'application/json', 'x-cg-pro-api-key': process.env.COINGECKO_API_KEY || '' },
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`CoinGecko ${r.status}`);
  return r.json();
}

export const isMint = (s) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(String(s || ''));
const unesc = (s) => String(s || '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };
const addrOf = (id) => String(id || '').replace(/^solana_/, '');
// Quote assets that are not "the coin" in a pool.
const QUOTES = new Set([
  'So11111111111111111111111111111111111111112', // wSOL
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
]);

/** Search by ticker, name or address: one entry per coin (not per pool), deepest pools first. */
export async function search(query) {
  const j = await cg('/onchain/search/pools', { query, network: 'solana', include: 'base_token,quote_token' });
  const toks = new Map(((j && j.included) || []).filter((x) => x.type === 'token').map((x) => [x.id, x.attributes]));
  const seen = new Map();
  for (const p of (j && j.data) || []) {
    const a = p.attributes || {}, rel = p.relationships || {};
    let tid = rel.base_token && rel.base_token.data && rel.base_token.data.id;
    // Pools quoted the other way round: take the side that isn't SOL/USDC.
    if (QUOTES.has(addrOf(tid)) && rel.quote_token && rel.quote_token.data) tid = rel.quote_token.data.id;
    const t = toks.get(tid);
    if (!t || QUOTES.has(t.address)) continue;
    const liq = num(a.reserve_in_usd) || 0;
    const prev = seen.get(t.address);
    if (prev) { prev.liq += liq; continue; }
    seen.set(t.address, { addr: t.address, sym: unesc(t.symbol), name: unesc(t.name), img: t.image_url && !/missing/.test(t.image_url) ? t.image_url : null,
      price: tid === (rel.base_token && rel.base_token.data && rel.base_token.data.id) ? num(a.base_token_price_usd) : num(a.quote_token_price_usd), liq });
  }
  return [...seen.values()].sort((x, y) => y.liq - x.liq).slice(0, 8);
}

/** Trending Solana coins over 24h, one per coin, stablecoins and SOL left out. */
export async function trending() {
  const j = await cg('/onchain/networks/solana/trending_pools', { include: 'base_token', duration: '24h' });
  const toks = new Map(((j && j.included) || []).filter((x) => x.type === 'token').map((x) => [x.id, x.attributes]));
  const out = [], seen = new Set();
  for (const p of (j && j.data) || []) {
    const a = p.attributes || {}, tid = p.relationships && p.relationships.base_token && p.relationships.base_token.data && p.relationships.base_token.data.id;
    const t = toks.get(tid);
    if (!t || QUOTES.has(t.address) || seen.has(t.address)) continue;
    seen.add(t.address);
    out.push({ addr: t.address, sym: unesc(t.symbol), name: unesc(t.name), img: t.image_url && !/missing/.test(t.image_url) ? t.image_url : null,
      price: num(a.base_token_price_usd), chg24: num(a.price_change_percentage && a.price_change_percentage.h24),
      vol24: num(a.volume_usd && a.volume_usd.h24), liq: num(a.reserve_in_usd), created: a.pool_created_at || null });
    if (out.length >= 9) break;
  }
  return out;
}

const present = (v) => v !== null && v !== undefined && v !== '' && !/^(no|none|null|false|0)$/i.test(String(v));
const usdShort = (n) => n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}K` : `$${Math.round(n)}`;

/**
 * The safety check, in plain words. Each finding is 'high' (can take your money) or 'care'
 * (worth knowing). Verdict: any high -> "High risk", any care -> "Be careful", else "Looks normal".
 */
export function safety(t) {
  const f = [];
  if (present(t.mintAuthority)) f.push(['high', 'The creator can still make more of this coin, which can dilute what you hold.']);
  else f.push(['ok', 'Nobody can make more of this coin. The supply is fixed.']);
  if (present(t.freezeAuthority)) f.push(['high', 'The creator can freeze wallets, so you might not be able to sell.']);
  else f.push(['ok', 'Nobody can freeze your coins.']);
  if (t.honeypot === true) f.push(['high', 'Flagged as a honeypot: people can buy but not sell.']);
  if (t.top10 !== null) {
    // Top-10 counts exchange and pool wallets too, so a big established coin isn't "high risk" on this alone.
    const young = (t.ageH !== null && t.ageH < 24 * 7) || (t.liq !== null && t.liq < 50000);
    if (t.top10 >= 60) f.push([young ? 'high' : 'care', `The 10 biggest wallets hold ${Math.round(t.top10)}% of the supply${young ? '. A few sellers can crash the price.' : ' (this can include exchanges and pools).'}`]);
    else if (t.top10 >= 35) f.push(['care', `The 10 biggest wallets hold ${Math.round(t.top10)}% of the supply.`]);
    else f.push(['ok', `Ownership is spread out: the top 10 wallets hold ${Math.round(t.top10)}%.`]);
  }
  if (t.devPct !== null && t.devPct >= 10) f.push(['care', `The creator's wallet still holds ${Math.round(t.devPct)}%.`]);
  if (t.liq !== null) {
    if (t.liq < 5000) f.push(['high', `Only ${usdShort(t.liq)} in its pools. Selling even a little moves the price a lot.`]);
    else if (t.liq < 50000) f.push(['care', `${usdShort(t.liq)} in its pools. Big sells will move the price.`]);
    else f.push(['ok', `${usdShort(t.liq)} in its pools, enough to buy and sell normally.`]);
  }
  if (t.ageH !== null && t.ageH < 24) f.push(['care', `Its first pool is ${t.ageH < 1 ? 'under an hour' : Math.floor(t.ageH) + (Math.floor(t.ageH) === 1 ? ' hour' : ' hours')} old.`]);
  if (t.score !== null && t.score < 30) f.push(['care', `Low GeckoTerminal trust score (${Math.round(t.score)} of 100).`]);
  const verdict = f.some((x) => x[0] === 'high') ? 'high' : f.some((x) => x[0] === 'care') ? 'care' : 'ok';
  return { verdict, label: { high: 'High risk', care: 'Be careful', ok: 'Looks normal' }[verdict], findings: f.map(([level, text]) => ({ level, text })) };
}

/** Everything the coin page needs about one token, in one object. */
export async function token(addr) {
  const [d, info, ohlcv] = await Promise.all([
    cg(`/onchain/networks/solana/tokens/${addr}`, { include: 'top_pools' }),
    cg(`/onchain/networks/solana/tokens/${addr}/info`).catch(() => null),
    cg(`/onchain/networks/solana/tokens/${addr}/ohlcv/hour`, { aggregate: 1, limit: 72 }).catch(() => null),
  ]);
  if (!d || !d.data) return null;
  const a = d.data.attributes || {}, i = (info && info.data && info.data.attributes) || {};
  const pools = (d.included || []).filter((x) => x.type === 'pool').map((x) => x.attributes || {});
  const top = pools[0] || {};
  const created = pools.map((p) => Date.parse(p.pool_created_at)).filter(Number.isFinite);
  const first = created.length ? Math.min(...created) : null;
  const dist = (i.holders && i.holders.distribution_percentage) || {};
  const t = {
    addr: a.address || addr, sym: unesc(a.symbol), name: unesc(a.name), img: i.image_url || a.image_url || null,
    price: num(a.price_usd), fdv: num(a.fdv_usd), mcap: num(a.market_cap_usd), vol24: num(a.volume_usd && a.volume_usd.h24),
    chg24: num(top.price_change_percentage && top.price_change_percentage.h24),
    liq: num(a.total_reserve_in_usd), pools: pools.length, created: first ? new Date(first).toISOString() : null,
    ageH: first ? (Date.now() - first) / 3.6e6 : null,
    holders: (i.holders && i.holders.count) || null, top10: num(dist.top_10),
    mintAuthority: i.mint_authority ?? null, freezeAuthority: i.freeze_authority ?? null,
    honeypot: i.is_honeypot === true, devPct: num(i.developer_holding_percentage), score: num(i.gt_score),
    verified: !!i.gt_verified, twitter: i.twitter_handle || null, websites: (i.websites || []).slice(0, 2),
    launchpad: a.launchpad_details || i.launchpad_details || null,
    chart: ((ohlcv && ohlcv.data && ohlcv.data.attributes && ohlcv.data.attributes.ohlcv_list) || []).map((c) => [c[0], c[4]]).sort((x, y) => x[0] - y[0]),
  };
  t.safety = safety(t);
  return t;
}

/**
 * The price that settles a coin call: the close of the last full minute before the deadline,
 * from CoinGecko's onchain token OHLCV. Returns null when CoinGecko has no candle near it.
 */
export async function priceAt(addr, endTs) {
  const j = await cg(`/onchain/networks/solana/tokens/${addr}/ohlcv/minute`, { aggregate: 1, before_timestamp: endTs, limit: 30, include_empty_intervals: 'true' });
  const list = ((j && j.data && j.data.attributes && j.data.attributes.ohlcv_list) || []).filter((c) => c[0] + 60 <= endTs).sort((x, y) => y[0] - x[0]);
  const c = list[0];
  if (!c || endTs - c[0] > 3600) return null;
  return { candleTs: c[0], close: Number(c[4]) };
}

/* ---- coin call names: the market's on-chain name pins the coin, the strike and the deadline ---- */
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function fmtStrike(x) {
  const n = Number(x);
  if (!(n > 0)) return '0';
  const dec = Math.min(12, Math.max(0, 3 - Math.floor(Math.log10(n))));
  return n.toFixed(dec).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
}
export const cleanSym = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'COIN';
/** e.g. "BONK >= $0.00002134 at 14 Dec 16:00 UTC [cg:DezX..B263]" (at most 64 bytes). */
export function cgName({ sym, strike, endTs, mint }) {
  const d = new Date(endTs * 1000), p = (n) => String(n).padStart(2, '0');
  return `${cleanSym(sym)} >= $${fmtStrike(strike)} at ${d.getUTCDate()} ${MON[d.getUTCMonth()]} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC [cg:${mint.slice(0, 4)}..${mint.slice(-4)}]`;
}
export const CG_TAG = /\[cg:([1-9A-HJ-NP-Za-km-z]{4})\.\.([1-9A-HJ-NP-Za-km-z]{4})\]$/;
