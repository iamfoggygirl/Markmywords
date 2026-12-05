//! `calls` is Mark v2, the product. The other modules are the v1 bonding-curve markets, compiled
//! only with the `legacy` cargo feature.
pub mod calls;
pub use calls::*;

#[cfg(feature = "legacy")]
pub mod admin;
#[cfg(feature = "legacy")]
pub mod create_market;
#[cfg(feature = "legacy")]
pub mod redeem;
#[cfg(feature = "legacy")]
pub mod settle;
#[cfg(feature = "legacy")]
pub mod trade;

#[cfg(feature = "legacy")]
pub use admin::*;
#[cfg(feature = "legacy")]
pub use create_market::*;
#[cfg(feature = "legacy")]
pub use redeem::*;
#[cfg(feature = "legacy")]
pub use settle::*;
#[cfg(feature = "legacy")]
pub use trade::*;
