// SPDX-License-Identifier: MIT
// Adapted from BackedOracle, Copyright (c) 2021-2022 Backed Finance AG (MIT, see licenses/Backed-MIT.txt).
// Differences: writes only through the registry; a large move is refused instead of silently clamped; each round also
// stores a status and an input count; limits are set per feed.
pragma solidity 0.8.10;

import "./IPillarFeed.sol";

contract PillarFeed is IPillarFeed {
    struct RoundData {
        int192 answer;
        uint32 timestamp;
        FeedStatus status;
        uint16 inputs;
    }

    uint256 public constant override version = 1;
    uint8 public constant override decimals = 8;

    address public immutable registry;
    string public override description;
    uint32 public maxMoveBps; // largest relative move accepted without a second key
    uint32 public minInterval; // seconds between rounds

    mapping(uint256 => RoundData) private _rounds;
    uint80 private _latest;

    error OnlyRegistry();
    error NoData();
    error BadAnswer();
    error BadTimestamp();
    error TooSoon();
    error LargeMove(int256 from, int256 to);

    modifier onlyRegistry() {
        if (msg.sender != registry) revert OnlyRegistry();
        _;
    }

    constructor(string memory description_, uint32 maxMoveBps_, uint32 minInterval_) {
        registry = msg.sender;
        description = description_;
        maxMoveBps = maxMoveBps_;
        minInterval = minInterval_;
    }

    function setLimits(uint32 maxMoveBps_, uint32 minInterval_) external onlyRegistry {
        maxMoveBps = maxMoveBps_;
        minInterval = minInterval_;
    }

    /// @param confirmed true when a second key has approved a move above maxMoveBps
    function post(FeedUpdate calldata u, uint32 timestamp, bool confirmed, address by) external onlyRegistry {
        if (u.answer <= 0) revert BadAnswer();
        RoundData memory last = _rounds[_latest];
        if (timestamp > block.timestamp || timestamp <= last.timestamp) revert BadTimestamp();
        if (_latest != 0 && timestamp - last.timestamp < minInterval) revert TooSoon();
        if (_latest != 0 && !confirmed) {
            int256 move = int256(u.answer) - last.answer;
            if (move < 0) move = -move;
            if (move * 10000 > int256(last.answer) * int256(uint256(maxMoveBps))) revert LargeMove(last.answer, u.answer);
        }
        uint80 round = ++_latest;
        _rounds[round] = RoundData(u.answer, timestamp, u.status, u.inputs);
        emit AnswerUpdated(u.answer, round, timestamp);
        emit NewRound(round, by, timestamp);
    }

    function _round(uint256 id) private view returns (RoundData memory r) {
        if (id == 0 || id > _latest) revert NoData();
        r = _rounds[id];
    }

    function latestAnswer() external view override returns (int256) {
        return _round(_latest).answer;
    }

    function latestTimestamp() external view override returns (uint256) {
        return _round(_latest).timestamp;
    }

    function latestRound() external view override returns (uint256) {
        return _latest;
    }

    function getAnswer(uint256 roundId) external view override returns (int256) {
        return _round(roundId).answer;
    }

    function getTimestamp(uint256 roundId) external view override returns (uint256) {
        return _round(roundId).timestamp;
    }

    function getRoundData(uint80 id) public view override returns (uint80, int256, uint256, uint256, uint80) {
        RoundData memory r = _round(id);
        return (id, r.answer, r.timestamp, r.timestamp, id);
    }

    function latestRoundData() external view override returns (uint80, int256, uint256, uint256, uint80) {
        return getRoundData(_latest);
    }

    function latestDetail()
        external
        view
        override
        returns (int256 answer, uint256 updatedAt, FeedStatus status, uint256 inputs, uint256 round)
    {
        RoundData memory r = _round(_latest);
        return (r.answer, r.timestamp, r.status, r.inputs, _latest);
    }
}
