# Third-party code

| Path | Origin | Licence | Baseline |
|---|---|---|---|
| `contracts/mux`, `test/mux` | [mux-world/mux-protocol](https://github.com/mux-world/mux-protocol) `0f70a70b` | GPL-2.0-or-later ([text](licenses/MUX-GPL-2.0.txt)) | imported unmodified in this repo's "Import MUX and Backed" commit, except one duplicated check removed from `OrderBook._fillLiquidityOrder` so that it compiles |
| `contracts/backed`, `test/backed` | [backed-fi/backed-token-contract](https://github.com/backed-fi/backed-token-contract) `35859e8c` | MIT ([text](licenses/Backed-MIT.txt)) | unmodified subset |
| `app/public/vendor/ethers.umd.min.js` | [ethers](https://github.com/ethers-io/ethers.js) 5.7 | MIT | unmodified |
| `app/public/fonts` | [Inter](https://github.com/rsms/inter), [Newsreader](https://github.com/productiontype/Newsreader) | OFL 1.1 (texts alongside) | unmodified |

The MUX code was then changed for credit-protection perps. To see every change:

```bash
git diff 691beb1 -- contracts/mux
```

- Removed: liquidity rebalancing, debt tokens, borrowing, native-token wrapping, referrals, callbacks, broker gas rebates,
  multi-asset collateral, the two-hop proxy, governance and the reader.
- Added (`core/Market.sol` and edits in `core/`): prices read from Pillar feeds instead of supplied by the broker,
  next-price fills, one premium index shared by both sides, separate buyer and seller margins, an LP price computed
  onchain, exposure limits, and credit events.
- Tests for removed parts went with them. Upstream trading scenarios were rewritten in `test/pillar/Perps.test.ts`.

Because of the MUX licence, the perp engine and anything derived from it is GPL-2.0-or-later.
