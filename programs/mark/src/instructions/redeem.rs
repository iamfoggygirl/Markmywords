use anchor_lang::prelude::*;
use anchor_spl::token_2022::Token2022;
use anchor_spl::token_interface::{
    self, Burn, CloseAccount, Mint, TokenAccount, TokenInterface,
};

use crate::constants::*;
use crate::errors::MarkError;
use crate::events::{Ashed, FeesClaimed, Redeemed};
use crate::math;
use crate::state::*;
use crate::util::*;

#[derive(Accounts)]
#[instruction(side: Side)]
pub struct Redeem<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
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
        token::mint = coin_mint,
        token::authority = owner,
        token::token_program = token_2022_program,
    )]
    pub owner_coins: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        token::mint = currency_mint,
        token::authority = owner,
        token::token_program = currency_token_program,
    )]
    pub owner_currency: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, address = market.pot @ MarkError::AccountMismatch)]
    pub pot: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init_if_needed, payer = owner, space = 8 + Profile::INIT_SPACE,
        seeds = [PROFILE_SEED, owner.key().as_ref()], bump
    )]
    pub profile: Box<Account<'info, Profile>>,
    #[account(address = market.currency_token_program @ MarkError::AccountMismatch)]
    pub currency_token_program: Interface<'info, TokenInterface>,
    pub token_2022_program: Program<'info, Token2022>,
    pub system_program: Program<'info, System>,
}

fn burn_coins(ctx: &Context<Redeem>, coins: u64) -> Result<()> {
    token_interface::burn(
        CpiContext::new(
            ctx.accounts.token_2022_program.key(),
            Burn {
                mint: ctx.accounts.coin_mint.to_account_info(),
                from: ctx.accounts.owner_coins.to_account_info(),
                authority: ctx.accounts.owner.to_account_info(),
            },
        ),
        coins,
    )
}

fn close_if_empty(ctx: &mut Context<Redeem>) -> Result<()> {
    ctx.accounts.owner_coins.reload()?;
    if ctx.accounts.owner_coins.amount == 0 {
        // Returns the token account's rent (about 0.002 SOL) to the owner.
        token_interface::close_account(CpiContext::new(
            ctx.accounts.token_2022_program.key(),
            CloseAccount {
                account: ctx.accounts.owner_coins.to_account_info(),
                destination: ctx.accounts.owner.to_account_info(),
                authority: ctx.accounts.owner.to_account_info(),
            },
        ))?;
    }
    Ok(())
}

fn touch_profile(p: &mut Profile, wallet: Pubkey, bump: u8) {
    if p.wallet == Pubkey::default() {
        p.wallet = wallet;
        p.bump = bump;
    }
}

/// Cash: winning (or VOID) coins become their share of the pot. No fee, no deadline.
pub fn handle_redeem(mut ctx: Context<Redeem>, side: Side, coins: u64, close: bool) -> Result<()> {
    let mk = &ctx.accounts.market;
    require!(mk.stage == Stage::Settled, MarkError::NotSettled);
    require!(coins > 0, MarkError::NothingToClaim);
    let (pot_x, supply_x) = match side {
        Side::Yes => (mk.pot_yes, mk.supply_yes),
        Side::No => (mk.pot_no, mk.supply_no),
    };
    let amount = math::pro_rata(coins, pot_x, supply_x).map_err(m)?;
    require!(amount > 0, MarkError::NothingToClaim);
    let won = matches!(
        (mk.outcome, side),
        (Some(Outcome::Yes), Side::Yes) | (Some(Outcome::No), Side::No)
    );

    burn_coins(&ctx, coins)?;
    let mk = &mut ctx.accounts.market;
    mk.paid_out = mk.paid_out.checked_add(amount).ok_or(error!(MarkError::MathOverflow))?;
    pay_from_pot(
        &ctx.accounts.market,
        &ctx.accounts.pot,
        &ctx.accounts.currency_mint,
        ctx.accounts.owner_currency.to_account_info(),
        &ctx.accounts.currency_token_program,
        amount,
    )?;

    let owner = ctx.accounts.owner.key();
    let bump = ctx.bumps.profile;
    let p = &mut ctx.accounts.profile;
    touch_profile(p, owner, bump);
    if won {
        p.wins = p.wins.saturating_add(1);
        p.reputation = p.reputation.saturating_add(10);
    }
    emit!(Redeemed { market: ctx.accounts.market.key(), owner, side, coins, amount });
    assert_solvent(&ctx.accounts.market, &mut ctx.accounts.pot)?;
    if close {
        close_if_empty(&mut ctx)?;
    }
    Ok(())
}

/// Ash: losing coins are burned for reputation, and the empty account's rent comes back.
pub fn handle_burn_to_ash(mut ctx: Context<Redeem>, side: Side, coins: u64) -> Result<()> {
    let mk = &ctx.accounts.market;
    require!(mk.stage == Stage::Settled, MarkError::NotSettled);
    let losing = matches!(
        (mk.outcome, side),
        (Some(Outcome::Yes), Side::No) | (Some(Outcome::No), Side::Yes)
    );
    require!(losing, MarkError::NotLosingSide);
    require!(coins > 0, MarkError::NothingToClaim);
    burn_coins(&ctx, coins)?;
    let owner = ctx.accounts.owner.key();
    let bump = ctx.bumps.profile;
    let p = &mut ctx.accounts.profile;
    touch_profile(p, owner, bump);
    p.ashes = p.ashes.saturating_add(1);
    p.reputation = p.reputation.saturating_add(2);
    emit!(Ashed { market: ctx.accounts.market.key(), owner, side, coins });
    close_if_empty(&mut ctx)
}

#[derive(Accounts)]
pub struct ClaimFees<'info> {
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
    #[account(mut, token::mint = currency_mint, token::token_program = currency_token_program)]
    pub destination: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, address = market.pot @ MarkError::AccountMismatch)]
    pub pot: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(address = market.currency_token_program @ MarkError::AccountMismatch)]
    pub currency_token_program: Interface<'info, TokenInterface>,
}

/// Creator fees go only to a token account the creator owns; anyone may trigger the payout.
pub fn handle_claim_creator_fees(ctx: Context<ClaimFees>) -> Result<()> {
    require_keys_eq!(ctx.accounts.destination.owner, ctx.accounts.market.creator, MarkError::NotCreator);
    claim(ctx, true)
}

/// Protocol fees go only to the treasury's token account; anyone may trigger the payout.
pub fn handle_claim_protocol_fees(ctx: Context<ClaimFees>) -> Result<()> {
    require_keys_eq!(ctx.accounts.destination.owner, ctx.accounts.config.treasury, MarkError::AccountMismatch);
    claim(ctx, false)
}

fn claim(mut ctx: Context<ClaimFees>, creator: bool) -> Result<()> {
    let mk = &mut ctx.accounts.market;
    let amount = if creator {
        std::mem::take(&mut mk.creator_fees_owed)
    } else {
        std::mem::take(&mut mk.protocol_fees_owed)
    };
    require!(amount > 0, MarkError::NothingToClaim);
    pay_from_pot(
        &ctx.accounts.market,
        &ctx.accounts.pot,
        &ctx.accounts.currency_mint,
        ctx.accounts.destination.to_account_info(),
        &ctx.accounts.currency_token_program,
        amount,
    )?;
    emit!(FeesClaimed {
        market: ctx.accounts.market.key(),
        to: ctx.accounts.destination.owner,
        amount,
        creator,
    });
    assert_solvent(&ctx.accounts.market, &mut ctx.accounts.pot)?;
    let _ = &mut ctx;
    Ok(())
}
