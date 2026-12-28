// The pages. Adapted from the Pillar app prototype; every number now comes from chain.js.
"use strict"
const $ = (s, el = document) => el.querySelector(s), $$ = (s, el = document) => [...el.querySelectorAll(s)]
const fmt = (v, d = 2) => v == null || !isFinite(v) ? "–" : Number(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })
const usd = (v, d = 2) => (v < -0.5 / 10 ** d ? "−$" : "$") + fmt(Math.abs(v), d)
const sgn = (v, d = 2, unit = "%") => { const r = Number((v || 0).toFixed(d)); return (r > 0 ? "+" : r < 0 ? "−" : "") + fmt(Math.abs(r), d) + unit }
const gain = (v) => (v > 0.005 ? "+" : v < -0.005 ? "−" : "") + "$" + fmt(Math.abs(v))
/** Credit spreads are kept in basis points and shown as percent a year. */
const pct = (bp, d = 2) => fmt(bp / 100, d) + "%"
const cls = (v) => v > 0.004 ? "up" : v < -0.004 ? "down" : ""
const parse = (el) => { const v = Number(el.value.replace(/[,$\s]/g, "")); return isFinite(v) && v > 0 ? v : 0 }
const day = (t) => typeof t === "string" ? new Date(t + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
  : new Date(t * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
const put = (sel, html) => { const el = $(sel); if (el && el._html !== html) { el.innerHTML = html; el._html = html; cards(el) } }
/** On a phone, a table marked "cards" becomes a list, and each value needs its column's name next to it. */
function cards(el) {
  for (const t of el.closest("table.cards") ? [el.closest("table.cards")] : $$("table.cards", el)) {
    const names = $$("th", t).map((h) => h.textContent.trim())
    $$("tbody tr", t).forEach((r) => [...r.children].forEach((c, i) => { if (names[i]) c.dataset.l = names[i] }))
  }
}
const text = (sel, s) => { const el = $(sel); if (el && el.textContent !== s) el.textContent = s }

function toast(msg, bad, tx) {
  const el = document.createElement("div"); el.textContent = msg; if (bad) el.className = "bad"
  if (tx && Chain.d?.explorer) { const a = document.createElement("a"); a.href = `${Chain.d.explorer}/tx/${tx}`; a.target = "_blank"; a.rel = "noopener"; a.textContent = "View"; el.append(a) }
  const box = $("#toast"); box.append(el); while (box.children.length > 3) box.firstChild.remove()
  el.onclick = () => el.remove(); setTimeout(() => el.remove(), 7000)
}
/** Run a transaction from a button: shows progress, then the result or the reason it failed. */
async function act(btn, fn, ok) {
  const label = btn.textContent; btn.disabled = true; btn.dataset.busy = "1"; btn.textContent = "Confirming"
  try {
    if (!Chain.me) await connect()
    const r = await fn(); toast(ok, false, r?.transactionHash); await Chain.refresh()
    return true
  } catch (e) { toast(explain(e), true); return false }
  finally { delete btn.dataset.busy; btn.disabled = false; if (btn.textContent === "Confirming") btn.textContent = label; view.live?.() }
}

// ------------------------------------------------------------------ chart
/** Round numbers that cover a range, about four of them. */
function ticks(lo, hi) {
  const rough = (hi - lo) / 3.5, p = 10 ** Math.floor(Math.log10(rough)), step = [1, 2, 2.5, 5, 10].find((k) => k * p >= rough) * p, out = []
  for (let v = Math.ceil(lo / step - 1e-9) * step || 0; v <= hi + step * 1e-9; v += step) out.push(v)
  return out
}
function chart(el, s, o) {
  const H = o.h || 280, W = el.clientWidth || 700, pad = { l: 2, r: 52, t: 12, b: 26 }, y = s.y, last = y.length - 1
  if (last < 1) return
  let lo = Math.min(...y), hi = Math.max(...y); const m = (hi - lo) * 0.08 || 1; lo -= m; hi += m
  const X = (i) => pad.l + (W - pad.l - pad.r) * i / last, Y = (v) => pad.t + (H - pad.t - pad.b) * (1 - (v - lo) / (hi - lo))
  const label = (t) => typeof t === "string" ? new Date(t + "T12:00:00").toLocaleDateString("en-US", { month: "short", year: "numeric" }) : "Now"
  const start = s.t.findIndex((t) => typeof t !== "string"), live = start === 0, marks = live ? [0] : W > 520 ? [0, 0.33, 0.66] : [0, 0.5]
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="${o.name}: from ${o.f(y[0])} to ${o.f(y[last])}">
    ${ticks(lo, hi).map((v) => `<line x1="${pad.l}" x2="${W - pad.r}" y1="${Y(v)}" y2="${Y(v)}" stroke="#E8DDCC"/><text x="${W - pad.r + 8}" y="${Y(v) + 4}">${o.f(v)}</text>`).join("")}
    ${marks.map((f) => Math.round(f * last)).map((i, k) => `<text x="${X(i)}" y="${H - 6}" text-anchor="${k ? "middle" : "start"}">${live ? day(s.t[i]) : label(s.t[i])}</text>`).join("")}
    <text x="${X(last)}" y="${H - 6}" text-anchor="end">Now</text>
    ${start > 0 ? `<line x1="${X(start - 1)}" x2="${X(start - 1)}" y1="${pad.t}" y2="${H - pad.b}" stroke="#171717" stroke-dasharray="2 4"/><text x="${X(start - 1) - 6}" y="${pad.t + 4}" text-anchor="end">Launch</text>` : ""}
    <path d="${y.map((v, i) => (i ? "L" : "M") + X(i).toFixed(1) + " " + Y(v).toFixed(1)).join("")}" fill="none" stroke="#171717" stroke-width="1.6" stroke-linejoin="round"/>
    <circle r="3.5" fill="#FFF9EE" stroke="#171717" stroke-width="1.6" cx="${X(last)}" cy="${Y(y[last])}"/></svg><div class="tip"></div>`
  const svg = $("svg", el), tip = $(".tip", el), dot = $("circle", el)
  svg.onpointermove = (e) => {
    const r = svg.getBoundingClientRect(), i = Math.max(0, Math.min(last, Math.round(((e.clientX - r.left) * W / r.width - pad.l) / (W - pad.l - pad.r) * last)))
    dot.setAttribute("cx", X(i)); dot.setAttribute("cy", Y(y[i])); tip.textContent = `${(o.tip || o.f)(y[i])}${o.unit || ""}  ${day(s.t[i])}`; tip.style.display = "block"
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
  const { s, me, d } = Chain, at = location.hash.split("?")[0].split("/")[1] || "", page = ["bonds", "trade"].includes(at) ? "" : at
  $$(".bar nav a").forEach((a) => { const on = a.hash === "#/" + page; a.classList.toggle("on", on); on ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current") })
  document.body.classList.toggle("guest", !me)
  if (!d) return
  put("#cash", me && s?.usdc != null ? `<span class="muted hide">Cash </span><b class="num" id="bal">${usd(s.usdc)}</b>` : "")
  put("#wallet", me ? `${s?.usdc < 1000 ? `<button class="btn" id="faucet">Get $100,000 test money</button> ` : ""}<span class="muted hide num" title="${me}">${me.slice(0, 6)}…${me.slice(-4)}</span>` : `<button class="btn" id="connect">${window.ethereum || d.chainId !== 31337 ? "Connect wallet" : "Use test account"}</button>`)
  if ($("#connect")) $("#connect").onclick = async (e) => { e.target.disabled = true; try { await connect() } catch (x) { toast(explain(x), true) } finally { if (e.target) e.target.disabled = false; frame(); view.live?.() } }
  if ($("#faucet") && !$("#faucet").onclick) $("#faucet").onclick = (e) => act(e.target, () => Chain.faucet(), "$100,000 of test USDC added")
  const poor = me && s?.avax != null && s.avax < 0.0005
  put("#notice", poor ? `<div class="alert"><b>You need test AVAX for network fees.</b> <a href="https://core.app/tools/testnet-faucet/?subnet=c&token=c" target="_blank" rel="noopener">Get it free</a></div>` : "")
  put("#foot", `<a href="#/feeds">Price feeds</a>`)
}
function clock() {
  const s = Chain.s; if (!s) return
  const last = Math.max(...Object.values(s.issuers).map((x) => x.updated)), left = Math.round(last + Chain.d.printEvery - (s.time + (Date.now() - s.readAt) / 1000))
  const when = left > 90 ? `in about ${Math.round(left / 60)} min` : left > 0 ? `in ${left}s` : "any moment now"
  $$(".next").forEach((e) => { if (e.textContent !== when) e.textContent = when })
}
function route() {
  const [, page = "", t, sub] = location.hash.split("?")[0].split("/")
  document.onclick = null; view = {}
  if (!Chain.s) return frame()
  const s = Chain.s, x = s.issuers[t], bond = x && s.bonds[sub]?.t === t && s.bonds[sub], feed = s.feeds[t]
  let title = ""
  if (page === "trade") { tradePage(x ? t : "ORCL"); title = `${s.issuers[x ? t : "ORCL"].name} protection` }
  else if (page === "pool") { poolPage(); title = "Pool" }
  else if (page === "owner") { ownerPage(); title = "Owner" }
  else if (page === "portfolio") { portfolioPage(); title = "Portfolio" }
  else if (page === "feeds") { if (feed) feedPage(t); else feedsPage(); title = feed ? t : "Feeds" }
  else if (bond) { bondPage(sub); title = bondName(bond) }
  else if (x) { basketPage(t); title = `${x.name} bonds` }
  else marketsPage()
  document.title = (title ? title + " · " : "") + "Pillar"
  frame(); view.live?.(); view.draw?.(); clock(); window.scrollTo(0, 0)
}

// ------------------------------------------------------------------ markets
/** Credit risk as one, two or three filled bars. */
const risk = (x) => { const k = x.spread < 75 ? 1 : x.spread < 300 ? 2 : 3, l = ["Lower", "Medium", "Higher"][k - 1] + " risk"; return `<span class="risk"><span class="lbl">Risk</span><span class="bars" role="img" aria-label="${l}" title="${l}">${[1, 2, 3].map((i) => `<i class="${i <= k ? "on" : ""}"></i>`).join("")}</span></span>` }
function marketsPage() {
  $("#app").innerHTML = `
  <h1>Markets</h1>
  <div class="box markets" id="rows"></div>`
  view.live = () => put("#rows", Object.values(Chain.s.issuers).map((x) => {
    const shut = x.state !== "Open"
    return `<div class="market"><div><h2>${x.name}</h2>${shut ? `<span class="muted">${x.state === "Settled" ? "Defaulted" : "Halted"}</span>` : risk(x)}</div>
      <div><span class="lbl">Yield</span><b class="num">${fmt(x.yield)}%</b></div><div><span class="lbl">Credit spread</span><b class="num">${pct(x.spread)}</b></div>
      <div class="acts"><a class="btn" href="#/bonds/${x.t}" aria-label="${x.name} bonds">Bonds</a><a class="btn" href="#/trade/${x.t}" aria-label="${x.name} protection">Protection</a></div></div>` }).join(""))
}
/** The top of both of a company's pages. */
const companyHead = (t, on) => `<a class="back" href="#/">Markets</a>
  <div class="top"><h1 id="title">${Chain.s.issuers[t].name}</h1><nav class="tabs seg" aria-label="${Chain.s.issuers[t].name}">${[["bonds", "Bonds"], ["trade", "Protection"]].map(([k, l]) => `<a href="#/${k}/${t}" ${k === on ? `aria-current="page"` : ""}>${l}</a>`).join("")}</nav></div>`
const SPAN = [["91", "3M"], ["365", "1Y"], ["", "All"]]

function basketPage(t) {
  let span = "365", buy = true
  const x_ = () => Chain.s.issuers[t], x0 = x_(), inside = new Set(x0.bonds.map((b) => b.id))
  $("#app").innerHTML = `${companyHead(t, "bonds")}
  <div class="split trade"><div>
    <div class="row head"><div><span class="lbl">Price</span><span class="price num" id="p"></span> <b class="num" id="ch1"></b></div><div><span class="lbl">Yield</span><b class="mid num" id="yield"></b></div></div>
    <div class="chart" id="chart"></div>${tabs("span", SPAN, span, "Period")}</div>
  <aside>
    <div class="box pad"><div class="tabs wide" id="side" role="group" aria-label="Order type"><button data-v="buy" aria-pressed="true">Buy</button><button data-v="sell" aria-pressed="false">Sell</button></div>
      <label class="field"><span class="lbl" id="amtl"></span><span><input id="amt" inputmode="decimal" autocomplete="off" value="1,000"><em id="unit"></em></span></label>
      <div class="kv own"><span id="havel"></span><button id="max" class="num link"></button></div>
      <div class="kv"><span>You get about</span><b class="num" id="out"></b></div>
      <div class="kv" id="earnkv"><span>Earns about</span><span class="num" id="earn"></span></div>
      <button class="btn main" id="go"></button><p class="err" id="err" role="alert"></p>
      <p class="note">Fills <span class="next"></span> · 0.1% cost</p></div>
    <div id="pending"></div><div id="hedge"></div>
  </aside>
  <div class="under"><div><h2>Single bonds</h2><div class="box scroll"><table><thead><tr><th>Bond</th><th class="hide">Matures</th><th>In basket</th><th>Price</th></tr></thead><tbody id="singles"></tbody></table></div></div>
    <details class="more"><summary>Details</summary><div id="about"></div></details>
  </div>
</div>`
  const amt = $("#amt"), cost = 0.001
  const calc = () => {
    const x = x_(), a = parse(amt), me = Chain.me, have = buy ? Chain.s.usdc : x.held
    text("#out", buy ? `${fmt(a * (1 - cost) / x.token, 2)} p${t}` : usd(a * x.token * (1 - cost))); text("#earn", `${usd(a * (1 - cost) * x.yield / 100)} / year`); $("#earnkv").hidden = !buy
    const err = !me || !a ? "" : buy && a < 10 ? "The minimum is $10." : a > have + 1e-9 ? (buy ? "You don't have enough test USDC." : `You don't hold that many p${t}.`) : ""
    text("#err", err); if (!$("#go").dataset.busy) { $("#go").disabled = !!err || !a; text("#go", !me ? "Connect to trade" : `${buy ? "Buy" : "Sell"} ${x.name} bonds`) }
  }
  const side = () => {
    text("#amtl", buy ? "You pay" : "You sell"); text("#unit", buy ? "USDC" : "p" + t); amt.value = buy ? "1,000" : fmt(x_().held, 2).replace(/,/g, ""); view.live()
  }
  $("#side").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; buy = b.dataset.v === "buy"; $$("#side button").forEach((q) => q.setAttribute("aria-pressed", q === b)); side() }
  onTabs("span", (v) => { span = v; view.draw() })
  amt.oninput = calc
  $("#max").onclick = () => { const v = buy ? Chain.s.usdc : x_().held; if (v) { amt.value = String(Math.floor(v * 1e6) / 1e6); calc() } }
  $("#go").onclick = async (e) => {
    if (!Chain.me) { try { await connect() } catch (z) { toast(explain(z), true) } frame(); return view.live() }
    const a = parse(amt), x = x_()
    const tokens = buy ? null : Math.abs(a - x.held) < 0.006 ? x.heldRaw : raw(a, 18)
    await act(e.target, () => buy ? Chain.buyBasket(t, a) : Chain.sellBasket(t, tokens), "Order placed. It fills at the next price.")
  }
  view.draw = () => chart($("#chart"), since(x_().series.price, Number(span)), { name: "Price", f: (v) => String(+v.toFixed(1)), tip: (v) => fmt(v), h: 260 })
  view.live = () => {
    const x = x_(), s = Chain.s
    text("#p", fmt(x.price)); put("#ch1", `<span class="${cls(x.day)}">${sgn(x.day)}</span>`); text("#yield", `${fmt(x.yield)}%`)
    const share = Object.fromEntries(x.bonds.map((b) => [b.id, (x.reserves ? b.value / x.reserves : b.weight) * 100]))
    put("#singles", Object.values(s.bonds).filter((b) => b.t === t).sort((a, b) => a.terms.maturity < b.terms.maturity ? -1 : 1).map((b) => `<tr><td><a class="u" href="#/bonds/${t}/${b.id}"><b>${bondName(b)}</b></a></td><td class="hide">${day(b.terms.maturity)}</td><td class="num">${share[b.id] ? fmt(share[b.id], 1) + "%" : "–"}</td><td class="num">${fmt(b.price)}</td></tr>`).join(""))
    put("#about", `${[["Tokens issued", `${fmt(x.supply)} p${t}`], ["Bonds held for them", usd(x.reserves)], ["Average duration", `${fmt(x.duration, 1)} years`], ["Rating in this simulation", x.rating]].map(([a, b]) => `<div class="kv"><span>${a}</span><span class="num">${b}</span></div>`).join("")}`)
    text("#havel", buy ? "Your cash" : "You hold"); text("#max", !Chain.me ? "–" : buy ? usd(s.usdc) : `${fmt(x.held)} p${t}`)
    const mine = s.basketOrders.filter((o) => o.t === t && o.state === 1)
    put("#pending", mine.length ? `<div class="box pad" style="margin-top:16px"><h3>Filling <span class="next"></span></h3>${mine.map((o) => `<div class="kv"><span>${o.isBuy ? "Buy" : "Sell"}</span><span class="num">${o.isBuy ? usd(o.amount) : fmt(o.amount) + " p" + t}</span></div>${s.time > o.placedAt + 3600 ? `<button class="btn small" data-c="${o.id}">Cancel</button>` : ""}`).join("")}</div>` : "")
    $$("#pending [data-c]").forEach((b) => b.onclick = () => act(b, () => Chain.cancelBasket(t, b.dataset.c), "Order cancelled"))
    const value = x.held * x.token, need = Math.round(value * x.duration / x.rpv01)
    put("#hedge", value > 1 ? `<div class="box pad" style="margin-top:16px"><h3>You hold ${usd(value)}</h3>
      <a class="btn" style="margin-top:12px" href="#/trade/${t}?size=${need}">Protect ${usd(need, 0)}</a></div>` : "")
    calc()
  }
  side()
}

