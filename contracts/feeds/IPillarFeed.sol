// SPDX-License-Identifier: MIT
pragma solidity 0.8.10;

enum FeedStatus {
    OK, // at least one of the issuer's bonds traded
    STALE, // nothing traded; the value is carried or modelled
    HALTED // do not trade on this value
}

struct FeedUpdate {
    bytes32 id; // keccak256 of the series name, e.g. "CDS.AAPL.5Y.MARK"
    int192 answer; // 8 decimals
    FeedStatus status;
    uint16 inputs; // number of bonds that traded
}

/// @dev Chainlink's AggregatorV2V3 read methods, plus Pillar's quality fields.
interface IPillarFeed {
    event AnswerUpdated(int256 indexed current, uint256 indexed roundId, uint256 updatedAt);
    event NewRound(uint256 indexed roundId, address indexed startedBy, uint256 startedAt);

    function decimals() external view returns (uint8);

    function description() external view returns (string memory);

    function version() external view returns (uint256);

    function latestAnswer() external view returns (int256);

    function latestTimestamp() external view returns (uint256);

    function latestRound() external view returns (uint256);

    function getAnswer(uint256 roundId) external view returns (int256);

    function getTimestamp(uint256 roundId) external view returns (uint256);

    function getRoundData(uint80 roundId) external view returns (uint80, int256, uint256, uint256, uint80);

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);

    function latestDetail()
        external
        view
        returns (int256 answer, uint256 updatedAt, FeedStatus status, uint256 inputs, uint256 round);
}
