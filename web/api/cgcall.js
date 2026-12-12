/**
 * Coin calls: Mark markets on any Solana token, settled from CoinGecko data with a public receipt.
 *
 * A coin call is a judged Mark market whose only judge is the Mark CoinGecko resolver. Its on-chain
 * name pins the question: "<SYM> >= $<strike> at <deadline> UTC [cg:<mint start>..<mint end>]".
 * After the deadline the resolver reads the close of the last full minute before the deadline from
 * CoinGecko's onchain OHLCV, votes YES or NO on-chain, and stores the receipt here for anyone to check.
 *
 *   GET  /api/cgcall?ids=<id,id,...>          -> { specs: { id: { spec, receipt } } }
 *   GET  /api/cgcall?resolver=1               -> { resolver: <pubkey> }
 *   GET  /api/cgcall?sweep=1                  -> settle every coin call past its deadline (cron)
 *   POST /api/cgcall { action:'register', id, mint, sym, strike, endTs, tpl }
 *   POST /api/cgcall { action:'settle', id }
 * Env: COINGECKO_API_KEY, MARK_RESOLVER_KEY (JSON array, devnet only), KV (Upstash).
 */
import { kvReady, kv, getJSON, setJSON, json } from './_kv.js';
import { cgReady, priceAt, cgName, isMint, cleanSym } from './_cg.js';

let MC_ = null;
const sdk = async () => (MC_ ||= (await import('./_mark.mjs')).default);
const TPL = new Set(['double', 'above', 'survive']);

async function resolverKp() {
  const k = process.env.MARK_RESOLVER_KEY;
  if (!k) throw new Error('Resolver is not configured');
  const MC = await sdk();
  return MC.web3.Keypair.fromSecretKey(Uint8Array.from(JSON.parse(k)));
}

async function specsFor(ids) {
  const out = {};
  await Promise.all(ids.map(async (id) => {
    const [spec, receipt] = await Promise.all([getJSON(`cg:spec:${id}`, null), getJSON(`cg:receipt:${id}`, null)]);
    if (spec) out[id] = { spec, receipt };
  }));
  return out;
}

async function register(b) {
  const id = String(b.id || ''), mint = String(b.mint || ''), endTs = Number(b.endTs), strike = Number(b.strike);
  if (!/^\d{1,20}$/.test(id) || !isMint(mint) || !(strike > 0) || !Number.isInteger(endTs)) return json({ error: 'Bad coin call' }, 400);
  const spec = { id, mint, sym: cleanSym(b.sym), strike, endTs, tpl: TPL.has(b.tpl) ? b.tpl : 'above', name: '' };
  spec.name = cgName(spec);
  const MC = await sdk(), kp = await resolverKp();
  const c = await MC.getCall(id, true);
  if (!c) return json({ error: 'Market not found on devnet yet. Try again in a few seconds.' }, 404);
  const judges = (c.rule && c.rule.judges) || [];
  if (c.rule.kind !== 'judge' || judges.length !== 1 || judges[0] !== kp.publicKey.toBase58()) return json({ error: 'Not a CoinGecko coin call' }, 400);
  if (c.name !== spec.name || c.endTs !== endTs) return json({ error: "The market's name doesn't match this coin call" }, 400);
  spec.caller = c.caller;
  const ok = await kv('SET', `cg:spec:${id}`, JSON.stringify(spec), 'NX');
  if (ok) await kv('SADD', 'cg:pending', id);
  return json({ ok: true, spec: ok ? spec : await getJSON(`cg:spec:${id}`, null) });
}

