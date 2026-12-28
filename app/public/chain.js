// Everything the app reads from or sends to the chain. Prices, balances and positions all come from the contracts;
// the only file data is the price history from before launch.
"use strict"
const { utils, providers, Contract, BigNumber } = ethers
const { FLAGS, subAccount, decode } = PillarOrders
const n = (x, d = 18) => Number(utils.formatUnits(x, d))
/** Eight decimals at most: beyond that a double is noise, and the contracts check that sizes are whole dollars. */
const raw = (x, d) => utils.parseUnits(x.toFixed(Math.min(d, 8)), d)

const SERIES = ["price", "yield", "spread", "mark"]

const Chain = {
  d: null, abi: null, hist: {}, rpc: null, c: {}, me: null, signer: null, wrongChain: false,
  mined: 0, // the block of this account's last transaction
  s: null, // last snapshot of the chain
  fresh: [], // orders sent since the last read, which may fill before the next one
  cancelled: new Set(), listeners: [], prints: {},

  async load() {
    const json = async (f) => { const r = await fetch(f, { cache: "no-store" }); if (!r.ok) throw new Error(f); return r.json() }
    const [d, abi, h] = await Promise.all([json("deployment.json").catch(() => null), json("abi.json"), json("sim/history.json")])
    for (const i of h.issuers) this.hist[i.ticker] = i
    if (!d) throw new Error("not deployed")
    this.d = d; this.abi = abi
    this.rpc = new providers.StaticJsonRpcProvider(d.rpc, d.chainId)
    this.logs = d.logsRpc ? new providers.StaticJsonRpcProvider(d.logsRpc, d.chainId) : this.rpc
    this.c = this.contracts(this.rpc)
  },
  contracts(on) {
    const d = this.d, at = (k, a) => new Contract(a, this.abi[k], on), out = {
      registry: at("PillarFeedRegistry", d.registry), reader: at("Reader", d.reader), pool: at("LiquidityPool", d.pool), book: at("OrderBook", d.orderBook), usdc: at("MockUSDC", d.usdc),
      lp: at("ERC20", d.lpToken), venue: at("MockBondVenue", d.venue), feeds: {}, vaults: {}, tokens: {}, bonds: {} }
    for (const f in d.feeds) out.feeds[f] = at("PillarFeed", d.feeds[f])
    for (const b in d.bonds) out.bonds[b] = at("ERC20", d.bonds[b])
    for (const t of d.issuers) { out.vaults[t] = at("BasketVault", d.baskets[t].vault); out.tokens[t] = at("ERC20", d.baskets[t].token) }
    return out
  },

  // ---------------------------------------------------------------- read
  /** Many reads in one request, all from the same block. `q` maps a name to [contract, method, args]. */
  async many(q) {
    const names = Object.keys(q)
    const r = await this.c.reader.read(names.map((k) => ({ target: q[k][0].address, data: q[k][0].interface.encodeFunctionData(q[k][1], q[k][2] || []) })))
    const out = { time: r.time.toNumber(), block: r.blockNumber.toNumber() }
    names.forEach((k, i) => {
      if (!r.r[i].ok) { out[k] = null; return }
      const v = q[k][0].interface.decodeFunctionResult(q[k][1], r.r[i].data); out[k] = v.length === 1 ? v[0] : v
    })
    return out
  },

  async refresh() {
    const { d, c, me } = this, q = {}, old = this.s
    q.pool = [c.pool, "getPool"]; q.orders = [c.book, "getOrders", [0, 300]]
    d.issuers.forEach((t, i) => {
      for (const [k, f] of [["price", `PILLAR.${t}.PRICE`], ["yield", `PILLAR.${t}.YIELD`], ["duration", `PILLAR.${t}.DURATION`], ["spread", `CDS.${t}.5Y.SPREAD`], ["mark", `CDS.${t}.5Y.MARK`]]) {
        q[`${t}.${k}`] = [c.feeds[f], "latestDetail"]
      }
      q[`${t}.market`] = [c.pool, "getMarketStatus", [i + 1]]; q[`${t}.asset`] = [c.pool, "getAssetInfo", [i + 1]]
      q[`${t}.reserves`] = [c.vaults[t], "reserves"]; q[`${t}.token`] = [c.vaults[t], "tokenPrice"]; q[`${t}.supply`] = [c.tokens[t], "totalSupply"]
      const seen = old?.issuers[t]?.orderCount || 0
      q[`${t}.count`] = [c.vaults[t], "orderCount"]; q[`${t}.vorders`] = [c.vaults[t], "getOrders", [Math.max(0, seen - 60), seen + 1000]]
      if (me) {
        q[`${t}.held`] = [c.tokens[t], "balanceOf", [me]]
        for (const long of [true, false]) q[`${t}.${long}`] = [c.pool, "getPosition", [subAccount(me, i + 1, long)]]
      }
    })
    for (const f in d.feeds) q[`feed.${f}`] = [c.feeds[f], "latestDetail"]
    if (me) for (const b in d.bonds) q[`bond.${b}`] = [c.bonds[b], "balanceOf", [me]]
    if (me) { q.usdc = [c.usdc, "balanceOf", [me]]; q.lp = [c.lp, "balanceOf", [me]] }
    const r = await this.many(q)
    if (this.me !== me) return // the account changed while this was loading
    // public nodes are many servers, some a little behind. never step back to an older state
    if (r.block < Math.max(old?.block || 0, this.mined)) return
    if (r.orders.totalCount.toNumber() > 300) { // the rest of a long queue
      const more = {}; for (let i = 300; i < Math.min(r.orders.totalCount.toNumber(), 6000); i += 300) more[i] = [c.book, "getOrders", [i, i + 300]]
      const rest = await this.many(more); r.orders = { orderArray: [...r.orders.orderArray, ...Object.keys(more).flatMap((k) => rest[k].orderArray)] }
    }
    const avax = me ? n(await this.rpc.getBalance(me)) : null
    await this.updateSeries(r)

    const s = { time: r.time, block: r.block, issuers: {}, bonds: {}, feeds: {}, positions: [], orders: [], basketOrders: [] }
    s.pool = { cash: n(r.pool.cash), value: n(r.pool.value), supply: n(r.pool.lpSupply), price: n(r.pool.lpPrice), fee: r.pool.liquidityFeeRate / 1e5, limit: r.pool.exposureLimit / 1e5 }
    d.issuers.forEach((t, i) => {
      const val = (k) => n(r[`${t}.${k}`].answer, 8), m = r[`${t}.market`], a = r[`${t}.asset`], v = r[`${t}.reserves`], h = this.hist[t]
      const x = s.issuers[t] = { t, id: i + 1, name: h.name, rating: h.rating, updated: r[`${t}.mark`].updatedAt.toNumber(), status: r[`${t}.mark`].status,
        price: val("price"), yield: val("yield"), duration: val("duration"), spread: val("spread"), mark: val("mark"), series: {},
        state: ["None", "Open", "Halted", "Settled"][m.state], premium: n(m.premiumRate), earn: n(m.shortPremiumRate), worst: n(m.worstLoss), worstLimit: n(m.worstLossLimit),
        longs: n(a.totalLongPosition), shorts: n(a.totalShortPosition), maxLong: n(a.maxLongPositionSize), maxShort: n(a.maxShortPositionSize),
        jump: n(a.jumpPrice), settlement: n(a.settlementPrice), fee: a.positionFeeRate / 1e5,
        mm: { true: a.longMaintenanceMarginRate / 1e5, false: a.shortMaintenanceMarginRate / 1e5 }, im: { true: a.longInitialMarginRate / 1e5, false: a.shortInitialMarginRate / 1e5 },
        token: n(r[`${t}.token`]), supply: n(r[`${t}.supply`]), held: me ? n(r[`${t}.held`]) : 0, heldRaw: me ? r[`${t}.held`] : null,
        orderCount: r[`${t}.count`].toNumber() }
      // dollars per $100 that the mark moves for each 100bp, from the way the feeds define it: mark = 100 + (spread - 1%) x this
      x.rpv01 = Math.abs(x.spread - 100) > 0.5 ? (x.mark - 100) / ((x.spread - 100) / 100) : 4.33
      const names = Object.fromEntries(Object.entries(d.bonds).map(([b, addr]) => [addr, b]))
      x.bonds = v.bonds.map((addr, j) => ({ id: names[addr], address: addr, units: n(v.units[j]), value: n(v.usdValues[j]), weight: n(v.weights[j], 8), terms: h.bonds.find((b) => b.id === names[addr]) }))
      x.reserves = x.bonds.reduce((sum, b) => sum + b.value, 0)
      for (const k of SERIES) {
        const live = this.prints[`${t}.${k}`] // the first print repeats the last day of history
        x.series[k] = { t: [...h.t, ...live.t.slice(1)], y: [...h[k], ...live.y.slice(1)] }
      }
      const y = x.series.price.y; x.day = y.length > 1 ? (y.at(-1) / y.at(-2) - 1) * 100 : 0
      const sp = x.series.spread.y; x.spreadDay = sp.length > 1 ? sp.at(-1) - sp.at(-2) : 0
      if (!me) return
      const first = Math.max(0, (old?.issuers[t]?.orderCount || 0) - 60)
      r[`${t}.vorders`].forEach((o, j) => { if (o.owner === me) s.basketOrders.push({ t, id: first + j, state: o.state, isBuy: o.isBuy, amount: n(o.amount, o.isBuy ? 6 : 18), result: n(o.result, o.isBuy ? 18 : 6), placedAt: o.placedAt.toNumber() }) })
      for (const long of [true, false]) {
        const p = r[`${t}.${long}`]; if (p.size.isZero() && p.collateral.isZero()) continue
        s.positions.push({ t, id: i + 1, isLong: long, size: n(p.size), sizeRaw: p.size, collateral: n(p.collateral), entry: n(p.entryPrice), mark: n(p.price), pnl: n(p.pnl), premium: n(p.premium), equity: n(p.equity) })
      }
    })
    for (const f in d.feeds) { const v = r[`feed.${f}`]; s.feeds[f] = { name: f, address: d.feeds[f], value: n(v.answer, 8), updated: v.updatedAt.toNumber(), status: v.status, inputs: v.inputs.toNumber(), round: v.round.toNumber() } }
    for (const b in d.bonds) {
      const t = b.split("-")[0], h = this.hist[t], f = s.feeds["BOND." + b], held = me ? r[`bond.${b}`] : null
      s.bonds[b] = { id: b, t, address: d.bonds[b], terms: [...h.bonds, ...h.left].find((x) => x.id === b), price: f.value, feed: f, held: held ? n(held) : 0, heldRaw: held }
    }
    if (me) {
      s.avax = avax; s.usdc = n(r.usdc, 6); s.lp = n(r.lp); s.lpRaw = r.lp
      s.orders = r.orders.orderArray.map(decode).filter((o) => o.owner === me.toLowerCase()).sort((a, b) => b.id - a.id)
      for (const o of s.orders) if (o.market) o.t = d.issuers[o.market - 1]
      await Promise.all(s.orders.map(async (o) => { o.why = await this.whyWaiting(o) }))
    }
    if (this.me !== me) return
    this.s = s
    if (me && old?.me === me) this.announce(old, s, this.fresh.splice(0))
    s.me = me
    this.listeners.forEach((f) => f())
  },

  /** Earlier prints, read once and then only added to: a feed's history never changes. */
  async updateSeries(r) {
    await Promise.all(this.d.issuers.flatMap((t) => SERIES.map(async (k) => {
      const key = `${t}.${k}`, have = (this.prints[key] ||= { t: [], y: [] }), missing = Math.min(r[key].round.toNumber() - (have.round || 0), 500)
      if (missing <= 0) return
      const h = await this.c.reader.history(this.d.feeds[k === "price" || k === "yield" ? `PILLAR.${t}.${k.toUpperCase()}` : `CDS.${t}.5Y.${k.toUpperCase()}`], missing)
      have.t.push(...h.times.map((x) => x.toNumber())); have.y.push(...h.answers.map((x) => n(x, 8))); have.round = r[key].round.toNumber()
    })))
  },

  /** Ask the contracts what is stopping an order, by trying the keeper's call without sending it. */
  async whyWaiting(o) {
    const { book } = this.c, m = { position: "fillPositionOrder", liquidity: "fillLiquidityOrder", withdrawal: "fillWithdrawalOrder" }[o.type]
    try { await book.callStatic[m](o.id, { from: this.d.keeper }); return "Filling now" }
    catch (e) { return ORDER_WAITS[code(e)] || explain(e) }
  },

  announce(old, s, fresh) {
    const open = new Set(s.orders.map((o) => o.id)), known = new Set(old.orders.map((o) => o.id)), say = new Set() // a take profit and its stop loss end together
    const was = [...old.orders, ...fresh.filter((o) => o.type !== "basket" && !known.has(o.id))], baskets = [...old.basketOrders, ...fresh.filter((o) => o.type === "basket" && !old.basketOrders.some((x) => x.t === o.t && x.id === o.id))]
    for (const o of was) if (!open.has(o.id) && !this.cancelled.has(o.id)) {
      const late = o.type !== "liquidity" && s.time > o.placedAt + (o.type === "position" && !o.isMarket ? o.expires : 4 * 86400)
      say.add(late ? "An order expired without filling" : o.type === "position" ? `${o.isOpen ? "Order filled" : "Position closed"}: ${s.issuers[o.t].name} protection` : o.type === "liquidity" ? (o.isAdding ? "Deposit added to the pool" : "Withdrawal paid") : "Margin withdrawn")
    }
    say.forEach((x) => toast(x))
    for (const p of old.positions) if (p.size && s.issuers[p.t].state === "Settled" && !s.positions.some((x) => x.t === p.t && x.isLong === p.isLong && x.size)) {
      toast(`${s.issuers[p.t].name} protection paid out`)
    }
    for (const o of baskets) if (o.state === 1) {
      const now = s.basketOrders.find((x) => x.t === o.t && x.id === o.id)
      if (now?.state === 2) toast(o.isBuy ? `Bought ${fmt(now.result, 2)} p${o.t}` : `Sold ${fmt(o.amount, 2)} p${o.t} for ${usd(now.result)}`)
    }
  },

  /** This account's trades, newest first. Public nodes limit how far back one search can look. */
  async activity() {
    const { pool } = this.c, me = this.me; if (!me) return []
    const names = ["OpenPosition", "ClosePosition", "Liquidate", "SettlePosition"], topics = [names.map((x) => pool.interface.getEventTopic(x)), utils.hexZeroPad(me, 32)]
    const last = this.s.block, parts = []
    for (let to = last; to >= this.d.block && parts.length < 8; to -= 20000) parts.unshift(this.logs.getLogs({ address: pool.address, fromBlock: Math.max(this.d.block, to - 19999), toBlock: to, topics }))
    const logs = (await Promise.all(parts)).flat()
    return logs.map((l) => {
      const e = pool.interface.parseLog(l), a = e.args.args
      return { kind: e.name, tx: l.transactionHash, block: l.blockNumber, t: this.d.issuers[e.args.assetId - 1], isLong: a.isLong, size: n(a.amount), price: n(a.assetPrice), pnl: n(a.pnlUsd), premium: n(a.premiumUsd), fee: n(a.feeUsd) }
    }).reverse()
  },

  /** What this account may administer: contracts waiting to be taken over, and whether it already owns the pool. */
  async rights() {
    const { pool, book } = this.c, from = this.me
    const waiting = []
    for (const c of [pool, book]) if (await c.callStatic.takeOwnership({ from }).then(() => true, () => false)) waiting.push(c)
    return { waiting, owner: (await pool.owner()) === from }
  },

  // ---------------------------------------------------------------- wallet
  async connect() {
    const w = window.ethereum
    if (!w) {
      if (this.d.chainId !== 31337) throw new Error("No wallet found. Install a browser wallet that supports Avalanche, such as Core or MetaMask.")
      this.signer = this.rpc.getSigner(9); this.me = await this.signer.getAddress() // a test account of the local chain
      return
    }
    await w.request({ method: "eth_requestAccounts" })
    const chainId = utils.hexValue(this.d.chainId)
    if ((await w.request({ method: "eth_chainId" })) !== chainId) {
      try { await w.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] }) }
      catch (e) {
        if (e.code !== 4902 && e.data?.originalError?.code !== 4902) throw e
        await w.request({ method: "wallet_addEthereumChain", params: [{ chainId, chainName: this.d.name, rpcUrls: [this.d.rpc], nativeCurrency: { name: "Avalanche", symbol: "AVAX", decimals: 18 }, ...(this.d.explorer ? { blockExplorerUrls: [this.d.explorer] } : {}) }] })
      }
    }
    const p = new providers.Web3Provider(w, "any")
    this.signer = p.getSigner(); this.me = await this.signer.getAddress()
    if (!this.watching && w.on) {
      this.watching = true
      w.on("accountsChanged", () => location.reload()); w.on("chainChanged", () => location.reload())
    }
  },

  async send(contract, method, args) {
    if (window.ethereum) {
      const id = Number(await window.ethereum.request({ method: "eth_chainId" }))
      if (id !== this.d.chainId) throw new Error(`Your wallet is on another network. Switch it to ${this.d.name}.`)
    }
    const c = contract.connect(this.signer)
    let gasLimit // more than estimated, because other orders can land first: a third, and the 35,000 it costs to be first in an empty book
    for (let i = 0; ; i++) { // fail here, with a reason, before the wallet asks for a signature
      try { await c.callStatic[method](...args); gasLimit = (await c.estimateGas[method](...args)).mul(4).div(3).add(40000); break }
      catch (e) { if (i >= 4 || !/allowance/.test(code(e))) throw e; await new Promise((r) => setTimeout(r, 1500)) } // a server that hasn't seen the approval yet
    }
    const tx = await c[method](...args, { gasLimit }), r = await this.rpc.waitForTransaction(tx.hash, 1, 120000)
    if (!r.status) throw new Error("The transaction failed.")
    this.mined = Math.max(this.mined, r.blockNumber); this.remember(contract, r)
    return r
  },
  /** Note the orders in a receipt, so that one filled before the next read is still announced. */
  remember(c, r) {
    for (const l of r.logs) {
      if (l.address !== c.address) continue
      let e; try { e = c.interface.parseLog(l) } catch (z) { continue }
      const a = e.args, placedAt = this.s.time, t = a.subAccountId && this.d.issuers[PillarOrders.parseSub(a.subAccountId).market - 1]
      if (e.name === "NewPositionOrder") this.fresh.push({ id: a.orderId.toNumber(), type: "position", t, placedAt, isOpen: !!(a.flags & FLAGS.OPEN), isMarket: !!(a.flags & FLAGS.MARKET), expires: a.deadline - placedAt }) // like decode(): how long it lasts
      if (e.name === "NewLiquidityOrder") this.fresh.push({ id: a.orderId.toNumber(), type: "liquidity", isAdding: a.isAdding })
      if (e.name === "NewWithdrawalOrder") this.fresh.push({ id: a.orderId.toNumber(), type: "withdrawal", t, placedAt })
      if (e.name === "OrderPlaced") this.fresh.push({ id: a.id.toNumber(), type: "basket", t: Object.keys(this.c.vaults).find((k) => this.c.vaults[k].address === c.address), state: 1, isBuy: a.isBuy, amount: n(a.amount, a.isBuy ? 6 : 18) })
    }
  },
  /** Allow exactly this amount, only if it isn't allowed already. */
  async allow(token, spender, amount) {
    if ((await token.allowance(this.me, spender)).lt(amount)) await this.send(token, "approve", [spender, amount])
  },

  /** Let an address post prices or fill orders, or stop it. Skips what is already so. Returns how many transactions it took. */
  async service(role, who, allow) {
    const { registry, vaults, book } = this.c; let sent = 0
    if (role === "keeper") {
      if (await book.brokers(who) !== allow) { await this.send(book, allow ? "addBroker" : "removeBroker", [who]); sent++ }
      return sent
    }
    for (const [c, r] of [[registry, await registry.PUBLISHER_ROLE()], ...(await Promise.all(Object.values(vaults).map(async (v) => [v, await v.REBALANCER_ROLE()])))]) {
      if (await c.hasRole(r, who) !== allow) { await this.send(c, allow ? "grantRole" : "revokeRole", [r, who]); sent++ }
    }
    return sent
  },
  setState(id, step, recovery) { return this.send(this.c.pool, step + "Market", step === "settle" ? [id, Math.round(recovery * 1000)] : [id]) },
  faucet() { return this.send(this.c.usdc, "faucet", []) },
  async buyBasket(t, dollars) { const v = this.c.vaults[t], a = raw(dollars, 6); await this.allow(this.c.usdc, v.address, a); return this.send(v, "placeBuy", [a]) },
  async sellBasket(t, tokens) { const v = this.c.vaults[t]; await this.allow(this.c.tokens[t], v.address, tokens); return this.send(v, "placeSell", [tokens]) },
  cancelBasket(t, id) { return this.send(this.c.vaults[t], "cancel", [id]) },
  async trade({ id, isLong, units, collateral, limit }) {
    const a = raw(collateral, 6); await this.allow(this.c.usdc, this.c.book.address, a)
    return this.send(this.c.book, "placePositionOrder", [subAccount(this.me, id, isLong), a, raw(units, 18), limit ? raw(limit, 18) : 0,
      limit ? FLAGS.OPEN : FLAGS.OPEN | FLAGS.MARKET, limit ? this.s.time + 7 * 86400 : 0, NONE])
  },
  /** Close all of a position, or `units` of it. */
  close(p, units) { return this.send(this.c.book, "placePositionOrder", [subAccount(this.me, p.id, p.isLong), 0, units ? raw(units, 18) : p.sizeRaw, 0, FLAGS.MARKET | FLAGS.WITHDRAW, 0, NONE]) },
  /** Two closing orders, at a profit and at a loss. When one fills, the contracts cancel the other. */
  exits(p, profit, loss) {
    const until = this.s.time + 29 * 86400
    return this.send(this.c.book, "placePositionOrder", [subAccount(this.me, p.id, p.isLong), 0, p.sizeRaw, 0, FLAGS.TPSL, until, { tpPrice: raw(profit, 18), slPrice: raw(loss, 18), tpslDeadline: until }])
  },
  async addMargin(p, dollars) { const a = raw(dollars, 6); await this.allow(this.c.usdc, this.c.book.address, a); return this.send(this.c.book, "depositCollateral", [subAccount(this.me, p.id, p.isLong), a]) },
  withdrawMargin(p, dollars) { return this.send(this.c.book, "placeWithdrawalOrder", [subAccount(this.me, p.id, p.isLong), raw(dollars, 6)]) },
  async buyBond(b, dollars) { const { usdc, venue, bonds } = this.c, a = raw(dollars, 6); await this.allow(usdc, venue.address, a); return this.send(venue, "buy", [bonds[b].address, a]) },
  async sellBond(b, units) { const { venue, bonds } = this.c; await this.allow(bonds[b], venue.address, units); return this.send(venue, "sell", [bonds[b].address, units]) },
  async feedHistory(name) { const h = await this.c.reader.history(this.d.feeds[name], 400); return { t: h.times.map((x) => x.toNumber()), y: h.answers.map((x) => n(x, 8)) } },
  collect(p) { return this.send(this.c.pool, "settlePosition", [subAccount(this.me, p.id, p.isLong)]) },
  takeMargin(p) { return this.send(this.c.book, "withdrawAllCollateral", [subAccount(this.me, p.id, p.isLong)]) },
  async cancel(o) { const r = await this.send(this.c.book, "cancelOrder", [o.id]); this.cancelled.add(o.id); return r },
  async addLiquidity(dollars) { const a = raw(dollars, 6); await this.allow(this.c.usdc, this.c.book.address, a); return this.send(this.c.book, "placeLiquidityOrder", [a, true]) },
  async removeLiquidity(tokens) { await this.allow(this.c.lp, this.c.book.address, tokens); return this.send(this.c.book, "placeLiquidityOrder", [tokens, false]) },
}
const NONE = { tpPrice: 0, slPrice: 0, tpslDeadline: 0 }

