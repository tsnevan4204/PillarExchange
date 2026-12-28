// Writes app/public/abi.json: the interfaces the app, the publisher and the keeper use.
import { artifacts } from "hardhat"
import { writeFileSync } from "fs"
import { APP } from "../services/deployment"

const USED: Record<string, string[] | null> = { // null = everything
  PillarFeedRegistry: ["publish", "proposeLargeMove", "confirmLargeMove", "feedOf", "feedCount", "LargeMove", "PUBLISHER_ROLE", "hasRole", "grantRole", "revokeRole"],
  PillarFeed: ["latestDetail", "latestAnswer", "latestTimestamp", "latestRound", "latestRoundData", "getAnswer", "description"],
  BasketVault: null, LiquidityPool: null, OrderBook: null, Reader: null,
  MockBondVenue: ["quote", "buy", "sell", "halfSpreadBps"],
  MockUSDC: ["faucet", "FAUCET_AMOUNT", "balanceOf", "allowance", "approve", "transfer", "Transfer"],
  ERC20: ["balanceOf", "allowance", "approve", "totalSupply", "symbol", "Transfer"],
}
export async function buildAbi() {
  const out: Record<string, any[]> = {}
  for (const [name, keep] of Object.entries(USED)) {
    out[name] = (await artifacts.readArtifact(name)).abi.filter((x: any) => x.type !== "constructor" && (!keep || keep.includes(x.name)))
  }
  return JSON.stringify(out) + "\n"
}
export const writeAbi = async () => writeFileSync(`${APP}/abi.json`, await buildAbi())
if (require.main === module) writeAbi().catch((e) => { console.error(e); process.exitCode = 1 })
