//! Mark v2: calls on the pm-AMM.
//!
//! The pm-AMM (sponsor program GV1FMG…N16y) prices YES/NO with the Paradigm curve, but whoever
//! creates a market is its `authority`, the only key that can `resolve_market`. That is a trusted
//! human. Mark removes the human: `launch_call` creates the pm-AMM market with a program-owned PDA
//! as authority, so the ONLY ways it can ever be resolved are:
//!   * `settle_call`: the first verified Pyth update after the deadline, or a launchpad graduation
//!     recorded by `observe_graduation` before the deadline;
//!   * `judge_call`: a majority of the 1-3 judges ("witnesses") named at launch, each voting YES,
//!     NO or VOID ("can't tell"; counts toward the default outcome);
//!   * `expire_call`: anyone, once `GRACE_SECS` have passed after the deadline without a result,
//!     applies the default outcome stated at launch (NO unless the caller chose YES). The pm-AMM
//!     cannot void a market, so this is what guarantees every call ends.
//!
//! The rule, the judges and the default are written at launch and can never change.
//! `claim_call_fees` splits the authority's fee share: 80% to the caller, 20% to the protocol
//! treasury (a token account owned by the `["treasury"]` PDA).
use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_spl::token::{self, Mint, Token, TokenAccount, Transfer};

use crate::constants::*;
use crate::errors::MarkError;
use crate::oracle;

pub const CALL_SEED: &[u8] = b"call";
pub const AUTH_SEED: &[u8] = b"auth";
/// Owner of the protocol's fee token account. No instruction moves funds out of it yet: a
/// governed withdrawal is future work (the program is upgradeable).
pub const TREASURY_SEED: &[u8] = b"treasury";
/// Protocol share of the authority's fee share, in basis points.
pub const PROTOCOL_FEE_SHARE_BPS: u64 = 2_000;
/// The pm-AMM requires `end_ts > now + 300`, so a call must stay open at least 301 seconds.
pub const MIN_CALL_OPEN_SECS: i64 = 301;
/// After the deadline, the rule has this long to produce a result; then `expire_call` applies the
/// default outcome. Price and judge results are refused once it has passed, so the default can
/// never race a late proof.
pub const GRACE_SECS: i64 = 7 * 24 * 60 * 60;
pub const MAX_NAME_LEN: usize = 64;
/// Most judges a call can name.
pub const MAX_JUDGES: usize = 3;
pub const VOTE_NONE: u8 = 0;
pub const VOTE_NO: u8 = 1;
pub const VOTE_YES: u8 = 2;
pub const VOTE_VOID: u8 = 3;

