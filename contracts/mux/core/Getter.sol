// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.10;

import "./Trade.sol";

contract Getter is Trade {
    using LibMath for uint256;

    function getAssetInfo(uint8 assetId) external view returns (Asset memory) {
        require(assetId < _storage.assets.length, "LST"); // the asset is not LiSTed
        return _storage.assets[assetId];
    }

    function getAssetCount() external view returns (uint256) {
        return _storage.assets.length;
    }

    function getAssetAddress(uint8 assetId) external view returns (address) {
        require(assetId < _storage.assets.length, "LST"); // the asset is not LiSTed
        return _storage.assets[assetId].tokenAddress;
    }

    function getSubAccount(bytes32 subAccountId) external view returns (SubAccount memory) {
        return _storage.accounts[subAccountId];
    }

    /// @notice Cash, value and LP token price of the pool. 1e18.
    function getPool()
        external
        view
        returns (
            uint256 cash,
            uint256 value,
            uint256 lpSupply,
            uint256 lpPrice,
            uint32 liquidityFeeRate,
            uint32 exposureLimit,
            uint32 sequence
        )
    {
        return (
            _usdc().spotLiquidity,
            _poolValue(),
            _lpSupply(),
            _lpPrice(),
            _storage.liquidityFeeRate,
            _storage.exposureLimit,
            _storage.sequence
        );
    }

    function getMarketStatus(uint8 assetId) external view returns (MarketStatus memory s) {
        Asset storage market = _market(assetId);
        s.state = market.state;
        FeedStatus status;
        (, s.priceTime, status, , ) = IPillarFeed(market.markFeed).latestDetail();
        s.feedStatus = uint8(status);
        s.price = _valuationPrice(market);
        s.spreadBps = uint256(IPillarFeed(market.spreadFeed).latestAnswer());
        s.premiumRate = _premiumRate(market);
        s.shortPremiumRate = s.premiumRate.rmul(market.shortPremiumShare);
        s.worstLoss = _worstLoss(market, s.price);
        s.worstLossLimit = _worstLossLimit();
    }

    function getPosition(bytes32 subAccountId) external view returns (PositionStatus memory s) {
        (LibSubAccount.DecodedSubAccountId memory decoded, Asset storage market, SubAccount storage a) = _load(
            subAccountId
        );
        s.collateral = a.collateral;
        s.size = a.size;
        s.entryPrice = a.entryPrice;
        s.price = _valuationPrice(market);
        if (a.size > 0) {
            (bool hasProfit, uint96 pnl) = _positionPnlUsd(a, decoded.isLong, a.size, s.price);
            s.pnl = hasProfit ? int256(uint256(pnl)) : -int256(uint256(pnl));
            s.premium = int256(uint256(_currentPremiumIndex(market, decoded.isLong) - a.entryPremium).wmul(a.size));
            if (decoded.isLong) s.premium = -s.premium;
            s.maintenanceMargin = uint256(a.size).wmul(s.price).rmul(_maintenanceMarginRate(market, decoded.isLong));
            s.liquidatable =
                market.state == MarketState.Open &&
                _isLiquidatable(market, a, decoded.isLong, s.price);
        }
        s.equity = int256(uint256(a.collateral)) + s.pnl + s.premium;
    }
}
