# Pillar MVP: implementation plan

| # | Phase | Status |
|---|---|---|
| 1 | Foundations: MUX and Backed imported with licences, CI | Done |
| 2 | Feeds: contracts, pipeline, trade simulator, publisher | Done |
| 3 | Baskets: mock USDC and bonds, venue, vault, next-price queue | Done |
| 4 | CDS perp: the MUX changes in the design | Done |
| 5 | Keeper and app | Done. All five demo steps work in a browser on a local chain |
| 6 | Fuji | Rehearsed on a private copy of Fuji. The real deployment waits for the two items below |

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
| A wallet **address** to own the contracts | Deploying | Address only. Never send a private key or seed phrase |
| 0.5 test AVAX sent to the deployer address | Deploying | Free from the Fuji faucet. Gas is nearly free there now; this leaves a margin |
| Somewhere to run the publisher and keeper | After deploying | Any small always-on machine |
| Access to `api.routescan.io` | Showing source on Snowtrace | Only blocked in the cloud session; works from an ordinary computer |
| An answer from FINRA on derived index data | Selling feeds | Start now; likely the slowest item |

Not needed: Alchemy/Infura keys, real AVAX, real USDC, or a data vendor key.

## Left out of the MVP

- Take-profit and stop-loss orders work in the contracts but aren't in the app.
- One keeper and one publisher; no timelock, no audit.
- Bonds, dollars, trades and credit spreads are simulated. Only the Treasury curve is real.
