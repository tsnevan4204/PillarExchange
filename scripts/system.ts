// Deploys Pillar. Used by the tests, the local demo and the Fuji script, so all three run the same thing.
import { ethers } from "hardhat"
import { Contract } from "ethers"
import { exactWeights, loadSteps, maxMoveBps, Steps } from "../services/sim"
import { publishStep } from "../services/publisher"

export const ISSUERS = ["AAPL", "ORCL", "CRWV"]
export type Log = (s: string) => void

/** Everything deployed in this run, for verifying the source afterwards. */
export const made: { name: string; address: string; args: any[]; libraries: Record<string, string> }[] = []

export async function make(name: string, args: any[] = [], libraries: Record<string, string> = {}): Promise<Contract> {
  const c = await (await ethers.getContractFactory(name, { libraries })).deploy(...args)
  await c.deployed()
  made.push({ name, address: c.address, args, libraries })
  return c
}
export const sent = async (tx: Promise<any>) => (await tx).wait()

export type Options = {
  issuers?: string[]
  minInterval?: number // seconds between prints
  maxAge?: number // a price older than this is not tradable
  venueHalfSpreadBps?: number
  steps?: Steps
  publisher?: string // posts prints and rebalances baskets
  confirmer?: string // second key for large moves
  keeper?: string // fills orders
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
  if (o.publisher) {
    await sent(registry.grantRole(await registry.PUBLISHER_ROLE(), o.publisher))
    for (const t of issuers) {
      const v = await ethers.getContractAt("BasketVault", baskets[t].vault)
      await sent(v.grantRole(await v.REBALANCER_ROLE(), o.publisher))
    }
  }
  if (o.confirmer) await sent(registry.grantRole(await registry.CONFIRMER_ROLE(), o.confirmer))
  return { deployer, issuers, steps, names: new Set(names), registry, feeds, usdc, venue, sanctions, factory, bonds, baskets }
}

// ------------------------------------------------------------------ credit protection
/** Terms of one market. Rates are 1e5, sizes are units of $100 of protection. */
export const MARKET = {
  maxPriceAge: 4 * 86400, skewRate: 2000, // 2% a year when longs fill the market
  longInitialMarginRate: 10000, longMaintenanceMarginRate: 5000, // buyers: 10x
  shortInitialMarginRate: 20000, shortMaintenanceMarginRate: 15000, // sellers: 5x, because a default hits them at once
  shortPremiumShare: 33333, // their margin covers about 20 of the 60 points a default costs; the pool covers, and is paid for, the rest
  positionFeeRate: 50, liquidationFeeRate: 500,
  jumpPrice: ethers.utils.parseEther("160"), // 40% recovery
  maxLongPositionSize: ethers.utils.parseEther("5000"), maxShortPositionSize: ethers.utils.parseEther("5000"),
}

export async function deployPerps(
  usdc: Contract,
  markets: { symbol: string; markFeed: string; spreadFeed: string; terms?: Partial<typeof MARKET> }[],
  o: { vault?: string; broker?: string; log?: Log } = {},
) {
  const [deployer] = await ethers.getSigners(), log = o.log ?? (() => {})
  const proxyAdmin = await make("ProxyAdmin")
  const proxied = async (name: string, libraries = {}) => {
    const impl = await make(name, [], libraries)
    return ethers.getContractAt(name, (await make("BackedTokenProxy", [impl.address, proxyAdmin.address, "0x"])).address)
  }
  const lpToken = await make("MlpToken")
  await sent(lpToken.initialize("Pillar LP (test)", "PLP"))
  const market = await make("LibMarket")
  const pool = await proxied("LiquidityPool", { "contracts/mux/libraries/LibMarket.sol:LibMarket": market.address })
  const lib = await make("LibOrderBook")
  const orderBook = await proxied("OrderBook", { "contracts/mux/libraries/LibOrderBook.sol:LibOrderBook": lib.address })
  // if someone else initializes a proxy first, these revert and the deployment stops
  await sent(pool.initialize(lpToken.address, orderBook.address, o.vault ?? deployer.address))
  await sent(orderBook.initialize(pool.address, lpToken.address))
  await sent(lpToken.transfer(pool.address, await lpToken.balanceOf(deployer.address)))
  await sent(orderBook.addBroker(o.broker ?? deployer.address))
  await sent(orderBook.setOrderTimeout(4 * 86400, 30 * 86400, 300)) // long enough for an order placed before a holiday weekend
  await sent(pool.setNumbers(100, 20000)) // 0.1% to add or remove liquidity; one default may cost 20% of the pool
  await sent(pool.addAsset(ethers.utils.formatBytes32String("USDC"), 6, usdc.address))
  for (const [i, m] of markets.entries()) {
    await sent(pool.addAsset(ethers.utils.formatBytes32String(m.symbol), 18, ethers.constants.AddressZero))
    await sent(pool.setMarket(i + 1, { ...MARKET, ...m.terms, markFeed: m.markFeed, spreadFeed: m.spreadFeed }))
    await sent(orderBook.setLotSize(i + 1, ethers.utils.parseEther("0.01")))
    log(`${m.symbol} protection market`)
  }
  return { proxyAdmin, lpToken, pool, orderBook }
}

export async function deployAll(o: Options = {}) {
  const base = await deployFeedsAndBaskets(o)
  const perps = await deployPerps(base.usdc, base.issuers.map((t) => ({
    symbol: t, markFeed: base.feeds[`CDS.${t}.5Y.MARK`], spreadFeed: base.feeds[`CDS.${t}.5Y.SPREAD`],
  })), { log: o.log, broker: o.keeper })
  return { ...base, ...perps, reader: await make("Reader") }
}
export type Pillar = Awaited<ReturnType<typeof deployAll>>

/** Give everything to `owner`. The deployer keeps only the pool and the order book, until the owner calls
 *  takeOwnership() on each (MUX's safeguard against handing them to an address nobody controls). */
export async function handOver(p: Pillar, owner: string) {
  const me = p.deployer.address
  const roles = async (c: Contract, names: string[]) => {
    await sent(c.grantRole(ethers.constants.HashZero, owner))
    for (const n of [...names, "DEFAULT_ADMIN_ROLE"]) {
      const r = await c[n]()
      if (await c.hasRole(r, me)) await sent(c.renounceRole(r, me))
    }
  }
  await roles(p.registry, ["PUBLISHER_ROLE"])
  await roles(p.usdc, ["MINTER_ROLE"])
  for (const t of p.issuers) await roles(await ethers.getContractAt("BasketVault", p.baskets[t].vault), ["REBALANCER_ROLE"])
  const tokens = [...Object.values(p.bonds), ...p.issuers.map((t) => p.baskets[t].token)]
  for (const a of tokens) {
    const t = await ethers.getContractAt("BackedTokenImplementation", a)
    await sent(t.setPauser(owner)); await sent(t.transferOwnership(owner))
  }
  const factoryAdmin = await ethers.getContractAt("ProxyAdmin", await p.factory.proxyAdmin())
  for (const c of [p.venue, p.factory, factoryAdmin, p.proxyAdmin, p.sanctions]) await sent(c.transferOwnership(owner))
  await sent(p.pool.setMaintainer(owner)); await sent(p.orderBook.setMaintainer(owner))
  await sent(p.pool.transferOwnership(owner)); await sent(p.orderBook.transferOwnership(owner))
}
