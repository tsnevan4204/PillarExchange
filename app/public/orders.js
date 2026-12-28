// Reads and builds the order book's packed data. Used by the app and the keeper.
// Layouts: contracts/mux/orderbook/Types.sol
(function (root) {
  const word = (x) => BigInt(x), take = (x, shift, bits) => (word(x) >> BigInt(shift)) & ((1n << BigInt(bits)) - 1n)
  const hex = (n, bytes) => "0x" + n.toString(16).padStart(bytes * 2, "0")
  const FLAGS = { OPEN: 0x80, MARKET: 0x40, WITHDRAW: 0x20, TRIGGER: 0x10, TPSL: 0x08 }

  /** account | collateral asset (0) | market | side | zeros */
  const subAccount = (account, market, isLong) =>
    account.toLowerCase() + "00" + market.toString(16).padStart(2, "0") + (isLong ? "01" : "00") + "00".repeat(9)

  const parseSub = (id) => ({ sub: id, owner: hex(take(id, 96, 160), 20), market: Number(take(id, 80, 8)), isLong: take(id, 72, 8) > 0n })

  /** Amounts stay as BigInt: size and price 1e18, collateral and raw in the token's own decimals. */
  function decode([a, b, c]) {
    const type = Number(take(a, 0, 8)), o = { id: Number(take(a, 8, 64)), placedAt: Number(take(b, 64, 32)) }
    if (type === 2) return { ...o, type: "liquidity", owner: hex(take(a, 96, 160), 20), raw: take(b, 160, 96), isAdding: take(b, 144, 8) > 0n }
    const sub = parseSub(hex((word(a) >> 72n) << 72n, 32))
    if (type === 3) return { ...o, ...sub, type: "withdrawal", raw: take(b, 160, 96) }
    const flags = Number(take(b, 144, 8))
    return { ...o, ...sub, type: "position", flags, isOpen: !!(flags & FLAGS.OPEN), isMarket: !!(flags & FLAGS.MARKET), isTrigger: !!(flags & FLAGS.TRIGGER),
      size: take(b, 160, 96), price: take(c, 160, 96), collateral: take(c, 64, 96), expires: Number(take(b, 96, 24)) * 10 }
  }

  const api = { FLAGS, subAccount, parseSub, decode }
  if (typeof module !== "undefined") module.exports = api
  else root.PillarOrders = api
})(this)