// ------------------------------------------------------------------ one bond
const bondName = (b) => `${Chain.s.issuers[b.t].name} ${fmt(b.terms.coupon, 2)}% ${b.terms.maturity.slice(0, 4)}`
function bondPage(id) {
  let buy = true, hist = null, round = 0
  const b_ = () => Chain.s.bonds[id], b0 = b_(), x0 = Chain.s.issuers[b0.t], cost = 0.001, link = (a) => Chain.d.explorer ? `<a class="u" href="${Chain.d.explorer}/address/${a}" target="_blank" rel="noopener">${a.slice(0, 6)}…${a.slice(-4)}</a>` : `${a.slice(0, 6)}…${a.slice(-4)}`
  $("#app").innerHTML = `<a class="back" href="#/bonds/${b0.t}">${x0.name} bonds</a>
  <div class="split"><div>
    <h1 style="margin-bottom:18px">${bondName(b0)}</h1>
    <div class="row head"><div><span class="lbl">Price per $100</span><span class="price num" id="p"></span></div><div><span class="lbl">Interest</span><b class="mid num">${fmt(b0.terms.coupon)}%</b></div><div><span class="lbl">Repaid</span><b class="mid">${day(b0.terms.maturity)}</b></div></div>
    <div class="chart" id="chart"></div>
    <details class="more"><summary>Details</summary>
      <div class="kv"><span>Yield at launch</span><span class="num">${fmt(b0.terms.yield)}%</span></div><div class="kv"><span>Issue size</span><span class="num">$${fmt(b0.terms.size_m / 1000, 1)}bn</span></div><div class="kv"><span>Token</span><span class="num">${link(b0.address)}</span></div></details>
  </div>
  <aside><div class="box pad"><div class="tabs wide" id="side" role="group" aria-label="Order type"><button data-v="1" aria-pressed="true">Buy</button><button data-v="" aria-pressed="false">Sell</button></div>
    <label class="field"><span class="lbl" id="amtl"></span><span><input id="amt" inputmode="decimal" autocomplete="off" value="1,000"><em id="unit"></em></span></label>
    <div class="kv own"><span id="havel"></span><button id="max" class="num link"></button></div>
    <div class="kv"><span>You get about</span><b class="num" id="out"></b></div>
    <button class="btn main" id="go"></button><p class="err" id="err" role="alert"></p>
    <p class="note">Fills now · 0.1% cost</p></div></aside></div>`
  const amt = $("#amt")
  const calc = () => {
    const b = b_(), a = parse(amt), me = Chain.me, face = b.held * 100
    text("#out", buy ? `$${fmt(a / (b.price * (1 + cost)) * 100)} face` : usd(a / 100 * b.price * (1 - cost)))
    const err = !me || !a ? "" : a > (buy ? Chain.s.usdc : face) + 1e-6 ? (buy ? "You don't have enough test USDC." : "You don't hold that much of this bond.") : ""
    text("#err", err); if (!$("#go").dataset.busy) { $("#go").disabled = !!err || !a; text("#go", !me ? "Connect to trade" : buy ? "Buy this bond" : "Sell this bond") }
  }
  $("#side").onclick = (e) => { const q = e.target.closest("button"); if (!q) return; buy = !!q.dataset.v; $$("#side button").forEach((z) => z.setAttribute("aria-pressed", z === q)); amt.value = buy ? "1,000" : String(Math.floor(b_().held * 1e4) / 100); view.live() }
  amt.oninput = calc
  $("#max").onclick = () => { const v = buy ? Chain.s.usdc : b_().held * 100; if (v) { amt.value = String(Math.floor(v * 100) / 100); calc() } }
  $("#go").onclick = async (e) => {
    if (!Chain.me) { try { await connect() } catch (z) { toast(explain(z), true) } frame(); return view.live() }
    const a = parse(amt), b = b_(); await act(e.target, () => buy ? Chain.buyBond(id, a) : Chain.sellBond(id, Math.abs(a - b.held * 100) < 0.011 ? b.heldRaw : raw(a / 100, 18)), buy ? "Bond bought" : "Bond sold")
  }
  view.draw = () => feedChart(hist, 280)
  view.live = () => {
    const b = b_(), s = Chain.s
    text("#p", fmt(b.price)); text("#amtl", buy ? "You pay" : "Face value to sell"); text("#unit", buy ? "USDC" : "USD"); text("#havel", buy ? "Your cash" : "You hold"); text("#max", !Chain.me ? "–" : buy ? usd(s.usdc) : `$${fmt(b.held * 100)} face`)
    calc()
    if (b.feed.round !== round) { round = b.feed.round; Chain.feedHistory("BOND." + id).then((h) => { hist = h; if ($("#chart")) feedChart(hist, 280) }).catch(() => { round = 0 }) }
  }
}
function feedChart(hist, h, f = (v) => fmt(v, 2)) {
  const el = $("#chart"); if (!el) return
  if (!hist || hist.y.length < 2) { el.innerHTML = `<p class="empty">${hist ? "The chart starts with the second price." : "Loading"}</p>`; return }
  chart(el, hist, { name: "Published values", f, h })
}

