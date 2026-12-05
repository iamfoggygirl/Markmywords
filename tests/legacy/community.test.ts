import { test } from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";

import { Env, LEGACY_SO_PATH, USDC } from "../harness.js";
import { LEGACY_IDL } from "../../sdk/src/client.js";
import { toBig } from "../../sdk/src/math.js";

const PROGRAM_ID = new PublicKey(LEGACY_IDL.address);
const DAY = 86_400;

async function setup(currency = {}) {
  const env = new Env(PROGRAM_ID, LEGACY_SO_PATH);
  await env.bootstrap({}, currency);
  const creator = env.user();
  const alice = env.user();
  const bob = env.user();
  const carol = env.user();
  for (const u of [creator, alice, bob, carol]) env.fund(u.publicKey, USDC(10_000));
  const m = await env.market(creator, { kind: "community" }, { close: 3_600, settle: 7_200, question: "Will the community vote pass?" });
  env.send([await env.client.buy(m, alice.publicKey, "yes", USDC(1_000), 0n)], [alice]);
  env.send([await env.client.buy(m, bob.publicKey, "no", USDC(3_000), 0n)], [bob]);
  return { env, creator, alice, bob, carol, m };
}

const st = (env: Env, m: any) => env.marketState(m);
const stage = (env: Env, m: any) => Object.keys(st(env, m).stage)[0];

test("creator has the first turn; strangers must wait; bond scales with the pot (5%, min 10 USDC)", async () => {
  const { env, creator, carol, m } = await setup();
  env.fails([await env.client.propose(m, creator.publicKey, "yes", "https://x.com/proof")], [creator], "TooSoon");
  env.setTime(env.now + 7_200n);
  env.fails([await env.client.propose(m, carol.publicKey, "no", "https://x.com/proof")], [carol], "CreatorsTurn");
  const before = env.balance(env.ata(creator.publicKey));
  env.send([await env.client.propose(m, creator.publicKey, "yes", "https://x.com/proof")], [creator]);
  // pot = 3,960 USDC (4,000 minus 1% fees) -> 5% = 198 USDC
  assert.equal(before - env.balance(env.ata(creator.publicKey)), USDC(198));
  assert.equal(stage(env, m), "proposed");
  assert.equal(env.balance(m.pot), env.liabilities(m));
});

test("unchallenged proposal stands after 24h and the bond comes back", async () => {
  const { env, creator, alice, m } = await setup();
  env.setTime(env.now + 7_200n);
  env.send([await env.client.propose(m, creator.publicKey, "yes", "")], [creator]);
  env.fails([await env.client.finalizeProposal(m, alice.publicKey, env.ata(creator.publicKey))], [alice], "WindowOpen");
  env.advance(DAY);
  const before = env.balance(env.ata(creator.publicKey));
  env.send([await env.client.finalizeProposal(m, alice.publicKey, env.ata(creator.publicKey))], [alice]);
  assert.equal(env.balance(env.ata(creator.publicKey)) - before, USDC(198));
  assert.equal(Object.keys(st(env, m).outcome)[0], "yes");
  assert.equal(env.balance(m.pot), env.liabilities(m));
});

test("a lie gets challenged: the Tribunal rules for the challenger, who takes both bonds", async () => {
  const { env, creator, alice, bob, m } = await setup();
  env.setTime(env.now + 7_200n);
  env.send([await env.client.propose(m, creator.publicKey, "yes", "")], [creator]);
  // the proposer cannot challenge themself
  env.fails([await env.client.challenge(m, creator.publicKey)], [creator], "BadParams");
  const bobBefore = env.balance(env.ata(bob.publicKey));
  env.send([await env.client.challenge(m, bob.publicKey)], [bob]);
  assert.equal(stage(env, m), "disputed");
  // only the Tribunal can rule
  env.fails(
    [await env.client.tribunalRule(m, bob.publicKey, "no", env.ata(creator.publicKey), env.ata(bob.publicKey))],
    [bob],
    "NotTribunal",
  );
  // the Tribunal cannot redirect the challenger's winnings to someone else
  env.svm.airdrop(env.tribunal.publicKey, 1_000_000_000n);
  env.fails(
    [await env.client.tribunalRule(m, env.tribunal.publicKey, "no", env.ata(creator.publicKey), env.ata(alice.publicKey))],
    [env.tribunal],
    "ConstraintTokenOwner",
  );
  env.send(
    [await env.client.tribunalRule(m, env.tribunal.publicKey, "no", env.ata(creator.publicKey), env.ata(bob.publicKey))],
    [env.tribunal],
  );
  assert.equal(Object.keys(st(env, m).outcome)[0], "no");
  // bob paid 198 bond and got 396 back: net +198 from the liar
  assert.equal(env.balance(env.ata(bob.publicKey)) - bobBefore, USDC(198));
  assert.equal(env.balance(m.pot), env.liabilities(m));
});

