use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_spl::token_2022::Token2022;
use anchor_spl::token_interface::spl_pod::optional_keys::OptionalNonZeroPubkey;
use anchor_spl::token_interface::spl_token_metadata_interface::state::TokenMetadata;
use anchor_spl::token_interface::{
    token_metadata_initialize, Mint, TokenAccount, TokenInterface, TokenMetadataInitialize,
};

use crate::constants::*;
use crate::errors::MarkError;
use crate::events::MarketCreated;
use crate::state::*;
use crate::util::*;

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct CreateMarketArgs {
    pub market_id: u64,
    /// Vanity nonces: coin addresses are PDAs of these numbers (pre-ground to a vanity suffix).
    pub nonce_yes: u64,
    pub nonce_no: u64,
    pub question: String,
    /// Short title used in the coins' names, e.g. "SOL above $200 Fri".
    pub title: String,
    /// 1-6 uppercase letters/digits; coins become YES-<TICKER> and NO-<TICKER>.
    pub ticker: String,
    pub uri_yes: String,
    pub uri_no: String,
    pub close_ts: i64,
    pub settle_ts: i64,
    pub rule: Rule,
}

#[derive(Accounts)]
#[instruction(args: CreateMarketArgs)]
pub struct CreateMarket<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(seeds = [CURRENCY_SEED, currency_mint.key().as_ref()], bump = currency.bump)]
    pub currency: Box<Account<'info, Currency>>,
    #[account(mint::token_program = currency_token_program)]
    pub currency_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        init, payer = creator, space = 8 + Market::INIT_SPACE,
        seeds = [MARKET_SEED, creator.key().as_ref(), &args.market_id.to_le_bytes()], bump
    )]
    pub market: Box<Account<'info, Market>>,
    #[account(
        init, payer = creator,
        seeds = [MINT_SEED, &args.nonce_yes.to_le_bytes()], bump,
        mint::decimals = COIN_DECIMALS,
        mint::authority = market,
        mint::token_program = token_2022_program,
        extensions::metadata_pointer::authority = market,
        extensions::metadata_pointer::metadata_address = yes_mint,
    )]
    pub yes_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        init, payer = creator,
        seeds = [MINT_SEED, &args.nonce_no.to_le_bytes()], bump,
        mint::decimals = COIN_DECIMALS,
        mint::authority = market,
        mint::token_program = token_2022_program,
        extensions::metadata_pointer::authority = market,
        extensions::metadata_pointer::metadata_address = no_mint,
    )]
    pub no_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        init, payer = creator,
        seeds = [POT_SEED, market.key().as_ref()], bump,
        token::mint = currency_mint,
        token::authority = market,
        token::token_program = currency_token_program,
    )]
    pub pot: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init_if_needed, payer = creator, space = 8 + Profile::INIT_SPACE,
        seeds = [PROFILE_SEED, creator.key().as_ref()], bump
    )]
    pub profile: Box<Account<'info, Profile>>,
    pub currency_token_program: Interface<'info, TokenInterface>,
    pub token_2022_program: Program<'info, Token2022>,
    pub system_program: Program<'info, System>,
}

