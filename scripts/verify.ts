// Publishes the source of everything in deployments/43113.json on Snowtrace.   npm run verify:fuji
import { run } from "hardhat"
import { readFileSync } from "fs"
import { join } from "path"

async function main() {
  const list = JSON.parse(readFileSync(join(__dirname, "..", "deployments", "43113.json"), "utf8"))
  const libs = Object.fromEntries(list.filter((x: any) => x.name.startsWith("Lib")).map((x: any) => [x.name, x.address]))
  let failed = 0
  for (const x of list) {
    try {
      await run("verify:verify", { address: x.address, constructorArguments: x.args, libraries: Object.fromEntries(Object.keys(x.libraries).map((k) => { const n = k.split(":").pop()!; return [n, libs[n]] })) })
    } catch (e: any) {
      if (/already verified/i.test(e.message)) continue
      failed++; console.log(`${x.name} ${x.address}: ${e.message.split("\n")[0]}`)
    }
  }
  console.log(`${list.length - failed} of ${list.length} verified`)
  if (failed) process.exitCode = 1
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