test("the Tribunal agreeing with the proposer pays the proposer both bonds", async () => {
  const { env, creator, bob, m } = await setup();
  env.setTime(env.now + 7_200n);
  env.send([await env.client.propose(m, creator.publicKey, "no", "")], [creator]);
  env.send([await env.client.challenge(m, bob.publicKey)], [bob]);
  env.svm.airdrop(env.tribunal.publicKey, 1_000_000_000n);
  const before = env.balance(env.ata(creator.publicKey));
  env.send(
    [await env.client.tribunalRule(m, env.tribunal.publicKey, "no", env.ata(creator.publicKey), env.ata(bob.publicKey))],
    [env.tribunal],
  );
  assert.equal(env.balance(env.ata(creator.publicKey)) - before, USDC(396));
});

test("challenges after the window are refused; a Tribunal that never rules turns the market VOID after 7 days", async () => {
  const { env, creator, alice, bob, carol, m } = await setup();
  env.setTime(env.now + 7_200n);
  env.send([await env.client.propose(m, creator.publicKey, "yes", "")], [creator]);
  env.send([await env.client.challenge(m, bob.publicKey)], [bob]);
  env.fails([await env.client.disputeTimeout(m, carol.publicKey, env.ata(creator.publicKey), env.ata(bob.publicKey))], [carol], "WindowOpen");
  env.advance(7 * DAY);
  const c0 = env.balance(env.ata(creator.publicKey));
  const b0 = env.balance(env.ata(bob.publicKey));
  env.send([await env.client.disputeTimeout(m, carol.publicKey, env.ata(creator.publicKey), env.ata(bob.publicKey))], [carol]);
  assert.equal(Object.keys(st(env, m).outcome)[0], "void");
  assert.equal(env.balance(env.ata(creator.publicKey)) - c0, USDC(198));
  assert.equal(env.balance(env.ata(bob.publicKey)) - b0, USDC(198));
  // VOID: Alice gets her side's money back (minus the 1% fee)
  const coins = env.coinBalance(alice.publicKey, m.yesMint);
  const a0 = env.balance(env.ata(alice.publicKey));
  env.send([await env.client.redeem(m, alice.publicKey, "yes", coins)], [alice]);
  const got = env.balance(env.ata(alice.publicKey)) - a0;
  assert.ok(got <= USDC(990) && got >= USDC(990) - 1n);
});

test("late challenge refused", async () => {
  const { env, creator, bob, m } = await setup();
  env.setTime(env.now + 7_200n);
  env.send([await env.client.propose(m, creator.publicKey, "yes", "")], [creator]);
  env.advance(DAY);
  env.fails([await env.client.challenge(m, bob.publicKey)], [bob], "WindowClosed");
});

test("absent creator: after 3 days anyone may propose", async () => {
  const { env, carol, m } = await setup();
  env.setTime(env.now + 7_200n + 3n * BigInt(DAY));
  env.send([await env.client.propose(m, carol.publicKey, "no", "")], [carol]);
  assert.equal(stage(env, m), "proposed");
});

