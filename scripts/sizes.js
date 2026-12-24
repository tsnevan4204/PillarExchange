// Fails if a contract we deploy is over the 24,576-byte limit.
const names = [["mux/core/LiquidityPool"], ["mux/orderbook/OrderBook"], ["baskets/BasketVault"], ["feeds/PillarFeedRegistry"], ["mux/libraries/LibOrderBook"]]
let bad = 0 // process exit code
for (const [p] of names) {
  const n = p.split("/").pop(), a = require(`../artifacts/contracts/${p}.sol/${n}.json`), s = (a.deployedBytecode.length - 2) / 2
  console.log(n.padEnd(20), s); if (s > 24576) bad++
}
process.exit(bad)