/// A witness's vote. VOID means "can't tell": the pm-AMM cannot void a market, so a VOID vote
/// counts toward the call's default outcome (NO unless the caller chose YES at launch).
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum Vote {
    No,
    Yes,
    Void,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub enum CallRule {
    /// YES if the first verified Pyth update at or after `end_ts` (the one whose
    /// `prev_publish_time` is before `end_ts`) is at or above `strike * 10^strike_expo` (below,
    /// when `above` is false). There is no upper window: if the feed pauses across the deadline,
    /// the first update after the pause still settles.
    Price { feed_id: [u8; 32], strike: i64, strike_expo: i32, above: bool },
    /// YES if the launchpad bonding curve for `pump_mint` was observed complete before `end_ts`
    /// (see `observe_graduation`); otherwise NO.
    Launchpad { pump_mint: Pubkey },
    /// Friend bet or community call: `threshold` of the first `count` `judges` must agree.
    /// Unused slots hold `Pubkey::default()`. `threshold` must be the majority `count / 2 + 1`
    /// (1 of 1, 2 of 2, 2 of 3), so two opposite results can never both reach it.
    Judge { judges: [Pubkey; 3], count: u8, threshold: u8 },
}

#[account]
#[derive(InitSpace)]
pub struct Call {
    pub caller: Pubkey,
    pub pm_market: Pubkey,
    /// The pm-AMM market's collateral; always `COLLATERAL_MINT` of the build.
    pub collateral_mint: Pubkey,
    pub market_id: u64,
    pub end_ts: i64,
    pub rule: CallRule,
    /// Outcome `expire_call` applies if the rule has not produced a result within `GRACE_SECS`.
    pub default_yes: bool,
    /// Launchpad: unix time the bonding curve was first observed complete (0 = never).
    pub graduated_at: i64,
    /// Judge votes by slot in `CallRule::Judge::judges`: 0 = none, 1 = NO, 2 = YES, 3 = VOID.
    pub votes: [u8; 3],
    pub settled: bool,
    pub yes_won: bool,
    /// True if the result is the launch default applied by `expire_call`.
    pub expired: bool,
    pub auth_bump: u8,
    pub bump: u8,
}

#[event]
pub struct CallLaunched { pub call: Pubkey, pub pm_market: Pubkey, pub caller: Pubkey, pub end_ts: i64, pub default_yes: bool }
#[event]
pub struct CallSettled { pub call: Pubkey, pub pm_market: Pubkey, pub yes_won: bool, pub by: Pubkey, pub by_default: bool }
#[event]
pub struct JudgeVoted { pub call: Pubkey, pub judge: Pubkey, pub vote: Vote }
#[event]
pub struct CallFeesClaimed { pub call: Pubkey, pub to_caller: u64, pub to_treasury: u64 }
#[event]
pub struct GraduationObserved { pub call: Pubkey, pub at: i64, pub by: Pubkey }

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct LaunchCallArgs {
    pub market_id: u64,
    pub end_ts: i64,
    pub name: String,
    pub initial_price_bps: u16,
    pub rule: CallRule,
    /// Outcome if the rule cannot produce a result within `GRACE_SECS` of the deadline.
    /// `None` means NO: "if it can't be proven, it resolves NO".
    pub default_yes: Option<bool>,
    /// Lamports moved into the authority PDA so it can pay rent for the pm-AMM accounts.
    pub fund_lamports: u64,
}

#[derive(Accounts)]
#[instruction(args: LaunchCallArgs)]
pub struct LaunchCall<'info> {
    #[account(mut)]
    pub caller: Signer<'info>,
    #[account(
        init, payer = caller, space = 8 + Call::INIT_SPACE,
        seeds = [CALL_SEED, &args.market_id.to_le_bytes()], bump,
    )]
    pub call: Box<Account<'info, Call>>,
    /// CHECK: system-owned PDA with no data; signs as the pm-AMM market authority and payer.
    #[account(mut, seeds = [AUTH_SEED, &args.market_id.to_le_bytes()], bump)]
    pub auth: UncheckedAccount<'info>,
    /// CHECK: created and validated by the pm-AMM program (PDA ["market", market_id]).
    #[account(mut)]
    pub pm_market: UncheckedAccount<'info>,
    /// Allowlisted: only the cluster's USDC (audit M3).
    #[account(address = COLLATERAL_MINT @ MarkError::BadCollateral)]
    pub collateral_mint: Box<Account<'info, Mint>>,
    /// CHECK: created by the pm-AMM program.
    #[account(mut)]
    pub yes_mint: UncheckedAccount<'info>,
    /// CHECK: created by the pm-AMM program.
    #[account(mut)]
    pub no_mint: UncheckedAccount<'info>,
    /// CHECK: created by the pm-AMM program.
    #[account(mut)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: created via Metaplex by the pm-AMM program.
    #[account(mut)]
    pub yes_metadata: UncheckedAccount<'info>,
    /// CHECK: created via Metaplex by the pm-AMM program.
    #[account(mut)]
    pub no_metadata: UncheckedAccount<'info>,
    /// CHECK: address checked by the pm-AMM program.
    pub token_metadata_program: UncheckedAccount<'info>,
    pub pm_amm_program: Program<'info, pm_amm::program::PmAmm>,
    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, Token>,
    pub rent: Sysvar<'info, Rent>,
    /// CHECK: required for `Launchpad` calls only: the launchpad bonding curve of `pump_mint`.
    /// Owner, PDA derivation and discriminator are checked in `oracle::load_pump_curve`.
    pub launchpad_curve: Option<UncheckedAccount<'info>>,
}

/// Validate the judge list of a `Judge` rule. Pure, so it can be unit tested.
pub fn check_judges(judges: &[Pubkey; MAX_JUDGES], count: u8, threshold: u8, caller: &Pubkey) -> Result<()> {
    let n = count as usize;
    require!((1..=MAX_JUDGES).contains(&n), MarkError::BadParams);
    // Majority: two opposite results can never both reach the threshold.
    require!(threshold as usize == n / 2 + 1, MarkError::BadParams);
    for i in 0..MAX_JUDGES {
        if i < n {
            // A bet needs neutral referees: no judge can be the caller, and each counts once.
            require!(judges[i] != Pubkey::default() && judges[i] != *caller, MarkError::BadParams);
            require!(!judges[..i].contains(&judges[i]), MarkError::BadParams);
        } else {
            require!(judges[i] == Pubkey::default(), MarkError::BadParams);
        }
    }
    Ok(())
}

