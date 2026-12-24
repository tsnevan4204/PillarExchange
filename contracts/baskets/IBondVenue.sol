// SPDX-License-Identifier: MIT
pragma solidity 0.8.10;

/// @notice Where the vault buys and sells bonds. The mock below stands in for a broker or a MarketAxess/Tradeweb router.
interface IBondVenue {
    /// @return price USD per bond token (100 face), 8 decimals
    /// @return updatedAt when that price was observed
    /// @return tradable false when the price is halted or too old
    function quote(address bond) external view returns (uint256 price, uint256 updatedAt, bool tradable);

    /// @notice Take `usdcIn` from the caller and give it bond tokens.
    function buy(address bond, uint256 usdcIn) external returns (uint256 units);

    /// @notice Take `units` bond tokens from the caller and give it USDC.
    function sell(address bond, uint256 units) external returns (uint256 usdcOut);
}
