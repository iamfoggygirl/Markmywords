# Traction on Solana devnet

Generated 2026-12-08 19:54 UTC by `npx tsx scripts/traction.ts`, read-only from `https://api.devnet.solana.com`. The site's [#stats page](https://markmywords.xyz/#stats) runs the same code (`web/stats.js`) live in the browser.

Mark is a hackathon build on devnet with test USDC (mUSDC). Every number below is on-chain and linked. Headline numbers count only wallets that are not ours: every wallet the Mark team controls is hardcoded in `web/stats.js` and its activity is reported on a separate line.

## Headline (users only)

| Metric | Users | Team and test activity, excluded |
|---|---|---|
| Unique wallets | **12** | 17 |
| Traders | 12 | 14 |
| Trades (pm-AMM swaps) | **14** | 55 |
| Volume (USDC leg, gross) | **$270.39** | $755.55 |
| pm-AMM fees generated (2%) | **$5.41** | $15.11 |
| to the Predict DAO (50%) | $2.70 | $7.56 |
| to callers (80% of the call's 50%) | $2.16 | $6.04 |
| to the Mark treasury, accrued (20% of the call's 50%) | $0.54 | $1.51 |
| Liquidity seeded | $290.00 | $1,368.00 |
| Markets launched | 3 | 31 |

All markets: 34 launched, 7 settled, 20 open, 7 awaiting a result. 122 transactions parsed.

Mark treasury balance (claimed, on-chain, from all activity): $0.40 ([E85X…E3nc](https://explorer.solana.com/address/E85XKjZrzhwQirW98oVuRPEMKjmoAharJqv2a9EqE3nc?cluster=devnet)).

Programs: Mark [`5JWBKkb4MbkF1TQSMrDWHM5qmUwCT1oZkoFCq2wBfrVt`](https://explorer.solana.com/address/5JWBKkb4MbkF1TQSMrDWHM5qmUwCT1oZkoFCq2wBfrVt?cluster=devnet), pm-AMM [`GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`](https://explorer.solana.com/address/GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y?cluster=devnet). Treasury PDA `["treasury"]`: [`2kqamZym7h93uhAUCWZTCxncmmviFB3h2Wu8FdE1f9o7`](https://explorer.solana.com/address/2kqamZym7h93uhAUCWZTCxncmmviFB3h2Wu8FdE1f9o7?cluster=devnet).

## Markets by volume

| # | Market | Status | User trades | User volume | Team and test trades | Team and test volume | Call | pm-AMM market |
|---|---|---|---|---|---|---|---|---|
| 1 | Bet: I make $25k on Pumpfun before year end | Open | 3 | $90.00 | 0 | $0.00 | [59rs…peZS](https://explorer.solana.com/address/59rs9K6zXDsWXavbrtCk8jArxX3uukzLgpDeFZsJpeZS?cluster=devnet) | [GfyY…MvXU](https://explorer.solana.com/address/GfyY4ddggHbETyCxLLpbJVEGFn1cC3Kv4DCQTBMeMvXU?cluster=devnet) |
| 2 | Bitcoin closes the year above $65K? | Open | 3 | $60.00 | 5 | $51.39 | [D5sL…KhYp](https://explorer.solana.com/address/D5sLBqZHPvQvAQcA7D1dm6ENWDGLJUrSQrDVWfGwKhYp?cluster=devnet) | [EAFs…wPAc](https://explorer.solana.com/address/EAFsAk1sStEtZJtHVo5xPhDcM8JFMrWs67GwXHDTwPAc?cluster=devnet) |
| 3 | Solana above $100 on 1 March? | Open | 3 | $60.00 | 3 | $46.00 | [6nie…KMDT](https://explorer.solana.com/address/6nieH9WjpMqU84nmHc38MthB7tgpqgCnGz7NK6fBKMDT?cluster=devnet) | [DhFG…2ayU](https://explorer.solana.com/address/DhFGat8avBXxyBJdgygh7BLGMsmswDS1GJbyf7Us2ayU?cluster=devnet) |
| 4 | Real Madrid finish top 8 in the UCL league phase? | Open | 4 | $50.39 | 2 | $15.06 | [49fa…jnXK](https://explorer.solana.com/address/49farwqQWVRHN1JfZzsthoJjTjxjYVQqnnHeatvujnXK?cluster=devnet) | [Gz4f…BeVG](https://explorer.solana.com/address/Gz4fv2TjFDzBrATjYA4PuFN871jyMurbNiJ77beGBeVG?cluster=devnet) |
| 5 | Super Bowl LXI goes to overtime? | Open | 1 | $10.00 | 0 | $0.00 | [YGsd…jVhX](https://explorer.solana.com/address/YGsdPCxc6tDQDHJ8HEz5gaUfEoardnnWsdTsjxJjVhX?cluster=devnet) | [DU7d…wjjg](https://explorer.solana.com/address/DU7dWxdYWsy91jXpRRW3sZE2hH2TQV1uXkthRAHXwjjg?cluster=devnet) |
| 6 | Mark devnet demo: judge call *(test)* | YES won | 0 | $0.00 | 2 | $80.00 | [7U5Y…noGx](https://explorer.solana.com/address/7U5YYtTv4q33r7g3XJWTme7DvvheZ2y5tR3mtufXnoGx?cluster=devnet) | [129P…55wf](https://explorer.solana.com/address/129PAWGJEfcEZLkejBRXvi9CnKKAtY5z4chgvovf55wf?cluster=devnet) |
| 7 | Two-browser test 212024: will the judge say YES? *(test)* | Awaiting result | 0 | $0.00 | 2 | $50.00 | [5yJk…yXPQ](https://explorer.solana.com/address/5yJkZfQP3nKMYgH1jipj6wL72JvCJY6hPW4gceKZyXPQ?cluster=devnet) | [Dkbr…2PeH](https://explorer.solana.com/address/DkbrEaEehjAxKLpjQTFeos4N8vbPgGzu3vL46vRm2PeH?cluster=devnet) |
| 8 | Two-browser test 212355: will the judge say YES? *(test)* | YES won | 0 | $0.00 | 2 | $50.00 | [9kMQ…nJhv](https://explorer.solana.com/address/9kMQBkAgGuRkox6nt4iRsMrdjTjhbxFprXmST7iTnJhv?cluster=devnet) | [FaCw…LYx2](https://explorer.solana.com/address/FaCwGXurWpp7WC68ns6CsvtCNKE9NxBy9i3wmzgYLYx2?cluster=devnet) |
| 9 | Two-browser test 155746: will the judge say YES? *(test)* | YES won | 0 | $0.00 | 2 | $50.00 | [GxpA…UiuH](https://explorer.solana.com/address/GxpAKYqyRJ7xJX26ZJHgAxzXsxheo1boMjNBkXhSUiuH?cluster=devnet) | [9RR4…saoq](https://explorer.solana.com/address/9RR4eJ1aYk1jWgViZiTzUR7gL68Fbo9pD3VyNJEKsaoq?cluster=devnet) |
| 10 | St. Moritz snow depth hits 50cm by New Year's? | Open | 0 | $0.00 | 3 | $42.05 | [J2Yo…Yyj3](https://explorer.solana.com/address/J2YozhsWMEvGUiNUdaGUYtsVANaRyFrZUF3TV1TRYyj3?cluster=devnet) | [BgzE…LXAH](https://explorer.solana.com/address/BgzEC4PjVP2WGhYoGSkSK6mRKjiQH4kJxd5wMfzPLXAH?cluster=devnet) |
| 11 | Bet: fair stakes check | YES won | 0 | $0.00 | 2 | $40.00 | [FfNW…RvbC](https://explorer.solana.com/address/FfNWhJhA9jXnRzz9J3C8GDzSZdYscJC1ngQL628vRvbC?cluster=devnet) | [EzyW…ZkUv](https://explorer.solana.com/address/EzyWyEYAXdqXkbzWSthb7ZvsVZ3SoNad9i9TwBucZkUv?cluster=devnet) |
| 12 | Raydium tops Solana DEX volume this week? | Awaiting result | 0 | $0.00 | 4 | $38.15 | [BRtq…EWwU](https://explorer.solana.com/address/BRtqGrxztn9XJHuX5kSdNXBrHqpW6grPe38gMaR7EWwU?cluster=devnet) | [ExiE…rDfF](https://explorer.solana.com/address/ExiEp3vG2e1kuRdaxKhriyCEMEq7Uppk6oQg6ziDrDfF?cluster=devnet) |
| 13 | BONK beats WIF in January? | Open | 0 | $0.00 | 4 | $30.54 | [79qf…PZhL](https://explorer.solana.com/address/79qf3E4wFqck3YP43V9yQQBFnYsHAPSdwv7H1MLZPZhL?cluster=devnet) | [7eqZ…Fx6E](https://explorer.solana.com/address/7eqZ2jhJZzLAZArZVQt9Tvq7ASjGE6VAyrr7L4gQFx6E?cluster=devnet) |
| 14 | Bet: I ship devnet mode today 213428 *(test)* | Open | 0 | $0.00 | 2 | $30.00 | [FgXB…VwZt](https://explorer.solana.com/address/FgXBGEyxbLE86gesUx2SdUEpkNjsLfpJEepV1Je4VwZt?cluster=devnet) | [FEGT…JF5X](https://explorer.solana.com/address/FEGTcxLsXcPzfFo6rU6hPgVbWsk7rYTmCiKxPj2MJF5X?cluster=devnet) |
| 15 | Bet: I ship devnet mode today 1613 *(test)* | Open | 0 | $0.00 | 2 | $30.00 | [H85J…pJwn](https://explorer.solana.com/address/H85JCmKm2FVURYhFe4iPEeQUUSMAj2zuNVKXqzXEpJwn?cluster=devnet) | [DcY7…QhqQ](https://explorer.solana.com/address/DcY7tFBuUPygqu9K6ikkkQ9EsdzWfyLgtcdbnmkSQhqQ?cluster=devnet) |
| 16 | Bet: equal stakes check | Awaiting result | 0 | $0.00 | 1 | $25.00 | [H7kc…tPNe](https://explorer.solana.com/address/H7kcJ1FcWZT3jzEEpiPGBWRANpgEEvuBTj8hBjQatPNe?cluster=devnet) | [CbXW…FCLg](https://explorer.solana.com/address/CbXWDg9E59HNSZYjRdmNXFV59gQ9axHTZzXB5vC2FCLg?cluster=devnet) |
| 17 | ETH above $1,700 on Friday? | NO won | 0 | $0.00 | 3 | $22.23 | [7Epo…BHBb](https://explorer.solana.com/address/7EpoU6iiyReyMax33wgkbypa1NYtWAec1e1tGYVqBHBb?cluster=devnet) | [8Jcv…AcbN](https://explorer.solana.com/address/8JcvxEFVAWC7mh4ArGfXxBpwjmkJ5TmdV2nUwk6YAcbN?cluster=devnet) |
| 18 | Bet: Jim beats George at chess this weekend | Open | 0 | $0.00 | 2 | $20.00 | [2WZo…GyCT](https://explorer.solana.com/address/2WZoUGr1ALBJbHRw7ZfpqbnqzdymtQGyk9on7kiYGyCT?cluster=devnet) | [DKix…QwRi](https://explorer.solana.com/address/DKixPJFzXxjvLPnNreuNZ1LJhNNnE3pLkEvJb1kaQwRi?cluster=devnet) |
| 19 | Will the judge say Mark ships the walkthrough today? *(test)* | YES won | 0 | $0.00 | 1 | $20.00 | [9MZt…sgFy](https://explorer.solana.com/address/9MZth1gFfJTLvVv2zXDRxbzwZyrC4R9AFVRjrnPcsgFy?cluster=devnet) | [Cpca…MJVD](https://explorer.solana.com/address/CpcanXiHxRuHgSWh5VPJ322P2dwhAv8yC8BWRKE3MJVD?cluster=devnet) |
| 20 | Bet: I ship devnet mode today 2132 *(test)* | Open | 0 | $0.00 | 1 | $15.00 | [2atk…syfW](https://explorer.solana.com/address/2atkQva21rtZUyXiPYHJiAHPZEndL4BFaTnK2mZxsyfW?cluster=devnet) | [G5YC…4UJE](https://explorer.solana.com/address/G5YCDCM68Yg55QbD7dotdJQkFCVrR8GFvsF11va54UJE?cluster=devnet) |
| 21 | Bet: I ship devnet mode today 2133 *(test)* | Open | 0 | $0.00 | 1 | $15.00 | [4H7X…b2Jw](https://explorer.solana.com/address/4H7X9oBEUdDVpaGX2gHDP9U1gtenuZUhiYZGGJAGb2Jw?cluster=devnet) | [Diuh…mUcw](https://explorer.solana.com/address/DiuhfH3yHL5TQ2otNGsmDpgaqw34ouxkXpyQZszsmUcw?cluster=devnet) |
| 22 | Bet: I ship devnet mode today 2132 *(test)* | Open | 0 | $0.00 | 1 | $15.00 | [4kkd…JBVG](https://explorer.solana.com/address/4kkdTmMkLH9BPBapg1wBB9fa1Yj4vGaWMvj5zgQWJBVG?cluster=devnet) | [713K…2PHv](https://explorer.solana.com/address/713KXN9oQ33wSfCEXanygYywxnp7hiaYZsWTLu1h2PHv?cluster=devnet) |
| 23 | Bet: I ship devnet mode today 2133 *(test)* | Open | 0 | $0.00 | 1 | $15.00 | [7psx…GpVj](https://explorer.solana.com/address/7psxGB1UnYqqBq8EqhvwXFNQMgme5KNYJ7fE8k1jGpVj?cluster=devnet) | [GTzw…nuuG](https://explorer.solana.com/address/GTzwJ2R2QLcgadsC4Emh3JE2h4HTk24EXXvmcNpsnuuG?cluster=devnet) |
| 24 | Fed cuts rates in January? | Open | 0 | $0.00 | 2 | $15.00 | [Fuib…gSSf](https://explorer.solana.com/address/Fuibqi3qJ3gNihaLcs3Xup8sgcxkAmUVp1igsTKfgSSf?cluster=devnet) | [Bb9p…M9ii](https://explorer.solana.com/address/Bb9pGmWDPjGJgRYPzm2vWmfn5DNUsVmX3XjY23odM9ii?cluster=devnet) |
| 25 | Spot SOL ETFs post net inflows in December? | Open | 0 | $0.00 | 1 | $13.11 | [Cbc9…dsp9](https://explorer.solana.com/address/Cbc9bRskWXzprr68rbhtrVYFsPnERrVAM8iHqxoxdsp9?cluster=devnet) | [9NmV…irJz](https://explorer.solana.com/address/9NmV6L4WvJRaRPPvtMibFPwM8pQJMC6fewLXZzWairJz?cluster=devnet) |
| 26 | TIME Person of the Year is a tech CEO? | Open | 0 | $0.00 | 1 | $9.00 | [GZcd…PQ7w](https://explorer.solana.com/address/GZcdmXPmnbA2ZRBcvFDv6aESwejZ9D94nyBrUYcLPQ7w?cluster=devnet) | [5gpp…XQv1](https://explorer.solana.com/address/5gppGGiPkNSyDKU9R6StY2CPgc5AYrC3WMF8AvhbXQv1?cluster=devnet) |
| 27 | GTA VI is 2026's best-selling game in the US? | Open | 0 | $0.00 | 2 | $7.49 | [HHDZ…Rhha](https://explorer.solana.com/address/HHDZk583juwR5ErbKALRz4HCepwrfYUCekm5SM8qRhha?cluster=devnet) | [J7NN…EED6](https://explorer.solana.com/address/J7NNcLw7iW7mmrPAWckMgfj7T9w8QJcY4fCMzHRrEED6?cluster=devnet) |
| 28 | SDK smoke: does the node test pass? *(test)* | Awaiting result | 0 | $0.00 | 2 | $5.53 | [48NG…AxLe](https://explorer.solana.com/address/48NGra9ExtyuWpNwrczQiECXAscsP95MpMnULQcBAxLe?cluster=devnet) | [3JT3…wD2a](https://explorer.solana.com/address/3JT3NgfouwucGrhEimMT5kv5Fst4ktDFRjmzjyPvwD2a?cluster=devnet) |
| 29 | SOL >= $72.4 *(test)* | Awaiting result | 0 | $0.00 | 1 | $5.00 | [9pYK…R6BV](https://explorer.solana.com/address/9pYKKBgt7cky1FnZXoCw3459REyf6F43vRhtjvnKR6BV?cluster=devnet) | [FP34…bv3m](https://explorer.solana.com/address/FP34azRt9JcCeZR1qU52RhLsfuVmKaDfqAMpy5UZbv3m?cluster=devnet) |
| 30 | ETH above $1,400 at 14:47 UTC today? *(test)* | YES won | 0 | $0.00 | 0 | $0.00 | [go7y…TFB2](https://explorer.solana.com/address/go7yxd12av4MJWUuyZUvng2MF1SnNgTV3c8tUNTTFB2?cluster=devnet) | [9ta5…2xeS](https://explorer.solana.com/address/9ta57x2iNEnCa9XvnjJ3M6mQZy8uQaz4C9Z7BsDx2xeS?cluster=devnet) |
| 31 | Solana above $100 at 19:59 UTC, 8 Dec? | Open | 0 | $0.00 | 0 | $0.00 | [7a1K…CHW5](https://explorer.solana.com/address/7a1K4PXWCuC47YNtFQD3Sif36NVw2xzW6FX7C63tCHW5?cluster=devnet) | [HRKH…fje2](https://explorer.solana.com/address/HRKHv1H32qbFAUS7eMPq12K7fLKQU6B5uFgbnU7Zfje2?cluster=devnet) |
| 32 | Will The Weeknd announce a new album before 8 Mar? | Open | 0 | $0.00 | 0 | $0.00 | [CtiS…3c56](https://explorer.solana.com/address/CtiSaVnpYE8pj7WGcHZ7dMtY7g7sDnjokVzzWzY83c56?cluster=devnet) | [H2bZ…av9u](https://explorer.solana.com/address/H2bZZKE37imBkBzZgDjfKWxaK1EB4UDP81LtdD9pav9u?cluster=devnet) |
| 33 | Two-browser test 155512: will the judge say YES? *(test)* | Awaiting result | 0 | $0.00 | 0 | $0.00 | [EW7U…d7UH](https://explorer.solana.com/address/EW7UXJStBKUqa9W4Ce7M1qcR9G8yTD2v5V9wDHZQd7UH?cluster=devnet) | [2Cca…Vu8C](https://explorer.solana.com/address/2CcaHesuWR3E33oURWUo2XNHkX71SoCYiyTXebJ3Vu8C?cluster=devnet) |
| 34 | SOL >= $150 at 2026-12-02 16:19 UTC *(test)* | Awaiting result | 0 | $0.00 | 0 | $0.00 | [G4pr…ZDkr](https://explorer.solana.com/address/G4prY8voRcYwLRSEzKP6YGRMM3KJLGjEHh3nXx2dZDkr?cluster=devnet) | [24FM…WrWa](https://explorer.solana.com/address/24FM4DsqdKLCnEHnHSN9x3cXSb9WND39f1PP7aucWrWa?cluster=devnet) |

## Daily

| Day (UTC) | User trades | User volume | Users | Team and test trades | Team and test volume |
|---|---|---|---|---|---|
| 2026-12-02 | 0 | $0.00 | 0 | 50 | $670.55 |
| 2026-12-05 | 3 | $25.39 | 1 | 0 | $0.00 |
| 2026-12-08 | 11 | $245.00 | 11 | 5 | $85.00 |

## Team and test wallets

Excluded from every headline number above; their activity is the right-hand column.

- [`3CJK57q5aaMMMM22WQ4M1ViCxxKJNG1UmHT58QqeyH1x`](https://explorer.solana.com/address/3CJK57q5aaMMMM22WQ4M1ViCxxKJNG1UmHT58QqeyH1x?cluster=devnet)
- [`BSymTZ3mLifxvjXxCgZiZqQggcivsotvYo3ZMkKA57tr`](https://explorer.solana.com/address/BSymTZ3mLifxvjXxCgZiZqQggcivsotvYo3ZMkKA57tr?cluster=devnet)
- [`ontTHudTVqkCy5t1NbkgBTr5agMAne8P9CEVhz5FtHL`](https://explorer.solana.com/address/ontTHudTVqkCy5t1NbkgBTr5agMAne8P9CEVhz5FtHL?cluster=devnet)
- [`8JA1zRdGVW3aNZnEXHShk74HW3Y94kMWkHJ7AHieNrvX`](https://explorer.solana.com/address/8JA1zRdGVW3aNZnEXHShk74HW3Y94kMWkHJ7AHieNrvX?cluster=devnet)
- [`C8buviK54iknUvPRYLgZxKuWwJarjgtcqykFB3Nw7SpW`](https://explorer.solana.com/address/C8buviK54iknUvPRYLgZxKuWwJarjgtcqykFB3Nw7SpW?cluster=devnet)
- [`7EA7R23HiDX91NYtLRVLi6bjQDMSPY3TZQkSHFW1LyPc`](https://explorer.solana.com/address/7EA7R23HiDX91NYtLRVLi6bjQDMSPY3TZQkSHFW1LyPc?cluster=devnet)
- [`GHycPuZYn6JvJhFbUjvMquMFRPQoBS5q6jHjYX4WxF67`](https://explorer.solana.com/address/GHycPuZYn6JvJhFbUjvMquMFRPQoBS5q6jHjYX4WxF67?cluster=devnet)
- [`BKq6SgsfnqVhRBgryEcFWVMiofmmoXFHspG3Cm1FirVt`](https://explorer.solana.com/address/BKq6SgsfnqVhRBgryEcFWVMiofmmoXFHspG3Cm1FirVt?cluster=devnet)
- [`5xqiU3pX5gdQVCzjgejfsPVCTZCARZVZwenkZTKV7RMN`](https://explorer.solana.com/address/5xqiU3pX5gdQVCzjgejfsPVCTZCARZVZwenkZTKV7RMN?cluster=devnet)
- [`8qxYqbDMGgNPj5z1M4bLrMnr68oKiKPVvU46C3wBQSCs`](https://explorer.solana.com/address/8qxYqbDMGgNPj5z1M4bLrMnr68oKiKPVvU46C3wBQSCs?cluster=devnet)
- [`CHhy19TJN9vBN5LKASpKziNJxdhPHM11ZGAWX1V5QMmh`](https://explorer.solana.com/address/CHhy19TJN9vBN5LKASpKziNJxdhPHM11ZGAWX1V5QMmh?cluster=devnet)
- [`3M3uCVHe2WSqjD3974BAY3Lz51QfRSkSdmLPR7VuduEL`](https://explorer.solana.com/address/3M3uCVHe2WSqjD3974BAY3Lz51QfRSkSdmLPR7VuduEL?cluster=devnet)
- [`J492mCnzZ1jPeNzf5M1sM7fnEzkwo12fUvMhZZq2TpQG`](https://explorer.solana.com/address/J492mCnzZ1jPeNzf5M1sM7fnEzkwo12fUvMhZZq2TpQG?cluster=devnet)
- [`BBYg2JiMjCh1RvDPCpajK8tfM5KNZtVBfxhjeAjkEh3y`](https://explorer.solana.com/address/BBYg2JiMjCh1RvDPCpajK8tfM5KNZtVBfxhjeAjkEh3y?cluster=devnet)
- [`H1DzWkABuHWZxhUoc7j6adK5msUGyKpsoTQU5GMUER51`](https://explorer.solana.com/address/H1DzWkABuHWZxhUoc7j6adK5msUGyKpsoTQU5GMUER51?cluster=devnet)
- [`GChvhAuXqPeoywBKxjzTFsUWfpLBL2b996fWT8AUgcdo`](https://explorer.solana.com/address/GChvhAuXqPeoywBKxjzTFsUWfpLBL2b996fWT8AUgcdo?cluster=devnet)
- [`6TkzvuCWiZjAcX1tg68zEEj5PzRM5FWXyQVcP36KNE3Y`](https://explorer.solana.com/address/6TkzvuCWiZjAcX1tg68zEEj5PzRM5FWXyQVcP36KNE3Y?cluster=devnet)

## Method

1. `getProgramAccounts` on the Mark program returns every `Call`; each names its pm-AMM `Market`.
2. `getSignaturesForAddress` on every market returns every transaction that touched it; failed ones are skipped.
3. Each pm-AMM `swap` instruction (top level or CPI) is decoded from its data. Volume is the gross USDC leg: `amount_in` for buys, the drop in the market vault for sells. YES↔NO conversions are trades with no USDC leg.
4. Fees apply the pm-AMM rule `floor(volume × 200 / 10000)`, then the on-chain splits: half (rounded down) to the Predict DAO, the rest to the call's authority PDA, of which `claim_call_fees` pays 20% (rounded down) to the treasury and the rest to the caller.
5. Unique wallets are the fee payers of those transactions plus every caller. A swap belongs to the team bucket when its fee payer is on the team list.

Cross-check: unclaimed fee balances of every call authority PDA plus claimed amounts (treasury balance ÷ 0.2) equal the computed creator half.
