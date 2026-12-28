# Pillar MVP: implementation plan

| # | Phase | Status |
|---|---|---|
| 1 | Foundations: MUX and Backed imported with licences, CI | Done |
| 2 | Feeds: contracts, pipeline, trade simulator, publisher | Done |
| 3 | Baskets: mock USDC and bonds, venue, vault, next-price queue | Done |
| 4 | CDS perp: the MUX changes in the design | Done |
| 5 | Keeper and app | Done |
| 6 | Fuji | Deployed, source published for all 17 contracts, tested live (below). Not hosted yet |

Start with three issuers: Apple (safe), Oracle (middle), CoreWeave (risky). The pipeline already supports ten.

## Tests that matter most (phase 4)

- Premium paid by longs = premium received by shorts (a third of the rate) + LP pool, for any mix of positions.
- Money in = money out across random sequences of trades, liquidations and LP moves.
- Onchain mark matches the Python CDS maths.
- A 100bp widening on $10,000 pays $420-430.
- Default at 40% recovery: buyers are paid in full and the pool loses no more than its cap.
- A downgrade across the investment-grade line does not move the mark.
- An order cannot fill at a price published before it was placed, or at a stale one.

## Tested on Fuji

- `npm run check:fuji`: 10 scenarios with 12 wallets sending transactions at the same time. Deposits and withdrawals, bond and
  basket tokens changing hands, long and short trades, limits, take profit, both sides at once, and 17 calls that must be
  refused. Every fill was exactly the next published price, and the pool's cash matched what everyone is owed.
- `npm run e2e:fuji`: people in a real browser deposit, buy bonds, hedge them, sell protection with a stop loss, then sell
  everything.

Problems only live use showed, all fixed: event searches limited to 100 blocks, servers that lag behind each other, gas
estimates overtaken by other people's orders, orders filled too quickly to be announced, and tips far above the going rate.

## Decisions for the team

Defaults are what will be built unless you say otherwise.

| Decision | Default | Alternative |
|---|---|---|
| Perp engine | MUX fork, open source | Perennial: closer fit, but can't launch without their licence |
| Default payout | Full, with small position limits | Capped payout: bigger markets, weaker protection |
| Seller leverage | 5x | Higher: more yield for sellers, more default risk for LPs |
| Seller premium | Decided: sellers get a third and the pool the rest, because the pool pays about two thirds of a default. See [the design](DESIGN.md#35-attacks-tested) | Sellers get more: attracts more sellers, but someone on both sides gains from a default |
| Demo data | Simulated | None until TRACE is licensed |

## What is needed from you

| Need | For | Notes |
|---|---|---|
| Accept ownership | Control of the contracts | Connect the owner wallet at `#/owner` and press **Accept ownership**. Two transactions |
| Hosting for `app/public` | A public link | On GitHub: Settings, Pages, Source "GitHub Actions". Any static host works |
| Somewhere to run the publisher and keeper | Prices and fills | Any small always-on machine. The keys in use now exist only on the machine that deployed, so it needs new ones, which the owner approves |
| An answer from FINRA on derived index data | Selling feeds | Start now; likely the slowest item |

Not needed: Alchemy/Infura keys, real AVAX, real USDC, or a data vendor key.

## Left out of the MVP

- Single bonds trade against a test dealer at the last price, not the next one.
- One keeper and one publisher; no timelock, no audit.
- If one bond is halted, its whole basket pauses.
- Bonds, dollars, trades and credit spreads are simulated. Only the Treasury curve is real.
