//! Pure, chain-free maths for the twin bonding curves.
//!
//! Each side is a constant-product curve `c * t >= k` with `k = c0 * t0`.
//! Rounding always favours the pot:
//!   * buying rounds the new coin reserve UP, so the buyer gets slightly fewer coins;
//!   * selling rounds the new currency reserve UP, so the seller gets slightly less currency.
//! Consequences (tested below): `c >= c0`, `t <= t0`, and a sale can never pay out more
//! than that side's real reserve `c - c0`.

use crate::constants::BPS;
use crate::state::Curve;

#[derive(Debug, PartialEq, Eq)]
pub enum MathError {
    Overflow,
    ZeroOut,
    OverSupply,
}

fn ceil_div(a: u128, b: u128) -> Result<u128, MathError> {
    if b == 0 {
        return Err(MathError::Overflow);
    }
    Ok(a.div_ceil(b))
}

pub fn k_of(c0: u64, t0: u64) -> u128 {
    (c0 as u128) * (t0 as u128)
}

/// Fee on a gross amount, rounded up (never zero for a non-zero amount when fee_bps > 0).
pub fn fee_of(amount: u64, fee_bps: u16) -> Result<u64, MathError> {
    let f = ceil_div((amount as u128) * (fee_bps as u128), BPS as u128)?;
    u64::try_from(f).map_err(|_| MathError::Overflow)
}

/// Split a fee into (creator, protocol).
pub fn split_fee(fee: u64, creator_share_bps: u16) -> (u64, u64) {
    let creator = ((fee as u128) * (creator_share_bps as u128) / (BPS as u128)) as u64;
    (creator, fee - creator)
}

/// Buy: add `net_in` currency to the curve. Returns (coins_out, new_curve).
pub fn buy(curve: Curve, c0: u64, t0: u64, net_in: u64) -> Result<(u64, Curve), MathError> {
    let k = k_of(c0, t0);
    let new_c = (curve.c as u128)
        .checked_add(net_in as u128)
        .ok_or(MathError::Overflow)?;
    let new_t = ceil_div(k, new_c)?;
    let t = curve.t as u128;
    if new_t >= t {
        return Err(MathError::ZeroOut);
    }
    let out = t - new_t;
    Ok((
        u64::try_from(out).map_err(|_| MathError::Overflow)?,
        Curve {
            c: u64::try_from(new_c).map_err(|_| MathError::Overflow)?,
            t: u64::try_from(new_t).map_err(|_| MathError::Overflow)?,
        },
    ))
}

/// Sell: return `coins_in` coins to the curve. Returns (gross_out, new_curve).
pub fn sell(curve: Curve, c0: u64, t0: u64, coins_in: u64) -> Result<(u64, Curve), MathError> {
    let supply = t0.checked_sub(curve.t).ok_or(MathError::Overflow)?;
    if coins_in > supply {
        return Err(MathError::OverSupply);
    }
    let k = k_of(c0, t0);
    let new_t = (curve.t as u128) + (coins_in as u128); // <= t0, cannot overflow
    let new_c = ceil_div(k, new_t)?;
    let c = curve.c as u128;
    if new_c >= c {
        return Err(MathError::ZeroOut);
    }
    let out = c - new_c;
    Ok((
        u64::try_from(out).map_err(|_| MathError::Overflow)?,
        Curve {
            c: u64::try_from(new_c).map_err(|_| MathError::Overflow)?,
            t: u64::try_from(new_t).map_err(|_| MathError::Overflow)?,
        },
    ))
}

/// Pro-rata payout: floor(n * pot / supply).
pub fn pro_rata(n: u64, pot: u64, supply: u64) -> Result<u64, MathError> {
    if supply == 0 {
        return Ok(0);
    }
    let v = (n as u128) * (pot as u128) / (supply as u128);
    u64::try_from(v).map_err(|_| MathError::Overflow)
}

#[cfg(test)]
mod tests {
    use super::*;

    const C0: u64 = 1_000_000_000; // 1,000 USDC (6 decimals)
    const T0: u64 = 1_000_000_000_000_000; // 1 billion coins (6 decimals)

    fn fresh() -> Curve {
        Curve { c: C0, t: T0 }
    }

