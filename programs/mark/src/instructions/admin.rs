use anchor_lang::prelude::*;
use anchor_spl::token_2022::spl_token_2022::extension::{
    BaseStateWithExtensions, ExtensionType, StateWithExtensions,
};
use anchor_spl::token_2022::spl_token_2022::state::Mint as MintState;
use anchor_spl::token_interface::{Mint, TokenInterface};

use crate::constants::*;
use crate::errors::MarkError;
use crate::state::*;

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct ConfigParams {
    pub treasury: Pubkey,
    pub tribunal: Pubkey,
    pub fee_bps: u16,
    pub creator_share_bps: u16,
    pub bond_bps: u16,
    pub price_window_secs: i64,
    pub price_max_delay_secs: i64,
    pub community_window_secs: i64,
    pub creator_exclusive_secs: i64,
    pub tribunal_timeout_secs: i64,
    pub stale_void_secs: i64,
    pub paused: bool,
}

impl ConfigParams {
    fn validate(&self) -> Result<()> {
        require!(self.fee_bps <= MAX_FEE_BPS, MarkError::BadParams);
        require!(self.creator_share_bps as u64 <= BPS, MarkError::BadParams);
        require!(self.bond_bps as u64 <= BPS, MarkError::BadParams);
        for v in [
            self.price_window_secs,
            self.price_max_delay_secs,
            self.community_window_secs,
            self.tribunal_timeout_secs,
            self.stale_void_secs,
        ] {
            require!(v > 0 && v <= MAX_HORIZON_SECS, MarkError::BadParams);
        }
        require!(
            self.creator_exclusive_secs >= 0 && self.creator_exclusive_secs <= MAX_HORIZON_SECS,
            MarkError::BadParams
        );
        // A market must always become voidable eventually, after every honest path has had its chance.
        require!(
            self.stale_void_secs > self.creator_exclusive_secs,
            MarkError::BadParams
        );
        require_keys_neq!(self.treasury, Pubkey::default(), MarkError::BadParams);
        require_keys_neq!(self.tribunal, Pubkey::default(), MarkError::BadParams);
        Ok(())
    }
    fn apply(&self, c: &mut Config) {
        c.treasury = self.treasury;
        c.tribunal = self.tribunal;
        c.fee_bps = self.fee_bps;
        c.creator_share_bps = self.creator_share_bps;
        c.bond_bps = self.bond_bps;
        c.price_window_secs = self.price_window_secs;
        c.price_max_delay_secs = self.price_max_delay_secs;
        c.community_window_secs = self.community_window_secs;
        c.creator_exclusive_secs = self.creator_exclusive_secs;
        c.tribunal_timeout_secs = self.tribunal_timeout_secs;
        c.stale_void_secs = self.stale_void_secs;
        c.paused = self.paused;
    }
}

#[derive(Accounts)]
pub struct InitConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + Config::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Account<'info, Config>,
    pub system_program: Program<'info, System>,
}

pub fn handle_init_config(ctx: Context<InitConfig>, p: ConfigParams) -> Result<()> {
    p.validate()?;
    let c = &mut ctx.accounts.config;
    c.admin = ctx.accounts.admin.key();
    c.bump = ctx.bumps.config;
    p.apply(c);
    Ok(())
}

#[derive(Accounts)]
pub struct SetConfig<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ MarkError::NotAdmin)]
    pub config: Account<'info, Config>,
}

pub fn handle_set_config(ctx: Context<SetConfig>, p: ConfigParams, new_admin: Option<Pubkey>) -> Result<()> {
    p.validate()?;
    let c = &mut ctx.accounts.config;
    p.apply(c);
    if let Some(a) = new_admin {
        require_keys_neq!(a, Pubkey::default(), MarkError::BadParams);
        c.admin = a;
    }
    Ok(())
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct CurrencyParams {
    pub c0: u64,
    pub t0: u64,
    pub min_trade: u64,
    pub min_bond: u64,
    pub burnable: bool,
    pub burn_bps: u16,
    pub enabled: bool,
}

impl CurrencyParams {
    fn validate(&self) -> Result<()> {
        require!(self.c0 > 0 && self.t0 > 0, MarkError::BadParams);
        // k = c0 * t0 must leave headroom in u128 for huge buys.
        require!((self.c0 as u128) * (self.t0 as u128) < (1u128 << 100), MarkError::BadParams);
        require!(self.min_trade > 0 && self.min_bond > 0, MarkError::BadParams);
        require!(self.burn_bps <= 1_000, MarkError::BadParams); // at most 10% of the losing side
        require!(self.burnable || self.burn_bps == 0, MarkError::BadParams);
        Ok(())
    }
}

/// Only these Token-2022 mint extensions are harmless to a pot. Everything else is refused.
const ALLOWED_EXTENSIONS: [ExtensionType; 7] = [
    ExtensionType::MetadataPointer,
    ExtensionType::TokenMetadata,
    ExtensionType::GroupPointer,
    ExtensionType::TokenGroup,
    ExtensionType::GroupMemberPointer,
    ExtensionType::TokenGroupMember,
    ExtensionType::MintCloseAuthority,
];

pub fn check_currency_mint(mint_ai: &AccountInfo) -> Result<()> {
    if *mint_ai.owner == anchor_spl::token_2022::ID {
        let data = mint_ai.try_borrow_data()?;
        let state = StateWithExtensions::<MintState>::unpack(&data)?;
        for ext in state.get_extension_types()? {
            require!(ALLOWED_EXTENSIONS.contains(&ext), MarkError::HostileCurrency);
        }
    }
    Ok(())
}

#[derive(Accounts)]
pub struct AddCurrency<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ MarkError::NotAdmin)]
    pub config: Account<'info, Config>,
    #[account(mint::token_program = token_program)]
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(
        init, payer = admin, space = 8 + Currency::INIT_SPACE,
        seeds = [CURRENCY_SEED, mint.key().as_ref()], bump
    )]
    pub currency: Account<'info, Currency>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

pub fn handle_add_currency(ctx: Context<AddCurrency>, p: CurrencyParams) -> Result<()> {
    p.validate()?;
    check_currency_mint(&ctx.accounts.mint.to_account_info())?;
    let c = &mut ctx.accounts.currency;
    c.mint = ctx.accounts.mint.key();
    c.token_program = ctx.accounts.token_program.key();
    c.decimals = ctx.accounts.mint.decimals;
    c.c0 = p.c0;
    c.t0 = p.t0;
    c.min_trade = p.min_trade;
    c.min_bond = p.min_bond;
    c.burnable = p.burnable;
    c.burn_bps = p.burn_bps;
    c.enabled = p.enabled;
    c.bump = ctx.bumps.currency;
    Ok(())
}

#[derive(Accounts)]
pub struct SetCurrency<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ MarkError::NotAdmin)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [CURRENCY_SEED, currency.mint.as_ref()], bump = currency.bump)]
    pub currency: Account<'info, Currency>,
}

/// Changes apply to NEW markets only; live markets copied their parameters at launch.
pub fn handle_set_currency(ctx: Context<SetCurrency>, p: CurrencyParams) -> Result<()> {
    p.validate()?;
    let c = &mut ctx.accounts.currency;
    c.c0 = p.c0;
    c.t0 = p.t0;
    c.min_trade = p.min_trade;
    c.min_bond = p.min_bond;
    c.burnable = p.burnable;
    c.burn_bps = p.burn_bps;
    c.enabled = p.enabled;
    Ok(())
}
