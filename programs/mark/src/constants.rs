use anchor_lang::prelude::*;

// ---------- PDA seeds (v1 legacy markets) ----------
pub const CONFIG_SEED: &[u8] = b"config";
pub const CURRENCY_SEED: &[u8] = b"currency";
pub const MARKET_SEED: &[u8] = b"market";
pub const MINT_SEED: &[u8] = b"mint";
pub const POT_SEED: &[u8] = b"pot";
pub const PROFILE_SEED: &[u8] = b"profile";

// ---------- External programs ----------
/// Pyth Solana Receiver (same address on mainnet and devnet).
pub const PYTH_RECEIVER_ID: Pubkey = pubkey!("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");
/// Pump.fun bonding-curve program (same address on mainnet and devnet).
pub const PUMP_PROGRAM_ID: Pubkey = pubkey!("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
pub const PUMP_CURVE_SEED: &[u8] = b"bonding-curve";
/// A launchpad curve graduates at about 85 SOL of real reserves.
pub const PUMP_GRADUATION_LAMPORTS: u64 = 85_000_000_000;
/// Launchpad calls need at least this much SOL still to raise at launch. Forcing graduation from
/// R SOL away costs about 0.261*R^2/(85 + 0.261*R) SOL, so this keeps that cost large relative to
/// a pot that a short call can gather (derivation: docs/mechanism.md).
pub const MIN_SOL_TO_GRADUATE_LAMPORTS: u64 = 40_000_000_000;
/// Launchpad calls may stay open at most 72 hours.
pub const MAX_LAUNCHPAD_OPEN_SECS: i64 = 72 * 60 * 60;

// ---------- Collateral allowlist (Mark v2 calls) ----------
/// Circle USDC on mainnet-beta.
pub const MAINNET_USDC: Pubkey = pubkey!("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
/// Mock USDC used by the pm-AMM devnet faucet.
pub const DEVNET_MUSDC: Pubkey = pubkey!("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
/// The only collateral a call may use. The cluster is chosen at build time so one binary can never
/// accept the other cluster's mint: the default build is mainnet (USDC), `--features devnet`
/// selects devnet mUSDC. Tests run the default build and materialise a mint account at the
/// mainnet USDC address inside LiteSVM, so no test-only mint is compiled into the program.
#[cfg(not(feature = "devnet"))]
pub const COLLATERAL_MINT: Pubkey = MAINNET_USDC;
#[cfg(feature = "devnet")]
pub const COLLATERAL_MINT: Pubkey = DEVNET_MUSDC;

// ---------- Coins ----------
/// Outcome coins use the same decimals as USDC.
pub const COIN_DECIMALS: u8 = 6;

// ---------- Limits ----------
pub const BPS: u64 = 10_000;
pub const MAX_FEE_BPS: u16 = 500; // hard cap: fees can never exceed 5%
pub const MAX_QUESTION_LEN: usize = 160;
pub const MAX_TITLE_LEN: usize = 24;
pub const MAX_TICKER_LEN: usize = 6;
pub const MAX_URI_LEN: usize = 160;
/// v1: a market must stay open for at least this long.
pub const MIN_OPEN_SECS: i64 = 60;
/// A market may not settle more than ~2 years out.
pub const MAX_HORIZON_SECS: i64 = 2 * 365 * 24 * 60 * 60;
/// Pyth: refuse prices whose confidence band is wider than 0.5% of the price.
pub const MAX_CONF_BPS: u64 = 50;
/// Pyth: largest exponent gap we normalise across (prevents overflow).
pub const MAX_EXPO_GAP: u32 = 18;
