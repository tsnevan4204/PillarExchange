// Fills orders, settles baskets, liquidates and pays out settled markets. It decides when, never at what price:
// the contracts read prices from the feeds themselves.
import { BigNumber } from "ethers"
import { Deployment, System } from "./deployment"
const { decode, parseSub } = require("../app/public/orders.js")

/** The contracts' short codes, or the text of the revert. */
export function reason(e: any): string {
  const text = JSON.stringify(e, Object.getOwnPropertyNames(e ?? {})) + String(e?.error?.message ?? "") + String(e?.message ?? e)
  const m = text.match(/reverted with reason string ['"\\]+([^'"\\]+)['"\\]/) || text.match(/execution reverted:? ?([^"\\]+)/) || text.match(/reason="([^"]+)"/)
  return m ? m[1].trim() : String(e?.reason ?? e?.message ?? e).slice(0, 120)
}

const LOG_RANGE = 2000 // public Avalanche nodes refuse wider log queries
const RESCAN = 100

export class Keeper {
  private owners = new Set<string>()
  private scanned: number
  private firstPending: Record<string, number> = {}
  private lastWhy = new Map<string, string>()

  constructor(private d: Deployment, private sys: System, private log = (_: string) => {}) { this.scanned = d.block - 1 }

  private async attempt(what: string, c: any, method: string, args: any[]): Promise<boolean> {
    try {
      await c.callStatic[method](...args)
      await (await c[method](...args)).wait()
      this.lastWhy.delete(what); this.log(what)
      return true
    } catch (e) {
      const why = reason(e)
      // waiting for a price or a limit is normal. say anything else once
      if (!/^(OLD|LMT)$/.test(why) && this.lastWhy.get(what) !== why) this.log(`${what}: not possible yet (${why})`)
      this.lastWhy.set(what, why)
      return false
    }
  }

  async fillOrders(): Promise<number> {
    const { book } = this.sys, list: any[] = []
    for (let i = 0; ; i += 100) {
      const r = await book.getOrders(i, i + 100)
      list.push(...r.orderArray.map(decode))
      if (r.totalCount.lte(i + 100)) break
    }
    list.sort((a, b) => a.id - b.id) // first come, first filled
    const now = (await book.provider.getBlock("latest")).timestamp, timeout = await book.marketOrderTimeout()
    let n = 0
    for (const o of list) {
      const life = o.type === "position" && !o.isMarket ? o.expires : timeout
      if (o.type !== "liquidity" && now > o.placedAt + life) { await this.attempt(`expired order ${o.id} cancelled`, book, "cancelOrder", [o.id]); continue }
      const method = { position: "fillPositionOrder", liquidity: "fillLiquidityOrder", withdrawal: "fillWithdrawalOrder" }[o.type as string]!
      if (await this.attempt(`${o.type} order ${o.id} filled`, book, method, [o.id])) n++
    }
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
    const { pool } = this.sys, last = await pool.provider.getBlockNumber()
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
    return (await this.checkPositions()) + (await this.fillOrders()) + (await this.settleBaskets())
  }
}
