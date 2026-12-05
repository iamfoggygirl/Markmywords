import { test } from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { getTokenMetadata, getMint } from "@solana/spl-token";

import { Env, LEGACY_SO_PATH, USDC, C0, T0 } from "../harness.js";
import { quoteBuy, quoteSell, toBig, type MarketMath } from "../../sdk/src/math.js";
import { TOKEN_2022_PROGRAM_ID } from "../../sdk/src/pdas.js";
import { LEGACY_IDL } from "../../sdk/src/client.js";

const PROGRAM_ID = new PublicKey(LEGACY_IDL.address);
const FEED = new Uint8Array(32).fill(0xef); // SOL/USD stand-in
const big = (x: any) => toBig(x);

function mathOf(env: Env, m: any): MarketMath {
  const s = env.marketState(m);
  return {
    c0: big(s.c0),
    t0: big(s.t0),
    feeBps: s.feeBps,
    yes: { c: big(s.yes.c), t: big(s.yes.t) },
    no: { c: big(s.no.c), t: big(s.no.t) },
  };
}

async function setup() {
  const env = new Env(PROGRAM_ID, LEGACY_SO_PATH);
  await env.bootstrap();
  const creator = env.user();
  const alice = env.user();
  const bob = env.user();
  for (const u of [creator, alice, bob]) env.fund(u.publicKey, USDC(10_000));
  const rule = { kind: "price" as const, feedId: FEED, strike: 200n, strikeExpo: 0, above: true };
  const m = await env.market(creator, rule, { close: 3_000, settle: 3_600 });
  return { env, creator, alice, bob, m };
}

test("launch: coins are Token-2022 with forced YES-/NO- metadata, market PDA as authority, no freeze", async () => {
  const { env, m } = await setup();
  const s = env.marketState(m);
  assert.equal(Object.keys(s.stage)[0], "live");
  for (const [mint, side] of [
    [m.yesMint, "YES"],
    [m.noMint, "NO"],
  ] as const) {
    const acc = env.svm.getAccount(mint)!;
    assert.ok(acc.owner.equals(TOKEN_2022_PROGRAM_ID));
    // decode with spl-token using a minimal fake connection backed by LiteSVM
    const conn: any = {
      getAccountInfo: async (k: PublicKey) => {
        const a = env.svm.getAccount(k);
        return a && { ...a, data: Buffer.from(a.data) };
      },
    };
    const info = await getMint(conn, mint, "confirmed", TOKEN_2022_PROGRAM_ID);
    assert.ok(info.mintAuthority!.equals(m.address));
    assert.equal(info.freezeAuthority, null);
    assert.equal(info.decimals, 6);
    const meta = await getTokenMetadata(conn, mint, "confirmed", TOKEN_2022_PROGRAM_ID);
    assert.equal(meta!.name, `${side} · SOL above $200 Fri`);
    assert.equal(meta!.symbol, `${side}-SOL200`);
    assert.ok(meta!.updateAuthority!.equals(m.address));
  }
});

test("buy and sell match the SDK quote to the atom, and the pot always equals what is owed", async () => {
  const { env, alice, bob, m } = await setup();
  const q = quoteBuy(mathOf(env, m), "yes", USDC(100));
  env.send([await env.client.buy(m, alice.publicKey, "yes", USDC(100), q.coins)], [alice]);
  assert.equal(env.coinBalance(alice.publicKey, m.yesMint), q.coins);
  assert.equal(env.balance(m.pot), env.liabilities(m));

  const q2 = quoteBuy(mathOf(env, m), "no", USDC(250));
  env.send([await env.client.buy(m, bob.publicKey, "no", USDC(250), q2.coins)], [bob]);
  assert.equal(env.balance(m.pot), env.liabilities(m));

  const half = q.coins / 2n;
  const qs = quoteSell(mathOf(env, m), "yes", half);
  const before = env.balance(env.ata(alice.publicKey));
  env.send([await env.client.sell(m, alice.publicKey, "yes", half, qs.net)], [alice]);
  assert.equal(env.balance(env.ata(alice.publicKey)) - before, qs.net);
  assert.equal(env.balance(m.pot), env.liabilities(m));
});

