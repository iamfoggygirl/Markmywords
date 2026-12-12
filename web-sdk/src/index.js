/**
 * Mark devnet client for the browser: window.MarkChain.
 *
 * Builds every Mark / pm-AMM instruction by hand (Borsh + Anchor discriminators), so the bundle only
 * carries @solana/web3.js. Signs with the connected wallet (legacy injected providers or Wallet
 * Standard), confirms on devnet and returns explorer links.
 *
 * Accounts and instruction layouts mirror sdk/src/calls.ts and scripts/devnet-demo.ts.
 */
import { Buffer } from 'buffer';
import {
  ComputeBudgetProgram, Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram,
  SYSVAR_RENT_PUBKEY, TransactionInstruction, TransactionMessage, VersionedTransaction,
} from '@solana/web3.js';
import ERRS from './errors.gen.json';
import { ed25519 } from '@noble/curves/ed25519';

if (typeof globalThis.Buffer === 'undefined') globalThis.Buffer = Buffer;

// ------------------------------------------------------------------ constants
const RPC_MAIN = (typeof location !== 'undefined' && /^https?:$/.test(location.protocol)) ? location.origin + '/api/rpc' : 'https://api.devnet.solana.com', RPC_PUBLIC = 'https://api.devnet.solana.com';
let RPC = RPC_MAIN, rpcDown = false;
// Our /api/rpc proxy (Helius, key on the server) first; on an auth, server or network error every later request goes to the public devnet RPC.
const rpcFetch = (url, init) => {
  if (rpcDown) return fetch(RPC_PUBLIC, init);
  return fetch(RPC_MAIN, init).then((r) => {
    if (r.status === 401 || r.status === 403 || r.status >= 500) { rpcDown = true; RPC = RPC_PUBLIC; return fetch(RPC_PUBLIC, init); }
    return r;
  }, () => { rpcDown = true; RPC = RPC_PUBLIC; return fetch(RPC_PUBLIC, init); });
};
const CLUSTER = 'devnet';
const MARK = new PublicKey('5JWBKkb4MbkF1TQSMrDWHM5qmUwCT1oZkoFCq2wBfrVt');
const PM_AMM = new PublicKey('GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y');
const MUSDC = new PublicKey('3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ');
const METAPLEX = new PublicKey('metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s');
const PM_AMM_DAO = new PublicKey('4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph');
const TOKEN = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const ATA_PROGRAM = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const PYTH_RECEIVER = new PublicKey('rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ');
const WORMHOLE = new PublicKey('HDwcJBJXjL9FpJ7UBsYBtaDjsBUhuLCUYoz3zr8SWWaQ'); // core bridge used by the Pyth receiver
const FAUCET = 'https://pm-amm-devnet.vercel.app/api/faucet';
const SOL_FAUCET = 'https://faucet.solana.com';
// Pyth Hermes needs an API key since Aug 2026: the site's own /hermes proxy adds it server-side.
// Outside a browser (scripts) there is no proxy, so the public hosts are tried as before.
const HERMES = [...(typeof location !== 'undefined' && /^https?:/.test(location.protocol) ? [location.origin + '/hermes'] : []), 'https://hermes.pyth.network', 'https://hermes-beta.pyth.network'];
const FEEDS = {
  'SOL/USD': 'ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d',
  'BTC/USD': 'e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43',
  'ETH/USD': 'ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace',
};
const FEED_NAME = Object.fromEntries(Object.entries(FEEDS).map(([k, v]) => [v, k]));
const DECIMALS = 6;
const SWAP_CU = 1_200_000; // measured on devnet: pm-AMM swaps use 540k-760k CU
const LAUNCH_CU = 1_400_000; // launch + first deposit: 0.73M-0.91M CU measured, more at skewed starting odds
const MIN_OPEN_SECS = 301;
const GRACE_SECS = 7 * 24 * 3600;
const FUND_LAMPORTS = 60_000_000; // rent for the pm-AMM accounts, moved into the call's auth PDA
const CALL_DISC = [62, 231, 169, 58, 154, 150, 83, 196];
const MARKET_DISC = [219, 190, 213, 55, 0, 227, 198, 154];
const IX = {
  launch_call: [49, 219, 177, 53, 70, 4, 82, 80],
  settle_call: [58, 230, 6, 58, 104, 245, 154, 227],
  judge_call: [22, 107, 54, 103, 47, 13, 5, 8],
  expire_call: [230, 51, 161, 195, 205, 91, 242, 129],
  claim_call_fees: [239, 57, 213, 16, 233, 227, 148, 28],
  swap: [248, 198, 158, 145, 225, 117, 135, 200],
  deposit_liquidity: [245, 99, 59, 25, 151, 71, 233, 249],
  claim_winnings: [161, 215, 24, 59, 14, 236, 242, 221],
  withdraw_liquidity: [149, 158, 33, 185, 47, 243, 253, 31],
  claim_lp_residuals: [245, 137, 197, 230, 204, 93, 183, 28],
  // Wormhole core bridge + Pyth receiver (sha256("global:<name>")[..8], checked against devnet txs)
  init_encoded_vaa: [209, 193, 173, 25, 91, 202, 181, 218],
  write_encoded_vaa: [199, 208, 110, 177, 150, 76, 118, 42],
  verify_encoded_vaa_v1: [103, 56, 177, 229, 240, 103, 68, 73],
  close_encoded_vaa: [48, 221, 174, 198, 231, 7, 152, 38],
  post_update: [133, 95, 207, 175, 11, 79, 118, 44],
  reclaim_rent: [218, 200, 19, 197, 227, 89, 192, 22],
};
const SWAP_DIR = { usdcToYes: 0, usdcToNo: 1, yesToUsdc: 2, noToUsdc: 3 };
const VOTE = { no: 0, yes: 1, void: 2 }; // Borsh variant index of mark::Vote
const VAA_HEADER = 46; // EncodedVaa: disc 8 | status 1 | write_authority 32 | version 1 | vec len 4

const conn = new Connection(RPC_MAIN, { commitment: 'confirmed', disableRetryOnRateLimit: true, fetch: rpcFetch });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const txUrl = (sig) => `https://explorer.solana.com/tx/${sig}?cluster=${CLUSTER}`;
const addrUrl = (a) => `https://explorer.solana.com/address/${a}?cluster=${CLUSTER}`;

// ------------------------------------------------------------------ encoding helpers
class W {
  constructor() { this.b = []; }
  raw(a) { for (const x of a) this.b.push(x); return this; }
  u8(n) { this.b.push(n & 255); return this; }
  bool(v) { return this.u8(v ? 1 : 0); }
  u16(n) { const x = Buffer.alloc(2); x.writeUInt16LE(n); return this.raw(x); }
  u32(n) { const x = Buffer.alloc(4); x.writeUInt32LE(n); return this.raw(x); }
  i32(n) { const x = Buffer.alloc(4); x.writeInt32LE(n); return this.raw(x); }
  u64(n) { const x = Buffer.alloc(8); x.writeBigUInt64LE(BigInt(n)); return this.raw(x); }
  i64(n) { const x = Buffer.alloc(8); x.writeBigInt64LE(BigInt(n)); return this.raw(x); }
  str(s) { const e = Buffer.from(s, 'utf8'); return this.u32(e.length).raw(e); }
  bytes(u) { return this.u32(u.length).raw(u); }
  pk(p) { return this.raw(new PublicKey(p).toBytes()); }
  done() { return Buffer.from(this.b); }
}
const le64 = (n) => { const x = Buffer.alloc(8); x.writeBigUInt64LE(BigInt(n)); return x; };
const pda = (seeds, prog) => PublicKey.findProgramAddressSync(seeds, prog)[0];
const ata = (owner, mint = MUSDC) => pda([new PublicKey(owner).toBuffer(), TOKEN.toBuffer(), new PublicKey(mint).toBuffer()], ATA_PROGRAM);
const acc = (pubkey, isWritable = false, isSigner = false) => ({ pubkey: new PublicKey(pubkey), isWritable, isSigner });
const ix = (programId, keys, data) => new TransactionInstruction({ programId, keys, data });
const units = (usdc) => BigInt(Math.round(Number(usdc) * 10 ** DECIMALS));
const fromUnits = (n) => Number(n) / 10 ** DECIMALS;