test("community burn: 1% of the losing side is burned from the pot, winners split the rest", async () => {
  const { env, creator, alice, bob, m } = await setup({ burnable: true, burnBps: 100 });
  env.setTime(env.now + 7_200n);
  env.send([await env.client.propose(m, creator.publicKey, "yes", "")], [creator]);
  env.advance(DAY);
  env.send([await env.client.finalizeProposal(m, alice.publicKey, env.ata(creator.publicKey))], [alice]);
  const s = st(env, m);
  // losing NO side holds 2,970 USDC -> 29.70 burned
  assert.equal(toBig(s.burned), USDC(29.7));
  assert.equal(toBig(s.potYes), USDC(990) + USDC(2_970) - USDC(29.7));
  assert.equal(env.balance(m.pot), env.liabilities(m));
  assert.ok(bob);
});

test("pause blocks new markets and new bets, never exits", async () => {
  const { env, creator, alice, m } = await setup();
  const params = {
    treasury: env.treasury.publicKey,
    tribunal: env.tribunal.publicKey,
    feeBps: 100,
    creatorShareBps: 5_000,
    bondBps: 500,
    priceWindowSecs: 120,
    priceMaxDelaySecs: 600,
    communityWindowSecs: DAY,
    creatorExclusiveSecs: 3 * DAY,
    tribunalTimeoutSecs: 7 * DAY,
    staleVoidSecs: 30 * DAY,
    paused: true,
  };
  // only the admin can change config
  const imposter = env.user();
  env.fails([await env.client.setConfig(imposter.publicKey, params)], [imposter], "NotAdmin");
  const cfg = await env.client.setConfig(env.admin.publicKey, params);
  env.send([cfg], [env.admin]);
  env.fails([await env.client.buy(m, alice.publicKey, "yes", USDC(1), 0n)], [alice], "Paused");
  const coins = env.coinBalance(alice.publicKey, m.yesMint);
  env.send([await env.client.sell(m, alice.publicKey, "yes", coins / 2n, 0n)], [alice]);
  await assert.rejects(env.market(creator, { kind: "community" }));
});

test("fees can never be set above 5% and config must keep a path to VOID", async () => {
  const env = new Env(PROGRAM_ID, LEGACY_SO_PATH);
  env.createUsdc();
  const base = {
    treasury: env.treasury.publicKey,
    tribunal: env.tribunal.publicKey,
    feeBps: 600,
    creatorShareBps: 5_000,
    bondBps: 500,
    priceWindowSecs: 120,
    priceMaxDelaySecs: 600,
    communityWindowSecs: DAY,
    creatorExclusiveSecs: 3 * DAY,
    tribunalTimeoutSecs: 7 * DAY,
    staleVoidSecs: 30 * DAY,
    paused: false,
  };
  env.fails([await env.client.initConfig(env.admin.publicKey, base)], [env.admin], "BadParams");
  env.fails([await env.client.initConfig(env.admin.publicKey, { ...base, feeBps: 100, staleVoidSecs: DAY })], [env.admin], "BadParams");
});

test("bad launches are refused: control characters, lowercase ticker, http link, close after settle", async () => {
  const env = new Env(PROGRAM_ID, LEGACY_SO_PATH);
  await env.bootstrap();
  const c = env.user();
  const base = {
    creator: c.publicKey,
    currencyMint: env.usdcMint.publicKey,
    currencyTokenProgram: (await import("../harness.js")).TOKEN_PROGRAM_ID,
    marketId: 77n,
    nonceYes: 5n,
    nonceNo: 6n,
    question: "Will it happen this week?",
    title: "It happens",
    ticker: "IT",
    uriYes: "https://a.b/y.json",
    uriNo: "https://a.b/n.json",
    closeTs: env.now + 3_600n,
    settleTs: env.now + 3_600n,
    rule: { kind: "community" as const },
  };
  const tryIt = async (over: object, code: string) =>
    env.fails([(await env.client.createMarket({ ...base, ...over })).ix], [c], code);
  await tryIt({ question: "Will it\u0000 happen?" }, "BadText");
  await tryIt({ ticker: "it" }, "BadText");
  await tryIt({ ticker: "TOOLONG" }, "BadText");
  await tryIt({ uriYes: "http://a.b/y.json" }, "BadText");
  await tryIt({ closeTs: env.now + 7_200n }, "BadTimes");
  await tryIt({ closeTs: env.now + 10n, settleTs: env.now + 10n }, "BadTimes");
  // same coin address twice: refused before anything is created
  await tryIt({ nonceNo: 5n }, "already in use");
});
