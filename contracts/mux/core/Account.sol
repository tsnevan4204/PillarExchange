// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.10;

import "./Market.sol";

contract Account is Market {
    using LibMath for uint256;
    using LibSubAccount for bytes32;
    using LibAsset for Asset;

    function _load(
        bytes32 subAccountId
    )
        internal
        view
        returns (LibSubAccount.DecodedSubAccountId memory decoded, Asset storage market, SubAccount storage subAccount)
    {
        decoded = subAccountId.decodeSubAccountId();
        require(decoded.account != address(0), "T=0"); // Trader address is zero
        require(decoded.collateralId == 0, "LST"); // only USDC is collateral
        market = _market(decoded.assetId);
        subAccount = _storage.accounts[subAccountId];
    }

    function depositCollateral(
        bytes32 subAccountId,
        uint256 rawAmount // NOTE: OrderBook SHOULD transfer rawAmount collateral to LiquidityPool
    ) external onlyOrderBook {
        (LibSubAccount.DecodedSubAccountId memory decoded, , SubAccount storage subAccount) = _load(subAccountId);
        require(rawAmount != 0, "A=0"); // Amount Is Zero
        uint96 wadAmount = _usdc().toWad(rawAmount);
        subAccount.collateral += wadAmount;
        emit DepositCollateral(subAccountId, decoded.account, wadAmount);
        _updateSequence();
    }

    function withdrawCollateral(bytes32 subAccountId, uint256 rawAmount, uint32 placedAt) external onlyOrderBook {
        require(rawAmount != 0, "A=0"); // Amount Is Zero
        (
            LibSubAccount.DecodedSubAccountId memory decoded,
            Asset storage market,
            SubAccount storage subAccount
        ) = _load(subAccountId);
        uint96 price;
        if (subAccount.size > 0) {
            price = _freshPrice(market, placedAt, false);
            _accruePremium(market);
            _untrack(market, subAccount, decoded.isLong);
            (, uint96 unpaid) = _settlePremium(market, subAccount, decoded.isLong);
            require(unpaid == 0, "FEE"); // remaining collateral can not pay the premium
            _track(market, subAccount, decoded.isLong);
        }
        uint96 wadAmount = _usdc().toWad(rawAmount);
        require(subAccount.collateral >= wadAmount, "C<W"); // Collateral is less than the amount requested for Withdrawal
        subAccount.collateral -= wadAmount;
        if (subAccount.size > 0) {
            require(_isSafe(subAccount, decoded.isLong, price, _initialMarginRate(market, decoded.isLong), 0), "!IM");
        }
        _usdc().transferOut(decoded.account, rawAmount);
        emit WithdrawCollateral(subAccountId, decoded.account, wadAmount);
        _updateSequence();
    }

    function withdrawAllCollateral(bytes32 subAccountId) external onlyOrderBook {
        (LibSubAccount.DecodedSubAccountId memory decoded, , SubAccount storage subAccount) = _load(subAccountId);
        require(subAccount.size == 0, "S>0"); // position Size should be Zero
        require(subAccount.collateral > 0, "C=0"); // Collateral Is Zero
        _withdrawAll(subAccountId, decoded.account, subAccount);
        _updateSequence();
    }

    function _withdrawAll(bytes32 subAccountId, address account, SubAccount storage subAccount) internal {
        uint96 wadAmount = subAccount.collateral;
        if (wadAmount == 0) return;
        subAccount.collateral = 0;
        _usdc().transferOut(account, _usdc().toRaw(wadAmount));
        emit WithdrawCollateral(subAccountId, account, wadAmount);
    }

    // ------------------------------------------------------------------ totals
    /// @dev Take a position out of the market's running sums before changing it...
    function _untrack(Asset storage market, SubAccount storage subAccount, bool isLong) internal {
        uint256 size = subAccount.size;
        if (isLong) {
            market.totalLongPosition -= uint96(size);
            market.longEntryValue -= size * subAccount.entryPrice;
            market.longPremiumPaid -= size * subAccount.entryPremium;
        } else {
            market.totalShortPosition -= uint96(size);
            market.shortEntryValue -= size * subAccount.entryPrice;
            market.shortPremiumPaid -= size * subAccount.entryPremium;
        }
    }

    /// @dev ...and put it back afterwards. The sums stay exact.
    function _track(Asset storage market, SubAccount storage subAccount, bool isLong) internal {
        uint256 size = subAccount.size;
        if (isLong) {
            market.totalLongPosition += uint96(size);
            market.longEntryValue += size * subAccount.entryPrice;
            market.longPremiumPaid += size * subAccount.entryPremium;
        } else {
            market.totalShortPosition += uint96(size);
            market.shortEntryValue += size * subAccount.entryPrice;
            market.shortPremiumPaid += size * subAccount.entryPremium;
        }
    }

    // ------------------------------------------------------------------ premium
    /// @dev Move the premium due since the last settlement between the position's collateral and the pool.
    /// @return premium positive = received by the position
    /// @return unpaid what a long's collateral could not cover
    function _settlePremium(
        Asset storage market,
        SubAccount storage subAccount,
        bool isLong
    ) internal returns (int256 premium, uint96 unpaid) {
        uint128 index = isLong ? market.premiumIndex : market.shortPremiumIndex;
        uint96 due = uint256(index - subAccount.entryPremium).wmul(subAccount.size).safeUint96();
        subAccount.entryPremium = index;
        Asset storage usdc = _usdc();
        if (isLong) {
            uint96 paid = LibMath.min(due, subAccount.collateral);
            unpaid = due - paid;
            subAccount.collateral -= paid;
            usdc.spotLiquidity += paid;
            premium = -int256(uint256(paid));
        } else {
            require(usdc.spotLiquidity >= due, "LIQ"); // insufficient LIQuidity
            usdc.spotLiquidity -= due;
            subAccount.collateral += due;
            premium = int256(uint256(due));
        }
    }

    // ------------------------------------------------------------------ margin
    function _initialMarginRate(Asset storage market, bool isLong) internal view returns (uint32) {
        return isLong ? market.longInitialMarginRate : market.shortInitialMarginRate;
    }

    function _maintenanceMarginRate(Asset storage market, bool isLong) internal view returns (uint32) {
        return isLong ? market.longMaintenanceMarginRate : market.shortMaintenanceMarginRate;
    }

    function _positionPnlUsd(
        SubAccount storage subAccount,
        bool isLong,
        uint96 amount,
        uint96 price
    ) internal view returns (bool hasProfit, uint96 pnlUsd) {
        hasProfit = isLong ? price > subAccount.entryPrice : price < subAccount.entryPrice;
        uint96 delta = price >= subAccount.entryPrice ? price - subAccount.entryPrice : subAccount.entryPrice - price;
        pnlUsd = uint256(delta).wmul(amount).safeUint96();
    }

    function _isSafe(
        SubAccount storage subAccount,
        bool isLong,
        uint96 price,
        uint32 marginRate,
        uint96 owed // premium not yet taken from the collateral
    ) internal view returns (bool) {
        uint256 threshold = (uint256(subAccount.size) * uint256(price) * uint256(marginRate)) / 1e18 / 1e5 + owed;
        (bool hasProfit, uint96 pnlUsd) = _positionPnlUsd(subAccount, isLong, subAccount.size, price);
        // break down "collateral +/- pnl >= threshold >= 0"
        return
            hasProfit
                ? uint256(subAccount.collateral) + pnlUsd >= threshold
                : uint256(subAccount.collateral) >= threshold + pnlUsd;
    }

    function _feeUsd(uint96 amount, uint96 price, uint32 rate) internal pure returns (uint96) {
        return ((uint256(price) * uint256(rate) * uint256(amount)) / 1e5 / 1e18).safeUint96();
    }
}
