//! Hand-written, allocation-free decoders for the two external accounts Mark reads.
//! Decoding by hand avoids dependency conflicts and keeps every check explicit.

use anchor_lang::prelude::*;

use crate::constants::*;
use crate::errors::MarkError;

const PRICE_UPDATE_V2_DISC: [u8; 8] = [34, 241, 35, 99, 157, 126, 244, 205];
const PUMP_CURVE_DISC: [u8; 8] = [23, 183, 248, 55, 96, 216, 172, 96];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PythPrice {
    pub feed_id: [u8; 32],
    pub price: i64,
    pub conf: u64,
    pub expo: i32,
    pub publish_time: i64,
    /// Publish time of the feed's previous update. `prev_publish_time < t <= publish_time` proves
    /// this is the first update at or after `t`, so a settler cannot pick a favourable later tick.
    pub prev_publish_time: i64,
}

fn read<const N: usize>(d: &[u8], at: usize) -> Result<[u8; N]> {
    d.get(at..at + N)
        .and_then(|s| s.try_into().ok())
        .ok_or_else(|| error!(MarkError::OracleDecode))
}

/// Decode a Pyth `PriceUpdateV2` account and require full Wormhole verification.
///
/// Layout: disc(8) | write_authority(32) | verification_level(1 or 2) | feed_id(32) | price i64 |
/// conf u64 | exponent i32 | publish_time i64 | prev_publish_time i64 | ema_price i64 | ema_conf u64 | posted_slot u64
pub fn decode_pyth(data: &[u8]) -> Result<PythPrice> {
    require!(read::<8>(data, 0)? == PRICE_UPDATE_V2_DISC, MarkError::OracleDecode);
    // verification_level: borsh enum. 0 = Partial { num_signatures: u8 }, 1 = Full.
    let level = *data.get(40).ok_or_else(|| error!(MarkError::OracleDecode))?;
    require!(level == 1, MarkError::UnverifiedPrice);
    let base = 41;
    Ok(PythPrice {
        feed_id: read::<32>(data, base)?,
        price: i64::from_le_bytes(read::<8>(data, base + 32)?),
        conf: u64::from_le_bytes(read::<8>(data, base + 40)?),
        expo: i32::from_le_bytes(read::<4>(data, base + 48)?),
        publish_time: i64::from_le_bytes(read::<8>(data, base + 52)?),
        prev_publish_time: i64::from_le_bytes(read::<8>(data, base + 60)?),
    })
}

/// Load and check a Pyth price account: owner must be the Pyth receiver.
pub fn load_pyth(acc: &AccountInfo) -> Result<PythPrice> {
    require_keys_eq!(*acc.owner, PYTH_RECEIVER_ID, MarkError::BadOracleAccount);
    let data = acc.try_borrow_data()?;
    decode_pyth(&data)
}

/// Compare `price * 10^expo` with `strike * 10^strike_expo`. Returns true if price >= strike.
pub fn price_at_or_above(price: i64, expo: i32, strike: i64, strike_expo: i32) -> Result<bool> {
    let gap = (expo as i64 - strike_expo as i64).unsigned_abs();
    require!(gap <= MAX_EXPO_GAP as u64, MarkError::BadParams);
    let scale = 10i128
        .checked_pow(gap as u32)
        .ok_or_else(|| error!(MarkError::MathOverflow))?;
    let (p, s) = if expo >= strike_expo {
        ((price as i128).checked_mul(scale), Some(strike as i128))
    } else {
        (Some(price as i128), (strike as i128).checked_mul(scale))
    };
    let p = p.ok_or_else(|| error!(MarkError::MathOverflow))?;
    let s = s.ok_or_else(|| error!(MarkError::MathOverflow))?;
    Ok(p >= s)
}

/// Confidence band must be within MAX_CONF_BPS of the price.
pub fn conf_ok(price: i64, conf: u64) -> bool {
    let p = price.unsigned_abs() as u128;
    (conf as u128) * (BPS as u128) <= p * (MAX_CONF_BPS as u128)
}

