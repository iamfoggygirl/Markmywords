/**
 * Mark v2 end-to-end: our program as the trustless authority of REAL pm-AMM markets.
 * Runs the sponsor's compiled pm-AMM program (tests/fixtures/pm_amm.so, built from source,
 * MIT) next to ours in LiteSVM. Metaplex metadata is replaced by a no-op stand-in.
 * The program under test is the default build (target/deploy/mark.so): its only collateral is
 * mainnet USDC, so `setup` materialises a test-controlled mint at that address.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BorshAccountsCoder, Program, type Idl } from "@anchor-lang/core";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import BN from "bn.js";
import { Env, USDC } from "./harness.js";
import markIdl from "../sdk/src/idl/mark.json" with { type: "json" };
import { GRACE_SECS, MAINNET_USDC, MarkCalls, judgeRule, type CallRule } from "../sdk/src/calls.js";
import { PUMP_PROGRAM_ID, pumpCurve } from "../sdk/src/pdas.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const PM = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const METAPLEX = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
const DAO = new PublicKey("4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph");
const pmIdl = JSON.parse(readFileSync(path.join(here, "fixtures", "pm_amm.json"), "utf8")) as Idl;
const mark = new Program(markIdl as Idl, {} as never);
const pm = new Program(pmIdl, {} as never);
const pmCoder = new BorshAccountsCoder(pmIdl);
const sdk = new MarkCalls(MAINNET_USDC);
const FEED = new Uint8Array(32).fill(9);
const SOL = BigInt(LAMPORTS_PER_SOL);
const le = (n: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(n); return b; };
const pda = (seeds: (Buffer | Uint8Array)[], prog: PublicKey) => PublicKey.findProgramAddressSync(seeds, prog)[0];

function setup() {
  const env = new Env(mark.programId);
  env.svm.addProgramFromFile(PM, path.join(here, "fixtures", "pm_amm.so"));
  env.svm.addProgramFromFile(METAPLEX, path.join(here, "fixtures", "metadata_stub.so"));
  env.installMint(MAINNET_USDC);
  return env;
}

function keys(env: Env, id: bigint) {
  const market = pda([Buffer.from("market"), le(id)], PM);
  return {
    id,
    call: pda([Buffer.from("call"), le(id)], mark.programId),
    auth: pda([Buffer.from("auth"), le(id)], mark.programId),
    market,
    yes: pda([Buffer.from("yes_mint"), market.toBuffer()], PM),
    no: pda([Buffer.from("no_mint"), market.toBuffer()], PM),
    vault: pda([Buffer.from("vault"), market.toBuffer()], PM),
  };
}

type LaunchOpts = { secs?: number; defaultYes?: boolean | null; curve?: PublicKey | null; mint?: PublicKey };
async function launch(env: Env, caller: Keypair, id: bigint, rule: object, o: LaunchOpts = {}) {
  const k = keys(env, id);
  const pumpMint: PublicKey | undefined = (rule as any).launchpad?.pumpMint;
  const ix = await mark.methods
    .launchCall({
      marketId: new BN(id.toString()), endTs: new BN((env.now + BigInt(o.secs ?? 3600)).toString()), name: "SOL above $300 on 1 March?",
      initialPriceBps: 3400, rule, defaultYes: o.defaultYes ?? null, fundLamports: new BN(0.1 * LAMPORTS_PER_SOL),
    })
    .accountsStrict({
      caller: caller.publicKey, call: k.call, auth: k.auth, pmMarket: k.market, collateralMint: o.mint ?? env.mint,
      yesMint: k.yes, noMint: k.no, vault: k.vault,
      yesMetadata: pda([Buffer.from("metadata"), METAPLEX.toBuffer(), k.yes.toBuffer()], METAPLEX),
      noMetadata: pda([Buffer.from("metadata"), METAPLEX.toBuffer(), k.no.toBuffer()], METAPLEX),
      tokenMetadataProgram: METAPLEX, pmAmmProgram: PM, systemProgram: SystemProgram.programId, tokenProgram: TOKEN_PROGRAM_ID, rent: SYSVAR_RENT_PUBKEY,
      launchpadCurve: (o.curve !== undefined ? o.curve : pumpMint ? pumpCurve(pumpMint) : null) ?? mark.programId,
    })
    .instruction();
  env.send([ix], [caller], 1_000_000);
  return k;
}
const launchFails = (p: Promise<unknown>, code: string, why: string) =>
  assert.rejects(p, (e: any) => new RegExp(code).test(e.logs ?? e.message), why);

const ata = (owner: PublicKey, mint: PublicKey) => getAssociatedTokenAddressSync(mint, owner, true);
function ensureAta(env: Env, owner: PublicKey, mint: PublicKey) {
  env.send([createAssociatedTokenAccountIdempotentInstruction(env.admin.publicKey, ata(owner, mint), owner, mint)], [env.admin]);
  return ata(owner, mint);
}

async function deposit(env: Env, k: ReturnType<typeof keys>, lp: Keypair, amount: bigint) {
  const ix = await pm.methods.depositLiquidity(new BN(amount.toString())).accountsStrict({
    signer: lp.publicKey, market: k.market, collateralMint: env.mint, vault: k.vault, userCollateral: ata(lp.publicKey, env.mint),
    lpPosition: pda([Buffer.from("lp"), k.market.toBuffer(), lp.publicKey.toBuffer()], PM), systemProgram: SystemProgram.programId, tokenProgram: TOKEN_PROGRAM_ID,
  }).instruction();
  env.send([ix], [lp], 1_000_000);
}

async function buy(env: Env, k: ReturnType<typeof keys>, who: Keypair, side: "yes" | "no", amount: bigint) {
  ensureAta(env, who.publicKey, k.yes); ensureAta(env, who.publicKey, k.no);
  const dao = ensureAta(env, DAO, env.mint);
  const creator = ensureAta(env, k.auth, env.mint);
  const ix = await pm.methods.swap(side === "yes" ? { usdcToYes: {} } : { usdcToNo: {} }, new BN(amount.toString()), new BN(1)).accountsStrict({
    signer: who.publicKey, market: k.market, collateralMint: env.mint, yesMint: k.yes, noMint: k.no, vault: k.vault,
    userCollateral: ata(who.publicKey, env.mint), userYes: ata(who.publicKey, k.yes), userNo: ata(who.publicKey, k.no), daoUsdc: dao, creatorUsdc: creator, tokenProgram: TOKEN_PROGRAM_ID,
  }).instruction();
  env.send([ix], [who], 1_400_000);
}

const settleIx = (k: ReturnType<typeof keys>, cranker: PublicKey, oracle: PublicKey) =>
  mark.methods.settleCall().accountsStrict({ cranker, call: k.call, auth: k.auth, pmMarket: k.market, oracle, pmAmmProgram: PM }).instruction();
const pmMarket = (env: Env, k: ReturnType<typeof keys>) => pmCoder.decode("Market", Buffer.from(env.svm.getAccount(k.market)!.data));
const callAcc = (env: Env, k: ReturnType<typeof keys>) => mark.coder.accounts.decode("call", Buffer.from(env.svm.getAccount(k.call)!.data));
const priceRule = (above = true) => ({ price: { feedId: Array.from(FEED), strike: new BN(300), strikeExpo: 0, above } });
const resolvedYes = (env: Env, k: ReturnType<typeof keys>) => {
  const m = pmMarket(env, k);
  assert.equal(m.resolved, true, "pm-AMM market resolved");
  return callAcc(env, k).yesWon as boolean;
};

test("a price call creates a real pm-AMM market owned only by Mark, trades, settles from Pyth and pays out", async () => {
  const env = setup();
  const caller = env.user(), trader = env.user(), lp = caller;
  env.fund(caller.publicKey, USDC(2_000)); env.fund(trader.publicKey, USDC(500));
  const k = await launch(env, caller, 1n, priceRule());

  const m = pmMarket(env, k);
  assert.ok(m.authority.equals(k.auth), "pm-AMM authority is the Mark PDA, not the caller");
  const c = callAcc(env, k);
  assert.equal(c.caller.toBase58(), caller.publicKey.toBase58());
  assert.equal(c.collateralMint.toBase58(), MAINNET_USDC.toBase58(), "collateral recorded on the call");
  assert.equal(c.defaultYes, false, "default outcome is NO unless chosen");

  await deposit(env, k, lp, USDC(1_000));
  await buy(env, k, trader, "yes", USDC(100));
  const yesCoins = env.balance(ata(trader.publicKey, k.yes));
  assert.ok(yesCoins > USDC(100), `$100 at about 34c buys more than 100 YES coins (got ${yesCoins})`);

  // Nobody can resolve the pm-AMM market directly, not even the caller.
  const direct = await pm.methods.resolveMarket({ yes: {} }).accountsStrict({ signer: caller.publicKey, market: k.market }).instruction();
  env.advance(3601);
  env.fails([direct], [caller], "Unauthorized");

  const good = env.pythUpdate(FEED, 312_0000_0000n, -8, env.now - 1n);
  const cranker = env.user();
  env.send([await settleIx(k, cranker.publicKey, good)], [cranker], 1_000_000);
  assert.equal(resolvedYes(env, k), true);
  env.fails([await settleIx(k, cranker.publicKey, good)], [cranker], "OutcomeAlreadyKnown");

  // Winner redeems every YES coin for exactly 1 USDC.
  const before = env.balance(ata(trader.publicKey, env.mint));
  const claim = await pm.methods.claimWinnings(new BN(yesCoins.toString())).accountsStrict({
    signer: trader.publicKey, market: k.market, collateralMint: env.mint, yesMint: k.yes, noMint: k.no, vault: k.vault,
    userYes: ata(trader.publicKey, k.yes), userNo: ata(trader.publicKey, k.no), userCollateral: ata(trader.publicKey, env.mint), tokenProgram: TOKEN_PROGRAM_ID,
  }).instruction();
  env.send([claim], [trader], 1_000_000);
  assert.equal(env.balance(ata(trader.publicKey, env.mint)) - before, yesCoins, "cash: each winning coin pays $1");

  // The caller's half of the 2% fee is split 80% caller / 20% protocol treasury.
  const feeAcc = ata(k.auth, env.mint), fees = env.balance(feeAcc);
  assert.equal(fees, USDC(1), "half of the 2% fee on $100 = $1");
  const stranger = env.user(), sidekick = env.user();
  env.fund(stranger.publicKey, 1n); env.fund(sidekick.publicKey, 1n);
  const treasuryAta = ensureAta(env, sdk.treasury, env.mint);
  const strangerIx = await mark.methods.claimCallFees().accountsStrict({
    caller: stranger.publicKey, call: k.call, auth: k.auth, feeAccount: feeAcc, destination: ata(stranger.publicKey, env.mint),
    treasury: sdk.treasury, treasuryAccount: treasuryAta, tokenProgram: TOKEN_PROGRAM_ID,
  }).instruction();
  env.fails([strangerIx], [stranger], "NotCreator");
  // The treasury must be the program's ["treasury"] PDA, not a wallet the caller picks.
  const selfDeal = await mark.methods.claimCallFees().accountsStrict({
    caller: caller.publicKey, call: k.call, auth: k.auth, feeAccount: feeAcc, destination: ata(caller.publicKey, env.mint),
    treasury: sidekick.publicKey, treasuryAccount: ata(sidekick.publicKey, env.mint), tokenProgram: TOKEN_PROGRAM_ID,
  }).instruction();
  env.fails([selfDeal], [caller], "ConstraintSeeds");
  const wrongOwner = await mark.methods.claimCallFees().accountsStrict({
    caller: caller.publicKey, call: k.call, auth: k.auth, feeAccount: feeAcc, destination: ata(caller.publicKey, env.mint),
    treasury: sdk.treasury, treasuryAccount: ata(sidekick.publicKey, env.mint), tokenProgram: TOKEN_PROGRAM_ID,
  }).instruction();
  env.fails([wrongOwner], [caller], "ConstraintTokenOwner");
  const dest = ata(caller.publicKey, env.mint), was = env.balance(dest);
  env.send(await sdk.claimFees(caller.publicKey, 1n), [caller]);
  assert.equal(env.balance(dest) - was, USDC(0.8), "caller gets 80%");
  assert.equal(env.balance(ata(sdk.treasury, env.mint)), USDC(0.2), "treasury gets 20%");
  assert.equal(env.balance(feeAcc), 0n);
  env.fails(await sdk.claimFees(caller.publicKey, 1n), [caller], "NothingToClaim");
});

test("a price call cannot settle early, from the wrong feed, or with a wide confidence band", async () => {
  const env = setup();
  const caller = env.user();
  const k = await launch(env, caller, 2n, priceRule(false));
  const early = env.pythUpdate(FEED, 250_0000_0000n, -8, env.now);
  env.fails([await settleIx(k, caller.publicKey, early)], [caller], "TooSoon");
  env.advance(3601);
  const wrong = env.pythUpdate(new Uint8Array(32).fill(1), 250_0000_0000n, -8, env.now);
  env.fails([await settleIx(k, caller.publicKey, wrong)], [caller], "WrongFeed");
  const wide = env.pythUpdate(FEED, 250_0000_0000n, -8, env.now, { conf: 5_0000_0000n });
  env.fails([await settleIx(k, caller.publicKey, wide)], [caller], "PriceTooUncertain");
  const unverified = env.pythUpdate(FEED, 250_0000_0000n, -8, env.now, { full: false });
  env.fails([await settleIx(k, caller.publicKey, unverified)], [caller], "UnverifiedPrice");
  const fake = env.pythUpdate(FEED, 250_0000_0000n, -8, env.now, { owner: Keypair.generate().publicKey });
  env.fails([await settleIx(k, caller.publicKey, fake)], [caller], "BadOracleAccount");
  // A later tick cannot be cherry-picked: only the first update after the deadline counts.
  const end = env.now - 1n;
  const cherry = env.pythUpdate(FEED, 250_0000_0000n, -8, env.now, { prev: env.now - 1n });
  env.advance(1);
  env.fails([await settleIx(k, caller.publicKey, cherry)], [caller], "NotFirstPrice");
  const ok = env.pythUpdate(FEED, 250_0000_0000n, -8, end + 1n, { prev: end - 1n });
  env.send([await settleIx(k, caller.publicKey, ok)], [caller], 1_000_000);
  assert.equal(resolvedYes(env, k), true, "below $300 with above=false resolves YES");
});

test("a feed pause across the deadline still settles from the first update after it", async () => {
  const env = setup();
  const caller = env.user();
  const k = await launch(env, caller, 3n, priceRule());
  const end = env.now + 3600n;
  env.advance(3600 + 6 * 3600); // the feed was silent for six hours after the deadline
  // Its second update after the pause is still refused: uniqueness holds without an upper window.
  const second = env.pythUpdate(FEED, 290_0000_0000n, -8, end + 6n * 3600n + 1n, { prev: end + 6n * 3600n });
  env.fails([await settleIx(k, caller.publicKey, second)], [caller], "NotFirstPrice");
  const first = env.pythUpdate(FEED, 310_0000_0000n, -8, end + 6n * 3600n, { prev: end - 30n });
  env.send([await settleIx(k, caller.publicKey, first)], [caller], 1_000_000);
  assert.equal(resolvedYes(env, k), true);
});

test("launch enforces the collateral allowlist and the 301-second minimum", async () => {
  const env = setup();
  const caller = env.user();
  // Any other mint, even a perfectly valid one, is refused (audit M3).
  env.createUsdc();
  await launchFails(launch(env, caller, 10n, priceRule(), { mint: env.usdcMint.publicKey }), "BadCollateral", "non-USDC collateral");
  await launchFails(launch(env, caller, 10n, priceRule(), { secs: 300 }), "BadTimes", "the pm-AMM needs more than 300 seconds");
  await launch(env, caller, 10n, priceRule(), { secs: 301 });
  assert.equal(callAcc(env, keys(env, 10n)).endTs.toString(), (env.now + 301n).toString());
});

test("launchpad launch validates the bonding curve, its distance to graduation and the 72h limit", async () => {
  const env = setup();
  const caller = env.user();
  const token = Keypair.generate().publicKey;
  const rule = { launchpad: { pumpMint: token } };
  await launchFails(launch(env, caller, 20n, rule), "BadOracleAccount|AccountNotInitialized|BadOracle", "no bonding curve: not a launchpad mint");
  await launchFails(launch(env, caller, 20n, rule, { curve: null }), "BadOracleAccount", "curve account missing");
  env.setPumpCurve(token, false, { owner: Keypair.generate().publicKey });
  await launchFails(launch(env, caller, 20n, rule), "BadOracleAccount", "curve not owned by the launchpad program");
  const elsewhere = env.setPumpCurve(token, false, { at: Keypair.generate().publicKey });
  await launchFails(launch(env, caller, 20n, rule, { curve: elsewhere }), "BadOracleAccount", "curve not at the mint's PDA");
  env.setPumpCurve(token, false, { disc: "account:Global" });
  await launchFails(launch(env, caller, 20n, rule), "OracleDecode", "wrong discriminator");
  env.setPumpCurve(token, true);
  await launchFails(launch(env, caller, 20n, rule), "OutcomeAlreadyKnown", "already graduated");
  env.setPumpCurve(token, false, { realSol: 45n * SOL + 1n });
  await launchFails(launch(env, caller, 20n, rule), "CurveNearGraduation", "less than 40 SOL left to raise");
  env.setPumpCurve(token, false, { realSol: 45n * SOL });
  await launchFails(launch(env, caller, 20n, rule, { secs: 72 * 3600 + 1 }), "LaunchpadTooLong", "over 72 hours");
  await launchFails(launch(env, caller, 20n, rule, { defaultYes: true }), "BadParams", "a launchpad result is always provable");
  await launch(env, caller, 20n, rule, { secs: 72 * 3600 });
  assert.ok(pumpCurve(token) && PUMP_PROGRAM_ID);
});

test("a launchpad call is YES only if graduation was observed before the deadline (audit M2)", async () => {
  const env = setup();
  const caller = env.user(), cranker = env.user();
  const early = Keypair.generate().publicKey, late = Keypair.generate().publicKey;
  env.setPumpCurve(early, false, { realSol: 10n * SOL });
  env.setPumpCurve(late, false, { realSol: 10n * SOL });
  const a = await launch(env, caller, 30n, { launchpad: { pumpMint: early } });
  const b = await launch(env, caller, 31n, { launchpad: { pumpMint: late } });

  env.fails([await sdk.observeGraduation(cranker.publicKey, 30n, early)], [cranker], "NotGraduated");
  env.fails([await sdk.observeGraduation(cranker.publicKey, 30n, late)], [cranker], "BadOracleAccount");
  env.advance(1800);
  env.setPumpCurve(early, true);
  env.send([await sdk.observeGraduation(cranker.publicKey, 30n, early)], [cranker]);
  assert.equal(callAcc(env, a).graduatedAt.toString(), env.now.toString());
  env.fails([await sdk.observeGraduation(cranker.publicKey, 30n, early)], [cranker], "OutcomeAlreadyKnown");
  env.fails([await sdk.settle(cranker.publicKey, 30n)], [cranker], "TooSoon");

  env.advance(1801);
  // The other token graduates only after the deadline: too late to observe, so it resolves NO.
  env.setPumpCurve(late, true);
  env.fails([await sdk.observeGraduation(cranker.publicKey, 31n, late)], [cranker], "DeadlinePassed");
  env.send([await sdk.settle(cranker.publicKey, 30n)], [cranker], 1_000_000);
  env.send([await sdk.settle(cranker.publicKey, 31n)], [cranker], 1_000_000);
  assert.equal(resolvedYes(env, a), true, "graduated in time: YES");
  assert.equal(resolvedYes(env, b), false, "graduated after the deadline: NO");
  env.fails([await sdk.observeGraduation(cranker.publicKey, 30n, early)], [cranker], "DeadlinePassed");
  env.fails([await sdk.observeGraduation(cranker.publicKey, 1n, early)], [cranker], "AccountNotInitialized");
});

test("a single judge (1 of 1) settles a friend bet; nobody else can, and the caller can't judge", async () => {
  const env = setup();
  const alice = env.user(), judge = env.user(), mallory = env.user();
  await launchFails(launch(env, alice, 40n, judgeRule([alice.publicKey])), "BadParams", "you can't judge your own bet");
  const k = await launch(env, alice, 41n, judgeRule([judge.publicKey]));
  env.fails([await sdk.judge(judge.publicKey, 41n, "yes")], [judge], "TooSoon");
  env.advance(3601);
  env.fails([await sdk.judge(mallory.publicKey, 41n, "yes")], [mallory], "NotJudge");
  env.fails([await settleIx(k, mallory.publicKey, k.call)], [mallory], "WrongRule");
  env.fails([await sdk.expire(mallory.publicKey, 41n)], [mallory], "GraceNotOver");
  env.send([await sdk.judge(judge.publicKey, 41n, false)], [judge], 1_000_000);
  assert.equal(resolvedYes(env, k), false);
  env.fails([await sdk.judge(judge.publicKey, 41n, "yes")], [judge], "OutcomeAlreadyKnown");
});

test("three witnesses: distinct, not the caller, each votes once, majority settles", async () => {
  const env = setup();
  const caller = env.user(), [a, b, c] = [env.user(), env.user(), env.user()];
  await launchFails(launch(env, caller, 50n, judgeRule([a.publicKey, a.publicKey, c.publicKey])), "BadParams", "duplicate witness");
  await launchFails(launch(env, caller, 50n, judgeRule([a.publicKey, caller.publicKey, c.publicKey])), "BadParams", "caller as witness");
  const minority: CallRule = { judge: { judges: [a.publicKey, b.publicKey, c.publicKey], count: 3, threshold: 1 } };
  await launchFails(launch(env, caller, 50n, minority), "BadParams", "threshold must be a majority");
  const k = await launch(env, caller, 50n, judgeRule([a.publicKey, b.publicKey, c.publicKey]));
  const rule = callAcc(env, k).rule.judge;
  assert.equal(rule.count, 3);
  assert.equal(rule.threshold, 2);
  env.advance(3601);
  env.send([await sdk.judge(a.publicKey, 50n, "yes")], [a]);
  env.fails([await sdk.judge(a.publicKey, 50n, "no")], [a], "AlreadyVoted");
  env.send([await sdk.judge(b.publicKey, 50n, "no")], [b]);
  assert.equal(pmMarket(env, k).resolved, false, "1-1: not settled yet");
  assert.deepEqual(Array.from(callAcc(env, k).votes), [2, 1, 0]);
  env.send([await sdk.judge(c.publicKey, 50n, "yes")], [c], 1_000_000);
  assert.equal(resolvedYes(env, k), true, "2 of 3 said YES");
});

test("a VOID vote ('can't tell') counts toward the launch default", async () => {
  const env = setup();
  const caller = env.user(), [a, b, c] = [env.user(), env.user(), env.user()];
  const witnesses = judgeRule([a.publicKey, b.publicKey, c.publicKey]);
  const no = await launch(env, caller, 60n, witnesses);
  const yes = await launch(env, caller, 61n, witnesses, { defaultYes: true });
  env.advance(3601);
  env.send([await sdk.judge(a.publicKey, 60n, "void")], [a]);
  env.send([await sdk.judge(b.publicKey, 60n, "no")], [b], 1_000_000);
  assert.equal(resolvedYes(env, no), false, "VOID + NO reach the threshold for the NO default");
  env.send([await sdk.judge(a.publicKey, 61n, "void")], [a]);
  env.send([await sdk.judge(b.publicKey, 61n, "void")], [b], 1_000_000);
  assert.equal(resolvedYes(env, yes), true, "two VOIDs apply the YES default");
  assert.equal(callAcc(env, yes).expired, false, "decided by the witnesses, not by expiry");
});

test("expire_call: after 7 days an unprovable call resolves to its launch default, and only then", async () => {
  const env = setup();
  const caller = env.user(), cranker = env.user(), [a, b] = [env.user(), env.user()];
  const price = await launch(env, caller, 70n, priceRule());
  const priceYes = await launch(env, caller, 71n, priceRule(), { defaultYes: true });
  const split = await launch(env, caller, 72n, judgeRule([a.publicKey, b.publicKey]));
  const end = env.now + 3600n;

  env.advance(3600 + GRACE_SECS - 1);
  env.fails([await sdk.expire(cranker.publicKey, 70n)], [cranker], "GraceNotOver");
  // Witnesses split 1-1 on a 2-of-2 call: no result is possible.
  env.send([await sdk.judge(a.publicKey, 72n, "yes")], [a]);
  env.send([await sdk.judge(b.publicKey, 72n, "no")], [b]);

  env.advance(1);
  // Once the grace period is over, a late proof can no longer race the default.
  const late = env.pythUpdate(FEED, 312_0000_0000n, -8, end + 10n, { prev: end - 1n });
  env.fails([await settleIx(price, cranker.publicKey, late)], [cranker], "SettleWindowClosed");
  env.send([await sdk.expire(cranker.publicKey, 70n)], [cranker], 1_000_000);
  env.send([await sdk.expire(cranker.publicKey, 71n)], [cranker], 1_000_000);
  env.send([await sdk.expire(cranker.publicKey, 72n)], [cranker], 1_000_000);
  assert.equal(resolvedYes(env, price), false, "can't be proven: NO by default");
  assert.equal(resolvedYes(env, priceYes), true, "the caller chose YES as the default");
  assert.equal(resolvedYes(env, split), false);
  assert.equal(callAcc(env, price).expired, true);
  env.fails([await sdk.expire(cranker.publicKey, 70n)], [cranker], "OutcomeAlreadyKnown");
});

test("expire_call never overrides a recorded launchpad graduation", async () => {
  const env = setup();
  const caller = env.user(), cranker = env.user(), token = Keypair.generate().publicKey;
  env.setPumpCurve(token, false);
  const k = await launch(env, caller, 80n, { launchpad: { pumpMint: token } });
  env.setPumpCurve(token, true);
  env.send([await sdk.observeGraduation(cranker.publicKey, 80n, token)], [cranker]);
  env.advance(3600 + GRACE_SECS);
  env.send([await sdk.expire(cranker.publicKey, 80n)], [cranker], 1_000_000);
  assert.equal(resolvedYes(env, k), true);
  assert.equal(callAcc(env, k).expired, false);
});

test("launch refuses an unsettleable price rule and returns unspent rent SOL to the caller", async () => {
  const env = setup();
  const caller = env.user();
  const bad = (strikeExpo: number, feed = Array.from(FEED)) => ({ price: { feedId: feed, strike: new BN(300), strikeExpo, above: true } });
  await launchFails(launch(env, caller, 6n, bad(5)), "BadParams", "positive strike exponent can never be compared");
  await launchFails(launch(env, caller, 6n, bad(-19)), "BadParams", "exponent gap too wide");
  await launchFails(launch(env, caller, 6n, bad(0, new Array(32).fill(0))), "BadParams", "empty feed id");
  const was = env.svm.getBalance(caller.publicKey)!;
  const k = await launch(env, caller, 6n, bad(-2));
  assert.equal(env.svm.getBalance(k.auth) ?? 0n, 0n, "authority PDA keeps no SOL");
  const spent = was - env.svm.getBalance(caller.publicKey)!;
  assert.ok(spent < BigInt(0.1 * LAMPORTS_PER_SOL), `caller pays only rent and fees, not the whole 0.1 SOL fund (spent ${spent})`);
});
