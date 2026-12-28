// The deployment file is written by scripts/deploy.ts and read by the app, the publisher and the keeper.
import { readFileSync } from "fs"
import { BigNumber, Contract, providers, Signer } from "ethers"
import { join } from "path"

export type Deployment = {
  name: string; chainId: number; rpc: string; explorer: string | null; block: number
  logsRpc?: string // for searching events, where `rpc` allows only short ranges
  printEvery: number // seconds between prints
  issuers: string[]
  registry: string; usdc: string; venue: string; reader: string; pool: string; orderBook: string; lpToken: string
  keeper: string
  feeds: Record<string, string>; bonds: Record<string, string>
  baskets: Record<string, { token: string; vault: string }>
}
export const APP = join(__dirname, "..", "app", "public")
export const loadDeployment = (file = process.env.PILLAR_DEPLOYMENT || join(APP, "deployment.json")): Deployment =>
  JSON.parse(readFileSync(file, "utf8"))
/** Ethers adds a fixed 1.5 gwei tip, which on Avalanche can be millions of times the going rate. Ask the node instead. */
export function thrifty<T extends providers.JsonRpcProvider>(rpc: T): T {
  rpc.getFeeData = async () => {
    const [b, tip] = await Promise.all([rpc.getBlock("latest"), rpc.send("eth_maxPriorityFeePerGas", []).then(BigNumber.from)]), base = b.baseFeePerGas!
    return { lastBaseFeePerGas: base, gasPrice: base.add(tip), maxPriorityFeePerGas: tip, maxFeePerGas: base.mul(3).add(tip).add(1e8) } // room for the base fee to rise. only the base fee and tip are paid
  }
  return rpc
}
const abi = () => JSON.parse(readFileSync(join(APP, "abi.json"), "utf8"))

export function connect(d: Deployment, on: Signer | providers.Provider) {
  const all = abi(), at = (name: string, address: string) => new Contract(address, all[name], on)
  return {
    registry: at("PillarFeedRegistry", d.registry), reader: at("Reader", d.reader), pool: at("LiquidityPool", d.pool),
    book: at("OrderBook", d.orderBook), usdc: at("MockUSDC", d.usdc), lpToken: at("ERC20", d.lpToken),
    vaults: Object.fromEntries(d.issuers.map((t) => [t, at("BasketVault", d.baskets[t].vault)])) as Record<string, Contract>,
    feed: (name: string) => at("PillarFeed", d.feeds[name]),
  }
}
export type System = ReturnType<typeof connect>
