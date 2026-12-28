# Pillar

Corporate bond baskets, credit protection (CDS) perps, and the price feeds behind them, on Avalanche.

Status: working MVP on a local chain, ready to deploy to the Fuji testnet. Bonds, dollars and prices are simulated. Not
audited. Why it is built this way: [docs/DESIGN.md](docs/DESIGN.md). What is next: [docs/PLAN.md](docs/PLAN.md).

## Run it

Needs Node 22.

```bash
npm ci --legacy-peer-deps
```

```bash
npm run demo
```

Open http://localhost:5173 and press **Use test account**. A new price arrives every 20 seconds. At print 6, about two
minutes in, Oracle's credit spread widens by 100bp.

1. **Bonds**: get test USDC, then buy Oracle bonds. The order fills at the next price.
2. **Hedge with protection**: the app sizes the trade for you. When the spread jumps, the bonds lose and the hedge gains.
3. **Trade**: sell protection instead, and earn the premium.
4. **Manage** a position: close part of it, change its margin, or set a take profit and stop loss.
5. **Pool**: deposit USDC to back the trades that buyers and sellers don't match.
6. **Portfolio** shows what a wider spread would cost you after your hedges, and **Feeds** lists every onchain price.
7. **Default**: act one out from another terminal, with `halt` first and then `settle` (40% recovery).

```bash
curl -X POST localhost:5173/demo/ORCL/halt
```

```bash
curl -X POST localhost:5173/demo/ORCL/settle
```

## Test it

| Command | What it covers |
|---|---|
| `npx hardhat test` | Contracts, publisher and keeper |
| `npm run e2e` | The app in a real browser. Needs the `playwright` package |
| `cd pipeline && python -m pytest` | Index and CDS maths, simulator |
| `npm run rehearse` | The Fuji deployment, on a private copy of Fuji. Run `npm run keys` first |

## Deploy to Fuji

`npm run keys` makes throwaway keys in `.local/` (never committed) and prints their addresses. Send test AVAX to the
deployer, then:

```bash
npm run deploy:fuji -- 0xOWNER_ADDRESS
```

This writes `app/public/deployment.json`, splits the remaining AVAX between publisher and keeper, and hands every right to
the owner. The owner then opens the app at `#/owner` and accepts. Run the publisher and keeper with `npm run services`,
publish the source with `npm run verify:fuji`, and host `app/public` on any static host.

## Layout

| Path | Contents |
|---|---|
| `contracts/feeds` | Chainlink-compatible feeds and their registry |
| `contracts/baskets` | Basket vault, bond venue interface |
| `contracts/mux` | Perp engine, a modified fork of MUX (GPL-2.0-or-later) |
| `contracts/backed` | Token used for bonds and baskets (Backed, MIT) |
| `contracts/mocks` | Test dollar and bond venue |
| `pipeline` | Python: bond maths, issuer index, CDS spreads, simulator |
| `services` | Publisher and keeper |
| `app/public` | The web app: static files, no build step |

The pillar mark in `app/public/logo.svg` is a reconstruction from the written brand rules, not the approved original.
Third-party code and licences: [NOTICE.md](NOTICE.md).
