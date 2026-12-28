// Fills orders, settles baskets, liquidates and pays out settled markets. It decides when, never at what price:
// the contracts read prices from the feeds themselves.
import { BigNumber, providers } from "ethers"
import { Deployment, System } from "./deployment"
const { decode, parseSub } = require("../app/public/orders.js")

/** The contracts' short codes, or the text of the revert. */
export function reason(e: any): string {
  const text = JSON.stringify(e, Object.getOwnPropertyNames(e ?? {})) + String(e?.error?.message ?? "") + String(e?.message ?? e)
  const m = text.match(/reverted with reason string ['"\\]+([^'"\\]+)['"\\]/) || text.match(/execution reverted:? ?([^"\\]+)/) || text.match(/reason="([^"]+)"/)
  return m ? m[1].trim() : String(e?.reason ?? e?.message ?? e).slice(0, 120)
}

const LOG_RANGE = 10000 // the most blocks to search at once
const RESCAN = 100
const AT_ONCE = 20

export class Keeper {
  private owners = new Set<string>()
  private scanned: number
  private logs?: providers.Provider
  private firstPending: Record<string, number> = {}
  private lastWhy = new Map<string, string>()

  constructor(private d: Deployment, private sys: System, private log = (_: string) => {}) { this.scanned = d.block - 1; if (d.logsRpc) this.logs = new providers.StaticJsonRpcProvider(d.logsRpc, d.chainId) }

  /** Try many calls at once without sending anything, so a flood of orders that can't fill doesn't hold up the others. */
  private async possible<T extends { what: string; c: any; method: string; args: any[] }>(jobs: T[]): Promise<T[]> {
    const good: T[] = []
    for (let i = 0; i < jobs.length; i += AT_ONCE) {
      const part = jobs.slice(i, i + AT_ONCE)
      const ok = await Promise.all(part.map((j) => j.c.callStatic[j.method](...j.args).then(() => true, (e: any) => { this.refused(j.what, e); return false })))
      good.push(...part.filter((_, k) => ok[k]))
    }
    return good
  }

  private refused(what: string, e: any) {
    const why = reason(e)
    // waiting for a price or a limit is normal. say anything else once
    if (!/^(OLD|LMT)$/.test(why) && this.lastWhy.get(what) !== why) this.log(`${what}: not possible yet (${why})`)
    this.lastWhy.set(what, why)
  }

  private async attempt(what: string, c: any, method: string, args: any[]): Promise<boolean> {
    try {
      await c.callStatic[method](...args)
      // a third more gas than estimated: someone else's transaction can land first and make this one cost more
      const gasLimit = (await c.estimateGas[method](...args)).mul(4).div(3).add(40_000)
      await (await c[method](...args, { gasLimit })).wait()
      this.lastWhy.delete(what); this.log(what)
      return true
    } catch (e) {
      this.refused(what, e)
      return false
    }
  }

  async fillOrders(lpToo = true): Promise<number> {
    const { book } = this.sys, list: any[] = []
    for (let i = 0; ; i += 100) {
      const r = await book.getOrders(i, i + 100)
      list.push(...r.orderArray.map(decode))
      if (r.totalCount.lte(i + 100)) break
    }
    list.sort((a, b) => a.id - b.id) // first come, first filled
    const now = (await book.provider.getBlock("latest")).timestamp, timeout = await book.marketOrderTimeout()
    const jobs = list.filter((o) => lpToo || o.type !== "liquidity").map((o) => {
      const life = o.type === "position" && !o.isMarket ? o.expires : timeout
      if (o.type !== "liquidity" && now > o.placedAt + life) return { what: `expired order ${o.id} cancelled`, c: book, method: "cancelOrder", args: [o.id], fill: false }
      const method = { position: "fillPositionOrder", liquidity: "fillLiquidityOrder", withdrawal: "fillWithdrawalOrder" }[o.type as string]!
      return { what: `${o.type} order ${o.id} filled`, c: book, method, args: [o.id], fill: true }
    })
    let n = 0
    for (const j of await this.possible(jobs)) if ((await this.attempt(j.what, j.c, j.method, j.args)) && j.fill) n++
    return n
  }

  async settleBaskets(): Promise<number> {
    let n = 0
    for (const [t, v] of Object.entries(this.sys.vaults)) {
      const from = this.firstPending[t] ?? 0, orders = await v.getOrders(from, from + 200)
      let first = -1
      for (let i = 0; i < orders.length; i++) {
        if (orders[i].state !== 1) continue
        const done = (await v.isReady(from + i)) && (await this.attempt(`${t} basket order ${from + i} settled`, v, "settle", [from + i]))
        if (done) n++
        else if (first < 0) first = from + i
      }
      this.firstPending[t] = first < 0 ? from + orders.length : first
    }
    return n
  }

  /** Everyone who has ever put up collateral, from the pool's events. */
  private async findOwners() {
    const pool = this.logs ? this.sys.pool.connect(this.logs) : this.sys.pool, last = await pool.provider.getBlockNumber()
    // public nodes sit behind a load balancer, and one may be behind another: read recent blocks again every time
    this.scanned = Math.max(this.d.block - 1, Math.min(this.scanned, last) - RESCAN)
    while (this.scanned < last) {
      const to = Math.min(this.scanned + LOG_RANGE, last)
      for (const l of await pool.queryFilter(pool.filters.DepositCollateral(), this.scanned + 1, to)) this.owners.add(l.args!.subAccountId)
      this.scanned = to
    }
  }

  /** Liquidate what is under margin and pay out positions in settled markets. */
  async checkPositions(): Promise<number> {
    await this.findOwners()
    const { pool, book, reader } = this.sys, subs = [...this.owners]
    let n = 0
    for (let i = 0; i < subs.length; i += 50) {
      const part = subs.slice(i, i + 50)
      const { r } = await reader.read(part.map((s) => ({ target: pool.address, data: pool.interface.encodeFunctionData("getPosition", [s]) })))
      for (let j = 0; j < part.length; j++) {
        const p: any = pool.interface.decodeFunctionResult("getPosition", r[j].data)[0]
        if ((p.size as BigNumber).isZero()) continue
        const { owner, market } = parseSub(part[j]), who = `${this.d.issuers[market - 1]} position of ${owner.slice(0, 8)}`
        if (p.liquidatable) { if (await this.attempt(`${who} liquidated`, book, "liquidate", [part[j]])) n++ }
        else if ((await pool.getMarketStatus(market)).state === 3 && (await this.attempt(`${who} paid out`, pool, "settlePosition", [part[j]]))) n++
      }
    }
    return n
  }

  /** Liquidations go first, so that new orders meet a sound pool. */
  async tick(): Promise<number> {
    let n = 0, failed: any
    // one job failing, such as a node refusing a search, must not stop the others
    for (const job of [
      () => this.checkPositions(),
      // until bankrupt positions are liquidated the pool looks richer than it is, so no LP may leave
      () => this.fillOrders(!failed),
      () => this.settleBaskets(),
    ]) {
      try { n += await job() } catch (e) { failed ??= e }
    }
    if (failed) throw failed
    return n
  }
}
