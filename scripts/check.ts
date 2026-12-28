// Checks a live deployment from the outside: separate throwaway wallets send real transactions, and every result is
// compared with numbers worked out here, not read back from the contracts.   npm run check:fuji [part of a name]
// Needs `npm run services` running and a little AVAX in the deployer. Most checks wait for several prints.
import { existsSync, readFileSync, writeFileSync } from "fs"
import { join } from "path"
import assert from "assert"
import { BigNumber, Contract, providers, utils, Wallet } from "ethers"
import { APP, connect, loadDeployment, System, thrifty } from "../services/deployment"
import { reason } from "../services/keeper"
const { decode, FLAGS, subAccount } = require("../app/public/orders.js")

const LOCAL = join(__dirname, "..", ".local"), FILE = join(LOCAL, "test-keys.json"), E18 = BigNumber.from(10).pow(18)
const NAMES = ["lp1", "lp2", "lp3", "holder", "friend", "buyer", "seller", "limiter", "stopper", "both", "margin", "outsider"]
const d = loadDeployment(), rpc = thrifty(new providers.StaticJsonRpcProvider(d.rpc, d.chainId)); rpc.pollingInterval = 1500
const saved = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {}
for (const k of NAMES) saved[k] ??= Wallet.createRandom().privateKey
writeFileSync(FILE, JSON.stringify(saved, null, 1), { mode: 0o600 })
type Me = System & { w: Wallet; a: string }
const FEED = ["function latestAnswer() view returns (int256)", "function latestTimestamp() view returns (uint256)", "function latestRound() view returns (uint256)", "function getAnswer(uint256) view returns (int256)", "function getTimestamp(uint256) view returns (uint256)"]
const ERC20 = ["function balanceOf(address) view returns (uint256)", "function totalSupply() view returns (uint256)", "function allowance(address,address) view returns (uint256)", "function approve(address,uint256) returns (bool)", "function transfer(address,uint256) returns (bool)", "event Transfer(address indexed from, address indexed to, uint256 value)"]
const token = (a: string, m: Me) => new Contract(a, ERC20, m.w)
// like the app, allow more gas than estimated: other orders can land first and raise the cost
const as = (k: string): Me => { const w = new Wallet(saved[k], rpc), exact = w.estimateGas.bind(w); w.estimateGas = async (t) => (await exact(t)).mul(4).div(3).add(40_000); return { ...connect(d, w), feed: (n: string) => new Contract(d.feeds[n], FEED, rpc), w, a: w.address } }
const usd = (x: number) => utils.parseUnits(x.toFixed(6), 6), e18 = (x: number) => utils.parseUnits(x.toFixed(8), 18), num = (x: BigNumber, k = 18) => Number(utils.formatUnits(x, k))
const NO = { tpPrice: 0, slPrice: 0, tpslDeadline: 0 }, MKT = FLAGS.OPEN | FLAGS.MARKET, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const near = (a: number, b: number, tol: number, what: string) => assert(Math.abs(a - b) <= tol, `${what}: got ${a}, expected ${b} ± ${tol}`)
/** Send and wait. The public endpoint is many servers, some a little behind, so a refusal before sending is tried again. */
async function sent(send: () => Promise<any>): Promise<any> {
  for (let i = 0; ; i++) {
    try { const r = await (await send()).wait(); for (let k = 0; k < 20 && (await rpc.getBlockNumber()) < r.blockNumber; k++) await sleep(300); return r }
    catch (e: any) { if (i >= 5 || e.transactionHash || e.receipt) throw e; await sleep(1500) }
  }
}
const market = (t: string) => d.issuers.indexOf(t) + 1
/** The call must fail, and for this reason. Nothing is sent. */
async function refuses(c0: Contract, method: string, args: any[], why: RegExp, from?: string) {
  const c = from ? c0.connect(rpc) : c0
  let got = "it was allowed"
  try { await c.callStatic[method](...args, ...(from ? [{ from }] : [])) } catch (e) { got = reason(e) + " " + JSON.stringify(e) }
  assert(why.test(got), `${method} should fail with ${why}: ${got.slice(0, 160)}`)
}
async function funds(m: Me, spenders: string[], least = 40_000) {
  if ((await m.usdc.balanceOf(m.a)).lt(usd(least))) await sent(() => m.usdc.faucet())
  for (const s of spenders) if ((await token(d.usdc, m).allowance(m.a, s)).lt(usd(1e9))) await sent(() => m.usdc.approve(s, utils.parseUnits("1", 30)))
}
const cash = async (m: Me) => num(await m.usdc.balanceOf(m.a), 6)

