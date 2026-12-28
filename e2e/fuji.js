// Uses the deployed app like real people would, on Fuji, with throwaway wallets:  npm run e2e:fuji
// Needs `npm run services` running, and a little test AVAX left in the deployer. Prints come every few minutes, so this is slow.
// The deposits stay in the pool, so that visitors have something to trade against.
const { createServer } = require("http"), { join, extname, normalize } = require("path"), fs = require("fs"), assert = require("assert")
const { providers, Wallet, utils } = require("ethers"), { chromium } = require("playwright")
require("ts-node/register/transpile-only"); const { thrifty } = require("../services/deployment.ts")
const ROOT = join(__dirname, ".."), APP = join(ROOT, "app", "public"), PORT = 5373, SHOTS = process.env.SHOTS, SLOW = Number(process.env.WAIT || 1500) * 1000
const d = JSON.parse(fs.readFileSync(join(APP, "deployment.json"))), rpc = thrifty(new providers.StaticJsonRpcProvider(d.rpc, d.chainId))
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".woff2": "font/woff2" }
const near = (a, b, tol, what) => assert(Math.abs(a - b) <= tol, `${what}: ${a}, expected ${b} ± ${tol}`)
const money = (s) => { const m = s.replace(/,/g, "").match(/([−-]?)\+?\$([\d.]+)/); return m ? (m[1] ? -1 : 1) * Number(m[2]) : NaN }

const FILE = join(ROOT, ".local", "test-keys.json"), saved = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE)) : {}
const NAMES = ["lp1", "lp2", "lp3", "hedger", "seller"]
for (const k of NAMES) saved[k] ??= Wallet.createRandom().privateKey
fs.writeFileSync(FILE, JSON.stringify(saved, null, 1), { mode: 0o600 })
const w = Object.fromEntries(NAMES.map((k) => [k, new Wallet(saved[k], rpc)]))