/** Truncate to at most `max` UTF-8 bytes without splitting a character. */
function clip(s, max = 64) {
  s = String(s || '').trim();
  if (Buffer.byteLength(s) <= max) return s;
  let out = '';
  for (const ch of s) { if (Buffer.byteLength(out + ch + '…') > max) break; out += ch; }
  return out + '…';
}

const keysCache = new Map();
function keys(marketId) {
  const id = BigInt(marketId);
  const k0 = keysCache.get(id); if (k0) return k0;
  const market = pda([Buffer.from('market'), le64(id)], PM_AMM);
  const yes = pda([Buffer.from('yes_mint'), market.toBuffer()], PM_AMM);
  const no = pda([Buffer.from('no_mint'), market.toBuffer()], PM_AMM);
  const k = {
    marketId: id, market, yes, no,
    call: pda([Buffer.from('call'), le64(id)], MARK),
    auth: pda([Buffer.from('auth'), le64(id)], MARK),
    vault: pda([Buffer.from('vault'), market.toBuffer()], PM_AMM),
    yesMeta: pda([Buffer.from('metadata'), METAPLEX.toBuffer(), yes.toBuffer()], METAPLEX),
    noMeta: pda([Buffer.from('metadata'), METAPLEX.toBuffer(), no.toBuffer()], METAPLEX),
  };
  keysCache.set(id, k);
  return k;
}
const TREASURY = pda([Buffer.from('treasury')], MARK);

// ------------------------------------------------------------------ instructions
function ataIdem(payer, owner, mint) {
  return ix(ATA_PROGRAM, [acc(payer, true, true), acc(ata(owner, mint), true), acc(owner), acc(mint), acc(SystemProgram.programId), acc(TOKEN)], Buffer.from([1]));
}

function ixLaunch(caller, a) {
  const k = keys(a.marketId);
  const w = new W().raw(IX.launch_call).u64(a.marketId).i64(a.endTs).str(a.name).u16(a.initialPriceBps);
  if (a.rule.price) {
    const r = a.rule.price;
    w.u8(0).raw(Buffer.from(r.feedId, 'hex')).i64(r.strike).i32(r.strikeExpo).bool(r.above);
  } else if (a.rule.judges) {
    const js = a.rule.judges.map((j) => new PublicKey(j));
    if (js.length < 1 || js.length > 3) throw friendly('bad_input', 'A call needs 1 to 3 judges.');
    w.u8(2);
    for (let i = 0; i < 3; i++) w.pk(js[i] || PublicKey.default);
    w.u8(js.length).u8(Math.floor(js.length / 2) + 1);
  } else throw new Error('unknown rule');
  if (a.defaultYes == null) w.u8(0); else w.u8(1).bool(a.defaultYes);
  w.u64(a.fundLamports ?? FUND_LAMPORTS);
  return ix(MARK, [
    acc(caller, true, true), acc(k.call, true), acc(k.auth, true), acc(k.market, true), acc(MUSDC), acc(k.yes, true), acc(k.no, true),
    acc(k.vault, true), acc(k.yesMeta, true), acc(k.noMeta, true), acc(METAPLEX), acc(PM_AMM), acc(SystemProgram.programId), acc(TOKEN),
    acc(SYSVAR_RENT_PUBKEY), acc(MARK), // launchpad_curve: absent optional account = program id
  ], w.done());
}

function ixDeposit(lp, marketId, amount) {
  const k = keys(marketId);
  const lpPos = pda([Buffer.from('lp'), k.market.toBuffer(), new PublicKey(lp).toBuffer()], PM_AMM);
  return ix(PM_AMM, [acc(lp, true, true), acc(k.market, true), acc(MUSDC), acc(k.vault, true), acc(ata(lp), true), acc(lpPos, true), acc(SystemProgram.programId), acc(TOKEN)],
    new W().raw(IX.deposit_liquidity).u64(amount).done());
}

function ixsSwap(user, marketId, dir, amountIn, minOut) {
  const k = keys(marketId);
  return [
    ataIdem(user, user, MUSDC),
    ataIdem(user, user, k.yes), ataIdem(user, user, k.no), ataIdem(user, PM_AMM_DAO, MUSDC), ataIdem(user, k.auth, MUSDC),
    ix(PM_AMM, [
      acc(user, true, true), acc(k.market, true), acc(MUSDC), acc(k.yes, true), acc(k.no, true), acc(k.vault, true),
      acc(ata(user), true), acc(ata(user, k.yes), true), acc(ata(user, k.no), true), acc(ata(PM_AMM_DAO), true), acc(ata(k.auth), true), acc(TOKEN),
    ], new W().raw(IX.swap).u8(SWAP_DIR[dir]).u64(amountIn).u64(minOut).done()),
  ];
}

const ixSettle = (cranker, marketId, oracle) => { const k = keys(marketId); return ix(MARK, [acc(cranker, false, true), acc(k.call, true), acc(k.auth), acc(k.market, true), acc(oracle || k.call), acc(PM_AMM)], Buffer.from(IX.settle_call)); };
const ixJudge = (judge, marketId, v) => { const k = keys(marketId); return ix(MARK, [acc(judge, false, true), acc(k.call, true), acc(k.auth), acc(k.market, true), acc(PM_AMM)], new W().raw(IX.judge_call).u8(VOTE[v]).done()); };
const ixExpire = (cranker, marketId) => { const k = keys(marketId); return ix(MARK, [acc(cranker, false, true), acc(k.call, true), acc(k.auth), acc(k.market, true), acc(PM_AMM)], Buffer.from(IX.expire_call)); };
function ixClaimWinnings(user, marketId, amount) {
  const k = keys(marketId);
  return ix(PM_AMM, [acc(user, true, true), acc(k.market), acc(MUSDC), acc(k.yes, true), acc(k.no, true), acc(k.vault, true), acc(ata(user, k.yes), true), acc(ata(user, k.no), true), acc(ata(user), true), acc(TOKEN)],
    new W().raw(IX.claim_winnings).u64(amount).done());
}
function ixsClaimFees(caller, marketId) {
  const k = keys(marketId);
  return [
    ataIdem(caller, caller, MUSDC), ataIdem(caller, TREASURY, MUSDC),
    ix(MARK, [acc(caller, false, true), acc(k.call), acc(k.auth), acc(ata(k.auth), true), acc(ata(caller), true), acc(TREASURY), acc(ata(TREASURY), true), acc(TOKEN)], Buffer.from(IX.claim_call_fees)),
  ];
}

// ------------------------------------------------------------------ decoding
class R {
  constructor(u, o = 8) { this.u = u; this.v = new DataView(u.buffer, u.byteOffset, u.byteLength); this.o = o; }
  need(n) { if (this.o + n > this.u.length) throw new Error('short'); const o = this.o; this.o += n; return o; }
  u8() { return this.u[this.need(1)]; }
  bool() { return this.u8() === 1; }
  u16() { return this.v.getUint16(this.need(2), true); }
  i32() { return this.v.getInt32(this.need(4), true); }
  u64() { return this.v.getBigUint64(this.need(8), true); }
  i64() { return this.v.getBigInt64(this.need(8), true); }
  u128() { const lo = this.u64(), hi = this.u64(); return (hi << 64n) | lo; }
  bytes(n) { const o = this.need(n); return this.u.subarray(o, o + n); }
  pk() { return new PublicKey(this.bytes(32)).toBase58(); }
}
const same = (u, d) => d.every((x, i) => u[i] === x);
const hex = (u) => Buffer.from(u).toString('hex');

