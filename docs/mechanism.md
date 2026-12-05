# Mark: mechanism notes

Checked against the vendored pm-AMM program and public sources on 2 December 2026.

## The short version

Mark turns a public claim into a YES/NO market. A winning coin pays $1 and a losing coin pays nothing. The hard part is deciding who won, and making sure nobody can cheaply make their own bet come true.

1. **Some outcomes can be bought.** A memecoin's creator can make "will it graduate?" come true by buying the rest of the curve. Near the end of the curve that costs almost nothing, so these markets must stay small. We can limit the money *we* put in. We cannot stop strangers betting against a creator, so the app has to warn them.
2. **Bets judged by people** use one judge or three witnesses that both sides approve before any money moves. A majority settles it. If they don't agree or don't show up, the default written at launch applies after seven days. This keeps honest friends honest. It does not stop a determined briber.
3. **Quick challenges** are safest with no third party: a two-player coin flip where each side commits a secret and walking away means losing. Next best is a verifiable randomness service. Games played elsewhere, like chess, still need someone you trust to report the result.
4. **Positions are ordinary tokens.** Whoever holds the winning coin at the end gets paid.
5. **Revenue** should come from a slice of fees we already collect and from settling bets for others. Paid promotion must never touch resolution or reputation.

## What the program enforces today

| Rule | Status |
|---|---|
| Price calls use only the first verified Pyth update at or after the deadline (`prev_publish_time < end_ts <= publish_time`), with a 0.5% confidence limit | Live |
| Launchpad calls: the bonding curve is checked at launch, at least 40 SOL must be left to raise, the call lasts 72 hours at most, and graduation counts only if someone records it before the deadline (`observe_graduation`) | Live |
| Judged calls: 1 judge or up to 3 witnesses, fixed at launch, distinct, never the caller. Each votes once: YES, NO or VOID. A majority settles; VOID counts toward the default | Live |
| Liveness: seven days after the deadline anyone can close an unsettled call with its launch default (`expire_call`) | Live |
| Collateral is USDC only (devnet mUSDC on devnet) | Live |
| Fees: of the authority's half of the 2% pm-AMM fee, 80% to the caller and 20% to a program-owned treasury | Live |
| Second price source (RedStone), commit-reveal votes, witness tips, two-player commit-reveal challenges | Planned |

The pm-AMM markets we create cannot be voided, so where this note recommends a refund, the shipped program uses the default outcome instead. The pm-AMM bet vault can void and refund; moving friend bets onto it is the planned upgrade.

## 1. Outcomes someone can cause

### The test

UMA's oracle is designed so that the [cost of corrupting it exceeds the profit from corrupting it](https://contracts.docs.umaproject.org/oracle/econ-architecture). We apply the same test to each market: **C ≥ κ·Π**, where C is what it costs to force the outcome, Π is the most an attacker can extract, and κ ≥ 2 is a safety margin.

### What an attacker can win

Every payout comes from the market's USDC vault. A solvency guard (`swap.rs`) keeps the vault able to pay the winning side, and the first deposit is sized so the larger reserve equals the deposit (`deposit_liquidity.rs`). So an attacker who knows the answer takes at most

**Π ≤ D + O**

where D is liquidity seeded into the pool and O is USDC that others put on the losing side, less the 2% fee. The pool's value is V(P) = L_eff·φ(Φ⁻¹(P)) with L_eff = L₀·√(T−t) ([Paradigm, pm-AMM](https://www.paradigm.xyz/2024/11/pm-amm)). LPs lose most of it once the outcome is known, which is exactly what a self-caused outcome produces.

### What it costs to force a pump.fun graduation

From pump.fun's [program docs](https://github.com/pump-fun/pump-public-docs/blob/main/docs/PUMP_PROGRAM_README.md): every curve starts with 1,073,000,000 virtual tokens and 30 virtual SOL, 793,100,000 real tokens for sale out of 1,000,000,000, and `complete` is set when the real token reserve reaches zero. It never flips back. The curve is constant-product, so at completion the virtual SOL is A = 30 × 1073 / 279.9 ≈ 115.0 and the real SOL raised is about 85.0. Migration moves the raised SOL (minus a 0.015 SOL fee) and the remaining 206.9M tokens into a PumpSwap pool at the same price ([synthetic migration notes](https://github.com/pump-fun/pump-public-docs/blob/main/docs/SYNTHETIC_MIGRATION.md)). That pool is shallower than the curve by a factor c ≈ 206.9 / 279.9 ≈ 0.739.

An attacker with R SOL left to buy gets their tokens back and can sell them into the new pool. Their net cost, before fees, is

