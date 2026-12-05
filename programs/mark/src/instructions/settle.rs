use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

use crate::constants::*;
use crate::errors::MarkError;
use crate::events::{Challenged, Proposed};
use crate::oracle;
use crate::state::*;
use crate::util::*;

/// Accounts every settling instruction needs (the burn may move currency out of the pot).
#[derive(Accounts)]
pub struct Settle<'info> {
    pub caller: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(
        mut,
        seeds = [MARKET_SEED, market.creator.as_ref(), &market.market_id.to_le_bytes()],
        bump = market.bump,
    )]
    pub market: Box<Account<'info, Market>>,
    #[account(mut, address = market.currency_mint @ MarkError::AccountMismatch)]
    pub currency_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, address = market.pot @ MarkError::AccountMismatch)]
    pub pot: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(address = market.currency_token_program @ MarkError::AccountMismatch)]
    pub currency_token_program: Interface<'info, TokenInterface>,
    /// CHECK: Pyth PriceUpdateV2 or pump.fun bonding curve; owner, address and layout are
    /// checked in `oracle.rs`. Pass any account (e.g. the market) when not needed.
    pub oracle: UncheckedAccount<'info>,
}

fn finish(ctx: &mut Context<Settle>, outcome: Outcome, now: i64) -> Result<()> {
    let key = ctx.accounts.market.key();
    let burn = settle(&mut ctx.accounts.market, key, outcome, now)?;
    burn_from_pot(
        &ctx.accounts.market,
        &ctx.accounts.pot,
        &ctx.accounts.currency_mint,
        &ctx.accounts.currency_token_program,
        burn,
    )?;
    assert_solvent(&ctx.accounts.market, &mut ctx.accounts.pot)
}

// ---------------------------------------------------------------- Price rule

/// Submit a Pyth price for a price market. The first valid update opens a short window
/// during which any update published CLOSER to the reading time replaces it.
pub fn handle_settle_price(ctx: Context<Settle>) -> Result<()> {
    let now = now()?;
    let cfg = &ctx.accounts.config;
    let mk = &ctx.accounts.market;
    let Rule::Price { feed_id, .. } = mk.rule else {
        return err!(MarkError::WrongRule);
    };
    require!(now >= mk.settle_ts, MarkError::TooSoon);

    let p = oracle::load_pyth(&ctx.accounts.oracle.to_account_info())?;
    require!(p.feed_id == feed_id, MarkError::WrongFeed);
    require!(p.publish_time >= mk.settle_ts, MarkError::PriceTooEarly);
    require!(
        p.publish_time <= mk.settle_ts.saturating_add(cfg.price_max_delay_secs),
        MarkError::PriceTooLate
    );
    require!(oracle::conf_ok(p.price, p.conf), MarkError::PriceTooUncertain);

    let window = cfg.price_window_secs;
    let caller = ctx.accounts.caller.key();
    let mk = &mut ctx.accounts.market;
    match mk.stage {
        Stage::Live => {
            mk.stage = Stage::Proposed;
            mk.proposed_ts = now;
        }
        Stage::Proposed => {
            require!(now < mk.proposed_ts.saturating_add(window), MarkError::WindowClosed);
            require!(p.publish_time < mk.proposed_publish_ts, MarkError::NotCloser);
        }
        _ => return err!(MarkError::WrongStage),
    }
    mk.proposer = caller;
    mk.proposed_price = p.price;
    mk.proposed_expo = p.expo;
    mk.proposed_publish_ts = p.publish_time;
    emit!(Proposed {
        market: mk.key(),
        proposer: caller,
        outcome: None,
        price: p.price,
        expo: p.expo,
        publish_ts: p.publish_time,
        bond: 0,
        evidence: String::new(),
    });
    Ok(())
}

