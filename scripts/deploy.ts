// Deploys Pillar and writes the deployment file that the app, publisher and keeper read.
//   npx hardhat run scripts/deploy.ts --network fuji
// Settings (environment): PILLAR_PUBLISHER, PILLAR_KEEPER, PILLAR_CONFIRMER, PILLAR_OWNER (addresses),
// PILLAR_PRINT_EVERY (seconds), PILLAR_DEPLOYMENT (output file), PILLAR_RPC (what the app should use),
// PILLAR_FUND=1 (split what is left of the deployer's test AVAX between publisher and keeper).
import { ethers } from "hardhat"
import { mkdirSync, writeFileSync } from "fs"
import { join } from "path"
import { APP, Deployment } from "../services/deployment"
import { writeAbi } from "./abi"
import { deployAll, handOver, made, sent } from "./system"

const NETWORKS: Record<number, { name: string; rpc: string; logsRpc?: string; explorer: string | null }> = {
  31337: { name: "Local chain", rpc: "http://127.0.0.1:8545", explorer: null },
  43113: { name: "Avalanche Fuji", rpc: "https://api.avax-test.network/ext/bc/C/rpc", logsRpc: "https://avalanche-fuji-c-chain-rpc.publicnode.com", explorer: "https://testnet.snowtrace.io" },
}

async function main() {
  const { chainId } = await ethers.provider.getNetwork(), net = NETWORKS[chainId], env = process.env
  if (!net) throw new Error(`chain ${chainId} is not supported: this is a testnet deployment with a free-mint dollar`)
  const [deployer] = await ethers.getSigners(), me = deployer.address
  for (const k of ["PILLAR_PUBLISHER", "PILLAR_KEEPER", "PILLAR_CONFIRMER", "PILLAR_OWNER"]) {
    if (env[k] && !ethers.utils.isAddress(env[k]!)) throw new Error(`${k} is not an address`)
  }
  const block = await ethers.provider.getBlockNumber(), before = await deployer.getBalance()
  // a stolen publisher key could walk a price past its limit in many small prints, so they can't follow each other at once
  const p = await deployAll({ minInterval: chainId === 31337 ? 0 : 30, log: (s) => console.log(" ", s), publisher: env.PILLAR_PUBLISHER, confirmer: env.PILLAR_CONFIRMER, keeper: env.PILLAR_KEEPER })
  if (env.PILLAR_OWNER) { await handOver(p, env.PILLAR_OWNER); console.log("  handed over; the owner must now call takeOwnership() on the pool and the order book") }
  const d: Deployment = {
    ...net, ...(env.PILLAR_RPC ? { rpc: env.PILLAR_RPC, logsRpc: undefined } : {}), chainId, block, printEvery: Number(env.PILLAR_PRINT_EVERY || 600), issuers: p.issuers,
    registry: p.registry.address, usdc: p.usdc.address, venue: p.venue.address, reader: p.reader.address, pool: p.pool.address,
    orderBook: p.orderBook.address, lpToken: p.lpToken.address, keeper: env.PILLAR_KEEPER || me, feeds: p.feeds, bonds: p.bonds, baskets: p.baskets,
  }
  const file = env.PILLAR_DEPLOYMENT || join(APP, "deployment.json")
  writeFileSync(file, JSON.stringify(d, null, 1) + "\n")
  await writeAbi()
  mkdirSync(join(__dirname, "..", "deployments"), { recursive: true })
  if (chainId !== 31337 && !env.PILLAR_REHEARSAL) writeFileSync(join(__dirname, "..", "deployments", `${chainId}.json`), JSON.stringify(made, null, 1) + "\n")
  console.log(`${net.name}: deployed by ${me} for ${ethers.utils.formatEther(before.sub(await deployer.getBalance()))} AVAX -> ${file}`)
  if (env.PILLAR_FUND && env.PILLAR_PUBLISHER && env.PILLAR_KEEPER) {
    const each = (await deployer.getBalance()).mul(45).div(100)
    for (const to of [env.PILLAR_PUBLISHER, env.PILLAR_KEEPER]) await sent(deployer.sendTransaction({ to, value: each }))
    console.log(`publisher and keeper: ${ethers.utils.formatEther(each)} AVAX each`)
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
