// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.10;

import "../../feeds/IPillarFeed.sol";
import "../core/Types.sol";

/// @dev Linked library, to keep LiquidityPool under the contract size limit.
library LibMarket {
    function configure(Asset storage m, MarketParams calldata p) external {
        require(IPillarFeed(p.markFeed).decimals() == 8 && IPillarFeed(p.spreadFeed).decimals() == 8, "!D8");
        require(IPillarFeed(p.markFeed).latestAnswer() > 0 && IPillarFeed(p.spreadFeed).latestAnswer() > 0, "P=0");
        require(
            p.longMaintenanceMarginRate > 0 &&
                p.longMaintenanceMarginRate < p.longInitialMarginRate &&
                p.shortMaintenanceMarginRate > 0 &&
                p.shortMaintenanceMarginRate < p.shortInitialMarginRate &&
                p.longInitialMarginRate <= 1e5 &&
                p.shortInitialMarginRate <= 1e5,
            "MGN"
        ); // bad MarGiN
        require(p.positionFeeRate <= 1e4 && p.liquidationFeeRate <= 1e4 && p.skewRate <= 1e5, "F>1");
        require(p.shortPremiumShare <= 1e5, "SHR"); // shorts can't receive more than longs pay
        require(p.jumpPrice >= 100e18 && p.jumpPrice <= 200e18, "JMP"); // bad JuMP price
        m.markFeed = p.markFeed;
        m.spreadFeed = p.spreadFeed;
        m.maxPriceAge = p.maxPriceAge;
        m.skewRate = p.skewRate;
        m.longInitialMarginRate = p.longInitialMarginRate;
        m.longMaintenanceMarginRate = p.longMaintenanceMarginRate;
        m.shortInitialMarginRate = p.shortInitialMarginRate;
        m.shortMaintenanceMarginRate = p.shortMaintenanceMarginRate;
        m.shortPremiumShare = p.shortPremiumShare;
        m.positionFeeRate = p.positionFeeRate;
        m.liquidationFeeRate = p.liquidationFeeRate;
        m.jumpPrice = p.jumpPrice;
        m.maxLongPositionSize = p.maxLongPositionSize;
        m.maxShortPositionSize = p.maxShortPositionSize;
    }
}
