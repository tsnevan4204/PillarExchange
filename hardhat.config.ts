import "@typechain/hardhat"
import "@nomiclabs/hardhat-ethers"
import "@nomiclabs/hardhat-waffle"

const optimizer = { enabled: true, runs: 200 }

module.exports = {
  networks: { hardhat: {} },
  solidity: {
    compilers: [
      { version: "0.8.10", settings: { optimizer } },
      { version: "0.8.9", settings: { optimizer } },
    ],
    overrides: {
      // the pool is one contract, so it is optimized for size to stay under the 24,576-byte limit
      "contracts/mux/core/LiquidityPool.sol": { version: "0.8.10", settings: { optimizer: { enabled: true, runs: 1 } } },
    },
  },
  typechain: { outDir: "typechain", target: "ethers-v5" },
  mocha: { timeout: 120000 },
}
