// The pages. Adapted from the Pillar app prototype; every number now comes from chain.js.
"use strict"
const $ = (s, el = document) => el.querySelector(s), $$ = (s, el = document) => [...el.querySelectorAll(s)]
const fmt = (v, d = 2) => v == null || !isFinite(v) ? "–" : Number(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })
const usd = (v, d = 2) => (v < -0.5 / 10 ** d ? "−$" : "$") + fmt(Math.abs(v), d)
const sgn = (v, d = 2, unit = "%") => { const r = Number((v || 0).toFixed(d)); return (r > 0 ? "+" : r < 0 ? "−" : "") + fmt(Math.abs(r), d) + unit }
const gain = (v) => (v > 0.005 ? "+" : v < -0.005 ? "−" : "") + "$" + fmt(Math.abs(v))
const cls = (v) => v > 0.004 ? "up" : v < -0.004 ? "down" : ""
const parse = (el) => { const v = Number(el.value.replace(/[,$\s]/g, "")); return isFinite(v) && v > 0 ? v : 0 }
const day = (t) => typeof t === "string" ? new Date(t + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
  : new Date(t * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
const put = (sel, html) => { const el = $(sel); if (el && el._html !== html) { el.innerHTML = html; el._html = html } }
const text = (sel, s) => { const el = $(sel); if (el && el.textContent !== s) el.textContent = s }

function toast(msg, bad) {
  const el = document.createElement("div"); el.textContent = msg; if (bad) el.className = "bad"
  $("#toast").append(el); setTimeout(() => el.remove(), 7000)
}
/** Run a transaction from a button: shows progress, then the result or the reason it failed. */
async function act(btn, fn, ok) {
  const label = btn.textContent; btn.disabled = true; btn.dataset.busy = "1"; btn.textContent = "Confirming"
  try {
    if (!Chain.me) await connect()
    await fn(); toast(ok); await Chain.refresh()
    return true
  } catch (e) { toast(explain(e), true); return false }
  finally { delete btn.dataset.busy; btn.disabled = false; if (btn.textContent === "Confirming") btn.textContent = label; view.live?.() }
}

// ------------------------------------------------------------------ chart
function chart(el, s, o) {
  const H = o.h || 280, W = el.clientWidth || 700, pad = { l: 2, r: 52, t: 12, b: 26 }, y = s.y, last = y.length - 1
  if (last < 1) return
  let lo = Math.min(...y), hi = Math.max(...y); const m = (hi - lo) * 0.08 || 1; lo -= m; hi += m
  const X = (i) => pad.l + (W - pad.l - pad.r) * i / last, Y = (v) => pad.t + (H - pad.t - pad.b) * (1 - (v - lo) / (hi - lo))
  const label = (t) => typeof t === "string" ? new Date(t + "T12:00:00").toLocaleDateString("en-US", { month: "short", year: "numeric" }) : "Now"
  const start = s.t.findIndex((t) => typeof t !== "string"), marks = W > 520 ? [0, 0.33, 0.66] : [0, 0.5]
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="${o.name}: from ${o.f(y[0])} to ${o.f(y[last])}">
    ${[0, 1, 2, 3].map((k) => lo + m + (hi - lo - 2 * m) * k / 3).map((v) => `<line x1="${pad.l}" x2="${W - pad.r}" y1="${Y(v)}" y2="${Y(v)}" stroke="#E8DDCC"/><text x="${W - pad.r + 8}" y="${Y(v) + 4}">${o.f(v)}</text>`).join("")}
    ${marks.map((f) => Math.round(f * last)).map((i, k) => `<text x="${X(i)}" y="${H - 6}" text-anchor="${k ? "middle" : "start"}">${label(s.t[i])}</text>`).join("")}
    <text x="${X(last)}" y="${H - 6}" text-anchor="end">Now</text>
    ${start > 0 ? `<line x1="${X(start - 1)}" x2="${X(start - 1)}" y1="${pad.t}" y2="${H - pad.b}" stroke="#171717" stroke-dasharray="2 4"/><text x="${X(start - 1) - 6}" y="${pad.t + 4}" text-anchor="end">Launch</text>` : ""}
    <path d="${y.map((v, i) => (i ? "L" : "M") + X(i).toFixed(1) + " " + Y(v).toFixed(1)).join("")}" fill="none" stroke="#171717" stroke-width="1.6" stroke-linejoin="round"/>
    <circle r="3.5" fill="#FFF9EE" stroke="#171717" stroke-width="1.6" cx="${X(last)}" cy="${Y(y[last])}"/></svg><div class="tip"></div>`
  const svg = $("svg", el), tip = $(".tip", el), dot = $("circle", el)
  svg.onpointermove = (e) => {
    const r = svg.getBoundingClientRect(), i = Math.max(0, Math.min(last, Math.round(((e.clientX - r.left) * W / r.width - pad.l) / (W - pad.l - pad.r) * last)))
    dot.setAttribute("cx", X(i)); dot.setAttribute("cy", Y(y[i])); tip.textContent = `${o.f(y[i])}${o.unit || ""}  ${day(s.t[i])}`; tip.style.display = "block"
    tip.style.left = Math.min(Math.max(X(i) - tip.offsetWidth / 2, 0), W - tip.offsetWidth) + "px"; tip.style.top = Math.max(Y(y[i]) - 40, 0) + "px"
  }
  svg.onpointerleave = () => { tip.style.display = "none"; dot.setAttribute("cx", X(last)); dot.setAttribute("cy", Y(y[last])) }
}
/** Everything since `days` ago in the daily history, plus all live prints. */
function since(s, days) {
  if (!days) return s
  const dated = s.t.filter((t) => typeof t === "string"), k = Math.max(0, dated.length - Math.round(days * 5 / 7))
  return { t: s.t.slice(k), y: s.y.slice(k) }
}
const tabs = (id, items, on, label) => `<div class="tabs" id="${id}" role="group" aria-label="${label}">${items.map(([v, l]) => `<button data-v="${v}" aria-pressed="${v === on}">${l}</button>`).join("")}</div>`
function onTabs(id, fn) {
  $("#" + id).onclick = (e) => { const b = e.target.closest("button"); if (!b) return; $$("button", $("#" + id)).forEach((x) => x.setAttribute("aria-pressed", x === b)); fn(b.dataset.v) }
}

// ------------------------------------------------------------------ frame
let view = {}
async function connect() { await Chain.connect(); await Chain.refresh() }
function frame() {
  const { s, me, d } = Chain, page = location.hash.split("/")[1] || "bonds"
  $$("nav a").forEach((a) => { const on = a.hash === "#/" + page; a.classList.toggle("on", on); on ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current") })
  if (!d) return
  put("#cash", me && s?.usdc != null ? `<span class="muted hide">Cash </span><b class="num" id="bal">${usd(s.usdc)}</b>` : "")
  put("#wallet", me ? `<button class="btn" id="faucet">Get test USDC</button> <span class="muted hide num" title="${me}">${me.slice(0, 6)}…${me.slice(-4)}</span>` : `<button class="btn" id="connect">${window.ethereum || d.chainId !== 31337 ? "Connect wallet" : "Use test account"}</button>`)
  if ($("#connect")) $("#connect").onclick = async (e) => { e.target.disabled = true; try { await connect() } catch (x) { toast(explain(x), true) } finally { if (e.target) e.target.disabled = false; frame(); view.live?.() } }
  if ($("#faucet") && !$("#faucet").onclick) $("#faucet").onclick = (e) => act(e.target, () => Chain.faucet(), "$100,000 of test USDC added")
  text("#foot", `${d.name}. Prices come from Pillar's onchain feeds: simulated bond trades run through the real index and credit-spread method.`)
}
function clock() {
  const s = Chain.s; if (!s) return
  const last = Math.max(...Object.values(s.issuers).map((x) => x.updated)), left = Math.round(last + Chain.d.printEvery - (s.time + (Date.now() - s.readAt) / 1000))
  text("#next", left > 90 ? `Next price in ${Math.round(left / 60)} min` : left > 0 ? `Next price in ${left}s` : "Next price due")
}
function route() {
  const [, page = "bonds", t] = location.hash.split("?")[0].split("/")
  document.onclick = null; view = {}
  if (!Chain.s) return frame()
  const x = Chain.s.issuers[t]
  if (page === "trade") tradePage(x ? t : "ORCL"); else if (page === "pool") poolPage(); else if (page === "owner") ownerPage(); else if (x) basketPage(t); else bondsPage()
  document.title = (page === "trade" ? `${x ? t : "ORCL"} protection · ` : page === "pool" ? "Pool · " : page === "owner" ? "Owner · " : x ? `${x.name} bonds · ` : "") + "Pillar"
  frame(); view.live?.(); view.draw?.(); window.scrollTo(0, 0)
}

// ------------------------------------------------------------------ bonds
function bondsPage() {
  $("#app").innerHTML = `
  <div class="top"><div><h1>Corporate bonds, by company</h1>
    <p class="lead">Each basket holds one company's bonds, weighted by size. You get one token backed by the bonds in the basket. Coupons are reinvested, and bonds close to maturity are replaced each month.</p></div>
    <div id="mine"></div></div>
  <div class="box scroll"><table>
    <thead><tr><th>Company</th><th>Price</th><th>Last change</th><th>Yield</th><th class="hide">Duration</th><th class="hide">Credit spread</th><th>You hold</th><th><span class="muted">&nbsp;</span></th></tr></thead><tbody id="rows"></tbody></table></div>
  <div class="sec three">
    <div><h3>Backed bond for bond</h3><p>Every basket page lists the bonds held for its token. Each is a separate token you can check onchain. On this testnet they are mock bonds.</p></div>
    <div><h3>You trade at the next price</h3><p>Orders wait for the next published price, so nobody can trade on a price they already know is out of date.</p></div>
    <div><h3>Credit risk is yours</h3><p>If a company can't pay, its bonds lose value and so does the basket. You can <a href="#/trade">buy protection</a> against that.</p></div>
  </div>`
  view.live = () => {
    const s = Chain.s, list = Object.values(s.issuers), mine = list.reduce((v, x) => v + x.held * x.token, 0)
    put("#rows", list.map((x) => `<tr><td><a href="#/bonds/${x.t}"><b>${x.name}</b></a> <span class="muted">p${x.t}</span></td><td class="num"><b>${fmt(x.price)}</b></td><td class="num ${cls(x.day)}">${sgn(x.day)}</td>
      <td class="num">${fmt(x.yield)}%</td><td class="num hide">${fmt(x.duration, 1)} yrs</td><td class="num hide">${fmt(x.spread, 0)} bp</td><td class="num">${x.held ? usd(x.held * x.token) : "–"}</td><td><a class="btn small" href="#/bonds/${x.t}" aria-label="View ${x.name}">View</a></td></tr>`).join(""))
    put("#mine", mine ? `<span class="lbl">Your baskets</span><b class="price" style="font-size:28px">${usd(mine)}</b>` : "")
  }
}

function basketPage(t) {
  let metric = "price", span = "365", buy = true, all = false
  const x0 = Chain.s.issuers[t], label = { price: ["Price", (v) => fmt(v, 1), ""], yield: ["Yield", (v) => fmt(v, 2), "%"], spread: ["Credit spread", (v) => fmt(v, 0), " bp"] }
  $("#app").innerHTML = `<a class="back" href="#/bonds">All baskets</a>
  <div class="split"><div>
    <div class="top" style="margin-bottom:16px"><div><h1>${x0.name} bonds</h1><p class="muted">p${t} · ${x0.rating} rated in this simulation · ${x0.bonds.length} bonds</p></div>
      <div><span class="price num" id="p"></span> <b class="num" id="ch1"></b></div></div>
    <div class="box pad"><div class="row">${tabs("metric", [["price", "Price"], ["yield", "Yield"], ["spread", "Spread"]], metric, "Series")}${tabs("span", [["91", "3M"], ["365", "1Y"], ["", "All"]], span, "Period")}</div><div class="chart" id="chart"></div></div>
    <div class="stats sec" id="stats"></div>
    <div class="sec"><div class="row" style="margin-bottom:12px"><h2 style="margin:0">What backs the token</h2><span class="muted sm num" id="backing"></span></div>
      <div class="box scroll"><table><thead><tr><th>Bond</th><th>Weight</th><th>Held (face)</th><th>Value</th><th class="hide">Matures</th></tr></thead><tbody id="bonds"></tbody></table></div></div>
  </div>
  <aside>
    <div class="box pad"><div class="tabs wide" id="side" role="group" aria-label="Order type"><button data-v="buy" aria-pressed="true">Buy</button><button data-v="sell" aria-pressed="false">Redeem</button></div>
      <label class="field"><span class="lbl" id="amtl"></span><span><input id="amt" inputmode="decimal" autocomplete="off" value="1,000"><em id="unit"></em></span></label>
      <div class="kv"><span id="havel"></span><button id="max" class="num" style="text-decoration:underline;text-underline-offset:3px"></button></div>
      <div class="kv"><span>You receive about</span><b class="num" id="out"></b></div>
      <div class="kv"><span>Trading cost, about</span><span class="num" id="cost"></span></div>
      <div class="kv"><span>Fills at</span><span>The next price</span></div>
      <button class="btn main" id="go"></button><p class="err" id="err" role="alert"></p></div>
    <div id="pending"></div><div id="hedge"></div>
  </aside></div>`
  const amt = $("#amt"), cost = 0.001
  const calc = () => {
    const x = Chain.s.issuers[t], a = parse(amt), me = Chain.me, have = buy ? Chain.s.usdc : x.held
    text("#out", buy ? `${fmt(a * (1 - cost) / x.token, 2)} p${t}` : usd(a * x.token * (1 - cost))); text("#cost", usd((buy ? a : a * x.token) * cost))
    const err = !me || !a ? "" : buy && a < 10 ? "The minimum is $10." : a > have + 1e-9 ? (buy ? "You don't have enough test USDC." : `You don't hold that many p${t}.`) : ""
    text("#err", err); if (!$("#go").dataset.busy) { $("#go").disabled = !!err || !a; text("#go", !me ? "Connect to trade" : buy ? `Buy ${x.name} bonds` : `Redeem p${t}`) }
  }
  const side = () => {
    text("#amtl", buy ? "You pay" : "You redeem"); text("#unit", buy ? "USDC" : "p" + t); amt.value = buy ? "1,000" : fmt(Chain.s.issuers[t].held, 2).replace(/,/g, ""); view.live()
  }
  $("#side").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; buy = b.dataset.v === "buy"; $$("#side button").forEach((q) => q.setAttribute("aria-pressed", q === b)); side() }
  onTabs("metric", (v) => { metric = v; view.draw() }); onTabs("span", (v) => { span = v; view.draw() })
  amt.oninput = calc
  $("#max").onclick = () => { const x = Chain.s.issuers[t], v = buy ? Chain.s.usdc : x.held; if (v) { amt.value = String(Math.floor(v * 1e6) / 1e6); calc() } }
  $("#go").onclick = async (e) => {
    if (!Chain.me) { try { await connect() } catch (z) { toast(explain(z), true) } frame(); return view.live() }
    const a = parse(amt), x = Chain.s.issuers[t]
    const tokens = buy ? null : Math.abs(a - x.held) < 0.006 ? x.heldRaw : raw(a, 18)
    await act(e.target, () => buy ? Chain.buyBasket(t, a) : Chain.sellBasket(t, tokens), "Order placed. It fills at the next price.")
  }
  view.draw = () => chart($("#chart"), since(x_().series[metric], Number(span)), { name: label[metric][0], f: label[metric][1], unit: label[metric][2] })
  const x_ = () => Chain.s.issuers[t]
  view.live = () => {
    const x = x_(), s = Chain.s
    text("#p", fmt(x.price)); put("#ch1", `<span class="${cls(x.day)}">${sgn(x.day)}</span>`)
    put("#stats", [["Yield", fmt(x.yield) + "%"], ["Credit spread, 5 years", fmt(x.spread, 0) + " bp"], ["Duration", fmt(x.duration, 1) + " yrs"], ["In the basket", usd(x.reserves, 0)]].map(([a, b]) => `<div><span class="lbl">${a}</span><b class="num">${b}</b></div>`).join(""))
    text("#backing", x.supply > 0 ? `${fmt(x.supply)} p${t} issued · ${usd(x.reserves)} in bonds` : "None issued yet")
    put("#bonds", x.bonds.sort((a, b) => b.weight - a.weight).map((b) => `<tr><td><b>${b.terms ? `${x.name} ${fmt(b.terms.coupon, 2)}% ${b.terms.maturity.slice(0, 4)}` : b.id}</b>${Chain.d.explorer ? ` <a class="u muted sm" href="${Chain.d.explorer}/address/${b.address}" target="_blank" rel="noopener">m${b.id}</a>` : ` <span class="muted sm">m${b.id}</span>`}</td>
      <td class="num">${fmt((x.reserves ? b.value / x.reserves : b.weight) * 100, 1)}%</td><td class="num">${b.units ? fmt(b.units * 100, 0) : "–"}</td><td class="num">${b.value ? usd(b.value) : "–"}</td><td class="hide">${b.terms ? day(b.terms.maturity) : "–"}</td></tr>`).join(""))
    text("#havel", buy ? "Your cash" : "You hold"); text("#max", !Chain.me ? "–" : buy ? usd(s.usdc) : `${fmt(x.held)} p${t}`)
    const mine = s.basketOrders.filter((o) => o.t === t && o.state === 1)
    put("#pending", mine.length ? `<div class="box pad" style="margin-top:16px"><h3>Waiting for the next price</h3>${mine.map((o) => `<div class="kv"><span>${o.isBuy ? "Buy" : "Redeem"}</span><span class="num">${o.isBuy ? usd(o.amount) : fmt(o.amount) + " p" + t}</span></div>${s.time > o.placedAt + 3600 ? `<button class="btn small" data-c="${o.id}">Cancel</button>` : ""}`).join("")}</div>` : "")
    $$("#pending [data-c]").forEach((b) => b.onclick = () => act(b, () => Chain.cancelBasket(t, b.dataset.c), "Order cancelled"))
    const value = x.held * x.token, need = Math.round(value * x.duration / x.rpv01)
    put("#hedge", value > 1 ? `<div class="box pad" style="margin-top:16px"><h3>Your ${x.name} bonds: ${usd(value)}</h3><p class="muted sm">If ${x.name}'s credit spread rose by 100 bp, they would lose about ${usd(value * x.duration / 100, 0)}. ${usd(need, 0)} of protection would gain about the same.</p>
      <a class="btn" style="margin-top:12px" href="#/trade/${t}?size=${need}">Hedge with protection</a></div>` : "")
    calc()
  }
  side()
}

// ------------------------------------------------------------------ trade
const TERMS = { true: { lev: 8, verb: "Buy protection", side: "Buying protection" }, false: { lev: 4, verb: "Sell protection", side: "Selling protection" } }
function capacity(x, isLong) { // dollars of protection this market can still take on one side; mirrors Market._worstLoss
  const gap = Math.max(0, x.jump - x.mark), short = Math.max(0, gap - x.mark * x.mm.false)
  const byLoss = x.worstLimit / (isLong ? gap : short) - (isLong ? x.longs : x.shorts), bySize = isLong ? x.maxLong - x.longs : x.maxShort - x.shorts
  return Math.max(0, Math.min(byLoss, bySize)) * 100
}
const toSpread = (x, price) => x.spread + (price - x.mark) / x.rpv01 * 100, toPrice = (x, bp) => x.mark + (bp - x.spread) / 100 * x.rpv01
const stateNote = { Halted: "Trading is halted while a possible default is checked. Positions, margin and pool deposits are frozen until it is resolved.", Settled: "This company has defaulted. Positions are paid at the settlement price, and the market is closed." }

function tradePage(t) {
  let isLong = true, limit = false, lev = 4, span = "365", tab = "pos", acts = null
  const size = Number(location.hash.match(/\?size=(\d{1,9})$/)?.[1]) || 10000
  $("#app").innerHTML = `
  <div class="top"><div><h1 id="title"></h1><p class="lead" style="margin-top:6px">Protection against default, over a rolling 5 years. Buyers pay a yearly premium and gain when the credit spread rises. Sellers earn the premium and take the loss.</p></div>
    <div class="tabs" role="group" aria-label="Company">${Object.values(Chain.s.issuers).map((x) => `<button data-t="${x.t}" aria-pressed="${x.t === t}">${x.name}</button>`).join("")}</div></div>
  <div id="state"></div>
  <div class="split"><div>
    <div class="stats" id="stats" style="margin-bottom:20px"></div>
    <div class="box pad"><div class="row"><h3 style="margin:0">Credit spread, 5 years (bp)</h3>${tabs("span", [["91", "3M"], ["365", "1Y"], ["", "All"]], span, "Period")}</div><div class="chart" id="chart"></div></div>
    <div class="box pad" style="margin-top:20px" id="depth"></div>
  </div>
  <aside class="box pad">
    <div class="tabs wide" id="side" role="group" aria-label="Side"><button data-v="1" aria-pressed="true">Buy protection</button><button data-v="" aria-pressed="false">Sell protection</button></div>
    <label class="field"><span class="lbl">Amount protected</span><span><input id="size" inputmode="decimal" autocomplete="off" value="${fmt(size, 0)}"><em>USD</em></span></label>
    <label class="kv" for="lev"><span>Leverage</span><b id="levv"></b></label><input type="range" id="lev" min="1" max="8" value="4">
    <div style="margin:4px 0 10px">${tabs("kind", [["", "Next price"], ["1", "Limit"]], "", "Order kind")}</div>
    <label class="field" id="limbox" hidden><span class="lbl" id="liml"></span><span><input id="lim" inputmode="decimal" autocomplete="off"><em>bp</em></span></label>
    <div class="kv"><span>Margin and fee</span><b class="num" id="cost"></b></div>
    <div class="kv"><span id="preml"></span><span class="num" id="prem"></span></div>
    <div class="kv"><span id="upl"></span><span class="num" id="up"></span></div>
    <div class="kv"><span id="defl"></span><span class="num" id="def"></span></div>
    <div class="kv"><span>Liquidated near</span><span class="num" id="liq"></span></div>
    <div class="kv" id="limkv" hidden><span>Limit as a price</span><span class="num" id="limp"></span></div>
    <button class="btn main" id="go"></button><p class="err" id="err" role="alert"></p>
  </aside></div>
  <div class="sec">${tabs("list", [["pos", "Positions"], ["ord", "Orders"], ["act", "Activity"]], tab, "Your account")}<div class="box scroll" id="table" style="margin-top:12px"></div></div>`
  $$("[data-t]").forEach((b) => b.onclick = () => { location.hash = "#/trade/" + b.dataset.t })
  const x_ = () => Chain.s.issuers[t], amt = $("#size"), lim = $("#lim")
  const quote = () => {
    const x = x_(), bp = parse(lim), price = limit ? toPrice(x, bp) : x.mark, units = Math.round(parse(amt)) / 100, value = units * price
    const fee = value * x.fee, margin = value / lev, mm = x.mm[isLong]
    // where equity falls to the maintenance margin
    const liq = isLong ? (units * price - margin) / (units * (1 - mm)) : (margin + units * price) / (units * (1 + mm))
    return { x, bp, price, units, value, fee, margin, liq, dollars: units * 100 }
  }
  const calc = () => {
    const q = quote(), { x } = q, k = isLong ? 1 : -1, me = Chain.me, s = Chain.s
    text("#levv", lev + "x"); text("#cost", usd(q.margin + q.fee))
    text("#preml", isLong ? "Premium you pay" : "Premium you earn"); text("#prem", `${usd(q.dollars * x.premium / 360)} a day`)
    text("#upl", "If the spread rises 100 bp"); put("#up", `<span class="${k > 0 ? "up" : "down"}">${gain(k * q.units * x.rpv01)}</span>`)
    text("#defl", `If it defaults at 40% recovery`); put("#def", `<span class="${k > 0 ? "up" : "down"}">${gain(isLong ? q.units * (x.jump - q.price) : -Math.min(q.margin, q.units * (x.jump - q.price)))}</span>`)
    const sp = toSpread(x, q.liq); text("#liq", !q.units ? "–" : isLong && sp <= 0 ? "No spread level" : `${fmt(sp, 0)} bp`)
    text("#liml", isLong ? "Buy when the spread is at or below" : "Sell when the spread is at or above"); text("#limp", fmt(q.price, 3))
    const room = capacity(x, isLong), other = s.positions.find((p) => p.t === t && p.isLong === isLong && p.size)
    const err = x.state !== "Open" ? "This market is closed to new trades." : !q.units ? "" : q.dollars > room ? `This market can take ${usd(Math.floor(room), 0)} more on this side.` : limit && !q.bp ? "Enter a spread."
      : me && q.margin + q.fee > s.usdc ? "You don't have enough test USDC." : ""
    text("#err", err)
    if (!$("#go").dataset.busy) { $("#go").disabled = !!err || !q.units; text("#go", !me ? "Connect to trade" : other ? `${isLong ? "Buy" : "Sell"} more protection` : TERMS[isLong].verb) }
  }
  const setSide = (v) => { isLong = v; $("#lev").max = TERMS[v].lev; lev = Math.min(lev, TERMS[v].lev); $("#lev").value = lev; calc() }
  $("#side").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; $$("#side button").forEach((q) => q.setAttribute("aria-pressed", q === b)); setSide(!!b.dataset.v) }
  onTabs("kind", (v) => { limit = !!v; $("#limbox").hidden = $("#limkv").hidden = !limit; if (limit && !lim.value) lim.value = fmt(x_().spread + (isLong ? -5 : 5), 0); calc() })
  onTabs("span", (v) => { span = v; view.draw() }); onTabs("list", (v) => { tab = v; view.live() })
  amt.oninput = lim.oninput = calc; $("#lev").oninput = (e) => { lev = Number(e.target.value); calc() }
  $("#go").onclick = async (e) => {
    if (!Chain.me) { try { await connect() } catch (z) { toast(explain(z), true) } frame(); return view.live() }
    const q = quote()
    await act(e.target, () => Chain.trade({ id: q.x.id, isLong, units: q.units, collateral: q.margin + q.fee, limit: limit ? q.price : 0 }), limit ? "Limit order placed. It stays open for 7 days." : "Order placed. It fills at the next price.")
  }
  view.draw = () => chart($("#chart"), since(x_().series.spread, Number(span)), { name: "Credit spread", f: (v) => fmt(v, 0), unit: " bp", h: 300 })

  const positions = () => {
    const list = Chain.s.positions
    if (!list.length) return `<p class="empty">No positions</p>`
    return `<table><thead><tr><th>Market</th><th>Side</th><th>Protected</th><th>Entry / now</th><th>Profit or loss</th><th>Premium</th><th class="hide">Margin</th><th>Value</th><th><span>&nbsp;</span></th></tr></thead><tbody>${list.map((p, i) => {
      const x = Chain.s.issuers[p.t], wait = Chain.s.orders.some((o) => o.t === p.t && o.isLong === p.isLong && o.type === "position" && !o.isOpen)
      const b = !p.size ? ["take", "Withdraw"] : x.state === "Settled" ? ["collect", "Collect payout"] : x.state === "Halted" ? null : ["close", wait ? "Closing" : "Close"]
      return `<tr><td><b>${x.name}</b></td><td>${TERMS[p.isLong].side}</td><td class="num">${usd(p.size * 100, 0)}</td><td class="num">${p.size ? `${fmt(p.entry)} / ${fmt(p.mark)}` : "–"}</td><td class="num"><b class="${cls(p.pnl)}">${gain(p.pnl)}</b></td>
        <td class="num ${cls(p.premium)}">${gain(p.premium)}</td><td class="num hide">${usd(p.collateral)}</td><td class="num">${usd(Math.max(0, p.equity))}</td><td>${b ? `<button class="btn small" data-i="${i}" data-a="${b[0]}" ${wait ? "disabled" : ""}>${b[1]}</button>` : ""}</td></tr>` }).join("")}</tbody></table>`
  }
  const orders = () => {
    const list = Chain.s.orders, s = Chain.s
    if (!list.length) return `<p class="empty">No open orders</p>`
    return `<table><thead><tr><th>Order</th><th>Amount</th><th>Limit price</th><th>Status</th><th><span>&nbsp;</span></th></tr></thead><tbody>${list.map((o, i) => `<tr><td><b>${o.type === "position" ? `${o.isOpen ? (o.isLong ? "Buy" : "Sell") : "Close"} ${s.issuers[o.t].name} protection` : o.type === "liquidity" ? (o.isAdding ? "Pool deposit" : "Pool withdrawal") : "Withdraw margin"}</b></td>
      <td class="num">${o.type === "position" ? usd(n(o.size) * 100, 0) : o.type === "liquidity" && !o.isAdding ? fmt(n(o.raw)) + " PLP" : usd(n(o.raw, 6))}</td><td class="num">${o.type === "position" && !o.isMarket ? fmt(n(o.price), 3) : "–"}</td><td>${o.why || ""}</td>
      <td><button class="btn small" data-o="${i}" ${s.time < o.placedAt + 300 ? `disabled title="Orders can be cancelled five minutes after they are placed"` : ""}>Cancel</button></td></tr>`).join("")}</tbody></table>`
  }
  const activity = () => {
    if (!Chain.me) return `<p class="empty">Connect to see your trades</p>`
    if (!acts) return `<p class="empty">Loading</p>`
    if (!acts.length) return `<p class="empty">No recent trades</p>`
    const what = { OpenPosition: "Opened", ClosePosition: "Closed", Liquidate: "Liquidated", SettlePosition: "Paid out" }
    return `<table><thead><tr><th>Trade</th><th>Amount</th><th>Price</th><th>Profit or loss</th><th>Premium</th><th>Fee</th></tr></thead><tbody>${acts.map((a) => `<tr><td><b>${what[a.kind]}</b> ${Chain.s.issuers[a.t].name}, ${TERMS[a.isLong].side.toLowerCase()}</td><td class="num">${usd(a.size * 100, 0)}</td><td class="num">${Chain.d.explorer ? `<a class="u" href="${Chain.d.explorer}/tx/${a.tx}" target="_blank" rel="noopener">${fmt(a.price, 3)}</a>` : fmt(a.price, 3)}</td>
      <td class="num ${cls(a.pnl)}">${a.kind === "OpenPosition" ? "–" : gain(a.pnl)}</td><td class="num ${cls(a.premium)}">${gain(a.premium)}</td><td class="num">${usd(a.fee)}</td></tr>`).join("")}</tbody></table>`
  }
  view.live = () => {
    const x = x_(), s = Chain.s
    text("#title", `${x.name} protection`)
    put("#state", stateNote[x.state] ? `<div class="alert"><h3>${x.state === "Settled" ? `Settled at ${fmt(x.settlement)}` : "Halted"}</h3><p class="muted">${stateNote[x.state]}</p></div>` : "")
    put("#stats", [["Credit spread", `${fmt(x.spread, 1)} bp`], ["Last change", `<span>${sgn(x.spreadDay, 1, " bp")}</span>`], ["Protection price", fmt(x.state === "Settled" ? x.settlement : x.mark, 3)], ["Premium", `${fmt(x.premium * 100, 2)}% a year`]].map(([a, b]) => `<div><span class="lbl">${a}</span><b class="num">${b}</b></div>`).join(""))
    const L = x.longs * 100, S = x.shorts * 100, share = L + S ? L / (L + S) * 100 : 0, covered = Math.max(0, L - S)
    put("#depth", `<div class="two"><div><h3>Buyers and sellers</h3><div class="kv"><span>Bought</span><span class="num">${usd(L, 0)}</span></div><div class="kv"><span>Sold</span><span class="num">${usd(S, 0)}</span></div>
        <div class="meter" role="img" aria-label="${fmt(share, 0)}% bought"><i style="width:${share}%"></i></div><p>${covered ? `The pool covers the other ${usd(covered, 0)}.` : !L && !S ? "No open protection." : S > L ? `Sellers are ahead by ${usd(S - L, 0)}. The pool pays their premium.` : "Balanced."}</p></div>
      <div><h3>Pool risk limit</h3><div class="kv"><span>Loss to the pool in a default</span><span class="num">${usd(x.worst, 0)}</span></div><div class="kv"><span>Most it may risk here</span><span class="num">${usd(x.worstLimit, 0)}</span></div>
        <div class="meter" role="img" aria-label="${fmt(x.worst / x.worstLimit * 100, 0)}% of the limit used"><i style="width:${Math.min(100, x.worst / (x.worstLimit || 1) * 100)}%"></i></div><p>There is no order book. The pool takes the other side at the published price, up to this limit.</p></div></div>`)
    put("#table", tab === "pos" ? positions() : tab === "ord" ? orders() : activity())
    const pos = [...s.positions], ords = [...s.orders]
    $$("#table [data-a]").forEach((b) => b.onclick = () => { const p = pos[b.dataset.i]; act(b, () => b.dataset.a === "close" ? Chain.close(p) : b.dataset.a === "collect" ? Chain.collect(p) : Chain.takeMargin(p), b.dataset.a === "close" ? "Closing at the next price" : b.dataset.a === "collect" ? "Payout sent to your wallet" : "Margin returned") })
    $$("#table [data-o]").forEach((b) => b.onclick = () => act(b, () => Chain.cancel(ords[b.dataset.o]), "Order cancelled"))
    calc()
    const key = s.block
    if (tab === "act" && Chain.me && view.actKey !== key) { view.actKey = key; Chain.activity().then((a) => { acts = a; if (tab === "act" && $("#table")) put("#table", activity()) }).catch(() => {}) }
  }
}

