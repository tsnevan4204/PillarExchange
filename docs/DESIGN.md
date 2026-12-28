# Pillar MVP: system design

Target: Avalanche Fuji testnet (C-Chain, chain ID 43113), with mock USDC, mock bond tokens and simulated prices.
Everything else (index maths, CDS maths, margin, funding, liquidation, credit events) is real working logic.

## 1. What the MVP must demonstrate

1. A Pillar feed is live onchain and any contract can read it through the standard Chainlink interface.
2. A user buys an issuer basket (for example "AAPL Debt") with mock USDC and receives a token backed by mock bonds.
3. The user hedges it with a CDS perp. When the spread widens, the basket loses and the perp gains.
4. Another user sells protection and earns a third of the premium; the pool earns the rest. Buyers and sellers net; the LP pool covers only the remainder.
5. An issuer defaults: the market halts, settles at the recovery value, and protection buyers are paid.

Out of scope: real custody, MarketAxess/Tradeweb routing, prime brokerage, basket (multi-issuer) CDS, a limit order
book, mainnet.

## 2. What we reuse

| Source | Licence | Decision |
|---|---|---|
| **`tsnevan4204/bonds`**, branch `claude/magical-mayer-osj7pg` (not on `main`) | ours | **Use.** Issuer index, 5-year CDS maths and the product UI already exist for 10 issuers. All 30 tests pass. |
| **MUX protocol** | GPL-2.0-or-later | **Fork as the perp engine.** Small, LP pool as counterparty, keeper-filled orders, reads a Chainlink-style 8-decimal feed, already has a base funding rate. |
| **Backed token** | MIT | **Use** for mock bonds and basket tokens. **Adapt** `BackedOracle` as the feed contract. |
| **Perennial v2** | Apache-2.0, except `Market.sol` and `MarketFactory.sol` (BUSL-1.1) | **Borrow ideas only:** makers absorb net skew, skew-driven funding. |
| **GMX Synthetics** | BUSL-1.1 until 31 Aug 2026, GPL-2.0-or-later since | **Reference** for Avalanche configuration and keeper patterns. Fallback engine. |
| **ERC-3643 (T-REX)** | GPL-3.0 | **Later**, for real securities with KYC. Not needed for mocks. |

### Why MUX and not Perennial

Perennial's mechanics are the closest match to the product, but the two contracts we could not do without are the two
under BUSL. Its README says they were chosen "so as not to permit a full protocol redeployment", and the repository
states no change date. It could be used for a testnet demo, but going live would need a licence from them or a rewrite.
MUX can go to mainnet, provided we keep our modified contracts open source.

GMX is now legally usable too, and more proven, but it is about 295 Solidity files and we would have to change its
3,375-line `MarketUtils.sol` to add a CDS premium. MUX's trading core is about 2,500 lines.

### What we checked by running it

- MUX's published HEAD does **not** compile: `OrderBook.sol` fails with "stack too deep". Removing a duplicated two-line
  check in `_fillLiquidityOrder` fixes it. After that, all **89** of its tests pass.
- `OrderBook` is 24,084 bytes against the 24,576-byte contract limit, so features we don't need must come out before
  anything goes in.
- Perennial, GMX, Backed and ERC-3643 were read, not run.
- MUX has one audit in its repo (CertiK, June 2022). Our changes are not covered by it.

## 3. Architecture

```mermaid
flowchart LR
  subgraph Offchain
    SIM[Simulated bond trades] --> PIPE[Index and CDS pipeline<br/>from the bonds repo]
    FRED[Treasury curve, FRED] --> PIPE
    PIPE --> PUB[Publisher]
    KEEP[Keeper: fills,<br/>liquidations, payouts]
  end
  subgraph Avalanche C-Chain
    PUB --> FEED[Pillar feeds]
    FEED --> VAULT[Basket vault]
    FEED --> PERP[CDS perp engine]
    LP[LP pool, PLP token] <--> PERP
    VAULT --> BOND[Mock bond tokens]
    KEEP --> PERP
    KEEP --> VAULT
  end
  UI[Web app] --> VAULT
  UI --> PERP
  UI --> LP
  EXT[Other venues] --> FEED
```

### 3.1 Feeds (product 1)

One contract per series, exposing Chainlink's `latestRoundData()`, plus a registry that looks them up by name.

| Series | Meaning | Used by |
|---|---|---|
| `PILLAR.<T>.PRICE` | Issuer basket, total return, base 100 | Basket vault |
| `PILLAR.<T>.YIELD`, `.DURATION` | Basket analytics | UI, hedge sizing |
| `CDS.<T>.5Y.SPREAD` | 5-year par spread, bp | Premium, UI |
| `CDS.<T>.5Y.MARK` | Protection price in points (3.3) | Perp engine |

Each update also carries `status` (OK, STALE, HALTED), the number of bonds that traded, and the methodology version.