**C(R) ≈ (1 − c)·R² / (c·A + (1 − c)·R)**

| SOL left on curve (R) | 5 | 10 | 20 | 30 | 50 | 85 |
|---|---|---|---|---|---|---|
| Net cost, no fees (SOL) | 0.08 | 0.30 | 1.2 | 2.5 | 6.7 | 17.6 |

Fees add roughly the fee rate times R ([market-cap tiers](https://github.com/pump-fun/pump-public-docs/blob/main/docs/FEE_PROGRAM_README.md)). This is the attacker's best case (they sell first), but the point stands: **cost grows with R², so a nearly finished coin is almost free to finish.** A creator also gains from graduation itself (fees, attention). Call that G. The true cost is C(R) − G, which can be negative. NO can be pushed too: a large holder delays graduation by selling, for little more than fees.

### What the pm-AMM lets us control

Very little. The market authority (our PDA) can only call `resolve_market`, and only after `end_ts`. There is no pause, no cap, no allowlist and no fee setting. Swaps and deposits go straight to the pm-AMM. So if a curve completes before the deadline, the market keeps trading on a known outcome until `end_ts` and the pool is picked off.

### Rules for graduation markets

- Size what we control: liquidity seeded by Mark or the caller satisfies **D ≤ C(R)/κ**, with R the curve level at which our exposure ends, not R at launch.
- Program-owned liquidity is pulled by a permissionless action as the curve nears completion. That removes the subsidy but is not a halt: "buy YES, then finish the curve" fits in one transaction, so up to D stays at risk.
- Short horizons, no paid promotion, and a plain warning that the creator can make YES happen.

**Not enforceable:** limits on outside bets (O), third-party deposits, or who trades. An earlier version read `complete` when settlement ran, so a curve finished seconds after `end_ts` could settle YES. The program now requires graduation to be recorded before the deadline.

**Price calls** are the safe case on deep feeds. An earlier version accepted any verified update in a five-minute window after the deadline, which let the first settler pick a favourable tick. The program now accepts only the first update at or after the deadline.

## 2. Friend bets judged by people

### Rules

1. **Witnesses are fixed at creation.** There are one or three of them, and both sides sign off on the list before any money is locked. A good pattern is one nominee from each side plus one they agree on.
2. **Witnesses cannot hold a stake** from their known wallets.
3. **Fast path.** If both sides sign the same result, the bet settles at once.
4. **Commit, then reveal.** Each witness submits a hash of (vote, salt, bet) and later reveals it. Votes are YES, NO or VOID ("can't tell"). [Kleros](https://kleros.io/whitepaper_long_en.pdf) and [UMA's DVM](https://docs.uma.xyz/protocol-overview/dvm-2.0) use the same pattern, so that nobody can copy a vote they can see on-chain and the focal answer stays the truth.
5. **Quorum.** A strict majority of matching reveals settles the bet. A VOID majority, a tie, or no quorum before the timeout refunds both stakes.
6. **Tip.** A small, fixed tip comes out of the pot and goes only to witnesses who voted with the majority. It is paid whichever side wins, so it gives no reason to favour a side.

### Attacks

| Attack | What happens |
|---|---|
| Bribery | Anyone paying more than the tip can move a witness (the [P + ε attack](https://blog.ethereum.org/2015/01/28/p-epsilon-attack)). With pot S and k witnesses a party must corrupt ⌈k/2⌉ people; a bond of about S/⌈k/2⌉ each would make that costly but is unrealistic among friends. The defence is social: mutually chosen witnesses and a public record. |
| Party colludes with own nominee | Not enough with three; they also need the neutral one. |
| Witness bets via another wallet | Undetectable; positions are transferable (section 4). |
| Sybil spectators | No vote, so no effect on the result. But on a void the bet vault refunds stakers only and [one-sided outside holders get nothing](../vendor/pm_amm/src/instructions/bet/void_bet_vault.rs). The UI must say so. |
| Witness disappears | Timeout, then refund. |

**Peer prediction.** Prelec's [Bayesian Truth Serum](https://nel.mit.edu/bayesian-truth-serum/) needs large crowds; [Witkowski and Parkes' robust version](https://tr.informatik.uni-freiburg.de/2012/Report267/index.html) works for n ≥ 3. Both target subjective answers and ask each witness to predict the others. For checkable facts, majority plus refund is simpler. For harder disputes, [Accord](https://arxiv.org/abs/2610.20666) describes a Kleros-style court on Solana; we have not confirmed a mainnet deployment.

**What is left:** the panel is only as honest as its members. Mark guarantees that money is paid by the rule or refunded, not that the rule found the truth.

## 3. Quick challenges

**Random games.** Switchboard [deprecated everything on 19 September and ended support on 25 September 2026](https://solanacompass.com/news/switchboard-oracle-protocol-shuts-down-giving-solana-defi-six-days-to-migrate). Two VRF options remain live. [MagicBlock VRF](https://docs.magicblock.gg/pages/verifiable-randomness-functions-vrfs/introduction/technical-details) runs a base-layer mainnet queue: the oracle returns a proof, and the VRF program verifies it and calls back into the requesting program. [ORAO VRF](https://docs.rs/crate/orao-solana-vrf/latest/source/src/lib.rs) (program `VRFzZo…r7y`) combines Ed25519 signatures from several fulfillment authorities and has a [callback variant](https://lib.rs/crates/orao-solana-vrf-cb).

A coin flip settles like this: both stakes are locked and the pick is fixed, randomness is requested with the bet's address as seed, and the callback (which must come from the VRF signer) decides and pays. Nothing can change between request and callback. No callback before the timeout means a refund; MagicBlock lets [unfulfilled requests be purged after about two minutes](https://docs.magicblock.gg/pages/verifiable-randomness-functions-vrfs/introduction/security). An oracle cannot pick the number but can withhold it, so an operator colluding with a player could turn that player's losses into refunds.

**Games played elsewhere.** Lichess exposes results through its [public export API](https://lichess.org/api); chess.com has a similar published-data API. A result counts only if both accounts were linked to wallets before the challenge, and the game started after it with the agreed players and time control, so old games can't be replayed.

zkTLS doesn't remove trust: per [TLSNotary](https://tlsnotary.org/blog/2026/06/17/public-verifiability), "on-chain there is always a signature standing in for a proof". Reclaim has a [Solana program with `verify_proof`](https://docs.rs/reclaim-solana/latest/reclaim/all.html) that checks witness signatures, but [its docs default to devnet](https://docs.reclaimprotocol.org/onchain/solana/quickstart) and we found no canonical mainnet deployment, nor any live Solana verifier for Opacity or TLSNotary.

**Ranked by trust, least first:**
1. Two-player commit-reveal flip. Each player commits a secret and reveals it. Not revealing forfeits the stake. No third party.
2. VRF. Trusts the operator to stay live. ORAO spreads that trust across several signers.
3. Both players sign the result of an off-chain game.
4. A zkTLS-attested result. Trusts the attestor and the game site.
5. A Mark keeper reading the API. Trusts Mark.
6. Witness vote, as the fallback when signatures disagree.

## 4. Positions are transferable

YES and NO are classic SPL Token mints. Their mint authority is the market PDA and no freeze authority is set (`initialize_market.rs`). Metaplex metadata makes them show up in wallets. `claim_winnings` only checks that the signer owns the token accounts it passes in, and it pays that signer's USDC account. `redeem_pair` burns one YES and one NO for $1 at any time. So **the current holder is paid**, and no record of who first bought is kept. One quirk to know: `claim_winnings` burns the holder's whole balance of both sides and ignores its `amount` argument.

## 5. Revenue

DEX Screener sells [Enhanced Token Info for $299](https://marketplace.dexscreener.com/product/token-info) (shown as down from $499). [Boosts](https://docs.dexscreener.com/boosting) last 12 to 24 hours by pack, 500 active boosts unlock a "Golden Ticker", per-pack prices appear only at checkout, and the [terms](https://docs.dexscreener.com/privacy/boosting-terms-and-conditions) say a boost implies no endorsement.

Blinks: [Phantom has discontinued Blinks support](https://docs.phantom.com/developer-powertools/solana-actions-and-blinks) with no plans to resume. X has [no native rendering](https://madeonsol.com/blog/solana-blinks-actions-explained) and relies on wallet extensions; [dial.to](https://solana.com/developers/docs/tools/actions) still renders registered actions. Treat Blinks as a share link, not a revenue base.

Ranked by fit:
1. **Protocol fee share.** The pm-AMM already sends half of its 2% fee to the market authority (our program). A small slice of that half, before the caller's share, costs users nothing extra.
2. **Resolution as a service.** A fee for settling friend bets and witness panels, and for other apps that want Mark's settlement rules.
3. **Verified caller.** A paid identity check. It never touches the accuracy record.
4. **Promoted calls.** Labelled, and never sold for markets someone can cause.
5. **Embeds and Blinks.** A frontend fee on trades placed through embeds. Low reach today.