test("slippage: a minimum the curve cannot meet is refused", async () => {
  const { env, alice, m } = await setup();
  const q = quoteBuy(mathOf(env, m), "yes", USDC(50));
  env.fails([await env.client.buy(m, alice.publicKey, "yes", USDC(50), q.coins + 1n)], [alice], "SlippageExceeded");
});

test("below minimum trade is refused", async () => {
  const { env, alice, m } = await setup();
  env.fails([await env.client.buy(m, alice.publicKey, "yes", USDC(0.01), 0n)], [alice], "TradeTooSmall");
});

test("cannot sell more coins than you hold", async () => {
  const { env, alice, bob, m } = await setup();
  env.send([await env.client.buy(m, alice.publicKey, "yes", USDC(10), 0n)], [alice]);
  env.send([await env.client.buy(m, bob.publicKey, "yes", USDC(10), 0n)], [bob]);
  const mine = env.coinBalance(alice.publicKey, m.yesMint);
  env.fails([await env.client.sell(m, alice.publicKey, "yes", mine + 1n, 0n)], [alice], "insufficient funds");
});

test("trading stops at close time (OATH-101), for buys and sells", async () => {
  const { env, alice, m } = await setup();
  env.send([await env.client.buy(m, alice.publicKey, "yes", USDC(10), 0n)], [alice]);
  env.advance(3_000);
  env.fails([await env.client.buy(m, alice.publicKey, "yes", USDC(10), 0n)], [alice], "BettingClosed");
  env.fails([await env.client.sell(m, alice.publicKey, "yes", 1_000n, 0n)], [alice], "BettingClosed");
});

