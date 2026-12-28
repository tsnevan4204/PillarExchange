// Drives the real app in a browser against a local chain:  npm run e2e   (needs the playwright package)
// Starts `scripts/demo.ts` itself, then runs separate people side by side, each with their own account.
const { spawn } = require("child_process"), { join } = require("path"), { mkdirSync } = require("fs"), assert = require("assert")
const { chromium, devices } = require("playwright")
const ROOT = join(__dirname, ".."), PORT = 5273, URL = `http://localhost:${PORT}/`, SHOTS = process.env.SHOTS
if (SHOTS) mkdirSync(SHOTS, { recursive: true })
const problems = [], results = []
const near = (a, b, d, what) => assert(Math.abs(a - b) <= d, `${what}: ${a}, expected ${b} ± ${d}`)
const money = (s) => { const m = s.replace(/,/g, "").match(/([−-]?)\+?\$([\d.]+)/); return m ? (m[1] ? -1 : 1) * Number(m[2]) : NaN }

/** A browser wallet that signs with account `i` of the local chain. */
const wallet = (i, o = {}) => ({ i, chain: "0x7a69", ...o })
const inject = ({ i, chain }) => {
  let allowed = false, id = 0; window.walletLog = []; window.decline = false
  const rpc = async (method, params = []) => {
    const r = await (await fetch("http://127.0.0.1:8545", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) })).json()
    if (r.error) throw Object.assign(new Error(r.error.message), r.error); return r.result
  }
  window.ethereum = { on() {}, async request({ method, params }) {
    window.walletLog.push(method)
    if (method === "eth_chainId") return chain
    if (method === "eth_requestAccounts") allowed = true
    if (method === "eth_accounts" || method === "eth_requestAccounts") return allowed ? [(await rpc("eth_accounts"))[i]] : []
    if (method === "wallet_switchEthereumChain") { if (!window.knows) throw Object.assign(new Error("unknown chain"), { code: 4902 }); chain = params[0].chainId; return null }
    if (method === "wallet_addEthereumChain") { chain = params[0].chainId; return null }
    if (method === "eth_sendTransaction" && window.decline) throw Object.assign(new Error("User rejected the request."), { code: 4001 })
    return rpc(method, params)
  } }
}

async function person(browser, name, fn, o = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2, ...o.device }), page = await ctx.newPage()
  page.setDefaultTimeout(40000)
  page.on("pageerror", (e) => problems.push(`${name}: ${e.message}`))
  page.on("console", (m) => { if (m.type() === "error" && !o.expectErrors) problems.push(`${name}: ${m.text().slice(0, 200)}`) })
  await page.addInitScript(() => { window.said = []; new MutationObserver((l) => l.forEach((m) => m.target.id === "toast" && m.addedNodes.forEach((x) => window.said.push(x.textContent)))).observe(document, { childList: true, subtree: true }) })
  if (o.wallet) await page.addInitScript(inject, o.wallet)
  const h = {
    page, open: async (hash = "") => { await page.goto(URL + hash); await page.waitForSelector("h1") },
    toast: (t) => page.waitForSelector(`#toast div:has-text("${t}")`), text: (s) => page.textContent(s),
    waitText: (s, t, timeout) => page.waitForFunction(([s, t]) => document.querySelector(s)?.textContent.includes(t), [s, t], { timeout }),
    shot: async (f) => { if (SHOTS) { await page.evaluate(() => scrollTo(0, 0)); await page.screenshot({ path: join(SHOTS, f + ".png"), fullPage: true }) } },
    funds: async () => { if (await page.$("#connect")) await page.click("#connect"); await page.click("#faucet"); await h.waitText("#bal", "$100,000.00") },
    go: async (hash) => { await page.evaluate((x) => { location.hash = x }, hash); await page.waitForTimeout(150) },
    cell: (row, col) => page.textContent(`#table tbody tr:nth-child(${row}) td:nth-child(${col})`),
    fits: async (what) => { const w = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]); assert(w[0] <= w[1], `${what} is ${w[0]}px wide on a ${w[1]}px screen`) },
  }
  const t = Date.now()
  try { await fn(h); results.push([true, name, Date.now() - t]) }
  catch (e) { results.push([false, name, Date.now() - t, e.message.split("\n").slice(0, 4).join(" | ") + ` [app said: ${await page.evaluate(() => window.said.join(" / ")).catch(() => "")}] [err: ${await page.textContent("#err").catch(() => "")}]`]); await page.screenshot({ path: join(SHOTS || "/tmp", "failed-" + name.replace(/\W+/g, "-") + ".png") }).catch(() => {}) }
  finally { await ctx.close() }
}

