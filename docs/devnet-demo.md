# Mark on Solana devnet: live demo

Run: 2026-12-02T14:08:01.098Z against https://api.devnet.solana.com with `scripts/devnet-demo.ts`.

## Deploy

Program deployed to devnet in [38hBjAZaMbthMu3r…](https://explorer.solana.com/tx/38hBjAZaMbthMu3rG54oT7G8dmHAqKdmHVwqp1xQqtTjFK8Tq1fxqnnGXJj58fkMwTjRp34QTLw2zo6K1gTvZyJ2?cluster=devnet).

## Accounts

- Mark program: [`5JWBKkb4MbkF1TQSMrDWHM5qmUwCT1oZkoFCq2wBfrVt`](https://explorer.solana.com/address/5JWBKkb4MbkF1TQSMrDWHM5qmUwCT1oZkoFCq2wBfrVt?cluster=devnet) (built with `scripts/build.sh --devnet`, collateral = devnet mUSDC `3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ`)
- pm-AMM program: [`GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`](https://explorer.solana.com/address/GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y?cluster=devnet)
- Caller / LP: `3CJK57q5aaMMMM22WQ4M1ViCxxKJNG1UmHT58QqeyH1x`; judge: `BSymTZ3mLifxvjXxCgZiZqQggcivsotvYo3ZMkKA57tr`; trader A (YES): `8JA1zRdGVW3aNZnEXHShk74HW3Y94kMWkHJ7AHieNrvX`; trader B (NO): `ontTHudTVqkCy5t1NbkgBTr5agMAne8P9CEVhz5FtHL`
- Judge call: market id 117717082209484948, Call [`7U5YYtTv4q33r7g3XJWTme7DvvheZ2y5tR3mtufXnoGx`](https://explorer.solana.com/address/7U5YYtTv4q33r7g3XJWTme7DvvheZ2y5tR3mtufXnoGx?cluster=devnet), pm-AMM market [`129PAWGJEfcEZLkejBRXvi9CnKKAtY5z4chgvovf55wf`](https://explorer.solana.com/address/129PAWGJEfcEZLkejBRXvi9CnKKAtY5z4chgvovf55wf?cluster=devnet)
- Price call: market id 117717082308909016, SOL/USD >= $72.4 at 2026-12-02T14:07:47.000Z, Call [`9pYKKBgt7cky1FnZXoCw3459REyf6F43vRhtjvnKR6BV`](https://explorer.solana.com/address/9pYKKBgt7cky1FnZXoCw3459REyf6F43vRhtjvnKR6BV?cluster=devnet), oracle `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE` (Pyth push feed, shard 0)

## Transactions

| Step | Signature |
| --- | --- |
| fund judge and traders with SOL | [57ue9SquhBzaSgig…](https://explorer.solana.com/tx/57ue9SquhBzaSgigDbsVaWyLoK6ztAaBbDFwaLAa4LitHrtBfkv2sYxK8swr2AEXCv5gUmGukTd7bFjrG2gNgq4R?cluster=devnet) |
| launch judge call | [5jTGgMyeAwtnjaAi…](https://explorer.solana.com/tx/5jTGgMyeAwtnjaAiwTVHwpbBUJgDpvEYzUDj9z9ZJTZYPCoRRVMWkMiwKEPdfKNBkUr5Tnm8nMJs7Bn45L7JA6Fj?cluster=devnet) |
| launch price call #1 (SOL/USD >= $72.4) | [46KuaEJWJJuFSXYB…](https://explorer.solana.com/tx/46KuaEJWJJuFSXYB3ar1ywh5AqP4rpkmwRCsaZMUcaQyei46As1ayEKkCwvdHrVJKVBLukGn5w6vZR8scCdu7728?cluster=devnet) |
| deposit 200 mUSDC liquidity (judge call) | [3HSwgepM5A7qHgSa…](https://explorer.solana.com/tx/3HSwgepM5A7qHgSaMJbMF1AaBn64XmYgprd8JMbB8nj24nwsmfdPFX63kTnrZThfH6QxCsj9EPskQwm7rapf5SiV?cluster=devnet) |
| trader A buys YES for 50 mUSDC | [4rsuv2Vid4JPFS4N…](https://explorer.solana.com/tx/4rsuv2Vid4JPFS4NwDxG3mNquoEFMpVCYXyraFM2aZ5QJwktgQEScFehFawefJstNQ4uAnVrf42E7ydUtPw78KBA?cluster=devnet) |
| trader B buys NO for 30 mUSDC | [2AZUvnczFzzPM77h…](https://explorer.solana.com/tx/2AZUvnczFzzPM77hnDMHy3E2SaYnRZmZavqdq7eHWFZgAbSuEZGth4kom8mDokgwCtR5APtHodW2ywPGsCsn48yG?cluster=devnet) |
| deposit 50 mUSDC liquidity (price call) | [3XpMFvHe34uEjvTP…](https://explorer.solana.com/tx/3XpMFvHe34uEjvTPxyQfdrsoKQDFrjemSajjtSip4Hwh88KMV6Dnym2UBDtwrdpw1E3o9jukbox8UK1Yem3G2JSW?cluster=devnet) |
| trader A buys YES for 5 mUSDC (price call) | [5g6L5ajJyQnAHEN7…](https://explorer.solana.com/tx/5g6L5ajJyQnAHEN7bdCm2eGjMyPUBvtutvxZ5YBUTuDF7TfEd23WchRsEmpLnWd8Pu8LWZSCsbZZ11qNHxPZzbpz?cluster=devnet) |
| judge votes YES (settles the pm-AMM market via Mark's PDA) | [L63XmxH58DxwwwT1…](https://explorer.solana.com/tx/L63XmxH58DxwwwT1DzuWAo86WyPWBhu96qasZ1hrPNSnr6Vggrudf4aM4HGjgu7ioised8C9mPeihQENpKSvkf1?cluster=devnet) |
| trader A claims winnings (91.365113 YES -> mUSDC) | [59qJicv9ArHL6BJk…](https://explorer.solana.com/tx/59qJicv9ArHL6BJkqb1qn9NpCRSHVZydoEWrNkJdgPWCxNuMrS39zmJ1yvLWs94KxA8H7dv2s5sovBS3FFTvEcv7?cluster=devnet) |
| caller claims fees (0.8 mUSDC: 80% caller, 20% treasury) | [wjoFmyeuGDBeswMQ…](https://explorer.solana.com/tx/wjoFmyeuGDBeswMQoXANhm8JXBorpziZxL5FWewSCiTLnHn43LXaYuGLHcGCYQeyimxksgN8c7A9VL4sJ3eyKc1?cluster=devnet) |

Judge call resolved YES by the judge's vote (https://explorer.solana.com/tx/L63XmxH58DxwwwT1DzuWAo86WyPWBhu96qasZ1hrPNSnr6Vggrudf4aM4HGjgu7ioised8C9mPeihQENpKSvkf1?cluster=devnet); launch https://explorer.solana.com/tx/5jTGgMyeAwtnjaAiwTVHwpbBUJgDpvEYzUDj9z9ZJTZYPCoRRVMWkMiwKEPdfKNBkUr5Tnm8nMJs7Bn45L7JA6Fj?cluster=devnet.

## Notes

- Price call 117717082308909016 (deadline 1796220467): the first push update after the deadline had publish_time 1796220475, prev_publish_time 1796220474. Mark accepts only the first Pyth update at or after the deadline (prev < end_ts <= publish). The sponsored devnet push feed posts roughly every 30 s and its prev_publish_time is the Pythnet tick 1 s earlier, so it qualifies only if a push lands exactly on end_ts. Settling otherwise needs a Hermes update for end_ts posted through the Pyth receiver; Hermes was not reachable from this machine. The call stays open and resolves to its default (NO) via expire_call after the 7-day grace.
