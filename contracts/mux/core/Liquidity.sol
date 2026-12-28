// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.10;

import "@openzeppelin/contracts-upgradeable/token/ERC20/utils/SafeERC20Upgradeable.sol";

import "./Market.sol";

contract Liquidity is Market {
    uint96 internal constant LOCKED_LP = 1e18;
    address internal constant LOCKED_LP_HOLDER = 0x000000000000000000000000000000000000dEaD;

    using LibAsset for Asset;
    using LibMath for uint256;
    using SafeERC20Upgradeable for IERC20Upgradeable;

    /// @dev LP money may only move at a fair price: every market with open positions needs a price newer than the order,
    ///      and none may be in the middle of a credit event.
    function _checkMarkets(uint32 placedAt) private {
        for (uint256 i = 1; i < _storage.assets.length; i++) {
            Asset storage market = _storage.assets[i];
            require(market.state != MarketState.Halted, "HLT"); // a market is HaLTed
            if (market.totalLongPosition == 0 && market.totalShortPosition == 0) continue;
            require(market.state != MarketState.Settled, "SET"); // SETtled positions must be paid out first
            _freshPrice(market, placedAt, false);
            _accruePremium(market);
        }
    }

    /**
     * @dev   Add liquidity.
     *
     * @param trader    liquidity provider address.
     * @param rawAmount USDC amount. decimals = erc20.decimals.
     * @param placedAt  when the order was placed. only later prices are accepted.
     */
    function addLiquidity(
        address trader,
        uint256 rawAmount, // NOTE: OrderBook SHOULD transfer rawAmount collateral to LiquidityPool
        uint32 placedAt
    ) external onlyOrderBook returns (uint96 lpAmount) {
        require(trader != address(0), "T=0"); // Trader address is zero
        require(rawAmount != 0, "A=0"); // Amount Is Zero
        _checkMarkets(placedAt);
        uint96 price = _lpPrice();
        require(price != 0, "P=0"); // Price Is Zero
        Asset storage usdc = _usdc();
        uint96 wadAmount = usdc.toWad(rawAmount);
        usdc.spotLiquidity += wadAmount;
        uint96 net = wadAmount - uint256(wadAmount).rmul(_storage.liquidityFeeRate).safeUint96();
        lpAmount = uint256(net).wdiv(price).safeUint96();
        if (_lpSupply() == 0) {
            // One token stays in circulation for good. Otherwise the only LP could send nearly all of theirs to the pool,
            // which would push the price of the rest beyond what the pool can store and block every deposit.
            require(lpAmount > LOCKED_LP, "MIN"); // below the MINimum first deposit
            lpAmount -= LOCKED_LP;
            IERC20Upgradeable(_storage.lpToken).safeTransfer(LOCKED_LP_HOLDER, LOCKED_LP);
        }
        IERC20Upgradeable(_storage.lpToken).safeTransfer(trader, lpAmount);
        emit AddLiquidity(trader, wadAmount, price, lpAmount);
        _updateSequence();
    }

    /**
     * @dev   Remove liquidity. Refused if it would leave the pool too small for the protection it has sold.
     */
    function removeLiquidity(
        address trader,
        uint96 lpAmount, // NOTE: OrderBook SHOULD transfer lpAmount to LiquidityPool afterwards
        uint32 placedAt
    ) external onlyOrderBook returns (uint256 rawAmount) {
        require(trader != address(0), "T=0"); // Trader address is zero
        require(lpAmount != 0, "A=0"); // Amount Is Zero
        _checkMarkets(placedAt);
        uint96 price = _lpPrice();
        uint256 gross = uint256(lpAmount).wmul(price);
        uint96 wadAmount = (gross - gross.rmul(_storage.liquidityFeeRate)).safeUint96();
        Asset storage usdc = _usdc();
        require(wadAmount <= usdc.spotLiquidity, "LIQ"); // insufficient LIQuidity
        usdc.spotLiquidity -= wadAmount;
        uint256 limit = _worstLossLimit();
        for (uint256 i = 1; i < _storage.assets.length; i++) {
            Asset storage market = _storage.assets[i];
            if (market.totalLongPosition == 0 && market.totalShortPosition == 0) continue;
            require(_worstLoss(market, _valuationPrice(market)) <= limit, "CAP"); // pool would be too small
        }
        rawAmount = usdc.toRaw(wadAmount);
        usdc.transferOut(trader, rawAmount);
        emit RemoveLiquidity(trader, wadAmount, price, lpAmount);
        _updateSequence();
    }

    /// @notice Give money to the pool, for no LP tokens. Works during a default, when deposits are blocked: if the losses are
    ///         larger than the pool, this is the only way to pay everyone and unlock it.
    function addFunds(uint256 rawAmount) external onlyOwner {
        Asset storage usdc = _usdc();
        IERC20Upgradeable(usdc.tokenAddress).safeTransferFrom(msg.sender, address(this), rawAmount);
        uint96 wadAmount = usdc.toWad(rawAmount);
        usdc.spotLiquidity += wadAmount;
        emit AddFunds(wadAmount);
        _updateSequence();
    }

    function withdrawCollectedFee() external {
        require(_storage.vault != address(0), "VLT"); // bad VauLT
        Asset storage usdc = _usdc();
        uint96 fee = usdc.collectedFee;
        usdc.collectedFee = 0;
        usdc.transferOut(_storage.vault, usdc.toRaw(fee));
        emit WithdrawCollectedFee(fee);
        _updateSequence();
    }
}
