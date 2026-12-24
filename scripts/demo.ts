// The whole of Pillar on this computer: a local chain, contracts, publisher, keeper and the app.
//   npm run demo             Oracle widens by 100bp at print 6, about two minutes in
//   npm run demo -- default  the long simulated run
// Everything here uses Hardhat's well-known test keys. They are public: never send them real money.
import { spawn, ChildProcess } from "child_process"
import { createServer } from "http"
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "fs"
import { extname, join, normalize } from "path"
import { Contract, providers, utils, Wallet } from "ethers"
import { APP, connect, loadDeployment } from "../services/deployment"

const ROOT = join(__dirname, ".."), LOCAL = join(ROOT, ".local"), PORT = Number(process.env.PORT || 5173), RPC = "http://127.0.0.1:8545"
const DEPLOYMENT = join(LOCAL, "deployment.json"), KEYS = join(LOCAL, "demo-keys.json")
const kids: ChildProcess[] = []
const stop = () => { kids.forEach((k) => k.kill()); process.exit() }
process.on("SIGINT", stop); process.on("SIGTERM", stop)

const bin = (n: string) => join(ROOT, "node_modules", ".bin", n)
function run(cmd: string, args: string[], env = {}, quiet = false) {
  const p = spawn(bin(cmd), args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: ["ignore", quiet ? "ignore" : "inherit", "inherit"] })
  kids.push(p)
  return p
}
const done = (p: ChildProcess) => new Promise<void>((ok, no) => p.on("exit", (c) => (c ? no(new Error(`exit ${c}`)) : ok())))

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".woff2": "font/woff2" }

async function main() {
  mkdirSync(LOCAL, { recursive: true })
  const rpc = new providers.StaticJsonRpcProvider(RPC, 31337); rpc.pollingInterval = 200
  if (await rpc.getBlockNumber().catch(() => -1) >= 0) throw new Error("something is already running on port 8545")
  run("hardhat", ["node"], {}, true)
  while ((await rpc.getBlockNumber().catch(() => -1)) < 0) await new Promise((r) => setTimeout(r, 300))

  const key = (i: number) => utils.HDNode.fromMnemonic("test test test test test test test test test test test junk").derivePath(`m/44'/60'/0'/0/${i}`).privateKey
  const w = (i: number) => new Wallet(key(i), rpc), addr = (i: number) => w(i).address
  writeFileSync(KEYS, JSON.stringify({ publisher: key(1), keeper: key(2), confirmer: key(3) }))
  await done(run("hardhat", ["run", "--no-compile", "scripts/deploy.ts", "--network", "localhost"], {
    PILLAR_DEPLOYMENT: DEPLOYMENT, PILLAR_PUBLISHER: addr(1), PILLAR_KEEPER: addr(2), PILLAR_CONFIRMER: addr(3),
    PILLAR_PRINT_EVERY: process.env.PILLAR_PRINT_EVERY || "20",
  }))
  const d = loadDeployment(DEPLOYMENT), owner = connect(d, w(0))

  // someone else is already in the market: an LP with $1m and a protection seller on each issuer
  const lp = connect(d, w(4)), seller = connect(d, w(5)), wait = async (tx: Promise<any>) => (await tx).wait()
  const { FLAGS, subAccount } = require("../app/public/orders.js")
  const mint = new Contract(d.usdc, ["function mint(address,uint256)"], w(0))
  for (const s of [lp, seller]) {
    const a = await s.usdc.signer.getAddress()
    await wait(mint.mint(a, utils.parseUnits("2000000", 6))); await wait(s.usdc.approve(d.orderBook, utils.parseUnits("2000000", 6)))
  }
  await wait(lp.book.placeLiquidityOrder(utils.parseUnits("1000000", 6), true))
  for (const [i, units] of [300, 200, 150].entries()) {
    await wait(seller.book.placePositionOrder(subAccount(addr(5), i + 1, false), utils.parseUnits(String(units * 40), 6), utils.parseEther(String(units)),
      0, FLAGS.OPEN | FLAGS.MARKET, 0, { tpPrice: 0, slPrice: 0, tpslDeadline: 0 }))
  }
  const scenario = process.argv[2] === "default" ? {} : { PILLAR_SIM_DIR: join(ROOT, "services", "data", "widen") }
  run("ts-node", ["-T", "services/run.ts"], { PILLAR_DEPLOYMENT: DEPLOYMENT, PILLAR_KEYS: KEYS, ...scenario })

  createServer(async (req, res) => {
    const path = decodeURIComponent((req.url || "/").split("?")[0])
    // local only: act out a credit event as the owner would.  curl -X POST localhost:5173/demo/ORCL/halt|settle|resume
    const m = req.method === "POST" && path.match(/^\/demo\/([A-Z]+)\/(halt|settle|resume)$/)
    if (m) {
      const id = d.issuers.indexOf(m[1]) + 1
      try {
        await wait(m[2] === "settle" ? owner.pool.settleMarket(id, 40000) : owner.pool[`${m[2]}Market`](id))
        res.end("ok\n")
      } catch (e: any) { res.statusCode = 400; res.end(String(e.reason || e.message) + "\n") }
      return
    }
    let file = path === "/deployment.json" ? DEPLOYMENT : join(APP, normalize("/" + path))
    if (path === "/") file = join(APP, "index.html")
    if (!existsSync(file) || !statSync(file).isFile()) { res.statusCode = 404; return void res.end("not found") }
    res.setHeader("content-type", TYPES[extname(file)] || "application/octet-stream"); res.setHeader("cache-control", "no-store")
    res.end(readFileSync(file))
  }).listen(PORT, "127.0.0.1", () => console.log(`\nPillar is running at http://localhost:${PORT}  (Ctrl+C to stop)\n`))
}
main().catch((e) => { console.error(String(e.message || e)); stop() })