async function settle(id) {
  const spec = await getJSON(`cg:spec:${id}`, null);
  if (!spec) return { id, status: 'unknown' };
  const done = await getJSON(`cg:receipt:${id}`, null);
  if (done && done.tx) { await kv('SREM', 'cg:pending', id); return { id, status: 'settled', receipt: done }; }
  const now = Math.floor(Date.now() / 1000);
  if (now < spec.endTs + 90) return { id, status: 'open', settlesAt: spec.endTs + 90 };
  if (!(await kv('SET', `cg:lock:${id}`, '1', 'NX', 'EX', 120))) return { id, status: 'busy' };
  try {
    const MC = await sdk();
    const c = await MC.getCall(id, true);
    if (c && c.settled) {
      const r = { ...(done || {}), outcome: c.yesWon ? 'yes' : 'no', tx: (done && done.tx) || 'settled', note: (done && done.note) || 'Settled on-chain.' };
      await setJSON(`cg:receipt:${id}`, r); await kv('SREM', 'cg:pending', id);
      return { id, status: 'settled', receipt: r };
    }
    const p = await priceAt(spec.mint, spec.endTs);
    if (!p) {
      const r = { status: 'waiting', note: "CoinGecko hasn't published a price for the deadline minute yet. Retrying.", checkedAt: now };
      await setJSON(`cg:receipt:${id}`, r);
      return { id, status: 'waiting' };
    }
    const outcome = p.close >= spec.strike ? 'yes' : 'no';
    const kp = await resolverKp();
    const sign = (t) => { if (t && typeof t.partialSign === 'function' && !('version' in t)) t.partialSign(kp); else t.sign([kp]); return t; };
    await MC.connect({ name: 'Mark CoinGecko resolver', provider: { publicKey: kp.publicKey, isConnected: true, connect: async () => ({ publicKey: kp.publicKey }), signTransaction: async (t) => sign(t), signAllTransactions: async (ts) => ts.map(sign) } });
    const v = await MC.vote(id, outcome);
    const receipt = {
      outcome, price: p.close, strike: spec.strike, candleTs: p.candleTs, deadline: spec.endTs,
      source: 'CoinGecko onchain OHLCV (GeckoTerminal), 1-minute candles, Solana',
      rule: 'Close of the last full minute before the deadline, compared with the strike',
      api: `/onchain/networks/solana/tokens/${spec.mint}/ohlcv/minute?aggregate=1&before_timestamp=${spec.endTs}`,
      tx: v.sig || null, url: v.url || null, resolver: kp.publicKey.toBase58(), at: now,
    };
    await setJSON(`cg:receipt:${id}`, receipt);
    await kv('SREM', 'cg:pending', id);
    return { id, status: 'settled', receipt };
  } catch (e) {
    return { id, status: 'error', error: String((e && e.message) || e).slice(0, 200) };
  } finally {
    await kv('DEL', `cg:lock:${id}`).catch(() => {});
  }
}

export async function GET(req) {
  const u = new URL(req.url);
  if (u.searchParams.get('resolver')) { try { return json({ resolver: (await resolverKp()).publicKey.toBase58() }); } catch (e) { return json({ error: e.message }, 503); } }
  if (!kvReady) return json({ error: 'Storage is not configured' }, 503);
  if (u.searchParams.get('sweep')) {
    if (!cgReady()) return json({ error: 'CoinGecko data is not configured' }, 503);
    const ids = ((await kv('SMEMBERS', 'cg:pending')) || []).slice(0, 25);
    const res = [];
    for (const id of ids) res.push(await settle(id));
    return json({ checked: ids.length, results: res });
  }
  const ids = String(u.searchParams.get('ids') || '').split(',').filter((x) => /^\d{1,20}$/.test(x)).slice(0, 60);
  return json({ specs: ids.length ? await specsFor(ids) : {} });
}

export async function POST(req) {
  if (!kvReady) return json({ error: 'Storage is not configured' }, 503);
  if (!cgReady()) return json({ error: 'CoinGecko data is not configured' }, 503);
  let b; try { b = await req.json(); } catch { return json({ error: 'Bad request' }, 400); }
  try {
    if (b.action === 'register') return await register(b);
    if (b.action === 'settle' && /^\d{1,20}$/.test(String(b.id))) return json(await settle(String(b.id)));
    return json({ error: 'Unknown action' }, 400);
  } catch (e) {
    return json({ error: String((e && e.message) || e).slice(0, 200) }, 500);
  }
}