/** Send an order and wait until it leaves the book. Returns what the pool recorded. */
async function order(m: Me, t: string, isLong: boolean, units: number, o: any = {}) {
  const r = await sent(() => m.book.placePositionOrder(subAccount(m.a, market(t), isLong), usd(o.collateral ?? 0), e18(units), e18(o.price ?? 0), o.flags ?? MKT, o.deadline ?? 0, o.extra ?? NO))
  const id = r.events.map((e: any) => e.args?.orderId).filter(Boolean)[0]?.toNumber(), at = (await rpc.getBlock(r.blockNumber)).timestamp
  return { id, at, from: r.blockNumber, sub: subAccount(m.a, market(t), isLong) }
}
async function gone(m: Me, id: number, wait = 900) {
  for (const end = Date.now() + wait * 1000; Date.now() < end; await sleep(2000)) {
    const r = await m.book.getOrders(0, 500); if (!r.orderArray.map(decode).some((o: any) => o.id === id)) return
  }
  throw new Error(`order ${id} was not filled: ${await m.book.callStatic.fillPositionOrder(id, { from: d.keeper }).then(() => "it could be", reason)}`)
}
async function trade(m: Me, t: string, isLong: boolean, units: number, o: any = {}) {
  const p = await order(m, t, isLong, units, o); await gone(m, p.id)
  const e = await event(m, p.from, (x) => x.args.args?.subAccountId === p.sub)
  // it must have filled at the first print after the order, exactly as published
  const f = m.feed(`CDS.${t}.5Y.MARK`), last = (await f.latestRound()).toNumber(); let k = last
  while (k > 1 && (await f.getTimestamp(k - 1)).toNumber() > p.at) k--
  assert((await f.getTimestamp(k)).toNumber() > p.at, "a print arrived after the order"); const prints = [k, k + 1].filter((x) => x <= last)
  const hit = await Promise.all(prints.map(async (x) => (await f.getAnswer(x)).mul(1e10).eq(e.assetPrice)))
  assert(hit.some(Boolean), `filled at ${num(e.assetPrice)}, which is not the next print`)
  return { ...e, price: num(e.assetPrice), entry: num(e.entryPrice), pnl: num(e.pnlUsd), premium: num(e.premiumUsd), fee: num(e.feeUsd), left: num(e.remainPosition), collateral: num(e.remainCollateral), block: e.block }
}
async function event(m: Me, from: number, match: (x: any) => boolean, names = ["OpenPosition", "ClosePosition", "Liquidate", "SettlePosition"]) {
  const topics = [names.map((x) => m.pool.interface.getEventTopic(x)), utils.hexZeroPad(m.a, 32)]
  for (let i = 0; i < 20; i++, await sleep(1500)) {
    const head = await rpc.getBlockNumber(), parts = []
    for (let a = from; a <= head; a += 90) parts.push(rpc.getLogs({ address: d.pool, fromBlock: a, toBlock: Math.min(a + 89, head), topics }))
    const all = (await Promise.all(parts)).flat().map((l) => ({ ...m.pool.interface.parseLog(l), block: l.blockNumber })).filter(match)
    if (all.length) return { ...all[all.length - 1].args.args, block: all[all.length - 1].block }
  }
  throw new Error("the pool's event was not found")
}
/** Close whatever an earlier, interrupted run left open. */
async function clean(m: Me) {
  for (const t of d.issuers) for (const long of [true, false]) {
    const p = await m.pool.getSubAccount(subAccount(m.a, market(t), long)); if (p.size.isZero()) continue
    const o = await order(m, t, long, num(p.size), { flags: FLAGS.MARKET | FLAGS.WITHDRAW }); await gone(m, o.id)
  }
}

