use anchor_lang::prelude::*;

/// Error codes are positional (6000 + index): never reorder or remove a variant, only append.
/// Variants 6000-6035 were written for the v1 bonding-curve markets (now behind the `legacy`
/// feature); they stay here so every code keeps its number in both builds.
#[error_code]
pub enum MarkError {
    // trading (6000-6005)
    #[msg("Trading on this market has closed")]
    BettingClosed,
    #[msg("The price moved beyond your slippage limit")]
    SlippageExceeded,
    #[msg("Trade is below the minimum size")]
    TradeTooSmall,
    #[msg("Selling more coins than are in circulation")]
    InsufficientSupply,
    #[msg("New markets and buys are paused; exits still work")]
    Paused,
    #[msg("The outcome is already known")]
    OutcomeAlreadyKnown,

    // settlement (6006-6015)
    #[msg("Too early: the deadline has not passed")]
    TooSoon,
    #[msg("This action does not fit the market's current stage")]
    WrongStage,
    #[msg("This market settles by a different rule")]
    WrongRule,
    #[msg("The challenge window is still open")]
    WindowOpen,
    #[msg("The challenge window has closed")]
    WindowClosed,
    #[msg("That price update is not closer to the reading time")]
    NotCloser,
    #[msg("Only the creator may propose during the first window")]
    CreatorsTurn,
    #[msg("Outcome must be YES, NO or VOID")]
    BadOutcome,
    #[msg("Only the tribunal can rule on a dispute")]
    NotTribunal,
    #[msg("This market can still be settled normally")]
    NotStale,

    // oracle (6016-6022)
    #[msg("Price update is not from this call's feed")]
    WrongFeed,
    #[msg("Price update is not fully verified by Pyth")]
    UnverifiedPrice,
    #[msg("Price update was published before the deadline")]
    PriceTooEarly,
    #[msg("Price update was published too long after the reading time")]
    PriceTooLate,
    #[msg("Price confidence band is too wide")]
    PriceTooUncertain,
    #[msg("Oracle or launchpad account failed owner, address or layout checks")]
    BadOracleAccount,
    #[msg("Could not decode the oracle account")]
    OracleDecode,

    // creation / config (6023-6030)
    #[msg("Name or text has an invalid length or characters")]
    BadText,
    #[msg("Deadline is too soon or too far in the future")]
    BadTimes,
    #[msg("This currency is not enabled")]
    CurrencyDisabled,
    #[msg("Account does not belong to this market")]
    AccountMismatch,
    #[msg("Currency has transfer fees, hooks or a permanent delegate")]
    HostileCurrency,
    #[msg("Parameter out of range")]
    BadParams,
    #[msg("Admin signature required")]
    NotAdmin,
    #[msg("Only the creator of this market can do this")]
    NotCreator,

    // redemption (6031-6033)
    #[msg("Market has not settled yet")]
    NotSettled,
    #[msg("Nothing to claim")]
    NothingToClaim,
    #[msg("Only losing coins can be burned")]
    NotLosingSide,

    // safety (6034-6035)
    #[msg("Arithmetic overflow")]
    MathOverflow,
    #[msg("Invariant check failed; transaction reverted")]
    Insolvent,

    // appended (6036+); earlier codes stay stable
    #[msg("Price update is not the first one after the deadline")]
    NotFirstPrice,
    #[msg("Only a judge named at launch can vote on this call")]
    NotJudge,
    #[msg("This judge has already voted")]
    AlreadyVoted,
    #[msg("The launchpad bonding curve has not completed")]
    NotGraduated,
    #[msg("Collateral must be the USDC mint for this cluster")]
    BadCollateral,
    #[msg("Too early to expire: the grace period after the deadline has not ended")]
    GraceNotOver,
    #[msg("Settlement window has closed; expire the call to apply its default outcome")]
    SettleWindowClosed,
    #[msg("The deadline has passed")]
    DeadlinePassed,
    #[msg("Launchpad curve is too close to graduation: at least 40 SOL must remain to raise")]
    CurveNearGraduation,
    #[msg("Launchpad calls can stay open for at most 72 hours")]
    LaunchpadTooLong,
}
