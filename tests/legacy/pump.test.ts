import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";

import { Env, LEGACY_SO_PATH, USDC } from "../harness.js";
import { LEGACY_IDL } from "../../sdk/src/client.js";
import { PUMP_PROGRAM_ID, pumpCurve } from "../../sdk/src/pdas.js";

const PROGRAM_ID = new PublicKey(LEGACY_IDL.address);

async function setup() {
  const env = new Env(PROGRAM_ID, LEGACY_SO_PATH);
  await env.bootstrap();
  const creator = env.user();
  const alice = env.user();
  const bob = env.user();
  for (const u of [creator, alice, bob]) env.fund(u.publicKey, USDC(1_000));
  const pumpMint = Keypair.generate().publicKey;
  env.setPumpCurve(pumpMint, false);
  const m = await env.market(creator, { kind: "pump", pumpMint }, { close: 3_600, settle: 3_600 });
  return { env, creator, alice, bob, pumpMint, m };
}

const outcome = (env: Env, m: any) => Object.keys(env.marketState(m).outcome ?? { none: 1 })[0];

test("graduation observed before the deadline settles YES instantly; betting halts the moment it graduates", async () => {
  const { env, alice, bob, pumpMint, m } = await setup();
  env.send([await env.client.buy(m, alice.publicKey, "yes", USDC(50), 0n)], [alice]);
  env.send([await env.client.buy(m, bob.publicKey, "no", USDC(50), 0n)], [bob]);
  // not graduated yet and before deadline: cannot settle
  env.fails([await env.client.settlePump(m, alice.publicKey)], [alice], "TooSoon");

  env.setPumpCurve(pumpMint, true); // the coin graduates
  // nobody can buy the now-known answer, and NO holders cannot pull money out either
  env.fails([await env.client.buy(m, alice.publicKey, "yes", USDC(50), 0n)], [alice], "OutcomeAlreadyKnown");
  const bobCoins = env.coinBalance(bob.publicKey, m.noMint);
  env.fails([await env.client.sell(m, bob.publicKey, "no", bobCoins, 0n)], [bob], "OutcomeAlreadyKnown");

  env.send([await env.client.settlePump(m, bob.publicKey)], [bob]);
  assert.equal(outcome(env, m), "yes");
  assert.equal(env.balance(m.pot), env.liabilities(m));
});

test("not graduated by the deadline settles NO", async () => {
  const { env, alice, bob, m } = await setup();
  env.send([await env.client.buy(m, alice.publicKey, "yes", USDC(50), 0n)], [alice]);
  env.send([await env.client.buy(m, bob.publicKey, "no", USDC(50), 0n)], [bob]);
  env.advance(3_600);
  env.send([await env.client.settlePump(m, alice.publicKey)], [alice]);
  assert.equal(outcome(env, m), "no");
});

test("graduation first seen after the deadline cannot be timed, so the market is VOID", async () => {
  const { env, alice, bob, pumpMint, m } = await setup();
  env.send([await env.client.buy(m, alice.publicKey, "yes", USDC(50), 0n)], [alice]);
  env.send([await env.client.buy(m, bob.publicKey, "no", USDC(50), 0n)], [bob]);
  env.advance(3_600);
  env.setPumpCurve(pumpMint, true);
  env.send([await env.client.settlePump(m, alice.publicKey)], [alice]);
  assert.equal(outcome(env, m), "void");
});

test("fake pump accounts are rejected: wrong owner, wrong address", async () => {
  const { env, alice, pumpMint, m } = await setup();
  // wrong owner at the right address
  env.setPumpCurve(pumpMint, true, { owner: PublicKey.unique() });
  env.fails([await env.client.buy(m, alice.publicKey, "yes", USDC(5), 0n)], [alice], "BadOracleAccount");
  // right owner but the curve of a different coin
  const other = Keypair.generate().publicKey;
  env.setPumpCurve(other, false);
  env.setPumpCurve(pumpMint, false);
  const forged = { ...m, pumpMint: other };
  env.fails([await env.client.buy(forged, alice.publicKey, "yes", USDC(5), 0n)], [alice], "BadOracleAccount");
  // omitting the pump account entirely is refused
  const missing = { ...m, pumpMint: undefined };
  env.fails([await env.client.buy(missing, alice.publicKey, "yes", USDC(5), 0n)], [alice], "BadOracleAccount");
  assert.ok(pumpCurve(pumpMint) && PUMP_PROGRAM_ID);
});