const journeys = {
  async "buys Oracle bonds, hedges them, and the spread jumps"(h) {
    const { page } = h
    await h.open(); await h.waitText("#hp", "bp"); await h.shot("home"); await page.click(".hero a:has-text('Browse bonds')"); await h.waitText("h1", "by company"); await h.shot("bonds"); await page.click("#only button:has-text('Oracle')"); assert(!(await h.text("#singles")).includes("Apple"), "the company filter works"); await page.click("#connect"); await h.waitText("#notice", "You need test dollars"); await h.funds(); await page.waitForFunction(() => !document.querySelector("#notice").textContent)
    await page.click("#rows a:has-text('Oracle')"); await page.fill("#amt", "20,000"); await page.click("#go"); await h.toast("Order placed")
    await h.waitText("#pending", "$20,000.00"); await h.toast("Bought"); await page.waitForSelector("#hedge a"); await page.waitForFunction(() => !document.querySelector("#pending").textContent)
    const value = money(await h.text("#hedge h3")); near(value, 19980, 25, "basket value after buying")
    await page.click("#hedge a"); await page.waitForSelector("#size")
    const size = Number((await page.inputValue("#size")).replace(/,/g, "")); near(size, 36000, 3500, "suggested hedge")
    assert(await page.isHidden("#limbox"), "limit field is hidden for a next-price order")
    await page.click("#go"); await h.toast("Order placed"); await page.click("#list button:has-text('Orders')"); await h.waitText("#table", "Waiting for the next price")
    await h.toast("Order filled: ORCL"); await page.click("#list button:has-text('Positions')"); await h.waitText("#table", "Oracle")
    await page.waitForFunction(() => parseFloat(document.querySelector("#stats b").textContent) > 190); await page.waitForTimeout(300) // the 100bp jump
    const pnl = money(await h.cell(1, 5)); assert(pnl > 1200 && pnl < 1900, `hedge gained ${pnl}`); assert(/At a spread of 0 bp: −\$.*: \+\$/.test(await page.getAttribute("#payoff svg", "aria-label")), "the payoff chart loses below and gains above"); await h.shot("trade")
    await h.go("#/bonds/ORCL"); const after = money(await h.text("#hedge h3")), lost = value - after
    assert(pnl / lost > 0.75 && pnl / lost < 1.3, `hedge gained ${pnl}, basket lost ${lost}`); await h.shot("basket")
    await h.go("#/trade/ORCL"); await page.click("#table button:has-text('Close')"); await h.toast("Position closed"); await h.waitText("#table", "No positions")
    await page.click("#list button:has-text('Activity')"); await h.waitText("#table", "Closed"); await h.waitText("#table", "Opened"); near(money(await h.cell(1, 4)), pnl, 250, "profit in the activity list")
    await h.go("#/bonds/ORCL"); await page.click("#side button:has-text('Redeem')"); await page.click("#max"); await page.click("#go"); await h.toast("Order placed"); await h.toast("Redeemed")
    await page.waitForFunction(() => !document.querySelector("#hedge").textContent); const end = money(await h.text("#bal")); near(end, 100000 - lost + pnl, 450, "cash at the end")
  },

  async "uses a wallet on the wrong network, declines, then sells protection with a limit"(h) {
    const { page } = h
    await h.open("#/trade/AAPL"); assert.equal((await h.text("#go")).trim(), "Connect to trade")
    await h.funds(); const log = await page.evaluate(() => window.walletLog.join()); assert(log.includes("wallet_switchEthereumChain") && log.includes("wallet_addEthereumChain"), log)
    await page.click("#side button:has-text('Sell')"); assert.equal(await page.getAttribute("#lev", "max"), "4"); assert((await h.text("#def")).includes("−"), "a default is shown as a loss")
    await page.evaluate(() => { window.decline = true }); await page.click("#go"); await h.toast("You declined"); await page.evaluate(() => { window.decline = false })
    await page.fill("#size", "2,000,000"); await h.waitText("#err", "can take"); assert(await page.isDisabled("#go"))
    await page.fill("#size", "200000"); await page.fill("#lev", "1"); await h.waitText("#err", "enough test USDC"); await page.fill("#lev", "4"); await page.fill("#size", "abc"); assert(await page.isDisabled("#go")); await page.fill("#size", "10000")
    await page.click("#kind button:has-text('Limit')"); await page.fill("#lim", "400"); await page.click("#go"); await h.toast("Limit order placed")
    await page.click("#list button:has-text('Orders')"); await h.waitText("#table", "Waiting for your limit", 60000); assert(await page.isDisabled("#table button"), "can't cancel in the first five minutes")
    await page.click("#kind button:has-text('Next price')"); await page.click("#go"); await h.toast("Order filled: AAPL"); await page.click("#list button:has-text('Positions')"); await h.waitText("#table", "Selling protection")
    await page.click("#faucet"); await h.toast("once an hour")
    await page.reload(); await page.waitForSelector("#connect")
  },

  async "deposits in the pool and withdraws"(h) {
    const { page } = h
    await h.open("#/pool"); await h.funds(); await page.fill("#amt", "50000"); await page.click("#go"); await h.toast("Deposit placed"); await h.waitText("#pending", "Deposit $50,000.00")
    await h.toast("Deposit added"); await page.waitForFunction(() => /\$4[89],|\$50,/.test(document.querySelector("#stats").textContent)); await h.shot("pool")
    await page.click("#side button:has-text('Withdraw')"); await page.click("#max"); await page.click("#go"); await h.toast("Withdrawal placed"); await h.toast("Withdrawal paid")
    near(money(await h.text("#bal")), 99900, 150, "cash after a round trip")
    // an order filled before the app next reads the chain is still announced, and one that ran out of time isn't called filled
    await page.evaluate(() => { window.reads = Chain.refresh; Chain.refresh = async () => {}; window.said = [] }); await page.click("#side button:has-text('Deposit')"); await page.fill("#amt", "1000"); await page.click("#go"); await h.toast("Deposit placed")
    await page.waitForFunction(async () => (await Chain.c.book.getOrders(0, 300)).orderArray.every((o) => PillarOrders.decode(o).owner !== Chain.me.toLowerCase())); await page.evaluate(() => { Chain.refresh = window.reads })
    await page.waitForFunction(() => window.said.filter((x) => x.includes("Deposit added")).length === 1)
    await page.evaluate(() => { const o = { id: 1e9, type: "position", t: "AAPL", placedAt: Chain.s.time, isMarket: true, isOpen: true }; Chain.announce({ orders: [o], basketOrders: [], positions: [] }, { ...Chain.s, orders: [], time: o.placedAt + 5 * 86400 }, []) }); await h.toast("expired without filling")
  },

  async "buys one bond, manages a position and sees it all in the portfolio"(h) {
    const { page } = h, bp = async () => parseFloat(await h.text("#stats b"))
    const marginIs = (v) => page.waitForFunction((v) => Math.abs(Number(document.querySelector("#table tbody td:nth-child(7)").textContent.replace(/[$,]/g, "")) - v) < 1, v)
    await h.open("#/portfolio"); await h.waitText("#gate", "Connect a wallet"); await h.go("#/bonds"); await page.click("#singles tr:first-child a"); await h.waitText("h1", "Apple"); await h.funds()
    await page.fill("#amt", "10000"); await page.click("#go"); await h.toast("Bond bought"); await h.waitText("#bal", "$90,000.00"); await page.waitForSelector("#chart svg"); await h.shot("bond")
    await h.go("#/bonds/AAPL"); await page.fill("#amt", "5000"); await page.click("#go"); await h.toast("Bought"); await h.go("#/trade/AAPL"); await page.fill("#size", "8000"); await page.fill("#lev", "4"); await page.click("#go"); await h.toast("Order filled: AAPL")
    await page.click("#table button:has-text('Manage')"); const margin = money(await h.cell(1, 7))
    await page.fill("#mamt", "300"); await page.click("#madd"); await h.toast("Margin added"); await marginIs(margin + 300); await page.fill("#mamt", "90000"); await page.click("#mtake"); await h.toast("You can withdraw up to")
    await page.fill("#mamt", "200"); await page.click("#mtake"); await h.toast("Withdrawal placed"); await h.toast("Margin withdrawn"); await marginIs(margin + 100)
    await page.fill("#mpart", "3,000"); await page.click("#mclose"); await h.toast("Closing at the next price"); await h.toast("Position closed"); await page.waitForFunction(() => document.querySelector("#table tbody td:nth-child(3)")?.textContent === "$5,000")
    await page.fill("#mpart", "9000"); await page.click("#mclose"); await h.toast("smaller than that"); const at = await bp(); await page.fill("#mtp", String(Math.round(at - 10))); await page.click("#mset"); await h.toast("must be above")
    await page.fill("#mtp", String(Math.round(at + 400))); await page.fill("#msl", String(Math.max(1, Math.round(at / 3)))); await h.shot("manage"); await page.click("#mset"); await h.toast("stop loss set"); await h.waitText("#mexit", "Already set"); assert(await page.isDisabled("#mset"))
    await page.click("#list button:has-text('Orders')"); await h.waitText("#table", "Take profit"); await h.waitText("#table", "Stop loss")
    await h.go("#/portfolio"); await h.waitText("#risk", "Apple"); await h.shot("portfolio"); near(money(await h.text("#total")), 99980, 80, "portfolio total")
    const row = (c) => page.textContent(`#risk tr:first-child td:nth-child(${c})`), lose = money(await row(3)), won = money(await row(4)), net = money(await row(5)); assert(lose < 0 && won > 0, `${lose} ${won}`); near(net, lose + won, 0.02, "net risk"); near(money(await row(2)), 14985, 40, "bonds")
    await h.go("#/trade/AAPL"); await page.click("#table button:has-text('Close')"); await h.toast("Position closed"); await page.click("#list button:has-text('Orders')"); await h.waitText("#table", "No open orders")
    await h.go("#/bonds/AAPL/AAPL-2028"); await page.click("#side button:has-text('Sell')"); await page.click("#max"); await page.click("#go"); await h.toast("Bond sold"); await page.waitForFunction(() => document.querySelector("#max").textContent.startsWith("$0.0"))
  },

  async "a stop loss closes the position"(h) {
    const { page } = h
    await h.open("#/trade/ORCL"); await h.funds(); await page.click("#side button:has-text('Sell')"); await page.fill("#size", "5000"); await page.click("#go"); await h.toast("Order filled: ORCL"); await page.click("#table button:has-text('Manage')")
    const at = parseFloat(await h.text("#stats b")); if (at > 180) return; await page.fill("#mtp", "20"); await page.fill("#msl", "170"); await page.click("#mset"); await h.toast("stop loss set") // Oracle is about to jump 100bp
    await h.toast("Position closed"); await h.waitText("#table", "No positions"); await page.click("#list button:has-text('Orders')"); await h.waitText("#table", "No open orders"); await page.click("#list button:has-text('Activity')"); await h.waitText("#table", "Closed"); assert(money(await h.cell(1, 4)) < -100, "the jump cost money")
  },

  async "reads the feeds"(h) {
    const { page } = h
    await h.open("#/feeds"); assert.equal(await page.$$eval("main tbody tr", (r) => r.length), 30); await h.shot("feeds"); await page.click("#fORCL a:has-text('Credit spread')"); await h.waitText("h1", "Oracle: credit spread"); await h.waitText("#stats", "Prints so far"); await page.waitForSelector("#chart svg"); await page.waitForSelector("#rows tr:nth-child(2)")
    const v = await h.text("#p"); assert(/bp$/.test(v), v); await h.shot("feed"); await h.go("#/feeds/BOND.CRWV-NOPE"); await h.waitText("h1", "Price feeds")
  },

  async "reads every page on a phone"(h) {
    const { page } = h
    for (const [hash, name] of [["#/", "home"], ["#/bonds", "bonds"], ["#/bonds/AAPL", "basket"], ["#/trade/CRWV", "trade"], ["#/pool", "pool"], ["#/portfolio", "portfolio"], ["#/feeds", "feeds"], ["#/feeds/CDS.ORCL.5Y.MARK", "feed"], ["#/bonds/ORCL/ORCL-2036", "bond"]]) {
      await h.go(hash).catch(() => {}); if (hash === "#/") await h.open(hash); await page.waitForTimeout(600); await h.fits(name); await h.shot("phone-" + name)
    }
    await h.funds(); await h.go("#/trade/CRWV"); await page.fill("#size", "5000"); await page.tap("#go"); await h.toast("Order filled: CRWV"); await h.waitText("#table", "CoreWeave"); await page.click("#table button:has-text('Manage')"); await h.fits("trade with a position"); await h.shot("phone-manage")
  },

  async "works with the keyboard and names every control"(h) {
    const { page } = h
    await h.open("#/trade/AAPL"); await page.keyboard.press("Tab"); assert.equal(await page.evaluate(() => document.activeElement.textContent), "Skip to content")
    for (const hash of ["#/", "#/bonds", "#/bonds/CRWV", "#/trade/AAPL", "#/pool", "#/portfolio", "#/feeds", "#/feeds/PILLAR.AAPL.YIELD", "#/bonds/AAPL/AAPL-2028"]) {
      await h.go(hash); await page.waitForTimeout(200)
      const bad = await page.$$eval("button,a,input", (all) => all.filter((e) => !(e.textContent.trim() || e.getAttribute("aria-label") || e.closest("label") || (e.id && document.querySelector(`label[for="${e.id}"]`)))).map((e) => e.outerHTML))
      assert.deepEqual(bad, [], hash); assert.equal(await page.$$eval("h1", (x) => x.length), 1)
    }
    await h.go("#/bonds/ZZZ"); await h.waitText("h1", "Corporate bonds"); await h.go("#/trade/ORCL?size=<img>"); await h.waitText("h1", "Oracle"); assert.equal(await page.inputValue("#size"), "10,000")
  },

  async "says so when the network or the deployment is missing"(h) {
    const { page } = h
    await h.open("#/bonds"); await page.waitForSelector("#rows tr"); await page.route("http://127.0.0.1:8545/", (r) => r.abort()); await h.waitText("#strip", "Can't reach the network"); assert(await page.$("#rows tr"), "last prices stay")
    await page.unroute("http://127.0.0.1:8545/"); await h.waitText("#strip", "Testnet"); await page.route("**/deployment.json", (r) => r.fulfill({ status: 404 })); await page.reload(); await h.waitText("h1", "Not deployed")
  },
}