// ------------------------------------------------------------------ pool
function poolPage() {
  let add = true
  $("#app").innerHTML = `
  <div class="top"><div><h1>Liquidity pool</h1><p class="lead">The pool takes the other side of protection trades that buyers and sellers don't match between themselves. It earns the premium on that part, and it can lose money.</p></div></div>
  <div class="split"><div>
    <div class="stats" id="stats"></div>
    <div class="sec"><h2>What the pool covers</h2><div class="box scroll"><table><thead><tr><th>Company</th><th>Covered by the pool</th><th>Premium</th><th>Loss in a default</th><th>Limit</th></tr></thead><tbody id="rows"></tbody></table></div>
      <p class="note">"Loss in a default" assumes 40% recovery, and that sellers can pay only their maintenance margin. A lower recovery would cost more.</p></div>
    <div class="sec three"><div><h3>What you earn</h3><p>Premium on protection the pool covers, traders' losses, and the 0.1% others pay to deposit or withdraw.</p></div><div><h3>What you can lose</h3><p>Traders' gains come from the pool. A default by one company can cost up to about a fifth of it at 40% recovery, and several can default.</p></div><div><h3>When you can leave</h3><p>At the next price, if the pool keeps enough to pay protection buyers. Not while a market is halted.</p></div></div>
  </div>
  <aside><div class="box pad"><div class="tabs wide" id="side" role="group" aria-label="Order type"><button data-v="1" aria-pressed="true">Deposit</button><button data-v="" aria-pressed="false">Withdraw</button></div>
    <label class="field"><span class="lbl" id="amtl"></span><span><input id="amt" inputmode="decimal" autocomplete="off" value="1,000"><em id="unit"></em></span></label>
    <div class="kv"><span id="havel"></span><button id="max" class="num" style="text-decoration:underline;text-underline-offset:3px"></button></div>
    <div class="kv"><span>You receive about</span><b class="num" id="out"></b></div><div class="kv"><span>Fee, paid to the pool</span><span class="num" id="fee"></span></div>
    <button class="btn main" id="go"></button><p class="err" id="err" role="alert"></p></div><div id="pending"></div></aside></div>`
  const amt = $("#amt")
  const calc = () => {
    const { pool: p, usdc, lp } = Chain.s, me = Chain.me, a = parse(amt)
    text("#out", add ? `${fmt(a * (1 - p.fee) / p.price)} PLP` : usd(a * p.price * (1 - p.fee))); text("#fee", usd((add ? a : a * p.price) * p.fee))
    const err = me && a > (add ? usdc : lp) + 1e-9 ? (add ? "You don't have enough test USDC." : "You don't hold that many PLP.") : ""
    text("#err", err); if (!$("#go").dataset.busy) { $("#go").disabled = !!err || !a; text("#go", !me ? "Connect to deposit" : add ? "Deposit" : "Withdraw") }
  }
  $("#side").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; add = !!b.dataset.v; $$("#side button").forEach((q) => q.setAttribute("aria-pressed", q === b)); amt.value = add ? "1,000" : String(Math.floor((Chain.s.lp || 0) * 100) / 100); view.live() }
  amt.oninput = calc
  $("#max").onclick = () => { const v = add ? Chain.s.usdc : Chain.s.lp; if (v) { amt.value = String(Math.floor(v * 1e6) / 1e6); calc() } }
  $("#go").onclick = async (e) => {
    if (!Chain.me) { try { await connect() } catch (z) { toast(explain(z), true) } frame(); return view.live() }
    const a = parse(amt)
    await act(e.target, () => add ? Chain.addLiquidity(a) : Chain.removeLiquidity(Math.abs(a - Chain.s.lp) < 0.006 ? Chain.s.lpRaw : raw(a, 18)), add ? "Deposit placed. It is added at the next price." : "Withdrawal placed. It is paid at the next price.")
  }
  view.live = () => {
    const s = Chain.s, p = s.pool
    put("#stats", [["Pool value", usd(p.value, 0)], ["PLP price", usd(p.price, 4)], ["Your deposit", Chain.me ? usd(s.lp * p.price) : "–"], ["Your share", Chain.me && p.supply ? fmt(s.lp / p.supply * 100, 2) + "%" : "–"]].map(([a, b]) => `<div><span class="lbl">${a}</span><b class="num">${b}</b></div>`).join(""))
    put("#rows", Object.values(s.issuers).map((x) => `<tr><td><a class="u" href="#/trade/${x.t}"><b>${x.name}</b></a>${x.state !== "Open" ? ` <span class="muted">${x.state}</span>` : ""}</td><td class="num">${usd(Math.max(0, x.longs - x.shorts) * 100, 0)}</td><td class="num">${fmt(x.premium * 100)}%</td><td class="num">${usd(x.worst, 0)}</td><td class="num">${usd(x.worstLimit, 0)}</td></tr>`).join(""))
    text("#amtl", add ? "You deposit" : "You withdraw"); text("#unit", add ? "USDC" : "PLP"); text("#havel", add ? "Your cash" : "You hold"); text("#max", !Chain.me ? "–" : add ? usd(s.usdc) : `${fmt(s.lp)} PLP`)
    const mine = s.orders.filter((o) => o.type === "liquidity")
    put("#pending", mine.length ? `<div class="box pad" style="margin-top:16px"><h3>Open orders</h3>${mine.map((o, i) => `<div class="kv"><span>${o.isAdding ? "Deposit " + usd(n(o.raw, 6)) : "Withdraw " + fmt(n(o.raw)) + " PLP"}</span><span>${o.why}</span></div>${s.time > o.placedAt + 300 ? `<button class="btn small" data-o="${i}">Cancel</button>` : ""}`).join("")}</div>` : "")
    $$("#pending [data-o]").forEach((b) => b.onclick = () => act(b, () => Chain.cancel(mine[b.dataset.o]), "Order cancelled"))
    calc()
  }
}

