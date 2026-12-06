/**
 * Gas drip for devnet testers: POST { wallet } -> sends 0.1 devnet SOL once per wallet (enough to launch a
 * market: launching moves ~0.06 SOL of pool rent).
 * Paid from a dedicated devnet-only wallet (DRIP_SECRET_KEY, JSON array) so testers never need a faucet.
 * Limits: once per wallet (with an atomic lock), 5 wallets per network per day (Upstash Redis), skipped if
 * the wallet already holds >= 0.1 SOL, and off entirely when storage is not connected.
 */
import { kvReady, kv } from './_kv.js';
import nacl from 'tweetnacl';
const LAMPORTS_PER_SOL = 1e9;
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const b58d = (s) => { let n = 0n; for (const c of s) { const i = B58.indexOf(c); if (i < 0) throw new Error('b58'); n = n * 58n + BigInt(i); } const o = []; while (n > 0n) { o.unshift(Number(n & 255n)); n >>= 8n; } for (const c of s) { if (c !== '1') break; o.unshift(0); } return Uint8Array.from(o); };
const RPC = () => process.env.DEVNET_RPC || 'https://api.devnet.solana.com';
const rpc = async (method, params) => { const r = await fetch(RPC(), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }); const j = await r.json(); if (j.error) throw new Error(j.error.message); return j.result; };

const AMOUNT = 0.1 * LAMPORTS_PER_SOL;
const ENOUGH = 0.1 * LAMPORTS_PER_SOL;
const WKEY = (id) => 'w2:' + id;
const json = (s, b) =>  new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } });

export async function POST(req) {
  let id, to;
  try { id = String((await req.json()).wallet); to = b58d(id); if (to.length !== 32) throw 0; } catch { return json(400, { error: 'Invalid wallet address' }); }
  const key = process.env.DRIP_SECRET_KEY;
  if (!key) return json(503, { error: 'Gas drip is not configured' });
  // Without storage there is no way to enforce the limits, so the drip stays off.
  if (!kvReady) return json(503, { error: 'Gas drip is not configured' });
  if (await kv('GET', 'drip:' + WKEY(id))) return json(200, { ok: true, skipped: 'already dripped' });
  const ip = (req.headers.get('x-real-ip') || req.headers.get('x-forwarded-for') || 'unknown').split(',')[0].trim();
  const day = new Date().toISOString().slice(0, 10);
  const ipKey = `drip:ip:${day}:${ip}`;
  if ((await rpc('getBalance', [id, { commitment: 'confirmed' }])).value >= ENOUGH) {
    // Not recorded: the wallet can still claim its one top-up later, once it runs low.
    return json(200, { ok: true, skipped: 'wallet already has gas' });
  }
  // Atomic: one in-flight drip per wallet, and the per-network counter is counted before sending.
  if (!(await kv('SET', 'drip:lock:' + id, '1', 'NX', 'EX', 60))) return json(429, { error: 'A drip for this wallet is already on its way' });
  const used = Number(await kv('INCR', ipKey));
  if (used === 1) await kv('EXPIRE', ipKey, 172800);
  if (used > 5) { await kv('DEL', 'drip:lock:' + id); return json(429, { error: 'Daily limit reached for this network' }); }
  const sk = Uint8Array.from(JSON.parse(key)); const from = sk.slice(32);
  try {
    const bh = b58d((await rpc('getLatestBlockhash', [{ commitment: 'confirmed' }])).value.blockhash);
    const data = new Uint8Array(12); const dv = new DataView(data.buffer); dv.setUint32(0, 2, true); dv.setBigUint64(4, BigInt(AMOUNT), true);
    const msg = Uint8Array.from([1, 0, 1, 3, ...from, ...to, ...new Uint8Array(32), ...bh, 1, 2, 2, 0, 1, 12, ...data]);
    const sigB = nacl.sign.detached(msg, sk);
    const wire = Uint8Array.from([1, ...sigB, ...msg]);
    const sig = await rpc('sendTransaction', [Buffer.from(wire).toString('base64'), { encoding: 'base64', preflightCommitment: 'confirmed' }]);
    for (let i = 0; i < 20; i++) { const st = (await rpc('getSignatureStatuses', [[sig]])).value[0]; if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) break; await new Promise((r) => setTimeout(r, 700)); }
    await kv('SET', 'drip:' + WKEY(id), sig);
    return json(200, { ok: true, sol: AMOUNT / LAMPORTS_PER_SOL, signature: sig });
  } catch (e) { await kv('DEL', 'drip:lock:' + id).catch(() => {}); return json(502, { error: 'Drip failed, try again shortly' }); }
}
