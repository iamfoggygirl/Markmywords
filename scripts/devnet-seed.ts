/**
 * Seeds Solana devnet with the curated "mark.official" board: well-written judge calls with
 * realistic starting odds and liquidity, plus a few trades so prices and volume aren't flat.
 *
 *   npx tsx scripts/devnet-seed.ts            (from the repo root)
 *
 * Keys (outside the repo, never printed): $KEYS_DIR/seeder.json (caller + LP), devnet-deployer.json
 * (funds the seeder), devnet-judge.json + web-judge.json (the two judges), web-a.json / web-b.json (traders).
 * Writes the manifest the website reads: $MANIFEST (default web/devnet-markets.json).
 * Idempotent: markets already in the manifest (matched by title) are skipped. TRADES=1 also places the
 * seed trades listed below from web-a / web-b (the first seeding ran with TRADES=1).
 */
import fs from "node:fs";
import path from "node:path";
import {
  ComputeBudgetProgram, Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction,
  sendAndConfirmTransaction, type TransactionInstruction,
} from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction } from "@solana/spl-token";
import { DEVNET_MUSDC, MarkCalls, judgeRule } from "../sdk/src/calls.js";

const RPC = process.env.RPC_URL ?? "https://api.devnet.solana.com";
const KEYS = process.env.KEYS_DIR ?? ".keys";
const MANIFEST = process.env.MANIFEST ?? "web/devnet-markets.json";
const SEEDER_SOL = Number(process.env.SEEDER_SOL ?? 0.95);
const FAUCET = "https://pm-amm-devnet.vercel.app/api/faucet";
const PROGRAM_ID = new PublicKey("5JWBKkb4MbkF1TQSMrDWHM5qmUwCT1oZkoFCq2wBfrVt");
const U = (n: number) => BigInt(Math.round(n * 1e6));
const conn = new Connection(RPC, "confirmed");
const sdk = new MarkCalls(DEVNET_MUSDC, PROGRAM_ID);
const load = (n: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path.join(KEYS, `${n}.json`), "utf8"))));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ts = (iso: string) => Math.floor(Date.parse(iso) / 1000);

type Seed = { title: string; category: string; end: string; odds: number; liq: number; source: string; sourceUrl: string; rules: string; trades?: [("a" | "b"), "yes" | "no", number][] };