async function creditEvent(h) {
  const { page } = h, demo = async (step) => { const r = await fetch(`${URL}demo/CRWV/${step}`, { method: "POST" }); assert.equal(r.status, 200, await r.text()) }
  await h.open("#/trade/CRWV"); await h.funds(); await page.fill("#size", "20000"); await page.click("#go"); await h.toast("Order filled: CRWV"); await h.waitText("#table", "CoreWeave")
  const cash = money(await h.text("#bal")), margin = money(await h.cell(1, 7)), entry = Number((await h.cell(1, 4)).split("/")[0])
  await demo("halt"); await h.waitText("#state", "Halted"); await h.waitText("#err", "closed to new trades"); assert(!(await page.$("#table tbody button")), "nothing to press while halted")
  await demo("settle"); await h.waitText("#state", "Settled at 160.00"); await h.shot("default")
  await page.waitForFunction((c) => Number(document.querySelector("#bal").textContent.replace(/[$,]/g, "")) > c + 1000, cash) // the keeper pays it out
  near(money(await h.text("#bal")) - cash, margin + 200 * (160 - entry), 5, "payout"); await h.toast("paid out"); await h.waitText("#table", "No positions")
}

async function ownerDesk(h) {
  const { page } = h, press = (row, label) => page.click(`#rows tr:has-text("${row}") button:has-text("${label}")`)
  await h.open("#/owner"); await h.waitText("#take", "Connect the owner"); assert(await page.isDisabled("#rows button")); await page.click("#connect"); await page.waitForSelector("#rows button:not([disabled])")
  await press("Apple", "Halt"); await h.toast("Market halted"); await press("Apple", "Resume"); await h.toast("Market resumed")
  await press("Oracle", "Halt"); await page.waitForSelector("#rows tr:has-text('Oracle') button:has-text('Settle')"); await page.fill("#rec", "140"); await press("Oracle", "Settle"); await h.toast("between 0 and 100")
  
  // a new machine takes over from the old one
  const { Wallet } = require("ethers"), fresh = Wallet.createRandom().address, can = () => page.evaluate(async (a) => { const { registry, book, vaults } = Chain.c, v = Object.values(vaults)[2]; return [await registry.hasRole(await registry.PUBLISHER_ROLE(), a), await v.hasRole(await v.REBALANCER_ROLE(), a), await book.brokers(a)].join() }, fresh)
  await page.fill("#who", "0x123"); await page.click("#allow"); await h.toast("Enter an address"); await page.fill("#who", fresh); await page.click("#allow"); await h.toast("can now post prices"); assert.equal(await can(), "true,true,false")
  await page.click("#role button:has-text('Keeper')"); await page.click("#allow"); await h.toast("can now fill orders"); assert.equal(await can(), "true,true,true"); await page.click("#remove"); await h.toast("can no longer fill orders"); assert.equal(await can(), "true,true,false")
  await page.fill("#rec", "25"); await press("Oracle", "Settle"); await h.toast("Market settled"); await h.waitText("#rows", "Settled at 175.00"); await h.shot("owner")
}
async function outsider(h) { await h.open("#/owner"); await h.page.click("#connect"); await h.waitText("#take", "doesn't own the pool"); assert(await h.page.isDisabled("#rows button")); assert(await h.page.isDisabled("#allow")) }

