import { ethers } from "hardhat"
import { expect } from "chai"
import { readFileSync } from "fs"
import { join } from "path"
import { buildAbi } from "../../scripts/abi"
import { deployAll, handOver, Pillar, sent } from "../../scripts/system"
import { APP, connect, Deployment } from "../../services/deployment"
import { Keeper } from "../../services/keeper"
import { Publisher } from "../../services/publisher"
import { loadSteps } from "../../services/sim"
import { e18, num, snapshot, usd, warp } from "./util"
const { decode, FLAGS, subAccount } = require("../../app/public/orders.js")
const JUMP = 6 // the print at which Oracle widens by 100bp
const NO = { tpPrice: 0, slPrice: 0, tpslDeadline: 0 }, MKT = FLAGS.OPEN | FLAGS.MARKET

describe("Publisher and keeper", () => {
  let p: Pillar, d: Deployment, pub: Publisher, keeper: Keeper, second: any, u: any, undo: any
  const steps = loadSteps(join(__dirname, "../../services/data/widen")), logs: string[] = []
  const as = (s: any) => connect(d, s)
  let S: any
  const start = () => { // as after a restart: neither keeps anything it can't read from the chain
    pub = new Publisher(d, as(S[1]), steps, (s) => logs.push(s)); keeper = new Keeper(d, as(S[3]), (s) => logs.push(s))
  }
  before(async () => {
    S = await ethers.getSigners(); const [, publisher, confirmer, bot, user, lp] = S
    p = await deployAll({ steps, publisher: publisher.address, confirmer: confirmer.address, keeper: bot.address })
    d = { name: "test", chainId: 31337, rpc: "", explorer: null, block: 0, printEvery: 1, issuers: p.issuers, registry: p.registry.address,
      usdc: p.usdc.address, venue: p.venue.address, reader: p.reader.address, pool: p.pool.address, orderBook: p.orderBook.address,
      lpToken: p.lpToken.address, keeper: bot.address, feeds: p.feeds, bonds: p.bonds, baskets: p.baskets }
    second = as(confirmer).registry; u = as(user); start()
    for (const x of [user, lp]) {
      const c = as(x); await sent(p.usdc.mint(x.address, usd(1_000_000)))
      for (const to of [d.orderBook, ...Object.values(d.baskets).map((b) => b.vault)]) await sent(c.usdc.approve(to, ethers.constants.MaxUint256))
    }
    await sent(as(lp).book.placeLiquidityOrder(usd(500_000), true))
    await warp(5); await pub.next(); await keeper.tick()
  })
  beforeEach(async () => { undo = await snapshot(); logs.length = 0; start() })
  afterEach(() => undo())
  const step = async () => { await warp(5); return pub.next() }
  const until = async (k: number) => { while ((await pub.current()) < k) await step() }

  it("app/public/abi.json is up to date", async () => expect(readFileSync(join(APP, "abi.json"), "utf8")).to.equal(await buildAbi()))

  it("the LP deposit went in at the first print", async () => expect(num((await p.pool.getPool()).value)).to.be.closeTo(500_000, 0.01))

  it("an order fills by itself after the next print, and not before", async () => {
    const sub = subAccount(S[4].address, 2, true)
    await sent(u.book.placePositionOrder(sub, usd(3000), e18(200), 0, MKT, 0, NO))
    expect(await keeper.tick()).to.equal(0); expect(logs).to.deep.equal([])
    await step(); expect(await keeper.tick()).to.equal(1); expect(num((await p.pool.getSubAccount(sub)).size)).to.equal(200)
  })

  it("a 100bp jump needs a second key; then the hedge gains about what the basket loses", async () => {
    await until(JUMP - 2); await sent(u.vaults.ORCL.placeBuy(usd(20_000)))
    const dur = num(await u.feed("PILLAR.ORCL.DURATION").latestAnswer(), 8), sub = subAccount(S[4].address, 2, true)
    const units = Math.round(20_000 * dur / 4.33 / 100)
    await sent(u.book.placePositionOrder(sub, usd(units * 25), e18(units), 0, MKT, 0, NO))
    expect(await step()).to.equal(JUMP - 1); expect(await keeper.tick()).to.equal(2)
    const worth = async () => num(await p.usdc.balanceOf(S[4].address), 6), token = await ethers.getContractAt("ERC20", d.baskets.ORCL.token)
    const basket = async () => num(await token.balanceOf(S[4].address)) * num(await u.vaults.ORCL.tokenPrice())
    const b0 = await basket(); await worth()
    expect(await step()).to.equal(JUMP - 1); expect(logs.join()).to.contain("waiting for the second key")
    expect(await step()).to.equal(JUMP - 1) // still waiting
    await pub.confirm(second); expect(await pub.current()).to.equal(JUMP)
    const lost = b0 - (await basket()), won = num((await p.pool.getPosition(sub)).pnl)
    expect(lost).to.be.within(1200, 1800); expect(won / lost).to.be.within(0.85, 1.15)
    expect(await step()).to.equal(JUMP + 1)
  })

  it("buys and redeems baskets, and rebalances once at each month end", async () => {
    await sent(u.vaults.AAPL.placeBuy(usd(5000))); await step(); expect(await keeper.settleBaskets()).to.equal(1); expect(await keeper.settleBaskets()).to.equal(0)
    const token = await ethers.getContractAt("ERC20", d.baskets.AAPL.token), held = await token.balanceOf(S[4].address)
    await sent(token.connect(S[4]).approve(d.baskets.AAPL.vault, held)); await sent(u.vaults.AAPL.placeSell(held))
    await sent(u.vaults.AAPL.placeBuy(usd(700)))
    await pub.rebalance(); expect(logs.filter((l) => l.includes("rebalanced")).length).to.equal(0)
    await until(JUMP - 1); await step(); await pub.confirm(second); await until(7)
    expect(await keeper.settleBaskets()).to.equal(2)
    await pub.rebalance(); expect(logs.filter((l) => l.includes("rebalanced")).length).to.equal(3); logs.length = 0
    await pub.rebalance(); expect(logs).to.deep.equal([])
  })

  it("pays out both sides of a settled market", async () => {
    const short = subAccount(S[4].address, 2, false), long = subAccount(S[6].address, 2, true), other = as(S[6])
    await sent(p.usdc.mint(S[6].address, usd(10_000))); await sent(other.usdc.approve(d.orderBook, usd(10_000)))
    await sent(u.book.placePositionOrder(short, usd(2090), e18(100), 0, MKT, 0, NO)); await sent(other.book.placePositionOrder(long, usd(2000), e18(100), 0, MKT, 0, NO))
    await step(); expect(await keeper.tick()).to.equal(2)
    await until(JUMP - 1)
    await step(); await pub.confirm(second); expect((await p.pool.getPosition(short)).liquidatable).to.equal(false)
    await keeper.checkPositions(); expect(logs.join()).not.to.contain("liquidated")
    await sent(p.pool.haltMarket(2)); expect(await keeper.tick()).to.equal(0)
    await sent(p.pool.settleMarket(2, 40_000)); const b = num(await p.usdc.balanceOf(S[6].address), 6)
    expect(await keeper.tick()).to.equal(2); expect(num(await p.usdc.balanceOf(S[6].address), 6) - b).to.be.closeTo(2000 + 6000, 60)
  })

  it("liquidates a position whose margin has run out, once", async () => {
    const sub = subAccount(S[4].address, 2, true)
    await sent(u.book.placePositionOrder(sub, usd(1030), e18(100), 0, MKT, 0, NO)); await step(); await keeper.tick()
    const R = p.registry, me = p.deployer.address
    const post = async (mark: number) => { await warp(5); const t = (await ethers.provider.getBlock("latest")).timestamp
      await sent(R.connect(S[0]).publish([{ id: ethers.utils.id("CDS.ORCL.5Y.MARK"), answer: Math.round(mark * 1e8), status: 0, inputs: 1 }], t)) }
    expect(me).to.equal(S[0].address); await post(94); await post(89)
    expect(await keeper.checkPositions()).to.equal(1); expect(await keeper.checkPositions()).to.equal(0); expect(logs.join()).to.contain("liquidated")
  })

  it("says once why an order can't fill, and clears it when it expires", async () => {
    await sent(u.book.placePositionOrder(subAccount(S[4].address, 1, true), usd(10), e18(100), 0, MKT, 0, NO)); await step()
    await keeper.tick(); await keeper.tick(); expect(logs.filter((l) => l.includes("!IM")).length).to.equal(1)
    await warp(4 * 86400 + 100); await keeper.tick(); expect(await p.orderBook.getOrderCount()).to.equal(0)
  })

  it("300 orders that can't fill don't hold up a real one", async () => {
    const nonce = await S[4].getTransactionCount()
    await Promise.all([...Array(300)].map((_, i) => u.book.placePositionOrder(subAccount(S[4].address, 1 + (i % 3), true), 0, e18(1), 0, MKT, 0, NO, { nonce: i + nonce })))
    const lp = as(S[5]), sub = subAccount(S[5].address, 2, true); await sent(lp.book.placePositionOrder(sub, usd(3000), e18(100), 0, MKT, 0, NO)); await step()
    const t = Date.now(); expect(await keeper.tick()).to.equal(1); expect(num((await p.pool.getSubAccount(sub)).size)).to.equal(100); expect(Date.now() - t).to.be.lessThan(15_000)
  })

  it("if positions can't be checked, orders still fill but no LP leaves", async () => {
    const lp = as(S[5]), sub = subAccount(S[4].address, 2, true); await sent(p.lpToken.connect(S[5]).approve(d.orderBook, ethers.constants.MaxUint256))
    await sent(lp.book.placeLiquidityOrder(e18(1000), false)); await sent(u.book.placePositionOrder(sub, usd(3000), e18(100), 0, MKT, 0, NO)); await step()
    const real = keeper.checkPositions; keeper.checkPositions = async () => { throw new Error("node down") }
    let said = ""; await keeper.tick().catch((e) => { said = e.message }); expect(said).to.equal("node down")
    expect(num((await p.pool.getSubAccount(sub)).size)).to.equal(100); expect(await p.orderBook.getOrderCount()).to.equal(1); keeper.checkPositions = real; await keeper.tick(); expect(await p.orderBook.getOrderCount()).to.equal(0)
  })

  it("packed orders decode to what was placed", async () => {
    const sub = subAccount(S[4].address, 3, false), t = (await ethers.provider.getBlock("latest")).timestamp + 5000
    await sent(u.book.placePositionOrder(sub, usd(123.45), e18(7.01), e18(101.5), FLAGS.OPEN, t, NO))
    await sent(u.book.placeLiquidityOrder(usd(55), true)); await sent(u.book.placeWithdrawalOrder(sub, usd(9)))
    const [a, b, c] = (await p.orderBook.getOrders(0, 10)).orderArray.map(decode)
    expect(a).to.include({ type: "position", owner: S[4].address.toLowerCase(), sub, market: 3, isLong: false, isOpen: true, isMarket: false })
    expect([a.size, a.price, a.collateral].map(String)).to.deep.equal([e18(7.01), e18(101.5), usd(123.45)].map(String)); expect(a.expires).to.be.within(4980, 5010)
    expect(b).to.include({ type: "liquidity", owner: S[4].address.toLowerCase(), isAdding: true }); expect(String(b.raw)).to.equal(String(usd(55)))
    expect(c).to.include({ type: "withdrawal", market: 3, sub }); expect(b.id).to.equal(a.id + 1)
  })

  it("the reader returns feed history oldest first", async () => {
    await step(); const [a, t] = await p.reader.history(d.feeds["CDS.ORCL.5Y.SPREAD"], 2)
    expect(a.map((x: any) => Math.round(num(x, 8)))).to.deep.equal([1, 2].map((k) => Math.round(steps.steps[k].feeds["CDS.ORCL.5Y.SPREAD"][0]))); expect(t[1].gt(t[0])).to.equal(true)
  })

  it("handing over leaves the deployer with nothing", async () => {
    const owner = S[9]; await handOver(p, owner.address); const me = p.deployer.address
    for (const c of [p.pool, p.orderBook]) { await sent(c.connect(owner).takeOwnership()); expect(await c.owner()).to.equal(owner.address) }
    const admin = ethers.constants.HashZero
    for (const c of [p.registry, p.usdc, ...await Promise.all(d.issuers.map((t) => ethers.getContractAt("BasketVault", d.baskets[t].vault)))]) {
      expect(await c.hasRole(admin, me)).to.equal(false); expect(await c.hasRole(admin, owner.address)).to.equal(true)
    }
    await expect(p.usdc.mint(me, 1)).to.be.reverted; await expect(p.pool.haltMarket(1)).to.be.reverted; await expect(p.venue.setTerms(0, 1)).to.be.reverted
    await expect(p.registry.publish([], (await ethers.provider.getBlock("latest")).timestamp)).to.be.reverted
    for (const a of [...Object.values(d.bonds), ...d.issuers.map((t) => d.baskets[t].token)]) expect(await (await ethers.getContractAt("BackedTokenImplementation", a)).owner()).to.equal(owner.address)
    await p.pool.connect(owner).haltMarket(1)
  })
})
