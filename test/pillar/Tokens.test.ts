// The tokens themselves, and people trying to move their price or take more out than they put in.
import { ethers } from "hardhat"
import { expect } from "chai"
import { deployFeedsAndBaskets } from "../../scripts/system"
import { publishStep } from "../../services/publisher"
import { exactWeights } from "../../services/sim"
import { e18, e8, id, now, num, snapshot, usd, warp } from "./util"

const near = (a: number, b: number, d = 0.01) => expect(a).to.be.closeTo(b, d), B = "ORCL-2035"

describe("Tokens under pressure", () => {
  let s: any, v: any, t: any, bond: any, usdc: any, me: any, alice: any, bob: any, eve: any, undo: any, k = 0
  before(async () => {
    s = await deployFeedsAndBaskets({ issuers: ["ORCL"] }); [me, alice, bob, eve] = await ethers.getSigners(); usdc = s.usdc
    v = await ethers.getContractAt("BasketVault", s.baskets.ORCL.vault); t = await ethers.getContractAt("BackedTokenImplementation", s.baskets.ORCL.token); bond = await ethers.getContractAt("BackedTokenImplementation", s.bonds[B])
    for (const u of [alice, bob, eve]) { await usdc.mint(u.address, usd(1_000_000)); for (const c of [usdc, t, bond]) for (const to of [v, s.venue]) await c.connect(u).approve(to.address, ethers.constants.MaxUint256) }
  })
  beforeEach(async () => { undo = await snapshot(); k = 0 })
  afterEach(() => undo())
  const next = async () => { await warp(60); k++; await publishStep(s.registry, s.steps.steps[k], s.names) }
  const same = async () => { await warp(60); await publishStep(s.registry, s.steps.steps[k], s.names) }
  const post = async (n: string, x: number, status = 0) => { await warp(5); await s.registry.publish([{ id: id(n), answer: e8(x), status, inputs: 1 }], await now()) }
  const price = async (n = `BOND.${B}`) => num(await (await ethers.getContractAt("PillarFeed", s.feeds[n])).latestAnswer(), 8)
  const cash = async (u: any) => num(await usdc.balanceOf(u.address), 6)
  const buy = async (u: any, x: number) => { const n = await v.orderCount(); await v.connect(u).placeBuy(usd(x)); await same(); await v.settle(n); return (await v.getOrder(n)).result }
  const sell = async (u: any, x: any) => { const n = await v.orderCount(); await v.connect(u).placeSell(x); await same(); await v.settle(n); return (await v.getOrder(n)).result }
  const backed = async () => {
    const r = await v.reserves(); for (let i = 0; i < r.bonds.length; i++) expect(await (await ethers.getContractAt("IERC20", r.bonds[i])).balanceOf(v.address)).to.be.at.least(r.units[i])
    const n = await t.totalSupply(); if (!n.isZero()) near(num(n) * num(await v.tokenPrice()), num(await v.totalValue()), 0.001)
  }

  describe("one bond", () => {
    it("every bond in the list buys and sells at its own feed's price", async () => {
      for (const [name, addr] of Object.entries(s.bonds) as [string, string][]) {
        const c = await ethers.getContractAt("BackedTokenImplementation", addr), p = await price(`BOND.${name}`), b0 = await cash(alice)
        await s.venue.connect(alice).buy(addr, usd(1000)); const n = await c.balanceOf(alice.address); near(num(n), 1000 / (p * 1.001), 1e-6)
        await c.connect(alice).approve(s.venue.address, n); await s.venue.connect(alice).sell(addr, n); near(b0 - await cash(alice), 1000 * (1 - 0.999 / 1.001), 0.001); expect(await c.totalSupply()).to.equal(0)
      }
    })
    it("supply is always what was bought less what was sold, wherever the tokens went", async () => {
      await s.venue.connect(alice).buy(bond.address, usd(5000)); const n = await bond.totalSupply(); await bond.connect(alice).transfer(bob.address, n.div(3)); await bond.connect(alice).transfer(alice.address, n.div(3))
      await bond.connect(bob).approve(eve.address, n); await bond.connect(eve).transferFrom(bob.address, eve.address, n.div(6)); expect(await bond.totalSupply()).to.equal(n)
      await s.venue.connect(eve).sell(bond.address, n.div(6)); expect(await bond.totalSupply()).to.equal(n.sub(n.div(6)))
    })
    it("nobody sells what they don't have, moves other people's tokens, or makes new ones", async () => {
      await s.venue.connect(alice).buy(bond.address, usd(5000)); const n = await bond.balanceOf(alice.address)
      await expect(s.venue.connect(bob).sell(bond.address, 1)).to.be.reverted; await expect(s.venue.connect(alice).sell(bond.address, n.add(1))).to.be.reverted; await expect(bond.connect(bob).transferFrom(alice.address, bob.address, 1)).to.be.reverted
      for (const x of [bond, t]) { await expect(x.connect(bob).mint(bob.address, 1)).to.be.revertedWith("Only minter"); await expect(x.connect(bob).burn(alice.address, 1)).to.be.revertedWith("Only burner"); await expect(x.connect(bob).setMinter(bob.address)).to.be.revertedWith("not the owner"); await expect(x.connect(bob).setPause(true)).to.be.revertedWith("Only pauser") }
    })
    it("a token that isn't a listed bond can't be traded with the dealer", async () => {
      await expect(s.venue.connect(alice).buy(usdc.address, usd(1))).to.be.revertedWith("bond not listed"); await expect(s.venue.connect(alice).buy(t.address, usd(1))).to.be.revertedWith("bond not listed"); await expect(s.venue.connect(alice).list(t.address, s.feeds[`BOND.${B}`])).to.be.reverted
    })
    it("halted and out-of-date bonds don't trade; a stale mark does until it is too old", async () => {
      const p = await price(); await post(`BOND.${B}`, p, 2); await expect(s.venue.connect(alice).buy(bond.address, usd(100))).to.be.revertedWith("not tradable")
      await post(`BOND.${B}`, p, 1); await s.venue.connect(alice).buy(bond.address, usd(100)); await warp(5 * 86400); await expect(s.venue.connect(alice).sell(bond.address, 1)).to.be.revertedWith("not tradable")
    })
    it("trades of any size, from one millionth of a dollar to nearly a million, never pay out more than they took in", async () => {
      for (const x of [1, 7, 999, 1_000_001, 123_456_789, 990_000_000_000]) {
        const b0 = await usdc.balanceOf(alice.address); await s.venue.connect(alice).buy(bond.address, x); await s.venue.connect(alice).sell(bond.address, await bond.balanceOf(alice.address))
        const back = b0.sub(await usdc.balanceOf(alice.address)); expect(back.toNumber()).to.be.at.least(Math.floor(x * 0.0019))
      }
    })
    // KNOWN: single bonds trade against a test dealer at the last price, so someone who knows the next print can profit.
    // Real bonds need a real dealer's quote or next-price orders like the baskets'. See docs/PLAN.md.
    it("the test dealer can be picked off by someone who knows the next price; the basket can't", async () => {
      const b0 = await cash(alice); await s.venue.connect(alice).buy(bond.address, usd(100_000)); const p = await price(); await post(`BOND.${B}`, p * 1.03); await s.venue.connect(alice).sell(bond.address, await bond.balanceOf(alice.address)); expect(await cash(alice) - b0).to.be.greaterThan(2500)
      const n = await v.orderCount(); await v.connect(bob).placeBuy(usd(100_000)); await warp(60)
      const up = Object.keys(s.bonds).map((x) => `BOND.${x}`); const live = await Promise.all(up.map((x) => price(x))); await s.registry.publish(up.map((x, i) => ({ id: id(x), answer: e8(live[i] * 1.03), status: 0, inputs: 1 })), await now())
      await v.settle(n); near(num(await t.balanceOf(bob.address)) * num(await v.tokenPrice()), 99_900, 20)
    })
  })

  describe("baskets", () => {
    it("leaving one speck of supply doesn't let the first holder take from the next", async () => {
      await buy(eve, 10); await sell(eve, (await t.balanceOf(eve.address)).sub(1)); for (const b of (await v.reserves()).bonds.slice(0, 2)) { await s.venue.connect(eve).buy(b, usd(50_000)); const c = await ethers.getContractAt("IERC20", b); await c.connect(eve).transfer(v.address, await c.balanceOf(eve.address)) }
      const got = await buy(alice, 10_000); near(num(got) * num(await v.tokenPrice()), 9990, 5); const b0 = await cash(alice); await sell(alice, got); near(await cash(alice) - b0, 9980, 6); await backed()
    })
    it("dollars sent to the vault by mistake stay out of the price", async () => {
      await buy(alice, 1000); const p = await v.tokenPrice(); await usdc.connect(eve).transfer(v.address, usd(5000)); expect(await v.tokenPrice()).to.equal(p); await buy(bob, 1000); expect(num(await v.tokenPrice())).to.be.closeTo(num(p), num(p) * 1e-6)
    })
    it("a whale buying and selling around a small holder doesn't cost them anything", async () => {
      await buy(alice, 1000); const p = num(await v.tokenPrice()); for (let i = 0; i < 4; i++) { const n = await buy(eve, 200_000); await sell(eve, n) } expect(num(await v.tokenPrice())).to.be.at.least(p * (1 - 1e-9)); await backed()
    })
    it("many orders waiting for the same price all get that price, whatever the order they settle in", async () => {
      const n = (await v.orderCount()).toNumber(), who = [alice, bob, eve, alice, bob, eve]; for (const u of who) await v.connect(u).placeBuy(usd(1000)); await next()
      for (const i of [3, 0, 5, 1, 4, 2]) await v.connect(eve).settle(n + i); const got = await Promise.all(who.map(async (_, i) => num((await v.getOrder(n + i)).result))); for (const x of got) near(x, got[0], got[0] * 1e-6); await backed()
    })
    it("buying and selling at once in one price only costs the spread", async () => {
      const got = await buy(alice, 10_000), n = await v.orderCount(), b0 = await cash(alice); await v.connect(alice).placeSell(got); await v.connect(alice).placeBuy(usd(5000)); await same(); await v.settle(n); await v.settle(n.add(1)); near(b0 - await cash(alice), 5000 - 9980, 6); await backed()
    })
    it("an order can be settled by anyone but only once, and pays only its owner", async () => {
      const n = await v.orderCount(); await v.connect(alice).placeBuy(usd(1000)); await same(); await v.connect(eve).settle(n); expect(await t.balanceOf(eve.address)).to.equal(0); await expect(v.connect(eve).settle(n)).to.be.reverted; await expect(v.connect(alice).cancel(n)).to.be.reverted
    })
    it("the last holder can redeem everything and the basket starts again", async () => {
      await buy(alice, 5000); await sell(alice, await t.balanceOf(alice.address)); expect(await t.totalSupply()).to.equal(0); near(num(await v.totalValue()), 0, 1e-6); const got = await buy(bob, 1000); near(num(got) * num(await v.tokenPrice()), 999, 1); await backed()
    })
    it("a sanctioned or paused token can't be sent or redeemed, and others are unaffected", async () => {
      await buy(alice, 1000); await buy(bob, 1000); const list = await ethers.getContractAt("SanctionsListMock", s.sanctions.address); await list.addToSanctionsList([alice.address])
      await expect(t.connect(alice).transfer(eve.address, 1)).to.be.revertedWith("sanctioned"); await expect(t.connect(bob).transfer(alice.address, 1)).to.be.revertedWith("sanctioned"); await expect(v.connect(alice).placeSell(1)).to.be.revertedWith("sanctioned"); await sell(bob, await t.balanceOf(bob.address))
      await t.setPause(true); await expect(t.connect(eve).transfer(bob.address, 0)).to.be.revertedWith("paused")
    })
    it("a halt in one bond pauses the basket, and waiting orders can be taken back", async () => {
      await buy(alice, 5000); await post(`BOND.${B}`, await price(), 2); const n = await v.orderCount(); await v.connect(alice).placeSell(await t.balanceOf(alice.address)); await warp(60)
      expect(await v.isReady(n)).to.equal(false); await warp(3600); await v.connect(alice).cancel(n); near(num(await t.balanceOf(alice.address)), num(await t.totalSupply()), 1e-9)
    })
    it("a rebalance during waiting orders treats everyone the same", async () => {
      await buy(alice, 10_000); const n = await v.orderCount(); await v.connect(bob).placeBuy(usd(10_000)); await same(); const w = exactWeights({ "ORCL-2032": 0.5, "ORCL-2055": 0.5 } as any)
      const p0 = num(await v.tokenPrice()); await v.rebalance(w.map(([b]: any) => s.bonds[b]), w.map(([, x]: any) => x)); const p1 = num(await v.tokenPrice()); expect(p1).to.be.within(p0 * 0.997, p0 * 1.0001); await v.settle(n); near(num(await v.tokenPrice()), p1, p1 * 1e-6); await backed()
    })
  })

  describe("prices", () => {
    it("a thief with the publisher's key can't move a price past its limit in one print, or print twice in a row", async () => {
      const reg = s.registry, n = `BOND.${B}`, p = await price(); await expect(post(n, p * 1.11)).to.be.reverted; await expect(post(n, p * 0.89)).to.be.reverted
      await reg.setLimits(id(n), 1000, 30); await warp(60); await post(n, p * 1.09); await expect(post(n, p * 1.18)).to.be.revertedWith("TooSoon"); await warp(30); await post(n, p * 1.18)
      await expect(reg.connect(eve).setLimits(id(n), 10000, 0)).to.be.reverted; await expect(reg.connect(eve).createFeed("X", 1, 1)).to.be.reverted
    })
    it("a price can't be dated in the future or before the last one", async () => {
      const row = [{ id: id(`BOND.${B}`), answer: e8(100), status: 0, inputs: 1 }]; await expect(s.registry.publish(row, (await now()) + 600)).to.be.revertedWith("bad timestamp"); await expect(s.registry.publish(row, (await now()) - 86400 * 30)).to.be.reverted
    })
  })
})
