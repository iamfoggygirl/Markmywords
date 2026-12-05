use anchor_lang::prelude::*;

use crate::state::{Outcome, Side};

#[event]
pub struct MarketCreated {
    pub market: Pubkey,
    pub creator: Pubkey,
    pub currency_mint: Pubkey,
    pub yes_mint: Pubkey,
    pub no_mint: Pubkey,
    pub question: String,
    pub close_ts: i64,
    pub settle_ts: i64,
    pub rule_kind: u8,
}

#[event]
pub struct Traded {
    pub market: Pubkey,
    pub trader: Pubkey,
    pub side: Side,
    pub is_buy: bool,
    /// Currency paid in (buy, gross) or received (sell, net).
    pub amount: u64,
    pub coins: u64,
    pub fee: u64,
    pub yes_c: u64,
    pub yes_t: u64,
    pub no_c: u64,
    pub no_t: u64,
    pub ts: i64,
}

#[event]
pub struct Proposed {
    pub market: Pubkey,
    pub proposer: Pubkey,
    pub outcome: Option<Outcome>,
    pub price: i64,
    pub expo: i32,
    pub publish_ts: i64,
    pub bond: u64,
    pub evidence: String,
}

#[event]
pub struct Challenged {
    pub market: Pubkey,
    pub challenger: Pubkey,
    pub bond: u64,
}

#[event]
pub struct Settled {
    pub market: Pubkey,
    pub outcome: Outcome,
    pub pot_yes: u64,
    pub supply_yes: u64,
    pub pot_no: u64,
    pub supply_no: u64,
    pub burned: u64,
    pub ts: i64,
}

#[event]
pub struct Redeemed {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub side: Side,
    pub coins: u64,
    pub amount: u64,
}

#[event]
pub struct Ashed {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub side: Side,
    pub coins: u64,
}

#[event]
pub struct FeesClaimed {
    pub market: Pubkey,
    pub to: Pubkey,
    pub amount: u64,
    pub creator: bool,
}