// Titles are the on-chain names (<= 64 bytes). Odds are the YES starting price in percent.
export const SEEDS: Seed[] = [
  { title: "ETH above $1,700 on Friday?", category: "Crypto", end: "2026-12-04T21:00:00Z", odds: 38, liq: 50,
    source: "Pyth ETH/USD", sourceUrl: "https://www.pyth.network/price-feeds/crypto-eth-usd",
    rules: "YES if the Pyth ETH/USD price published at 21:00 UTC on Friday 4 December 2026 is at or above $1,700.00. Otherwise NO.",
    trades: [["a", "yes", 12], ["b", "no", 8]] },
  { title: "Raydium tops Solana DEX volume this week?", category: "Crypto", end: "2026-12-07T00:00:00Z", odds: 30, liq: 40,
    source: "DefiLlama, Solana DEX volume", sourceUrl: "https://defillama.com/dexs/chain/solana",
    rules: "YES if Raydium (all pools combined) has the highest 7-day DEX volume on Solana on DefiLlama for Monday 30 November to Sunday 6 December 2026 (UTC). Aggregators such as Jupiter don't count as DEXs. Otherwise NO.",
    trades: [["b", "no", 6]] },
  { title: "TIME Person of the Year is a tech CEO?", category: "Culture", end: "2026-12-12T00:00:00Z", odds: 25, liq: 60,
    source: "TIME, Person of the Year 2026", sourceUrl: "https://time.com/person-of-the-year/",
    rules: "YES if TIME's 2026 Person of the Year is, or includes, the sitting CEO of a technology company, announced by 11 December 2026 (UTC). A group pick counts only if a tech CEO is named in it. Otherwise NO.",
    trades: [["a", "yes", 9]] },
  { title: "Spot SOL ETFs post net inflows in December?", category: "Crypto", end: "2027-01-02T00:00:00Z", odds: 60, liq: 50,
    source: "SoSoValue, SOL spot ETF flows", sourceUrl: "https://sosovalue.com/assets/etf/us-sol-spot",
    rules: "YES if the combined daily net flows of all US spot Solana ETFs from 1 to 31 December 2026 add up to more than $0 on SoSoValue. Otherwise NO." },
  { title: "Bitcoin closes the year above $65K?", category: "Crypto", end: "2027-01-01T00:00:00Z", odds: 22, liq: 80,
    source: "Pyth BTC/USD", sourceUrl: "https://www.pyth.network/price-feeds/crypto-btc-usd",
    rules: "YES if the Pyth BTC/USD price published at 00:00 UTC on 1 January 2027 is at or above $65,000.00. Otherwise NO.",
    trades: [["a", "yes", 15], ["b", "no", 10]] },
  { title: "St. Moritz snow depth hits 50cm by New Year's?", category: "Weather", end: "2027-01-01T00:00:00Z", odds: 45, liq: 40,
    source: "MeteoSwiss, St. Moritz station", sourceUrl: "https://www.meteoswiss.admin.ch/services-and-publications/applications/measurement-values.html",
    rules: "YES if the MeteoSwiss St. Moritz station (SIA) reports a snow depth of 50 cm or more on any day from 2 to 31 December 2026. Otherwise NO.",
    trades: [["b", "yes", 7]] },
  { title: "GTA VI is 2026's best-selling game in the US?", category: "Gaming", end: "2027-01-31T00:00:00Z", odds: 82, liq: 60,
    source: "Circana, US video game sales 2026", sourceUrl: "https://www.circana.com/",
    rules: "YES if Circana's full-year 2026 US ranking (dollar sales) lists Grand Theft Auto VI at number 1, published by 30 January 2027. If no ranking is published by then, NO." },
  { title: "Fed cuts rates in January?", category: "Economy", end: "2027-01-28T00:00:00Z", odds: 35, liq: 70,
    source: "Federal Reserve, FOMC statement", sourceUrl: "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm",
    rules: "YES if the FOMC statement of the 26-27 January 2027 meeting lowers the federal funds target range. A hold or a hike is NO.",
    trades: [["a", "no", 10], ["b", "yes", 5]] },
  { title: "Real Madrid finish top 8 in the UCL league phase?", category: "Sports", end: "2027-01-29T00:00:00Z", odds: 62, liq: 50,
    source: "UEFA.com, league phase table", sourceUrl: "https://www.uefa.com/uefachampionsleague/standings/",
    rules: "YES if Real Madrid finish 1st to 8th in the final 2026/27 UEFA Champions League league-phase table (direct to the round of 16). Otherwise NO." },
  { title: "BONK beats WIF in January?", category: "Crypto", end: "2027-02-01T00:00:00Z", odds: 48, liq: 40,
    source: "CoinGecko, BONK and WIF prices", sourceUrl: "https://www.coingecko.com/en/coins/bonk",
    rules: "YES if BONK's USD price change from 00:00 UTC 1 January to 00:00 UTC 1 February 2027 is higher than dogwifhat (WIF)'s over the same period, on CoinGecko. Otherwise NO.",
    trades: [["b", "yes", 6]] },
  { title: "Super Bowl LXI goes to overtime?", category: "Sports", end: "2027-02-15T12:00:00Z", odds: 8, liq: 50,
    source: "NFL.com, Super Bowl LXI box score", sourceUrl: "https://www.nfl.com/",
    rules: "YES if Super Bowl LXI (14 February 2027, SoFi Stadium) is tied at the end of regulation and goes to overtime. If the game is postponed past 15 February, NO." },
  { title: "Solana above $100 on 1 March?", category: "Crypto", end: "2027-03-01T00:00:00Z", odds: 14, liq: 80,
    source: "Pyth SOL/USD", sourceUrl: "https://www.pyth.network/price-feeds/crypto-sol-usd",
    rules: "YES if the Pyth SOL/USD price published at 00:00 UTC on 1 March 2027 is at or above $100.00. Otherwise NO.",
    trades: [["a", "yes", 20], ["b", "no", 12]] },
];

