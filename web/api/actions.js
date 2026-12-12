/**
 * Solana Actions (Blinks) for Mark markets: take a side straight from a post.
 *   GET  /api/actions?id=<marketId>                       -> the card: question, odds, buttons
 *   POST /api/actions?id=<marketId>&side=yes|no&amt=<usdc> -> { transaction } for the wallet to sign
 * Share as https://dial.to/?action=solana-action:https%3A%2F%2Fmarkmywords.xyz%2Fapi%2Factions%3Fid%3D<id>&cluster=devnet
 */
let MC_ = null;
const sdk = async () => (MC_ ||= (await import('./_mark.mjs')).default);
const SITE = 'https://markmywords.xyz';
const HEAD = {
  'content-type': 'application/json',
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,PUT,OPTIONS',
  'access-control-allow-headers': 'Content-Type, Authorization, Content-Encoding, Accept-Encoding',
  'access-control-expose-headers': 'X-Action-Version, X-Blockchain-Ids',
  'x-action-version': '2.4',
  'x-blockchain-ids': 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1', // devnet
};
const out = (status, body) => new Response(JSON.stringify(body), { status, headers: HEAD });
const fail = (status, message) => out(status, { message });
const CG = /^([A-Z0-9]{1,8}) >= \$([0-9.]+) at (.+) UTC \[cg:[^\]]+\]$/;
const question = (name) => { const g = CG.exec(name || ''); if (g) return `Is ${g[1]} at or above $${g[2]} at ${g[3]} UTC?`; const q = String(name || 'Untitled call').replace(/^Bet: /, ''); return /[?.!…]$/.test(q) ? q : q + '?'; };

export function OPTIONS() { return new Response(null, { status: 204, headers: HEAD }); }

export async function GET(req) {
  const u = new URL(req.url), id = u.searchParams.get('id') || '';
  if (!/^\d{1,20}$/.test(id)) return fail(400, 'Unknown market');
  try {
    const MC = await sdk();
    const c = await MC.getCall(id, true);
    if (!c) return fail(404, 'Market not found on devnet');
    const p = c.price == null ? 0.5 : c.price;
    const base = `/api/actions?id=${id}`;
    const closed = c.outcome || Date.now() / 1000 >= c.endTs;
    return out(200, {
      type: 'action', icon: `${SITE}/img/og.jpg`, title: question(c.name),
      description: closed ? (c.outcome ? `Settled: ${c.outcome.toUpperCase()} won.` : 'Trading is closed. Waiting for settlement.')
        : `Live odds: ${Math.round(p * 100)}% YES. Winning coins pay $1 at the deadline. Solana devnet, test USDC.`,
      label: 'Trade', disabled: !!closed,
      links: {
        actions: [
          { type: 'transaction', label: `YES $5 · ${Math.round(p * 100)}¢`, href: `${base}&side=yes&amt=5` },
          { type: 'transaction', label: `NO $5 · ${Math.round((1 - p) * 100)}¢`, href: `${base}&side=no&amt=5` },
          { type: 'transaction', label: 'Buy YES', href: `${base}&side=yes&amt={amount}`, parameters: [{ type: 'number', name: 'amount', label: 'Test USDC for YES', required: true, min: 1, max: 1000 }] },
          { type: 'transaction', label: 'Buy NO', href: `${base}&side=no&amt={amount}`, parameters: [{ type: 'number', name: 'amount', label: 'Test USDC for NO', required: true, min: 1, max: 1000 }] },
        ],
      },
    });
  } catch (e) {
    return fail(502, "Couldn't read the market from Solana. Try again.");
  }
}

export async function POST(req) {
  const u = new URL(req.url), id = u.searchParams.get('id') || '', side = u.searchParams.get('side'), amt = Number(u.searchParams.get('amt'));
  if (!/^\d{1,20}$/.test(id) || !/^(yes|no)$/.test(side || '') || !(amt >= 1 && amt <= 1000)) return fail(400, 'Pick YES or NO and an amount between $1 and $1,000');
  let account; try { account = String((await req.json()).account || ''); } catch { return fail(400, 'Missing wallet'); }
  try {
    const MC = await sdk();
    if (!MC.isAddress(account)) return fail(400, 'Not a Solana wallet');
    const { transaction, quote } = await MC.buyTx(id, side, amt, account);
    return out(200, { type: 'transaction', transaction, message: `About ${quote.out.toFixed(2)} ${side.toUpperCase()} coins for $${amt}. Each pays $1 if ${side.toUpperCase()} wins.` });
  } catch (e) {
    const m = String((e && e.message) || e);
    return fail(400, /insufficient|0x1\b|no_usdc|balance|would fail/i.test(m) ? 'This wallet needs devnet SOL and test USDC first. Open markmywords.xyz/#start to get both in one tap.' : m.slice(0, 180));
  }
}
