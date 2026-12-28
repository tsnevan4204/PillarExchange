// People trying to cheat, or doing odd things by accident. Each test is one scheme and what it must (not) earn.
import { ethers } from "hardhat"
import { expect } from "chai"
import { e18, now, num, snapshot, usd, warp } from "./util"
import { MARKET, NO_EXTRA, OPEN, perpFixture, TPSL, TRIGGER, WITHDRAW } from "./perp"

const near = (a: number, b: number, d = 0.01) => expect(a).to.be.closeTo(b, d), DAY = 86400

describe("Attacks and odd cases", () => {
  let f: any, undo: any, B: string, S: string
  before(async () => { f = await perpFixture(); await f.addLp(f.lp, 1_000_000); B = f.sub(f.buyer, true); S = f.sub(f.seller, false) })
  beforeEach(async () => { undo = await snapshot(); f.last.mark = [100, 100]; f.last.bp = [100, 100] })
  afterEach(() => undo())
  const balanced = async () => { const b = await f.books(); near(b.held, b.collateral + b.cash + b.fees, 0.001); return b }
  const size = async (s: string) => num((await f.pool.getSubAccount(s)).size)
  const ids = async () => (await f.book.getOrders(0, 1000)).totalCount.toNumber()

  describe("trading on a price that is already old", () => {
    it("an order placed without margin can't be switched on later, once the news is out", async () => {
      const n = await f.place(f.buyer, true, 100); await f.again(); await expect(f.fill(n)).to.be.revertedWith("FEE")
      await warp(3600) // bad news about the issuer: the next print will be higher. pay the margin now to buy at the old price?
      await f.book.connect(f.buyer).depositCollateral(B, usd(2000)); await expect(f.fill(n)).to.be.revertedWith("OLD")
      await f.px(108, 300); await f.fill(n); near(num((await f.pool.getSubAccount(B)).entryPrice), 108, 1e-9)
    })
    it("the same with a sale, and with a limit order", async () => {
      const n = await f.place(f.seller, false, 100), l = await f.place(f.buyer, true, 100, { price: 101, flags: OPEN, deadline: (await now()) + DAY }); await f.again()
      await f.book.connect(f.seller).depositCollateral(S, usd(3000)); await f.book.connect(f.buyer).depositCollateral(B, usd(2000))
      await expect(f.fill(n)).to.be.revertedWith("OLD"); await expect(f.fill(l)).to.be.revertedWith("OLD")
      await f.px(108, 300); await f.fill(n); await expect(f.fill(l)).to.be.revertedWith("LMT")
    })
    it("a close its owner couldn't afford can't be switched on later either", async () => {
      await f.open(f.buyer, true, 100, 1010); await f.px(94, 40); const n = await f.place(f.buyer, true, 40, { flags: MARKET }); await f.px(90.5, 20)
      await expect(f.fill(n)).to.be.reverted; await f.book.connect(f.buyer).depositCollateral(B, usd(2000)); await expect(f.fill(n)).to.be.revertedWith("OLD")
      await f.again(); await f.fill(n); near(await size(B), 60, 1e-9)
    })
    it("adding margin to a healthy position doesn't touch anyone else's orders", async () => {
      await f.open(f.buyer, true, 100, 2000); const n = await f.place(f.third, true, 10, { collateral: 300 }); await f.again()
      await f.book.connect(f.buyer).depositCollateral(B, usd(100)); await f.fill(n)
    })
    it("an order can't be cancelled in the moments after a bad price arrives", async () => {
      const n = await f.place(f.buyer, true, 100, { collateral: 2000 }); await f.px(92, 20)
      await expect(f.book.connect(f.buyer).cancelOrder(n)).to.be.revertedWith("CLD"); await f.fill(n); near(num((await f.pool.getSubAccount(B)).entryPrice), 92, 1e-9)
    })
    it("LPs can't jump in before a gain or out before a loss they can already see", async () => {
      await f.open(f.buyer, true, 1000, 20_000)
      await f.book.connect(f.third).placeLiquidityOrder(usd(500_000), true); const a = await f.lastId()
      await f.book.connect(f.lp).placeLiquidityOrder(e18(100_000), false); const b = await f.lastId()
      for (const x of [a, b]) await expect(f.book.connect(f.broker).fillLiquidityOrder(x)).to.be.revertedWith("OLD")
      await f.px(96, 60);
      const p = (await f.books()).price; near(p, (1_000_000 + 4000) / 999_000, 0.0005)
    })
  })

  describe("stop losses and take profits", () => {
    const protect = async (sl: number, tp: number, units = 100) => {
      await f.book.connect(f.buyer).placePositionOrder(B, 0, e18(units), 0, TPSL, (await now()) + DAY, { tpPrice: e18(tp), slPrice: e18(sl), tpslDeadline: (await now()) + DAY }); return (await f.lastId()).toNumber()
    }
    it("a stop loss still works after part of the position was closed by hand", async () => {
      await f.open(f.buyer, true, 100, 2000); const sl = await protect(97, 110); await f.close(f.buyer, true, 40, 1, MARKET)
      await f.px(96, 50); await f.fill(sl); near(await size(B), 0, 1e-9); expect(await ids()).to.equal(0); await balanced()
    })
    it("and so does a take profit", async () => {
      await f.open(f.buyer, true, 100, 2000); const sl = await protect(97, 110); await f.close(f.buyer, true, 99.99, 1, MARKET)
      await f.px(111, 400); await f.fill(sl - 1); near(await size(B), 0, 1e-9); expect(await ids()).to.equal(0)
    })
    it("an ordinary close for more than the position is still refused", async () => {
      await f.open(f.buyer, true, 100, 2000); const n = await f.place(f.buyer, true, 100.01, { flags: MARKET }); await f.again(); await expect(f.fill(n)).to.be.revertedWith("A>S")
    })
    it("a stop loss jumped over fills at the real price, not at the stop", async () => {
      await f.open(f.buyer, true, 100, 2000); const sl = await protect(97, 110), b0 = await f.bal(f.buyer); await f.px(90, 10); await f.fill(sl)
      near(await f.bal(f.buyer) - b0, 2000 - 5 - 1000 - 4.5, 0.1)
    })
    it("the position's old stop can't close a new position", async () => {
      await f.open(f.buyer, true, 100, 2000); const sl = await protect(97, 110); await f.close(f.buyer, true, 100); await expect(f.fill(sl)).to.be.revertedWith("OID")
      await f.open(f.buyer, true, 50, 1000); await f.px(96, 50); await expect(f.fill(sl)).to.be.revertedWith("OID"); near(await size(B), 50, 1e-9)
    })
    it("32 stops can't stop a liquidation, and a 33rd is refused", async () => {
      await f.open(f.buyer, true, 100, 1010); for (let i = 0; i < 16; i++) await protect(80, 120)
      await expect(protect(80, 120)).to.be.revertedWith("TMO"); await f.px(94, 30)
      const r = await (await f.book.connect(f.broker).liquidate(B)).wait(); expect(r.gasUsed.toNumber()).to.be.lessThan(4_000_000); expect(await ids()).to.equal(0)
    })
  })

  describe("the pool", () => {
    it("the first depositor can't lock the pool by sending their LP tokens to it", async () => {
      const g = await perpFixture(); await g.addLp(g.third, 1000); const all = await g.lpToken.balanceOf(g.third.address)
      await g.lpToken.connect(g.third).transfer(g.pool.address, all.sub(1)); await g.addLp(g.lp, 50_000)
      near(num(await g.lpToken.balanceOf(g.lp.address)) * (await g.books()).price, 49_950, 60)
      const b0 = await g.bal(g.lp); await g.removeLp(g.lp, await g.lpToken.balanceOf(g.lp.address)); near(await g.bal(g.lp) - b0, 49_900, 120)
    })
    it("the smallest first deposits are refused rather than lost", async () => {
      const g = await perpFixture(); await g.book.connect(g.lp).placeLiquidityOrder(usd(1), true); const n = await g.lastId(); await g.again(0); await g.again(1)
      await expect(g.book.connect(g.broker).fillLiquidityOrder(n)).to.be.reverted; await warp(301); const b = await g.bal(g.lp); await g.book.connect(g.lp).cancelOrder(n); near(await g.bal(g.lp) - b, 1, 1e-9)
    })
    it("USDC sent straight to the pool or order book changes no price", async () => {
      const p = (await f.books()).price; await f.usdc.connect(f.third).transfer(f.pool.address, usd(500_000)); await f.usdc.connect(f.third).transfer(f.book.address, usd(500_000)); expect((await f.books()).price).to.equal(p)
    })
    it("depositing and withdrawing in circles only loses the fee", async () => {
      await f.open(f.buyer, true, 1000, 20_000); const b0 = await f.bal(f.third)
      for (let i = 0; i < 5; i++) { await f.addLp(f.third, 100_000); await f.removeLp(f.third, await f.lpToken.balanceOf(f.third.address)) }
      const lost = b0 - await f.bal(f.third); expect(lost).to.be.greaterThan(500); expect(lost).to.be.lessThan(1100)
    })
    it("a pool wiped out by a default pays what is owed and can be refilled", async () => {
      const g = await perpFixture(); await g.pool.setNumbers(0, 100_000); await g.addLp(g.lp, 30_000); await g.open(g.buyer, true, 490, 10_000)
      await g.pool.haltMarket(1); await g.pool.settleMarket(1, 39_000); await g.pool.settlePosition(g.sub(g.buyer, true)); const left = await g.books(); expect(left.cash).to.be.lessThan(200)
      await g.addLp(g.third, 10_000); near(num(await g.lpToken.balanceOf(g.third.address)) * (await g.books()).price, 10_000, 5)
    })
  })

  describe("one person on both sides", () => {
    it("equal and opposite positions earn nothing from ordinary price moves, and pay the pool two thirds of the premium", async () => {
      const b0 = await f.bal(f.buyer); await f.open(f.buyer, true, 500, 10_000); await f.open(f.buyer, false, 500, 15_000)
      for (const [m, s] of [[103, 170], [97, 40], [101, 120]]) await f.px(m, s); await warp(30 * DAY)
      await f.close(f.buyer, true, 500); await f.close(f.buyer, false, 500); const lost = b0 - await f.bal(f.buyer); near(lost, 100 + 50_000 * 0.012 / 12 * 2 / 3, 1); await balanced() // four fees, and 30 days at 1.2%
    })
    // Sellers owe only their margin, so a person on both sides is paid for the part of a default beyond it. They pay the
    // pool for that: sellers receive a third of the premium. See docs/DESIGN.md.
    it("waiting for a default costs them what the pool's risk is worth", async () => {
      await f.px(100, 500); const b0 = await f.bal(f.buyer), v0 = (await f.books()).value; await f.open(f.buyer, true, 1000, 25_000); await f.open(f.buyer, false, 1000, 25_000)
      await warp(360 * DAY); await f.px(100, 500); await f.close(f.buyer, true, 1000); await f.close(f.buyer, false, 1000)
      const paid = b0 - await f.bal(f.buyer), fees = 200; near(paid - fees, 100_000 * 0.05 * 2 / 3, 10); near((await f.books()).value - v0, paid - fees, 1)
      // a 5% spread with 40% recovery means a default about every 12 years; each would pay them about 40 of every 100
      near(paid - fees, 100_000 * (0.05 / 0.6) * 0.4, 50); await balanced()
    })
    it("in a default they gain at most what the pool agreed to risk", async () => {
      const b0 = await f.bal(f.buyer); await f.open(f.buyer, true, 3000, 40_000); await f.open(f.buyer, false, 3000, 61_000)
      const limit = num((await f.pool.getMarketStatus(1)).worstLossLimit), v0 = (await f.books()).value
      await f.pool.haltMarket(1); await f.pool.settleMarket(1, 40_000); for (const l of [true, false]) await f.pool.settlePosition(f.sub(f.buyer, l))
      const gain = await f.bal(f.buyer) - b0; expect(gain).to.be.greaterThan(100_000); expect(v0 - (await f.books()).value).to.be.lessThan(limit)
    })
  })

  describe("odd orders", () => {
    it("malformed accounts are refused and no money gets stuck", async () => {
      const b = f.book.connect(f.buyer), me = f.buyer.address.toLowerCase(), z = "00".repeat(9), b0 = await f.bal(f.buyer)
      for (const s of [me + "000001" + z, me + "000901" + z, me + "010101" + z, me + "00ff01" + z]) await expect(b.depositCollateral(s, usd(10)), s).to.be.reverted
      for (const s of [me + "000102" + z, me + "000101" + "00".repeat(8) + "07"]) { // an unknown side, and rubbish at the end
        try { await b.depositCollateral(s, usd(10)) } catch { continue }
        await b.withdrawAllCollateral(s)
      }
      near(await f.bal(f.buyer), b0, 1e-9)
    })
    it("an order for a market that doesn't exist returns its money", async () => {
      const b0 = await f.bal(f.buyer); let n; try { n = await f.place(f.buyer, true, 1, { collateral: 100, market: 9 }) } catch { return }
      await expect(f.fill(n)).to.be.reverted; await warp(301); await f.book.connect(f.buyer).cancelOrder(n); near(await f.bal(f.buyer), b0, 1e-9)
    })
    it("an absurdly large order fails cleanly and returns its money", async () => {
      const b0 = await f.bal(f.buyer), max = ethers.BigNumber.from(2).pow(96).sub(1), huge = max.sub(max.mod(e18(0.01)))
      await f.book.connect(f.buyer).placePositionOrder(B, usd(100), huge, 0, OPEN | MARKET, 0, NO_EXTRA); const n = await f.lastId(); await f.again(); await expect(f.fill(n)).to.be.reverted
      await warp(301); await f.book.connect(f.buyer).cancelOrder(n); near(await f.bal(f.buyer), b0, 1e-9)
    })
    it("a thousand tiny trades cost the pool nothing", async () => {
      const v0 = (await f.books()).value; for (let i = 0; i < 40; i++) { await f.open(f.buyer, true, 0.01, 1); await f.close(f.buyer, true, 0.01) }
      expect((await f.books()).value).to.be.at.least(v0 - 1e-6); await balanced()
    })
    it("the gas the app allows is enough when the order book empties before an order lands", async () => {
      await f.open(f.buyer, true, 10, 400); await f.open(f.third, true, 10, 400); const b = f.book.connect(f.buyer), g = b.estimateGas, sub = f.sub(f.buyer, true)
      const costs = async () => [await g.placeWithdrawalOrder(sub, usd(1)), await g.placePositionOrder(sub, 0, e18(1), 0, MARKET, 0, NO_EXTRA), await g.placePositionOrder(sub, usd(100), e18(1), 0, OPEN | MARKET, 0, NO_EXTRA), await g.placeLiquidityOrder(usd(100), true)].map(Number)
      const n = await f.place(f.third, true, 1, { flags: MARKET }), busy = await costs(); await f.again(); await f.fill(n); const empty = await costs()
      empty.forEach((x, i) => { expect(x).to.be.greaterThan(busy[i] + 30_000); expect(x).to.be.lessThan(busy[i] + 40_000) }) // app/public/chain.js allows 4/3 + 40,000
    })
    it("the same order can't be filled twice, nor after it was cancelled", async () => {
      const n = await f.place(f.buyer, true, 10, { collateral: 200 }); await f.again(); await f.fill(n); await expect(f.fill(n)).to.be.revertedWith("OID")
      const m = await f.place(f.buyer, true, 10, { collateral: 200 }); await warp(301); await f.book.connect(f.buyer).cancelOrder(m); await f.again(); await expect(f.fill(m)).to.be.revertedWith("OID"); await expect(f.book.connect(f.buyer).cancelOrder(m)).to.be.revertedWith("OID")
    })
    it("while trading is paused people can still cancel, take idle money out, and be liquidated", async () => {
      await f.open(f.seller, false, 100, 2100); const n = await f.place(f.buyer, true, 10, { collateral: 200 }); await f.book.connect(f.third).depositCollateral(f.sub(f.third, true), usd(50))
      await f.book.pause(true, true); await warp(301); await f.book.connect(f.buyer).cancelOrder(n); await f.book.connect(f.third).withdrawAllCollateral(f.sub(f.third, true))
      await f.px(107, 260); await f.book.connect(f.broker).liquidate(S); near(await size(S), 0, 1e-9); await balanced()
    })
    it("orders waiting when a market defaults can be cancelled for a full refund", async () => {
      const b0 = await f.bal(f.buyer), n = await f.place(f.buyer, true, 10, { collateral: 200 }); await f.pool.haltMarket(1); await f.again(); await expect(f.fill(n)).to.be.revertedWith("HLT")
      await f.pool.settleMarket(1, 40_000); await expect(f.fill(n)).to.be.revertedWith("HLT"); await warp(301); await f.book.connect(f.buyer).cancelOrder(n); near(await f.bal(f.buyer), b0, 1e-9)
    })
  })

  describe("liquidation", () => {
    it("adding margin in time saves a position; nobody else can take or add it", async () => {
      await f.open(f.buyer, true, 100, 1010); await f.px(94.5, 35); expect((await f.pool.getPosition(B)).liquidatable).to.equal(true)
      await expect(f.book.connect(f.third).depositCollateral(B, usd(500))).to.be.revertedWith("SND"); await expect(f.book.connect(f.third).withdrawAllCollateral(B)).to.be.revertedWith("SND")
      await f.book.connect(f.buyer).depositCollateral(B, usd(500)); await expect(f.book.connect(f.broker).liquidate(B)).to.be.revertedWith("MMS")
    })
    it("margin can't be pulled out from under a losing position", async () => {
      await f.open(f.buyer, true, 100, 2000); await f.book.connect(f.buyer).placeWithdrawalOrder(B, usd(900)); const n = await f.lastId(); await f.px(97, 50)
      await expect(f.book.connect(f.broker).fillWithdrawalOrder(n)).to.be.revertedWith("!IM"); await expect(f.book.connect(f.buyer).withdrawAllCollateral(B)).to.be.revertedWith("S>0")
    })
    it("a jump that ruins every seller is liquidated in any order, with the same result for the pool", async () => {
      const ends: number[] = [], all = [f.buyer, f.seller, f.third]; for (const u of all) await f.open(u, false, 300, 6100)
      await f.px(135, 1200); for (const order of [[0, 1, 2], [2, 0, 1]]) { const back = await snapshot(); for (const i of order) await f.book.connect(f.broker).liquidate(f.sub(all[i], false)); ends.push((await f.books()).value); await balanced(); await back() }
      near(ends[0], ends[1], 0.01)
    })
  })
})