Changes from `BackedOracle`:

- It silently **clamps** any move over 10%. That would hide exactly the event a credit feed exists to report. Ours
  rejects the update and requires a second key to confirm a large move.
- Minimum interval becomes configurable (it is fixed at one hour).

### 3.2 Issuer basket (product 2)

The methodology you said was still open is already implemented in `bonds/bondfeed/feeds/issuers.py`. We adopt it as v1:

| Question | v1 rule |
|---|---|
| Eligible bonds | Fixed-coupon senior, no convertibles, at least $250M, at least 1 year to maturity, traded in the last month |
| Weights | Market value, reset monthly |
| Maturities | A bond leaves at the first rebalance with under 1 year left |
| New issues | Join at the next monthly rebalance |
| Coupons, accrued interest | Full (dirty) prices; coupons held as cash and reinvested at month end |
| Bonds that didn't trade | Last spread, moved by the issuer's other bonds |

`BasketVault` takes mock USDC, buys mock bond tokens in index weights through a `MockBondVenue` (the stand-in for the
MarketAxess/Tradeweb router) and issues a basket token. Reserves are readable onchain. Bonds and baskets use the Backed
token; its `SanctionsList` hook lets us plug in an allowlist later without changing the token.

### 3.3 CDS perp (product 3)

**Contract.** One unit is $100 of protection.

```
mark = 100 + (spread - 1%) x risky annuity     (spread as a decimal, mark in points)
```

The buyer gains when the mark rises. The annuity comes from the existing CDS maths: 4.33 at 100bp, 3.86 at 400bp.

On $10,000, a 100bp widening pays about **$420-430**, not $500, because risky annuity is below bond duration. To offset a
basket with 5 years of spread duration the user needs about **1.16x** its value in protection. The UI should size this
hedge automatically.

**The 1% reference coupon must stay fixed per market.** The pipeline currently switches it from 1% to 5% when an issuer
is downgraded to high yield. That is right for quoting, but it would jump the mark by about 16 points with no change in
spread and liquidate people.

**Premium.** Buyers pay the current 5-year spread, accrued continuously, plus a skew adjustment:

```
rate      = max(0, spread + k x (longs - shorts) / cap)
longs pay   rate x longs
shorts get  rate x shorts / 3
LP pool     the difference                (it pays when shorts are more than three times longs)
```

**Why sellers get a third.** In a default the mark jumps about 60 points. A seller loses only their margin, 20 at 5x, and the
pool pays the other 40. So the seller is paid for 20 of the 60 and the pool for 40. The share is a setting of each market
(`shortPremiumShare`), to be changed with the margin rates. Each side has its own running index, so a new share never
changes premium already earned. The share is exact for a mark near 100 and 40% recovery. For riskier companies, whose mark is
already higher, a seller's margin covers more than a third, so the pool is paid more than its part.

These sum to zero, so no one is paid from nowhere. The base has to be the running **spread**, not the fixed coupon that
`FEEDS.md` suggests for the index product: the mark never rolls toward maturity, so charging only the coupon would
overcharge buyers of safe names and undercharge buyers of risky ones.

**Execution at the next price.** Bond feeds are slow, so filling at the last price would let anyone who has read the news
trade against LPs at a stale level. Orders fill only against a price published *after* the order was placed, and
exactly at the feed price, so the keeper has no pricing discretion. Baskets work the same way.

**Default.** This is the largest design risk. At 40% recovery the mark jumps to 160 points. A seller at 5x has posted 20,
so the other 40 falls on the LP pool, and the pool also owes on its own net position. Rather than cap the payout, we cap
exposure. For each issuer:

```
gap  = 160 - mark                                      the jump the pool plans for
loss = max(long units x gap,  short units x (gap - 15% of mark))   <= 20% of LP pool value
```

An earlier draft netted longs against shorts, `45 x shorts + 60 x max(0, longs - shorts)`. That fails when sellers close
after buyers open: nothing stops them leaving, and the possible loss can reach 1.3 to 1.6 times the limit. Taking the
larger side keeps the bound true whoever leaves. The cost is about a third less capacity when the two sides are balanced.

The bound assumes 40% recovery and the mark at the time of the check. A lower recovery costs more, and a fall in the pool's
value or in the mark can push an existing exposure over 20%; new risk is then refused, but nothing is force-closed.

With a $1M pool, one issuer can take about $330k of bought protection. This is capital-hungry and means small markets, but
the payout is real.

A default runs in two steps. The maintainer **halts** the market: no trades, liquidations or premium, and no pool deposits
or withdrawals in any market. The owner then **settles** it at a recovery value, or **resumes** it after a false alarm.
Anyone can trigger each payout. Pool withdrawals stay blocked until every position is paid. If losses ever exceed the pool,
winners can't be paid until the owner adds money with `addFunds`.