function decodeCall(u) {
  if (!same(u, CALL_DISC)) throw new Error('not a Call');
  const r = new R(u), c = {};
  c.caller = r.pk(); c.pmMarket = r.pk(); c.collateral = r.pk();
  c.marketId = r.u64().toString(); c.endTs = Number(r.i64());
  const tag = r.u8();
  if (tag === 0) { const feed = hex(r.bytes(32)); c.rule = { kind: 'price', feed, feedName: FEED_NAME[feed] || null, strike: Number(r.i64()), strikeExpo: r.i32(), above: r.bool() }; c.rule.strikeUsd = c.rule.strike * 10 ** c.rule.strikeExpo; }
  else if (tag === 1) c.rule = { kind: 'launchpad', pumpMint: r.pk() };
  else if (tag === 2) { const j = [r.pk(), r.pk(), r.pk()]; const count = r.u8(); c.rule = { kind: 'judge', judges: j.slice(0, count), count, threshold: r.u8() }; }
  else throw new Error('rule ' + tag);
  c.defaultYes = r.bool(); c.graduatedAt = Number(r.i64());
  c.votes = [r.u8(), r.u8(), r.u8()].map((v) => ['none', 'no', 'yes', 'void'][v] || 'none');
  c.settled = r.bool(); c.yesWon = r.bool(); c.expired = r.bool();
  return c;
}

const FX = 2 ** 48;
function decodeMarket(u) {
  if (!same(u, MARKET_DISC)) throw new Error('not a Market');
  const r = new R(u), m = {};
  m.authority = r.pk(); m.marketId = r.u64().toString(); m.collateral = r.pk(); m.yesMint = r.pk(); m.noMint = r.pk(); m.vault = r.pk();
  m.startTs = Number(r.i64()); m.endTs = Number(r.i64());
  m.lZero = Number(r.u128()) / FX; m.reserveYes = Number(r.u128()) / FX; m.reserveNo = Number(r.u128()) / FX;
  m.lastAccrualTs = Number(r.i64());
  r.u128(); r.u128(); r.u64(); r.u64(); r.u128();
  m.resolved = r.bool(); m.winningSide = r.u8(); r.u8();
  const name = r.bytes(64), end = name.indexOf(0);
  m.name = new TextDecoder().decode(end < 0 ? name : name.subarray(0, end));
  m.initialPriceBps = r.u16();
  return m;
}
function Phi(z) {
  const x = Math.abs(z) / Math.SQRT2, t = 1 / (1 + 0.3275911 * x);
  const e = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return 0.5 * (1 + (z >= 0 ? e : -e));
}
/** pm-AMM YES price: P = Phi((y - x) / (L0 * sqrt(T - t))) at the last accrual. */
function yesPrice(m) {
  if (m.resolved) return m.winningSide === 1 ? 1 : 0;
  if (!(m.lZero > 0)) return (m.initialPriceBps || 5000) / 10000;
  const rem = m.endTs - m.lastAccrualTs;
  if (rem <= 0) return null;
  return Phi((m.reserveNo - m.reserveYes) / (m.lZero * Math.sqrt(rem)));
}
const tokenAmount = (data) => (data && data.length >= 72 ? new DataView(data.buffer, data.byteOffset + 64, 8).getBigUint64(0, true) : 0n);

// ------------------------------------------------------------------ errors
function friendly(code, message, extra) { const e = new Error(message); e.code = code; Object.assign(e, extra || {}); return e; }
const MARK_TEXT = {
  TooSoon: "The deadline hasn't passed yet. Judges can vote once it does.",
  NotJudge: "This wallet isn't one of the judges named on this call.",
  AlreadyVoted: 'This wallet already voted on this call.',
  SettleWindowClosed: 'The 7-day settlement window has closed. Anyone can now expire the call to its default.',
  GraceNotOver: "The 7-day grace period isn't over, so the call can't expire yet.",
  BadTimes: 'The deadline must be at least 5 minutes from now.',
  BadText: 'The call needs a name of 1 to 64 characters.',
  BadParams: "Those settings aren't allowed (judges must be distinct and can't include you).",
  NotFirstPrice: "That Pyth price isn't the first one at the deadline.",
  PriceTooEarly: 'That Pyth price was published before the deadline.',
  PriceTooUncertain: "Pyth's confidence band was too wide to settle on.",
  UnverifiedPrice: "The Pyth price wasn't fully verified.",
  WrongFeed: 'That Pyth price is for a different asset.',
  DeadlinePassed: 'Trading on this call has closed.',
  NotSettled: "This call hasn't settled yet.",
  NothingToClaim: 'There are no fees to claim on this call yet.',
  NotCreator: 'Only the wallet that made this call can claim its fees.',
  BadCollateral: 'This call uses a different test token.',
};
function errorFromLogs(logs, fallback) {
  logs = logs || [];
  const joined = logs.join('\n');
  if (/insufficient lamports|Attempt to debit an account but found no record of a prior credit|insufficient funds for rent/i.test(joined + ' ' + fallback))
    return friendly('no_sol', `Your wallet needs a little devnet SOL for fees. Get some free at ${SOL_FAUCET}, then try again.`, { help: SOL_FAUCET, logs });
  if (/exceeded CUs meter|ComputationalBudgetExceeded/i.test(joined + ' ' + fallback)) return friendly('program', 'The transaction ran out of compute on Solana. Try again; if it keeps failing, try a smaller amount.', { logs });
  let m; const re = /Program (\w+) failed: custom program error: 0x([0-9a-f]+)/gi; let last = null;
  while ((m = re.exec(joined))) last = m;
  const an = /Error Code: (\w+)\. Error Number: (\d+)\. Error Message: ([^\n]+)/.exec(joined);
  if (last || an) {
    const prog = last ? last[1] : '', code = last ? parseInt(last[2], 16) : Number(an[2]);
    if (prog === TOKEN.toBase58() && code === 1) return friendly('no_usdc', 'Not enough test USDC (or coins) in your wallet for that. Tap "Get test USDC" and try again.', { logs });
    if (prog === SystemProgram.programId.toBase58() && code === 1) return friendly('no_sol', `Your wallet needs a little devnet SOL for fees. Get some free at ${SOL_FAUCET}.`, { help: SOL_FAUCET, logs });
    const table = prog === PM_AMM.toBase58() ? ERRS.pm : ERRS.mark;
    const e = an ? [an[1], an[3]] : table[code];
    if (e) return friendly('program', MARK_TEXT[e[0]] || `${e[1] || e[0]}.`.replace(/\.\.$/, '.'), { program: e[0], logs });
  }
  return null;
}
function normalizeError(e) {
  if (!e) return friendly('unknown', 'Something went wrong.');
  if (e.code && typeof e.code === 'string' && e.message && e.friendly !== false && ['rejected', 'no_sol', 'no_usdc', 'program', 'rate_limited', 'expired', 'network', 'bad_input', 'no_wallet', 'not_found', 'oracle'].includes(e.code)) return e;
  const msg = String((e && (e.message || e)) || '');
  if (e.code === 4001 || /reject|denied|declin|cancel|user closed|aborted by user/i.test(msg)) return friendly('rejected', 'You declined in your wallet. Nothing was sent.');
  const fromLogs = errorFromLogs(e.logs || e.transactionLogs || (e.transactionMessage ? [e.transactionMessage] : null), msg);
  if (fromLogs) return fromLogs;
  if (/429|Too Many Requests|rate limit/i.test(msg)) return friendly('rate_limited', 'Solana devnet is busy (rate limited). Wait a few seconds and try again.');
  if (/block height exceeded|blockhash not found|expired/i.test(msg)) return friendly('expired', 'The transaction expired before it landed. Nothing was charged. Try again.');
  if (/failed to fetch|network|ECONN|timed? ?out/i.test(msg)) return friendly('network', "Couldn't reach Solana devnet. Check your connection and try again.");
  if (/insufficient lamports|prior credit/i.test(msg)) return friendly('no_sol', `Your wallet needs a little devnet SOL for fees. Get some free at ${SOL_FAUCET}.`, { help: SOL_FAUCET });
  return friendly('unknown', msg.length > 220 ? msg.slice(0, 220) + '…' : msg || 'Something went wrong.');
}

/** Retry an RPC read on rate limits and transient network errors. */
async function retry(fn, tries = 5) {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) {
      const m = String((e && e.message) || e);
      if (i >= tries - 1 || !/429|Too Many|fetch|network|ECONN|timed? ?out|503|502/i.test(m)) throw e;
      await sleep(500 * 2 ** i + Math.random() * 300);
    }
  }
}

// ------------------------------------------------------------------ wallet
let W8 = null; // { pk: PublicKey, name, signAll(txs) -> txs, signOne(tx) -> tx, sendStd?, signMessage? }

