// Many wallets trade at random for weeks. A separate model of the rules, written in plain numbers, predicts every fill,
// every refusal and every balance; the contracts must agree each time.   FLEET_SEED=7 to try another run
import { ethers } from "hardhat"
import { expect } from "chai"
import { e18, now, num, usd, warp } from "./util"
import { NO_EXTRA, OPEN, MARKET, perpFixture, TPSL, TRIGGER, WITHDRAW } from "./perp"

const YEAR = 360 * 86400, FEE = 0.0005, LIQ = 0.005, IM = [0.2, 0.1], MM = [0.15, 0.05], MAX = 5000, SHARE = 0.33333, DAY = 86400
class No extends Error {}
const must = (ok: boolean, why: string) => { if (!ok) throw new No(why) }
type Acc = { size: number; entry: number; idx: number; col: number }

class Model {
  cash = 0; fees = 0; supply = 0; wallet: Record<string, number> = {}; acc: Record<string, Acc> = {}
  mk = [1, 2].map(() => ({ px: 100, bp: 100, idx: [0, 0], last: 0, tot: [0, 0] })) // tot = [sold, bought]
  close_ = 1e9 // how near the last decision was to going the other way
  a(k: string) { return (this.acc[k] ??= { size: 0, entry: 0, idx: 0, col: 0 }) }
  own = (k: string) => k.split("/")[0]; m = (k: string) => this.mk[Number(k.split("/")[1]) - 1]; side = (k: string) => Number(k.split("/")[2])
  cmp(x: number, y: number) { this.close_ = Math.min(this.close_, Math.abs(x - y)); return x >= y }
  accrue(m: any, t: number) { if (!m.last) return; const rate = Math.max(0, m.bp / 1e4 + 0.02 * (m.tot[1] - m.tot[0]) / MAX); const d = rate * 100 * (t - m.last) / YEAR; m.idx = [m.idx[0] + d * SHARE, m.idx[1] + d]; m.last = t }
  pnl(k: string, p: number, n = this.a(k).size) { return (this.side(k) ? 1 : -1) * (p - this.a(k).entry) * n }
  value(t: number) {
    let v = this.cash; const idx = new Map(this.mk.map((m) => { const c = { ...m }; this.accrue(c, t); return [m, c.idx] }))
    for (const k in this.acc) { const a = this.acc[k], m = this.m(k); if (a.size) v += -this.pnl(k, m.px) + (this.side(k) ? 1 : -1) * (idx.get(m)![this.side(k)] - a.idx) * a.size }
    return Math.max(0, v)
  }
  worst(m: any) { const gap = Math.max(0, 160 - m.px); return Math.max(m.tot[1] * gap, m.tot[0] * Math.max(0, gap - 0.15 * m.px)) }
  premium(k: string) {
    const a = this.a(k), m = this.m(k), due = (m.idx[this.side(k)] - a.idx) * a.size; a.idx = m.idx[this.side(k)]
    if (!this.side(k)) { this.cash -= due; a.col += due; return 0 }
    const paid = Math.min(due, a.col); a.col -= paid; this.cash += paid; return due - paid
  }
  open(k: string, n: number, col: number, t: number, limit?: (p: number) => boolean) {
    const a = this.a(k), m = this.m(k), s = this.side(k), p = m.px, before = this.worst(m); a.col += col; this.accrue(m, t)
    const unpaid = this.premium(k), fee = n * p * FEE; must(unpaid === 0 && this.cmp(a.col, fee), "FEE"); a.col -= fee; this.fees += fee
    a.entry = (a.entry * a.size + p * n) / (a.size + n); a.size += n; m.tot[s] += n; must(m.tot[s] <= MAX, "MAX")
    must(this.cmp(a.col + this.pnl(k, p), a.size * p * IM[s]), "!IM"); const w = this.worst(m); must(w <= before + 1e-9 || this.cmp(0.2 * this.value(t), w), "CAP"); must(!limit || limit(p), "LMT")
  }
  reduce(k: string, n: number, t: number, p: number, rate: number, strict: boolean) {
    const a = this.a(k), m = this.m(k); this.accrue(m, t); let unpaid = this.premium(k), fee = n * p * rate; const gain = this.pnl(k, p, n); let out = 0
    if (gain > 0) { unpaid = Math.min(unpaid, gain); out = gain - unpaid; const f = Math.min(fee, out); this.cash -= out; out -= f; this.fees += f; fee -= f }
    else { let loss = -gain; if (!this.cmp(a.col, loss)) { must(!strict, "M=0"); loss = a.col } a.col -= loss; this.cash += loss }
    fee = Math.min(fee, a.col); a.col -= fee; this.fees += fee; a.size -= n; m.tot[this.side(k)] -= n; if (a.size < 1e-9) { a.size = 0; a.entry = 0; a.idx = 0 } this.wallet[this.own(k)] += out
  }
  empty(k: string) { const a = this.a(k); this.wallet[this.own(k)] += a.col; a.col = 0 }
  close(k: string, n: number, t: number, withdraw: boolean, limit?: (p: number) => boolean) {
    const a = this.a(k), p = this.m(k).px; must(n <= a.size + 1e-9, "A>S"); this.reduce(k, n, t, p, FEE, true)
    must(this.cmp(a.col + this.pnl(k, p), a.size * p * MM[this.side(k)]) || a.size === 0, "!MM"); must(!limit || limit(p), "LMT"); if (withdraw && !a.size) this.empty(k)
  }
  take(k: string, x: number, t: number) {
    const a = this.a(k), m = this.m(k); if (a.size) { this.accrue(m, t); must(this.premium(k) === 0, "FEE") } must(this.cmp(a.col, x), "C<W"); a.col -= x
    if (a.size) must(this.cmp(a.col + this.pnl(k, m.px), a.size * m.px * IM[this.side(k)]), "!IM"); this.wallet[this.own(k)] += x
  }
  due(k: string, t: number) { // is it liquidatable?
    const a = this.a(k), m = this.m(k), s = this.side(k), c = { ...m }; this.accrue(c, t); const d = (c.idx[s] - a.idx) * a.size
    return !this.cmp(a.col + this.pnl(k, m.px) + (s ? -d : d), a.size * m.px * MM[s])
  }
  add(x: number, who: string, t: number) { for (const m of this.mk) if (m.tot[0] + m.tot[1]) this.accrue(m, t); const p = this.supply ? this.value(t) / this.supply : 1; this.cash += x; let n = x * 0.999 / p; this.supply += n; if (this.supply === n) n -= 1; return n }
  remove(n: number, who: string, t: number) { for (const m of this.mk) if (m.tot[0] + m.tot[1]) this.accrue(m, t); const x = n * this.value(t) / this.supply * 0.999; this.cash -= x; for (const m of this.mk) must(!(m.tot[0] + m.tot[1]) || this.cmp(0.2 * this.value(t), this.worst(m)), "CAP"); this.supply -= n; this.wallet[who] += x }
}

