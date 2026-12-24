// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.10;

import "../core/Types.sol";

/// @dev What the order book needs from the pool. `placedAt` is when the order was placed.
interface ILiquidityPool {
    function getAssetAddress(uint8 assetId) external view returns (address);

    function getSubAccount(bytes32 subAccountId) external view returns (SubAccount memory);

    function depositCollateral(bytes32 subAccountId, uint256 rawAmount) external;

    function withdrawCollateral(bytes32 subAccountId, uint256 rawAmount, uint32 placedAt) external;

    function withdrawAllCollateral(bytes32 subAccountId) external;

    function openPosition(bytes32 subAccountId, uint96 amount, uint32 placedAt) external returns (uint96 price);

    function closePosition(bytes32 subAccountId, uint96 amount, uint32 placedAt) external returns (uint96 price);

    function liquidate(bytes32 subAccountId) external returns (uint96 price);

    function addLiquidity(address trader, uint256 rawAmount, uint32 placedAt) external returns (uint96 lpAmount);

    function removeLiquidity(address trader, uint96 lpAmount, uint32 placedAt) external returns (uint256 rawAmount);
}