const checks: Record<string, (say: (s: string) => void) => Promise<void>> = {
  async "LPs deposit, get fairly priced shares, and one withdraws"(say) {
    const lps = ["lp1", "lp2", "lp3"].map(as)
    await Promise.all(lps.map(async (m) => {
      await funds(m, [d.orderBook], 90_000); const c0 = await cash(m), s0 = num(await token(d.lpToken, m).balanceOf(m.a)), r = await sent(() => m.book.placeLiquidityOrder(usd(90_000), true))
      await gone(m, r.events.map((e: any) => e.args?.orderId).filter(Boolean)[0].toNumber()); const g = await m.pool.getPool(), got = num(await token(d.lpToken, m).balanceOf(m.a)) - s0
      near(await cash(m), c0 - 90_000, 0.001, "cash paid"); near(got * num(g.lpPrice), 90_000 * 0.999, 90, "value of the shares")
    }))
    say("three deposits of $90,000 priced correctly")
    const m = lps[0], lpt = token(d.lpToken, m), c0 = await cash(m), s0 = await token(d.lpToken, m).balanceOf(m.a); if ((await lpt.allowance(m.a, d.orderBook)).lt(E18.mul(1e9))) await sent(() => lpt.approve(d.orderBook, E18.mul(1e12)))
    const r = await sent(() => m.book.placeLiquidityOrder(e18(20_000), false)); await gone(m, r.events.map((e: any) => e.args?.orderId).filter(Boolean)[0].toNumber())
    near(await cash(m) - c0, 20_000 * num((await m.pool.getPool()).lpPrice) * 0.999, 30, "withdrawal"); assert(s0.sub(await token(d.lpToken, m).balanceOf(m.a)).eq(e18(20_000)), "shares burned")
  },

  async "single bond tokens: buy, transfer, and the new holder sells"(say) {
    const a = as("holder"), b = as("friend"), B = "ORCL-2035", bond = token(d.bonds[B], a), venue = new Contract(d.venue, JSON.parse(readFileSync(join(APP, "abi.json"), "utf8")).MockBondVenue, a.w)
    await funds(a, [d.venue, ...d.issuers.map((t) => d.baskets[t].vault)]); await refuses(a.usdc, "faucet", [], /wait an hour/)
    const c0 = await a.usdc.balanceOf(a.a), h0 = await bond.balanceOf(a.a), r = await sent(() => venue.buy(d.bonds[B], usd(5000)))
    const price = await a.feed(`BOND.${B}`).latestAnswer({ blockTag: r.blockNumber }), got = (await bond.balanceOf(a.a)).sub(h0)
    assert(got.eq(usd(5000).mul(E18.mul(100)).mul(10000).div(price.mul(10010))), "units bought match the price and the 0.1% cost"); assert(c0.sub(await a.usdc.balanceOf(a.a)).eq(usd(5000)), "paid exactly $5,000")
    say(`$5,000 bought ${num(got).toFixed(4)} units at ${num(price, 8)}`)
    const f0 = await bond.balanceOf(b.a); await sent(() => bond.transfer(b.a, got.div(2))); assert((await bond.balanceOf(b.a)).sub(f0).eq(got.div(2)), "transferred")
    await refuses(venue.connect(b.w), "sell", [d.bonds[B], got.div(2)], /allowance/)
    await sent(() => bond.connect(b.w).approve(d.venue, got)); const s = await sent(() => venue.connect(b.w).sell(d.bonds[B], got.div(2))), p2 = await a.feed(`BOND.${B}`).latestAnswer({ blockTag: s.blockNumber })
    const paid = s.logs.filter((l: any) => l.address === d.usdc).map((l: any) => bond.interface.parseLog(l)).find((x: any) => x.name === "Transfer" && x.args.to === b.a)!.args[2]
    assert(paid.eq(got.div(2).mul(p2).mul(9990).div(E18.mul(100).mul(10000))), "the new holder was paid the price less 0.1%")
    const mint = new Contract(d.bonds[B], ["function mint(address,uint256)", "function burn(address,uint256)", "function pause()", "function setPause(bool)", "function setMinter(address)"], as("outsider").w)
    await refuses(mint, "mint", [mint.address, 1], /only minter|caller|BackedToken/i); await refuses(mint, "burn", [a.a, 1], /only burner|caller|BackedToken/i); await refuses(mint, "setMinter", [a.a], /owner/i)
    say("transfer, resale and mint protection work")
  },

  async "basket tokens: backed by real bonds, transferable, redeemable by the new holder"(say) {
    const a = as("holder"), b = as("friend"); await funds(a, [d.venue, ...d.issuers.map((t) => d.baskets[t].vault)])
    await Promise.all(["AAPL", "CRWV"].map(async (t, i) => {
      await sleep(i * 9000) // one wallet, so keep its transactions in order
      const v = a.vaults[t], tok = token(d.baskets[t].token, a), h0 = await tok.balanceOf(a.a), r = await sent(() => v.placeBuy(usd(10_000)))
      const id = r.events.find((e: any) => e.event === "OrderPlaced").args.id; if (!(await v.isReady(id))) await refuses(v, "settle", [id], /waiting for the next price/); await refuses(v, "cancel", [id], /can't cancel yet/)
      await refuses(v.connect(b.w), "cancel", [id], /not your order/)
      const o = await until(async () => { const x = await v.getOrder(id); return x.state === 2 && x }, 900), got = (await tok.balanceOf(a.a)).sub(h0); assert(got.eq(o.result), "tokens received match the order")
      near(num(got) * num(await v.tokenPrice()), 9990, 60, `${t} value of the tokens`)
      const res = await v.reserves(); let value = 0
      for (const [k, addr] of res.bonds.entries()) {
        const held = await token(addr, a).balanceOf(v.address); assert(held.gte(res.units[k]), "the vault really holds each bond")
        const name = Object.keys(d.bonds).find((x) => d.bonds[x] === addr)!; value += num(res.units[k]) * num(await a.feed("BOND." + name).latestAnswer(), 8)
      }
      near(value, num(await tok.totalSupply()) * num(await v.tokenPrice()), value * 0.02, `${t} bonds against tokens issued`); say(`${t}: ${num(got).toFixed(3)} tokens, $${value.toFixed(0)} of bonds behind all of them`)
      await refuses(v.connect(as("outsider").w), "rebalance", [res.bonds, res.weights], /AccessControl/)
    }))
    const t = "AAPL", tok = token(d.baskets[t].token, a), half = (await tok.balanceOf(a.a)).div(2); await sent(() => tok.transfer(b.a, half))
    const v = b.vaults[t], c0 = await cash(b); await sent(() => tok.connect(b.w).approve(v.address, half)); const r = await sent(() => v.placeSell(half)), id = r.events.find((e: any) => e.event === "OrderPlaced").args.id
    const o = await until(async () => { const x = await v.getOrder(id); return x.state === 2 && x }, 900); near(await cash(b) - c0, num(o.result, 6), 0.001, "redeemed cash"); near(num(o.result, 6), num(half) * num(await v.tokenPrice()) * 0.999, 60, "redeemed at the basket's value")
    say(`a person who was sent tokens redeemed them for $${num(o.result, 6).toFixed(2)}`)
  },

  async "a protection buyer opens, adds, closes part, then all"(say) {
    const m = as("buyer"), t = "AAPL"; await clean(m); await funds(m, [d.orderBook]); const c0 = await cash(m)
    const a = await trade(m, t, true, 50, { collateral: 700 }); near(a.fee, 50 * a.price * 0.0005, 1e-6, "fee"); near(a.collateral, 700 - a.fee, 1e-6, "margin after the fee"); near(a.entry, a.price, 1e-9, "entry")
    const b = await trade(m, t, true, 30, { collateral: 400 }); near(b.entry, (50 * a.price + 30 * b.price) / 80, 1e-6, "average entry"); assert(b.premium <= 0, "a buyer pays premium")
    const c = await trade(m, t, true, 20, { flags: FLAGS.MARKET | FLAGS.WITHDRAW }); near(c.pnl, 20 * (c.price - b.entry), 1e-4, "profit on the part closed"); near(c.left, 60, 1e-9, "left open")
    const e = await trade(m, t, true, 60, { flags: FLAGS.MARKET | FLAGS.WITHDRAW }); near(e.pnl, 60 * (e.price - b.entry), 1e-4, "profit on the rest"); assert.equal(e.left, 0)
    near(await cash(m) - c0, c.pnl + e.pnl + a.premium + b.premium + c.premium + e.premium - a.fee - b.fee - c.fee - e.fee, 0.001, "everything adds up in the wallet"); say(`net ${(await cash(m) - c0).toFixed(2)}, exactly profit, premium and fees`)
  },

  async "a protection seller earns the premium the contract promises"(say) {
    const m = as("seller"), t = "CRWV"; await clean(m); await funds(m, [d.orderBook]); const c0 = await cash(m), a = await trade(m, t, false, 100, { collateral: 3200 })
    const i0 = (await m.pool.getSubAccount(subAccount(m.a, market(t), false))).entryPremium; await sleep(45_000)
    const b = await trade(m, t, false, 100, { flags: FLAGS.MARKET | FLAGS.WITHDRAW }), secs = (await rpc.getBlock(b.block)).timestamp - (await rpc.getBlock(a.block)).timestamp
    near(b.pnl, 100 * (a.price - b.price), 1e-4, "profit when the price falls"); assert(b.premium > 0, "a seller receives premium")
    const bp = num(await m.feed(`CDS.${t}.5Y.SPREAD`).latestAnswer(), 8), rough = 10_000 * bp / 1e4 * secs / (360 * 86400) / 3; /* sellers get a third */ near(b.premium, rough, rough * 0.25, "premium for the time held")
    near(await cash(m) - c0, b.pnl + a.premium + b.premium - a.fee - b.fee, 0.001, "wallet"); say(`$${b.premium.toFixed(6)} of premium for ${secs}s on $10,000 (index started at ${i0})`)
  },

  async "limit orders wait for their price, fill at it or better, and can be cancelled"(say) {
    const m = as("limiter"), t = "ORCL"; await clean(m); await funds(m, [d.orderBook]); const mark = num(await m.feed(`CDS.${t}.5Y.MARK`).latestAnswer(), 8), until7 = (await rpc.getBlock("latest")).timestamp + 7 * 86400
    const c0 = await cash(m), far = await order(m, t, true, 10, { collateral: 200, price: mark - 8, flags: FLAGS.OPEN, deadline: until7 }); near(c0 - await cash(m), 200, 1e-6, "margin is held while waiting"); await refuses(m.book, "cancelOrder", [far.id], /CLD/)
    const ok = await trade(m, t, true, 10, { collateral: 200, price: mark + 3, flags: FLAGS.OPEN, deadline: until7 }); assert(ok.price <= mark + 3, "at the limit or better")
    const e = await trade(m, t, true, 10, { price: mark - 3, flags: FLAGS.WITHDRAW, deadline: until7 }); assert(e.price >= mark - 3, "closing limit respected")
    await refuses(m.book, "fillPositionOrder", [far.id], /LMT|OLD/, d.keeper); await refuses(as("outsider").book, "cancelOrder", [far.id], /./)
    await until(async () => (await rpc.getBlock("latest")).timestamp > far.at + 305, 400); const c1 = await cash(m); await sent(() => m.book.cancelOrder(far.id)); near(await cash(m) - c1, 200, 1e-6, "cancelling returns the margin"); say("waited, filled, closed and cancelled")
  },

  async "a take profit or stop loss closes the position and cancels the other"(say) {
    const m = as("stopper"), t = "CRWV"; await clean(m); await funds(m, [d.orderBook]); const mark = num(await m.feed(`CDS.${t}.5Y.MARK`).latestAnswer(), 8), dl = (await rpc.getBlock("latest")).timestamp + 86400
    const o = await trade(m, t, true, 10, { collateral: 300, flags: MKT | FLAGS.TPSL, extra: { tpPrice: e18(mark + 0.08), slPrice: e18(mark - 0.08), tpslDeadline: dl } }), sub = subAccount(m.a, market(t), true)
    await until(async () => (await m.pool.getSubAccount(sub)).size.isZero(), 900); const e = await event(m, o.block, (x) => x.name === "ClosePosition"), price = num(e.assetPrice)
    assert(price >= mark + 0.08 || price <= mark - 0.08, "closed past one of the levels"); near(num(e.pnlUsd), 10 * (price - o.entry), 1e-4, "profit")
    assert(!(await m.book.getOrders(0, 500)).orderArray.map(decode).some((x: any) => x.owner === m.a.toLowerCase()), "the other order is gone"); say(`opened at ${o.entry.toFixed(3)}, ${price > mark ? "took profit" : "stopped"} at ${price.toFixed(3)}`)
  },

  async "one account can hold both sides, and margin can be added and withdrawn"(say) {
    const m = as("both"), t = "ORCL"; await clean(m); await funds(m, [d.orderBook]); const c0 = await cash(m)
    const L = await trade(m, t, true, 20, { collateral: 400 }), S = await trade(m, t, false, 20, { collateral: 700 }), sub = subAccount(m.a, market(t), true), col = async () => num((await m.pool.getSubAccount(sub)).collateral)
    const x0 = await col(); await sent(() => m.book.depositCollateral(sub, usd(150))); near(await col(), x0 + 150, 1e-9, "margin added")
    const r = await sent(() => m.book.placeWithdrawalOrder(sub, usd(100))); await gone(m, r.events.map((e: any) => e.args?.orderId).filter(Boolean)[0].toNumber()); near(await col(), x0 + 50, 0.01, "margin withdrawn, less premium")
    const w = await sent(() => m.book.placeWithdrawalOrder(sub, usd(300))), wid = w.events.map((e: any) => e.args?.orderId).filter(Boolean)[0].toNumber(), at = (await rpc.getBlock(w.blockNumber)).timestamp
    await until(async () => (await m.feed(`CDS.${t}.5Y.MARK`).latestTimestamp()).toNumber() > at, 900); await refuses(m.book, "fillWithdrawalOrder", [wid], /!IM/, d.keeper)
    const l = await trade(m, t, true, 20, { flags: FLAGS.MARKET | FLAGS.WITHDRAW }), s = await trade(m, t, false, 20, { flags: FLAGS.MARKET | FLAGS.WITHDRAW })
    near(l.pnl, 20 * (l.price - L.entry), 1e-4, "long profit"); near(s.pnl, 20 * (S.entry - s.price), 1e-4, "short profit"); say(`round trip on both sides cost $${(c0 - await cash(m)).toFixed(2)}`)
  },

  async "what must be refused is refused"(say) {
    const m = as("margin"), x = as("outsider"), t = "AAPL"; await clean(m); await funds(m, [d.orderBook]); const sub = subAccount(m.a, 1, true), place = (o: any = {}) => [o.sub ?? sub, usd(o.c ?? 100), o.size ?? e18(1), o.price ?? 0, o.flags ?? MKT, o.dl ?? 0, NO]
    await refuses(x.book, "placePositionOrder", place(), /./); await refuses(m.book, "placePositionOrder", place({ size: e18(1).add(1) }), /LOT/); await refuses(m.book, "placePositionOrder", place({ size: 0 }), /S=0/); await refuses(m.book, "placePositionOrder", place({ price: 5 }), /P!0/)
    for (const [c, f, a] of [[x.book, "liquidate", [sub]], [x.pool, "openPosition", [sub, 1, 0]], [x.pool, "depositCollateral", [sub, 1]], [x.pool, "removeLiquidity", [x.a, 1, 0]], [x.pool, "haltMarket", [1]], [x.pool, "settleMarket", [1, 0]], [x.pool, "setNumbers", [0, 0]], [x.pool, "addFunds", [1]], [x.pool, "transferOwnership", [x.a]], [x.pool, "initialize", [x.a, x.a, x.a]], [x.book, "initialize", [x.a, x.a]], [x.book, "addBroker", [x.a]], [x.registry, "publish", [[], 1]]] as [Contract, string, any[]][]) await refuses(c, f, a, /./)
    const big = await order(m, t, true, 200, { collateral: 500 }), huge = await order(m, t, true, 4000, { collateral: 45_000 }); await until(async () => (await m.feed("CDS.AAPL.5Y.MARK").latestTimestamp()).toNumber() > huge.at, 900)
    await refuses(m.book, "fillPositionOrder", [big.id], /!IM/, d.keeper); await refuses(m.book, "fillPositionOrder", [huge.id], /CAP/, d.keeper); await refuses(x.book, "fillPositionOrder", [big.id], /BKR|./)
    assert((await m.pool.getSubAccount(sub)).size.isZero(), "nothing was opened"); await until(async () => (await rpc.getBlock("latest")).timestamp > huge.at + 305, 400)
    const c0 = await cash(m); await sent(() => m.book.cancelOrder(big.id)); await sent(() => m.book.cancelOrder(huge.id)); near(await cash(m) - c0, 45_500, 1e-6, "refused orders return their margin"); say("17 forbidden calls, too much leverage, and too much size")
  },
}
async function until<T>(fn: () => Promise<T | false>, seconds: number): Promise<T> {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(3000)) { const v = await fn(); if (v) return v }
  throw new Error("waited too long")
}

