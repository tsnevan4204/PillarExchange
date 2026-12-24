import "@typechain/hardhat"
import "@nomiclabs/hardhat-ethers"
import "@nomiclabs/hardhat-waffle"
import "@nomicfoundation/hardhat-verify"
import { existsSync, readFileSync } from "fs"

// Hardhat and its verifier read only http_proxy, whatever the protocol
const proxy = process.env.https_proxy || process.env.HTTPS_PROXY
if (proxy) process.env.http_proxy ??= proxy

// written by scripts/keys.ts and never committed
const keys = existsSync(".local/keys.json") ? JSON.parse(readFileSync(".local/keys.json", "utf8")) : {}
const FUJI = "https://api.avax-test.network/ext/bc/C/rpc"
// PILLAR_FORK=1 npx hardhat node  runs a private copy of Fuji, for rehearsing a deployment
const fork = process.env.PILLAR_FORK ? { chainId: 43113, forking: { url: process.env.PILLAR_FUJI_RPC || FUJI }, chains: { 43113: { hardforkHistory: { london: 0 } } } } : {}

const optimizer = { enabled: true, runs: 200 }

module.exports = {
  networks: {
    hardhat: fork,
    fuji: { url: process.env.PILLAR_FUJI_RPC || FUJI, chainId: 43113, accounts: keys.deployer ? [keys.deployer] : [] },
    rehearsal: { url: "http://127.0.0.1:8545", chainId: 43113, timeout: 180000, accounts: keys.deployer ? [keys.deployer] : [] }, // the fork above, which can be slow to fetch state
  },
  etherscan: { // Snowtrace needs no real key
    apiKey: { avalancheFujiTestnet: process.env.SNOWTRACE_API_KEY || "snowtrace" },
    customChains: [{ network: "avalancheFujiTestnet", chainId: 43113, urls: {
      apiURL: "https://api.routescan.io/v2/network/testnet/evm/43113/etherscan", browserURL: "https://testnet.snowtrace.io" } }],
  },
  sourcify: { enabled: false },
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
