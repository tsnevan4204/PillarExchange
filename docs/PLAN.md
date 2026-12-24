# Pillar MVP: implementation plan

Each phase ends with something that runs. Phases 1 to 5 need nothing from the team.

| # | Phase | Work | Done when |
|---|---|---|---|
| 1 | Foundations | Hardhat project; import MUX core and Backed contracts with licences and attribution; compile fix; CI | The kept upstream tests pass in this repo |
| 2 | Feeds | Feed contract and registry; import the pipeline from `bonds`; trade simulator; publisher | Simulated trades become onchain prices that a separate contract reads |
| 3 | Baskets | Mock USDC and faucet, mock bonds, venue, vault, next-price queue | Buy and redeem round-trips; reserves match supply |
| 4 | CDS perp | The seven MUX changes in the design, one at a time, each with tests | See test list below |
| 5 | Keeper and app | Keeper bot; UI port; LP and hedge screens | All five demo steps work on a local chain in the browser |
| 6 | Fuji | Deploy, verify source, run publisher and keeper | All five demo steps work on Fuji |

Start with three issuers: Apple (safe), Oracle (middle), CoreWeave (risky). The pipeline already supports ten.

## Tests that matter most (phase 4)

- Premium paid by longs = premium received by shorts + LP pool, for any mix of positions.
- Money in = money out across random sequences of trades, liquidations and LP moves.
- Onchain mark matches the Python CDS maths.
- A 100bp widening on $10,000 pays $420-430.
- Default at 40% recovery: buyers are paid in full and the pool loses no more than its cap.
- A downgrade across the investment-grade line does not move the mark.
- An order cannot fill at a price published before it was placed, or at a stale one.

## Decisions for the team

Defaults are what will be built unless you say otherwise.

| Decision | Default | Alternative |
|---|---|---|
| Perp engine | MUX fork, open source | Perennial: closer fit, but can't launch without their licence |
| Default payout | Full, with small position limits | Capped payout: bigger markets, weaker protection |
| Seller leverage | 5x | Higher: more yield for sellers, more default risk for LPs |
| Demo data | Simulated | None until TRACE is licensed |

## What is needed from you

| Need | For | Notes |
|---|---|---|
| Approve network access to the Avalanche RPC hosts | Phase 6 | A prompt in the session |
| A wallet **address** to own the contracts | Phase 6 | Address only. Never send a private key or seed phrase |
| About 2 test AVAX from the Fuji faucet, sent to a deployer address we generate | Phase 6 | Free. The deployer is throwaway and hands ownership to your address |
| Somewhere to run the publisher and keeper | After phase 6 | Any small server; this session's machine is temporary |
| Snowtrace API key | Phase 6 | Only if verification asks for one |
| An answer from FINRA on derived index data | Selling feeds | Start now; likely the slowest item |

Not needed: Alchemy/Infura keys (public RPC is enough), real AVAX, real USDC, or a data vendor key.