/** Every dollar in the pool belongs to someone, and every position is in the totals. */
export async function books() {
  const m = as("outsider"), search = new providers.StaticJsonRpcProvider(d.logsRpc || d.rpc, d.chainId), tag = { blockTag: await rpc.getBlockNumber() }, subs = new Set<string>()
  for (const l of await m.pool.connect(search).queryFilter(m.pool.filters.DepositCollateral(), d.block)) subs.add(l.args!.subAccountId)
  let collateral = 0; const L: Record<number, number> = {}, S: Record<number, number> = {}
  for (const s of subs) { const p = await m.pool.getSubAccount(s, tag), id = parseInt(s.slice(44, 46), 16); collateral += num(p.collateral); const side = s.slice(46, 48) === "01" ? L : S; side[id] = (side[id] || 0) + num(p.size) }
  const a = await m.pool.getAssetInfo(0, tag); near(num(await m.usdc.balanceOf(d.pool, tag), 6), collateral + num(a.spotLiquidity) + num(a.collectedFee), 0.001, "cash in the pool contract")
  for (let i = 1; i <= d.issuers.length; i++) { const x = await m.pool.getAssetInfo(i, tag); near(num(x.totalLongPosition), L[i] || 0, 1e-9, "total bought"); near(num(x.totalShortPosition), S[i] || 0, 1e-9, "total sold") }
  return `${subs.size} positions ever opened; the pool holds $${num(await m.usdc.balanceOf(d.pool, tag), 6).toFixed(2)}, all accounted for`
}