pub fn handle_create_market(ctx: Context<CreateMarket>, args: CreateMarketArgs) -> Result<()> {
    let now = now()?;
    let cfg = &ctx.accounts.config;
    let cur = &ctx.accounts.currency;
    require!(!cfg.paused, MarkError::Paused);
    require!(cur.enabled, MarkError::CurrencyDisabled);
    require_keys_eq!(cur.token_program, ctx.accounts.currency_token_program.key(), MarkError::AccountMismatch);
    require!(args.nonce_yes != args.nonce_no, MarkError::BadParams);

    // Text: bounded, printable, and coins can never impersonate another token.
    check_text(&args.question, 8, MAX_QUESTION_LEN)?;
    check_text(&args.title, 1, MAX_TITLE_LEN)?;
    check_ticker(&args.ticker)?;
    check_uri(&args.uri_yes)?;
    check_uri(&args.uri_no)?;

    // Times: open for at least a minute, close no later than settlement, bounded horizon.
    require!(args.close_ts >= now + MIN_OPEN_SECS, MarkError::BadTimes);
    require!(args.close_ts <= args.settle_ts, MarkError::BadTimes);
    require!(args.settle_ts <= now + MAX_HORIZON_SECS, MarkError::BadTimes);

    match args.rule {
        Rule::Price { feed_id, strike, strike_expo, .. } => {
            require!(feed_id != [0u8; 32], MarkError::BadParams);
            require!(strike > 0, MarkError::BadParams);
            require!((-18..=18).contains(&strike_expo), MarkError::BadParams);
        }
        Rule::Pump { pump_mint } => {
            require_keys_neq!(pump_mint, Pubkey::default(), MarkError::BadParams);
        }
        Rule::Community => {}
    }

    // Record the market. Curve and fee parameters are copied so later admin edits never touch it.
    let market_key = ctx.accounts.market.key();
    let mk = &mut ctx.accounts.market;
    mk.creator = ctx.accounts.creator.key();
    mk.market_id = args.market_id;
    mk.currency_mint = ctx.accounts.currency_mint.key();
    mk.currency_token_program = ctx.accounts.currency_token_program.key();
    mk.yes_mint = ctx.accounts.yes_mint.key();
    mk.no_mint = ctx.accounts.no_mint.key();
    mk.pot = ctx.accounts.pot.key();
    mk.question = args.question.clone();
    mk.rule = args.rule;
    mk.created_ts = now;
    mk.close_ts = args.close_ts;
    mk.settle_ts = args.settle_ts;
    mk.c0 = cur.c0;
    mk.t0 = cur.t0;
    mk.min_trade = cur.min_trade;
    mk.min_bond = cur.min_bond;
    mk.fee_bps = cfg.fee_bps;
    mk.creator_share_bps = cfg.creator_share_bps;
    mk.burn_bps = if cur.burnable { cur.burn_bps } else { 0 };
    mk.yes = Curve { c: cur.c0, t: cur.t0 };
    mk.no = Curve { c: cur.c0, t: cur.t0 };
    mk.stage = Stage::Live;
    mk.proposed_outcome = None;
    mk.outcome = None;
    mk.bump = ctx.bumps.market;
    mk.pot_bump = ctx.bumps.pot;

    // Coin metadata, written once; update authority is the market PDA, which never updates it.
    let id = args.market_id.to_le_bytes();
    let creator_key = ctx.accounts.creator.key();
    let seeds: &[&[u8]] = &[MARKET_SEED, creator_key.as_ref(), &id, &[ctx.bumps.market]];
    for (side, mint, uri) in [
        ("YES", ctx.accounts.yes_mint.to_account_info(), args.uri_yes.clone()),
        ("NO", ctx.accounts.no_mint.to_account_info(), args.uri_no.clone()),
    ] {
        let name = format!("{} \u{b7} {}", side, args.title);
        let symbol = format!("{}-{}", side, args.ticker);
        let meta = TokenMetadata {
            update_authority: OptionalNonZeroPubkey::try_from(Some(market_key))?,
            mint: mint.key(),
            name: name.clone(),
            symbol: symbol.clone(),
            uri: uri.clone(),
            additional_metadata: vec![],
        };
        // Fund the bytes the metadata will add to the mint before Token-2022 reallocs it.
        let new_len = mint.data_len() + meta.tlv_size_of()?;
        let need = Rent::get()?.minimum_balance(new_len).saturating_sub(mint.lamports());
        if need > 0 {
            system_program::transfer(
                CpiContext::new(
                    ctx.accounts.system_program.key(),
                    system_program::Transfer {
                        from: ctx.accounts.creator.to_account_info(),
                        to: mint.clone(),
                    },
                ),
                need,
            )?;
        }
        token_metadata_initialize(
            CpiContext::new_with_signer(
                ctx.accounts.token_2022_program.key(),
                TokenMetadataInitialize {
                    program_id: ctx.accounts.token_2022_program.to_account_info(),
                    metadata: mint.clone(),
                    update_authority: ctx.accounts.market.to_account_info(),
                    mint_authority: ctx.accounts.market.to_account_info(),
                    mint: mint.clone(),
                },
                &[seeds],
            ),
            name,
            symbol,
            uri,
        )?;
    }

    let p = &mut ctx.accounts.profile;
    if p.wallet == Pubkey::default() {
        p.wallet = creator_key;
        p.bump = ctx.bumps.profile;
    }
    p.markets_created = p.markets_created.saturating_add(1);

    emit!(MarketCreated {
        market: market_key,
        creator: creator_key,
        currency_mint: ctx.accounts.currency_mint.key(),
        yes_mint: ctx.accounts.yes_mint.key(),
        no_mint: ctx.accounts.no_mint.key(),
        question: args.question,
        close_ts: args.close_ts,
        settle_ts: args.settle_ts,
        rule_kind: match args.rule {
            Rule::Price { .. } => 0,
            Rule::Pump { .. } => 1,
            Rule::Community => 2,
        },
    });
    Ok(())
}
