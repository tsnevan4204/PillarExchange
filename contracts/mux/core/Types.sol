// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.10;

struct LiquidityPoolStorage {
    address orderBook;
    address lpToken;
    address vault; // receives trading fees
    address maintainer; // may halt a market. only the owner may settle one
    uint32 liquidityFeeRate; // 1e5. stays in the pool, for the remaining LPs
    uint32 exposureLimit; // 1e5. most of the pool's value that one issuer's default may cost
    uint32 sequence; // changes whenever the pool changes
    Asset[] assets; // [0] is the collateral (USDC), the rest are credit markets
    mapping(bytes32 => SubAccount) accounts;
    bytes32[50] _gap;
}

enum MarketState {
    None, // not a market (the collateral), or not configured yet
    Open,
    Halted, // a credit event is being checked: nothing moves
    Settled // the credit event is final: positions pay out at settlementPrice
}

struct Asset {
    bytes32 symbol;
    // slot
    address tokenAddress; // collateral only
    uint8 id;
    uint8 decimals; // of the erc20
    MarketState state;
    uint32 positionFeeRate; // 1e5
    uint32 liquidationFeeRate; // 1e5
    // slot
    address markFeed; // price of protection per 100 of notional. 8 decimals
    uint32 maxPriceAge; // seconds
    uint32 skewRate; // 1e5 per year. added to the premium when longs reach maxLongPositionSize with no shorts
    // slot
    address spreadFeed; // 5-year spread in basis points. 8 decimals
    uint32 lastPremiumTime;
    // slot. longs buy protection, shorts sell it
    uint32 longInitialMarginRate; // 1e5
    uint32 longMaintenanceMarginRate; // 1e5
    uint32 shortInitialMarginRate; // 1e5
    uint32 shortMaintenanceMarginRate; // 1e5
    uint96 jumpPrice; // 1e18. where the mark is assumed to land in a default. 160 = 40% recovery
    uint32 shortPremiumShare; // 1e5. shorts receive this part of the premium, the pool the rest
    // slot
    uint96 settlementPrice; // 1e18
    uint128 premiumIndex; // 1e18. USD of premium per unit since the market opened, as paid by longs
    // slot
    uint128 shortPremiumIndex; // 1e18. the same, as received by shorts
    // slot. LP cash and fees, collateral only
    uint96 spotLiquidity; // 1e18
    uint96 collectedFee; // 1e18. not part of spotLiquidity
    // slot. sizes are in units of 100 USD of protection
    uint96 maxLongPositionSize; // 1e18
    uint96 totalLongPosition; // 1e18
    // slot
    uint96 maxShortPositionSize; // 1e18
    uint96 totalShortPosition; // 1e18
    // exact sums over open positions, so that the LP token can be priced onchain
    uint256 longEntryValue; // Σ size * entryPrice. 1e36
    uint256 shortEntryValue; // 1e36
    uint256 longPremiumPaid; // Σ size * entryPremium. 1e36
    uint256 shortPremiumPaid; // 1e36
}

struct SubAccount {
    // slot
    uint96 collateral; // 1e18
    uint96 size; // 1e18
    uint32 lastIncreasedTime;
    // slot
    uint96 entryPrice; // 1e18
    uint128 entryPremium; // the index of its side, up to which this position has settled
}

struct MarketStatus {
    MarketState state;
    uint96 price; // mark, or the settlement price once settled
    uint256 priceTime;
    uint8 feedStatus;
    uint256 spreadBps; // 8 decimals
    uint256 premiumRate; // 1e18 per year, paid by longs
    uint256 shortPremiumRate; // 1e18 per year, received by shorts
    uint256 worstLoss; // 1e18 USD the pool could lose if the issuer defaulted now
    uint256 worstLossLimit; // 1e18 USD
}

struct PositionStatus {
    uint96 collateral;
    uint96 size;
    uint96 entryPrice;
    uint96 price;
    int256 pnl; // 1e18 USD
    int256 premium; // 1e18 USD. negative = owed by the position
    int256 equity; // collateral + pnl + premium
    uint256 maintenanceMargin;
    bool liquidatable;
}

struct MarketParams {
    address markFeed;
    address spreadFeed;
    uint32 maxPriceAge; // seconds
    uint32 skewRate; // 1e5
    uint32 longInitialMarginRate; // 1e5
    uint32 longMaintenanceMarginRate; // 1e5
    uint32 shortInitialMarginRate; // 1e5
    uint32 shortMaintenanceMarginRate; // 1e5
    uint32 shortPremiumShare; // 1e5
    uint32 positionFeeRate; // 1e5
    uint32 liquidationFeeRate; // 1e5
    uint96 jumpPrice; // 1e18
    uint96 maxLongPositionSize; // 1e18
    uint96 maxShortPositionSize; // 1e18
}