/// Launchpad limits (docs/mechanism.md): the curve must be at least 40 SOL from graduation and the
/// call open at most 72 hours, so forcing graduation costs far more than a small pot could pay.
pub fn check_launchpad(curve: &oracle::PumpCurve, open_secs: i64) -> Result<()> {
    require!(!curve.complete, MarkError::OutcomeAlreadyKnown);
    let left = PUMP_GRADUATION_LAMPORTS.saturating_sub(curve.real_sol_reserves);
    require!(left >= MIN_SOL_TO_GRADUATE_LAMPORTS, MarkError::CurveNearGraduation);
    require!(open_secs <= MAX_LAUNCHPAD_OPEN_SECS, MarkError::LaunchpadTooLong);
    Ok(())
}

pub fn launch_call(ctx: Context<LaunchCall>, args: LaunchCallArgs) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    require!(
        args.end_ts >= now + MIN_CALL_OPEN_SECS && args.end_ts <= now + MAX_HORIZON_SECS,
        MarkError::BadTimes
    );
    require!(!args.name.is_empty() && args.name.len() <= MAX_NAME_LEN, MarkError::BadText);
    require!(args.initial_price_bps == 0 || (100..=9900).contains(&args.initial_price_bps), MarkError::BadParams);
    match args.rule {
        CallRule::Price { feed_id, strike, strike_expo, .. } => {
            require!(strike > 0 && feed_id != [0u8; 32], MarkError::BadParams);
            // Pyth exponents are in [-18, 0]; keeping the strike there too bounds the exponent gap
            // to MAX_EXPO_GAP, so a call can never be launched in a state that cannot settle.
            require!((-(MAX_EXPO_GAP as i32)..=0).contains(&strike_expo), MarkError::BadParams);
        }
        CallRule::Launchpad { pump_mint } => {
            require!(pump_mint != Pubkey::default(), MarkError::BadParams);
            // A launchpad result is always provable (graduation observed in time, or not), so a
            // YES default would only mislead: `expire_call` never applies it.
            require!(args.default_yes != Some(true), MarkError::BadParams);
            // The mint must have a real launchpad bonding curve (owner, PDA and discriminator
            // checked), and it must not have graduated already: that call would be a free YES.
            let curve = ctx.accounts.launchpad_curve.as_ref().ok_or_else(|| error!(MarkError::BadOracleAccount))?;
            check_launchpad(&oracle::load_pump_curve(curve, &pump_mint)?, args.end_ts - now)?;
        }
        CallRule::Judge { judges, count, threshold } => {
            check_judges(&judges, count, threshold, &ctx.accounts.caller.key())?;
        }
    }

    // Fund the authority PDA so it can pay rent for the market, mints and vault.
    if args.fund_lamports > 0 {
        system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.key(),
                system_program::Transfer { from: ctx.accounts.caller.to_account_info(), to: ctx.accounts.auth.to_account_info() },
            ),
            args.fund_lamports,
        )?;
    }

    let id = args.market_id.to_le_bytes();
    let bump = ctx.bumps.auth;
    let seeds: &[&[u8]] = &[AUTH_SEED, &id, &[bump]];
    let signer = &[seeds];
    pm_amm::cpi::initialize_market(
        CpiContext::new_with_signer(
            ctx.accounts.pm_amm_program.key(),
            pm_amm::cpi::accounts::InitializeMarket {
                authority: ctx.accounts.auth.to_account_info(),
                market: ctx.accounts.pm_market.to_account_info(),
                collateral_mint: ctx.accounts.collateral_mint.to_account_info(),
                yes_mint: ctx.accounts.yes_mint.to_account_info(),
                no_mint: ctx.accounts.no_mint.to_account_info(),
                vault: ctx.accounts.vault.to_account_info(),
                yes_metadata: ctx.accounts.yes_metadata.to_account_info(),
                no_metadata: ctx.accounts.no_metadata.to_account_info(),
                token_metadata_program: ctx.accounts.token_metadata_program.to_account_info(),
                system_program: ctx.accounts.system_program.to_account_info(),
                token_program: ctx.accounts.token_program.to_account_info(),
                rent: ctx.accounts.rent.to_account_info(),
            },
            signer,
        ),
        args.market_id,
        args.end_ts,
        args.name.clone(),
        args.initial_price_bps,
    )?;

    // Return whatever the authority PDA did not spend on rent, so no SOL is stranded there.
    let left = ctx.accounts.auth.lamports();
    if left > 0 {
        system_program::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.system_program.key(),
                system_program::Transfer { from: ctx.accounts.auth.to_account_info(), to: ctx.accounts.caller.to_account_info() },
                signer,
            ),
            left,
        )?;
    }

    let call = &mut ctx.accounts.call;
    call.caller = ctx.accounts.caller.key();
    call.pm_market = ctx.accounts.pm_market.key();
    call.collateral_mint = ctx.accounts.collateral_mint.key();
    call.market_id = args.market_id;
    call.end_ts = args.end_ts;
    call.rule = args.rule;
    call.default_yes = args.default_yes.unwrap_or(false);
    call.graduated_at = 0;
    call.votes = [VOTE_NONE; MAX_JUDGES];
    call.settled = false;
    call.yes_won = false;
    call.expired = false;
    call.auth_bump = bump;
    call.bump = ctx.bumps.call;
    emit!(CallLaunched {
        call: call.key(),
        pm_market: call.pm_market,
        caller: call.caller,
        end_ts: call.end_ts,
        default_yes: call.default_yes,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct SettleCall<'info> {
    /// Anyone may crank settlement; the outcome comes only from the oracle account or call state.
    pub cranker: Signer<'info>,
    #[account(mut, seeds = [CALL_SEED, &call.market_id.to_le_bytes()], bump = call.bump)]
    pub call: Box<Account<'info, Call>>,
    /// CHECK: PDA verified by seeds; signs the pm-AMM resolution.
    #[account(seeds = [AUTH_SEED, &call.market_id.to_le_bytes()], bump = call.auth_bump)]
    pub auth: UncheckedAccount<'info>,
    /// CHECK: must be the market this call created; the pm-AMM checks the authority.
    #[account(mut, address = call.pm_market @ MarkError::AccountMismatch)]
    pub pm_market: UncheckedAccount<'info>,
    /// CHECK: Pyth PriceUpdateV2 for price calls (owner and layout checked in `oracle.rs`).
    /// Ignored for launchpad calls, whose result is already fixed by `graduated_at`.
    pub oracle: UncheckedAccount<'info>,
    pub pm_amm_program: Program<'info, pm_amm::program::PmAmm>,
}

/// Pure decision for a price rule, kept separate so it can be unit tested.
pub fn price_outcome(rule: &CallRule, p: &oracle::PythPrice, end_ts: i64) -> Result<bool> {
    let CallRule::Price { feed_id, strike, strike_expo, above } = *rule else { return err!(MarkError::WrongRule) };
    require!(p.feed_id == feed_id, MarkError::WrongFeed);
    require!(p.publish_time >= end_ts, MarkError::PriceTooEarly);
    // Only the first update at or after the deadline counts (prev < end_ts <= publish). This makes
    // the settling price unique, so a settler cannot pick a favourable later tick. There is no
    // upper bound on publish_time: a feed that pauses across the deadline still settles from the
    // first update after the pause.
    require!(p.prev_publish_time < end_ts, MarkError::NotFirstPrice);
    require!(oracle::conf_ok(p.price, p.conf), MarkError::PriceTooUncertain);
    let at_or_above = oracle::price_at_or_above(p.price, p.expo, strike, strike_expo)?;
    Ok(if above { at_or_above } else { !at_or_above })
}

/// Launchpad result: YES only if graduation was observed strictly before the deadline.
pub fn launchpad_outcome(graduated_at: i64, end_ts: i64) -> bool {
    graduated_at != 0 && graduated_at < end_ts
}

/// Rule results (price, judges) are accepted from `end_ts` until `end_ts + GRACE_SECS`.
fn in_settle_window(now: i64, end_ts: i64) -> Result<()> {
    require!(now >= end_ts, MarkError::TooSoon);
    require!(now < end_ts.saturating_add(GRACE_SECS), MarkError::SettleWindowClosed);
    Ok(())
}

pub fn settle_call(ctx: Context<SettleCall>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let call = &ctx.accounts.call;
    require!(!call.settled, MarkError::OutcomeAlreadyKnown);
    require!(now >= call.end_ts, MarkError::TooSoon);
    let yes = match call.rule {
        CallRule::Price { .. } => {
            in_settle_window(now, call.end_ts)?;
            price_outcome(&call.rule, &oracle::load_pyth(&ctx.accounts.oracle)?, call.end_ts)?
        }
        CallRule::Launchpad { .. } => launchpad_outcome(call.graduated_at, call.end_ts),
        CallRule::Judge { .. } => return err!(MarkError::WrongRule),
    };
    resolve(&ctx.accounts.auth, &ctx.accounts.pm_market, &ctx.accounts.pm_amm_program, call.market_id, call.auth_bump, yes)?;
    let call = &mut ctx.accounts.call;
    call.settled = true;
    call.yes_won = yes;
    emit!(CallSettled { call: call.key(), pm_market: call.pm_market, yes_won: yes, by: ctx.accounts.cranker.key(), by_default: false });
    Ok(())
}

#[derive(Accounts)]
pub struct ObserveGraduation<'info> {
    /// Anyone may record the graduation; the fact comes only from the bonding-curve account.
    pub cranker: Signer<'info>,
    #[account(mut, seeds = [CALL_SEED, &call.market_id.to_le_bytes()], bump = call.bump)]
    pub call: Box<Account<'info, Call>>,
    /// CHECK: owner, PDA derivation and discriminator are checked in `oracle::pump_complete`.
    pub launchpad_curve: UncheckedAccount<'info>,
}