function stdAccount(wallet) { return (wallet.accounts || []).find((a) => !a.chains || a.chains.some((c) => String(c).startsWith('solana:'))) || wallet.accounts[0]; }

/**
 * Connect a wallet. Accepts a legacy injected provider (window.solflare, window.phantom.solana,
 * window.backpack), a Wallet Standard wallet, or { provider } / { standard } wrappers.
 */
async function connect(w) {
  if (!w) throw friendly('no_wallet', 'No wallet to connect.');
  const std = w.standard || (w.features ? w : null);
  const prov = std ? null : (w.provider || w);
  if (std) {
    let account = w.account || (std.accounts && std.accounts.length ? stdAccount(std) : null);
    if (!account) {
      const c = std.features['standard:connect'];
      const r = c ? await c.connect() : null;
      account = (r && r.accounts && r.accounts[0]) || stdAccount(std);
    }
    if (!account) throw friendly('no_wallet', 'The wallet returned no account.');
    const chain = account.chains && account.chains.includes('solana:devnet') ? 'solana:devnet' : 'solana:devnet';
    const st = std.features['solana:signTransaction'];
    const ss = std.features['solana:signAndSendTransaction'];
    const sm = std.features['solana:signMessage'];
    W8 = {
      pk: new PublicKey(account.address), name: std.name, kind: 'standard',
      signAll: st ? async (txs) => {
        const out = await st.signTransaction(...txs.map((t) => ({ account, chain, transaction: t.serialize() })));
        return out.map((o) => VersionedTransaction.deserialize(o.signedTransaction));
      } : null,
      sendStd: ss ? async (t) => {
        const [o] = await ss.signAndSendTransaction({ account, chain, transaction: t.serialize(), options: { commitment: 'confirmed' } });
        return bs58enc(o.signature);
      } : null,
      signMessage: sm ? async (bytes) => { const [o] = await sm.signMessage({ account, message: bytes }); return o.signature; } : null,
    };
  } else {
    let pk = prov.publicKey;
    if (!pk || (prov.isConnected === false)) { const r = await prov.connect(); pk = (r && r.publicKey) || prov.publicKey; }
    if (!pk) throw friendly('no_wallet', 'The wallet returned no account.');
    W8 = {
      pk: new PublicKey(pk.toString()), name: w.name || (prov.isPhantom ? 'Phantom' : prov.isSolflare ? 'Solflare' : prov.isBackpack ? 'Backpack' : 'Wallet'), kind: 'injected',
      signAll: prov.signAllTransactions ? (txs) => prov.signAllTransactions(txs) : prov.signTransaction ? async (txs) => { const o = []; for (const t of txs) o.push(await prov.signTransaction(t)); return o; } : null,
      sendStd: prov.signAndSendTransaction ? async (t) => { const r = await prov.signAndSendTransaction(t); return r.signature || r; } : null,
      signMessage: prov.signMessage ? async (bytes) => { const r = await prov.signMessage(bytes, 'utf8'); return r.signature || r; } : null,
    };
  }
  if (!PublicKey.isOnCurve(W8.pk.toBytes())) { W8 = null; throw friendly('no_wallet', "This wallet's address isn't a signing key, so it can't sign devnet transactions."); }
  return { address: W8.pk.toBase58(), name: W8.name };
}
const disconnect = () => { W8 = null; };
const need = () => { if (!W8) throw friendly('no_wallet', 'Connect a wallet first.'); return W8.pk; };
function bs58enc(u) { // tiny base58 for signatures returned as bytes
  if (typeof u === 'string') return u;
  const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let n = 0n; for (const b of u) n = n * 256n + BigInt(b);
  let s = ''; while (n > 0n) { s = A[Number(n % 58n)] + s; n /= 58n; }
  for (const b of u) { if (b !== 0) break; s = '1' + s; }
  return s;
}

// ------------------------------------------------------------------ transactions
async function buildTx(payer, ixs, cu, bh) {
  const all = [ComputeBudgetProgram.setComputeUnitLimit({ units: cu || 400_000 }), ...ixs];
  const msg = new TransactionMessage({ payerKey: payer, recentBlockhash: bh.blockhash, instructions: all }).compileToLegacyMessage();
  return new VersionedTransaction(msg);
}
const txSize = (t) => { try { return t.serialize().length; } catch (e) { return 99999; } };

