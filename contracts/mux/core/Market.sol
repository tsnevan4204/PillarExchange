// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.10;

import "../../feeds/IPillarFeed.sol";
import "../libraries/LibMath.sol";
import "./Storage.sol";

/// @dev Prices, premium and the pool's value. New for Pillar: replaces MUX's broker-supplied prices, funding rates and LP
///      token price with values anyone can recompute onchain.
contract Market is Storage {
    using LibMath for uint256;

    uint256 internal constant YEAR = 360 days; // credit premium is quoted actual/360
    uint256 internal constant NOTIONAL = 100; // USD of protection in one unit
    uint128 internal constant PRE_MINED_TOKEN_TOTAL_SUPPLY = uint128(10 ** 36); // see MlpToken

    // ------------------------------------------------------------------ prices
    /// @dev The mark, exactly as published. Only prices observed after `placedAt` count, so an order can't be filled at
    ///      a price its owner already knew.
    function _freshPrice(Asset storage market, uint32 placedAt, bool isOpening) internal view returns (uint96) {
        require(market.state == MarketState.Open, "HLT"); // market is HaLTed or settled
        (int256 answer, uint256 updatedAt, FeedStatus status, , ) = IPillarFeed(market.markFeed).latestDetail();
        require(answer > 0, "P=0"); // Price Is Zero
        require(updatedAt > placedAt, "OLD"); // price is from before the order
        require(updatedAt + market.maxPriceAge >= _blockTimestamp(), "STL"); // price is STaLe
        require(status == FeedStatus.OK || (status == FeedStatus.STALE && !isOpening), "FED"); // FeeD says don't trade
        return (uint256(answer) * 1e10).safeUint96();
    }

    /// @dev The best price there is, for valuation. Not for trading.
    function _valuationPrice(Asset storage market) internal view returns (uint96) {
        if (market.state == MarketState.Settled) return market.settlementPrice;
        int256 answer = IPillarFeed(market.markFeed).latestAnswer();
        require(answer > 0, "P=0"); // Price Is Zero
        return (uint256(answer) * 1e10).safeUint96();
    }

    // ------------------------------------------------------------------ premium
    /// @dev Yearly premium, 1e18: the issuer's spread, plus a charge (or discount) when longs and shorts are unbalanced.
    ///      Longs pay it. Shorts receive `shortPremiumShare` of it and the pool the rest, because in a default a short loses
    ///      only its margin and the pool pays what is left.
    function _premiumRate(Asset storage market) internal view returns (uint256) {
        if (market.state != MarketState.Open) return 0;
        int256 spread = IPillarFeed(market.spreadFeed).latestAnswer();
        int256 rate = spread * 1e6; // bps with 8 decimals => 1e18
        if (market.maxLongPositionSize > 0) {
            int256 skew = int256(uint256(market.totalLongPosition)) - int256(uint256(market.totalShortPosition));
            rate += (skew * int256(uint256(market.skewRate)) * 1e13) / int256(uint256(market.maxLongPositionSize));
        }
        return rate > 0 ? uint256(rate) : 0;
    }

    /// @dev Each side has its own index, so changing the share never changes premium already earned.
    function _currentPremiumIndex(Asset storage market, bool isLong) internal view returns (uint128) {
        uint256 index = isLong ? market.premiumIndex : market.shortPremiumIndex;
        uint256 elapsed = _blockTimestamp() - market.lastPremiumTime;
        if (elapsed > 0 && market.state == MarketState.Open) {
            uint256 added = (_premiumRate(market) * NOTIONAL * elapsed) / YEAR;
            index += isLong ? added : added.rmul(market.shortPremiumShare);
        }
        return index.safeUint128();
    }

    function _accruePremium(Asset storage market) internal {
        if (market.state != MarketState.Open || market.lastPremiumTime == _blockTimestamp()) return;
        (market.premiumIndex, market.shortPremiumIndex) = (
            _currentPremiumIndex(market, true),
            _currentPremiumIndex(market, false)
        );
        market.lastPremiumTime = _blockTimestamp();
        emit UpdatePremium(market.id, _premiumRate(market), market.premiumIndex, market.shortPremiumIndex);
    }

    /// @notice Bring a market's premium up to date. Anyone may call it; keepers do so with every price.
    function updatePremium(uint8 assetId) external {
        _accruePremium(_market(assetId));
    }

    // ------------------------------------------------------------------ pool
    /// @dev What the pool would gain (+) or lose (-) if every position in the market closed now.
    function _poolPnl(Asset storage market) internal view returns (int256) {
        if (market.totalLongPosition == 0 && market.totalShortPosition == 0) return 0;
        int256 net = int256(uint256(market.totalLongPosition)) - int256(uint256(market.totalShortPosition));
        int256 pricePnl = int256(market.longEntryValue) -
            int256(market.shortEntryValue) -
            net *
            int256(uint256(_valuationPrice(market)));
        int256 premiumDue = int256(uint256(market.totalLongPosition) * _currentPremiumIndex(market, true)) -
            int256(market.longPremiumPaid) -
            int256(uint256(market.totalShortPosition) * _currentPremiumIndex(market, false)) +
            int256(market.shortPremiumPaid);
        return (pricePnl + premiumDue) / 1e18;
    }

    /// @dev Cash plus the pool's side of every open position, 1e18 USD.
    function _poolValue() internal view returns (uint256) {
        int256 value = int256(uint256(_usdc().spotLiquidity));
        for (uint256 i = 1; i < _storage.assets.length; i++) {
            if (_storage.assets[i].state != MarketState.None) value += _poolPnl(_storage.assets[i]);
        }
        return value > 0 ? uint256(value) : 0;
    }

    /// @dev LP tokens are pre-minted to the pool; those it holds are not in circulation.
    function _lpSupply() internal view returns (uint256) {
        return
            PRE_MINED_TOKEN_TOTAL_SUPPLY - IERC20Upgradeable(_storage.lpToken).balanceOf(address(this));
    }

    function _lpPrice() internal view returns (uint96) {
        uint256 supply = _lpSupply();
        if (supply == 0) return 1e18;
        return ((_poolValue() * 1e18) / supply).safeUint96();
    }

    /// @dev What a default could cost the pool, at the assumed jump price. The pool owes longs the whole move. Shorts
    ///      owe it to the pool, but it can only count on their maintenance margin. Taking the larger side, rather than
    ///      netting the two, keeps the bound true even after the other side closes.
    function _worstLoss(Asset storage market, uint256 price) internal view returns (uint256) {
        uint256 gap = market.jumpPrice > price ? market.jumpPrice - price : 0;
        uint256 margin = price.rmul(market.shortMaintenanceMarginRate);
        uint256 shortfall = gap > margin ? gap - margin : 0;
        uint256 long = uint256(market.totalLongPosition).wmul(gap);
        uint256 short = uint256(market.totalShortPosition).wmul(shortfall);
        return long > short ? long : short;
    }

    function _worstLossLimit() internal view returns (uint256) {
        return _poolValue().rmul(_storage.exposureLimit);
    }
}