/// Records that the launchpad curve is complete. Must happen before `end_ts` to count (audit M2:
/// reading the flag at settlement would let a graduation after the deadline resolve YES).
pub fn observe_graduation(ctx: Context<ObserveGraduation>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let call = &ctx.accounts.call;
    let CallRule::Launchpad { pump_mint } = call.rule else { return err!(MarkError::WrongRule) };
    require!(now < call.end_ts, MarkError::DeadlinePassed);
    require!(call.graduated_at == 0, MarkError::OutcomeAlreadyKnown);
    require!(oracle::pump_complete(&ctx.accounts.launchpad_curve, &pump_mint)?, MarkError::NotGraduated);
    let call = &mut ctx.accounts.call;
    call.graduated_at = now;
    emit!(GraduationObserved { call: call.key(), at: now, by: ctx.accounts.cranker.key() });
    Ok(())
}

#[derive(Accounts)]
pub struct JudgeCall<'info> {
    pub judge: Signer<'info>,
    #[account(mut, seeds = [CALL_SEED, &call.market_id.to_le_bytes()], bump = call.bump)]
    pub call: Box<Account<'info, Call>>,
    /// CHECK: PDA verified by seeds.
    #[account(seeds = [AUTH_SEED, &call.market_id.to_le_bytes()], bump = call.auth_bump)]
    pub auth: UncheckedAccount<'info>,
    /// CHECK: must be the market this call created.
    #[account(mut, address = call.pm_market @ MarkError::AccountMismatch)]
    pub pm_market: UncheckedAccount<'info>,
    pub pm_amm_program: Program<'info, pm_amm::program::PmAmm>,
}