async function send(label: string, ixs: TransactionInstruction[], signers: Keypair[], cu = 1_400_000) {
  for (let attempt = 1; ; attempt++) {
    try {
      const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: cu }), ...ixs);
      const sig = await sendAndConfirmTransaction(conn, tx, signers, { commitment: "confirmed" });
      console.log(`  ok  ${label}  ${sig.slice(0, 12)}…`);
      return sig;
    } catch (e: any) {
      if (/blockhash|timed out|429|fetch failed|ECONNRESET|block height exceeded/i.test(String(e?.message)) && attempt < 5) { await sleep(2500 * attempt); continue; }
      console.error(`  FAIL ${label}: ${e?.message}\n${(e?.logs ?? []).slice(-8).join("\n")}`);
      throw e;
    }
  }
}
async function usdc(owner: PublicKey) { const a = await conn.getTokenAccountBalance(sdk.ata(owner)).catch(() => null); return a ? Number(a.value.uiAmount) : 0; }
async function ensureMusdc(kp: Keypair, need: number) {
  if ((await usdc(kp.publicKey)) >= need) return;
  const r = await fetch(FAUCET, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wallet: kp.publicKey.toBase58() }) });
  const j: any = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(`mUSDC faucet refused: ${JSON.stringify(j).slice(0, 200)}`);
  for (let i = 0; i < 30 && (await usdc(kp.publicKey)) < need; i++) await sleep(1500);
}
async function freshMarketId() {
  for (;;) { const id = (BigInt(Date.now()) << 16n) | BigInt(Math.floor(Math.random() * 65536)); if (!(await conn.getAccountInfo(sdk.keys(id).market))) return id; }
}

async function main() {
  const seeder = load("seeder"), deployer = load("devnet-deployer");
  const judges = [load("devnet-judge").publicKey, load("web-judge").publicKey];
  const traders = { a: load("web-a"), b: load("web-b") };
  const man = fs.existsSync(MANIFEST) ? JSON.parse(fs.readFileSync(MANIFEST, "utf8")) : { markets: [] };
  console.log(`seeder ${seeder.publicKey.toBase58()}`);

  const bal = await conn.getBalance(seeder.publicKey);
  const todo = SEEDS.filter((s) => !man.markets.some((m: any) => m.title === s.title));
  const want = Math.min(SEEDER_SOL, 0.075 * todo.length + 0.03) * LAMPORTS_PER_SOL;
  if (todo.length && bal < want) {
    const dep = await conn.getBalance(deployer.publicKey);
    const give = Math.round(want - bal);
    if (dep - give < 0.5 * LAMPORTS_PER_SOL) throw new Error("deployer would drop below 0.5 SOL");
    await send(`fund seeder ${(give / 1e9).toFixed(3)} SOL`, [SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: seeder.publicKey, lamports: give })], [deployer], 50_000);
  }
  if (todo.length) await ensureMusdc(seeder, todo.reduce((s, x) => s + x.liq, 0) + 1);

  for (const s of todo) {
    const id = await freshMarketId(), k = sdk.keys(id);
    console.log(`\n${s.title}  (${s.odds}%, ${s.liq} mUSDC, ends ${s.end})`);
    if (Buffer.byteLength(s.title) > 64) throw new Error("title over 64 bytes: " + s.title);
    const sig = await send("launch + liquidity", [
      await sdk.launch(seeder.publicKey, { marketId: id, endTs: ts(s.end), name: s.title, initialPriceBps: s.odds * 100, rule: judgeRule(judges) }),
      createAssociatedTokenAccountIdempotentInstruction(seeder.publicKey, sdk.ata(seeder.publicKey), seeder.publicKey, DEVNET_MUSDC),
      await sdk.depositLiquidity(seeder.publicKey, id, U(s.liq)),
    ], [seeder]);
    man.markets.push({
      id: id.toString(), call: k.call.toBase58(), title: s.title, category: s.category, source: s.source, sourceUrl: s.sourceUrl,
      rules: s.rules, deadline: s.end, startOdds: s.odds, liquidity: s.liq, launchTx: sig,
    });
    fs.writeFileSync(MANIFEST, JSON.stringify(man, null, 1) + "\n");
  }

  if (process.env.TRADES === "1") {
    for (const s of SEEDS) {
      const m = man.markets.find((x: any) => x.title === s.title);
      for (const [who, side, amt] of s.trades ?? []) {
        if ((m.trades ?? []).some((t: any) => t.who === who && t.side === side && t.amt === amt)) continue;
        const kp = traders[who];
        await send(`${who} buys ${side.toUpperCase()} ${amt} on "${s.title}"`, await sdk.swap(kp.publicKey, BigInt(m.id), side === "yes" ? "usdcToYes" : "usdcToNo", U(amt), 1n), [kp]);
        (m.trades ??= []).push({ who, side, amt });
        fs.writeFileSync(MANIFEST, JSON.stringify(man, null, 1) + "\n");
        await sleep(600);
      }
    }
  }
  console.log(`\nwrote ${MANIFEST} (${man.markets.length} markets)`);
}

main().catch((e) => { console.error(e?.message ?? e); process.exit(1); });