/// After the window, compare the winning price with the strike and settle.
pub fn handle_finalize_price(mut ctx: Context<Settle>) -> Result<()> {
    let now = now()?;
    let mk = &ctx.accounts.market;
    let Rule::Price { strike, strike_expo, above, .. } = mk.rule else {
        return err!(MarkError::WrongRule);
    };
    require!(mk.stage == Stage::Proposed, MarkError::WrongStage);
    require!(
        now >= mk.proposed_ts.saturating_add(ctx.accounts.config.price_window_secs),
        MarkError::WindowOpen
    );
    let at_or_above = oracle::price_at_or_above(mk.proposed_price, mk.proposed_expo, strike, strike_expo)?;
    let yes = if above { at_or_above } else { !at_or_above };
    finish(&mut ctx, if yes { Outcome::Yes } else { Outcome::No }, now)
}

// ---------------------------------------------------------------- Pump rule

/// YES if graduation is observed before the deadline; NO if the coin has not graduated by
/// the deadline (the flag never reverts, so "not yet" after the deadline means "never in time").
/// If graduation is first observed after the deadline we cannot prove when it happened: VOID.
pub fn handle_settle_pump(mut ctx: Context<Settle>) -> Result<()> {
    let now = now()?;
    let mk = &ctx.accounts.market;
    let Rule::Pump { pump_mint } = mk.rule else {
        return err!(MarkError::WrongRule);
    };
    require!(mk.stage == Stage::Live, MarkError::WrongStage);
    let complete = oracle::pump_complete(&ctx.accounts.oracle.to_account_info(), &pump_mint)?;
    let outcome = match (complete, now < mk.settle_ts) {
        (true, true) => Outcome::Yes,
        (true, false) => Outcome::Void,
        (false, false) => Outcome::No,
        (false, true) => return err!(MarkError::TooSoon),
    };
    finish(&mut ctx, outcome, now)
}

// ---------------------------------------------------------------- Community rule

#[derive(Accounts)]
pub struct Bonded<'info> {
    #[account(mut)]
    pub caller: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(
        mut,
        seeds = [MARKET_SEED, market.creator.as_ref(), &market.market_id.to_le_bytes()],
        bump = market.bump,
    )]
    pub market: Box<Account<'info, Market>>,
    #[account(address = market.currency_mint @ MarkError::AccountMismatch)]
    pub currency_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        mut,
        token::mint = currency_mint,
        token::authority = caller,
        token::token_program = currency_token_program,
    )]
    pub caller_currency: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, address = market.pot @ MarkError::AccountMismatch)]
    pub pot: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(address = market.currency_token_program @ MarkError::AccountMismatch)]
    pub currency_token_program: Interface<'info, TokenInterface>,
}

/// Bond = max(minimum, bond_bps of the pot) so lying about a big market is never cheap.
pub fn required_bond(mk: &Market, bond_bps: u16) -> Result<u64> {
    let pot = mk
        .reserve(Side::Yes)
        .checked_add(mk.reserve(Side::No))
        .ok_or(error!(MarkError::MathOverflow))?;
    let scaled = ((pot as u128) * (bond_bps as u128) / (BPS as u128)) as u64;
    Ok(scaled.max(mk.min_bond))
}

pub fn handle_propose(ctx: Context<Bonded>, outcome: Outcome, evidence: String) -> Result<()> {
    let now = now()?;
    let cfg = &ctx.accounts.config;
    let mk = &ctx.accounts.market;
    require!(mk.rule == Rule::Community, MarkError::WrongRule);
    require!(mk.stage == Stage::Live, MarkError::WrongStage);
    require!(now >= mk.settle_ts, MarkError::TooSoon);
    check_text(&evidence, 0, MAX_URI_LEN)?;
    let caller = ctx.accounts.caller.key();
    if caller != mk.creator {
        require!(
            now >= mk.settle_ts.saturating_add(cfg.creator_exclusive_secs),
            MarkError::CreatorsTurn
        );
    }
    let bond = required_bond(mk, cfg.bond_bps)?;
    pay_into_pot(
        ctx.accounts.caller_currency.to_account_info(),
        ctx.accounts.caller.to_account_info(),
        &ctx.accounts.pot,
        &ctx.accounts.currency_mint,
        &ctx.accounts.currency_token_program,
        bond,
    )?;
    let mk = &mut ctx.accounts.market;
    mk.bonds_held = mk.bonds_held.checked_add(bond).ok_or(error!(MarkError::MathOverflow))?;
    mk.proposer = caller;
    mk.proposed_outcome = Some(outcome);
    mk.proposal_bond = bond;
    mk.proposed_ts = now;
    mk.stage = Stage::Proposed;
    emit!(Proposed {
        market: mk.key(),
        proposer: caller,
        outcome: Some(outcome),
        price: 0,
        expo: 0,
        publish_ts: 0,
        bond,
        evidence,
    });
    assert_solvent(&ctx.accounts.market, &mut ctx.accounts.pot)
}