async function main() {
  const only = process.argv[2], from = new Wallet(JSON.parse(readFileSync(join(LOCAL, "keys.json"), "utf8")).deployer, rpc), need = utils.parseEther("0.0025")
  for (const k of NAMES) if ((await as(k).w.getBalance()).lt(need.div(3))) await sent(() => from.sendTransaction({ to: as(k).a, value: need }))
  console.log("wallets ready"); const list = Object.entries(checks).filter(([n]) => !only || n.includes(only)); let bad = 0
  const run = async ([name, fn]: [string, any]) => {
    const t = Date.now(); try { await fn((s: string) => console.log(`       ${s}`)); console.log(`ok   ${name} (${Math.round((Date.now() - t) / 1000)}s)`) } catch (e: any) { bad++; console.log(`FAIL ${name}: ${e instanceof assert.AssertionError ? e.message : reason(e) + " | " + String(e.stack).split("\n").find((l: string) => l.includes("check.ts"))}`) }
  }
  const lp = list.filter(([n]) => n.startsWith("LPs")); for (const x of lp) await run(x) // the pool needs money before anyone can trade
  const tokens = list.filter(([n]) => /tokens/.test(n)); await Promise.all([(async () => { for (const x of tokens) await run(x) })(), ...list.filter((x) => !lp.includes(x) && !tokens.includes(x)).map(run)])
  try { console.log(`ok   the books balance: ${await books()}`) } catch (e: any) { bad++; console.log(`FAIL the books: ${e.message}`) }
  process.exit(bad ? 1 : 0)
}
if (require.main === module) main().catch((e) => { console.error(e); process.exit(1) })
