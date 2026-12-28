// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.10;

import "./Account.sol";

contract Trade is Account {
    using LibAsset for Asset;
    using LibMath for uint256;

    /**
     * @notice Open or add to a position. Long buys protection, short sells it.
     *
     * @param  subAccountId     check LibSubAccount.decodeSubAccountId for detail.
     * @param  amount           position size, in units of 100 USD of protection. decimals = 18.
     * @param  placedAt         when the order was placed. only a later price is accepted.
     */
    function openPosition(
        bytes32 subAccountId,
        uint96 amount,
        uint32 placedAt
    ) external onlyOrderBook returns (uint96 price) {
        (
            LibSubAccount.DecodedSubAccountId memory decoded,
            Asset storage market,
            SubAccount storage subAccount
        ) = _load(subAccountId);
        require(amount != 0, "A=0"); // Amount Is Zero
        price = _freshPrice(market, placedAt, true);
        TradeArgs memory args = TradeArgs(subAccountId, decoded.isLong, amount, price, 0, 0, 0, 0, 0, 0);
        uint256 worstBefore = _worstLoss(market, price);
        _accruePremium(market);
        _untrack(market, subAccount, decoded.isLong);
        {
            uint96 unpaid;
            (args.premiumUsd, unpaid) = _settlePremium(market, subAccount, decoded.isLong);
            args.feeUsd = _feeUsd(amount, price, market.positionFeeRate);
            require(unpaid == 0 && subAccount.collateral >= args.feeUsd, "FEE"); // collateral can not pay Fee
            subAccount.collateral -= args.feeUsd;
            _usdc().collectedFee += args.feeUsd;
        }
        // position
        {
            uint96 newSize = subAccount.size + amount;
            subAccount.entryPrice = ((uint256(subAccount.entryPrice) *
                uint256(subAccount.size) +
                uint256(price) *
                uint256(amount)) / newSize).safeUint96();
            subAccount.size = newSize;
            subAccount.lastIncreasedTime = _blockTimestamp();
        }
        _track(market, subAccount, decoded.isLong);
        // post check
        require(
            decoded.isLong
                ? market.totalLongPosition <= market.maxLongPositionSize
                : market.totalShortPosition <= market.maxShortPositionSize,
            "MAX"
        ); // MAXimum position size of the market
        require(_isSafe(subAccount, decoded.isLong, price, _initialMarginRate(market, decoded.isLong), 0), "!IM");
        {
            uint256 worst = _worstLoss(market, price);
            require(worst <= worstBefore || worst <= _worstLossLimit(), "CAP"); // a default would cost the pool too much
        }
        args.entryPrice = subAccount.entryPrice;
        args.remainPosition = subAccount.size;
        args.remainCollateral = subAccount.collateral;
        emit OpenPosition(decoded.account, decoded.assetId, args);
        _updateSequence();
    }

    /**
     * @notice Close some or all of a position. Profit is sent to the trader.
     */
    function closePosition(
        bytes32 subAccountId,
        uint96 amount,
        uint32 placedAt
    ) external onlyOrderBook returns (uint96 price) {
        (
            LibSubAccount.DecodedSubAccountId memory decoded,
            Asset storage market,
            SubAccount storage subAccount
        ) = _load(subAccountId);
        require(amount != 0, "A=0"); // Amount Is Zero
        require(amount <= subAccount.size, "A>S"); // close Amount is Larger than position Size
        price = _freshPrice(market, placedAt, false);
        TradeArgs memory args = TradeArgs(subAccountId, decoded.isLong, amount, price, 0, 0, 0, 0, 0, 0);
        emit ClosePosition(
            decoded.account,
            decoded.assetId,
            _reduce(market, subAccount, decoded.account, args, market.positionFeeRate, true)
        );
        require(
            _isSafe(subAccount, decoded.isLong, price, _maintenanceMarginRate(market, decoded.isLong), 0),
            "!MM"
        );
        _updateSequence();
    }

    function liquidate(bytes32 subAccountId) external onlyOrderBook returns (uint96 price) {
        (
            LibSubAccount.DecodedSubAccountId memory decoded,
            Asset storage market,
            SubAccount storage subAccount
        ) = _load(subAccountId);
        require(subAccount.size > 0, "S=0"); // position Size Is Zero
        price = _freshPrice(market, 0, false);
        require(_isLiquidatable(market, subAccount, decoded.isLong, price), "MMS"); // Maintenance Margin Safe
        TradeArgs memory args = TradeArgs(subAccountId, decoded.isLong, subAccount.size, price, 0, 0, 0, 0, 0, 0);
        emit Liquidate(
            decoded.account,
            decoded.assetId,
            _reduce(market, subAccount, decoded.account, args, market.liquidationFeeRate, false)
        );
        _updateSequence();
    }

    /**
     * @notice After a credit event: pay a position out at the settlement price and return its collateral. No fee.
     *         Anyone may call this for anyone; the money goes to the position's owner.
     */
    function settlePosition(bytes32 subAccountId) external {
        (
            LibSubAccount.DecodedSubAccountId memory decoded,
            Asset storage market,
            SubAccount storage subAccount
        ) = _load(subAccountId);
        require(market.state == MarketState.Settled, "!ST"); // Not SeTtled
        require(subAccount.size > 0, "S=0"); // position Size Is Zero
        TradeArgs memory args = TradeArgs(subAccountId, decoded.isLong, subAccount.size, market.settlementPrice, 0, 0, 0, 0, 0, 0);
        emit SettlePosition(
            decoded.account,
            decoded.assetId,
            _reduce(market, subAccount, decoded.account, args, 0, false)
        );
        _withdrawAll(subAccountId, decoded.account, subAccount);
        _updateSequence();
    }

    function _isLiquidatable(
        Asset storage market,
        SubAccount storage subAccount,
        bool isLong,
        uint96 price
    ) internal view returns (bool) {
        uint96 due = uint256(_currentPremiumIndex(market, isLong) - subAccount.entryPremium)
            .wmul(subAccount.size)
            .safeUint96();
        uint32 rate = _maintenanceMarginRate(market, isLong);
        if (isLong) return !_isSafe(subAccount, isLong, price, rate, due);
        // a short is owed premium, which counts towards its margin
        uint256 threshold = (uint256(subAccount.size) * uint256(price) * uint256(rate)) / 1e18 / 1e5;
        (bool hasProfit, uint96 pnlUsd) = _positionPnlUsd(subAccount, isLong, subAccount.size, price);
        uint256 funds = uint256(subAccount.collateral) + due + (hasProfit ? pnlUsd : 0);
        return funds < threshold + (hasProfit ? 0 : pnlUsd);
    }

    /// @dev Shared by close, liquidate and settle: settle premium, realize profit or loss on `amount`, take the fee.
    /// @param strict refuse if the collateral can't cover the loss. otherwise the pool absorbs the rest
    function _reduce(
        Asset storage market,
        SubAccount storage subAccount,
        address trader,
        TradeArgs memory args,
        uint32 feeRate,
        bool strict
    ) private returns (TradeArgs memory) {
        Asset storage usdc = _usdc();
        _accruePremium(market);
        _untrack(market, subAccount, args.isLong);
        uint96 unpaid;
        (args.premiumUsd, unpaid) = _settlePremium(market, subAccount, args.isLong);
        args.entryPrice = subAccount.entryPrice;
        uint96 fee = _feeUsd(args.amount, args.assetPrice, feeRate);
        uint96 payout;
        (bool hasProfit, uint96 pnlUsd) = _positionPnlUsd(subAccount, args.isLong, args.amount, args.assetPrice);
        if (hasProfit) {
            args.pnlUsd = int256(uint256(pnlUsd));
            // premium the collateral couldn't pay comes out of the profit, then the fee
            unpaid = LibMath.min(unpaid, pnlUsd);
            args.premiumUsd -= int256(uint256(unpaid));
            payout = pnlUsd - unpaid;
            args.feeUsd = LibMath.min(fee, payout);
            require(usdc.spotLiquidity >= payout, "LIQ"); // insufficient LIQuidity
            usdc.spotLiquidity -= payout;
            payout -= args.feeUsd;
        } else {
            if (subAccount.collateral < pnlUsd) {
                require(!strict, "M=0"); // Margin balance Is Zero. the account is bankrupt
                pnlUsd = subAccount.collateral;
            }
            args.pnlUsd = -int256(uint256(pnlUsd));
            subAccount.collateral -= pnlUsd;
            usdc.spotLiquidity += pnlUsd;
        }
        // ignore fees if can not afford
        fee = LibMath.min(fee - args.feeUsd, subAccount.collateral);
        subAccount.collateral -= fee;
        args.feeUsd += fee;
        usdc.collectedFee += args.feeUsd;

        subAccount.size -= args.amount;
        if (subAccount.size == 0) {
            subAccount.entryPrice = 0;
            subAccount.entryPremium = 0;
            subAccount.lastIncreasedTime = 0;
        }
        _track(market, subAccount, args.isLong);
        args.remainPosition = subAccount.size;
        args.remainCollateral = subAccount.collateral;
        usdc.transferOut(trader, usdc.toRaw(payout));
        return args;
    }
}
