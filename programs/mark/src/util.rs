//! Shared helpers: token transfers, settlement snapshot, solvency check, text validation.

use anchor_lang::prelude::*;
use anchor_spl::token_interface::{
    self, Burn, Mint, TokenAccount, TokenInterface, TransferChecked,
};

use crate::constants::*;
use crate::errors::MarkError;
use crate::events::Settled;
use crate::math;
use crate::state::*;

pub fn now() -> Result<i64> {
    Ok(Clock::get()?.unix_timestamp)
}

pub fn m(e: math::MathError) -> Error {
    match e {
        math::MathError::OverSupply => error!(MarkError::InsufficientSupply),
        math::MathError::ZeroOut => error!(MarkError::TradeTooSmall),
        math::MathError::Overflow => error!(MarkError::MathOverflow),
    }
}

/// Transfer currency out of the pot, signed by the market PDA.
pub fn pay_from_pot<'info>(
    market: &Account<'info, Market>,
    pot: &InterfaceAccount<'info, TokenAccount>,
    mint: &InterfaceAccount<'info, Mint>,
    to: AccountInfo<'info>,
    token_program: &Interface<'info, TokenInterface>,
    amount: u64,
) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    let id = market.market_id.to_le_bytes();
    let seeds: &[&[u8]] = &[MARKET_SEED, market.creator.as_ref(), &id, &[market.bump]];
    token_interface::transfer_checked(
        CpiContext::new_with_signer(
            token_program.key(),
            TransferChecked {
                from: pot.to_account_info(),
                mint: mint.to_account_info(),
                to,
                authority: market.to_account_info(),
            },
            &[seeds],
        ),
        amount,
        mint.decimals,
    )
}

/// Transfer currency from a user into the pot.
pub fn pay_into_pot<'info>(
    from: AccountInfo<'info>,
    authority: AccountInfo<'info>,
    pot: &InterfaceAccount<'info, TokenAccount>,
    mint: &InterfaceAccount<'info, Mint>,
    token_program: &Interface<'info, TokenInterface>,
    amount: u64,
) -> Result<()> {
    token_interface::transfer_checked(
        CpiContext::new(
            token_program.key(),
            TransferChecked {
                from,
                mint: mint.to_account_info(),
                to: pot.to_account_info(),
                authority,
            },
        ),
        amount,
        mint.decimals,
    )
}

/// Fails the transaction if the pot holds less than the market owes.
pub fn assert_solvent(market: &Market, pot: &mut InterfaceAccount<TokenAccount>) -> Result<()> {
    pot.reload()?;
    let owed = market.liabilities().ok_or(error!(MarkError::MathOverflow))?;
    require!(pot.amount >= owed, MarkError::Insolvent);
    Ok(())
}

/// Freeze the curves and record what each side's coins redeem for.
/// Returns how much currency must be burned from the pot (community burns).
pub fn settle(market: &mut Market, market_key: Pubkey, mut outcome: Outcome, now: i64) -> Result<u64> {
    require!(market.stage != Stage::Settled, MarkError::WrongStage);
    let ry = market.reserve(Side::Yes);
    let rn = market.reserve(Side::No);
    let sy = market.supply(Side::Yes);
    let sn = market.supply(Side::No);

    // Nobody holds the winning side: refund everyone instead of stranding the pot.
    if (outcome == Outcome::Yes && sy == 0) || (outcome == Outcome::No && sn == 0) {
        outcome = Outcome::Void;
    }

    let mut burn = 0u64;
    match outcome {
        Outcome::Void => {
            market.pot_yes = ry;
            market.pot_no = rn;
        }
        Outcome::Yes | Outcome::No => {
            let losing = if outcome == Outcome::Yes { rn } else { ry };
            burn = ((losing as u128) * (market.burn_bps as u128) / (BPS as u128)) as u64;
            let total = ry
                .checked_add(rn)
                .and_then(|v| v.checked_sub(burn))
                .ok_or(error!(MarkError::MathOverflow))?;
            if outcome == Outcome::Yes {
                market.pot_yes = total;
                market.pot_no = 0;
            } else {
                market.pot_yes = 0;
                market.pot_no = total;
            }
        }
    }
    market.supply_yes = sy;
    market.supply_no = sn;
    market.burned = burn;
    market.outcome = Some(outcome);
    market.settled_ts = now;
    market.stage = Stage::Settled;

    emit!(Settled {
        market: market_key,
        outcome,
        pot_yes: market.pot_yes,
        supply_yes: sy,
        pot_no: market.pot_no,
        supply_no: sn,
        burned: burn,
        ts: now,
    });
    Ok(burn)
}

/// Burn currency from the pot (community-burn markets only).
pub fn burn_from_pot<'info>(
    market: &Account<'info, Market>,
    pot: &InterfaceAccount<'info, TokenAccount>,
    mint: &InterfaceAccount<'info, Mint>,
    token_program: &Interface<'info, TokenInterface>,
    amount: u64,
) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    let id = market.market_id.to_le_bytes();
    let seeds: &[&[u8]] = &[MARKET_SEED, market.creator.as_ref(), &id, &[market.bump]];
    token_interface::burn(
        CpiContext::new_with_signer(
            token_program.key(),
            Burn {
                mint: mint.to_account_info(),
                from: pot.to_account_info(),
                authority: market.to_account_info(),
            },
            &[seeds],
        ),
        amount,
    )
}

/// Printable text of bounded length. No control characters (blocks invisible spoofing).
pub fn check_text(s: &str, min: usize, max: usize) -> Result<()> {
    require!(s.len() >= min && s.len() <= max, MarkError::BadText);
    require!(!s.chars().any(|c| c.is_control()), MarkError::BadText);
    Ok(())
}

pub fn check_ticker(s: &str) -> Result<()> {
    require!(
        !s.is_empty() && s.len() <= MAX_TICKER_LEN && s.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit()),
        MarkError::BadText
    );
    Ok(())
}

pub fn check_uri(s: &str) -> Result<()> {
    check_text(s, 9, MAX_URI_LEN)?;
    require!(s.starts_with("https://"), MarkError::BadText);
    Ok(())
}
