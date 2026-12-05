use anchor_lang::prelude::*;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token_2022::Token2022;
use anchor_spl::token_interface::{self, Burn, Mint, MintTo, TokenAccount, TokenInterface};

use crate::constants::*;
use crate::errors::MarkError;
use crate::events::Traded;
use crate::math;
use crate::oracle;
use crate::state::*;
use crate::util::*;

#[derive(Accounts)]
#[instruction(side: Side)]
pub struct Trade<'info> {
    #[account(mut)]
    pub trader: Signer<'info>,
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
    #[account(mut, address = market.mint_of(side) @ MarkError::AccountMismatch)]
    pub coin_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        mut,
        token::mint = currency_mint,
        token::authority = trader,
        token::token_program = currency_token_program,
    )]
    pub trader_currency: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init_if_needed, payer = trader,
        associated_token::mint = coin_mint,
        associated_token::authority = trader,
        associated_token::token_program = token_2022_program,
    )]
    pub trader_coins: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, address = market.pot @ MarkError::AccountMismatch)]
    pub pot: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(address = market.currency_token_program @ MarkError::AccountMismatch)]
    pub currency_token_program: Interface<'info, TokenInterface>,
    pub token_2022_program: Program<'info, Token2022>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

/// For pump.fun markets the pump curve account must be passed as the first remaining account,
/// and trading halts the moment the coin has graduated (the answer is then known).
fn guard_open<'info>(market: &Market, remaining: &[AccountInfo<'info>], now: i64) -> Result<()> {
    require!(market.is_open(now), MarkError::BettingClosed);
    if let Rule::Pump { pump_mint } = market.rule {
        let acc = remaining.first().ok_or(error!(MarkError::BadOracleAccount))?;
        require!(!oracle::pump_complete(acc, &pump_mint)?, MarkError::OutcomeAlreadyKnown);
    }
    Ok(())
}

fn signer_seeds(market: &Market) -> ([u8; 8], u8) {
    (market.market_id.to_le_bytes(), market.bump)
}

pub fn handle_buy<'info>(
    ctx: Context<'info, Trade<'info>>,
    side: Side,
    amount_in: u64,
    min_coins_out: u64,
) -> Result<()> {
    let now = now()?;
    require!(!ctx.accounts.config.paused, MarkError::Paused);
    guard_open(&ctx.accounts.market, ctx.remaining_accounts, now)?;
    let mk = &ctx.accounts.market;
    require!(amount_in >= mk.min_trade, MarkError::TradeTooSmall);

    let fee = math::fee_of(amount_in, mk.fee_bps).map_err(m)?;
    let net = amount_in.checked_sub(fee).ok_or(error!(MarkError::MathOverflow))?;
    let (coins, new_curve) = math::buy(*mk.curve(side), mk.c0, mk.t0, net).map_err(m)?;
    require!(coins > 0 && coins >= min_coins_out, MarkError::SlippageExceeded);

    // Money in first, then coins out.
    pay_into_pot(
        ctx.accounts.trader_currency.to_account_info(),
        ctx.accounts.trader.to_account_info(),
        &ctx.accounts.pot,
        &ctx.accounts.currency_mint,
        &ctx.accounts.currency_token_program,
        amount_in,
    )?;
    let (id, bump) = signer_seeds(mk);
    let creator = mk.creator;
    let seeds: &[&[u8]] = &[MARKET_SEED, creator.as_ref(), &id, &[bump]];
    token_interface::mint_to(
        CpiContext::new_with_signer(
            ctx.accounts.token_2022_program.key(),
            MintTo {
                mint: ctx.accounts.coin_mint.to_account_info(),
                to: ctx.accounts.trader_coins.to_account_info(),
                authority: ctx.accounts.market.to_account_info(),
            },
            &[seeds],
        ),
        coins,
    )?;

    let (cf, pf) = math::split_fee(fee, ctx.accounts.market.creator_share_bps);
    let mk = &mut ctx.accounts.market;
    *mk.curve_mut(side) = new_curve;
    mk.creator_fees_owed = mk.creator_fees_owed.checked_add(cf).ok_or(error!(MarkError::MathOverflow))?;
    mk.protocol_fees_owed = mk.protocol_fees_owed.checked_add(pf).ok_or(error!(MarkError::MathOverflow))?;
    mk.volume = mk.volume.saturating_add(amount_in);
    mk.trades = mk.trades.saturating_add(1);

    emit_trade(&ctx.accounts.market, ctx.accounts.trader.key(), side, true, amount_in, coins, fee, now);
    assert_solvent(&ctx.accounts.market, &mut ctx.accounts.pot)
}

pub fn handle_sell<'info>(
    ctx: Context<'info, Trade<'info>>,
    side: Side,
    coins_in: u64,
    min_amount_out: u64,
) -> Result<()> {
    let now = now()?;
    // Sells are allowed while paused: exits are never blocked by the admin.
    guard_open(&ctx.accounts.market, ctx.remaining_accounts, now)?;
    let mk = &ctx.accounts.market;
    require!(coins_in > 0, MarkError::TradeTooSmall);

    let (gross, new_curve) = math::sell(*mk.curve(side), mk.c0, mk.t0, coins_in).map_err(m)?;
    let fee = math::fee_of(gross, mk.fee_bps).map_err(m)?;
    let net = gross.checked_sub(fee).ok_or(error!(MarkError::TradeTooSmall))?;
    require!(net > 0 && net >= min_amount_out, MarkError::SlippageExceeded);

    // Coins in (burned) first, then money out.
    token_interface::burn(
        CpiContext::new(
            ctx.accounts.token_2022_program.key(),
            Burn {
                mint: ctx.accounts.coin_mint.to_account_info(),
                from: ctx.accounts.trader_coins.to_account_info(),
                authority: ctx.accounts.trader.to_account_info(),
            },
        ),
        coins_in,
    )?;

    let (cf, pf) = math::split_fee(fee, mk.creator_share_bps);
    {
        let mk = &mut ctx.accounts.market;
        *mk.curve_mut(side) = new_curve;
        mk.creator_fees_owed = mk.creator_fees_owed.checked_add(cf).ok_or(error!(MarkError::MathOverflow))?;
        mk.protocol_fees_owed = mk.protocol_fees_owed.checked_add(pf).ok_or(error!(MarkError::MathOverflow))?;
        mk.volume = mk.volume.saturating_add(gross);
        mk.trades = mk.trades.saturating_add(1);
    }
    pay_from_pot(
        &ctx.accounts.market,
        &ctx.accounts.pot,
        &ctx.accounts.currency_mint,
        ctx.accounts.trader_currency.to_account_info(),
        &ctx.accounts.currency_token_program,
        net,
    )?;

    emit_trade(&ctx.accounts.market, ctx.accounts.trader.key(), side, false, net, coins_in, fee, now);
    assert_solvent(&ctx.accounts.market, &mut ctx.accounts.pot)
}

#[allow(clippy::too_many_arguments)]
fn emit_trade(mk: &Account<Market>, trader: Pubkey, side: Side, is_buy: bool, amount: u64, coins: u64, fee: u64, ts: i64) {
    emit!(Traded {
        market: mk.key(),
        trader,
        side,
        is_buy,
        amount,
        coins,
        fee,
        yes_c: mk.yes.c,
        yes_t: mk.yes.t,
        no_c: mk.no.c,
        no_t: mk.no.t,
        ts,
    });
}
