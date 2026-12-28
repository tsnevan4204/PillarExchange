// Runs the publisher and the keeper.   ts-node services/run.ts
//
// PILLAR_KEYS        JSON file with "publisher", "keeper" and optionally "confirmer" private keys
// PILLAR_DEPLOYMENT  deployment file (default app/public/deployment.json)
// PILLAR_SIM_DIR     folder with steps.json (default services/data)
// "confirmer" here lets one machine approve its own large moves. That is for local demos: a real second key is a person.
import { readFileSync } from "fs"
import { join } from "path"
import { providers, Wallet } from "ethers"
import { connect, loadDeployment, thrifty } from "./deployment"
import { Keeper, reason } from "./keeper"
import { Publisher } from "./publisher"
import { loadSteps } from "./sim"

const say = (who: string) => (s: string) => console.log(new Date().toISOString().slice(11, 19), who.padEnd(9), s)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function loop(name: string, seconds: number, fn: () => Promise<any>) {
  for (;;) {
    const t = Date.now()
    try { await fn() } catch (e) { say(name)(`error, will retry: ${reason(e)}`) }
    await sleep(Math.max(500, seconds * 1000 - (Date.now() - t)))
  }
}

export function start() {
  const d = loadDeployment(), rpc = thrifty(new providers.StaticJsonRpcProvider(d.rpc, d.chainId))
  rpc.pollingInterval = d.chainId === 31337 ? 200 : 2000
  const keys = JSON.parse(readFileSync(process.env.PILLAR_KEYS || join(__dirname, "..", ".local", "keys.json"), "utf8"))
  const as = (k: string) => connect(d, new Wallet(keys[k], rpc))
  const pub = new Publisher(d, as("publisher"), loadSteps(), say("publisher")), keeper = new Keeper(d, as("keeper"), say("keeper"))
  const second = keys.confirmer && as("confirmer").registry
  let next = 0
  loop("publisher", 2, async () => {
    if (Date.now() >= next) {
      const before = await pub.current(), at = await pub.next()
      if (at === before && second && before < loadSteps().steps.length - 1) await pub.confirm(second)
      next = Date.now() + d.printEvery * 1000
    }
    await pub.rebalance()
  })
  loop("keeper", 2, () => keeper.tick())
}
if (require.main === module) start()