async function simulate(t, accounts) {
  const r = await retry(() => conn.simulateTransaction(t, { sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed', ...(accounts ? { accounts: { encoding: 'base64', addresses: accounts.map(String) } } : {}) }));
  return r.value;
}

/**
 * Sign (one wallet approval for all), send in order and confirm each. `steps(i)` is called with
 * 'simulate' | 'sign' | 'send' | 'confirm' | 'done' so the UI can follow along.
 */
async function sendAll(list, onStep) {
  const step = (s, extra) => { try { onStep && onStep(s, extra); } catch (_) {} };
  const payer = need();
  const bh = await retry(() => conn.getLatestBlockhash('confirmed'));
  const txs = [];
  for (const it of list) {
    const t = await buildTx(payer, it.ixs, it.cu, bh);
    if (it.signers && it.signers.length) t.sign(it.signers);
    txs.push(t);
  }
  // Simulate the first transaction before asking the wallet (later ones depend on earlier ones).
  step('simulate');
  if (!list[0].skipSim) {
    const sim = await simulate(txs[0]);
    if (sim.err) throw errorFromLogs(sim.logs, JSON.stringify(sim.err)) || friendly('program', `Solana rejected this transaction in simulation (${JSON.stringify(sim.err)}).`, { logs: sim.logs });
  }
  step('sign');
  let signed;
  try {
    if (W8.signAll) signed = await W8.signAll(txs);
    else if (W8.sendStd) signed = null;
    else throw friendly('no_wallet', "This wallet can't sign transactions.");
  } catch (e) { throw normalizeError(e); }
  const sigs = [];
  for (let i = 0; i < txs.length; i++) {
    step('send', { index: i, total: txs.length });
    let sig;
    try {
      if (signed) {
        const raw = signed[i].serialize();
        sig = await retry(() => conn.sendRawTransaction(raw, { skipPreflight: i > 0 || !!list[i].skipSim, preflightCommitment: 'confirmed', maxRetries: 3 }));
      } else sig = await W8.sendStd(txs[i]);
    } catch (e) {
      const logs = e.logs || (typeof e.getLogs === 'function' ? await e.getLogs(conn).catch(() => null) : null);
      throw normalizeError(Object.assign(e, { logs }));
    }
    step('confirm', { index: i, total: txs.length, sig });
    const res = await confirm(sig, bh);
    if (res.err) {
      const t = await retry(() => conn.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: 'confirmed' })).catch(() => null);
      throw errorFromLogs(t && t.meta && t.meta.logMessages, JSON.stringify(res.err)) || friendly('program', `The transaction failed on-chain (${JSON.stringify(res.err)}).`, { sig, url: txUrl(sig) });
    }
    sigs.push(sig);
  }
  step('done');
  cacheBust();
  const sig = sigs[sigs.length - 1];
  return { sig, url: txUrl(sig), sigs, urls: sigs.map(txUrl) };
}

async function confirm(sig, bh) {
  // Poll signature status (works on every RPC, no websocket needed).
  for (let i = 0; i < 90; i++) {
    const st = await retry(() => conn.getSignatureStatuses([sig])).catch(() => null);
    const v = st && st.value && st.value[0];
    if (v && (v.confirmationStatus === 'confirmed' || v.confirmationStatus === 'finalized')) return { err: v.err };
    if (v && v.err) return { err: v.err };
    if (i % 5 === 4) {
      const h = await retry(() => conn.getBlockHeight('confirmed')).catch(() => 0);
      if (h > bh.lastValidBlockHeight) throw friendly('expired', 'The transaction expired before it landed. Nothing was charged. Try again.');
    }
    await sleep(1000);
  }
  throw friendly('network', `Still waiting for confirmation. Check the explorer: ${txUrl(sig)}`, { sig, url: txUrl(sig) });
}

const run = async (list, onStep) => { try { return await sendAll(list, onStep); } catch (e) { throw normalizeError(e); } };

// ------------------------------------------------------------------ reads
let callsCache = null;
const cacheBust = () => { callsCache = null; };

async function chainNow() {
  const slot = await retry(() => conn.getSlot('confirmed'));
  return (await retry(() => conn.getBlockTime(slot)).catch(() => null)) || Math.floor(Date.now() / 1000);
}

async function multi(pubkeys) {
  const out = [];
  for (let i = 0; i < pubkeys.length; i += 100) {
    const part = pubkeys.slice(i, i + 100);
    out.push(...(await retry(() => conn.getMultipleAccountsInfo(part, 'confirmed'))));
  }
  return out;
}

/** Every Mark call with its pm-AMM market, YES price, pot and fee balance. Cached ~8 s. */
async function listCalls(opts = {}) {
  if (!opts.fresh && callsCache && Date.now() - callsCache.t < 8000) return callsCache.v;
  const raw = await retry(() => conn.getProgramAccounts(MARK, { commitment: 'confirmed', filters: [{ memcmp: { offset: 0, bytes: bs58enc(CALL_DISC) } }] }));
  const calls = [];
  for (const a of raw) {
    try { const c = decodeCall(a.account.data); c.pubkey = a.pubkey.toBase58(); calls.push(c); } catch (_) { /* other layout */ }
  }
  const ks = calls.map((c) => keys(c.marketId));
  const infos = await multi(ks.flatMap((k) => [k.market, k.vault, ata(k.auth)]));
  calls.forEach((c, i) => {
    const k = ks[i], m = infos[3 * i], v = infos[3 * i + 1], f = infos[3 * i + 2];
    c.id = c.marketId;
    c.yesMint = k.yes.toBase58(); c.noMint = k.no.toBase58();
    try { c.market = m && m.owner.equals(PM_AMM) ? decodeMarket(m.data) : null; } catch (_) { c.market = null; }
    c.name = c.market ? c.market.name : '';
    c.price = c.market ? yesPrice(c.market) : null;
    c.pot = fromUnits(tokenAmount(v && v.data));
    c.feeBalance = fromUnits(tokenAmount(f && f.data));
    c.volumeEst = c.feeBalance / 0.01; // the caller's PDA receives 1% of every USDC leg (until fees are claimed)
    c.resolved = !!(c.market && c.market.resolved) || c.settled;
    c.outcome = c.settled ? (c.yesWon ? 'yes' : 'no') : (c.market && c.market.resolved ? (c.market.winningSide === 1 ? 'yes' : 'no') : null);
    c.url = addrUrl(c.pubkey);
  });
  calls.sort((a, b) => b.endTs - a.endTs);
  callsCache = { t: Date.now(), v: calls };
  return calls;
}
async function getCall(callId, fresh) {
  const l = await listCalls({ fresh });
  return l.find((c) => c.id === String(callId) || c.pubkey === String(callId)) || null;
}

async function balances(owner) {
  const pk = owner ? new PublicKey(owner) : need();
  const [lamports, usdcAcc] = await Promise.all([retry(() => conn.getBalance(pk, 'confirmed')), retry(() => conn.getAccountInfo(ata(pk), 'confirmed'))]);
  return { address: pk.toBase58(), sol: lamports / LAMPORTS_PER_SOL, usdc: fromUnits(tokenAmount(usdcAcc && usdcAcc.data)) };
}

/** YES/NO coin balances of `owner` on every call. */
async function positions(owner) {
  const pk = owner ? new PublicKey(owner) : need();
  const calls = await listCalls();
  const r = await retry(() => conn.getTokenAccountsByOwner(pk, { programId: TOKEN }, 'confirmed'));
  const byMint = new Map();
  for (const { account } of r.value) {
    const d = account.data; const mint = new PublicKey(d.subarray(0, 32)).toBase58();
    byMint.set(mint, (byMint.get(mint) || 0n) + tokenAmount(d));
  }
  const out = [];
  for (const c of calls) {
    const y = byMint.get(c.yesMint) || 0n, n = byMint.get(c.noMint) || 0n;
    if (y > 0n) out.push({ id: c.id, side: 'yes', coins: fromUnits(y), raw: y.toString(), call: c });
    if (n > 0n) out.push({ id: c.id, side: 'no', coins: fromUnits(n), raw: n.toString(), call: c });
  }
  return out;
}

/** Recent swaps/claims on a call, decoded from token balance changes. */
async function activity(callId, limit = 12) {
  const k = keys(callId);
  const sigs = await retry(() => conn.getSignaturesForAddress(k.market, { limit }, 'confirmed'));
  const yes = k.yes.toBase58(), no = k.no.toBase58(), usdc = MUSDC.toBase58();
  const out = [];
  for (const s of sigs) {
    if (s.err) continue;
    const t = await retry(() => conn.getTransaction(s.signature, { maxSupportedTransactionVersion: 0, commitment: 'confirmed' })).catch(() => null);
    if (!t || !t.meta) continue;
    const logs = (t.meta.logMessages || []).join('\n');
    const kind = /Instruction: LaunchCall/.test(logs) ? 'launch' : /Instruction: Swap/.test(logs) ? 'swap' : /Instruction: ClaimWinnings/.test(logs) ? 'claim' : /Instruction: DepositLiquidity/.test(logs) ? 'liquidity' : /Instruction: JudgeCall/.test(logs) ? 'vote' : /Instruction: SettleCall/.test(logs) ? 'settle' : /Instruction: ExpireCall/.test(logs) ? 'expire' : 'other';
    const delta = {};
    const add = (list, sign) => (list || []).forEach((b) => { if (![yes, no, usdc].includes(b.mint) || !b.owner) return; const key = b.owner + '|' + b.mint; delta[key] = (delta[key] || 0) + sign * Number(b.uiTokenAmount.amount); });
    add(t.meta.postTokenBalances, 1); add(t.meta.preTokenBalances, -1);
    const signer = (t.transaction.message.staticAccountKeys || t.transaction.message.accountKeys)[0].toBase58();
    const d = (mint) => fromUnits(delta[signer + '|' + mint] || 0);
    const dy = d(yes), dn = d(no), du = d(usdc);
    const side = Math.abs(dy) > Math.abs(dn) ? 'yes' : Math.abs(dn) > 0 ? 'no' : null;
    const coins = side === 'yes' ? dy : side === 'no' ? dn : 0;
    out.push({ sig: s.signature, url: txUrl(s.signature), t: (s.blockTime || 0) * 1000, kind, wallet: signer, side, coins, usdc: du, price: coins ? Math.abs(du / coins) : null });
    await sleep(250);
  }
  return out;
}

async function holders(callId) {
  const k = keys(callId);
  const res = [];
  for (const [side, mint] of [['yes', k.yes], ['no', k.no]]) {
    const r = await retry(() => conn.getTokenLargestAccounts(mint, 'confirmed')).catch(() => ({ value: [] }));
    const top = r.value.filter((x) => Number(x.amount) > 0).slice(0, 8);
    const infos = await multi(top.map((x) => x.address));
    top.forEach((x, i) => { const d = infos[i] && infos[i].data; if (d) res.push({ wallet: new PublicKey(d.subarray(32, 64)).toBase58(), side, coins: fromUnits(x.amount) }); });
  }
  return res.sort((a, b) => b.coins - a.coins);
}

// ------------------------------------------------------------------ actions
async function freshMarketId() {
  for (;;) {
    const id = (BigInt(Date.now()) << 16n) | BigInt(Math.floor(Math.random() * 65536));
    if (!(await retry(() => conn.getAccountInfo(keys(id).market)))) return id;
  }
}
async function checkEnd(endTs) {
  const now = await chainNow();
  if (!(endTs >= now + MIN_OPEN_SECS)) throw friendly('bad_input', `The deadline must be at least ${MIN_OPEN_SECS} seconds from now (chain time).`);
}
function parseKey(s, what) {
  try { const p = new PublicKey(String(s).trim()); if (!PublicKey.isOnCurve(p.toBytes())) throw 0; return p; }
  catch (_) { throw friendly('bad_input', `${what || 'That'} isn't a valid Solana wallet address.`); }
}

async function launchJudgeCall({ name, endTs, judges, defaultYes, liquidity = 0, seedBps = 5000, onStep }) {
  const me = need();
  const js = (judges || []).map((j, i) => parseKey(j, `Judge ${i + 1}`));
  if (!js.length || js.length > 3) throw friendly('bad_input', 'Name 1 to 3 judges.');
  if (js.some((j) => j.equals(me))) throw friendly('bad_input', "You can't judge your own call. Name someone else.");
  if (new Set(js.map(String)).size !== js.length) throw friendly('bad_input', 'Each judge must be a different wallet.');
  await checkEnd(endTs);
  const marketId = await freshMarketId();
  const ixs = [ixLaunch(me, { marketId, endTs, name: clip(name), initialPriceBps: Math.round(seedBps), rule: { judges: js.map(String) }, defaultYes: defaultYes ? true : null })];
  if (liquidity > 0) ixs.push(ataIdem(me, me, MUSDC), ixDeposit(me, marketId, units(liquidity)));
  const r = await run([{ ixs, cu: LAUNCH_CU }], onStep);
  return { ...r, id: marketId.toString(), call: keys(marketId).call.toBase58() };
}

async function launchPriceCall({ feed = 'SOL/USD', strike, above = true, endTs, liquidity = 0, seedBps = 5000, name, defaultYes, onStep }) {
  const me = need();
  const feedId = FEEDS[feed] || feed;
  if (!/^[0-9a-f]{64}$/.test(feedId)) throw friendly('bad_input', 'Unknown price feed.');
  if (!(Number(strike) > 0)) throw friendly('bad_input', 'Enter a price above zero.');
  await checkEnd(endTs);
  const marketId = await freshMarketId();
  const cents = Math.round(Number(strike) * 100);
  const label = name || `${(FEED_NAME[feedId] || 'Price').split('/')[0]} ${above ? '>=' : '<'} $${(cents / 100).toLocaleString('en-US')} at ${new Date(endTs * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  const ixs = [ixLaunch(me, { marketId, endTs, name: clip(label), initialPriceBps: Math.round(seedBps), rule: { price: { feedId, strike: cents, strikeExpo: -2, above } }, defaultYes: defaultYes ? true : null })];
  if (liquidity > 0) ixs.push(ataIdem(me, me, MUSDC), ixDeposit(me, marketId, units(liquidity)));
  const r = await run([{ ixs, cu: LAUNCH_CU }], onStep);
  return { ...r, id: marketId.toString(), call: keys(marketId).call.toBase58() };
}

async function addLiquidity(callId, usdc, { onStep } = {}) {
  const me = need();
  return run([{ ixs: [ataIdem(me, me, MUSDC), ixDeposit(me, BigInt(callId), units(usdc))], cu: LAUNCH_CU }], onStep);
}

/** Exact quote by simulating the swap: coins (buy) or USDC (sell) received. */
async function quote(callId, side, amount, mode = 'buy', owner) {
  const me = owner ? new PublicKey(owner) : need();
  const id = BigInt(callId), k = keys(id);
  const dir = mode === 'buy' ? (side === 'yes' ? 'usdcToYes' : 'usdcToNo') : (side === 'yes' ? 'yesToUsdc' : 'noToUsdc');
  const outAcc = mode === 'buy' ? ata(me, side === 'yes' ? k.yes : k.no) : ata(me);
  const bh = await retry(() => conn.getLatestBlockhash('confirmed'));
  const before = await retry(() => conn.getAccountInfo(outAcc, 'confirmed'));
  const t = await buildTx(me, ixsSwap(me, id, dir, units(amount), 1n), SWAP_CU, bh);
  const sim = await simulate(t, [outAcc]);
  if (sim.err) { const e = errorFromLogs(sim.logs, JSON.stringify(sim.err)); return { ok: false, error: (e && e.message) || 'This trade would fail right now.', code: e && e.code, logs: sim.logs, err: sim.err }; }
  const after = sim.accounts && sim.accounts[0] ? Buffer.from(sim.accounts[0].data[0], 'base64') : null;
  const out = fromUnits(tokenAmount(after) - tokenAmount(before && before.data));
  return { ok: true, out, avgPrice: mode === 'buy' ? (out ? Number(amount) / out : 0) : (Number(amount) ? out / Number(amount) : 0) };
}

async function buy(callId, side, usdc, { slippage = 0.03, onStep } = {}) {
  const me = need();
  const q = await quote(callId, side, usdc, 'buy');
  if (!q.ok) throw friendly(q.code || 'program', q.error);
  const minOut = units(q.out * (1 - slippage));
  const r = await run([{ ixs: ixsSwap(me, BigInt(callId), side === 'yes' ? 'usdcToYes' : 'usdcToNo', units(usdc), minOut > 0n ? minOut : 1n), cu: SWAP_CU }], onStep);
  return { ...r, quote: q };
}
/** Unsigned buy transaction for any wallet (Solana Actions / Blinks): base64, the wallet signs and sends. */
async function buyTx(callId, side, usdc, owner, { slippage = 0.03 } = {}) {
  const me = new PublicKey(owner);
  const q = await quote(callId, side, usdc, 'buy', me);
  if (!q.ok) throw friendly(q.code || 'program', q.error);
  const minOut = units(q.out * (1 - slippage));
  const bh = await retry(() => conn.getLatestBlockhash('confirmed'));
  const t = await buildTx(me, ixsSwap(me, BigInt(callId), side === 'yes' ? 'usdcToYes' : 'usdcToNo', units(usdc), minOut > 0n ? minOut : 1n), SWAP_CU, bh);
  return { transaction: Buffer.from(t.serialize()).toString('base64'), quote: q };
}
async function sell(callId, side, coins, { slippage = 0.03, onStep } = {}) {
  const me = need();
  const q = await quote(callId, side, coins, 'sell');
  if (!q.ok) throw friendly(q.code || 'program', q.error);
  const minOut = units(q.out * (1 - slippage));
  const r = await run([{ ixs: ixsSwap(me, BigInt(callId), side === 'yes' ? 'yesToUsdc' : 'noToUsdc', units(coins), minOut > 0n ? minOut : 1n), cu: SWAP_CU }], onStep);
  return { ...r, quote: q };
}

async function vote(callId, v, { onStep } = {}) {
  const me = need();
  if (!(v in VOTE)) throw friendly('bad_input', 'Vote yes, no or void.');
  const c = await getCall(callId, true);
  if (!c) throw friendly('not_found', 'Call not found on devnet.');
  if (c.rule.kind !== 'judge' || !c.rule.judges.includes(me.toBase58())) throw friendly('program', MARK_TEXT.NotJudge);
  return run([{ ixs: [ixJudge(me, BigInt(callId), v)], cu: 600_000 }], onStep);
}

async function expire(callId, { onStep } = {}) { const me = need(); return run([{ ixs: [ixExpire(me, BigInt(callId))], cu: 600_000 }], onStep); }

/** Redeem every winning coin the wallet holds on a settled call. */
async function claim(callId, { onStep } = {}) {
  const me = need();
  const c = await getCall(callId, true);
  if (!c) throw friendly('not_found', 'Call not found on devnet.');
  if (!c.outcome) throw friendly('program', "This call hasn't settled yet.");
  const k = keys(BigInt(callId));
  const mint = c.outcome === 'yes' ? k.yes : k.no;
  const info = await retry(() => conn.getAccountInfo(ata(me, mint), 'confirmed'));
  const amount = tokenAmount(info && info.data);
  if (amount <= 0n) throw friendly('program', `You don't hold any winning ${c.outcome.toUpperCase()} coins on this call.`);
  const r = await run([{ ixs: [ataIdem(me, me, MUSDC), ataIdem(me, me, k.yes), ataIdem(me, me, k.no), ixClaimWinnings(me, BigInt(callId), amount)], cu: 600_000 }], onStep);
  return { ...r, usdc: fromUnits(amount), side: c.outcome };
}

/**
 * Give an LP (the caller who seeded the market) their liquidity back: burn every LP share for its
 * YES and NO coins and collect accrued residuals. Once the market has settled, the winning coins
 * are then redeemed for USDC in the same flow. Losing coins are worth nothing.
 */
async function lpPosition(callId, owner) {
  const k = keys(BigInt(callId));
  const lpPos = pda([Buffer.from('lp'), k.market.toBuffer(), new PublicKey(owner).toBuffer()], PM_AMM);
  const info = await retry(() => conn.getAccountInfo(lpPos, 'confirmed'));
  if (!info || info.data.length < 8 + 32 + 32 + 16 + 8) return { lpPos, shares: 0n, deposited: 0 };
  const d = info.data;
  const shares = d.readBigUInt64LE(72) + (d.readBigUInt64LE(80) << 64n);
  return { lpPos, shares, deposited: fromUnits(d.readBigUInt64LE(88)) };
}
async function withdrawLiquidity(callId, { onStep } = {}) {
  const me = need();
  const c = await getCall(callId, true);
  if (!c) throw friendly('not_found', 'Call not found on devnet.');
  const k = keys(BigInt(callId));
  const { lpPos, shares } = await lpPosition(callId, me);
  if (shares <= 0n && !c.outcome) throw friendly('program', "There's no liquidity of yours left in this market.");
  const lo = shares & ((1n << 64n) - 1n), hi = shares >> 64n;
  const wd = ix(PM_AMM, [acc(me, true, true), acc(k.market, true), acc(MUSDC), acc(k.yes, true), acc(k.no, true), acc(lpPos, true), acc(ata(me, k.yes), true), acc(ata(me, k.no), true), acc(TOKEN)],
    new W().raw(IX.withdraw_liquidity).u64(lo).u64(hi).done());
  const res = ix(PM_AMM, [acc(me, false, true), acc(k.market, true), acc(k.yes, true), acc(k.no, true), acc(lpPos, true), acc(ata(me, k.yes), true), acc(ata(me, k.no), true), acc(TOKEN)],
    Buffer.from(IX.claim_lp_residuals));
  const r = await run([{ ixs: [ataIdem(me, me, MUSDC), ataIdem(me, me, k.yes), ataIdem(me, me, k.no), ...(c.outcome ? [] : [wd]), res], cu: 800_000 }], onStep);
  if (!c.outcome) return { ...r, usdc: 0 };
  try { const w = await claim(callId, { onStep }); return { ...w, liquidity: true }; } catch (e) { return { ...r, usdc: 0 }; }
}

async function claimFees(callId, { onStep } = {}) { const me = need(); return run([{ ixs: ixsClaimFees(me, BigInt(callId)), cu: 300_000 }], onStep); }

async function faucet(owner) {
  const pk = owner ? new PublicKey(owner) : need();
  let r;
  try {
    r = await fetch(FAUCET, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ wallet: pk.toBase58() }) });
  } catch (e) { throw friendly('network', "Couldn't reach the test USDC faucet. Try again, or open https://pm-amm-devnet.vercel.app to request it there.", { help: 'https://pm-amm-devnet.vercel.app' }); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) throw friendly(r.status === 429 ? 'rate_limited' : 'network', (j && (j.error || j.message)) ? `The faucet said: ${j.error || j.message}` : 'The test USDC faucet refused the request. Try again in a minute.');
  cacheBust();
  return { sig: j.signature, url: j.signature ? txUrl(j.signature) : null, amount: 1000 };
}