// ------------------------------------------------------------------ feeds
const KINDS = { PRICE: ["Basket price", "", 2], YIELD: ["Basket yield", "%", 2], DURATION: ["Basket duration", " yrs", 2], SPREAD: ["Credit spread, 5 years", " bp", 1], MARK: ["Protection price", "", 3] }
const feedInfo = (name) => { const b = name.startsWith("BOND.") && Chain.s.bonds[name.slice(5)], [label, unit, d] = b ? [bondName(b), "", 2] : KINDS[name.split(".").at(-1)], t = b ? b.t : name.split(".")[1]; return { t, label, unit, d, isBond: !!b, show: (v) => fmt(v, d) + unit } }
const STATUS = ["Traded", "Estimated, no trades", "Halted"]
function feedsPage() {
  $("#app").innerHTML = `<h1>Price feeds</h1>
    ${Object.values(Chain.s.issuers).map((x) => `<div class="sec"><h2>${x.name}</h2><div class="box scroll"><table class="fixed"><thead><tr><th>Feed</th><th>Value</th><th class="hide">Last print</th><th>Updated</th><th class="hide">Name onchain</th></tr></thead><tbody id="f${x.t}"></tbody></table></div></div>`).join("")}`
  view.live = () => {
    const s = Chain.s
    for (const t in s.issuers) put("#f" + t, Object.values(s.feeds).filter((f) => feedInfo(f.name).t === t).map((f) => { const i = feedInfo(f.name); return `<tr><td><a class="u" href="#/feeds/${f.name}"><b>${i.label}</b></a></td><td class="num">${i.show(f.value)}</td><td class="hide">${STATUS[f.status]}</td><td class="num">${day(f.updated)}</td><td class="hide muted">${f.name}</td></tr>` }).join(""))
  }
}
function feedPage(name) {
  let hist = null, round = 0
  const i = feedInfo(name), f0 = Chain.s.feeds[name], f_ = () => Chain.s.feeds[name]
  const code = `(, int256 answer, , uint256 updatedAt, ) =\n    AggregatorV3Interface(${f0.address})\n        .latestRoundData();\n// answer has 8 decimals`
  $("#app").innerHTML = `<a class="back" href="#/feeds">All feeds</a>
  <div class="top"><div><h1>${Chain.s.issuers[i.t].name}: ${i.isBond ? i.label.replace(Chain.s.issuers[i.t].name + " ", "") + " bond" : i.label.toLowerCase()}</h1><p class="muted">${name}</p></div><span class="price num" id="p"></span></div>
  <div class="box pad"><h3>Published values</h3><div class="chart" id="chart"></div></div>
  <div class="stats plain sec" id="stats"></div>
  <div class="sec two"><div><h2>Read it from a contract</h2><pre class="box pad" tabindex="0"><code>${code}</code></pre><p style="margin-top:10px">${Chain.d.explorer ? `<a href="${Chain.d.explorer}/address/${f0.address}" target="_blank" rel="noopener">See the contract on Snowtrace</a>` : `Contract ${f0.address}`}</p></div>
    <div><h2>Latest prints</h2><div class="box scroll"><table><thead><tr><th>Published</th><th>Value</th></tr></thead><tbody id="rows"></tbody></table></div></div></div>`
  const paint = () => { feedChart(hist, 280, (v) => fmt(v, i.d)); if (hist) put("#rows", hist.t.map((t, k) => `<tr><td>${day(t)}</td><td class="num">${i.show(hist.y[k])}</td></tr>`).reverse().slice(0, 8).join("")) }
  view.draw = paint
  view.live = () => {
    const f = f_(); text("#p", i.show(f.value))
    put("#stats", [["Updated", day(f.updated)], ["Last print", STATUS[f.status]], ["Bonds that traded", f.inputs], ["Prints so far", f.round]].map(([a, b]) => `<div><span class="lbl">${a}</span><b class="num">${b}</b></div>`).join(""))
    if (f.round !== round) { round = f.round; Chain.feedHistory(name).then((h) => { hist = h; if ($("#rows")) paint() }).catch(() => { round = 0 }) }
  }
}

