/**
 * Starter drip for devnet testers: POST { wallet } -> up to 0.1 devnet SOL (gas) and 50 test USDC, once each
 * per wallet, so a tester can trade without any outside faucet.
 * Paid from a dedicated devnet-only wallet (DRIP_SECRET_KEY, JSON array).
 * Limits: SOL and USDC each once per wallet, an atomic per-wallet lock, 5 wallets per network per day
 * (Upstash Redis); SOL is skipped when the wallet already holds >= 0.1 SOL, USDC when it holds >= 10.
 * Off entirely when storage is not connected.
 */
import { kvReady, kv } from './_kv.js';
import nacl from 'tweetnacl';
import { ed25519 } from '@noble/curves/ed25519';
import { sha256 } from '@noble/hashes/sha256';

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const b58d = (s) => { let n = 0n; for (const c of s) { const i = B58.indexOf(c); if (i < 0) throw new Error('b58'); n = n * 58n + BigInt(i); } const o = []; while (n > 0n) { o.unshift(Number(n & 255n)); n >>= 8n; } for (const c of s) { if (c !== '1') break; o.unshift(0); } return Uint8Array.from(o); };
const b58e = (b) => { let n = 0n; for (const x of b) n = n * 256n + BigInt(x); let s = ''; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; } for (const x of b) { if (x !== 0) break; s = '1' + s; } return s; };
const RPC = () => process.env.DEVNET_RPC || 'https://api.devnet.solana.com';
const rpc = async (method, params) => { const r = await fetch(RPC(), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }); const j = await r.json(); if (j.error) throw new Error(j.error.message); return j.result; };

const SOL_AMOUNT = 100_000_000n; // 0.1 SOL
const SOL_ENOUGH = 100_000_000;
const USDC_AMOUNT = 50_000_000n; // 50 test USDC (6 decimals)
const USDC_ENOUGH = 10;
const DECIMALS = 6;
const MINT = b58d('3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ');
const SYSTEM = new Uint8Array(32);
const TOKEN = b58d('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const ATA_PROGRAM = b58d('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const json = (s, b) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } });

const onCurve = (b) => { try { ed25519.ExtendedPoint.fromHex(b); return true; } catch { return false; } };
/** Associated token account address (find_program_address over [owner, token program, mint]). */
export function ata(owner, mint = MINT) {
  const enc = new TextEncoder().encode('ProgramDerivedAddress');
  for (let bump = 255; bump >= 0; bump--) {
    const h = sha256(Uint8Array.from([...owner, ...TOKEN, ...mint, bump, ...ATA_PROGRAM, ...enc]));
    if (!onCurve(h)) return h;
  }
  throw new Error('no ata');
}

/** Legacy message with one signer (the payer) from a list of instructions. */
function compile(payer, bh, ixs) {
  const keys = [{ k: payer, s: true, w: true }];
  const add = (k, w) => { const h = b58e(k); const e = keys.find((x) => b58e(x.k) === h); if (e) { e.w = e.w || w; return; } keys.push({ k, s: false, w }); };
  for (const ix of ixs) { for (const a of ix.accounts) add(a.k, a.w); add(ix.program, false); }
  const signer = keys.filter((x) => x.s), wr = keys.filter((x) => !x.s && x.w), ro = keys.filter((x) => !x.s && !x.w);
  const order = [...signer, ...wr, ...ro];
  const idx = (k) => order.findIndex((x) => b58e(x.k) === b58e(k));
  const out = [signer.length, 0, ro.length, order.length, ...order.flatMap((x) => [...x.k]), ...bh, ixs.length];
  for (const ix of ixs) out.push(idx(ix.program), ix.accounts.length, ...ix.accounts.map((a) => idx(a.k)), ix.data.length, ...ix.data);
  return Uint8Array.from(out);
}
const u64 = (v) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(v), true); return [...b]; };

