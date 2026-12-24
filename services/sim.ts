// Reads the simulated prints written by `python -m pillar.simulate`.
import { readFileSync } from "fs"
import { join } from "path"
import { utils } from "ethers"

export type Step = { k: number; date: string; feeds: Record<string, [number, number, number]>; rebalance?: Record<string, Record<string, number>> }
export type Steps = { simulated: true; method: string; launch_weights: Record<string, Record<string, number>>; steps: Step[] }

export const SIM_DIR = process.env.PILLAR_SIM_DIR || join(__dirname, "..", "app", "public", "sim")
export const loadSteps = (dir = SIM_DIR): Steps => JSON.parse(readFileSync(join(dir, "steps.json"), "utf8"))

export const feedId = (name: string) => utils.id(name)
export const toE8 = (x: number) => utils.parseUnits(x.toFixed(8), 8)

/** Weights as 1e8 integers that sum to exactly 1e8; rounding goes to the largest. */
export function exactWeights(w: Record<string, number>): [string, number][] {
  const out = Object.entries(w).sort((a, b) => b[1] - a[1]).map(([b, x]) => [b, Math.round(x * 1e8)] as [string, number]).filter(([, x]) => x > 0)
  out[0][1] += 1e8 - out.reduce((s, [, x]) => s + x, 0)
  return out
}

/** Largest move accepted without a second key, in bps, by kind of series. Wide enough for ordinary days. */
export function maxMoveBps(name: string) {
  if (name.endsWith(".SPREAD")) return 5000
  if (name.endsWith(".DURATION")) return 4000 // jumps when a bond rolls out of the index
  if (name.endsWith(".YIELD")) return 2500
  return 1000
}
