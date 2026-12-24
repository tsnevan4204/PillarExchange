// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.10;

import "./Trade.sol";
import "./Getter.sol";
import "./Liquidity.sol";
import "./Admin.sol";

/// @notice Holds trader collateral and LP money, and is the other side of every credit-protection position.
///         Fork of MUX's LiquidityPool. Without rebalancing, debt tokens, borrowing and native-token wrapping it fits in
///         one contract, so MUX's two-hop proxy is gone.
contract LiquidityPool is Trade, Getter, Liquidity, Admin {
    function initialize(address lpToken, address orderBook, address vault) external initializer {
        __SafeOwnable_init();
        _storage.lpToken = lpToken;
        _storage.orderBook = orderBook;
        _storage.vault = vault;
        _storage.maintainer = owner();
    }
}
