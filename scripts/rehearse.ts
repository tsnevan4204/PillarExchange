// Rehearses the Fuji deployment on a private copy of Fuji: the same command, keys, owner handover and services.
//   npm run rehearse
import { spawn, ChildProcess } from "child_process"
import { join } from "path"
import { Contract, providers, utils } from "ethers"
import { connect, loadDeployment } from "../services/deployment"

const ROOT = join(__dirname, ".."), FILE = join(ROOT, ".local", "rehearsal.json"), kids: ChildProcess[] = []
const run = (cmd: string, args: string[], env = {}, quiet = false) => {
  const p = spawn(cmd, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: ["ignore", quiet ? "ignore" : "inherit", "inherit"] }); kids.push(p); return p
}
const check = (ok: boolean, what: string) => { console.log(ok ? "ok  " : "FAIL", what); if (!ok) process.exitCode = 1 }
async function main() {
  const rpc = new providers.StaticJsonRpcProvider("http://127.0.0.1:8545", 43113); rpc.pollingInterval = 200
  const up = () => rpc.getBlockNumber().then(() => true, () => false)
  if (await up()) throw new Error("something is already running on port 8545")
  run("node_modules/.bin/hardhat", ["node"], { PILLAR_FORK: "1" }, true)
  while (!(await up())) await new Promise((r) => setTimeout(r, 300))
  const { Wallet } = await import("ethers"), keys = JSON.parse(require("fs").readFileSync(join(ROOT, ".local", "keys.json"), "utf8"))
  const deployer = new Wallet(keys.deployer).address, owner = Wallet.createRandom().address, before = utils.parseEther("0.5")
  await rpc.send("hardhat_setBalance", [deployer, utils.hexValue(before)])
  const code = await new Promise((ok) => run("bash", ["scripts/fuji.sh", owner], { PILLAR_NETWORK: "rehearsal", PILLAR_REHEARSAL: "1", PILLAR_DEPLOYMENT: FILE, PILLAR_RPC: "http://127.0.0.1:8545", PILLAR_PRINT_EVERY: "5" }).on("exit", ok))
  if (code) throw new Error("the deployment failed")
  const d = loadDeployment(FILE), sys = connect(d, rpc)
  await rpc.send("hardhat_impersonateAccount", [owner]); await rpc.send("hardhat_setBalance", [owner, utils.hexValue(before)])
  const boss = rpc.getSigner(owner), own = ["function owner() view returns (address)", "function takeOwnership()"]
  for (const a of [d.pool, d.orderBook]) { const c = new Contract(a, own, boss); await (await c.takeOwnership()).wait(); check((await c.owner()) === owner, `owner took over ${a}`) }
  const round = async () => (await sys.feed("CDS.AAPL.5Y.MARK").latestRound()).toNumber(), r0 = await round()
  await (await sys.usdc.connect(boss).faucet()).wait()
  await (await sys.usdc.connect(boss).approve(d.orderBook, utils.parseUnits("50000", 6))).wait()
  await (await sys.book.connect(boss).placeLiquidityOrder(utils.parseUnits("50000", 6), true)).wait()
  run("node_modules/.bin/ts-node", ["-T", "services/run.ts"], { PILLAR_DEPLOYMENT: FILE })
  const until = Date.now() + 45000
  while (Date.now() < until && ((await round()) < r0 + 3 || (await sys.pool.getPool()).value.isZero())) await new Promise((r) => setTimeout(r, 500))
  check((await round()) >= r0 + 3, "the publisher posted three prints"); check(!(await sys.pool.getPool()).value.isZero(), "the keeper filled the owner's pool deposit")
}
main().catch((e) => { console.error(String(e.message || e)); process.exitCode = 1 }).finally(() => { kids.forEach((k) => k.kill()); process.exit() })
