#![allow(unexpected_cfgs)]
#![allow(clippy::result_large_err)]
//! # Mark: talk is cheap, calls aren't
//!
//! v2 (`instructions/calls.rs`, the product): `launch_call` turns a public call into a YES/NO
//! market on the sponsor's pm-AMM with a Mark PDA as its only authority, so it can only be
//! resolved by `settle_call` (first verified Pyth update after the deadline, or a launchpad
//! graduation observed before it), `judge_call` (a majority of the judges named at launch) or
//! `expire_call` (the launch default, once the grace period has passed). The rule is fixed at launch.
//!
//! v1 (twin constant-product bonding curves paying into one pot, settled by Pyth, pump.fun, or
//! bonded, challengeable community proposals) is compiled only with the `legacy` cargo feature.
//! Its safety properties:
//!   * the pot always holds at least what the market owes (`assert_solvent`);
//!   * no instruction lets an admin move pot money or block redemptions;
//!   * outcomes are write-once.

pub mod constants;
pub mod errors;
pub mod instructions;
pub mod oracle;
#[cfg(feature = "legacy")]
pub mod events;
#[cfg(feature = "legacy")]
pub mod math;
#[cfg(feature = "legacy")]
pub mod state;
#[cfg(feature = "legacy")]
pub mod util;

use anchor_lang::prelude::*;

pub use instructions::*;
#[cfg(feature = "legacy")]
pub use state::*;

declare_id!("5JWBKkb4MbkF1TQSMrDWHM5qmUwCT1oZkoFCq2wBfrVt");

// Anchor's IDL builder does not honour `#[cfg]` on individual instructions, so the feature selects
// between two program modules. Keep the v2 instructions identical in both.
#[cfg(not(feature = "legacy"))]
#[program]
pub mod mark {
    use super::*;

    // ---------- Mark v2: calls on the pm-AMM ----------
    /// Create a pm-AMM market whose only authority is a Mark PDA bound to an immutable rule.
    pub fn launch_call(ctx: Context<LaunchCall>, args: LaunchCallArgs) -> Result<()> {
        instructions::calls::launch_call(ctx, args)
    }
    /// Anyone cranks: resolves the pm-AMM market from the signed price or the graduation flag.
    pub fn settle_call(ctx: Context<SettleCall>) -> Result<()> {
        instructions::calls::settle_call(ctx)
    }
    /// A judge named at launch votes YES, NO or VOID; a majority settles the call.
    pub fn judge_call(ctx: Context<JudgeCall>, vote: Vote) -> Result<()> {
        instructions::calls::judge_call(ctx, vote)
    }
    /// Anyone records a launchpad graduation before the deadline (only then does it count as YES).
    pub fn observe_graduation(ctx: Context<ObserveGraduation>) -> Result<()> {
        instructions::calls::observe_graduation(ctx)
    }
    /// Anyone, after the grace period: resolves a still-unsettled call to its launch default.
    pub fn expire_call(ctx: Context<ExpireCall>) -> Result<()> {
        instructions::calls::expire_call(ctx)
    }
    /// Pay out the caller's half of the pm-AMM trading fees: 80% to the caller, 20% to the treasury.
    pub fn claim_call_fees(ctx: Context<ClaimCallFees>) -> Result<()> {
        instructions::calls::claim_call_fees(ctx)
    }
}

#[cfg(feature = "legacy")]
#[program]
pub mod mark {
    use super::*;

    // ---------- Mark v2: calls on the pm-AMM ----------
    /// Create a pm-AMM market whose only authority is a Mark PDA bound to an immutable rule.
    pub fn launch_call(ctx: Context<LaunchCall>, args: LaunchCallArgs) -> Result<()> {
        instructions::calls::launch_call(ctx, args)
    }
    /// Anyone cranks: resolves the pm-AMM market from the signed price or the graduation flag.
    pub fn settle_call(ctx: Context<SettleCall>) -> Result<()> {
        instructions::calls::settle_call(ctx)
    }
    /// A judge named at launch votes YES, NO or VOID; a majority settles the call.
    pub fn judge_call(ctx: Context<JudgeCall>, vote: Vote) -> Result<()> {
        instructions::calls::judge_call(ctx, vote)
    }
    /// Anyone records a launchpad graduation before the deadline (only then does it count as YES).
    pub fn observe_graduation(ctx: Context<ObserveGraduation>) -> Result<()> {
        instructions::calls::observe_graduation(ctx)
    }
    /// Anyone, after the grace period: resolves a still-unsettled call to its launch default.
    pub fn expire_call(ctx: Context<ExpireCall>) -> Result<()> {
        instructions::calls::expire_call(ctx)
    }
    /// Pay out the caller's half of the pm-AMM trading fees: 80% to the caller, 20% to the treasury.
    pub fn claim_call_fees(ctx: Context<ClaimCallFees>) -> Result<()> {
        instructions::calls::claim_call_fees(ctx)
    }

