/**
 * Moderation blocklist for markmywords.xyz.
 *
 *   GET  /api/blocklist  -> { hidden: [{ id, reason, t, by }] }
 *   POST /api/blocklist  body { message, signature, pubkey }
 *        message   = "Mark moderation\n" + JSON.stringify({ action: "hide" | "unhide", id, reason, ts })
 *        signature = base64 ed25519 signature of the UTF-8 message (wallet signMessage)
 *        pubkey    = base58 wallet address; must be listed in ADMIN_PUBKEYS (comma separated)
 *
 * Hiding only removes a market from the website. It never touches funds or the chain.
 * Storage: Upstash Redis key "mod:hidden". Replays: ts within 5 minutes, and each
 * signature is accepted once (recent signatures are remembered).
 */
import { kvReady, getJSON, setJSON, json } from './_kv.js';
import nacl from 'tweetnacl';

const PREFIX = 'Mark moderation\n';
const WINDOW_MS = 5 * 60 * 1000;
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function b58decode(s) {
  let n = 0n;
  for (const c of String(s)) { const i = B58.indexOf(c); if (i < 0) throw new Error('bad base58'); n = n * 58n + BigInt(i); }
  const out = [];
  while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; }
  for (const c of String(s)) { if (c !== '1') break; out.unshift(0); }
  return Uint8Array.from(out);
}

export const admins = (env) => String(env || '').split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);

/** Pure check, exported for tests. Returns { ok, payload } or { ok: false, status, error }. */
export function verifyRequest(body, adminList, now = Date.now()) {
  const { message, signature, pubkey } = body || {};
  if (typeof message !== 'string' || typeof signature !== 'string' || typeof pubkey !== 'string') return { ok: false, status: 400, error: 'Expected { message, signature, pubkey }.' };
  if (!adminList.length) return { ok: false, status: 503, error: 'Moderation is not configured (ADMIN_PUBKEYS is empty).' };
  if (!adminList.includes(pubkey)) return { ok: false, status: 403, error: 'This wallet is not a moderator.' };
  if (!message.startsWith(PREFIX) || message.length > 2000) return { ok: false, status: 400, error: 'Unexpected message format.' };
  let payload;
  try { payload = JSON.parse(message.slice(PREFIX.length)); } catch { return { ok: false, status: 400, error: 'Message is not JSON.' }; }
  if (!['hide', 'unhide'].includes(payload.action)) return { ok: false, status: 400, error: 'action must be hide or unhide.' };
  if (typeof payload.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(payload.id)) return { ok: false, status: 400, error: 'Bad id.' };
  if (typeof payload.ts !== 'number' || Math.abs(now - payload.ts) > WINDOW_MS) return { ok: false, status: 401, error: 'Signature expired: the timestamp must be within 5 minutes.' };
  let sig, pk;
  try { sig = Uint8Array.from(Buffer.from(signature, 'base64')); pk = b58decode(pubkey); } catch { return { ok: false, status: 400, error: 'Bad signature or key encoding.' }; }
  if (sig.length !== 64 || pk.length !== 32) return { ok: false, status: 400, error: 'Bad signature or key length.' };
  if (!nacl.sign.detached.verify(new TextEncoder().encode(message), sig, pk)) return { ok: false, status: 401, error: 'Signature does not match.' };
  return { ok: true, payload: { action: payload.action, id: payload.id, reason: String(payload.reason || '').slice(0, 200) } };
}


export async function GET() {
  if (!kvReady) return json({ hidden: [] });
  return json({ hidden: await getJSON('mod:hidden', []) });
}
export async function OPTIONS() {
  return new Response(null, { status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type' } });
}
export async function POST(req) {
  if (!kvReady) return json({ error: 'Moderation storage is not configured.' }, 503);
  let body;
  try { body = await req.json(); } catch { return json({ error: 'Body must be JSON.' }, 400); }
  const v = verifyRequest(body, admins(process.env.ADMIN_PUBKEYS));
  if (!v.ok) return json({ error: v.error }, v.status);
  const used = await getJSON('mod:used', []);
  if (used.includes(body.signature)) return json({ error: 'This signature was already used.' }, 409);
  await setJSON('mod:used', [body.signature, ...used].slice(0, 500));
  let list = (await getJSON('mod:hidden', [])).filter((x) => x.id !== v.payload.id);
  if (v.payload.action === 'hide') list = [{ id: v.payload.id, reason: v.payload.reason, t: Date.now(), by: body.pubkey }, ...list];
  await setJSON('mod:hidden', list);
  return json({ hidden: list });
}