    /// Tiny deterministic PRNG so tests need no extra crates.
    struct Rng(u64);
    impl Rng {
        fn next(&mut self) -> u64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            self.0
        }
    }

    #[test]
    fn buy_then_sell_never_profits() {
        let (coins, c1) = buy(fresh(), C0, T0, 100_000_000).unwrap();
        let (back, c2) = sell(c1, C0, T0, coins).unwrap();
        assert!(back <= 100_000_000, "round trip returned more than paid");
        assert!(c2.c >= C0 && c2.t <= T0);
    }

    #[test]
    fn cannot_sell_more_than_supply() {
        let (coins, c1) = buy(fresh(), C0, T0, 5_000_000).unwrap();
        assert_eq!(sell(c1, C0, T0, coins + 1), Err(MathError::OverSupply));
    }

    #[test]
    fn worked_example_matches_plan() {
        // Same sequence as the plan's worked example (fees taken before the curve).
        let net = |usd: u64| usd * 1_000_000 * 99 / 100;
        let mut y = fresh();
        let mut n = fresh();
        let (a, y1) = buy(y, C0, T0, net(100)).unwrap();
        y = y1;
        let (_b, n1) = buy(n, C0, T0, net(100)).unwrap();
        n = n1;
        let (c, y2) = buy(y, C0, T0, net(300)).unwrap();
        y = y2;
        let (_d, n2) = buy(n, C0, T0, net(200)).unwrap();
        n = n2;
        let (e, y3) = buy(y, C0, T0, net(50)).unwrap();
        y = y3;
        let pot = (y.c - C0) + (n.c - C0);
        assert_eq!(pot, 742_500_000);
        let supply = T0 - y.t;
        assert_eq!(supply, a + c + e);
        let alice = pro_rata(a, pot, supply).unwrap();
        assert!((216_000_000..218_000_000).contains(&alice), "alice {alice}");
    }

    /// Property test: thousands of random buy/sell sequences on both sides.
    /// After every step: c >= c0, t <= t0, and the real reserves cover every possible sale.
    #[test]
    fn solvency_under_random_trading() {
        let mut rng = Rng(0x9E37_79B9_7F4A_7C15);
        for _round in 0..400 {
            let mut curves = [fresh(), fresh()];
            let mut holdings = [0u64, 0u64];
            let mut paid_in: u128 = 0;
            let mut paid_out: u128 = 0;
            for _step in 0..60 {
                let side = (rng.next() % 2) as usize;
                if rng.next() % 3 != 0 || holdings[side] == 0 {
                    let amt = 1 + rng.next() % 2_000_000_000; // up to 2,000 USDC
                    if let Ok((coins, nc)) = buy(curves[side], C0, T0, amt) {
                        curves[side] = nc;
                        holdings[side] += coins;
                        paid_in += amt as u128;
                    }
                } else {
                    let coins = 1 + rng.next() % holdings[side];
                    if let Ok((out, nc)) = sell(curves[side], C0, T0, coins) {
                        curves[side] = nc;
                        holdings[side] -= coins;
                        paid_out += out as u128;
                    }
                }
                for s in 0..2 {
                    assert!(curves[s].c >= C0);
                    assert!(curves[s].t <= T0);
                    assert_eq!(T0 - curves[s].t, holdings[s], "supply == holdings");
                }
                let reserves = (curves[0].c - C0) as u128 + (curves[1].c - C0) as u128;
                assert_eq!(reserves, paid_in - paid_out, "pot equals net money in");
            }
            // Selling everything back can never extract more than each side's reserve.
            for s in 0..2 {
                if holdings[s] > 0 {
                    let reserve = curves[s].c - C0;
                    let (out, nc) = sell(curves[s], C0, T0, holdings[s]).unwrap();
                    assert!(out <= reserve);
                    assert_eq!(nc.t, T0);
                }
            }
        }
    }

    #[test]
    fn pro_rata_never_overpays() {
        let mut rng = Rng(42);
        for _ in 0..10_000 {
            let supply = 1 + rng.next() % 1_000_000_000_000;
            let pot = rng.next() % 1_000_000_000_000;
            // split supply into random holders, sum of payouts <= pot
            let mut left = supply;
            let mut total: u128 = 0;
            while left > 0 {
                let take = 1 + rng.next() % left;
                total += pro_rata(take, pot, supply).unwrap() as u128;
                left -= take;
            }
            assert!(total <= pot as u128);
        }
    }

    #[test]
    fn fees_round_up_and_split_exactly() {
        assert_eq!(fee_of(1, 100).unwrap(), 1);
        assert_eq!(fee_of(10_000, 100).unwrap(), 100);
        let (c, p) = split_fee(101, 5000);
        assert_eq!(c + p, 101);
    }

    #[test]
    fn buying_both_sides_equally_always_loses_the_fee() {
        // With fee applied, the pot after equal buys is below what was paid.
        let gross = 1_000_000_000u64;
        let fee = fee_of(gross, 100).unwrap();
        let net = gross - fee;
        let (cy, y) = buy(fresh(), C0, T0, net).unwrap();
        let (_cn, n) = buy(fresh(), C0, T0, net).unwrap();
        let pot = (y.c - C0) + (n.c - C0);
        // Whichever side wins, this trader (the only one) receives the whole pot:
        let payout = pro_rata(cy, pot, T0 - y.t).unwrap();
        assert!(payout < 2 * gross);
    }
}