// ------------------------------------------------------------------ portfolio
/** What each company's credit spread does to this account: bonds lose when it rises, bought protection gains. */
function creditRisk(s) {
  return Object.values(s.issuers).map((x) => {
    const single = Object.values(s.bonds).filter((b) => b.t === x.t && b.held), basket = x.held * x.token
    const bonds = basket + single.reduce((v, b) => v + b.held * b.price, 0), lose = basket * x.duration / 100 + single.reduce((v, b) => v + b.held * b.price * b.terms.duration / 100, 0)
    const units = s.positions.filter((p) => p.t === x.t).reduce((v, p) => v + (p.isLong ? p.size : -p.size), 0)
    return { x, bonds, lose, units, gain: units * x.rpv01, net: units * x.rpv01 - lose }
  })
}
function portfolioPage() {
  $("#app").innerHTML = `<h1>Portfolio</h1><div id="gate"></div><div id="held">
    <div style="margin-top:18px"><span class="price num" id="total">–</span><p class="muted num" id="parts"></p></div>
    <div class="sec"><h2>Bonds and pool</h2><div class="box scroll"><table class="cards"><thead><tr><th>Holding</th><th>Amount</th><th>Value</th></tr></thead><tbody id="hold"></tbody></table></div></div>
    <div id="account"></div>
    <div class="sec" id="riskbox"><h2>If spreads rise 1%</h2><div class="box scroll"><table class="cards"><thead><tr><th>Company</th><th>Bonds</th><th>Protection</th><th>Total</th><th><span>&nbsp;</span></th></tr></thead><tbody id="risk"></tbody></table></div></div></div>`
  const account = accountTables("#account")
  view.live = () => {
    const s = Chain.s, me = Chain.me
    put("#gate", me ? "" : `<button class="btn main gate" id="join">Connect wallet</button>`)
    if ($("#join")) $("#join").onclick = () => $("#connect")?.click()
    $("#held").hidden = !me; if (!me) return
    const risk = creditRisk(s), bonds = risk.reduce((v, r) => v + r.bonds, 0), prot = s.positions.reduce((v, p) => v + Math.max(0, p.equity), 0), pool = (s.lp || 0) * s.pool.price
    const wait = s.orders.reduce((v, o) => v + (o.type === "position" && o.isOpen ? n(o.collateral, 6) : o.type === "liquidity" ? (o.isAdding ? n(o.raw, 6) : n(o.raw) * s.pool.price) : 0), 0) + s.basketOrders.filter((o) => o.state === 1).reduce((v, o) => v + (o.isBuy ? o.amount : o.amount * s.issuers[o.t].token), 0)
    text("#total", me ? usd(s.usdc + bonds + prot + pool + wait) : "–")
    text("#parts", [["Cash", s.usdc], ["Bonds", bonds], ["Protection", prot], ["Pool", pool], ["In open orders", wait]].filter(([, v]) => v > 0.01).map(([a, v]) => `${a} ${usd(v)}`).join("  ·  "))
    const mine = risk.filter((r) => r.bonds > 0.01 || r.units); $("#riskbox").hidden = !mine.length
    put("#risk", mine.map((r) => { const need = Math.round((r.lose - r.gain) / r.x.rpv01 * 100); return `<tr><td><b>${r.x.name}</b></td><td class="num">${r.lose ? `<span class="down">${gain(-r.lose)}</span>` : "–"}</td><td class="num">${r.units ? `<span class="${cls(r.gain)}">${gain(r.gain)}</span>` : "–"}</td><td class="num"><b class="${cls(r.net)}">${gain(r.net)}</b></td>
      <td>${need > 100 && r.net < -r.lose * 0.05 && r.lose ? `<a class="btn small" href="#/trade/${r.x.t}?size=${need}">Protect</a>` : ""}</td></tr>` }).join(""))
    const hold = [...Object.values(s.issuers).filter((x) => x.held).map((x) => [`#/bonds/${x.t}`, `${x.name} basket`, `${fmt(x.held)} p${x.t}`, x.held * x.token]),
      ...Object.values(s.bonds).filter((b) => b.held).map((b) => [`#/bonds/${b.t}/${b.id}`, bondName(b), `$${fmt(b.held * 100)} face`, b.held * b.price]), ...(s.lp ? [["#/pool", "Liquidity pool", `${fmt(s.lp)} PLP`, pool]] : [])]
    put("#hold", hold.map(([h, a, b, v]) => `<tr><td><a class="u" href="${h}"><b>${a}</b></a></td><td class="num">${b}</td><td class="num">${usd(v)}</td></tr>`).join("") || `<tr><td colspan="3" class="empty" style="text-align:center"><a class="u" href="#/">Browse bonds</a></td></tr>`)
    account.live()
  }
}

