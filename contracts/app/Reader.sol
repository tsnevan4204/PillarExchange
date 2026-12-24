// SPDX-License-Identifier: MIT
pragma solidity 0.8.10;

import "../feeds/IPillarFeed.sol";

/// @notice Read-only helper: lets the app and keepers fetch many values in one call, all from the same block.
contract Reader {
    struct Call {
        address target;
        bytes data;
    }

    struct Result {
        bool ok;
        bytes data;
    }

    function read(Call[] calldata calls) external view returns (uint256 blockNumber, uint256 time, Result[] memory r) {
        blockNumber = block.number;
        time = block.timestamp;
        r = new Result[](calls.length);
        for (uint256 i = 0; i < calls.length; i++) {
            (r[i].ok, r[i].data) = calls[i].target.staticcall(calls[i].data);
        }
    }

    /// @notice The last `max` prints of a feed, oldest first.
    function history(IPillarFeed feed, uint256 max) external view returns (int256[] memory answers, uint256[] memory times) {
        uint256 last = feed.latestRound();
        uint256 n = last < max ? last : max;
        answers = new int256[](n);
        times = new uint256[](n);
        for (uint256 i = 0; i < n; i++) {
            answers[i] = feed.getAnswer(last - n + 1 + i);
            times[i] = feed.getTimestamp(last - n + 1 + i);
        }
    }
}