    // ---------- v1: twin bonding curves (cargo feature `legacy`) ----------
    // ---- admin ----
    pub fn init_config(ctx: Context<InitConfig>, params: ConfigParams) -> Result<()> {
        instructions::admin::handle_init_config(ctx, params)
    }
    pub fn set_config(ctx: Context<SetConfig>, params: ConfigParams, new_admin: Option<Pubkey>) -> Result<()> {
        instructions::admin::handle_set_config(ctx, params, new_admin)
    }
    pub fn add_currency(ctx: Context<AddCurrency>, params: CurrencyParams) -> Result<()> {
        instructions::admin::handle_add_currency(ctx, params)
    }
    pub fn set_currency(ctx: Context<SetCurrency>, params: CurrencyParams) -> Result<()> {
        instructions::admin::handle_set_currency(ctx, params)
    }

    // ---- markets ----
    pub fn create_market(ctx: Context<CreateMarket>, args: CreateMarketArgs) -> Result<()> {
        instructions::create_market::handle_create_market(ctx, args)
    }
    pub fn buy<'info>(
        ctx: Context<'info, Trade<'info>>,
        side: Side,
        amount_in: u64,
        min_coins_out: u64,
    ) -> Result<()> {
        instructions::trade::handle_buy(ctx, side, amount_in, min_coins_out)
    }
    pub fn sell<'info>(
        ctx: Context<'info, Trade<'info>>,
        side: Side,
        coins_in: u64,
        min_amount_out: u64,
    ) -> Result<()> {
        instructions::trade::handle_sell(ctx, side, coins_in, min_amount_out)
    }

    // ---- settlement ----
    pub fn settle_price(ctx: Context<Settle>) -> Result<()> {
        instructions::settle::handle_settle_price(ctx)
    }
    pub fn finalize_price(ctx: Context<Settle>) -> Result<()> {
        instructions::settle::handle_finalize_price(ctx)
    }
    pub fn settle_pump(ctx: Context<Settle>) -> Result<()> {
        instructions::settle::handle_settle_pump(ctx)
    }
    pub fn propose(ctx: Context<Bonded>, outcome: Outcome, evidence: String) -> Result<()> {
        instructions::settle::handle_propose(ctx, outcome, evidence)
    }
    pub fn challenge(ctx: Context<Bonded>) -> Result<()> {
        instructions::settle::handle_challenge(ctx)
    }
    pub fn finalize_proposal(ctx: Context<Resolve>) -> Result<()> {
        instructions::settle::handle_finalize_proposal(ctx)
    }
    pub fn tribunal_rule(ctx: Context<Resolve>, outcome: Outcome) -> Result<()> {
        instructions::settle::handle_tribunal_rule(ctx, outcome)
    }
    pub fn dispute_timeout(ctx: Context<Resolve>) -> Result<()> {
        instructions::settle::handle_dispute_timeout(ctx)
    }
    pub fn void_stale(ctx: Context<Settle>) -> Result<()> {
        instructions::settle::handle_void_stale(ctx)
    }

    // ---- after settlement ----
    pub fn redeem(ctx: Context<Redeem>, side: Side, coins: u64, close: bool) -> Result<()> {
        instructions::redeem::handle_redeem(ctx, side, coins, close)
    }
    pub fn burn_to_ash(ctx: Context<Redeem>, side: Side, coins: u64) -> Result<()> {
        instructions::redeem::handle_burn_to_ash(ctx, side, coins)
    }
    pub fn claim_creator_fees(ctx: Context<ClaimFees>) -> Result<()> {
        instructions::redeem::handle_claim_creator_fees(ctx)
    }
    pub fn claim_protocol_fees(ctx: Context<ClaimFees>) -> Result<()> {
        instructions::redeem::handle_claim_protocol_fees(ctx)
    }
}
