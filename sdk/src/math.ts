/**
 * Exact TypeScript mirror of programs/mark/src/math.rs (v1, `legacy` feature) (bigint, same rounding).
 * Used for quotes in the app and checked against the chain in tests.
 */

export const BPS = 10_000n;

export interface Curve {
  c: bigint;
  t: bigint;
}

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

export const feeOf = (amount: bigint, feeBps: number) => ceilDiv(amount * BigInt(feeBps), BPS);

export function splitFee(fee: bigint, creatorShareBps: number): [bigint, bigint] {
  const creator = (fee * BigInt(creatorShareBps)) / BPS;
  return [creator, fee - creator];
}

/** Coins received for `netIn` currency (after fee). */
export function buyOut(curve: Curve, c0: bigint, t0: bigint, netIn: bigint): { coins: bigint; next: Curve } {
  const k = c0 * t0;
  const c = curve.c + netIn;
  const t = ceilDiv(k, c);
  if (t >= curve.t) return { coins: 0n, next: curve };
  return { coins: curve.t - t, next: { c, t } };
}

/** Gross currency returned for selling `coins` (before fee). */
export function sellOut(curve: Curve, c0: bigint, t0: bigint, coins: bigint): { gross: bigint; next: Curve } {
  if (coins > t0 - curve.t) throw new Error("OATH-104: selling more coins than issued");
  const k = c0 * t0;
  const t = curve.t + coins;
  const c = ceilDiv(k, t);
  if (c >= curve.c) return { gross: 0n, next: curve };
  return { gross: curve.c - c, next: { c, t } };
}

export const proRata = (n: bigint, pot: bigint, supply: bigint) => (supply === 0n ? 0n : (n * pot) / supply);

/** Crowd's chance of YES = pYes / (pYes + pNo), with p = c / t. Returned as a 0..1 float. */
export function chanceYes(yes: Curve, no: Curve): number {
  // pYes/(pYes+pNo) = cY*tN / (cY*tN + cN*tY)
  const a = yes.c * no.t;
  const b = no.c * yes.t;
  return Number((a * 1_000_000n) / (a + b)) / 1_000_000;
}

export interface MarketMath {
  c0: bigint;
  t0: bigint;
  feeBps: number;
  yes: Curve;
  no: Curve;
}

/**
 * Full quote for buying `side` with `amountIn` (gross): coins received, and what they would
 * pay out if that side wins right after this trade (assuming nobody else trades).
 */
export function quoteBuy(m: MarketMath, side: "yes" | "no", amountIn: bigint) {
  const fee = feeOf(amountIn, m.feeBps);
  const net = amountIn - fee;
  const curve = side === "yes" ? m.yes : m.no;
  const { coins, next } = buyOut(curve, m.c0, m.t0, net);
  const yes = side === "yes" ? next : m.yes;
  const no = side === "no" ? next : m.no;
  const pot = yes.c - m.c0 + (no.c - m.c0);
  const supply = m.t0 - next.t;
  const payoutIfWin = proRata(coins, pot, supply);
  return {
    fee,
    coins,
    payoutIfWin,
    multiplier: amountIn === 0n ? 0 : Number((payoutIfWin * 10_000n) / amountIn) / 10_000,
    chanceYesAfter: chanceYes(yes, no),
  };
}

export function quoteSell(m: MarketMath, side: "yes" | "no", coins: bigint) {
  const curve = side === "yes" ? m.yes : m.no;
  const { gross } = sellOut(curve, m.c0, m.t0, coins);
  const fee = feeOf(gross, m.feeBps);
  return { gross, fee, net: gross - fee };
}

/** Apply slippage tolerance (bps) to a quoted minimum. */
export const withSlippage = (v: bigint, bps: number) => (v * (BPS - BigInt(bps))) / BPS;

/** Convert an Anchor BN (or number/string) to bigint via hex, which is exact for every u64/i64. */
export function toBig(v: { toString(base?: number): string } | number | bigint | string): bigint {
  if (typeof v === "bigint") return v;
  if (typeof v === "number" || typeof v === "string") return BigInt(v);
  const hex = v.toString(16);
  return hex.startsWith("-") ? -BigInt("0x" + hex.slice(1)) : BigInt("0x" + hex);
}
