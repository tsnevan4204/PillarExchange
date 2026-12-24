// Deploys Pillar. Used by the tests, the local demo and the Fuji script, so all three run the same thing.
import { ethers } from "hardhat"
import { Contract } from "ethers"
import { exactWeights, loadSteps, maxMoveBps, Steps } from "../services/sim"
import { publishStep } from "../services/publisher"

export const ISSUERS = ["AAPL", "ORCL", "CRWV"]
export type Log = (s: string) => void

export async function make(name: string, args: any[] = [], libraries: Record<string, string> = {}): Promise<Contract> {
  const c = await (await ethers.getContractFactory(name, { libraries })).deploy(...args)
  await c.deployed()
  return c
}
export const sent = async (tx: Promise<any>) => (await tx).wait()

export type Options = {
  issuers?: string[]
  minInterval?: number // seconds between prints
  maxAge?: number // a price older than this is not tradable
  venueHalfSpreadBps?: number
  steps?: Steps
  log?: Log
}

export async function deployFeedsAndBaskets(o: Options = {}) {
  const [deployer] = await ethers.getSigners()
  const issuers = o.issuers ?? ISSUERS, steps = o.steps ?? loadSteps(), log = o.log ?? (() => {})
  const mine = (n: string) => issuers.some((t) => n.includes(`.${t}.`) || n.startsWith(`BOND.${t}-`))
  const names = Object.keys(steps.steps[0].feeds).filter(mine)
  // bonds that join later need a feed from the start of the step they first appear in; none do in the default run
  const later = new Set(steps.steps.flatMap((s) => Object.keys(s.feeds)).filter((n) => mine(n) && !names.includes(n)))
  if (later.size) throw new Error(`series missing from the first print: ${[...later].join(", ")}`)

  const registry = await make("PillarFeedRegistry", [deployer.address, steps.method])
  await sent(registry.grantRole(await registry.PUBLISHER_ROLE(), deployer.address))
  const feeds: Record<string, string> = {}
  for (const n of names) {
    await sent(registry.createFeed(n, maxMoveBps(n), o.minInterval ?? 0))
    feeds[n] = await registry.feedOf(n)
  }
  log(`${names.length} feeds`)
  await publishStep(registry, steps.steps[0], new Set(names))

  const usdc = await make("MockUSDC")
  const venue = await make("MockBondVenue", [usdc.address, o.venueHalfSpreadBps ?? 10, o.maxAge ?? 4 * 86400])
  await sent(usdc.grantRole(await usdc.MINTER_ROLE(), venue.address))
  const sanctions = await make("SanctionsListMock")
  const factory = await make("BackedFactory", [deployer.address])
  const newToken = async (name: string, symbol: string) => {
    const args: [string, string, string, string, string, string, string] =
      [name, symbol, deployer.address, deployer.address, deployer.address, deployer.address, sanctions.address]
    const at = await factory.callStatic.deployToken(...args)
    await sent(factory.deployToken(...args))
    return ethers.getContractAt("BackedTokenImplementation", at)
  }
  const bonds: Record<string, string> = {}
  for (const n of names.filter((x) => x.startsWith("BOND."))) {
    const id = n.slice(5), t = await newToken(`Mock ${id.replace("-", " ")} bond`, `m${id}`)
    await sent(t.setMinter(venue.address)); await sent(t.setBurner(venue.address)); await sent(venue.list(t.address, feeds[n]))
    bonds[id] = t.address
  }
  log(`${Object.keys(bonds).length} mock bonds`)
  const baskets: Record<string, { token: string; vault: string }> = {}
  for (const t of issuers) {
    const token = await newToken(`Pillar ${t} Debt (test)`, `p${t}`)
    const w = exactWeights(steps.launch_weights[t])
    const vault = await make("BasketVault", [deployer.address, usdc.address, token.address, venue.address,
      feeds[`PILLAR.${t}.PRICE`], w.map(([b]) => bonds[b]), w.map(([, x]) => x)])
    await sent(token.setMinter(vault.address)); await sent(token.setBurner(vault.address))
    baskets[t] = { token: token.address, vault: vault.address }
    log(`${t} basket`)
  }
  return { deployer, issuers, steps, names: new Set(names), registry, feeds, usdc, venue, sanctions, factory, bonds, baskets }
}
