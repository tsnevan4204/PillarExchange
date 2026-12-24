// Posts prints to the feed registry. A print the feeds refuse as too large a move is proposed for a second key.
import { Contract, utils } from "ethers"
import { Deployment, System } from "./deployment"
import { exactWeights, feedId, Step, Steps, toE8 } from "./sim"

export const stepUpdates = (s: Step, only?: Set<string>) =>
  Object.entries(s.feeds)
    .filter(([name]) => !only || only.has(name))
    .map(([name, [value, status, inputs]]) => ({ id: feedId(name), answer: toE8(value), status, inputs }))

const LARGE_MOVE = utils.id("LargeMove(int256,int256)").slice(0, 10)

/** Providers nest revert data differently, so look for the error's selector or name wherever it was put. */
function isLargeMove(e: any): boolean {
  const seen: string[] = []
  for (let x = e; x && seen.length < 20; x = x.error) seen.push(String(x.data), String(x.message), String(x.body), String(x.errorName))
  return seen.some((s) => s.includes(LARGE_MOVE) || s.includes("LargeMove"))
}

export async function publishStep(registry: Contract, s: Step, only?: Set<string>): Promise<"posted" | "needs second key"> {
  const updates = stepUpdates(s, only)
  const t = (await registry.provider.getBlock("latest")).timestamp
  try {
    await registry.callStatic.publish(updates, t)
  } catch (e) {
    if (!isLargeMove(e)) throw e
    await (await registry.proposeLargeMove(updates)).wait()
    return "needs second key"
  }
  await (await registry.publish(updates, t)).wait()
  return "posted"
}

export const confirmStep = async (registry: Contract, s: Step, only?: Set<string>) =>
  (await registry.confirmLargeMove(stepUpdates(s, only))).wait()

/** Walks through the simulated prints. Keeps no state of its own: it works out where it is from the chain. */
export class Publisher {
  private names: Set<string>
  private proposed = -1
  constructor(private d: Deployment, private sys: System, private steps: Steps, private log = (_: string) => {}) {
    this.names = new Set(Object.keys(d.feeds))
  }

  /** The last step whose values are onchain now. */
  async current(): Promise<number> {
    const marks = this.d.issuers.map((t) => `CDS.${t}.5Y.MARK`)
    const live = await Promise.all(marks.map((n) => this.sys.feed(n).latestAnswer()))
    for (let k = this.steps.steps.length - 1; k >= 0; k--) {
      if (marks.every((n, i) => toE8(this.steps.steps[k].feeds[n][0]).eq(live[i]))) return k
    }
    throw new Error("the prices onchain are not from this set of simulated prints")
  }

  /** Post the next print. After the last one, the final values are posted again so prices don't go stale. */
  async next(): Promise<number> {
    const at = await this.current(), k = Math.min(at + 1, this.steps.steps.length - 1), s = this.steps.steps[k]
    if (this.proposed === k) return at // still waiting for the second key
    // the premium so far is charged at the spread that applied until now
    for (let i = 1; i <= this.d.issuers.length; i++) await (await this.sys.pool.updatePremium(i)).wait()
    if ((await publishStep(this.sys.registry, s, this.names)) === "needs second key") {
      this.proposed = k
      this.log(`print ${k} moves a price by more than its limit: waiting for the second key`)
      return at
    }
    this.log(`print ${k} (${s.date})`)
    return k
  }

  async confirm(second: Contract): Promise<void> {
    const k = (await this.current()) + 1
    await confirmStep(second, this.steps.steps[k], this.names)
    this.log(`print ${k} confirmed by the second key`)
  }

  /** Bring each basket to the latest monthly weights, if it isn't there already. */
  async rebalance(): Promise<void> {
    const at = await this.current()
    let k = at
    while (k >= 0 && !this.steps.steps[k].rebalance) k--
    if (k < 0) return
    for (const t of this.d.issuers) {
      const want = exactWeights(this.steps.steps[k].rebalance![t]).map(([b, w]) => [this.d.bonds[b], w] as [string, number])
      const r = await this.sys.vaults[t].reserves()
      const have = new Map<string, string>(r.bonds.map((b: string, i: number) => [b, r.weights[i].toString()]))
      if (have.size === want.length && want.every(([b, w]) => have.get(b) === String(w))) continue
      await (await this.sys.vaults[t].rebalance(want.map(([b]) => b), want.map(([, w]) => w))).wait()
      this.log(`${t} basket rebalanced`)
    }
  }
}
