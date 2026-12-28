// Publishes the source of everything in deployments/43113.json on Snowtrace.   npm run verify:fuji
import { run } from "hardhat"
import { readFileSync } from "fs"
import { join } from "path"

const API = "https://api.routescan.io/v2/network/testnet/evm/43113/etherscan/api?module=contract&action=getsourcecode&address="
// the time in the address gets past a cache that remembers "not yet"
const published = async (a: string) => !!(await (await fetch(API + a + "&t=" + Date.now())).json()).result?.[0]?.SourceCode
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function main() {
  const list = JSON.parse(readFileSync(join(__dirname, "..", "deployments", "43113.json"), "utf8"))
  const libs = Object.fromEntries(list.filter((x: any) => x.name.startsWith("Lib")).map((x: any) => [x.name, x.address]))
  let failed = 0
  for (const x of list) {
    try {
      if (await published(x.address)) continue
      // the plugin submits the source, then waits for an answer that Snowtrace never gives. so look for ourselves
      const plugin = run("verify:verify", { address: x.address, constructorArguments: x.args, libraries: Object.fromEntries(Object.keys(x.libraries).map((k) => { const n = k.split(":").pop()!; return [n, libs[n]] })) })
      let done = false; plugin.catch(() => {}); for (let i = 0; i < 20 && !done; i++) { await sleep(3000); done = await published(x.address).catch(() => false) }
      if (!done) throw new Error("not published yet; run this again later")
    } catch (e: any) {
      if (/already verified/i.test(e.message)) continue
      failed++; console.log(`${x.name} ${x.address}: ${e.message.split("\n")[0]}`)
    }
  }
  console.log(`${list.length - failed} of ${list.length} verified`)
  process.exit(failed ? 1 : 0)
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
