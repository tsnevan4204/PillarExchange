import { ethers } from "hardhat"
import { expect } from "chai"
import { deployFeedsAndBaskets } from "../../scripts/system"
import { publishStep } from "../../services/publisher"
import { exactWeights } from "../../services/sim"
import { e8, e18, id, now, num, snapshot, usd, warp } from "./util"

describe("Baskets", () => {
  let s: any, vault: any, token: any, usdc: any, alice: any, bob: any, eve: any, undo: any, k: number
  before(async () => {
    s = await deployFeedsAndBaskets({ issuers: ["ORCL"] })
    ;[, alice, bob, eve] = await ethers.getSigners()
    usdc = s.usdc
    vault = await ethers.getContractAt("BasketVault", s.baskets.ORCL.vault)
    token = await ethers.getContractAt("BackedTokenImplementation", s.baskets.ORCL.token)
    for (const u of [alice, bob, eve]) {
      await usdc.connect(u).faucet()
      await usdc.connect(u).approve(vault.address, ethers.constants.MaxUint256)
      await token.connect(u).approve(vault.address, ethers.constants.MaxUint256)
    }
  })
  beforeEach(async () => { undo = await snapshot(); k = 0 })
  afterEach(() => undo())

  const next = async () => { await warp(60); k++; await publishStep(s.registry, s.steps.steps[k], s.names); return s.steps.steps[k] }
  const buy = async (u: any, amt: number) => {
    const n = await vault.orderCount()
    await vault.connect(u).placeBuy(usd(amt)); await next(); await vault.connect(eve).settle(n)
    return (await vault.getOrder(n)).result
  }
  const post = async (feeds: any) => { await warp(60); await publishStep(s.registry, { k: 0, date: "", feeds }, undefined) }

  it("first buyer pays the index price and only the trading cost is lost", async () => {
    const got = await buy(alice, 10_000)
    const p = s.steps.steps[1].feeds["PILLAR.ORCL.PRICE"][0]
    expect(num(got)).to.be.closeTo((10_000 / p) * (1 - 0.001), 0.01) // 10bp half spread
    expect(num(await vault.tokenPrice())).to.be.closeTo(p, 1e-4)
    expect(await usdc.balanceOf(vault.address)).to.equal(0)
  })
  it("reserves are real tokens held by the vault, at the index weights", async () => {
    await buy(alice, 50_000)
    const r = await vault.reserves()
    let total = 0
    for (let i = 0; i < r.bonds.length; i++) {
      const b = await ethers.getContractAt("BackedTokenImplementation", r.bonds[i])
      expect(await b.balanceOf(vault.address)).to.equal(r.units[i]); total += num(r.usdValues[i])
      expect(num(r.usdValues[i]) / num(await vault.totalValue())).to.be.closeTo(num(r.weights[i], 8), 1e-5)
    }
    expect(total).to.be.closeTo(num(await token.totalSupply()) * num(await vault.tokenPrice()), 1e-3)
  })
  it("an order can't settle on a price from before it was placed", async () => {
    await vault.connect(alice).placeBuy(usd(1000))
    await expect(vault.settle(0)).to.be.revertedWith("waiting for the next price")
    await next(); await vault.settle(0)
    await expect(vault.settle(0)).to.be.revertedWith("waiting for the next price") // once only
  })
  it("needs a new price for every bond, not just some", async () => {
    await vault.connect(alice).placeBuy(usd(1000))
    const f = s.steps.steps[1].feeds
    const names = Object.keys(f).filter((n) => n.startsWith("BOND.ORCL-") && s.steps.launch_weights.ORCL[n.slice(5)])
    await post(Object.fromEntries(names.slice(1).map((n) => [n, f[n]])))
    expect(await vault.isReady(0)).to.equal(false)
    await post({ [names[0]]: f[names[0]] })
    expect(await vault.isReady(0)).to.equal(true)
  })
  it("halted or old prices stop settlement, and then the owner can cancel after an hour", async () => {
    await vault.connect(alice).placeBuy(usd(1000))
    await post({ "BOND.ORCL-2055": [88, 2, 0] })
    expect(await vault.isReady(0)).to.equal(false)
    await expect(vault.connect(alice).cancel(0)).to.be.revertedWith("can't cancel yet")
    await warp(3601)
    await expect(vault.connect(bob).cancel(0)).to.be.revertedWith("not your order")
    const b = await usdc.balanceOf(alice.address)
    await vault.connect(alice).cancel(0)
    expect((await usdc.balanceOf(alice.address)).sub(b)).to.equal(usd(1000))
    await expect(vault.connect(alice).cancel(0)).to.be.revertedWith("not pending")
  })
  it("an order that could settle can't be cancelled (no free option)", async () => {
    await vault.connect(alice).placeBuy(usd(1000)); await next(); await warp(3601)
    await expect(vault.connect(alice).cancel(0)).to.be.revertedWith("can't cancel yet")
  })
  it("a second buyer and a seller leave other holders' value unchanged", async () => {
    await buy(alice, 20_000)
    await vault.connect(bob).placeBuy(usd(70_000)); await next()
    const p0 = await vault.tokenPrice(); await vault.settle(1)
    expect(num(await vault.tokenPrice())).to.be.closeTo(num(p0), 1e-6)
    await vault.connect(bob).placeSell(await token.balanceOf(bob.address)); await next()
    const p1 = await vault.tokenPrice(); await vault.settle(2)
    expect(num(await vault.tokenPrice())).to.be.closeTo(num(p1), 1e-6)
  })
  it("round trip costs the spread both ways and nothing else", async () => {
    await buy(alice, 10_000)
    const p1 = num(await vault.tokenPrice()), t = await token.balanceOf(alice.address), b = await usdc.balanceOf(alice.address)
    await vault.connect(alice).placeSell(t); await next()
    const p2 = num(await vault.tokenPrice()); await vault.settle(1)
    const out = num((await usdc.balanceOf(alice.address)).sub(b), 6)
    expect(out).to.be.closeTo(10_000 * (p2 / p1) * 0.999 / 1.001, 0.05)
    expect(await token.totalSupply()).to.equal(0)
    for (const u of (await vault.reserves()).units) expect(u).to.equal(0)
    await buy(bob, 5_000) // works again from empty
  })
  it("tracks the index over three months of prints with monthly rebalances", async () => {
    await buy(alice, 80_000)
    const p0 = num(await vault.tokenPrice()), i0 = s.steps.steps[k].feeds["PILLAR.ORCL.PRICE"][0]
    let rebalances = 0
    while (k < 70) {
      const st = await next()
      if (st.rebalance) {
        const w = exactWeights(st.rebalance.ORCL)
        await vault.rebalance(w.map(([b]) => s.bonds[b]), w.map(([, x]) => x)); rebalances++
        const r = await vault.reserves(), v = num(await vault.totalValue())
        r.usdValues.forEach((x: any, i: number) => expect(num(x) / v).to.be.closeTo(num(r.weights[i], 8), 2e-4))
        expect(await usdc.balanceOf(vault.address)).to.equal(0)
      }
    }
    expect(rebalances).to.equal(3)
    const ret = num(await vault.tokenPrice()) / p0, idx = s.steps.steps[k].feeds["PILLAR.ORCL.PRICE"][0] / i0
    expect(ret).to.be.closeTo(idx, 0.002)
  })
  it("a rebalance can drop and add bonds", async () => {
    await buy(alice, 40_000)
    const v = num(await vault.totalValue())
    await vault.rebalance([s.bonds["ORCL-2027"], s.bonds["ORCL-2035"]], [40_000_000, 60_000_000])
    const r = await vault.reserves()
    expect(r.bonds.length).to.equal(2); expect(num(r.usdValues[0]) / v).to.be.closeTo(0.4, 0.002)
    expect(await vault.unitsOf(s.bonds["ORCL-2055"])).to.equal(0)
    expect(num(await vault.totalValue())).to.be.within(v * 0.998, v)
  })
  it("only the rebalancer rebalances, and weights must be valid", async () => {
    const a = s.bonds["ORCL-2035"], b = s.bonds["ORCL-2032"]
    await expect(vault.connect(eve).rebalance([a], [1e8])).to.be.reverted
    await expect(vault.rebalance([a, b], [5e7, 4e7])).to.be.revertedWith("weights must sum to 1")
    await expect(vault.rebalance([a, a], [5e7, 5e7])).to.be.revertedWith("zero weight or duplicate")
    await expect(vault.rebalance([], [])).to.be.revertedWith("bad list")
    await expect(vault.rebalance([usdc.address], [1e8])).to.be.revertedWith("bond not listed")
  })
  it("bond tokens sent straight to the vault don't change the price", async () => {
    await buy(alice, 1000)
    const b = await ethers.getContractAt("BackedTokenImplementation", s.bonds["ORCL-2035"])
    await usdc.connect(eve).approve(s.venue.address, usd(50_000)); await s.venue.connect(eve).buy(b.address, usd(50_000))
    const p = await vault.tokenPrice()
    await b.connect(eve).transfer(vault.address, await b.balanceOf(eve.address))
    expect(await vault.tokenPrice()).to.equal(p)
    expect(num(await buy(bob, 1000))).to.be.greaterThan(9)
  })
  it("small and zero orders are refused", async () => {
    await expect(vault.connect(alice).placeBuy(usd(9))).to.be.revertedWith("below minimum")
    await expect(vault.connect(alice).placeSell(0)).to.be.revertedWith("zero amount")
    await expect(vault.connect(alice).placeSell(1)).to.be.reverted
  })
  it("the token's block list applies", async () => {
    await buy(alice, 1000)
    await s.sanctions.addToSanctionsList([bob.address])
    await expect(token.connect(alice).transfer(bob.address, 1)).to.be.reverted
  })
  it("the faucet gives test money once an hour", async () => {
    await expect(usdc.connect(alice).faucet()).to.be.revertedWith("faucet: wait an hour")
    await warp(3601); await usdc.connect(alice).faucet()
    await expect(usdc.connect(alice).mint(alice.address, 1)).to.be.reverted
  })
  it("random buys, sells, prices and rebalances never break the books", async () => {
    let seed = 11; const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647)
    const users = [alice, bob, eve]
    for (let i = 0; i < 60; i++) {
      const u = users[Math.floor(rnd() * 3)], n = await vault.orderCount()
      if (rnd() < 0.55) await vault.connect(u).placeBuy(usd(10 + Math.floor(rnd() * 900)))
      else {
        const b = await token.balanceOf(u.address); if (b.isZero()) continue
        await vault.connect(u).placeSell(rnd() < 0.3 ? b : b.mul(1 + Math.floor(rnd() * 99)).div(100))
      }
      await next(); await vault.settle(n)
      if (rnd() < 0.15) {
        const x = 1e7 + Math.floor(rnd() * 8e7)
        await vault.rebalance([s.bonds["ORCL-2032"], s.bonds["ORCL-2055"]], [x, 1e8 - x])
      }
      const r = await vault.reserves()
      for (let j = 0; j < r.bonds.length; j++) {
        const b = await ethers.getContractAt("BackedTokenImplementation", r.bonds[j])
        expect(await b.balanceOf(vault.address)).to.equal(r.units[j])
      }
      expect(await usdc.balanceOf(vault.address)).to.equal(0)
      const supply = await token.totalSupply()
      if (!supply.isZero()) expect(num(supply) * num(await vault.tokenPrice())).to.be.closeTo(num(await vault.totalValue()), 1e-3)
    }
  })
})