pub fn handle_challenge(ctx: Context<Bonded>) -> Result<()> {
    let now = now()?;
    let cfg = &ctx.accounts.config;
    let mk = &ctx.accounts.market;
    require!(mk.rule == Rule::Community, MarkError::WrongRule);
    require!(mk.stage == Stage::Proposed, MarkError::WrongStage);
    require!(
        now < mk.proposed_ts.saturating_add(cfg.community_window_secs),
        MarkError::WindowClosed
    );
    let caller = ctx.accounts.caller.key();
    require_keys_neq!(caller, mk.proposer, MarkError::BadParams);
    let bond = mk.proposal_bond;
    pay_into_pot(
        ctx.accounts.caller_currency.to_account_info(),
        ctx.accounts.caller.to_account_info(),
        &ctx.accounts.pot,
        &ctx.accounts.currency_mint,
        &ctx.accounts.currency_token_program,
        bond,
    )?;
    let mk = &mut ctx.accounts.market;
    mk.bonds_held = mk.bonds_held.checked_add(bond).ok_or(error!(MarkError::MathOverflow))?;
    mk.challenger = caller;
    mk.disputed_ts = now;
    mk.stage = Stage::Disputed;
    emit!(Challenged { market: mk.key(), challenger: caller, bond });
    assert_solvent(&ctx.accounts.market, &mut ctx.accounts.pot)
}

#[derive(Accounts)]
pub struct Resolve<'info> {
    pub caller: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(
        mut,
        seeds = [MARKET_SEED, market.creator.as_ref(), &market.market_id.to_le_bytes()],
        bump = market.bump,
    )]
    pub market: Box<Account<'info, Market>>,
    #[account(mut, address = market.currency_mint @ MarkError::AccountMismatch)]
    pub currency_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, address = market.pot @ MarkError::AccountMismatch)]
    pub pot: Box<InterfaceAccount<'info, TokenAccount>>,
    /// Receives the proposer's bond (or both bonds if the proposer wins the dispute).
    #[account(mut, token::mint = currency_mint, token::authority = market.proposer, token::token_program = currency_token_program)]
    pub proposer_currency: Box<InterfaceAccount<'info, TokenAccount>>,
    /// Receives the challenger's bond back, or both bonds if the challenger wins.
    /// Omit when there was no challenge.
    #[account(mut, token::mint = currency_mint, token::authority = market.challenger, token::token_program = currency_token_program)]
    pub challenger_currency: Option<Box<InterfaceAccount<'info, TokenAccount>>>,
    #[account(address = market.currency_token_program @ MarkError::AccountMismatch)]
    pub currency_token_program: Interface<'info, TokenInterface>,
}

fn settle_and_burn(ctx: &mut Context<Resolve>, outcome: Outcome, now: i64) -> Result<()> {
    let key = ctx.accounts.market.key();
    let burn = settle(&mut ctx.accounts.market, key, outcome, now)?;
    burn_from_pot(
        &ctx.accounts.market,
        &ctx.accounts.pot,
        &ctx.accounts.currency_mint,
        &ctx.accounts.currency_token_program,
        burn,
    )
}