/// Record `vote` in `slot` and return the result once `threshold` votes point the same way.
/// VOID votes count toward `default_yes`. Each slot votes once; since `2 * threshold > count`,
/// YES and NO can't both reach the threshold.
pub fn record_vote(votes: &mut [u8; MAX_JUDGES], slot: usize, vote: Vote, threshold: u8, default_yes: bool) -> Result<Option<bool>> {
    require!(slot < MAX_JUDGES, MarkError::NotJudge);
    require!(votes[slot] == VOTE_NONE, MarkError::AlreadyVoted);
    votes[slot] = match vote {
        Vote::No => VOTE_NO,
        Vote::Yes => VOTE_YES,
        Vote::Void => VOTE_VOID,
    };
    let count = |v: u8| votes.iter().filter(|x| **x == v).count();
    let void = count(VOTE_VOID);
    let yes = count(VOTE_YES) + if default_yes { void } else { 0 };
    let no = count(VOTE_NO) + if default_yes { 0 } else { void };
    Ok(if yes >= threshold as usize {
        Some(true)
    } else if no >= threshold as usize {
        Some(false)
    } else {
        None
    })
}

/// A judge named at launch casts their one vote (YES, NO or VOID); the call settles when the
/// majority threshold is reached.
/// Votes are public as they land. Future work: commit-reveal voting so later judges cannot follow
/// earlier ones, and a bond so a judge who never votes pays for it.
pub fn judge_call(ctx: Context<JudgeCall>, vote: Vote) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let judge = ctx.accounts.judge.key();
    let call = &mut ctx.accounts.call;
    let CallRule::Judge { judges, count, threshold } = call.rule else { return err!(MarkError::WrongRule) };
    require!(!call.settled, MarkError::OutcomeAlreadyKnown);
    in_settle_window(now, call.end_ts)?;
    let slot = judges[..count as usize].iter().position(|j| *j == judge).ok_or_else(|| error!(MarkError::NotJudge))?;
    let default_yes = call.default_yes;
    let result = record_vote(&mut call.votes, slot, vote, threshold, default_yes)?;
    emit!(JudgeVoted { call: call.key(), judge, vote });
    if let Some(yes_won) = result {
        resolve(&ctx.accounts.auth, &ctx.accounts.pm_market, &ctx.accounts.pm_amm_program, call.market_id, call.auth_bump, yes_won)?;
        call.settled = true;
        call.yes_won = yes_won;
        emit!(CallSettled { call: call.key(), pm_market: call.pm_market, yes_won, by: judge, by_default: false });
    }
    Ok(())
}

#[derive(Accounts)]
pub struct ExpireCall<'info> {
    /// Anyone may expire a call once its grace period is over.
    pub cranker: Signer<'info>,
    #[account(mut, seeds = [CALL_SEED, &call.market_id.to_le_bytes()], bump = call.bump)]
    pub call: Box<Account<'info, Call>>,
    /// CHECK: PDA verified by seeds; signs the pm-AMM resolution.
    #[account(seeds = [AUTH_SEED, &call.market_id.to_le_bytes()], bump = call.auth_bump)]
    pub auth: UncheckedAccount<'info>,
    /// CHECK: must be the market this call created.
    #[account(mut, address = call.pm_market @ MarkError::AccountMismatch)]
    pub pm_market: UncheckedAccount<'info>,
    pub pm_amm_program: Program<'info, pm_amm::program::PmAmm>,
}