/// Read pump.fun's `complete` flag for `pump_mint`, after checking owner and derived address.
///
/// Layout: disc(8) | virtual_token_reserves u64 | virtual_sol_reserves u64 | real_token_reserves u64 |
/// real_sol_reserves u64 | token_total_supply u64 | complete bool | ...
pub fn pump_complete(acc: &AccountInfo, pump_mint: &Pubkey) -> Result<bool> {
    Ok(load_pump_curve(acc, pump_mint)?.complete)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PumpCurve {
    /// Real SOL (lamports) raised so far; the curve graduates at about `PUMP_GRADUATION_LAMPORTS`.
    pub real_sol_reserves: u64,
    pub complete: bool,
}

/// Decode a launchpad bonding curve (layout above).
pub fn decode_pump_curve(data: &[u8]) -> Result<PumpCurve> {
    require!(read::<8>(data, 0)? == PUMP_CURVE_DISC, MarkError::OracleDecode);
    let flag = *data.get(48).ok_or_else(|| error!(MarkError::OracleDecode))?;
    require!(flag <= 1, MarkError::OracleDecode);
    Ok(PumpCurve { real_sol_reserves: u64::from_le_bytes(read::<8>(data, 32)?), complete: flag == 1 })
}

/// Load the bonding curve of `pump_mint` after checking owner and derived address.
pub fn load_pump_curve(acc: &AccountInfo, pump_mint: &Pubkey) -> Result<PumpCurve> {
    require_keys_eq!(*acc.owner, PUMP_PROGRAM_ID, MarkError::BadOracleAccount);
    let (expected, _) =
        Pubkey::find_program_address(&[PUMP_CURVE_SEED, pump_mint.as_ref()], &PUMP_PROGRAM_ID);
    require_keys_eq!(acc.key(), expected, MarkError::BadOracleAccount);
    let data = acc.try_borrow_data()?;
    decode_pump_curve(&data)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pyth_bytes(level_full: bool, price: i64, conf: u64, expo: i32, t: i64) -> Vec<u8> {
        let mut v = PRICE_UPDATE_V2_DISC.to_vec();
        v.extend([7u8; 32]); // write authority
        if level_full {
            v.push(1);
        } else {
            v.extend([0, 3]);
        }
        v.extend([9u8; 32]); // feed id
        v.extend(price.to_le_bytes());
        v.extend(conf.to_le_bytes());
        v.extend(expo.to_le_bytes());
        v.extend(t.to_le_bytes());
        v.extend([0u8; 8 * 4]);
        v
    }

    #[test]
    fn decodes_full_update() {
        let p = decode_pyth(&pyth_bytes(true, 20_000_000_000, 1_000_000, -8, 1_700_000_000)).unwrap();
        assert_eq!(p.price, 20_000_000_000);
        assert_eq!(p.expo, -8);
        assert_eq!(p.publish_time, 1_700_000_000);
        assert_eq!(p.feed_id, [9u8; 32]);
    }

    #[test]
    fn rejects_partial_verification() {
        assert!(decode_pyth(&pyth_bytes(false, 1, 0, -8, 1)).is_err());
    }

    #[test]
    fn rejects_wrong_discriminator_and_short_data() {
        let mut b = pyth_bytes(true, 1, 0, -8, 1);
        b[0] ^= 1;
        assert!(decode_pyth(&b).is_err());
        assert!(decode_pyth(&PRICE_UPDATE_V2_DISC).is_err());
    }

    #[test]
    fn compares_across_exponents() {
        // $200.00 with expo -8 vs strike 200 with expo 0
        assert!(price_at_or_above(20_000_000_000, -8, 200, 0).unwrap());
        assert!(!price_at_or_above(19_999_999_999, -8, 200, 0).unwrap());
        // strike with finer exponent than price
        assert!(price_at_or_above(200, 0, 19_999_999_999, -8).unwrap());
        assert!(price_at_or_above(-5, 0, -6, 0).unwrap());
    }

    #[test]
    fn decodes_pump_curve() {
        let mut d = PUMP_CURVE_DISC.to_vec();
        d.extend([0u8; 8 * 5 + 1 + 32]);
        d[32..40].copy_from_slice(&30_000_000_000u64.to_le_bytes());
        let c = decode_pump_curve(&d).unwrap();
        assert_eq!(c, PumpCurve { real_sol_reserves: 30_000_000_000, complete: false });
        d[48] = 1;
        assert!(decode_pump_curve(&d).unwrap().complete);
        d[48] = 2;
        assert!(decode_pump_curve(&d).is_err(), "flag must be a bool");
        d[0] ^= 1;
        assert!(decode_pump_curve(&d).is_err(), "wrong discriminator");
    }

    #[test]
    fn confidence_band() {
        assert!(conf_ok(10_000, 50));
        assert!(!conf_ok(10_000, 51));
    }
}