// ------------------------------------------------------------------ what went wrong, in words
const ORDER_WAITS = { OLD: "Waiting for the next price", LMT: "Waiting for your limit", BKR: "Waiting to be filled" }
const MESSAGES = {
  "A>S": "The position is now smaller than this order.", "C<W": "There isn't that much margin.", TMO: "This position has too many exit orders.", "bond price not tradable": "The bond's price is too old to trade on.",
  FEE: "Not enough margin for this order.", "!IM": "Not enough margin for this size at the current price.", "!MM": "This would leave too little margin.", "M=0": "The margin has run out. The position will be liquidated.",
  CAP: "The pool can't back this much more protection on this company.", MAX: "This market is at its size limit.", HLT: "Trading in this market is halted.", SET: "Waiting for a settled market to be paid out.",
  STL: "The price is too old to trade on.", FED: "The price feed says not to trade.", OLD: "Waiting for the next price.", LIQ: "The pool doesn't have enough cash.",
  CLD: "Orders can be cancelled five minutes after they are placed.", POP: "Trading is paused.", LOP: "Deposits and withdrawals are paused.", LOT: "The size must be a multiple of $1.",
  "faucet: wait an hour": "You can get test USDC once an hour.", "below minimum": "The minimum is $10.", "can't cancel yet": "This order can be cancelled an hour after it was placed, if no price has arrived.",
  "ERC20: transfer amount exceeds balance": "You don't have enough for this.", "ERC20: insufficient allowance": "The approved amount is too small.",
}
function code(e) {
  const seen = []
  for (let x = e; x && seen.length < 30; x = x.error || x.data?.originalError) seen.push(x.reason, x.message, x.body, x.data?.message)
  const m = seen.filter(Boolean).join(" ").match(/reverted with reason string ['"\\]+([^'"\\]+)['"\\]|execution reverted:? ?([^"\\]+?)(?=["\\(]|$)/)
  return m ? (m[1] || m[2]).trim() : ""
}
function explain(e) {
  if (e?.code === 4001 || e?.code === "ACTION_REJECTED") return "You declined the request in your wallet."
  const c = code(e)
  if (MESSAGES[c]) return MESSAGES[c]
  if (/insufficient funds/i.test(e?.message || "")) return `Your wallet needs a little AVAX for network fees.`
  if (c) return `The contract refused this (${c}).`
  if (/network|timeout|fetch/i.test(e?.message || "")) return "Can't reach the network. Try again."
  return (e?.message || "Something went wrong.").slice(0, 160)
}
