// SPDX-License-Identifier: MIT
pragma solidity 0.8.10;

interface AggregatorV3Interface {
    function decimals() external view returns (uint8);

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
}

/// @dev What a third-party venue would write: it knows only Chainlink's interface, nothing about Pillar.
contract ChainlinkConsumer {
    function read(address feed) external view returns (int256 answer, uint8 decimals, uint256 updatedAt) {
        (, answer, , updatedAt, ) = AggregatorV3Interface(feed).latestRoundData();
        decimals = AggregatorV3Interface(feed).decimals();
    }
}