/// What `expire_call` resolves to: the launch default, except for launchpad calls whose result is
/// already fixed on-chain by `graduated_at` (applying a default there could contradict a recorded
/// graduation). Returns (yes_won, by_default).
pub fn expire_outcome(call: &Call) -> (bool, bool) {
    match call.rule {
        CallRule::Launchpad { .. } => (launchpad_outcome(call.graduated_at, call.end_ts), false),
        _ => (call.default_yes, true),
    }
}

/// Liveness: the pm-AMM cannot void, so a call whose rule never produced a result (no first
/// price could be verified, judges absent or split) resolves to its launch default.
pub fn expire_call(ctx: Context<ExpireCall>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let call = &ctx.accounts.call;
    require!(!call.settled, MarkError::OutcomeAlreadyKnown);
    require!(now >= call.end_ts.saturating_add(GRACE_SECS), MarkError::GraceNotOver);
    let (yes, by_default) = expire_outcome(call);
    resolve(&ctx.accounts.auth, &ctx.accounts.pm_market, &ctx.accounts.pm_amm_program, call.market_id, call.auth_bump, yes)?;
    let call = &mut ctx.accounts.call;
    call.settled = true;
    call.yes_won = yes;
    call.expired = by_default;
    emit!(CallSettled { call: call.key(), pm_market: call.pm_market, yes_won: yes, by: ctx.accounts.cranker.key(), by_default });
    Ok(())
}

fn resolve<'info>(
    auth: &UncheckedAccount<'info>,
    market: &UncheckedAccount<'info>,
    prog: &Program<'info, pm_amm::program::PmAmm>,
    market_id: u64,
    bump: u8,
    yes: bool,
) -> Result<()> {
    let id = market_id.to_le_bytes();
    let seeds: &[&[u8]] = &[AUTH_SEED, &id, &[bump]];
    pm_amm::cpi::resolve_market(
        CpiContext::new_with_signer(
            prog.key(),
            pm_amm::cpi::accounts::ResolveMarket { signer: auth.to_account_info(), market: market.to_account_info() },
            &[seeds],
        ),
        if yes { pm_amm::Side::Yes } else { pm_amm::Side::No },
    )
}

#[derive(Accounts)]
pub struct ClaimCallFees<'info> {
    pub caller: Signer<'info>,
    #[account(seeds = [CALL_SEED, &call.market_id.to_le_bytes()], bump = call.bump,
        constraint = call.caller == caller.key() @ MarkError::NotCreator)]
    pub call: Box<Account<'info, Call>>,
    /// CHECK: PDA verified by seeds; owns the fee account.
    #[account(seeds = [AUTH_SEED, &call.market_id.to_le_bytes()], bump = call.auth_bump)]
    pub auth: UncheckedAccount<'info>,
    /// The pm-AMM pays the creator half of every fee into a token account owned by `auth`.
    #[account(mut, token::authority = auth, token::mint = call.collateral_mint)]
    pub fee_account: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::authority = caller, token::mint = call.collateral_mint)]
    pub destination: Box<Account<'info, TokenAccount>>,
    /// CHECK: PDA verified by seeds; owns the protocol's fee token account.
    #[account(seeds = [TREASURY_SEED], bump)]
    pub treasury: UncheckedAccount<'info>,
    /// Protocol fee account: any collateral token account owned by the treasury PDA.
    #[account(mut, token::authority = treasury, token::mint = call.collateral_mint)]
    pub treasury_account: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

/// Split a fee balance into (caller, protocol); the protocol share rounds down.
pub fn split_call_fees(amount: u64) -> (u64, u64) {
    let protocol = ((amount as u128) * (PROTOCOL_FEE_SHARE_BPS as u128) / (BPS as u128)) as u64;
    (amount - protocol, protocol)
}