// ------------------------------------------------------------------ owner
function ownerPage() {
  let rights = null
  $("#app").innerHTML = `<h1>Owner</h1><p class="lead">Halt a market when a company may have defaulted, then settle it at the recovery value or resume it. Settling is final.</p>
    <div class="sec" id="take"></div><div class="box scroll sec"><table><thead><tr><th>Market</th><th>State</th><th>Bought</th><th>Sold</th><th><span>&nbsp;</span></th></tr></thead><tbody id="rows"></tbody></table></div>
    <label class="field" style="max-width:240px;margin-top:20px"><span class="lbl">Recovery when settling</span><span><input id="rec" inputmode="decimal" autocomplete="off" value="40"><em>%</em></span></label>`
  const load = async () => { rights = Chain.me ? await Chain.rights() : null; view.live() }
  view.live = () => {
    const may = rights?.owner
    put("#take", !Chain.me ? `<p class="alert">Connect the owner's wallet to continue.</p>` : !rights ? "" : rights.waiting.length ? `<div class="alert row"><span>This account can take over ${rights.waiting.length} contract${rights.waiting.length > 1 ? "s" : ""}.</span><button class="btn" id="accept">Accept ownership</button></div>` : may ? "" : `<p class="alert">This account doesn't own the pool.</p>`)
    if ($("#accept")) $("#accept").onclick = (e) => act(e.target, async () => { for (const c of rights.waiting) await Chain.send(c, "takeOwnership", []) }, "Ownership accepted").then(load)
    put("#rows", Object.values(Chain.s.issuers).map((x) => `<tr><td><b>${x.name}</b></td><td>${x.state}${x.state === "Settled" ? ` at ${fmt(x.settlement)}` : ""}</td><td class="num">${usd(x.longs * 100, 0)}</td><td class="num">${usd(x.shorts * 100, 0)}</td>
      <td>${(x.state === "Open" ? [["halt", "Halt"]] : x.state === "Halted" ? [["resume", "Resume"], ["settle", "Settle"]] : []).map(([k, l]) => `<button class="btn small" data-id="${x.id}" data-k="${k}" ${may ? "" : "disabled"}>${l}</button>`).join(" ")}</td></tr>`).join(""))
    $$("#rows button").forEach((b) => b.onclick = () => {
      const text = $("#rec").value.trim(), r = Number(text)
      if (b.dataset.k === "settle" && !(text && r >= 0 && r <= 100)) return toast("Enter a recovery between 0 and 100.", true)
      act(b, () => Chain.setState(Number(b.dataset.id), b.dataset.k, r), { halt: "Market halted", resume: "Market resumed", settle: "Market settled" }[b.dataset.k])
    })
    if (Chain.me && view.who !== Chain.me) { view.who = Chain.me; load() }
  }
}

