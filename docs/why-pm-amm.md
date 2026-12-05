# Why Mark runs on the pm-AMM

Mark turns a sentence ("SOL closes the year above $250", "I bet you I ship by Friday") into a YES/NO market in one signature. That makes Mark's market maker problem unusual: thousands of small, short-lived, binary markets that nobody but the caller cares about at launch. This note explains, from the pm-AMM paper and the Predict docs, why the pm-AMM fits that problem better than an order book, LMSR, a constant-product pool or a parimutuel pot, and what we give up for it.

Sources: [Paradigm, "pm-AMM: A Uniform AMM for Prediction Markets" (Moallemi and Robinson, Nov 2024)](https://www.paradigm.xyz/writing/pm-amm), the Predict docs at [predict-pm-amm.dev](https://predict-pm-amm.dev), and the program itself, vendored unmodified in [`vendor/pm_amm`](../vendor/pm_amm).

## What a call needs from its market

| Need | Why |
|---|---|
| A price from the first second | The price *is* the crowd's odds on the call. A call with no quote is a tweet. |
| No market maker to recruit | The caller is a person at a dinner table, not a desk. Long-tail calls never attract professional liquidity. |
| A known, bounded cost of liquidity | The caller seeds the pool. They need to know what it costs them before they sign. |
| Exit before the deadline | "Trade the swing" is half the product: buy early, sell when the crowd comes round. |
| A fixed end and a $1 / $0 payoff | Every call settles. Winning coins redeem for exactly $1 USDC. |
| Fees that pay the caller | Callers earn from attention they create (Mark pays them 0.8% of volume). |

## The pm-AMM in one paragraph

The pm-AMM prices an outcome token as if the event is "a Gaussian score ends above zero", so the YES price is P = Φ((y − x) / L) for reserves x (YES) and y (NO), on the invariant (y − x)·Φ((y − x)/L) + L·φ((y − x)/L) − y = 0 (`pm_math.rs`, paper section 7). Pool value is L·φ(Φ⁻¹(P)): liquidity is concentrated around 50% and pulled back toward 0 and 1, which is where an outcome token's price has to end. The paper designs it to be a **uniform AMM**: expected loss-versus-rebalancing (LVR) is a constant fraction of pool value *whatever the price*. The **dynamic** version scales liquidity by √(T − t), L_eff = L₀·√(T − t), so the loss rate is also constant *over time*; liquidity withdrawn by the schedule is released to LPs continuously as YES and NO tokens, and expected pool value declines linearly to expiry ([Paradigm](https://www.paradigm.xyz/writing/pm-amm), [predict-pm-amm.dev](https://predict-pm-amm.dev)).

## Against the alternatives

### Order book: no market makers for the long tail

The paper notes that most crypto prediction-market liquidity sits on order books, not AMMs, and the Predict docs say the same. That works for a few hundred big, curated questions where market makers compete. It fails for Mark's shape of market:

- **Cold start.** A call is created by one person and has no counterparty. An empty book shows no price, so it shows no odds, so there is nothing to share.
- **Nobody quotes the tail.** A professional will not run inventory risk on "Ray hits 50 cm of snow in St. Moritz by New Year". On the pm-AMM, one deposit from the caller gives a continuous two-sided quote for the life of the market.
- **Quoting near expiry is the hardest job.** A binary option's volatility explodes as the deadline nears with the price near 50%. Order-book makers widen or pull quotes exactly when the crowd is most active. The dynamic pm-AMM's √(T − t) schedule is the automated answer to the same problem.

### LMSR: a subsidy someone must size

Hanson's LMSR ([paper](https://mason.gmu.edu/~rhanson/mktscore.pdf)) was built for prediction markets and always quotes a price, but:

- **The sponsor underwrites a worst-case loss** of b·ln(n) (b·ln 2 for a YES/NO market) and has to choose b per market. Too small and the price jumps on every trade; too large and the subsidy is wasted on a call nobody trades. Mark would have to size b for thousands of user-created calls, or the caller would.
- **Liquidity ignores time.** b is fixed, so depth is the same one minute before the deadline as one month before, which is when informed traders pick it off.
- **LVR is not uniform.** The Paradigm paper notes that LMSR, like the constant-product pool, suffers large LVR as a fraction of pool value when the price is near an extreme.

With the pm-AMM there is no subsidy parameter to tune: the caller's deposit *is* the liquidity, the loss rate is uniform by construction, and the pool earns the 2% swap fee. Mark's launch form only asks "how much do you seed?" and "starting odds?" (`initial_price_bps`).

### Constant product: the wrong curve for a [0, 1] price

A Uniswap-style x·y = k pool spreads liquidity for a price that can go anywhere in (0, ∞). An outcome token's price lives in [0, 1] and must end at exactly 0 or 1. The paper's conclusion is blunt: LPs in a constant-product pool on an outcome token "are also essentially guaranteed to lose all of their value once the prediction market expires", and because outcome-token volatility depends on the price and the time left, the pool's losses "will vary wildly over time", with LVR rising as expiry approaches. A caller seeding a constant-product pool would be donating the seed to whoever trades last. The pm-AMM's Gaussian curvature matches the token's actual dynamics, and the dynamic schedule removes the expiry blow-up.

### Parimutuel: no price, no exit

A parimutuel pot (pool all stakes, winners split) is simple and needs no liquidity at all, which is why it is tempting for friend bets. But:

- **No price discovery.** Payout odds are only known when the pot closes, so there is no live "YES 34¢" to share and no chart.
- **No early exit.** You cannot sell when the crowd comes round, which removes "trade the swing" entirely.
- **Late money wins.** The best strategy is to wait and bet at the last second with the most information, so nobody wants to go first and pots stay empty.

The pm-AMM keeps a live price, lets anyone exit at any time, and pays exactly $1 per winning coin, so the payout is known when you buy.

## Summary

| | Order book | LMSR | Constant product | Parimutuel | **pm-AMM (dynamic)** |
|---|---|---|---|---|---|
| Price from the first second | Only if someone quotes | Yes | Yes | No | **Yes** |
| Needs a market maker | Yes | No | No | No | **No** |
| Liquidity cost known up front | n/a | Worst case b·ln 2, b chosen per market | No (≈ total loss at expiry) | n/a | **Yes: uniform LVR, linear expected decay** |
| Depth adapts to time left | Manually | No | No | n/a | **Yes, √(T − t)** |
| Exit before the deadline | Yes | Yes | Yes | No | **Yes** |
| Fees to the creator | No | No | LP fees | Rake | **Yes: 2% fee, half to the market authority** |

## How Mark uses it

- `launch_call` creates the pm-AMM market by CPI with a **program-owned PDA as its authority**, so only Mark's settlement rules can ever call `resolve_market` (Pyth price, launchpad graduation, judge majority, or the launch default after 7 days).
- The caller seeds liquidity with the pm-AMM's own `deposit_liquidity` and picks starting odds with `initial_price_bps`.
- Traders call the pm-AMM's `swap` directly from the site: YES and NO are ordinary SPL tokens, quoted by simulating the swap.
- The pm-AMM pays half of its 2% fee to the market authority's token account; `claim_call_fees` sends 80% of that to the caller and 20% to the Mark treasury PDA. That is 0.8% and 0.2% of volume. Live numbers: [`docs/traction.md`](traction.md) and the site's `#stats` page.
- Winners redeem with the pm-AMM's `claim_winnings` at $1 per coin, no fee.

## What we give up

- **LPs lose value by design.** Under the dynamic pm-AMM, LPs end with about half their initial wealth in expectation, before fees (paper; Predict docs). For Mark the LP is the caller, and the expected loss on the seed is the price of a market that quotes from second one, offset in part by the caller's 0.8% of volume.
- **A 2% fee on the USDC leg** is high for big markets and fine for long-tail calls, where the alternative is no market at all.
- **The pm-AMM cannot void a market**, so Mark settles every call to YES or NO; "can't tell" applies the default outcome written at launch.
- **The Gaussian model is an assumption.** Jumpy events (a court ruling, a launchpad graduation) are not Brownian. The curve still quotes sensibly; the uniform-LVR guarantee is only exact under the model.