test("full price settlement: guards, closer-update challenge, payout, ash, fees", async () => {
  const { env, creator, alice, bob, m } = await setup();
  env.send([await env.client.buy(m, alice.publicKey, "yes", USDC(100), 0n)], [alice]);
  env.send([await env.client.buy(m, bob.publicKey, "no", USDC(300), 0n)], [bob]);
  const keeper = env.user();
  const settleTs = env.now + 3_600n;

  // too soon
  const early = env.pythUpdate(FEED, 210n * 100_000_000n, -8, settleTs);
  env.fails([await env.client.settlePrice(m, keeper.publicKey, early)], [keeper], "TooSoon");

  env.setTime(settleTs + 30n);
  // published before reading time
  const stale = env.pythUpdate(FEED, 210n * 100_000_000n, -8, settleTs - 1n);
  env.fails([await env.client.settlePrice(m, keeper.publicKey, stale)], [keeper], "PriceTooEarly");
  // wrong feed
  const other = env.pythUpdate(new Uint8Array(32).fill(1), 210n * 100_000_000n, -8, settleTs + 1n);
  env.fails([await env.client.settlePrice(m, keeper.publicKey, other)], [keeper], "WrongFeed");
  // not fully verified
  const partial = env.pythUpdate(FEED, 210n * 100_000_000n, -8, settleTs + 1n, { full: false });
  env.fails([await env.client.settlePrice(m, keeper.publicKey, partial)], [keeper], "UnverifiedPrice");
  // fake owner
  const fake = env.pythUpdate(FEED, 210n * 100_000_000n, -8, settleTs + 1n, { owner: PublicKey.unique() });
  env.fails([await env.client.settlePrice(m, keeper.publicKey, fake)], [keeper], "BadOracleAccount");
  // confidence too wide (> 0.5%)
  const fuzzy = env.pythUpdate(FEED, 210n * 100_000_000n, -8, settleTs + 1n, { conf: 2n * 100_000_000n });
  env.fails([await env.client.settlePrice(m, keeper.publicKey, fuzzy)], [keeper], "PriceTooUncertain");

  // a cherry-picked later price ($199: NO) is proposed first...
  const later = env.pythUpdate(FEED, 199n * 100_000_000n, -8, settleTs + 20n);
  env.send([await env.client.settlePrice(m, keeper.publicKey, later)], [keeper]);
  // ...an even later one cannot replace it...
  const evenLater = env.pythUpdate(FEED, 150n * 100_000_000n, -8, settleTs + 25n);
  env.fails([await env.client.settlePrice(m, keeper.publicKey, evenLater)], [keeper], "NotCloser");
  // ...but anyone can replace it with the update closest to the reading time ($205: YES).
  const honest = env.pythUpdate(FEED, 205n * 100_000_000n, -8, settleTs + 1n);
  env.send([await env.client.settlePrice(m, alice.publicKey, honest)], [alice]);

  env.fails([await env.client.finalizePrice(m, keeper.publicKey)], [keeper], "WindowOpen");
  env.advance(121);
  env.fails([await env.client.settlePrice(m, keeper.publicKey, honest)], [keeper], "WindowClosed");
  env.send([await env.client.finalizePrice(m, keeper.publicKey)], [keeper]);

  const s = env.marketState(m);
  assert.equal(Object.keys(s.outcome)[0], "yes");
  // pot = 400 USDC minus 1% fees on each buy
  assert.equal(big(s.potYes), USDC(99) + USDC(297));
  // second settle refused
  env.fails([await env.client.finalizePrice(m, keeper.publicKey)], [keeper], "WrongStage");

  // Alice (only YES holder) takes the whole pot.
  const coins = env.coinBalance(alice.publicKey, m.yesMint);
  const before = env.balance(env.ata(alice.publicKey));
  const ONE = 1_000_000n; // one whole coin
  env.send([await env.client.redeem(m, alice.publicKey, "yes", coins - ONE)], [alice]);
  // winners cannot burn to ash
  env.fails([await env.client.burnToAsh(m, alice.publicKey, "yes", 1n)], [alice], "NotLosingSide");
  env.send([await env.client.redeem(m, alice.publicKey, "yes", ONE)], [alice]);
  // floor rounding on two redemptions may leave at most 1 atom in the pot, never overpay
  const got = env.balance(env.ata(alice.publicKey)) - before;
  assert.ok(got <= USDC(396) && got >= USDC(396) - 1n, `got ${got}`);
  // token account closed once empty, rent returned
  assert.equal(env.svm.getAccount(env.ata(alice.publicKey, m.yesMint, TOKEN_2022_PROGRAM_ID)), null);
  assert.equal(env.balance(m.pot), env.liabilities(m));

  // Bob cannot redeem losing coins, but can burn them to ash.
  const bobCoins = env.coinBalance(bob.publicKey, m.noMint);
  env.fails([await env.client.redeem(m, bob.publicKey, "no", bobCoins)], [bob], "NothingToClaim");
  env.send([await env.client.burnToAsh(m, bob.publicKey, "no", bobCoins)], [bob]);

  const profile = env.client.decode("profile", Buffer.from(env.svm.getAccount(env.client.pda.profile(alice.publicKey))!.data));
  assert.equal(profile.wins, 2);

  // Fees: creator half only to the creator's account; protocol half only to the treasury.
  env.fails([await env.client.claimCreatorFees(m, bob.publicKey, env.ata(bob.publicKey))], [bob], "NotCreator");
  env.send([await env.client.claimCreatorFees(m, bob.publicKey, env.ata(creator.publicKey))], [bob]);
  const treasuryAta = env.fund(env.treasury.publicKey, 0n);
  env.fails([await env.client.claimProtocolFees(m, bob.publicKey, env.ata(bob.publicKey))], [bob], "AccountMismatch");
  env.send([await env.client.claimProtocolFees(m, bob.publicKey, treasuryAta)], [bob]);
  assert.equal(env.balance(treasuryAta) + env.balance(env.ata(creator.publicKey)) - USDC(10_000), USDC(4));
  // Everything owed has been paid: at most 1 atom of rounding dust remains.
  assert.ok(env.balance(m.pot) <= 1n);
  assert.equal(env.balance(m.pot), env.liabilities(m));
});

test("below-strike market and a below rule", async () => {
  const env = new Env(PROGRAM_ID, LEGACY_SO_PATH);
  await env.bootstrap();
  const c = env.user();
  const a = env.user();
  env.fund(c.publicKey, USDC(100));
  env.fund(a.publicKey, USDC(100));
  const m = await env.market(c, { kind: "price", feedId: FEED, strike: 20_000n, strikeExpo: -2, above: false });
  env.send([await env.client.buy(m, a.publicKey, "yes", USDC(5), 0n)], [a]);
  env.setTime(env.now + 3_600n);
  const p = env.pythUpdate(FEED, 19_999_999_999n, -8, env.now); // $199.99999999 < $200.00
  env.send([await env.client.settlePrice(m, a.publicKey, p)], [a]);
  env.advance(121);
  env.send([await env.client.finalizePrice(m, a.publicKey)], [a]);
  assert.equal(Object.keys(env.marketState(m).outcome)[0], "yes");
});