// ------------------------------------------------------------------ positions, orders and activity
/** Where a position is liquidated: its equity falls to the maintenance margin. */
function liquidation(p) {
  const mm = Chain.s.issuers[p.t].mm[p.isLong], c = p.collateral + p.premium
  return p.isLong ? (p.size * p.entry - c) / (p.size * (1 - mm)) : (c + p.size * p.entry) / (p.size * (1 + mm))
}
/** Positions, waiting orders and history. Each is shown only when there is something in it. `only` limits it to one company. */
function accountTables(at, only) {
  let acts = null, managed = null, loaded = null
  const key = (p) => p.t + p.isLong
  $(at).innerHTML = `<div id="table"></div><div id="manage"></div><div id="orders"></div><details class="more" id="history" hidden><summary>History</summary><div class="box scroll" id="acts"></div></details>`
  const mine = (o) => !only || o.t === only
  const positions = () => {
    const list = Chain.s.positions.filter(mine); if (!list.length) return ""
    return `<div class="sec"><h2>Your protection</h2><div class="box scroll"><table class="cards"><thead><tr><th>Position</th><th>Amount</th><th>Profit or loss</th><th>Value</th><th><span>&nbsp;</span></th></tr></thead><tbody>${list.map((p) => {
      const x = Chain.s.issuers[p.t], wait = Chain.s.orders.some((o) => o.t === p.t && o.isLong === p.isLong && o.type === "position" && !o.isOpen && o.isMarket)
      const b = !p.size ? ["take", "Withdraw"] : x.state === "Settled" ? ["collect", "Collect payout"] : x.state === "Halted" ? null : ["close", wait ? "Closing" : "Close"], all = p.pnl + p.premium
      return `<tr><td><b>${x.name}</b> <span class="muted">${p.isLong ? "Bought" : "Sold"}</span></td><td class="num">${usd(p.size * 100, 0)}</td><td class="num"><b class="${cls(all)}">${gain(all)}</b></td><td class="num">${usd(Math.max(0, p.equity))}</td>
        <td>${b?.[0] === "close" ? `<button class="btn small" data-m="${key(p)}" aria-expanded="${managed === key(p)}">Manage</button> ` : ""}${b ? `<button class="btn small" data-i="${key(p)}" data-a="${b[0]}" ${wait ? "disabled" : ""}>${b[1]}</button>` : ""}</td></tr>` }).join("")}</tbody></table></div></div>`
  }
  const orders = () => {
    const s = Chain.s, list = s.orders.filter(mine); if (!list.length) return ""
    return `<div class="sec"><h2>Open orders</h2><div class="box scroll"><table class="cards"><thead><tr><th>Order</th><th>Amount</th><th>Status</th><th><span>&nbsp;</span></th></tr></thead><tbody>${list.map((o) => `<tr><td><b>${o.type === "position" ? `${o.isOpen ? (o.isLong ? "Buy" : "Sell") : o.isMarket ? "Close" : o.isTrigger ? "Stop loss," : "Take profit,"} ${s.issuers[o.t].name} protection` : o.type === "liquidity" ? (o.isAdding ? "Pool deposit" : "Pool withdrawal") : "Withdraw margin"}</b>${o.type === "position" && !o.isMarket ? ` <span class="muted">at ${pct(toSpread(s.issuers[o.t], n(o.price)))}</span>` : ""}</td>
      <td class="num">${o.type === "position" ? usd(n(o.size) * 100, 0) : o.type === "liquidity" && !o.isAdding ? fmt(n(o.raw)) + " PLP" : usd(n(o.raw, 6))}</td><td>${o.why || ""}</td>
      <td><button class="btn small" data-o="${o.id}" ${s.time < o.placedAt + 300 ? `disabled title="Orders can be cancelled five minutes after they are placed"` : ""}>Cancel</button></td></tr>`).join("")}</tbody></table></div></div>`
  }
  const activity = () => {
    if (!acts) return `<p class="empty">Loading</p>`
    const list = acts.filter(mine); if (!list.length) return `<p class="empty">No recent trades</p>`
    const what = { OpenPosition: "Opened", ClosePosition: "Closed", Liquidate: "Liquidated", SettlePosition: "Paid out" }
    return `<table class="cards"><thead><tr><th>Trade</th><th>Amount</th><th>Profit or loss</th><th>Fee</th><th class="hide">When</th></tr></thead><tbody>${list.map((a) => `<tr><td><b>${what[a.kind]}</b> ${Chain.s.issuers[a.t].name}, ${TERMS[a.isLong].side.toLowerCase()}</td><td class="num">${usd(a.size * 100, 0)}</td>
      <td class="num ${cls(a.pnl + a.premium)}">${a.kind === "OpenPosition" ? "–" : gain(a.pnl + a.premium)}</td><td class="num">${usd(a.fee)}</td><td class="hide">${Chain.d.explorer ? `<a class="u" href="${Chain.d.explorer}/tx/${a.tx}" target="_blank" rel="noopener">View</a>` : `Block ${a.block}`}</td></tr>`).join("")}</tbody></table>`
  }
  const manage = () => {
    const p = Chain.s.positions.find((q) => key(q) === managed && q.size), x = p && Chain.s.issuers[p.t]
    if (!p || x.state !== "Open") { managed = null; return put("#manage", "") }
    const up = p.isLong ? 1 : -1, k = managed
    if ($("#manage").dataset.k !== k || !$("#manage").firstChild) {
      $("#manage").dataset.k = k
      put("#manage", `<div class="box pad" style="margin-top:12px"><div class="row keep" style="margin-bottom:8px"><h2 style="margin:0">Manage</h2><button class="btn small" id="mdone">Done</button></div><p class="muted num" id="mnow" style="margin-bottom:16px"></p><div class="three">
        <div><h3>Close part</h3><label class="field"><span class="lbl">Amount</span><span><input id="mpart" inputmode="decimal" autocomplete="off" value="${fmt(Math.round(p.size * 50), 0)}"><em>USD</em></span></label><button class="btn" id="mclose">Close</button><p class="note" id="mopen"></p></div>
        <div><h3>Margin</h3><label class="field"><span class="lbl">Amount</span><span><input id="mamt" inputmode="decimal" autocomplete="off" value="500"><em>USDC</em></span></label><button class="btn" id="madd">Add</button> <button class="btn" id="mtake">Withdraw</button><p class="note" id="mfree"></p></div>
        <div><h3>Take profit and stop loss</h3><div class="pair"><label class="field"><span class="lbl">Profit at</span><span><input id="mtp" inputmode="decimal" autocomplete="off" value="${fmt(Math.max(1, x.spread * (1 + 0.5 * up)) / 100)}"><em>%</em></span></label>
          <label class="field"><span class="lbl">Loss at</span><span><input id="msl" inputmode="decimal" autocomplete="off" value="${fmt(Math.max(1, x.spread * (1 - 0.25 * up)) / 100)}"><em>%</em></span></label></div><button class="btn" id="mset">Set</button><p class="note" id="mexit"></p></div></div></div>`)
      const now = () => Chain.s.positions.find((q) => key(q) === k), on = (id, fn, ok) => { $(id).onclick = (e) => { const bad = fn(true); if (bad) return toast(bad, true); act(e.target, () => fn(), ok) } }
      $("#mdone").onclick = () => { managed = null; live() }
      on("#mclose", (check) => { const u = Math.round(parse($("#mpart"))) / 100, q = now(); if (check) return !u ? "Enter an amount to close." : u > q.size + 1e-9 ? "The position is smaller than that." : ""; return Chain.close(q, Math.abs(u - q.size) < 0.006 ? 0 : u) }, "Closing at the next price")
      on("#madd", (check) => { const a = parse($("#mamt")); if (check) return !a ? "Enter an amount." : a > Chain.s.usdc ? "You don't have enough test USDC." : ""; return Chain.addMargin(now(), a) }, "Margin added")
      on("#mtake", (check) => { const a = parse($("#mamt")); if (check) return !a ? "Enter an amount." : a > free(now()) ? `You can withdraw up to ${usd(free(now()))}.` : ""; return Chain.withdrawMargin(now(), a) }, "Withdrawal placed. It is paid at the next price.")
      on("#mset", (check) => {
        const y = Chain.s.issuers[p.t], tp = parse($("#mtp")) * 100, sl = parse($("#msl")) * 100
        if (check) return !tp || !sl ? "Enter both spreads." : (tp - y.spread) * up <= 0 ? `Take profit must be ${up > 0 ? "above" : "below"} the current spread, ${pct(y.spread)}.` : (sl - y.spread) * up >= 0 ? `Stop loss must be ${up > 0 ? "below" : "above"} the current spread, ${pct(y.spread)}.` : ""
        return Chain.exits(now(), toPrice(y, tp), toPrice(y, sl))
      }, "Take profit and stop loss set")
    }
    const sp = toSpread(x, liquidation(p)), exits = Chain.s.orders.filter((o) => o.t === p.t && o.isLong === p.isLong && o.type === "position" && !o.isOpen && !o.isMarket)
    text("#mnow", `Opened ${pct(toSpread(x, p.entry))}  ·  Now ${pct(x.spread)}  ·  Margin ${usd(p.collateral)}  ·  Premium ${gain(p.premium)}`)
    text("#mopen", `${usd(p.size * 100, 0)} open`)
    text("#mfree", `${usd(free(p))} free${p.isLong && sp <= 0 ? "" : ` · Liquidated at ${pct(sp)}`}`)
    text("#mexit", exits.length ? "Already set" : "Fills at the first price past the level. Lasts 29 days.")
    if (!$("#mset").dataset.busy) $("#mset").disabled = !!exits.length
  }
  const free = (p) => Math.max(0, Math.floor(Math.min(p.collateral + Math.min(0, p.premium), p.equity - p.size * p.mark * Chain.s.issuers[p.t].im[p.isLong] * 1.02) * 100) / 100)
  const loadActs = () => { if (!Chain.me || loaded === Chain.s.block) return; loaded = Chain.s.block; Chain.activity().then((a) => { acts = a; put("#acts", activity()) }).catch(() => {}) }
  const live = () => {
    const find = (k) => Chain.s.positions.find((p) => key(p) === k)
    $("#history").hidden = !Chain.me; put("#table", positions()); put("#orders", orders()); put("#acts", activity())
    $$("#table [data-a]").forEach((b) => b.onclick = () => { const p = find(b.dataset.i); act(b, () => b.dataset.a === "close" ? Chain.close(p) : b.dataset.a === "collect" ? Chain.collect(p) : Chain.takeMargin(p), b.dataset.a === "close" ? "Closing at the next price" : b.dataset.a === "collect" ? "Payout sent to your wallet" : "Margin returned") })
    $$("#table [data-m]").forEach((b) => b.onclick = () => { managed = managed === b.dataset.m ? null : b.dataset.m; live() })
    $$("#orders [data-o]").forEach((b) => b.onclick = () => act(b, () => Chain.cancel(Chain.s.orders.find((o) => o.id === Number(b.dataset.o))), "Order cancelled"))
    manage()
    if ($("#history").open) loadActs()
  }
  $("#history").ontoggle = () => { if ($("#history").open) loadActs() }
  return { live }
}