fn release_bonds(ctx: &mut Context<Resolve>, to_proposer: u64, to_challenger: u64) -> Result<()> {
    let total = to_proposer.checked_add(to_challenger).ok_or(error!(MarkError::MathOverflow))?;
    ctx.accounts.market.bonds_held = ctx
        .accounts
        .market
        .bonds_held
        .checked_sub(total)
        .ok_or(error!(MarkError::MathOverflow))?;
    pay_from_pot(
        &ctx.accounts.market,
        &ctx.accounts.pot,
        &ctx.accounts.currency_mint,
        ctx.accounts.proposer_currency.to_account_info(),
        &ctx.accounts.currency_token_program,
        to_proposer,
    )?;
    if to_challenger > 0 {
        let acc = ctx
            .accounts
            .challenger_currency
            .as_ref()
            .ok_or(error!(MarkError::AccountMismatch))?;
        pay_from_pot(
            &ctx.accounts.market,
            &ctx.accounts.pot,
            &ctx.accounts.currency_mint,
            acc.to_account_info(),
            &ctx.accounts.currency_token_program,
            to_challenger,
        )?;
    }
    assert_solvent(&ctx.accounts.market, &mut ctx.accounts.pot)
}

/// Unchallenged proposal stands after the window; the proposer gets the bond back.
pub fn handle_finalize_proposal(mut ctx: Context<Resolve>) -> Result<()> {
    let now = now()?;
    let mk = &ctx.accounts.market;
    require!(mk.rule == Rule::Community, MarkError::WrongRule);
    require!(mk.stage == Stage::Proposed, MarkError::WrongStage);
    require!(
        now >= mk.proposed_ts.saturating_add(ctx.accounts.config.community_window_secs),
        MarkError::WindowOpen
    );
    let outcome = mk.proposed_outcome.ok_or(error!(MarkError::BadOutcome))?;
    let bond = mk.proposal_bond;
    settle_and_burn(&mut ctx, outcome, now)?;
    release_bonds(&mut ctx, bond, 0)
}

/// The Tribunal rules on a dispute. Whoever was right takes both bonds.
pub fn handle_tribunal_rule(mut ctx: Context<Resolve>, outcome: Outcome) -> Result<()> {
    let now = now()?;
    require_keys_eq!(ctx.accounts.caller.key(), ctx.accounts.config.tribunal, MarkError::NotTribunal);
    let mk = &ctx.accounts.market;
    require!(mk.stage == Stage::Disputed, MarkError::WrongStage);
    let proposer_right = mk.proposed_outcome == Some(outcome);
    let both = mk.proposal_bond.checked_mul(2).ok_or(error!(MarkError::MathOverflow))?;
    settle_and_burn(&mut ctx, outcome, now)?;
    if proposer_right {
        release_bonds(&mut ctx, both, 0)
    } else {
        release_bonds(&mut ctx, 0, both)
    }
}

/// The Tribunal failed to rule in time: VOID, everyone refunded, both bonds returned.
pub fn handle_dispute_timeout(mut ctx: Context<Resolve>) -> Result<()> {
    let now = now()?;
    let mk = &ctx.accounts.market;
    require!(mk.stage == Stage::Disputed, MarkError::WrongStage);
    require!(
        now >= mk.disputed_ts.saturating_add(ctx.accounts.config.tribunal_timeout_secs),
        MarkError::WindowOpen
    );
    let bond = mk.proposal_bond;
    settle_and_burn(&mut ctx, Outcome::Void, now)?;
    release_bonds(&mut ctx, bond, bond)
}

/// Nobody settled the market long after it was due (oracle outage, absent creator): VOID.
pub fn handle_void_stale(mut ctx: Context<Settle>) -> Result<()> {
    let now = now()?;
    let mk = &ctx.accounts.market;
    require!(mk.stage == Stage::Live, MarkError::WrongStage);
    require!(
        now >= mk.settle_ts.saturating_add(ctx.accounts.config.stale_void_secs),
        MarkError::NotStale
    );
    finish(&mut ctx, Outcome::Void, now)
}