// ------------------------------------------------------------------ start
async function start() {
  try { await Chain.load() } catch (e) {
    $("#app").innerHTML = e.message === "not deployed" ? `<h1>Not deployed yet</h1><p class="lead">This copy of the app has no contracts to talk to. Run <code>npm run demo</code>, or deploy to Fuji with <code>scripts/deploy.ts</code>.</p>` : `<h1>Couldn't load the app</h1><p class="lead">Reload the page to try again.</p>`
    return
  }
  let lastPrint = 0, busy = false, down = false
  Chain.listeners.push(() => {
    const s = Chain.s; s.readAt = Date.now(); frame(); clock()
    const print = Math.max(...Object.values(s.issuers).map((x) => x.updated))
    if (!$("#app")._routed) { $("#app")._routed = true; route() } else { view.live?.(); if (print !== lastPrint) view.draw?.() }
    lastPrint = print
  })
  const tick = async () => {
    if (busy) return; busy = true
    try { await Chain.refresh(); if (down) { down = false; text("#strip", "Testnet. Bonds, dollars and prices are simulated.") } }
    catch (e) {
      console.error(e); down = true; text("#strip", "Can't reach the network. Showing the last known prices.")
      if (!Chain.s) $("#app").innerHTML = `<h1>Can't reach ${Chain.d.name}</h1><p class="lead">Trying again.</p>`
    } finally { busy = false }
  }
  addEventListener("hashchange", route); addEventListener("resize", () => view.draw?.())
  if (window.ethereum) { // reconnect without a prompt if this site is already allowed
    try { if ((await window.ethereum.request({ method: "eth_accounts" })).length) await Chain.connect() } catch (e) { console.warn(e) }
  }
  frame(); await tick(); setInterval(tick, Chain.d.chainId === 31337 ? 2000 : 6000); setInterval(clock, 1000)
}
start()