async function newOwner(h) {
  const { page } = h, { Contract, providers } = require("ethers"), d = await (await fetch(URL + "deployment.json")).json()
  const old = new providers.JsonRpcProvider(d.rpc).getSigner(0)
  for (const a of [d.pool, d.orderBook]) await (await new Contract(a, ["function transferOwnership(address)"], old).transferOwnership(await new providers.JsonRpcProvider(d.rpc).getSigner(15).getAddress())).wait()
  await h.open("#/owner"); await page.click("#connect"); await h.waitText("#take", "take over 2 contracts"); await page.click("#accept"); await h.toast("Ownership accepted"); await page.waitForSelector("#rows button:not([disabled])")
}

async function main() {
  const demo = spawn("node", [join(ROOT, "node_modules/ts-node/dist/bin.js"), "-T", "scripts/demo.ts"], { cwd: ROOT, env: { ...process.env, PORT, PILLAR_PRINT_EVERY: "7" } })
  let out = ""; demo.stdout.on("data", (x) => { out += x }); demo.stderr.on("data", (x) => { out += x })
  const browser = await chromium.launch()
  try {
    while (!out.includes("running at")) { if (demo.exitCode !== null) throw new Error(out); await new Promise((r) => setTimeout(r, 100)) }
    const o = {
      "uses a wallet on": { wallet: wallet(11, { chain: "0x1" }) }, "deposits in": { wallet: wallet(12) }, "reads every page": { device: devices["iPhone 13"], wallet: wallet(13) }, "says so when": { expectErrors: true },
      "buys one bond": { wallet: wallet(16) }, "a stop loss": { wallet: wallet(17) },
    }, options = (name) => o[Object.keys(o).find((k) => name.startsWith(k))]
    await Promise.all(Object.entries(journeys).map(([name, fn]) => person(browser, name, fn, options(name))))
    await person(browser, "is paid when CoreWeave defaults", creditEvent, { wallet: wallet(14) }) // last: it freezes the pool for a while
    await Promise.all([person(browser, "the owner halts, resumes and settles", ownerDesk, { wallet: wallet(0) }), person(browser, "nobody else can use the owner page", outsider, { wallet: wallet(15) })])
    await person(browser, "a new owner accepts ownership", newOwner, { wallet: wallet(15) })
  } finally { await browser.close(); demo.kill() }
  for (const [ok, name, ms, why] of results) console.log(`${ok ? "ok  " : "FAIL"} ${name} (${(ms / 1000).toFixed(0)}s)${why ? "\n       " + why : ""}`)
  if (problems.length) console.log("errors in the browser:\n" + [...new Set(problems)].join("\n"))
  if (/error, will retry/.test(out)) console.log(out.split("\n").filter((l) => /error/.test(l)).join("\n"))
  if (problems.length || results.some((r) => !r[0])) process.exitCode = 1
}
main().catch((e) => { console.error(e); process.exit(1) })
