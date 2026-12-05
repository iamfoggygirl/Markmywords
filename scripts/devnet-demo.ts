/**
 * End-to-end Mark demo on Solana devnet, against the sponsor's live pm-AMM.
 *
 *   npx tsx scripts/devnet-demo.ts            (from the repo root)
 *
 * Needs (outside the repo, never committed):
 *   $KEYS_DIR/devnet-deployer.json     caller + LP + fee payer (default KEYS_DIR=.keys)
 *   $KEYS_DIR/devnet-judge.json        the judge named in the judge call
 *   $KEYS_DIR/devnet-trader-yes.json   buys YES
 *   $KEYS_DIR/devnet-trader-no.json    buys NO
 * The deployer needs ~0.3 SOL. Traders and the judge are topped up from it. Devnet mUSDC comes from
 * the pm-AMM faucet (https://pm-amm-devnet.vercel.app/api/faucet, 1000 mUSDC per request).
 *
 * Flow: launch a judge call (1 judge) and a SOL/USD price call, seed liquidity, buy YES and NO from
 * two wallets, wait for the deadline, the judge votes YES (settles the market through Mark's PDA),
 * try to settle the price call from the Pyth push feed, the YES trader claims, the caller claims fees.
 * Every signature is printed with an explorer link and written to docs/devnet-demo.md.
 *
 * Env: RPC_URL, KEYS_DIR, PRICE_CALLS (default 1; 0 skips the price call), OPEN_SECS (default 320).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ComputeBudgetProgram, Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction,
  sendAndConfirmTransaction, type TransactionInstruction,
} from "@solana/web3.js";
import { getAccount } from "@solana/spl-token";
import BN from "bn.js";
import { DEVNET_MUSDC, MarkCalls, PM_AMM_ID, judgeRule } from "../sdk/src/calls.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const RPC = process.env.RPC_URL ?? "https://api.devnet.solana.com";
const KEYS = process.env.KEYS_DIR ?? ".keys";
const PRICE_CALLS = Number(process.env.PRICE_CALLS ?? 1);
const OPEN_SECS = Number(process.env.OPEN_SECS ?? 320);
const FAUCET = "https://pm-amm-devnet.vercel.app/api/faucet";
const PROGRAM_ID = new PublicKey("5JWBKkb4MbkF1TQSMrDWHM5qmUwCT1oZkoFCq2wBfrVt");
const PYTH_PUSH = new PublicKey("pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT");
const SOL_USD = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";
const U = (n: number) => BigInt(Math.round(n * 1e6)); // mUSDC has 6 decimals

const conn = new Connection(RPC, "confirmed");
const sdk = new MarkCalls(DEVNET_MUSDC, PROGRAM_ID);
const load = (name: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path.join(KEYS, `${name}.json`), "utf8"))));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const link = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
const acct = (k: PublicKey) => `https://explorer.solana.com/address/${k.toBase58()}?cluster=devnet`;

type Step = { step: string; sig: string };
const steps: Step[] = [];
const notes: string[] = [];

async function send(step: string, ixs: TransactionInstruction[], signers: Keypair[], cu = 600_000) {
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: cu }), ...ixs);
  for (let attempt = 1; ; attempt++) {
    try {
      const sig = await sendAndConfirmTransaction(conn, tx, signers, { commitment: "confirmed" });
      steps.push({ step, sig });
      console.log(`  ok  ${step}\n      ${link(sig)}`);
      return sig;
    } catch (e: any) {
      const logs: string[] | undefined = e?.logs ?? e?.transactionLogs;
      const transient = /blockhash|timed out|429|fetch failed|ECONNRESET/i.test(String(e?.message));
      if (transient && attempt < 4) { await sleep(2000 * attempt); continue; }
      console.error(`  FAIL ${step}: ${e?.message}\n${(logs ?? []).slice(-12).join("\n")}`);
      throw e;
    }
  }
}

async function chainNow(): Promise<number> {
  const slot = await conn.getSlot("confirmed");
  return (await conn.getBlockTime(slot)) ?? Math.floor(Date.now() / 1000);
}

async function tokenBalance(owner: PublicKey, mint: PublicKey): Promise<bigint> {
  try { return (await getAccount(conn, sdk.ata(owner, mint))).amount; } catch { return 0n; }
}

async function ensureMusdc(kp: Keypair, need: bigint) {
  if ((await tokenBalance(kp.publicKey, DEVNET_MUSDC)) >= need) return;
  const r = await fetch(FAUCET, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wallet: kp.publicKey.toBase58() }) });
  const j: any = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(`mUSDC faucet refused ${kp.publicKey.toBase58()}: ${JSON.stringify(j)}`);
  console.log(`  faucet: 1000 mUSDC -> ${kp.publicKey.toBase58()}  ${link(j.signature)}`);
  for (let i = 0; i < 20 && (await tokenBalance(kp.publicKey, DEVNET_MUSDC)) < need; i++) await sleep(1500);
}

async function freshMarketId(): Promise<bigint> {
  for (;;) {
    const id = (BigInt(Date.now()) << 16n) | BigInt(Math.floor(Math.random() * 65536));
    if (!(await conn.getAccountInfo(sdk.keys(id).market))) return id;
  }
}

/** Decode the Pyth PriceUpdateV2 posted by the push oracle (Full verification -> 1-byte enum). */
function decodePriceUpdate(d: Buffer) {
  const base = d[40] === 1 ? 41 : 42;
  return {
    price: d.readBigInt64LE(base + 32), conf: d.readBigUInt64LE(base + 40), expo: d.readInt32LE(base + 48),
    publishTime: Number(d.readBigInt64LE(base + 52)), prevPublishTime: Number(d.readBigInt64LE(base + 60)),
  };
}
function pythFeedAccount(feedHex: string, shard = 0) {
  const s = Buffer.alloc(2); s.writeUInt16LE(shard);
  return PublicKey.findProgramAddressSync([s, Buffer.from(feedHex, "hex")], PYTH_PUSH)[0];
}

