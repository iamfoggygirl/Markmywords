use anchor_lang::prelude::*;

/// Global protocol settings. One per deployment.
#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    /// Wallet that receives the protocol's fee share (fees go to its token account).
    pub treasury: Pubkey,
    /// Rules on disputed community markets only. Cannot touch price or pump markets.
    pub tribunal: Pubkey,
    /// Total trading fee on every buy and sell, in basis points (100 = 1%).
    pub fee_bps: u16,
    /// Creator's share of the fee, in basis points of the fee (5000 = half).
    pub creator_share_bps: u16,
    /// Proposal bond as a share of the pot, in basis points (500 = 5%).
    pub bond_bps: u16,
    /// Price markets: seconds during which a closer Pyth update may replace a proposal.
    pub price_window_secs: i64,
    /// Price markets: how long after the reading time a published price still counts.
    pub price_max_delay_secs: i64,
    /// Community markets: challenge window after a proposal.
    pub community_window_secs: i64,
    /// Community markets: creator-only proposal period after the settle time.
    pub creator_exclusive_secs: i64,
    /// Disputes the Tribunal leaves unruled for this long become VOID.
    pub tribunal_timeout_secs: i64,
    /// Markets nobody settles for this long after the settle time can be voided by anyone.
    pub stale_void_secs: i64,
    /// Blocks new markets and new buys. Never blocks sells, settlement or redemption.
    pub paused: bool,
    pub bump: u8,
}

/// An approved betting currency and its curve profile.
#[account]
#[derive(InitSpace)]
pub struct Currency {
    pub mint: Pubkey,
    pub token_program: Pubkey,
    pub decimals: u8,
    /// Virtual currency reserve per side at launch (currency atoms).
    pub c0: u64,
    /// Virtual coin reserve per side at launch (coin atoms).
    pub t0: u64,
    /// Smallest buy accepted (currency atoms).
    pub min_trade: u64,
    /// Smallest proposal bond (currency atoms).
    pub min_bond: u64,
    /// If true, `burn_bps` of the losing side is burned at settlement.
    pub burnable: bool,
    pub burn_bps: u16,
    pub enabled: bool,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub enum Side {
    Yes,
    No,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub enum Outcome {
    Yes,
    No,
    Void,
}

/// How a market settles. Chosen at launch, never changeable.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub enum Rule {
    /// YES if the Pyth price read at `settle_ts` is >= strike (or < strike when `above` is false).
    Price {
        feed_id: [u8; 32],
        strike: i64,
        strike_expo: i32,
        above: bool,
    },
    /// YES as soon as this pump.fun coin's bonding curve completes; NO if not by `settle_ts`.
    Pump { pump_mint: Pubkey },
    /// Proposed by the creator (or anyone later), bonded, challengeable, Tribunal on dispute.
    Community,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub enum Stage {
    /// Accepting bets until `close_ts`.
    Live,
    /// An outcome (or a price) has been proposed; challenge window running.
    Proposed,
    /// Community proposal challenged; waiting for the Tribunal.
    Disputed,
    /// Final. Coins redeem at the recorded rates.
    Settled,
}

/// One side's bonding curve. Coins in circulation always equal `t0 - t`.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug, Default)]
pub struct Curve {
    /// Current virtual currency reserve (c0 + real money on this side).
    pub c: u64,
    /// Current virtual coin reserve.
    pub t: u64,
}

#[account]
#[derive(InitSpace)]
pub struct Market {
    pub creator: Pubkey,
    pub market_id: u64,
    pub currency_mint: Pubkey,
    pub currency_token_program: Pubkey,
    pub yes_mint: Pubkey,
    pub no_mint: Pubkey,
    pub pot: Pubkey,
    #[max_len(160)]
    pub question: String,
    pub rule: Rule,
    pub created_ts: i64,
    /// No buys or sells at or after this time.
    pub close_ts: i64,
    /// The moment the answer is read / becomes due.
    pub settle_ts: i64,

    // Curve parameters copied from the currency at launch (later currency edits never affect live markets).
    pub c0: u64,
    pub t0: u64,
    pub min_trade: u64,
    pub min_bond: u64,
    pub fee_bps: u16,
    pub creator_share_bps: u16,
    pub burn_bps: u16,
    pub yes: Curve,
    pub no: Curve,

    // Money held in the pot that is NOT betting money.
    pub creator_fees_owed: u64,
    pub protocol_fees_owed: u64,
    pub bonds_held: u64,

    pub stage: Stage,

    // Proposal state (price or community).
    pub proposer: Pubkey,
    pub proposed_outcome: Option<Outcome>,
    pub proposal_bond: u64,
    pub proposed_ts: i64,
    pub challenger: Pubkey,
    pub disputed_ts: i64,
    pub proposed_price: i64,
    pub proposed_expo: i32,
    pub proposed_publish_ts: i64,

    // Settlement snapshot. `redeem(side, n)` pays n * pot_x / supply_x.
    pub outcome: Option<Outcome>,
    pub settled_ts: i64,
    pub pot_yes: u64,
    pub supply_yes: u64,
    pub pot_no: u64,
    pub supply_no: u64,
    pub burned: u64,
    /// Total paid out by `redeem` so far.
    pub paid_out: u64,

    pub volume: u64,
    pub trades: u64,
    pub bump: u8,
    pub pot_bump: u8,
}

impl Market {
    pub fn curve(&self, side: Side) -> &Curve {
        match side {
            Side::Yes => &self.yes,
            Side::No => &self.no,
        }
    }
    pub fn curve_mut(&mut self, side: Side) -> &mut Curve {
        match side {
            Side::Yes => &mut self.yes,
            Side::No => &mut self.no,
        }
    }
    pub fn mint_of(&self, side: Side) -> Pubkey {
        match side {
            Side::Yes => self.yes_mint,
            Side::No => self.no_mint,
        }
    }
    /// Real betting money on one side.
    pub fn reserve(&self, side: Side) -> u64 {
        self.curve(side).c.saturating_sub(self.c0)
    }
    /// Coins of one side in circulation (before settlement).
    pub fn supply(&self, side: Side) -> u64 {
        self.t0.saturating_sub(self.curve(side).t)
    }
    /// Everything the pot must hold at minimum.
    pub fn liabilities(&self) -> Option<u64> {
        let betting = if self.stage == Stage::Settled {
            self.pot_yes.checked_add(self.pot_no)?.checked_sub(self.paid_out)?
        } else {
            self.reserve(Side::Yes).checked_add(self.reserve(Side::No))?
        };
        betting
            .checked_add(self.creator_fees_owed)?
            .checked_add(self.protocol_fees_owed)?
            .checked_add(self.bonds_held)
    }
    pub fn is_open(&self, now: i64) -> bool {
        self.stage == Stage::Live && now < self.close_ts
    }
}

/// Public reputation. Updated when coins are redeemed or burned to ash.
#[account]
#[derive(InitSpace)]
pub struct Profile {
    pub wallet: Pubkey,
    pub wins: u32,
    pub ashes: u32,
    pub markets_created: u32,
    pub reputation: u64,
    pub bump: u8,
}
