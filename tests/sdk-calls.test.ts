import { test } from "node:test"; import assert from "node:assert/strict";
import { MarkCalls, judgeRule } from "../sdk/src/calls.js";
import { Keypair, PublicKey } from "@solana/web3.js";
test("sdk builds every call instruction", async () => {
  const c = new MarkCalls(); const u = Keypair.generate().publicKey;
  const l = await c.launch(u, { marketId: 9n, endTs: 2_000_000_000, name: "x", initialPriceBps: 5000, rule: judgeRule([Keypair.generate().publicKey]) });
  assert.equal(l.keys.length, 16, "15 accounts + the optional launchpad curve slot");
  const lp = await c.launch(u, { marketId: 9n, endTs: 2_000_000_000, name: "x", initialPriceBps: 5000, rule: { launchpad: { pumpMint: u } } });
  assert.ok(!lp.keys[15].pubkey.equals(c.mark.programId), "launchpad calls pass the bonding curve");
  assert.ok(l.keys[15].pubkey.equals(c.mark.programId), "other calls pass the program id for the absent curve");
  assert.equal((await c.swap(u, 9n, "usdcToYes", 1n, 1n)).length, 5);
  assert.equal((await c.claimFees(u, 9n)).length, 3, "caller and treasury token accounts plus the claim");
  assert.ok(await c.settle(u, 9n, u)); assert.ok(await c.settle(u, 9n));
  for (const v of ["yes", "no", "void", true] as const) assert.ok(await c.judge(u, 9n, v));
  assert.ok(await c.observeGraduation(u, 9n, u)); assert.ok(await c.expire(u, 9n));
  assert.ok(await c.claimWinnings(u, 9n, 1n)); assert.ok(await c.depositLiquidity(u, 9n, 1n));
});
test("judgeRule pads to three slots with a majority threshold", () => {
  const ks = [1, 2, 3].map(() => Keypair.generate().publicKey);
  const r = (n: number) => (judgeRule(ks.slice(0, n)) as any).judge;
  assert.deepEqual([r(1).threshold, r(2).threshold, r(3).threshold], [1, 2, 2]);
  assert.ok(r(1).judges[2].equals(PublicKey.default));
  assert.throws(() => judgeRule([]));
  assert.throws(() => judgeRule([...ks, Keypair.generate().publicKey]));
});