| Starting risk parameter | Buyer | Seller |
|---|---|---|
| Initial margin (max leverage) | 10% (10x) | 20% (5x) |
| Maintenance margin | 5% | 15% |

The app offers less than the contracts allow, 8x and 4x, so a price move before the fill doesn't cause a rejection.

**Changes to MUX** (all done; see `NOTICE.md` for the diff):

1. Remove what we don't use: cross-chain rebalancing, muxToken debt, native-token wrapping, referrals.
2. Replace pay-the-pool funding with the premium above. In MUX, shorts also *pay*; ours must receive.
3. Separate margin rates for buyers and sellers.
4. Next-price execution, and a staleness check: MUX reads `latestAnswer()` without checking its age.
5. LP token price computed onchain. MUX trusts a number from its keeper.
6. Credit events: halt, final settlement price, close-only.
7. The exposure cap.

### 3.4 Web app

Static files and `ethers`, no build step and no server. Every number except the pre-launch price history is read from the
contracts, in one call, so all of a screen comes from the same block.

The rule for every screen: show what a trader needs to decide, put the rest one click away, and use words only where a
number, a shape or a label can't do the job.

| Page | At a glance | One click away |
|---|---|---|
| Markets | Each company's risk (one to three bars), bond yield and credit spread | Its bonds or its protection |
| Bonds | Price, yield, chart, a buy box | Single bonds, what backs the token |
| Protection | Credit spread, chart, a buy or sell box: what you put in, pay or earn a day, and gain or lose in a default; your positions | Leverage and limit price, profit and loss at each spread, market depth, managing a position, history |
| Portfolio | Total, holdings, positions, and what a 1 point wider spread would do | Managing a position, history |
| Pool | Its size, your deposit, a deposit box | What each company's default could cost |
| Price feeds (footer) | Every onchain price | Its history and address |
| Owner (`#/owner`, not linked) | Accept ownership; halt, settle or resume a market; allow a publisher or keeper | |

Credit spreads are shown in percent, not basis points, except on the feeds pages. A level that would liquidate a position
is always shown in the order box, never hidden behind a click. The approach follows
[progressive disclosure](https://www.nngroup.com/articles/progressive-disclosure/), with two levels at most.

There is no order book: the pool takes the other side at the published price. Take profit and stop loss are two closing
orders for the position, and the contracts cancel one when the other fills. A next-price order expires after 4 days, long
enough for a weekend without prices. Public Fuji nodes limit event searches, so the deployment file can name a second node
(`logsRpc`) that is used only for those.

### 3.5 Attacks tested

`test/pillar/Attacks.test.ts` tries to cheat the exchange, and `Fleet.test.ts` compares 16 wallets trading at random with a
separate model of what each should own. They found three faults, now fixed:

| Fault | Fix |
|---|---|
| Place an order without enough margin, wait for a price worth having, then add the margin and fill at it | Adding margin makes that account's waiting orders wait for a newer price |
| A stop loss larger than the position, after a partial close, could never fill | It closes what is left |
| A sole depositor could lock the pool by sending their pool tokens to it | The first deposit locks one pool token for good |

A fourth was in the design. A seller owes only their margin, so someone who both bought and sold the same protection paid no net
premium, but in a default gained about $40 per $100 from the pool. They still would, but now pay the pool two thirds of the
premium while they wait. At a 5% spread that is $3.33 a year per $100, the same as the expected gain. The 20% limit still caps
what one default can cost.

One weakness remains, and needs a decision before real money:

- **Single bonds trade at the last price** against a test dealer, so anyone who knows the next price can profit from it. Real
  venues would quote instead.

## 4. Data and legal constraints

**The existing feed history cannot go onchain.** It is built from TRACE via WRDS, which is academic-only with no
redistribution; your own README says so. Publishing it to a public chain is redistribution. This is separate from the
CUSIP licence.

- **MVP:** simulated trades run through the *real* pipeline, on the real public Treasury curve, labelled "simulated" in
  the UI. No CUSIPs; we use our own bond IDs.
- **Selling feeds:** needs TRACE under a FINRA agreement. Search excerpts of FINRA's derived-data page suggest fees apply
  to real-time values representing an *individual* security, which may leave a daily issuer index outside. We could not
  open the page to confirm. **Ask FINRA in writing; this decides whether the feed business works.**
- **Before mainnet:** a single-company CDS perp is probably a security-based swap in the US, which cannot simply be
  offered to retail. A broad basket may be treated differently. Needs a lawyer; it does not block a testnet with no real
  money.

## 5. Trust assumptions in the MVP

One publisher key, one keeper key and one owner. A bad publisher can move prices, within a limit per print that a second
key must lift. The keeper never supplies a price, but it chooses when to fill, so it can delay an order or pick between two
valid prints. A dead keeper stops fills and liquidations. The owner can upgrade the perp contracts and tokens, and decides
recovery in a default. Fine for a testnet; mainnet needs several publishers, a timelock and an audit.
