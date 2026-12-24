// Posts prints to the feed registry. A print the feeds refuse as too large a move is proposed for a second key.
import { Contract, utils } from "ethers"
import { feedId, Step, toE8 } from "./sim"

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
