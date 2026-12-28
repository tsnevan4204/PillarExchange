# Pillar

Corporate bond baskets, credit protection (CDS) perps, and the price feeds behind them, on Avalanche.

Status: working MVP, deployed on the Avalanche Fuji testnet. Bonds, dollars and prices are simulated. Not audited. Why it is built this way: [docs/DESIGN.md](docs/DESIGN.md). What is next: [docs/PLAN.md](docs/PLAN.md).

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

1. Press **Get $100,000 test money**, choose Oracle's **Bonds**, and buy. The order fills at the next price.
2. Press **Protect** next to what you hold: the app sizes the hedge. When the spread jumps, the bonds lose and the hedge gains.
3. **Sell protection** instead, and earn the premium. Leverage and limit orders are under the line that reads "2x · Next price".
4. **Manage** a position: close part of it, change its margin, or set a take profit and stop loss.
5. **Pool**: deposit USDC to back the trades that buyers and sellers don't match.
6. **Portfolio** shows what a wider spread would cost you after your hedges. **Price feeds**, at the foot of every page, lists every onchain price.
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
| `npm run check:fuji` | The Fuji deployment, with 12 throwaway wallets sending real transactions at once |
| `npm run e2e:fuji` | The app in a real browser, against Fuji |
| `npm run rehearse` | The Fuji deployment, on a private copy of Fuji. Run `npm run keys` first |

The two live tests need the publisher and keeper running, and a little test AVAX left in the deployer.

## Use it on Fuji

| Contract | Address |
|---|---|
| Liquidity pool | [`0x01E1fD9C53f3fe17190355D7f165982902e0684c`](https://testnet.snowtrace.io/address/0x01E1fD9C53f3fe17190355D7f165982902e0684c) |
| Order book | [`0xb5AdC41aFEC52Dd8F45C0791Ded721E0D9F3dc0F`](https://testnet.snowtrace.io/address/0xb5AdC41aFEC52Dd8F45C0791Ded721E0D9F3dc0F) |
| Feed registry | [`0x5B68fd32bdEC8185664c75959803b6f58a8734AF`](https://testnet.snowtrace.io/address/0x5B68fd32bdEC8185664c75959803b6f58a8734AF) |
| Test USDC | [`0xA467489d8F4cBC7A028C8d278B031e71Dbad05f3`](https://testnet.snowtrace.io/address/0xA467489d8F4cBC7A028C8d278B031e71Dbad05f3) |

Every other address is in `app/public/deployment.json`, and each feed's is on the app's Price feeds page. Serve `app/public` from
any static server and connect a wallet that holds some test AVAX:

```bash
npx http-server app/public -p 5173
```

Prices move and orders fill only while the publisher and keeper are running.

### Run the publisher and keeper

On an always-on machine with this repository installed, make keys and note the two addresses it prints:

```bash
npm run keys
```

Send each a little test AVAX (0.05 is plenty). In the app, at `#/owner`, the owner allows the publisher address and the keeper
address. Then leave this running:

```bash
npm run services
```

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
