# Third-party code

| Path | Origin | Licence | Baseline |
|---|---|---|---|
| `contracts/mux`, `test/mux` | [mux-world/mux-protocol](https://github.com/mux-world/mux-protocol) `0f70a70b` | GPL-2.0-or-later ([text](licenses/MUX-GPL-2.0.txt)) | imported unmodified in this repo's "Import MUX and Backed" commit, except one duplicated check removed from `OrderBook._fillLiquidityOrder` so that it compiles |
| `contracts/backed`, `test/backed` | [backed-fi/backed-token-contract](https://github.com/backed-fi/backed-token-contract) `35859e8c` | MIT ([text](licenses/Backed-MIT.txt)) | unmodified subset |

Later commits modify the MUX code for credit-protection perps. To see every change, diff against the import commit.
Because of the MUX licence, the perp engine and anything derived from it is GPL-2.0-or-later.