export async function POST(req) {
  let id, to;
  try { id = String((await req.json()).wallet); to = b58d(id); if (to.length !== 32) throw 0; } catch { return json(400, { error: 'Invalid wallet address' }); }
  const key = process.env.DRIP_SECRET_KEY;
  if (!key) return json(503, { error: 'Drip is not configured' });
  // Without storage there is no way to enforce the limits, so the drip stays off.
  if (!kvReady) return json(503, { error: 'Drip is not configured' });

  const [solDone, usdDone] = await Promise.all([kv('GET', 'drip:w2:' + id), kv('GET', 'drip:u1:' + id)]);
  const bal = (await rpc('getBalance', [id, { commitment: 'confirmed' }])).value;
  const toAta = ata(to);
  let held = 0;
  try { const t = await rpc('getTokenAccountBalance', [b58e(toAta), { commitment: 'confirmed' }]); held = Number(t.value.uiAmount || 0); } catch { held = 0; }
  const giveSol = !solDone && bal < SOL_ENOUGH;
  const giveUsd = !usdDone && held < USDC_ENOUGH;
  if (!giveSol && !giveUsd) return json(200, { ok: true, skipped: solDone || usdDone ? 'already dripped' : 'wallet already has gas and USDC' });

  const ip = (req.headers.get('x-real-ip') || req.headers.get('x-forwarded-for') || 'unknown').split(',')[0].trim();
  const ipKey = `drip:ip:${new Date().toISOString().slice(0, 10)}:${ip}`;
  // Atomic: one in-flight drip per wallet; the per-network counter counts a wallet only on its first drip.
  if (!(await kv('SET', 'drip:lock:' + id, '1', 'NX', 'EX', 60))) return json(429, { error: 'A drip for this wallet is already on its way' });
  if (!solDone && !usdDone) {
    const used = Number(await kv('INCR', ipKey));
    if (used === 1) await kv('EXPIRE', ipKey, 172800);
    if (used > 5) { await kv('DEL', 'drip:lock:' + id); return json(429, { error: 'Daily limit reached for this network' }); }
  }
  const sk = Uint8Array.from(JSON.parse(key)); const from = sk.slice(32);
  try {
    const ixs = [];
    if (giveSol) ixs.push({ program: SYSTEM, accounts: [{ k: from, w: true }, { k: to, w: true }], data: [2, 0, 0, 0, ...u64(SOL_AMOUNT)] });
    if (giveUsd) {
      ixs.push({ program: ATA_PROGRAM, accounts: [{ k: from, w: true }, { k: toAta, w: true }, { k: to, w: false }, { k: MINT, w: false }, { k: SYSTEM, w: false }, { k: TOKEN, w: false }], data: [1] });
      ixs.push({ program: TOKEN, accounts: [{ k: ata(from), w: true }, { k: MINT, w: false }, { k: toAta, w: true }, { k: from, w: false }], data: [12, ...u64(USDC_AMOUNT), DECIMALS] });
    }
    const bh = b58d((await rpc('getLatestBlockhash', [{ commitment: 'confirmed' }])).value.blockhash);
    const msg = compile(from, bh, ixs);
    const wire = Uint8Array.from([1, ...nacl.sign.detached(msg, sk), ...msg]);
    const sig = await rpc('sendTransaction', [Buffer.from(wire).toString('base64'), { encoding: 'base64', preflightCommitment: 'confirmed' }]);
    let ok = false;
    for (let i = 0; i < 25; i++) { const st = (await rpc('getSignatureStatuses', [[sig]])).value[0]; if (st && st.err) break; if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) { ok = true; break; } await new Promise((r) => setTimeout(r, 700)); }
    if (!ok) throw new Error('not confirmed');
    if (giveSol) await kv('SET', 'drip:w2:' + id, sig);
    if (giveUsd) await kv('SET', 'drip:u1:' + id, sig);
    await kv('DEL', 'drip:lock:' + id);
    return json(200, { ok: true, sol: giveSol ? 0.1 : 0, usdc: giveUsd ? 50 : 0, signature: sig });
  } catch (e) { await kv('DEL', 'drip:lock:' + id).catch(() => {}); return json(502, { error: 'Drip failed, try again shortly' }); }
}