describe("A fleet of wallets against an independent model", () => {
  const seeds = (process.env.FLEET_SEED ?? "2,3").split(",").map(Number)
  for (const seed0 of seeds) it(`run ${seed0}: every fill, refusal and balance is as predicted`, async () => {
    let seed = seed0 * 7919 + 13; const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647), pick = <T>(x: T[]) => x[Math.floor(rnd() * x.length)], r2 = (x: number) => Math.round(x * 100) / 100
    const f = await perpFixture(), S = await ethers.getSigners(), fleet = S.slice(3, 19), W: Record<string, any> = {}, name = (u: any) => "w" + S.indexOf(u), M = new Model(), count: Record<string, number> = {}
    const hit = (x: string) => (count[x] = (count[x] ?? 0) + 1)
    for (const u of [...fleet, S[2]]) { W[name(u)] = u; await f.usdc.mint(u.address, usd(1_000_000)); await f.usdc.connect(u).approve(f.book.address, ethers.constants.MaxUint256); await f.lpToken.connect(u).approve(f.book.address, ethers.constants.MaxUint256); M.wallet[name(u)] = await f.bal(u) }
    for (const i of [0, 1]) M.mk[i].last = num((await f.pool.getAssetInfo(i + 1)).lastPremiumTime, 0)
    const at = async (tx: any) => (await ethers.provider.getBlock((await (await tx).wait()).blockNumber)).timestamp, sub = (k: string) => f.sub(W[M.own(k)], M.side(k) === 1, Number(k.split("/")[1]))
    /** Run it in the model and onchain. Both must accept, or both must refuse for the same reason. */
    const both = async (what: string, call: any, args: any[], model: (t: number) => void) => {
      let why = ""; const next = (await now()) + 1, old = structuredClone({ ...pickState(M) }); M.close_ = 1e9
      try { model(next) } catch (e) { if (!(e instanceof No)) throw e; why = e.message; Object.assign(M, old) }
      let real = ""; try { const t = await at(call(...args)); expect(t).to.equal(next) } catch (e: any) { real = (e.message.match(/reason string '([^']+)'/) || [])[1]; if (!real) throw e }
      if (why !== real) throw new Error(`${what}: the model says "${why || "yes"}", the contract says "${real || "yes"}" (margin of decision ${M.close_})`)
      hit(real ? `${what} ${real}` : what); return !real
    }
    const orders: { id: any; run: () => Promise<boolean>; k?: string; pair?: string; keep?: number; back?: [string, number] }[] = [], book = f.book.connect(f.broker), deadline = async () => (await now()) + 29 * DAY
    const add = async (u: any, x: number) => { await f.book.connect(u).placeLiquidityOrder(usd(x), true); const id = await f.lastId(), w = name(u); M.wallet[w] -= x; lp[w] ??= 0; orders.push({ id, run: () => both("lp in", book.fillLiquidityOrder, [id], (t) => { lp[w] += M.add(x, w, t) }) }) }
    const lp: Record<string, number> = {}
    await add(S[2], 900_000)
    const act = async (u: any) => {
      const w = name(u), k = `${w}/${pick([1, 2])}/${pick([0, 1])}`, s = M.side(k), a = M.a(k), m = M.m(k), b = f.book.connect(u), y = rnd(), x = rnd() < 0.12 ? 1 : y * 0.9, up = s === 1
      if (x < 0.42 || (!a.size && x < 1)) {
        const n = r2(pick([0.01, 1, 20, 150, 700]) * (0.5 + rnd())) || 0.01, col = r2(n * m.px * IM[s] * pick([0.7, 1.0, 1.02, 1.3, 2]) + 0.01), kind = pick(["market", "market", "limit", "trigger", "tpsl"])
        const lim = r2(m.px + (rnd() - 0.5) * 6), good = kind === "market" || kind === "tpsl" ? undefined : (p: number) => ((kind === "limit") === up ? p <= lim : p >= lim), dl = await deadline()
        const tp = r2(m.px + (up ? 3 : -3)), sl = r2(m.px - (up ? 3 : -3)); const flags = OPEN | (good ? 0 : MARKET) | (kind === "trigger" ? TRIGGER : 0) | (kind === "tpsl" ? TPSL : 0)
        await b.placePositionOrder(sub(k), usd(col), e18(n), good ? e18(lim) : 0, flags, good ? dl : 0, kind === "tpsl" ? { tpPrice: e18(tp), slPrice: e18(sl), tpslDeadline: dl } : NO_EXTRA); const id = await f.lastId(); M.wallet[w] -= col
        orders.push({ id, keep: good ? 6 : 1, back: [w, col], run: async () => {
          if (!(await both(`${s ? "buy" : "sell"} ${kind}`, book.fillPositionOrder, [id], (t) => M.open(k, n, col, t, good)))) return false
          if (kind === "tpsl") { const last = await f.lastId(); for (const [oid, fine] of [[last.sub(1), (p: number) => (up ? p >= tp : p <= tp)], [last, (p: number) => (up ? p <= sl : p >= sl)]] as any)
            fresh.push({ id: oid, k, pair: k, keep: 99, run: () => both("tp/sl", book.fillPositionOrder, [oid], (t) => M.close(k, Math.min(n, M.a(k).size), t, true, fine)) }) }
          return true
        } })
      } else if (x < 0.72) {
        const n = pick([a.size, a.size, r2(a.size * rnd()) || 0.01, r2(a.size + 1)]), wd = rnd() < 0.6
        await b.placePositionOrder(sub(k), 0, e18(r2(n)), 0, MARKET | (wd ? WITHDRAW : 0), 0, NO_EXTRA); const id = await f.lastId(); orders.push({ id, keep: 1, k, run: () => both("close", book.fillPositionOrder, [id], (t) => M.close(k, r2(n), t, wd)) })
      } else if (x < 0.8) { const c = r2(1 + rnd() * 500); await b.depositCollateral(sub(k), usd(c)); a.col += c; M.wallet[w] -= c; hit("margin in"); funded.add(k) }
      else if (x < 0.9) { const c = r2(1 + a.col * rnd() * pick([0.2, 1])); await b.placeWithdrawalOrder(sub(k), usd(c)); const id = await f.lastId(); orders.push({ id, keep: 1, run: () => both("margin out", book.fillWithdrawalOrder, [id], (t) => M.take(k, c, t)) }) }
      else if (!lp[w] || rnd() < 0.4) await add(u, r2(1000 + rnd() * 60_000))
      else { const n = Math.floor(lp[w] * rnd()); if (!n) return; await b.placeLiquidityOrder(e18(n), false); lp[w] -= n; const id = await f.lastId(); orders.push({ id, run: () => both("lp out", book.fillLiquidityOrder, [id], (t) => M.remove(n, w, t)) }) }
    }
    let fresh: typeof orders = []; const funded = new Set<string>(), px = [100, 300]
    const agree = async () => {
      for (const k in M.acc) { const c = await f.pool.getSubAccount(sub(k)), a = M.acc[k]; expect(num(c.size), k + " size").to.be.closeTo(a.size, 1e-6); expect(num(c.entryPrice), k + " entry").to.be.closeTo(a.entry, 1e-5); expect(num(c.collateral), k + " margin").to.be.closeTo(a.col, 1e-3) }
      for (const w in W) expect(await f.bal(W[w]), w + " wallet").to.be.closeTo(M.wallet[w], 2e-3)
      const g = await f.pool.getPool(); expect(num(g.value), "pool value").to.be.closeTo(M.value(await now()), 0.02); expect(num((await f.pool.getAssetInfo(0)).collectedFee), "fees").to.be.closeTo(M.fees, 1e-3)
      const col = Object.values(M.acc).reduce((s, a) => s + a.col, 0); expect(num(await f.usdc.balanceOf(f.pool.address), 6), "cash").to.be.closeTo(M.cash + M.fees + col, 0.01)
    }
    for (let round = 0; round < 26; round++) {
      for (const u of fleet) if (rnd() < 0.55) await act(u)
      await warp(Math.floor(rnd() * 1.4 * DAY));
      for (const i of [0, 1]) {
        M.accrue(M.mk[i], await at(f.pool.updatePremium(i + 1))); px[i] = Math.round(Math.min(900, Math.max(20, px[i] * Math.exp((rnd() - 0.5) * (rnd() < 0.15 ? 1.6 : 0.4))))); const mark = 100 + (px[i] - 100) * 0.042
        await f.px(mark, px[i], i); M.mk[i].px = Math.round(mark * 1e8) / 1e8; M.mk[i].bp = px[i]
      }
      funded.clear()
      for (const k in M.acc) if (M.acc[k].size) { const t = (await now()) + 1, yes = M.due(k, t); if (M.close_ < 1e-3) continue
        if (yes) { await both("liquidate", book.liquidate, [sub(k)], (t) => { M.reduce(k, M.a(k).size, t, M.m(k).px, LIQ, false); M.empty(k) }); for (let i = orders.length - 1; i >= 0; i--) if (orders[i].pair === k) orders.splice(i, 1) }
        else await expect(book.liquidate(sub(k)), k + " is safe").to.be.revertedWith("MMS") }
      const now_ = orders.splice(0); fresh = []
      for (const o of now_) {
        if (o.pair && !(await f.book.getOrder(o.id))[1]) { hit("other of the pair cancelled"); continue }
        if (await o.run()) continue
        if (o.keep === undefined || --o.keep > 0) { orders.push(o); continue }
        // give up on it: the money must come back
        await warp(301); await f.book.connect(W[wOf(await f.book.getOrder(o.id))]).cancelOrder(o.id)
        hit("cancelled"); if (o.back) M.wallet[o.back[0]] += o.back[1]
      }
      orders.push(...fresh); if (round % 3 === 2) await agree()
    }
    await agree()
    // one issuer defaults. everyone is paid by hand calculation, then the pool is worth what is left
    const m = M.mk[1]; M.accrue(m, await at(f.pool.haltMarket(2))); await f.pool.settleMarket(2, 35_000); m.px = 165; m.bp = 0; m.last = 0
    for (const k in M.acc) if (M.m(k) === m && M.acc[k].size) { await f.pool.connect(f.lp).settlePosition(sub(k)); M.reduce(k, M.acc[k].size, 0, 165, 0, false); M.empty(k); hit("paid out") }
    await agree(); if (process.env.FLEET_SHOW) console.log(count)
    // the usual runs must reach every kind of action. other seeds are only about agreement
    if (!process.env.FLEET_SEED) for (const k of ["buy market", "sell market", "buy limit", "tp/sl", "close", "margin in", "margin out", "lp in", "lp out", "liquidate", "paid out", "cancelled"]) expect(count[k] ?? 0, k + " " + JSON.stringify(count)).to.be.greaterThan(0)

    function wOf(o: any) { const a = ethers.utils.getAddress(o[0][0].slice(0, 42)); return Object.keys(W).find((w) => W[w].address === a)! }
  })
  const pickState = (M: Model) => ({ cash: M.cash, fees: M.fees, supply: M.supply, wallet: { ...M.wallet }, acc: Object.fromEntries(Object.entries(M.acc).map(([k, v]) => [k, { ...v }])), mk: M.mk.map((m) => ({ ...m, tot: [...m.tot] })) })
})