async function main() {
  const deployer = load("devnet-deployer"), judge = load("devnet-judge");
  const yesTrader = load("devnet-trader-yes"), noTrader = load("devnet-trader-no");
  console.log(`RPC ${RPC}\nprogram ${PROGRAM_ID.toBase58()}\ndeployer ${deployer.publicKey.toBase58()}`);

  const prog = await conn.getAccountInfo(PROGRAM_ID);
  if (!prog?.executable) throw new Error(`Mark is not deployed at ${PROGRAM_ID.toBase58()} on this cluster. Deploy first (docs/devnet-demo.md).`);
  const sol = (await conn.getBalance(deployer.publicKey)) / LAMPORTS_PER_SOL;
  console.log(`deployer balance ${sol} SOL`);
  if (sol < 0.25) throw new Error("deployer needs at least ~0.25 SOL for the demo");

  // Gas for the other wallets (ATA rent + fees).
  const topUp: TransactionInstruction[] = [];
  for (const [kp, want] of [[judge, 0.01], [yesTrader, 0.03], [noTrader, 0.03]] as const) {
    const bal = await conn.getBalance(kp.publicKey);
    if (bal < want * LAMPORTS_PER_SOL) topUp.push(SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: kp.publicKey, lamports: Math.round(want * LAMPORTS_PER_SOL) - bal }));
  }
  if (topUp.length) await send("fund judge and traders with SOL", topUp, [deployer], 50_000);
  for (const [kp, need] of [[deployer, U(300)], [yesTrader, U(60)], [noTrader, U(40)]] as const) await ensureMusdc(kp, need);

  // ---- 1. Launch ----
  const now = await chainNow();
  const judgeId = await freshMarketId();
  const judgeEnd = now + OPEN_SECS;
  console.log(`\n[launch] judge call ${judgeId} (deadline ${new Date(judgeEnd * 1000).toISOString()})`);
  const launchJudge = await send("launch judge call", [await sdk.launch(deployer.publicKey, {
    marketId: judgeId, endTs: judgeEnd, name: "Mark devnet demo: judge call", initialPriceBps: 5000, rule: judgeRule([judge.publicKey]),
  })], [deployer]);

  const feedAcc = pythFeedAccount(SOL_USD);
  const priceCalls: { id: bigint; endTs: number; strike: bigint; launch: string; settle?: string }[] = [];
  if (PRICE_CALLS > 0) {
    const p = decodePriceUpdate((await conn.getAccountInfo(feedAcc))!.data);
    // Strike in cents at the current price, so the call is near 50/50. YES if SOL/USD >= strike.
    const strike = (p.price * 100n) / 10n ** BigInt(-p.expo);
    const base = (await chainNow()) + OPEN_SECS + 20;
    for (let i = 0; i < PRICE_CALLS; i++) {
      const id = await freshMarketId();
      const endTs = base + i; // consecutive seconds: more chances that a push update lands exactly on a deadline
      console.log(`\n[launch] price call ${id}: SOL/USD >= $${Number(strike) / 100} at ${new Date(endTs * 1000).toISOString()}`);
      const sig = await send(`launch price call #${i + 1} (SOL/USD >= $${Number(strike) / 100})`, [await sdk.launch(deployer.publicKey, {
        marketId: id, endTs, name: `SOL >= $${Number(strike) / 100}`, initialPriceBps: 5000,
        rule: { price: { feedId: [...Buffer.from(SOL_USD, "hex")], strike: new BN(strike.toString()), strikeExpo: -2, above: true } },
      })], [deployer]);
      priceCalls.push({ id, endTs, strike, launch: sig });
    }
  }

  // ---- 2. Liquidity + trades ----
  console.log("\n[liquidity + trades]");
  await send("deposit 200 mUSDC liquidity (judge call)", [await sdk.depositLiquidity(deployer.publicKey, judgeId, U(200))], [deployer]);
  await send("trader A buys YES for 50 mUSDC", await sdk.swap(yesTrader.publicKey, judgeId, "usdcToYes", U(50), 1n), [yesTrader]);
  await send("trader B buys NO for 30 mUSDC", await sdk.swap(noTrader.publicKey, judgeId, "usdcToNo", U(30), 1n), [noTrader]);
  if (priceCalls[0]) {
    await send("deposit 50 mUSDC liquidity (price call)", [await sdk.depositLiquidity(deployer.publicKey, priceCalls[0].id, U(50))], [deployer]);
    await send("trader A buys YES for 5 mUSDC (price call)", await sdk.swap(yesTrader.publicKey, priceCalls[0].id, "usdcToYes", U(5), 1n), [yesTrader]);
  }

  // ---- 3. Judge settles after the deadline ----
  for (let t = await chainNow(); t < judgeEnd; t = await chainNow()) {
    process.stdout.write(`\r  waiting for the judge deadline: ${judgeEnd - t}s   `);
    await sleep(Math.min(15_000, (judgeEnd - t) * 1000 + 1000));
  }
  console.log("\n[settle] judge votes YES");
  const judgeSig = await send("judge votes YES (settles the pm-AMM market via Mark's PDA)", [await sdk.judge(judge.publicKey, judgeId, "yes")], [judge]);

  // ---- 4. Claims ----
  const k = sdk.keys(judgeId);
  const yesBal = await tokenBalance(yesTrader.publicKey, k.yes);
  await send(`trader A claims winnings (${Number(yesBal) / 1e6} YES -> mUSDC)`, [await sdk.claimWinnings(yesTrader.publicKey, judgeId, yesBal)], [yesTrader]);
  const feesBefore = await tokenBalance(k.auth, DEVNET_MUSDC);
  await send(`caller claims fees (${Number(feesBefore) / 1e6} mUSDC: 80% caller, 20% treasury)`, await sdk.claimFees(deployer.publicKey, judgeId), [deployer]);

  // ---- 5. Price call(s): settle from the sponsored Pyth push feed if its first post-deadline update qualifies ----
  if (priceCalls.length) {
    const last = priceCalls[priceCalls.length - 1].endTs;
    console.log(`\n[settle] price call(s): watching Pyth push feed ${feedAcc.toBase58()}`);
    for (let t = await chainNow(); t < priceCalls[0].endTs - 2; t = await chainNow()) await sleep(Math.min(10_000, (priceCalls[0].endTs - t - 2) * 1000));
    let seen = 0;
    const deadline = Date.now() + 180_000;
    while (priceCalls.some((c) => !c.settle) && Date.now() < deadline) {
      const p = decodePriceUpdate((await conn.getAccountInfo(feedAcc))!.data);
      if (p.publishTime !== seen) {
        seen = p.publishTime;
        for (const c of priceCalls) {
          if (c.settle || p.publishTime < c.endTs) continue;
          if (p.prevPublishTime < c.endTs) {
            c.settle = await send(`settle price call ${c.id} from Pyth (publish ${p.publishTime}, price ${Number(p.price) * 10 ** p.expo})`, [await sdk.settle(deployer.publicKey, c.id, feedAcc)], [deployer]);
          } else {
            c.settle = "missed";
            notes.push(`Price call ${c.id} (deadline ${c.endTs}): the first push update after the deadline had publish_time ${p.publishTime}, prev_publish_time ${p.prevPublishTime}. ` +
              "Mark accepts only the first Pyth update at or after the deadline (prev < end_ts <= publish). The sponsored devnet push feed posts roughly every 30 s and its prev_publish_time is the Pythnet tick 1 s earlier, so it qualifies only if a push lands exactly on end_ts. Settling otherwise needs a Hermes update for end_ts posted through the Pyth receiver; Hermes was not reachable from this machine. The call stays open and resolves to its default (NO) via expire_call after the 7-day grace.");
            const simTx = new Transaction().add(await sdk.settle(deployer.publicKey, c.id, feedAcc));
            simTx.feePayer = deployer.publicKey;
            const sim = await conn.simulateTransaction(simTx);
            console.log(`  price call ${c.id}: not settleable from the push feed (simulated: ${JSON.stringify(sim.value.err)}; ${sim.value.logs?.find((l) => /Error Code/.test(l)) ?? ""})`);
          }
        }
        if (priceCalls.every((c) => c.settle) || p.publishTime > last + 120) break;
      }
      await sleep(800);
    }
  }

  // ---- Report ----
  // The deploy is the oldest transaction that touches the program id.
  let deploySig: string | undefined, before: string | undefined;
  for (;;) {
    const page = await conn.getSignaturesForAddress(PROGRAM_ID, { limit: 1000, before });
    if (!page.length) break;
    deploySig = page[page.length - 1].signature; before = deploySig;
    if (page.length < 1000) break;
  }
  const md = [
    "# Mark on Solana devnet: live demo",
    "",
    `Run: ${new Date().toISOString()} against ${RPC} with \`scripts/devnet-demo.ts\`.`,
    "",
    "## Deploy",
    "",
    deploySig ? `Program deployed to devnet in [${deploySig.slice(0, 16)}…](${link(deploySig)}).` : "Deploy signature not found.",
    "",
    "## Accounts",
    "",
    `- Mark program: [\`${PROGRAM_ID.toBase58()}\`](${acct(PROGRAM_ID)}) (built with \`scripts/build.sh --devnet\`, collateral = devnet mUSDC \`${DEVNET_MUSDC.toBase58()}\`)`,
    `- pm-AMM program: [\`${PM_AMM_ID.toBase58()}\`](${acct(PM_AMM_ID)})`,
    `- Caller / LP: \`${deployer.publicKey.toBase58()}\`; judge: \`${judge.publicKey.toBase58()}\`; trader A (YES): \`${yesTrader.publicKey.toBase58()}\`; trader B (NO): \`${noTrader.publicKey.toBase58()}\``,
    `- Judge call: market id ${judgeId}, Call [\`${k.call.toBase58()}\`](${acct(k.call)}), pm-AMM market [\`${k.market.toBase58()}\`](${acct(k.market)})`,
    ...priceCalls.map((c) => `- Price call: market id ${c.id}, SOL/USD >= $${Number(c.strike) / 100} at ${new Date(c.endTs * 1000).toISOString()}, Call [\`${sdk.keys(c.id).call.toBase58()}\`](${acct(sdk.keys(c.id).call)}), oracle \`${feedAcc.toBase58()}\` (Pyth push feed, shard 0)`),
    "",
    "## Transactions",
    "",
    "| Step | Signature |",
    "| --- | --- |",
    ...steps.map((s) => `| ${s.step} | [${s.sig.slice(0, 16)}…](${link(s.sig)}) |`),
    "",
    `Judge call resolved YES by the judge's vote (${link(judgeSig)}); launch ${link(launchJudge)}.`,
    ...(notes.length ? ["", "## Notes", "", ...notes.map((n) => `- ${n}`)] : []),
    "",
  ].join("\n");
  const out = path.join(here, "..", "docs", "devnet-demo.md");
  fs.writeFileSync(out, md);
  console.log(`\nwrote ${out}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