// ------------------------------------------------------------------ trade
const TERMS = { true: { lev: 8, verb: "Buy protection", side: "Buying protection" }, false: { lev: 4, verb: "Sell protection", side: "Selling protection" } }
function capacity(x, isLong) { // dollars of protection this market can still take on one side; mirrors Market._worstLoss
  const gap = Math.max(0, x.jump - x.mark), short = Math.max(0, gap - x.mark * x.mm.false)
  const byLoss = x.worstLimit / (isLong ? gap : short) - (isLong ? x.longs : x.shorts), bySize = isLong ? x.maxLong - x.longs : x.maxShort - x.shorts
  return Math.max(0, Math.min(byLoss, bySize)) * 100
}
const toSpread = (x, price) => x.spread + (price - x.mark) / x.rpv01 * 100, toPrice = (x, bp) => x.mark + (bp - x.spread) / 100 * x.rpv01
const stateNote = { Halted: "A possible default is being checked. Everything is frozen until then.", Settled: "The company defaulted. Positions are paid out." }

function tradePage(t) {
  let isLong = true, limit = false, lev = 4, picked = false, span = "365"
  const size = Number(location.hash.match(/\?size=(\d{1,9})$/)?.[1]) || 10000
  $("#app").innerHTML = `${companyHead(t, "trade")}
  <div id="state"></div>
  <div class="split trade"><div>
    <div class="head"><span class="lbl">Credit spread</span><span class="price num" id="p"></span> <b class="num" id="ch1"></b></div>
    <div class="chart" id="chart"></div>${tabs("span", SPAN, span, "Period")}
  </div>
  <aside class="box pad">
    <div class="tabs wide" id="side" role="group" aria-label="Side"><button data-v="1" aria-pressed="true">Buy protection</button><button data-v="" aria-pressed="false">Sell protection</button></div>
    <label class="field"><span class="lbl" id="sizel"></span><span><input id="size" inputmode="decimal" autocomplete="off" value="${fmt(size, 0)}"><em>USD</em></span></label>
    <div class="kv"><span>You put in</span><b class="num" id="cost"></b></div>
    <div class="kv"><span id="preml"></span><span class="num" id="prem"></span></div>
    <div class="kv"><span id="defl"></span><span class="num" id="def"></span></div>
    <div class="kv" id="liqkv"><span id="liql"></span><span class="num" id="liq"></span></div>
    <details class="opts" id="opts"><summary><span id="optl"></span></summary>
      <label class="kv" for="lev"><span>Leverage</span><b id="levv"></b></label><input type="range" id="lev" min="1" max="8" value="4">
      ${tabs("kind", [["", "Next price"], ["1", "Limit"]], "", "Order kind")}
      <label class="field" id="limbox" style="margin-top:10px" hidden><span class="lbl" id="liml"></span><span><input id="lim" inputmode="decimal" autocomplete="off"><em>%</em></span></label></details>
    <button class="btn main" id="go"></button><p class="err" id="err" role="alert"></p>
    <p class="note" id="fills"></p>
  </aside>
  <div class="under"><div id="account"></div>
    <details class="more" id="every"><summary>Profit and loss</summary><div class="chart" id="payoff"></div><p class="note">Before premium and fees. Sudden jumps can skip past liquidation.</p></details>
    <details class="more"><summary>Market depth</summary><div id="depth"></div></details></div></div>`
  const account = accountTables("#account", t)
  const x_ = () => Chain.s.issuers[t], amt = $("#size"), lim = $("#lim")
  const quote = () => {
    const x = x_(), bp = parse(lim) * 100, price = limit ? toPrice(x, bp) : x.mark, units = Math.round(parse(amt)) / 100, value = units * price
    const fee = value * x.fee, margin = value / lev, mm = x.mm[isLong]
    // where equity falls to the maintenance margin
    const liq = isLong ? (units * price - margin) / (units * (1 - mm)) : (margin + units * price) / (units * (1 + mm))
    return { x, bp, price, units, value, fee, margin, liq, dollars: units * 100 }
  }
  /** The trade's gain at each spread: a line through zero at the entry, flat once the margin is gone. */
  const payoff = (q) => {
    if (!$("#every").open) return
    const el = $("#payoff"), W = el.clientWidth || 700, H = 210, { x } = q, k = isLong ? 1 : -1, units = q.units || 100, margin = q.units ? q.margin : units * x.mark / lev, entry = limit && q.bp ? q.bp : x.spread
    const out = toSpread(x, isLong ? (units * q.price - margin) / (units * (1 - x.mm[isLong])) : (margin + units * q.price) / (units * (1 + x.mm[isLong]))), top = Math.max(entry * 2, entry + 250, isLong ? 0 : Math.min(out * 1.12, entry + 900))
    const sig = [W, units, margin, entry, out, isLong].map((v) => typeof v === "number" ? v.toPrecision(5) : v).join(); if (el._sig === sig) return; el._sig = sig
    const at = (bp) => Math.max(-margin, k * units * (bp - entry) / 100 * x.rpv01), lo = Math.min(at(0), at(top)), hi = Math.max(at(0), at(top)), pad = { l: 2, r: 62, t: 20, b: 26 }, X = (bp) => pad.l + (W - pad.l - pad.r) * bp / top, Y = (v) => pad.t + (H - pad.t - pad.b) * (1 - (v - lo) / (hi - lo || 1))
    const line = (a, b, c) => `<path d="${[...Array(41)].map((_, i) => { const bp = a + (b - a) * i / 40; return (i ? "L" : "M") + X(bp).toFixed(1) + " " + Y(at(bp)).toFixed(1) }).join("")}" fill="none" stroke="${c}" stroke-width="2"/>`, [up, down] = ["#2F6B4F", "#9C3B2B"], short = (v) => `${v < -0.5 ? "−" : v > 0.5 ? "+" : ""}$${Math.abs(v) >= 10000 ? fmt(Math.abs(v) / 1000, 0) + "k" : fmt(Math.abs(v), 0)}`
    const mark = (bp, l, dash) => { const right = X(bp) > W - 190; return `<line x1="${X(bp)}" x2="${X(bp)}" y1="${pad.t}" y2="${H - pad.b}" stroke="#171717" ${dash ? 'stroke-dasharray="2 4"' : 'stroke-opacity=".35"'}/><text x="${X(bp) + (right ? -5 : 5)}" y="${dash ? H - pad.b - 6 : pad.t - 6}" text-anchor="${right ? "end" : "start"}">${l}</text>` }
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="At a spread of 0%: ${short(at(0))}. At ${pct(top)}: ${short(at(top))}."><line x1="${pad.l}" x2="${W - pad.r}" y1="${Y(0)}" y2="${Y(0)}" stroke="#D9CCB6"/><text x="${W - pad.r + 8}" y="${Y(0) + 4}">$0</text>
      ${[lo, hi].filter((v) => Math.abs(Y(v) - Y(0)) > 16).map((v) => `<text x="${W - pad.r + 8}" y="${Y(v) + 4}">${short(v)}</text>`).join("")}${ticks(0, top).map((v) => `<text x="${X(v)}" y="${H - 6}" text-anchor="${v ? "middle" : "start"}">${+(v / 100).toFixed(2)}%</text>`).join("")}
      ${line(0, entry, isLong ? down : up)}${line(entry, top, isLong ? up : down)}${mark(entry, limit && q.bp ? "Your limit" : `Now, ${pct(entry)}`)}${out > 0 && out < top ? mark(out, `Closed out, ${pct(out)}`, true) : ""}<circle r="3.5" fill="#FFF9EE" stroke="#171717" stroke-width="1.6" cx="${X(entry)}" cy="${Y(0)}"/></svg><div class="tip"></div>`
    const svg = $("svg", el), tip = $(".tip", el), dot = $("circle", el)
    svg.onpointermove = (e) => { const r = svg.getBoundingClientRect(), bp = Math.max(0, Math.min(top, ((e.clientX - r.left) * W / r.width - pad.l) / (W - pad.l - pad.r) * top)); dot.setAttribute("cx", X(bp)); dot.setAttribute("cy", Y(at(bp))); tip.textContent = `${gain(at(bp))} at ${pct(bp)}`; tip.style.display = "block"; tip.style.left = Math.min(Math.max(X(bp) - tip.offsetWidth / 2, 0), W - tip.offsetWidth) + "px"; tip.style.top = Math.max(Y(at(bp)) - 40, 0) + "px" }
    svg.onpointerleave = () => { tip.style.display = "none"; dot.setAttribute("cx", X(entry)); dot.setAttribute("cy", Y(0)) }
  }
  const calc = () => {
    const q = quote(), { x } = q, k = isLong ? 1 : -1, me = Chain.me, s = Chain.s
    $("#lev").style.setProperty("--at", (lev - 1) / (TERMS[isLong].lev - 1) * 100 + "%"); payoff(q); text("#levv", lev + "x"); text("#cost", usd(q.margin + q.fee))
    text("#sizel", "Amount")
    text("#preml", isLong ? "You pay" : "You earn"); text("#prem", `${usd(q.dollars * (isLong ? x.premium : x.earn) / 360)} / day`); $("#prem").title = `${fmt((isLong ? x.premium : x.earn) * 100)}% a year now. It moves with the credit spread and demand.`
    text("#defl", `If ${x.name} defaults, about`); put("#def", `<span class="${k > 0 ? "up" : "down"}">${gain(isLong ? q.units * (x.jump - q.price) : -Math.min(q.margin, q.units * (x.jump - q.price)))}</span>`); $("#def").title = "Assumes bondholders recover 40%"
    const sp = toSpread(x, q.liq); $("#liqkv").hidden = !q.units || (isLong && sp <= 0); text("#liql", "Liquidated at"); text("#liq", pct(sp))
    text("#optl", `${lev}x · ${limit ? "Limit" : "Next price"}`)
    put("#fills", limit ? "Open for 7 days · 0.05% fee" : `Fills <span class="next"></span> · 0.05% fee`); clock()
    text("#liml", isLong ? "Spread at or below" : "Spread at or above")
    const room = capacity(x, isLong), other = s.positions.find((p) => p.t === t && p.isLong === isLong && p.size)
    const err = x.state !== "Open" ? "This market is closed to new trades." : !q.units ? "" : q.dollars > room ? `The pool can take ${usd(Math.floor(room), 0)} more right now.` : limit && !q.bp ? "Enter a spread."
      : me && q.margin + q.fee > s.usdc ? "You don't have enough test USDC." : ""
    text("#err", err)
    if (!$("#go").dataset.busy) { $("#go").disabled = !!err || !q.units; text("#go", !me ? "Connect to trade" : other ? `${isLong ? "Buy" : "Sell"} more protection` : TERMS[isLong].verb) }
  }
  const setSide = (v) => { isLong = v; $("#lev").max = TERMS[v].lev; lev = picked ? Math.min(lev, TERMS[v].lev) : v ? 4 : 2; $("#lev").value = lev; calc() }
  $("#side").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; $$("#side button").forEach((q) => q.setAttribute("aria-pressed", q === b)); setSide(!!b.dataset.v) }
  onTabs("kind", (v) => { limit = !!v; $("#limbox").hidden = !limit; if (limit && !lim.value) lim.value = pct(x_().spread + (isLong ? -5 : 5)).slice(0, -1); calc() })
  onTabs("span", (v) => { span = v; view.draw() });
  amt.oninput = lim.oninput = calc; $("#every").ontoggle = () => payoff(quote())
  $("#lev").oninput = (e) => { picked = true; lev = Number(e.target.value); calc() }
  $("#go").onclick = async (e) => {
    if (!Chain.me) { try { await connect() } catch (z) { toast(explain(z), true) } frame(); return view.live() }
    const q = quote()
    await act(e.target, () => Chain.trade({ id: q.x.id, isLong, units: q.units, collateral: q.margin + q.fee, limit: limit ? q.price : 0 }), limit ? "Limit order placed. It stays open for 7 days." : "Order placed. It fills at the next price.")
  }
  view.draw = () => { chart($("#chart"), since(x_().series.spread, Number(span)), { name: "Credit spread", f: (v) => `${+(v / 100).toFixed(2)}%`, tip: (v) => pct(v), h: 260 }); payoff(quote()) }

  view.live = () => {
    const x = x_(), s = Chain.s
    put("#state", stateNote[x.state] ? `<div class="alert"><h3>${x.state === "Settled" ? `Settled at ${fmt(x.settlement)}` : "Halted"}</h3><p class="muted">${stateNote[x.state]}</p></div>` : "")
    text("#p", pct(x.spread)); put("#ch1", `<span class="muted">${sgn(x.spreadDay / 100)}</span>`)
    const L = x.longs * 100, S = x.shorts * 100, share = L + S ? L / (L + S) * 100 : 0, covered = Math.max(0, L - S)
    put("#depth", `<div class="kv"><span>Bought</span><span class="num">${usd(L, 0)}</span></div><div class="kv"><span>Sold</span><span class="num">${usd(S, 0)}</span></div>
      <div class="meter" role="img" aria-label="${fmt(share, 0)}% bought"><i style="width:${share}%"></i></div>
      <div class="kv"><span>Covered by the pool</span><span class="num">${usd(covered, 0)}</span></div><div class="kv"><span>Room to buy</span><span class="num">${usd(Math.floor(capacity(x, true)), 0)}</span></div><div class="kv"><span>Room to sell</span><span class="num">${usd(Math.floor(capacity(x, false)), 0)}</span></div>
      <div class="kv"><span>Buyers pay</span><span class="num">${fmt(x.premium * 100)}% / year</span></div><div class="kv"><span>Sellers earn</span><span class="num">${fmt(x.earn * 100)}% / year</span></div><div class="kv"><span>Contract price</span><span class="num">${fmt(x.state === "Settled" ? x.settlement : x.mark, 3)}</span></div>`)
    account.live(); calc()
  }
}

// ------------------------------------------------------------------ pool
function poolPage() {
  let add = true
  $("#app").innerHTML = `
  <div class="split trade"><div><h1>Pool</h1><p class="lead">Earn premiums from protection buyers. Share the losses when a company defaults.</p>
    <div class="stats" id="stats" style="margin-top:26px"></div>

  </div>
  <aside><div class="box pad"><div class="tabs wide" id="side" role="group" aria-label="Order type"><button data-v="1" aria-pressed="true">Deposit</button><button data-v="" aria-pressed="false">Withdraw</button></div>
    <label class="field"><span class="lbl" id="amtl"></span><span><input id="amt" inputmode="decimal" autocomplete="off" value="1,000"><em id="unit"></em></span></label>
    <div class="kv own"><span id="havel"></span><button id="max" class="num link"></button></div>
    <div class="kv"><span>You get about</span><b class="num" id="out"></b></div>
    <button class="btn main" id="go"></button><p class="err" id="err" role="alert"></p>
    <p class="note">Fills <span class="next"></span> · 0.1% fee</p></div><div id="pending"></div></aside>
  <div class="under"><details class="more"><summary>Exposure</summary><div class="box scroll"><table class="cards"><thead><tr><th>Company</th><th>Covered</th><th>Loss if it defaults</th><th>Limit</th></tr></thead><tbody id="rows"></tbody></table></div>
      <p class="note">At 40% recovery. A lower recovery costs more.</p></details></div></div>`
  const amt = $("#amt")
  const calc = () => {
    const { pool: p, usdc, lp } = Chain.s, me = Chain.me, a = parse(amt)
    text("#out", add ? `${fmt(a * (1 - p.fee) / p.price)} PLP` : usd(a * p.price * (1 - p.fee)))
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
    
    put("#stats", [["In the pool", usd(p.value, 0)], ["Your deposit", Chain.me ? usd(s.lp * p.price) : "–"]].map(([a, b]) => `<div><span class="lbl">${a}</span><b class="num">${b}</b></div>`).join(""))
    put("#rows", Object.values(s.issuers).map((x) => `<tr><td><a class="u" href="#/trade/${x.t}"><b>${x.name}</b></a>${x.state !== "Open" ? ` <span class="muted">${x.state}</span>` : ""}</td><td class="num">${usd(Math.max(0, x.longs - x.shorts) * 100, 0)}</td><td class="num">${usd(x.worst, 0)}</td><td class="num">${usd(x.worstLimit, 0)}</td></tr>`).join(""))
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
  $("#app").innerHTML = `<h1>Owner</h1><p class="lead">Settling is final.</p>
    <div class="sec" id="take"></div><div class="box scroll sec"><table><thead><tr><th>Market</th><th>State</th><th>Bought</th><th>Sold</th><th><span>&nbsp;</span></th></tr></thead><tbody id="rows"></tbody></table></div>
    <label class="field" style="max-width:240px;margin-top:20px"><span class="lbl">Recovery when settling</span><span><input id="rec" inputmode="decimal" autocomplete="off" value="40"><em>%</em></span></label>
    <div class="sec" style="max-width:720px"><h2>Publisher and keeper</h2>
    <div class="tabs" id="role" role="group" aria-label="Service"><button data-v="publisher" aria-pressed="true">Publisher</button><button data-v="keeper" aria-pressed="false">Keeper</button></div>
    <label class="field" style="margin-top:12px"><span class="lbl">Address</span><span><input id="who" autocomplete="off" spellcheck="false" placeholder="0x" style="font-size:15px;font-family:inherit"></span></label>
    <div class="row" style="justify-content:flex-start;gap:8px"><button class="btn" id="allow">Allow</button><button class="btn" id="remove">Remove</button></div></div>`
  let role = "publisher"; onTabs("role", (v) => { role = v })
  for (const allow of [true, false]) $(allow ? "#allow" : "#remove").onclick = (e) => {
    const who = $("#who").value.trim(); if (!ethers.utils.isAddress(who)) return toast("Enter an address, starting with 0x.", true)
    act(e.target, () => Chain.service(role, ethers.utils.getAddress(who), allow), `This address ${allow ? "can now" : "can no longer"} ${role === "keeper" ? "fill orders" : "post prices"}`)
  }
  const load = async () => { rights = Chain.me ? await Chain.rights() : null; view.live() }
  view.live = () => {
    const may = rights?.owner
    put("#take", !Chain.me ? `<p class="alert">Connect the owner's wallet to continue.</p>` : !rights ? "" : rights.waiting.length ? `<div class="alert row"><span>This account can take over ${rights.waiting.length} contract${rights.waiting.length > 1 ? "s" : ""}.</span><button class="btn" id="accept">Accept ownership</button></div>` : may ? "" : `<p class="alert">This account doesn't own the pool.</p>`)
    for (const b of ["#allow", "#remove"]) if (!$(b).dataset.busy) $(b).disabled = !may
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
    try { await Chain.refresh(); if (down) { down = false; text("#strip", "Testnet. Nothing here is real money.") } }
    catch (e) {
      console.error(e); down = true; text("#strip", "Can't reach the network. Showing the last known prices.")
      if (!Chain.s) $("#app").innerHTML = `<h1>Can't reach ${Chain.d.name}</h1><p class="lead">Trying again.</p>`
    } finally { busy = false }
  }
  addEventListener("focusout", (e) => { const el = e.target; if (el.matches?.(".field input") && /^\d{4,}(\.\d+)?$/.test(el.value)) el.value = el.value.replace(/\B(?=(\d{3})+(?!\d))(?<!\.\d*)/g, ",") })
  addEventListener("hashchange", route); addEventListener("resize", () => view.draw?.())
  if (window.ethereum) { // reconnect without a prompt if this site is already allowed
    try { if ((await window.ethereum.request({ method: "eth_accounts" })).length) await Chain.connect() } catch (e) { console.warn(e) }
  }
  frame(); await tick(); setInterval(tick, Chain.d.chainId === 31337 ? 2000 : 6000); setInterval(clock, 1000)
}
start()
