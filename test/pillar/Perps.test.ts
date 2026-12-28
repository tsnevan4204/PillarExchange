import { ethers } from "hardhat"
import { expect } from "chai"
import { e18, now, num, snapshot, usd, warp } from "./util"
import { MARKET, markAt, NO_EXTRA, OPEN, perpFixture, TPSL, WITHDRAW } from "./perp"

const YEAR = 360 * 86400, near = (a: number, b: number, d = 0.01) => expect(a).to.be.closeTo(b, d)
const SHARE = 0.33333 // the part of the premium that sellers receive
const KEYS = ["markFeed", "spreadFeed", "maxPriceAge", "skewRate", "longInitialMarginRate", "longMaintenanceMarginRate", "shortInitialMarginRate", "shortMaintenanceMarginRate", "shortPremiumShare", "positionFeeRate", "liquidationFeeRate", "jumpPrice", "maxLongPositionSize", "maxShortPositionSize"]
const ev = (r: any, name: string, c: any) => r.logs.map((l: any) => { try { return c.interface.parseLog(l) } catch { return null } })
  .find((x: any) => x?.name === name)?.args

describe("Credit protection perps", () => {
  let f: any, undo: any
  before(async () => { f = await perpFixture(); await f.addLp(f.lp, 1_000_000) })
  beforeEach(async () => { undo = await snapshot(); f.last.mark = [100, 100]; f.last.bp = [100, 100] })
  afterEach(() => undo())
  const conserve = async (badDebt = 0) => {
    const b = await f.books()
    near(b.held, b.collateral + b.cash + b.fees, 0.001)
    near(b.held + badDebt, b.equity + b.value + b.fees, 0.001)
    return b
  }

  describe("profit and loss", () => {
    it("a 100bp widening pays a $10,000 buyer about $420-430, matching the Python CDS maths", async () => {
      for (const [a, b, want] of [[60, 160, 430], [100, 200, 417]]) {
        const back = await snapshot()
        await f.px(markAt(a), a); await f.open(f.buyer, true, 100, 2000); await f.px(markAt(b), b)
        const p = await f.pool.getPosition(f.sub(f.buyer, true))
        near(num(p.pnl), want, 1.5); near(num(p.pnl), 100 * (markAt(b) - markAt(a)), 1e-5)
        await back()
      }
    })
    it("buyer's round trip: profit minus fees and premium lands in the wallet", async () => {
      const b0 = await f.bal(f.buyer)
      await f.open(f.buyer, true, 100, 2000); await f.px(104, 200)
      const r = await f.close(f.buyer, true, 100), x = ev(r, "ClosePosition", f.pool).args
      near(num(x.pnlUsd), 400); near(num(x.feeUsd), 5.2)
      near((await f.bal(f.buyer)) - b0, 400 - 5 - 5.2 + num(x.premiumUsd), 1e-4)
      const s = await f.pool.getSubAccount(f.sub(f.buyer, true)); expect(s.collateral).to.equal(0); expect(s.size).to.equal(0)
      await conserve()
    })
    it("seller gains when the spread tightens and loses when it widens", async () => {
      await f.open(f.seller, false, 100, 5000)
      await f.px(98, 55); near(num((await f.pool.getPosition(f.sub(f.seller, false))).pnl), 200)
      await f.px(103, 170); near(num((await f.pool.getPosition(f.sub(f.seller, false))).pnl), -300)
      const r = await f.close(f.seller, false, 100); near(num(ev(r, "ClosePosition", f.pool).args.pnlUsd), -300)
      await conserve()
    })
    it("adding to a position averages the entry; closing part leaves it", async () => {
      await f.open(f.buyer, true, 100, 5000); await f.px(106, 240); await f.open(f.buyer, true, 50, 0)
      near(num((await f.pool.getSubAccount(f.sub(f.buyer, true))).entryPrice), 102, 1e-9)
      await f.close(f.buyer, true, 60)
      const s = await f.pool.getSubAccount(f.sub(f.buyer, true)); near(num(s.size), 90, 1e-9); near(num(s.entryPrice), 102, 1e-9)
      await conserve()
    })
    it("a rating downgrade alone changes nothing: the market never sees ratings or coupons", async () => {
      const a = await f.pool.getAssetInfo(1); expect(Object.keys(a).some((k) => /rating|coupon/i.test(k))).to.equal(false)
      near(markAt(500) - markAt(400), 400 * 0.01 * 0.88, 0.4) // 1% coupon on both sides of the usual high-yield line
    })
  })

  describe("premium", () => {
    it("a buyer pays the spread, actual/360, plus the imbalance charge", async () => {
      await f.open(f.buyer, true, 1000, 20_000)
      const rate = 0.01 + 0.02 * 1000 / 5000
      near(num((await f.pool.getMarketStatus(1)).premiumRate), rate, 1e-9)
      await warp(YEAR / 4)
      near(num((await f.pool.getPosition(f.sub(f.buyer, true))).premium), -100_000 * rate / 4, 0.05)
    })
    it("a balanced market: sellers receive a third of what buyers pay and the pool the rest", async () => {
      await f.open(f.seller, false, 1000, 40_000); await f.open(f.buyer, true, 1000, 20_000)
      const v0 = (await f.books()).value; await warp(YEAR / 2)
      const b = num((await f.pool.getPosition(f.sub(f.buyer, true))).premium), s = num((await f.pool.getPosition(f.sub(f.seller, false))).premium)
      near(b, -500, 0.05); near(s, 500 * SHARE, 0.15); near((await f.books()).value - v0, 500 * (1 - SHARE), 0.1)
      near(num((await f.pool.getMarketStatus(1)).shortPremiumRate), 0.01 * SHARE, 1e-9)
      await conserve()
    })
    it("the pool earns all the premium on what it covers itself, and its part of the rest", async () => {
      await f.open(f.seller, false, 400, 20_000); await f.open(f.buyer, true, 1000, 20_000)
      const v0 = (await f.books()).value; await warp(YEAR / 2)
      const rate = 0.01 + 0.02 * 600 / 5000
      const due = (100_000 - 40_000 * SHARE) * rate / 2; near((await f.books()).value - v0, due, 0.1); await conserve()
      await f.close(f.buyer, true, 1000); await f.close(f.seller, false, 400); await conserve()
      near((await f.books()).value - v0, due, 0.5)
    })
    it("when only sellers trade, the pool pays them their share and no more", async () => {
      await f.px(100, 500); await f.open(f.seller, false, 1000, 40_000); const v0 = (await f.books()).value; await warp(YEAR / 2)
      const due = 100_000 * (0.05 - 0.02 * 1000 / 5000) * SHARE / 2
      near(num((await f.pool.getPosition(f.sub(f.seller, false))).premium), due, 0.1); near(v0 - (await f.books()).value, due, 0.1)
      const b0 = await f.bal(f.seller), x = ev(await f.close(f.seller, false, 1000), "ClosePosition", f.pool).args; near(num(x.premiumUsd), due, 0.1); near(await f.bal(f.seller) - b0, 40_000 + due - 100, 0.2) // less two fees of 50
      await conserve()
    })
    it("a new share applies from then on, not to premium already earned", async () => {
      await f.open(f.seller, false, 1000, 40_000); await f.open(f.buyer, true, 1000, 20_000); const a0 = await f.pool.getAssetInfo(1), v0 = (await f.books()).value
      const t: any = {}; for (const k of KEYS) t[k] = (a0 as any)[k]
      await warp(YEAR / 4); await f.pool.setMarket(1, { ...t, shortPremiumShare: 100_000 }); near(num((await f.pool.getPosition(f.sub(f.seller, false))).premium), 250 * SHARE, 0.1)
      await warp(YEAR / 4); near(num((await f.pool.getPosition(f.sub(f.seller, false))).premium), 250 * SHARE + 250, 0.1)
      await f.pool.setMarket(1, { ...t, shortPremiumShare: 0 }); await warp(YEAR / 4); near(num((await f.pool.getPosition(f.sub(f.seller, false))).premium), 250 * SHARE + 250, 0.1)
      near(num((await f.pool.getPosition(f.sub(f.buyer, true))).premium), -750, 0.1); near((await f.books()).value - v0, 250 * (1 - SHARE) + 250, 0.2)
      await f.close(f.seller, false, 1000); await f.close(f.buyer, true, 1000); near((await f.books()).value - v0, 250 * (1 - SHARE) + 250, 0.5); await conserve()
      await expect(f.pool.setMarket(1, { ...t, shortPremiumShare: 100_001 })).to.be.revertedWith("SHR")
    })
    it("never goes below zero, however many sellers there are", async () => {
      await f.px(96, 5); await f.open(f.seller, false, 4000, 100_000)
      expect((await f.pool.getMarketStatus(1)).premiumRate).to.equal(0)
      await warp(YEAR); expect((await f.pool.getPosition(f.sub(f.seller, false))).premium).to.equal(0)
    })
    it("updating it often or once gives the same result", async () => {
      await f.open(f.buyer, true, 1000, 20_000); const back = await snapshot()
      await warp(86400 * 30); const once = num((await f.pool.getPosition(f.sub(f.buyer, true))).premium); await back()
      for (let i = 0; i < 30; i++) { await warp(86400); await f.pool.connect(f.third).updatePremium(1) }
      near(num((await f.pool.getPosition(f.sub(f.buyer, true))).premium), once, 0.01)
    })
  })

  describe("prices", () => {
    it("an order can't fill at a price published before it was placed", async () => {
      const n = await f.place(f.buyer, true, 10, { collateral: 200 })
      await expect(f.fill(n)).to.be.revertedWith("OLD"); await f.again(); await f.fill(n)
    })
    it("closing, withdrawing and liquidity orders wait for a new price too", async () => {
      await f.open(f.buyer, true, 10, 500)
      const c = await f.place(f.buyer, true, 5, { flags: MARKET }); await expect(f.fill(c)).to.be.revertedWith("OLD")
      await f.book.connect(f.buyer).placeWithdrawalOrder(f.sub(f.buyer, true), usd(10)); const w = await f.lastId()
      await expect(f.book.connect(f.broker).fillWithdrawalOrder(w)).to.be.revertedWith("OLD")
      await f.book.connect(f.lp).placeLiquidityOrder(usd(1000), true); const l = await f.lastId()
      await expect(f.book.connect(f.broker).fillLiquidityOrder(l)).to.be.revertedWith("OLD")
      await f.again(); await f.fill(c); await f.book.connect(f.broker).fillWithdrawalOrder(w); await f.book.connect(f.broker).fillLiquidityOrder(l)
    })
    it("fills are exactly at the feed price; the keeper supplies none", async () => {
      const n = await f.place(f.buyer, true, 10, { collateral: 200 }); await f.px(101.2345678, 130)
      near(num(ev(await (await f.fill(n)).wait(), "OpenPosition", f.pool).args.assetPrice), 101.2345678, 1e-12)
    })
    it("old prices stop trading and liquidation", async () => {
      await f.open(f.buyer, true, 10, 101)
      const n = await f.place(f.buyer, true, 1, { flags: MARKET, }); await f.again()
      const back = await snapshot(); await f.owner.sendTransaction({ to: f.owner.address })
      await f.book.setOrderTimeout(30 * 86400, 30 * 86400, 300); await warp(4 * 86400 + 60)
      await expect(f.fill(n)).to.be.revertedWith("STL")
      await expect(f.book.connect(f.broker).liquidate(f.sub(f.buyer, true))).to.be.revertedWith("STL"); await back()
    })
    it("a STALE feed allows closing but not opening; a HALTED one allows neither", async () => {
      await f.open(f.buyer, true, 10, 500)
      const o = await f.place(f.buyer, true, 1), c = await f.place(f.buyer, true, 1, { flags: MARKET }), c2 = await f.place(f.buyer, true, 1, { flags: MARKET })
      await f.px(100, 100, 0, 1); await expect(f.fill(o)).to.be.revertedWith("FED"); await f.fill(c)
      await f.px(100, 100, 0, 2); await expect(f.fill(c2)).to.be.revertedWith("FED")
    })
  })

  describe("margin and liquidation", () => {
    it("buyers need 10%, sellers 20%", async () => {
      for (const [u, isLong, short, enough] of [[f.buyer, true, 1000, 1010], [f.seller, false, 2000, 2010]] as any) {
        const a = await f.place(u, isLong, 100, { collateral: short }); await f.again(); await expect(f.fill(a)).to.be.revertedWith("!IM")
        const b = await f.place(u, isLong, 100, { collateral: enough }); await f.again(); await f.fill(b)
      }
    })
    it("buyer is liquidated under 5%, seller under 15%, and not before", async () => {
      await f.open(f.buyer, true, 100, 1010); await f.open(f.seller, false, 100, 2010)
      const B = f.sub(f.buyer, true), S = f.sub(f.seller, false), liq = (s: string) => f.book.connect(f.broker).liquidate(s)
      await f.px(95.2, 5); expect((await f.pool.getPosition(B)).liquidatable).to.equal(false); await expect(liq(B)).to.be.revertedWith("MMS")
      await f.px(94.5, 5); expect((await f.pool.getPosition(B)).liquidatable).to.equal(true)
      const b0 = await f.bal(f.buyer), r = await (await liq(B)).wait(), x = ev(r, "Liquidate", f.pool).args
      near(num(x.pnlUsd), -550); near(num(x.feeUsd), 100 * 94.5 * 0.005); near((await f.bal(f.buyer)) - b0, 1005 - 550 - 47.25, 0.02)
      await f.px(104.2, 210); await expect(liq(S)).to.be.revertedWith("MMS")
      await f.px(104.5, 220); await liq(S); await conserve()
    })
    it("a jump past a seller's margin is absorbed by the pool, and the seller owes nothing more", async () => {
      await f.open(f.seller, false, 100, 2010); const v0 = (await f.books()).value
      await f.px(160, 2000); const b0 = await f.bal(f.seller)
      const x = ev(await (await f.book.connect(f.broker).liquidate(f.sub(f.seller, false))).wait(), "Liquidate", f.pool).args
      near(num(x.pnlUsd), -2005, 0.05); near(num(x.feeUsd), 0); expect(await f.bal(f.seller)).to.equal(b0)
      near((await f.books()).value - v0, 2005, 0.05); await conserve()
    })
    it("unpaid premium can cause a liquidation, and received premium can prevent one", async () => {
      await f.px(100, 1000); await f.open(f.buyer, true, 100, 1010); await f.open(f.seller, false, 100, 2010)
      await warp(YEAR / 2)
      await f.px(100, 1000); expect((await f.pool.getPosition(f.sub(f.buyer, true))).liquidatable).to.equal(false)
      await warp(YEAR / 20); await f.px(100, 1000)
      expect((await f.pool.getPosition(f.sub(f.buyer, true))).liquidatable).to.equal(true)
      await f.book.connect(f.broker).liquidate(f.sub(f.buyer, true))
      await f.px(105, 1000); expect((await f.pool.getPosition(f.sub(f.seller, false))).liquidatable).to.equal(false) // 2005 of margin alone is short of the 2075 needed
      await conserve()
    })
    it("premium larger than the collateral is taken from the profit", async () => {
      await f.px(100, 1000); await f.open(f.buyer, true, 100, 1010); await f.px(130, 1000); await warp(YEAR * 1.5); await f.px(130, 1000)
      const b0 = await f.bal(f.buyer), x = ev(await f.close(f.buyer, true, 100), "ClosePosition", f.pool).args
      expect(-num(x.premiumUsd)).to.be.greaterThan(1005)
      near((await f.bal(f.buyer)) - b0, 3000 + 1005 + num(x.premiumUsd) - num(x.feeUsd), 0.01); await conserve()
    })
    it("withdrawals keep the initial margin; an idle account can be emptied at once", async () => {
      await f.open(f.buyer, true, 100, 2000); const S = f.sub(f.buyer, true)
      const w = async (a: number) => { await f.book.connect(f.buyer).placeWithdrawalOrder(S, usd(a)); const n = await f.lastId(); await f.again(); return f.book.connect(f.broker).fillWithdrawalOrder(n) }
      await expect(w(1000)).to.be.revertedWith("!IM"); await w(990); await conserve()
      await f.book.connect(f.third).depositCollateral(f.sub(f.third, true), usd(50)); const b = await f.bal(f.third)
      await expect(f.book.connect(f.buyer).withdrawAllCollateral(f.sub(f.third, true))).to.be.revertedWith("SND")
      await f.book.connect(f.third).withdrawAllCollateral(f.sub(f.third, true)); near((await f.bal(f.third)) - b, 50, 1e-6)
    })
    it("a bankrupt position can't be closed by its owner to dodge liquidation", async () => {
      await f.open(f.seller, false, 100, 2010); await f.px(125, 800)
      const n = await f.place(f.seller, false, 100, { flags: MARKET }); await f.again(); await expect(f.fill(n)).to.be.revertedWith("M=0")
    })
  })

  describe("orders", () => {
    it("limit orders fill only at the limit or better", async () => {
      const d = (await now()) + 86400, n = await f.place(f.buyer, true, 10, { collateral: 200, price: 99, flags: OPEN, deadline: d })
      await f.px(100, 100); await expect(f.fill(n)).to.be.revertedWith("LMT"); await f.px(98.5, 70); await f.fill(n)
      const s = await f.place(f.seller, false, 10, { collateral: 300, price: 101, flags: OPEN, deadline: d })
      await f.px(100, 100); await expect(f.fill(s)).to.be.revertedWith("LMT"); await f.px(101.5, 130); await f.fill(s)
    })
    it("take-profit and stop-loss are placed on opening, and one cancels the other", async () => {
      const d = (await now()) + 86400, extra = { tpPrice: e18(103), slPrice: e18(98), tpslDeadline: d }
      const n = await f.place(f.buyer, true, 10, { collateral: 200, flags: OPEN | MARKET | TPSL, extra })
      await f.again(); await f.fill(n); expect(await f.book.getOrderCount()).to.equal(2)
      const sl = await f.lastId(), tp = sl.sub(1)
      await f.px(100.5, 100); await expect(f.fill(tp)).to.be.revertedWith("LMT"); await expect(f.fill(sl)).to.be.revertedWith("LMT")
      await f.px(97.5, 60); await f.fill(sl)
      expect(await f.book.getOrderCount()).to.equal(0); expect((await f.pool.getSubAccount(f.sub(f.buyer, true))).size).to.equal(0)
    })
    it("both can be added to an open position, and liquidation clears them", async () => {
      await f.open(f.seller, false, 10, 201); const d = (await now()) + 86400
      await f.place(f.seller, false, 10, { flags: TPSL, deadline: d, extra: { tpPrice: e18(96), slPrice: e18(103), tpslDeadline: d } })
      expect(await f.book.getOrderCount()).to.equal(2); await f.px(108, 300)
      await f.book.connect(f.broker).liquidate(f.sub(f.seller, false)); expect(await f.book.getOrderCount()).to.equal(0)
    })
    it("cancelling returns the money, but only after the cool-down", async () => {
      const b = await f.bal(f.buyer), n = await f.place(f.buyer, true, 10, { collateral: 200 })
      await expect(f.book.connect(f.buyer).cancelOrder(n)).to.be.revertedWith("CLD")
      await expect(f.book.connect(f.broker).cancelOrder(n)).to.be.revertedWith("EXP")
      await expect(f.book.connect(f.third).cancelOrder(n)).to.be.revertedWith("SND")
      await warp(301); await f.book.connect(f.buyer).cancelOrder(n); expect(await f.bal(f.buyer)).to.equal(b)
      await f.book.connect(f.lp).placeLiquidityOrder(usd(500), true); await warp(301); const l = await f.bal(f.lp)
      await f.book.connect(f.lp).cancelOrder(await f.lastId()); near((await f.bal(f.lp)) - l, 500, 1e-6)
    })
    it("expired orders can't fill, and the keeper can clear them", async () => {
      const b = await f.bal(f.buyer), n = await f.place(f.buyer, true, 10, { collateral: 200 }); await warp(4 * 86400 + 60); await f.again()
      await expect(f.fill(n)).to.be.revertedWith("EXP"); await f.book.connect(f.broker).cancelOrder(n); expect(await f.bal(f.buyer)).to.equal(b)
    })
    it("only the owner places orders and only a keeper fills them", async () => {
      await expect(f.book.connect(f.third).placePositionOrder(f.sub(f.buyer, true), 0, e18(1), 0, OPEN | MARKET, 0, NO_EXTRA)).to.be.revertedWith("SND")
      const n = await f.place(f.buyer, true, 10, { collateral: 200 }); await f.again()
      await expect(f.book.connect(f.buyer).fillPositionOrder(n)).to.be.revertedWith("BKR")
      await expect(f.book.connect(f.buyer).liquidate(f.sub(f.buyer, true))).to.be.revertedWith("BKR")
      await expect(f.pool.connect(f.buyer).openPosition(f.sub(f.buyer, true), e18(1), 0)).to.be.revertedWith("BOK")
      await expect(f.pool.connect(f.buyer).removeLiquidity(f.buyer.address, 1, 0)).to.be.revertedWith("BOK")
    })
    it("bad orders are refused when placed", async () => {
      const d = (await now()) + 86400
      await expect(f.place(f.buyer, true, 0)).to.be.revertedWith("S=0"); await expect(f.place(f.buyer, true, 1.005)).to.be.revertedWith("LOT")
      await expect(f.place(f.buyer, true, 1, { price: 100 })).to.be.revertedWith("P!0")
      await expect(f.place(f.buyer, true, 1, { flags: OPEN, price: 100, deadline: 1 })).to.be.revertedWith("D<0")
      await expect(f.place(f.buyer, true, 1, { flags: OPEN, price: 100, deadline: d + 86400 * 40 })).to.be.revertedWith("DTL")
      await expect(f.place(f.buyer, true, 1, { flags: TPSL, deadline: d, extra: { tpPrice: 0, slPrice: 1, tpslDeadline: d } })).to.be.revertedWith("TPSL")
      const bad = f.sub(f.buyer, true).replace(/^(0x.{40})00/, "$101")
      await expect(f.book.connect(f.buyer).placePositionOrder(bad, 0, e18(1), 0, OPEN | MARKET, 0, NO_EXTRA)).to.be.revertedWith("LST")
    })
    it("pausing stops position and liquidity orders", async () => {
      await f.book.pause(true, true)
      await expect(f.place(f.buyer, true, 1)).to.be.revertedWith("POP")
      await expect(f.book.connect(f.lp).placeLiquidityOrder(usd(5), true)).to.be.revertedWith("LOP")
    })
  })

  describe("liquidity", () => {
    it("the LP token price rises with trader losses and premium, and falls with trader profits", async () => {
      const p0 = (await f.books()).price; near(p0, 1.001001, 1e-5) // the first deposit's 0.1% fee stays in the pool
      await f.open(f.buyer, true, 1000, 20_000); await f.px(103, 100); near((await f.books()).value, 1_000_000 - 3000, 1)
      await f.px(98, 100); near((await f.books()).value, 1_000_000 + 2000, 1); await conserve()
    })
    it("a new LP neither gains nor costs the others", async () => {
      await f.open(f.buyer, true, 1000, 20_000); await f.px(103, 170); const p = (await f.books()).price
      await f.addLp(f.third, 500_000); const q = (await f.books()).price
      expect(q).to.be.greaterThan(p); near(q, p, 0.0005)
      const got = await f.lpToken.balanceOf(f.third.address), b = await f.bal(f.third); await f.removeLp(f.third, got)
      // 0.1% on the way in, of which a third comes back as their share of the pool; 0.1% on the way out
      near((await f.bal(f.third)) - b, (500_000 - 500 * 2 / 3) * 0.999, 5)
      await conserve()
    })
    it("LPs can't withdraw money the pool may need to pay buyers", async () => {
      await f.open(f.buyer, true, 3000, 60_000); const all = await f.lpToken.balanceOf(f.lp.address)
      await f.book.connect(f.lp).placeLiquidityOrder(all.div(5), false); const n = await f.lastId(); await f.again()
      await expect(f.book.connect(f.broker).fillLiquidityOrder(n)).to.be.revertedWith("CAP")
      await f.removeLp(f.lp, all.div(20)); await f.close(f.buyer, true, 3000); await f.removeLp(f.lp, all.div(2)); await conserve()
    })
    it("the last LP can leave, and the pool starts again", async () => {
      await f.removeLp(f.lp, await f.lpToken.balanceOf(f.lp.address)); expect((await f.pool.getPool()).lpSupply).to.equal(e18(1)) // the locked token
      await f.addLp(f.third, 1000); near(num(await f.lpToken.balanceOf(f.third.address)) * (await f.books()).price, 999, 1)
    })
    it("trading fees go to the vault, not the LPs", async () => {
      const v = (await f.books()).value; await f.open(f.buyer, true, 100, 2000); near((await f.books()).value, v, 0.01)
      await f.pool.connect(f.third).withdrawCollectedFee(); near(num(await f.usdc.balanceOf(f.vault.address), 6), 5, 1e-4); await conserve()
    })
  })

  describe("exposure limits", () => {
    it("one issuer's default can't be allowed to cost more than 20% of the pool", async () => {
      const small = await perpFixture(); await small.addLp(small.lp, 100_000)
      const n = await small.place(small.buyer, true, 340, { collateral: 10_000 }); await small.again(); await expect(small.fill(n)).to.be.revertedWith("CAP")
      await small.open(small.buyer, true, 330, 10_000)
      const s = await small.pool.getMarketStatus(1); near(num(s.worstLoss), 330 * 60, 0.01); near(num(s.worstLossLimit), 20_000, 5)
      // selling protection takes nothing away from buyers' cover, so it is still allowed
      await small.open(small.seller, false, 300, 10_000)
      const m = await small.place(small.seller, false, 200, { collateral: 10_000 }); await small.again(); await expect(small.fill(m)).to.be.revertedWith("CAP")
    })
    it("each market has a size limit per side", async () => {
      await f.addLp(f.third, 5_000_000)
      const n = await f.place(f.buyer, true, 5000.01, { collateral: 100_000 }); await f.again(); await expect(f.fill(n)).to.be.revertedWith("MAX")
      const m = await f.place(f.seller, false, 5000.01, { collateral: 200_000 }); await f.again(); await expect(f.fill(m)).to.be.revertedWith("MAX")
    })
  })

  describe("default", () => {
    const setup = async () => {
      await f.open(f.buyer, true, 1000, 15_000); await f.open(f.seller, false, 1000, 21_000); await f.open(f.third, true, 500, 8_000)
      await f.open(f.buyer, true, 100, 2000, 2)
    }
    it("at 40% recovery buyers are paid in full, sellers lose only their margin, and the pool stays inside its limit", async () => {
      await setup(); const s = await f.pool.getMarketStatus(1), v0 = (await f.books()).value, b0 = await f.bal(f.buyer), t0 = await f.bal(f.third), s0 = await f.bal(f.seller)
      await f.pool.haltMarket(1); await f.pool.settleMarket(1, 40_000)
      near(num((await f.pool.getMarketStatus(1)).price), 160, 1e-9)
      for (const x of [f.sub(f.buyer, true), f.sub(f.third, true), f.sub(f.seller, false)]) await f.pool.connect(f.lp).settlePosition(x)
      near((await f.bal(f.buyer)) - b0, 60_000 + 15_000 - 50, 1); near((await f.bal(f.third)) - t0, 30_000 + 8_000 - 25, 1)
      expect(await f.bal(f.seller)).to.equal(s0)
      const loss = v0 - (await f.books()).value
      near(loss, 90_000 - 20_950, 2); expect(loss).to.be.lessThan(num(s.worstLossLimit)); await conserve()
      await expect(f.pool.settlePosition(f.sub(f.buyer, true))).to.be.revertedWith("S=0")
    })
    it("a halt freezes trades, liquidations, premium and all LP money", async () => {
      await setup(); const n = await f.place(f.buyer, true, 1, { flags: MARKET }), o = await f.place(f.third, true, 1)
      await f.book.connect(f.lp).placeLiquidityOrder(e18(1000), false); const l = await f.lastId()
      await f.pool.haltMarket(1); await f.px(140, 1500); await f.again(1)
      await expect(f.fill(n)).to.be.revertedWith("HLT"); await expect(f.fill(o)).to.be.revertedWith("HLT")
      await expect(f.book.connect(f.broker).liquidate(f.sub(f.seller, false))).to.be.revertedWith("HLT")
      await expect(f.book.connect(f.broker).fillLiquidityOrder(l)).to.be.revertedWith("HLT")
      await expect(f.pool.settlePosition(f.sub(f.buyer, true))).to.be.revertedWith("!ST")
      const p = (await f.pool.getPosition(f.sub(f.buyer, true))).premium; await warp(YEAR); expect((await f.pool.getPosition(f.sub(f.buyer, true))).premium).to.equal(p)
      await f.close(f.buyer, true, 100, 2) // the other market is unaffected
    })
    it("a false alarm resumes with no premium for the time halted", async () => {
      await setup(); await f.pool.haltMarket(1); const p = num((await f.pool.getPosition(f.sub(f.buyer, true))).premium)
      await warp(86400 * 90); await f.pool.resumeMarket(1); near(num((await f.pool.getPosition(f.sub(f.buyer, true))).premium), p, 0.01)
      await f.close(f.buyer, true, 1000); await conserve()
    })
    it("LPs stay in until every settled position has been paid", async () => {
      await setup(); await f.pool.haltMarket(1); await f.pool.settleMarket(1, 40_000)
      await f.book.connect(f.lp).placeLiquidityOrder(e18(1000), false); const l = await f.lastId(); await f.again(1)
      await expect(f.book.connect(f.broker).fillLiquidityOrder(l)).to.be.revertedWith("SET")
      for (const x of [f.sub(f.buyer, true), f.sub(f.third, true), f.sub(f.seller, false)]) await f.pool.settlePosition(x)
      await f.book.connect(f.broker).fillLiquidityOrder(l)
    })
    it("if the losses are larger than the pool, the owner can add money so that everyone is still paid", async () => {
      const g = await perpFixture(); await g.pool.setNumbers(0, 100_000); await g.addLp(g.lp, 50_000)
      await g.open(g.buyer, true, 600, 10_000); await g.pool.haltMarket(1); await g.pool.settleMarket(1, 10_000) // owes 54,000
      const B = g.sub(g.buyer, true)
      await expect(g.pool.settlePosition(B)).to.be.revertedWith("LIQ")
      await g.book.connect(g.third).placeLiquidityOrder(usd(10_000), true); const l = await g.lastId(); await g.again(1)
      await expect(g.book.connect(g.broker).fillLiquidityOrder(l)).to.be.revertedWith("SET") // nobody else can help
      await g.usdc.mint(g.owner.address, usd(5_000)); await g.usdc.approve(g.pool.address, usd(5_000))
      await g.usdc.connect(g.third).approve(g.pool.address, usd(5_000)); await expect(g.pool.connect(g.third).addFunds(usd(5_000))).to.be.reverted
      await g.pool.addFunds(usd(5_000)); const b0 = await g.bal(g.buyer); await g.pool.settlePosition(B)
      near((await g.bal(g.buyer)) - b0, 54_000 + 10_000 - 30, 2)
      const b = await g.books(); near(b.held, b.collateral + b.cash + b.fees, 0.001); near(b.held, b.equity + b.value + b.fees, 0.001)
    })
    it("only the owner settles, in two steps, once", async () => {
      await expect(f.pool.settleMarket(1, 40_000)).to.be.revertedWith("!HT")
      await f.pool.setMaintainer(f.third.address)
      await expect(f.pool.connect(f.buyer).haltMarket(1)).to.be.revertedWith("S!M"); await f.pool.connect(f.third).haltMarket(1)
      await expect(f.pool.connect(f.third).settleMarket(1, 40_000)).to.be.reverted; await expect(f.pool.connect(f.third).resumeMarket(1)).to.be.reverted
      await expect(f.pool.settleMarket(1, 100_001)).to.be.revertedWith("R>1")
      await f.pool.settleMarket(1, 40_000)
      await expect(f.pool.resumeMarket(1)).to.be.revertedWith("!HT"); await expect(f.pool.settleMarket(1, 1)).to.be.revertedWith("!HT")
    })
  })

  describe("admin", () => {
    it("market terms are checked", async () => {
      const a = await f.pool.getAssetInfo(1), t: any = {}
      for (const k of KEYS) t[k] = a[k]
      await f.pool.setMarket(1, t)
      await expect(f.pool.setMarket(1, { ...t, longMaintenanceMarginRate: 10000 })).to.be.revertedWith("MGN")
      await expect(f.pool.setMarket(1, { ...t, jumpPrice: e18(99) })).to.be.revertedWith("JMP")
      await expect(f.pool.setMarket(1, { ...t, positionFeeRate: 10001 })).to.be.revertedWith("F>1")
      await expect(f.pool.setMarket(0, t)).to.be.revertedWith("LST"); await expect(f.pool.setMarket(9, t)).to.be.revertedWith("LST")
      await expect(f.pool.connect(f.third).setMarket(1, t)).to.be.reverted; await expect(f.pool.connect(f.third).setNumbers(1, 1)).to.be.reverted
      await expect(f.pool.initialize(f.usdc.address, f.usdc.address, f.usdc.address)).to.be.reverted
    })
  })

  it("random trading never creates or destroys money", async () => {
    let seed = 5; const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647)
    let bp = [100, 300], bad = 0, done: any = {}
    for (let i = 0; i < 170; i++) {
      const u = [f.buyer, f.seller, f.third][Math.floor(rnd() * 3)], isLong = rnd() < 0.5, m = rnd() < 0.5 ? 1 : 2, S = f.sub(u, isLong, m), r = rnd()
      const size = num((await f.pool.getSubAccount(S)).size)
      let act = "open"
      try {
        if (r < 0.4) { const n = 1 + Math.floor(rnd() * 300); await f.open(u, isLong, n, Math.floor(n * 100 * ((isLong ? 0.09 : 0.19) + rnd() * 0.12)), m) }
        else if (r < 0.65) { act = "close"; if (!size) continue; await f.close(u, isLong, rnd() < 0.4 ? size : Math.max(0.01, Math.floor(size * rnd() * 100) / 100), m, rnd() < 0.5 ? MARKET : MARKET | WITHDRAW) }
        else if (r < 0.75) { act = "lp"; if (rnd() < 0.5) await f.addLp(f.lp, 1000 + Math.floor(rnd() * 50_000)); else await f.removeLp(f.lp, (await f.lpToken.balanceOf(f.lp.address)).mul(Math.floor(rnd() * 10) + 1).div(100)) }
        else {
          act = "price"; if (rnd() < 0.3) await warp(Math.floor(rnd() * 86400 * 40))
          const k = m - 1; bp[k] = Math.min(1500, Math.max(3, bp[k] * Math.exp((rnd() - 0.5) * (rnd() < 0.1 ? 1.6 : 0.5)))); await f.px(100 + (bp[k] - 100) * 0.04, bp[k], k)
          for (const s of f.subs()) {
            const p = await f.pool.getPosition(s); if (!p.liquidatable) continue
            await f.again(0); await f.again(1); const q = await f.pool.getPosition(s); if (!q.liquidatable) continue
            await f.book.connect(f.broker).liquidate(s); done.liq = (done.liq ?? 0) + 1; if (q.equity.lt(0)) done.bankrupt = (done.bankrupt ?? 0) + 1
          }
        }
        done[act] = (done[act] ?? 0) + 1
      } catch (e: any) { if (!/!IM|FEE|CAP|MAX|M=0|!MM|LIQ/.test(e.message)) throw e; done.refused = (done.refused ?? 0) + 1 }
      if (i % 5 === 0) await conserve()
    }
    await conserve()
    for (const k of ["open", "close", "lp", "price", "liq", "bankrupt", "refused"]) expect(done[k], JSON.stringify(done)).to.be.greaterThan(0)
    // close everything: what is left belongs to the LPs and the vault
    for (const m of [1, 2]) for (const u of [f.buyer, f.seller, f.third]) for (const isLong of [true, false]) {
      const S = f.sub(u, isLong, m), s = await f.pool.getSubAccount(S); if (!s.size.isZero()) await f.close(u, isLong, num(s.size), m)
    }
    const b = await conserve(); near(b.collateral, b.equity, 1e-6); near(b.value, b.cash, 1e-6)
  })
})
