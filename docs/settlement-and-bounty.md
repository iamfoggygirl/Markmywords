# Settlement and bounty map

Last updated: 2 December 2026. Everything marked **Live** is enforced by `programs/mark` and covered by tests. Everything marked **Planned** is not built yet.

## Who decides who won

Every prediction market has to answer this. Polymarket uses a token vote (UMA). Kalshi uses staff. The pm-AMM program uses one key: whoever created the market.

Mark takes that key away from people. When a call launches, our program creates the pm-AMM market with a program-owned address (a PDA) as its authority and writes the settlement rule into the call account. The rule can never change, and the only way to resolve the market is through that rule. A direct `resolve_market` call from anyone, including the caller, fails.

| Rule | Used for | How it settles | Status |
|---|---|---|---|
| Price | "Solana closes the year above $92.40" | The first verified Pyth update at or after the deadline is compared with the strike. Anyone can submit it. | Live |
| Launchpad | "This coin graduates in 72 hours" | Someone records graduation from the pump.fun bonding curve before the deadline. If nobody does, it settles NO. | Live |
| Judge | Friend bets, events with no feed | One judge, or up to three witnesses, named at launch. Each votes once: YES, NO or "can't tell". A majority settles it. | Live |
| Fallback | Any call nobody settles | Seven days after the deadline anyone can close it with the default written at launch. Money never gets stuck. | Live |

## Attacks and what stops them

| Attack | What stops it | Status |
|---|---|---|
| Waiting for a good price tick after the deadline | Only the first update at or after the deadline counts (`prev_publish_time < end_ts <= publish_time`) | Live |
| A low-quality price reading | Full Pyth verification, matching feed id, confidence band of 0.5% or less | Live |
| One price feed glitching | A second source (RedStone) that must agree | Planned |
| A coin's creator buying it to graduation | Calls open only while at least 40 SOL is left to raise and last 72 hours at most, so forcing it costs more than the pot can pay. See `docs/mechanism.md` for the cost curve. | Live |
| Finishing the curve right after the deadline | Graduation counts only if recorded before the deadline | Live |
| Settling your own call | Judges must be distinct wallets and can't be the caller; nobody else can sign | Live |
| A judge who never shows up | The seven-day fallback | Live |
| A bribed witness | Three witnesses, one picked by each side and one agreed; two must match | Live |
| Witnesses copying each other's votes | Commit-reveal voting | Planned |
| Paying with a token the caller controls | Collateral must be USDC | Live |
| Fake volume | Every trade pays the pm-AMM's 2% fee | Live |

## Where the money goes

The pm-AMM charges 2% on trades and sends half to its DAO and half to the market authority, which is our program. Of that half, `claim_call_fees` pays 80% to the caller and 20% to a program-owned treasury. So the caller earns 0.8% of everything traded on their call. Boosts (paid placement on the board) are sold in the app and never change odds, rules or settlement.

## Bounty map

### Main track: could this be a real product people will actually use?

| What judges look for | Where it is |
|---|---|
| A real user and problem | People make public calls and friendly bets every day with no stakes, no record and no way to settle. Mark turns a sentence into a market with a deadline, a public track record for the caller and a settlement rule nobody can bend. |
| A working end-to-end demo | The live site runs every flow: launch, trade, sell, send coins, friend bets with a judge or witnesses, boosts, claim. The program is deployed on devnet (see `docs/devnet-demo.md`). |
| Why Solana | Fees of a fraction of a cent make $5 bets sensible. Pyth prices are native. Launchpad graduation markets only exist here. YES and NO are ordinary SPL tokens, so they work in any wallet. |
| Execution | An Anchor program with tests that run against the real compiled pm-AMM, a typed SDK, and a site built for mobile, keyboard and both themes. |

### pm-AMM bounty

| What judges look for | Where it is |
|---|---|
| The pm-AMM is core | Every call is a pm-AMM market. Mark is the launcher and the resolver on top of it. |
| Depth of integration | A program-owned authority turns the pm-AMM's one manual step, resolution, into a rule anyone can execute. |
| Why the pm-AMM | Liquidity that adapts as the deadline approaches, and coins that redeem 1:1, which gives the clean "$1 or nothing" story. |
| Traction | Next: seeded markets for live events and a caller leaderboard. |
