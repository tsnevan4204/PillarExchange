// One- or two-market setup with prices the test controls.
import { ethers } from "hardhat"
import { deployPerps, make, sent } from "../../scripts/system"
import { e18, e8, id, now, num, usd, warp } from "./util"
import marks from "./marks.json"

export const markAt = (bp: number): number => (marks as any)[bp]
export const OPEN = 0x80, MARKET = 0x40, WITHDRAW = 0x20, TRIGGER = 0x10, TPSL = 0x08
export const NO_EXTRA = { tpPrice: 0, slPrice: 0, tpslDeadline: 0 }

export async function perpFixture(terms: any = {}) {
  const [owner, broker, lp, buyer, seller, third, vault] = await ethers.getSigners()
  const registry = await make("PillarFeedRegistry", [owner.address, "test"])
  await sent(registry.grantRole(await registry.PUBLISHER_ROLE(), owner.address))
  const feed = async (n: string) => { await sent(registry.createFeed(n, 1e9, 0)); return registry.feedOf(n) }
  const names = ["A", "B"]
  const markets = []
  for (const t of names) markets.push({ symbol: t, markFeed: await feed(`${t}.MARK`), spreadFeed: await feed(`${t}.SPREAD`), terms })
  /** Publish one market's mark (points) and spread (bp) as a new print. */
  const print = async (mark: number, bp: number, market = 0, status = 0) => {
    await warp(5)
    await sent(registry.publish([
      { id: id(`${names[market]}.MARK`), answer: e8(mark), status, inputs: 1 },
      { id: id(`${names[market]}.SPREAD`), answer: e8(bp), status, inputs: 1 }], await now()))
  }
  await print(100, 100); await print(100, 100, 1)
  const usdc = await make("MockUSDC")
  const p = await deployPerps(usdc, markets, { broker: broker.address, vault: vault.address })
  const { pool, orderBook: book, lpToken } = p
  for (const u of [lp, buyer, seller, third]) {
    await sent(usdc.mint(u.address, usd(10_000_000)))
    await sent(usdc.connect(u).approve(book.address, ethers.constants.MaxUint256))
    await sent(lpToken.connect(u).approve(book.address, ethers.constants.MaxUint256))
  }
  const sub = (u: any, isLong: boolean, market = 1) =>
    u.address.toLowerCase() + "00" + market.toString(16).padStart(2, "0") + (isLong ? "01" : "00") + "00".repeat(9)
  const lastId = async () => (await book.nextOrderId()).sub(1)
  const place = async (u: any, isLong: boolean, units: number, o: any = {}) => {
    await sent(book.connect(u).placePositionOrder(sub(u, isLong, o.market), usd(o.collateral ?? 0), e18(units), e18(o.price ?? 0),
      o.flags ?? OPEN | MARKET, o.deadline ?? 0, o.extra ?? NO_EXTRA))
    return lastId()
  }
  const fill = (n: any) => book.connect(broker).fillPositionOrder(n)
  const last = { mark: [100, 100], bp: [100, 100] }
  const px = async (mark: number, bp: number, market = 0, status = 0) => {
    last.mark[market] = mark; last.bp[market] = bp; await print(mark, bp, market, status)
  }
  const again = (market = 0) => print(last.mark[market], last.bp[market], market)
  /** Place, print the same price again, fill. */
  const open = async (u: any, isLong: boolean, units: number, collateral: number, market = 1) => {
    const n = await place(u, isLong, units, { collateral, market }); await again(market - 1); return (await fill(n)).wait()
  }
  const close = async (u: any, isLong: boolean, units: number, market = 1, flags = MARKET | WITHDRAW) => {
    const n = await place(u, isLong, units, { flags, market }); await again(market - 1); return (await fill(n)).wait()
  }
  const addLp = async (u: any, amt: number) => {
    await sent(book.connect(u).placeLiquidityOrder(usd(amt), true)); const n = await lastId()
    await again(0); await again(1); return (await book.connect(broker).fillLiquidityOrder(n)).wait()
  }
  const removeLp = async (u: any, tokens: any) => {
    await sent(book.connect(u).placeLiquidityOrder(tokens, false)); const n = await lastId()
    await again(0); await again(1); return (await book.connect(broker).fillLiquidityOrder(n)).wait()
  }
  const bal = async (u: any) => num(await usdc.balanceOf(u.address), 6)
  const subs = () => [buyer, seller, third, lp].flatMap((u) => [1, 2].flatMap((m) => [sub(u, true, m), sub(u, false, m)]))
  /** Every dollar in the pool contract belongs to someone: traders, LPs or the fee vault. */
  const books = async () => {
    const a = await pool.getAssetInfo(0), g = await pool.getPool()
    let collateral = 0, equity = 0
    for (const s of subs()) { const x = await pool.getPosition(s); collateral += num(x.collateral); equity += num(x.equity) }
    return {
      held: num(await usdc.balanceOf(pool.address), 6), collateral, equity,
      cash: num(a.spotLiquidity), fees: num(a.collectedFee), value: num(g.value), price: num(g.lpPrice),
    }
  }
  return { ...p, book, owner, broker, lp, buyer, seller, third, vault, usdc, registry, sub, place, fill, px, again, open, close,
    addLp, removeLp, bal, books, lastId, subs, last }
}