// ------------------------------------------------------------------ Pyth: post a Hermes update, then settle
function parseAccumulator(buf) {
  const b = Buffer.from(buf);
  if (b.subarray(0, 4).toString() !== 'PNAU') throw friendly('oracle', 'Unexpected Pyth update format.');
  let o = 6; const trailing = b[o]; o += 1 + trailing;
  if (b[o] !== 0) throw friendly('oracle', 'Unsupported Pyth update type.'); o += 1;
  const vaaLen = b.readUInt16BE(o); o += 2;
  const vaa = b.subarray(o, o + vaaLen); o += vaaLen;
  const n = b[o]; o += 1;
  const updates = [];
  for (let i = 0; i < n; i++) {
    const ml = b.readUInt16BE(o); o += 2; const message = b.subarray(o, o + ml); o += ml;
    const np = b[o]; o += 1; const proof = []; for (let j = 0; j < np; j++) { proof.push(b.subarray(o, o + 20)); o += 20; }
    updates.push({ message, proof, feed: decodePriceMessage(message) });
  }
  return { vaa, updates };
}
function decodePriceMessage(m) {
  if (m[0] !== 0) return null;
  return { feedId: hex(m.subarray(1, 33)), price: m.readBigInt64BE(33), conf: m.readBigUInt64BE(41), expo: m.readInt32BE(49), publishTime: Number(m.readBigInt64BE(53)), prevPublishTime: Number(m.readBigInt64BE(61)) };
}
const guardianSet = (index) => { const b = Buffer.alloc(4); b.writeUInt32BE(index); return pda([Buffer.from('GuardianSet'), b], WORMHOLE); };

