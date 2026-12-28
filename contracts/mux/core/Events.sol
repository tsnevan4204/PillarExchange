// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.10;

import "./Types.sol";

contract Events {
    event UpdateSequence(uint32 sequence);

    struct TradeArgs {
        bytes32 subAccountId;
        bool isLong;
        uint96 amount;
        uint96 assetPrice;
        uint96 entryPrice; // open: after the trade. otherwise: of the closed position
        int256 pnlUsd; // excluding premium and fees. what was really paid if the collateral ran out
        int256 premiumUsd; // positive = received
        uint96 feeUsd;
        uint96 remainPosition;
        uint96 remainCollateral;
    }
    event OpenPosition(address indexed trader, uint8 indexed assetId, TradeArgs args);
    event ClosePosition(address indexed trader, uint8 indexed assetId, TradeArgs args);
    event Liquidate(address indexed trader, uint8 indexed assetId, TradeArgs args);
    event SettlePosition(address indexed trader, uint8 indexed assetId, TradeArgs args);
    event DepositCollateral(bytes32 indexed subAccountId, address indexed trader, uint96 wadAmount);
    event WithdrawCollateral(bytes32 indexed subAccountId, address indexed trader, uint96 wadAmount);

    event AddLiquidity(address indexed trader, uint96 wadAmount, uint96 lpPrice, uint96 lpAmount);
    event RemoveLiquidity(address indexed trader, uint96 wadAmount, uint96 lpPrice, uint96 lpAmount);
    event AddFunds(uint96 wadAmount);
    event UpdatePremium(uint8 indexed assetId, uint256 rate, uint128 premiumIndex, uint128 shortPremiumIndex);
    event WithdrawCollectedFee(uint96 collectedFee);

    event AddAsset(uint8 indexed assetId, bytes32 symbol, address tokenAddress);
    event SetMarket(uint8 indexed assetId, MarketParams params);
    event SetNumbers(uint32 liquidityFeeRate, uint32 exposureLimit);
    event SetMaintainer(address indexed newMaintainer);
    event MarketStateChanged(uint8 indexed assetId, MarketState state, uint96 settlementPrice);
}