/** A browser wallet. Signing happens here, so no key ever enters the page. */
async function wallet(page, who) {
  await page.exposeFunction("walletCall", async (method, params) => {
    if (method === "eth_sendTransaction") {
      const { from, gas, ...tx } = params[0]; return (await who.sendTransaction({ ...tx, gasLimit: gas })).hash
    }
    return rpc.send(method, params || [])
  })
  await page.addInitScript(({ me, chain }) => {
    window.ethereum = { on() {}, async request({ method, params }) {
      if (method === "eth_chainId") return chain
      if (method === "eth_accounts" || method === "eth_requestAccounts") return [me]
      return window.walletCall(method, params)
    } }
  }, { me: who.address, chain: utils.hexValue(d.chainId) })
}
async function person(browser, name, who, fn) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 }), page = await ctx.newPage(), t = Date.now()
  page.setDefaultTimeout(60000); page.on("pageerror", (e) => console.log(`     ${name}: page error ${e.message}`)); await wallet(page, who)
  await page.addInitScript(() => { window.said = []; new MutationObserver((l) => l.forEach((m) => m.target.id === "toast" && m.addedNodes.forEach((x) => window.said.push(x.textContent)))).observe(document, { childList: true, subtree: true }) })
  const h = {
    page, text: (s) => page.textContent(s), go: async (x) => { await page.evaluate((v) => { location.hash = v }, x); await page.waitForTimeout(300) },
    open: async (x) => { await page.goto(`http://localhost:${PORT}/${x}`); await page.waitForSelector("#bal") },
    said: async (t, wait = 60000) => { await page.waitForFunction((t) => { const i = window.said.findIndex((x) => x.includes(t)); if (i < 0) return false; window.said.splice(i, 1); return true }, t, { timeout: wait }); console.log(`     ${name}: ${t}`) },
    has: (s, t, wait = 60000) => page.waitForFunction(([s, t]) => document.querySelector(s)?.textContent.includes(t), [s, t], { timeout: wait }),
    shot: async (f) => { if (SHOTS) { await page.evaluate(() => scrollTo(0, 0)); await page.screenshot({ path: join(SHOTS, f + ".png"), fullPage: true }) } },
    funds: async (least = 50000) => { if (money(await page.textContent("#bal")) < least) { if (await page.$("#faucet")) { await page.click("#faucet"); await h.said("test USDC added") } else await page.evaluate(() => Chain.faucet()) } await page.waitForFunction((v) => Number(document.querySelector("#bal").textContent.replace(/[$,]/g, "")) >= v, least) },
  }
  try { await fn(h); console.log(`ok   ${name} (${Math.round((Date.now() - t) / 1000)}s)`) }
  catch (e) { process.exitCode = 1; console.log(`FAIL ${name}: ${e.message.split("\n").slice(0, 3).join(" | ")} [said: ${await page.evaluate(() => window.said.join(" / ")).catch(() => "")}]`); await h.shot("failed-" + name.replace(/\W+/g, "-")).catch(() => {}) }
  finally { await ctx.close() }
}
const deposit = async (h) => {
  const { page } = h; await h.open("#/pool"); await h.funds(5000); await page.click("#max"); await page.click("#go"); await h.said("Deposit placed"); await h.said("Deposit added", SLOW); await h.shot("fuji-pool")
}
const noPositions = (h) => h.page.waitForFunction(() => !document.querySelector("#table").textContent)
async function closeAll(h) {
  await h.page.waitForTimeout(1000); if (!(await h.page.$("#table button:has-text('Close')"))) return
  await h.page.click("#table button:has-text('Close')"); await h.said("Closing at the next price"); await h.said("Position closed", SLOW); await noPositions(h)
}
/** Redeem the Oracle basket and sell the one bond, whatever is held of them. */
async function sellAll(h) {
  const { page } = h
  for (const [where, tab, done] of [["#/bonds/ORCL", "Sell", "Sold"], ["#/bonds/ORCL/ORCL-2035", "Sell", "Bond sold"]]) {
    await h.go(where); await page.click(`#side button:has-text('${tab}')`); await page.waitForTimeout(500); await page.click("#max"); await page.waitForTimeout(300); if (await page.isDisabled("#go")) continue
    await page.click("#go"); await h.said(done, SLOW); await page.waitForTimeout(8000)
  }
}
async function hedger(h) {
  const { page } = h; await h.open("#/portfolio"); await h.funds(16000); await page.waitForTimeout(8000); const start = money(await h.text("#total")); await h.go("#/trade/ORCL"); await closeAll(h); await sellAll(h); await h.go("#/bonds/ORCL/ORCL-2035") // earlier runs may have left it holding bonds
  await page.click("#side button:has-text('Buy')"); await page.fill("#amt", "5000"); await page.click("#go"); await h.said("Bond bought"); await h.shot("fuji-bond")
  await h.go("#/bonds/ORCL"); await page.fill("#amt", "10000"); await page.click("#go"); await h.said("Order placed"); await h.said("Bought", SLOW); await page.waitForSelector("#hedge a"); await h.shot("fuji-basket")
  await h.go("#/portfolio"); await page.click("#risk a:has-text('Protect')"); await page.waitForSelector("#size"); await page.click("#go"); await h.said("Order placed"); await h.said("Order filled: Oracle", SLOW)
  await page.click("#table button:has-text('Manage')"); await page.fill("#mamt", "300"); await page.click("#madd"); await h.said("Margin added")
  await page.fill("#mpart", "2000"); await page.click("#mclose"); await h.said("Closing at the next price"); await h.said("Position closed", SLOW); await h.shot("fuji-trade")
  await h.go("#/portfolio"); await h.has("#risk", "Oracle"); near(money(await h.text("#total")), start, start * 0.03, "portfolio total"); await h.shot("fuji-portfolio")
  const cell = (c) => page.textContent(`#risk tr:has-text("Oracle") td:nth-child(${c})`); const lose = money(await cell(2)), won = money(await cell(3)); assert(lose < 0 && won > -lose * 0.6, `hedge ${won} against ${lose}`)
  await page.click("#history summary"); await h.has("#acts", "Closed"); await h.has("#acts", "Opened"); await h.go("#/feeds"); await h.shot("fuji-feeds"); await h.go("#/feeds/CDS.ORCL.5Y.SPREAD"); await page.waitForSelector("#chart svg"); await h.shot("fuji-feed")
  await h.go("#/trade/ORCL"); await closeAll(h) // leave nothing behind: capacity is for visitors
  await sellAll(h)
  await h.go("#/portfolio"); near(money(await h.text("#bal")), start, start * 0.03, "cash after selling everything"); near(money(await h.text("#total")), money(await h.text("#bal")), 5, "nothing else left")
}
async function seller(h) {
  const { page } = h; await h.open("#/trade/CRWV"); await h.funds(); await page.click("#side button:has-text('Sell')"); await page.fill("#size", "10000"); await page.click("#go"); await h.said("Order placed"); await h.said("Order filled: CoreWeave", SLOW)
  await page.click("#table button:has-text('Manage')"); await page.fill("#mtp", "1.5"); await page.fill("#msl", "9"); await page.click("#mset"); await h.said("stop loss set"); await h.has("#orders", "Stop loss")
  await page.click("#table button:has-text('Close')"); await h.said("Closing at the next price"); await h.said("Position closed", SLOW); await page.waitForFunction(() => !document.querySelector("#table").textContent && !document.querySelector("#orders").textContent, null, { timeout: SLOW })
}

async function main() {
  const from = new Wallet(JSON.parse(fs.readFileSync(join(ROOT, ".local", "keys.json"))).deployer, rpc), need = utils.parseEther("0.002")
  for (const x of Object.values(w)) if ((await x.getBalance()).lt(need.div(2))) await (await from.sendTransaction({ to: x.address, value: need })).wait()
  const server = createServer((q, r) => { const p = decodeURIComponent(q.url.split("?")[0]), f = join(APP, normalize(p === "/" ? "/index.html" : p)); if (!fs.existsSync(f) || !fs.statSync(f).isFile()) { r.statusCode = 404; return r.end() } r.setHeader("content-type", TYPES[extname(f)] || "text/plain"); r.end(fs.readFileSync(f)) }).listen(PORT)
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true })
  const browser = await chromium.launch(), only = process.argv[2]
  try {
    const run = (name, who, fn) => (!only || name.includes(only) ? person(browser, name, w[who], fn) : null)
    await Promise.all(["lp1", "lp2", "lp3"].map((k) => run(`${k} deposits`, k, deposit)))
    await Promise.all([run("hedger buys bonds and hedges them", "hedger", hedger), run("seller earns premium with a stop loss", "seller", seller)])
  } finally { await browser.close(); server.close() }
}
main().catch((e) => { console.error(e); process.exit(1) })
