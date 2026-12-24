import "@typechain/hardhat"
import "@nomiclabs/hardhat-ethers"
import "@nomiclabs/hardhat-waffle"

const optimizer = { enabled: true, runs: 200 }

module.exports = {
  networks: { hardhat: { allowUnlimitedContractSize: true } },
  solidity: {
    compilers: [
      { version: "0.8.10", settings: { optimizer } },
      { version: "0.8.9", settings: { optimizer } },
      { version: "0.4.18" }, // upstream test fixture only
    ],
  },
  typechain: { outDir: "typechain", target: "ethers-v5" },
  mocha: { timeout: 120000 },
}