test("nobody on the winning side: market becomes VOID and everyone is refunded their side", async () => {
  const { env, alice, m } = await setup();
  env.send([await env.client.buy(m, alice.publicKey, "no", USDC(100), 0n)], [alice]);
  env.setTime(env.now + 3_600n);
  const p = env.pythUpdate(FEED, 300n * 100_000_000n, -8, env.now);
  env.send([await env.client.settlePrice(m, alice.publicKey, p)], [alice]);
  env.advance(121);
  env.send([await env.client.finalizePrice(m, alice.publicKey)], [alice]);
  assert.equal(Object.keys(env.marketState(m).outcome)[0], "void");
  const coins = env.coinBalance(alice.publicKey, m.noMint);
  const before = env.balance(env.ata(alice.publicKey));
  env.send([await env.client.redeem(m, alice.publicKey, "no", coins)], [alice]);
  assert.equal(env.balance(env.ata(alice.publicKey)) - before, USDC(99));
});

test("stale market (nobody settles for 30 days) can be voided by anyone, not before", async () => {
  const { env, alice, m } = await setup();
  env.send([await env.client.buy(m, alice.publicKey, "yes", USDC(10), 0n)], [alice]);
  env.setTime(env.now + 3_600n + 29n * 86_400n);
  env.fails([await env.client.voidStale(m, alice.publicKey)], [alice], "NotStale");
  env.advance(86_400);
  env.send([await env.client.voidStale(m, alice.publicKey)], [alice]);
  assert.equal(Object.keys(env.marketState(m).outcome)[0], "void");
});

test("account substitution: another market's pot or coin is rejected", async () => {
  const { env, creator, alice, m } = await setup();
  const m2 = await env.market(creator, { kind: "community" });
  const forged = { ...m, pot: m2.pot };
  env.fails([await env.client.buy(forged, alice.publicKey, "yes", USDC(10), 0n)], [alice], "AccountMismatch");
  const forged2 = { ...m, yesMint: m2.yesMint };
  env.fails([await env.client.buy(forged2, alice.publicKey, "yes", USDC(10), 0n)], [alice], "AccountMismatch");
});

test("on-chain fuzz: 300 random trades across 4 wallets keep pot == liabilities to the atom", async () => {
  const { env, alice, bob, creator, m } = await setup();
  const carol = env.user();
  env.fund(carol.publicKey, USDC(10_000));
  const wallets = [alice, bob, creator, carol];
  let seed = 0x1234_5678;
  const rnd = (n: number) => {
    seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff;
    return seed % n;
  };
  for (let i = 0; i < 300; i++) {
    const w = wallets[rnd(4)];
    const side = rnd(2) === 0 ? "yes" : "no";
    const mint = side === "yes" ? m.yesMint : m.noMint;
    const held = env.coinBalance(w.publicKey, mint);
    if (held > 0n && rnd(3) === 0) {
      const amt = 1n + BigInt(rnd(1_000_000)) * (held / 1_000_000n + 1n);
      const coins = amt > held ? held : amt;
      try {
        env.send([await env.client.sell(m, w.publicKey, side, coins, 0n)], [w]);
      } catch {
        /* tiny sells may round to zero; that is a refusal, not a loss */
      }
    } else {
      env.send([await env.client.buy(m, w.publicKey, side, USDC(0.1 + rnd(500)), 0n)], [w]);
    }
    assert.equal(env.balance(m.pot), env.liabilities(m), `step ${i}`);
  }
  const s = env.marketState(m);
  assert.equal(T0 - big(s.yes.t), wallets.reduce((a, w) => a + env.coinBalance(w.publicKey, m.yesMint), 0n));
  assert.ok(big(s.yes.c) >= C0 && big(s.no.c) >= C0);
});