/** Fetch the first Hermes update at or after `ts` and pick a host whose guardian set exists on devnet. */
async function hermesUpdate(feedId, ts) {
  let lastErr = null;
  for (const host of HERMES) {
    try {
      const r = await fetch(`${host}/v2/updates/price/${ts}?ids[]=${feedId}&encoding=hex`);
      if (!r.ok) { lastErr = friendly('oracle', `Pyth Hermes (${host}) answered ${r.status}.`); continue; }
      const j = await r.json();
      const data = Buffer.from(j.binary.data[0], 'hex');
      const acc = parseAccumulator(data);
      const gsi = acc.vaa.readUInt32BE(1);
      const gs = await retry(() => conn.getAccountInfo(guardianSet(gsi)));
      if (!gs) { lastErr = friendly('oracle', `Pyth update from ${host} is signed by guardian set ${gsi}, which devnet's Wormhole doesn't know.`); continue; }
      return { host, ...acc, guardianSetIndex: gsi };
    } catch (e) { lastErr = e.code ? e : friendly('network', `Couldn't reach Pyth Hermes (${host}).`); }
  }
  throw lastErr || friendly('oracle', 'No Pyth update available.');
}

/**
 * Settle a price call: fetch the Hermes update for end_ts, write + verify its VAA through the
 * Wormhole core bridge, post the PriceUpdateV2 via the Pyth receiver (full verification), then
 * settle_call and reclaim the rent. 3 transactions, one wallet approval where the wallet supports it.
 * `update` (optional) = { vaa, updates } to skip Hermes (testing).
 */