pub fn claim_call_fees(ctx: Context<ClaimCallFees>) -> Result<()> {
    let amount = ctx.accounts.fee_account.amount;
    require!(amount > 0, MarkError::NothingToClaim);
    let (to_caller, to_treasury) = split_call_fees(amount);
    let id = ctx.accounts.call.market_id.to_le_bytes();
    let seeds: &[&[u8]] = &[AUTH_SEED, &id, &[ctx.accounts.call.auth_bump]];
    for (to, n) in [(ctx.accounts.destination.to_account_info(), to_caller), (ctx.accounts.treasury_account.to_account_info(), to_treasury)] {
        if n == 0 {
            continue;
        }
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                Transfer { from: ctx.accounts.fee_account.to_account_info(), to, authority: ctx.accounts.auth.to_account_info() },
                &[seeds],
            ),
            n,
        )?;
    }
    emit!(CallFeesClaimed { call: ctx.accounts.call.key(), to_caller, to_treasury });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn px(price: i64, conf: u64, t: i64) -> oracle::PythPrice {
        oracle::PythPrice { feed_id: [9; 32], price, conf, expo: -8, publish_time: t, prev_publish_time: 0 }
    }
    fn rule(above: bool) -> CallRule {
        CallRule::Price { feed_id: [9; 32], strike: 300, strike_expo: 0, above }
    }
    fn judge_rule() -> CallRule {
        CallRule::Judge { judges: [Pubkey::new_unique(), Pubkey::default(), Pubkey::default()], count: 1, threshold: 1 }
    }
    #[test]
    fn price_rule_decides_both_directions() {
        let end = 1_000;
        assert!(price_outcome(&rule(true), &px(310_0000_0000, 1, end), end).unwrap());
        assert!(!price_outcome(&rule(true), &px(299_0000_0000, 1, end), end).unwrap());
        assert!(price_outcome(&rule(false), &px(299_0000_0000, 1, end), end).unwrap());
        assert!(price_outcome(&rule(true), &px(300_0000_0000, 1, end + 10), end).unwrap(), "equal counts as at-or-above");
    }
    #[test]
    fn price_rule_rejects_bad_readings() {
        let end = 1_000;
        assert!(price_outcome(&rule(true), &px(310_0000_0000, 1, end - 1), end).is_err(), "before deadline");
        assert!(price_outcome(&rule(true), &px(310_0000_0000, 3_0000_0000, end), end).is_err(), "confidence too wide");
        let mut other = px(310_0000_0000, 1, end);
        other.feed_id = [1; 32];
        assert!(price_outcome(&rule(true), &other, end).is_err(), "wrong feed");
        let mut later_tick = px(310_0000_0000, 1, end + 2);
        later_tick.prev_publish_time = end + 1;
        assert!(price_outcome(&rule(true), &later_tick, end).is_err(), "not the first update after the deadline");
        let mut same_second = px(310_0000_0000, 1, end);
        same_second.prev_publish_time = end;
        assert!(price_outcome(&rule(true), &same_second, end).is_err(), "second tick within the deadline second");
        let mut after_gap = px(310_0000_0000, 1, end + 30);
        after_gap.prev_publish_time = end - 5;
        assert!(price_outcome(&rule(true), &after_gap, end).is_ok(), "first update after a feed gap still counts");
        assert!(price_outcome(&judge_rule(), &px(310_0000_0000, 1, end), end).is_err());
    }
    #[test]
    fn price_rule_has_no_upper_window_after_a_feed_pause() {
        let end = 1_000;
        // The feed paused for a day across the deadline: its first update afterwards settles.
        let mut resumed = px(310_0000_0000, 1, end + 86_400);
        resumed.prev_publish_time = end - 60;
        assert!(price_outcome(&rule(true), &resumed, end).unwrap());
        // Its successor is not the first update, however soon it follows.
        let mut next = px(290_0000_0000, 1, end + 86_401);
        next.prev_publish_time = end + 86_400;
        assert!(price_outcome(&rule(true), &next, end).is_err());
    }
    #[test]
    fn judges_must_be_distinct_neutral_and_a_majority() {
        let caller = Pubkey::new_unique();
        let (a, b, c) = (Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique());
        let z = Pubkey::default();
        assert!(check_judges(&[a, z, z], 1, 1, &caller).is_ok(), "single judge is 1-of-1");
        assert!(check_judges(&[a, b, z], 2, 2, &caller).is_ok());
        assert!(check_judges(&[a, b, c], 3, 2, &caller).is_ok());
        assert!(check_judges(&[a, b, c], 3, 3, &caller).is_err(), "threshold is exactly the majority");
        assert!(check_judges(&[a, b, c], 3, 1, &caller).is_err(), "1-of-3 is not a majority");
        assert!(check_judges(&[a, b, z], 2, 1, &caller).is_err(), "1-of-2 could conflict");
        assert!(check_judges(&[a, a, z], 2, 2, &caller).is_err(), "duplicate judge");
        assert!(check_judges(&[a, caller, z], 2, 2, &caller).is_err(), "caller cannot judge");
        assert!(check_judges(&[z, z, z], 1, 1, &caller).is_err(), "empty judge");
        assert!(check_judges(&[a, z, z], 0, 0, &caller).is_err(), "no judges");
        assert!(check_judges(&[a, b, c], 4, 3, &caller).is_err(), "too many");
        assert!(check_judges(&[a, b, z], 1, 1, &caller).is_err(), "unused slot must be empty");
        assert!(check_judges(&[a, b, c], 3, 4, &caller).is_err(), "threshold above count");
    }
    #[test]
    fn votes_settle_at_threshold_once_each() {
        let mut v = [VOTE_NONE; 3];
        assert_eq!(record_vote(&mut v, 0, Vote::Yes, 2, false).unwrap(), None);
        assert!(record_vote(&mut v, 0, Vote::No, 2, false).is_err(), "a judge votes once");
        assert_eq!(record_vote(&mut v, 1, Vote::No, 2, false).unwrap(), None, "1-1 split waits for the third");
        assert_eq!(record_vote(&mut v, 2, Vote::No, 2, false).unwrap(), Some(false));
        let mut one = [VOTE_NONE; 3];
        assert_eq!(record_vote(&mut one, 0, Vote::Yes, 1, false).unwrap(), Some(true), "1-of-1 settles immediately");
        assert!(record_vote(&mut one, 3, Vote::Yes, 1, false).is_err());
    }
    #[test]
    fn void_votes_count_toward_the_default() {
        let mut v = [VOTE_NONE; 3];
        assert_eq!(record_vote(&mut v, 0, Vote::Void, 2, false).unwrap(), None);
        assert_eq!(record_vote(&mut v, 1, Vote::No, 2, false).unwrap(), Some(false), "VOID + NO = NO when default is NO");
        let mut w = [VOTE_NONE; 3];
        assert_eq!(record_vote(&mut w, 0, Vote::Void, 2, true).unwrap(), None);
        assert_eq!(record_vote(&mut w, 1, Vote::Yes, 2, true).unwrap(), Some(true), "VOID + YES = YES when default is YES");
        let mut x = [VOTE_NONE; 3];
        assert_eq!(record_vote(&mut x, 0, Vote::Void, 2, true).unwrap(), None);
        assert_eq!(record_vote(&mut x, 1, Vote::No, 2, true).unwrap(), None, "VOID (=YES) vs NO waits for the third");
        let mut one = [VOTE_NONE; 3];
        assert_eq!(record_vote(&mut one, 0, Vote::Void, 1, false).unwrap(), Some(false), "a lone judge's VOID applies the default");
    }
    #[test]
    fn launchpad_limits() {
        let sol = 1_000_000_000u64;
        let curve = |r: u64, complete: bool| oracle::PumpCurve { real_sol_reserves: r, complete };
        assert!(check_launchpad(&curve(0, false), 3_600).is_ok());
        assert!(check_launchpad(&curve(45 * sol, false), MAX_LAUNCHPAD_OPEN_SECS).is_ok(), "exactly 40 SOL left, 72h");
        assert!(check_launchpad(&curve(45 * sol + 1, false), 3_600).is_err(), "less than 40 SOL left");
        assert!(check_launchpad(&curve(0, false), MAX_LAUNCHPAD_OPEN_SECS + 1).is_err(), "over 72 hours");
        assert!(check_launchpad(&curve(0, true), 3_600).is_err(), "already graduated");
    }
    #[test]
    fn fee_split_is_80_20_and_exact() {
        assert_eq!(split_call_fees(1_000_000), (800_000, 200_000));
        assert_eq!(split_call_fees(1), (1, 0), "dust goes to the caller");
        for a in [0u64, 7, 999, 123_456_789, u64::MAX] {
            let (c, p) = split_call_fees(a);
            assert_eq!(c + p, a);
        }
    }
    #[test]
    fn launchpad_counts_only_graduation_before_the_deadline() {
        assert!(!launchpad_outcome(0, 1_000), "never observed");
        assert!(launchpad_outcome(999, 1_000));
        assert!(!launchpad_outcome(1_000, 1_000), "at the deadline is too late");
    }
    #[test]
    fn expiry_applies_the_default_except_for_a_recorded_graduation() {
        let mut call = Call {
            caller: Pubkey::default(), pm_market: Pubkey::default(), collateral_mint: COLLATERAL_MINT,
            market_id: 1, end_ts: 1_000, rule: rule(true), default_yes: false, graduated_at: 0,
            votes: [0; 3], settled: false, yes_won: false, expired: false, auth_bump: 0, bump: 0,
        };
        assert_eq!(expire_outcome(&call), (false, true), "can't be proven: NO by default");
        call.default_yes = true;
        assert_eq!(expire_outcome(&call), (true, true));
        call.rule = CallRule::Launchpad { pump_mint: Pubkey::new_unique() };
        call.graduated_at = 900;
        assert_eq!(expire_outcome(&call), (true, false), "recorded graduation wins over the default");
    }
}