async function settlePrice(callId, { onStep, update, treasuryId = 0 } = {}) {
  const me = need();
  const c = await getCall(callId, true);
  if (!c) throw friendly('not_found', 'Call not found on devnet.');
  if (c.rule.kind !== 'price') throw friendly('bad_input', 'Only price calls settle from Pyth.');
  if (c.resolved) throw friendly('program', 'This call has already settled.');
  if ((await chainNow()) < c.endTs) throw friendly('program', "The deadline hasn't passed yet.");
  onStep && onStep('oracle');
  const u = update || await hermesUpdate(c.rule.feed, c.endTs);
  const up = u.updates.find((x) => x.feed && x.feed.feedId === c.rule.feed);
  if (!up) throw friendly('oracle', 'The Pyth update has no price for this feed.');
  const f = up.feed;
  if (!update && !(f.prevPublishTime < c.endTs && c.endTs <= f.publishTime)) throw friendly('oracle', `Pyth has no first price exactly at the deadline yet (got ${f.publishTime}, previous ${f.prevPublishTime}). Try again in a minute.`);
  const vaa = Buffer.from(u.vaa);
  const encoded = Keypair.generate(), priceAcc = Keypair.generate();
  const space = VAA_HEADER + vaa.length;
  const rent = await retry(() => conn.getMinimumBalanceForRentExemption(space));
  const cfg = pda([Buffer.from('config')], PYTH_RECEIVER);
  const treasury = pda([Buffer.from('treasury'), Buffer.from([treasuryId])], PYTH_RECEIVER);
  const write = (index, data) => ix(WORMHOLE, [acc(me, false, true), acc(encoded.publicKey, true)], new W().raw(IX.write_encoded_vaa).u32(index).bytes(data).done());
  const head = [
    SystemProgram.createAccount({ fromPubkey: me, newAccountPubkey: encoded.publicKey, lamports: rent, space, programId: WORMHOLE }),
    ix(WORMHOLE, [acc(me, false, true), acc(encoded.publicKey, true)], Buffer.from(IX.init_encoded_vaa)),
  ];
  // Fit as much of the VAA as possible into tx 1; the rest goes with verify + post in tx 2.
  const bh = { blockhash: PublicKey.default.toBase58(), lastValidBlockHeight: 0 };
  let split = vaa.length;
  for (; split > 0; split -= 16) {
    const t = await buildTx(me, [...head, write(0, vaa.subarray(0, split))], 200_000, bh);
    if (t.serialize().length <= 1232) break;
  }
  const post = ix(PYTH_RECEIVER, [acc(me, true, true), acc(encoded.publicKey), acc(cfg), acc(treasury, true), acc(priceAcc.publicKey, true, true), acc(SystemProgram.programId), acc(me, false, true)],
    new W().raw(IX.post_update).bytes(up.message).u32(up.proof.length).raw(Buffer.concat(up.proof)).u8(treasuryId).done());
  const verify = ix(WORMHOLE, [acc(me, false, true), acc(encoded.publicKey, true), acc(guardianSet(vaa.readUInt32BE(1)))], Buffer.from(IX.verify_encoded_vaa_v1));
  const tx2 = [...(split < vaa.length ? [write(split, vaa.subarray(split))] : []), verify, post];
  const tx3 = [
    ixSettle(me, BigInt(callId), priceAcc.publicKey),
    ix(PYTH_RECEIVER, [acc(me, true, true), acc(priceAcc.publicKey, true)], Buffer.from(IX.reclaim_rent)),
    ix(WORMHOLE, [acc(me, true, true), acc(encoded.publicKey, true)], Buffer.from(IX.close_encoded_vaa)),
  ];
  const r = await run([
    { ixs: [...head, write(0, vaa.subarray(0, split))], signers: [encoded], cu: 200_000 },
    { ixs: tx2, signers: [priceAcc], cu: 1_400_000, skipSim: true },
    { ixs: tx3, cu: 600_000, skipSim: true },
  ], onStep);
  return { ...r, price: Number(f.price) * 10 ** f.expo, publishTime: f.publishTime, priceAccount: priceAcc.publicKey.toBase58(), hermes: u.host };
}

/** Post a Pyth update and leave the PriceUpdateV2 account (no settle). For testing the oracle path. */
async function postPythUpdate(update, { onStep, treasuryId = 0, feedId } = {}) {
  const me = need();
  const up = update.updates.find((x) => !feedId || (x.feed && x.feed.feedId === feedId)) || update.updates[0];
  const vaa = Buffer.from(update.vaa);
  const encoded = Keypair.generate(), priceAcc = Keypair.generate();
  const space = VAA_HEADER + vaa.length;
  const rent = await retry(() => conn.getMinimumBalanceForRentExemption(space));
  const cfg = pda([Buffer.from('config')], PYTH_RECEIVER);
  const treasury = pda([Buffer.from('treasury'), Buffer.from([treasuryId])], PYTH_RECEIVER);
  const write = (index, data) => ix(WORMHOLE, [acc(me, false, true), acc(encoded.publicKey, true)], new W().raw(IX.write_encoded_vaa).u32(index).bytes(data).done());
  const half = Math.min(vaa.length, 700);
  const r = await run([
    { ixs: [SystemProgram.createAccount({ fromPubkey: me, newAccountPubkey: encoded.publicKey, lamports: rent, space, programId: WORMHOLE }), ix(WORMHOLE, [acc(me, false, true), acc(encoded.publicKey, true)], Buffer.from(IX.init_encoded_vaa)), write(0, vaa.subarray(0, half))], signers: [encoded], cu: 200_000 },
    { ixs: [...(half < vaa.length ? [write(half, vaa.subarray(half))] : []), ix(WORMHOLE, [acc(me, false, true), acc(encoded.publicKey, true), acc(guardianSet(vaa.readUInt32BE(1)))], Buffer.from(IX.verify_encoded_vaa_v1)),
      ix(PYTH_RECEIVER, [acc(me, true, true), acc(encoded.publicKey), acc(cfg), acc(treasury, true), acc(priceAcc.publicKey, true, true), acc(SystemProgram.programId), acc(me, false, true)],
        new W().raw(IX.post_update).bytes(up.message).u32(up.proof.length).raw(Buffer.concat(up.proof)).u8(treasuryId).done())], signers: [priceAcc], cu: 1_400_000, skipSim: true },
  ], onStep);
  return { ...r, priceAccount: priceAcc.publicKey.toBase58(), encodedVaa: encoded.publicKey.toBase58(), feed: up.feed };
}

/** Simulate settle_call against a given oracle account (no signature). */
async function simulateSettle(callId, oracle) {
  const me = need();
  const bh = await retry(() => conn.getLatestBlockhash('confirmed'));
  const t = await buildTx(me, [ixSettle(me, BigInt(callId), new PublicKey(oracle))], 200_000, bh);
  const sim = await simulate(t);
  const e = sim.err ? errorFromLogs(sim.logs, JSON.stringify(sim.err)) : null;
  return { err: sim.err, program: e && e.program, message: e && e.message, logs: sim.logs };
}

// ------------------------------------------------------------------ names, messages
function isAddress(s) { try { const p = new PublicKey(String(s).trim()); return PublicKey.isOnCurve(p.toBytes()) && String(s).trim().length >= 32; } catch (_) { return false; } }
/** Resolve a wallet address or a .sol name (mainnet SNS via Bonfida's public proxy). */
async function resolveName(s) {
  s = String(s || '').trim();
  if (isAddress(s)) return s;
  if (/^[a-z0-9-_.]+\.sol$/i.test(s)) {
    try {
      const r = await fetch(`https://sns-sdk-proxy.bonfida.workers.dev/resolve/${encodeURIComponent(s.toLowerCase().replace(/\.sol$/, ''))}`);
      const j = await r.json();
      if (j && j.s === 'ok' && isAddress(j.result)) return j.result;
    } catch (_) { /* fall through */ }
    throw friendly('bad_input', `Couldn't resolve ${s}. Paste the wallet address instead.`);
  }
  throw friendly('bad_input', `"${s}" isn't a Solana address or a .sol name.`);
}
async function signMessage(text) {
  need();
  if (!W8.signMessage) throw friendly('no_wallet', "This wallet can't sign messages.");
  try {
    const bytes = typeof text === 'string' ? new TextEncoder().encode(text) : text;
    const sig = await W8.signMessage(bytes);
    return { signature: Buffer.from(sig).toString('base64'), address: W8.pk.toBase58() };
  } catch (e) { throw normalizeError(e); }
}

const MarkChain = {
  version: '1.0.0', cluster: CLUSTER, rpc: 'Solana devnet',
  programs: { mark: MARK.toBase58(), pmAmm: PM_AMM.toBase58(), collateral: MUSDC.toBase58() },
  constants: { MIN_OPEN_SECS, GRACE_SECS, FEEDS, FUND_SOL: FUND_LAMPORTS / LAMPORTS_PER_SOL, SOL_FAUCET },
  connect, disconnect, get address() { return W8 ? W8.pk.toBase58() : null; }, get walletName() { return W8 ? W8.name : null; },
  faucet, balances, listCalls, getCall, positions, activity, holders, quote, chainNow,
  launchJudgeCall, launchPriceCall, addLiquidity, buy, buyTx, sell, vote, settlePrice, expire, claim, claimFees, withdrawLiquidity, lpPosition,
  postPythUpdate, simulateSettle, parseAccumulator, hermesUpdate,
  resolveName, isAddress, signMessage, keys: (id) => { const k = keys(id); return Object.fromEntries(Object.entries(k).map(([a, b]) => [a, String(b)])); },
  txUrl, addrUrl, normalizeError, clip,
  // Exposed for test wallets / tooling (no keys live here).
  web3: { Keypair, PublicKey, VersionedTransaction, Connection, signDetached: (msg, secretKey) => ed25519.sign(msg, secretKey.slice(0, 32)) },
};
if (typeof window !== 'undefined') window.MarkChain = MarkChain;
export default MarkChain;
