// SPDX-License-Identifier: MIT
pragma solidity 0.8.10;

import "@openzeppelin/contracts/access/AccessControl.sol";
import "./PillarFeed.sol";

/// @notice Directory of Pillar feeds, and the only way to write to them. A batch posts every series of a print with one
///         timestamp, so readers never see a spread from one print next to a price from another.
contract PillarFeedRegistry is AccessControl {
    bytes32 public constant PUBLISHER_ROLE = keccak256("PUBLISHER_ROLE");
    bytes32 public constant CONFIRMER_ROLE = keccak256("CONFIRMER_ROLE");
    uint32 public constant MAX_AGE = 5 minutes;

    mapping(bytes32 => PillarFeed) public feeds;
    bytes32[] public ids;
    string public methodology;
    mapping(bytes32 => address) public proposals; // batch hash => who proposed it

    event FeedCreated(bytes32 indexed id, string name, address feed);
    event MethodologyChanged(string methodology);
    event LargeMoveProposed(bytes32 indexed batch, address indexed by, FeedUpdate[] updates);
    event LargeMoveConfirmed(bytes32 indexed batch, address indexed by);
    event LargeMoveRejected(bytes32 indexed batch, address indexed by);

    constructor(address admin, string memory methodology_) {
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        methodology = methodology_;
    }

    function createFeed(
        string calldata name,
        uint32 maxMoveBps,
        uint32 minInterval
    ) external onlyRole(DEFAULT_ADMIN_ROLE) returns (PillarFeed feed) {
        bytes32 id = keccak256(bytes(name));
        require(address(feeds[id]) == address(0), "feed exists");
        feed = new PillarFeed(name, maxMoveBps, minInterval);
        feeds[id] = feed;
        ids.push(id);
        emit FeedCreated(id, name, address(feed));
    }

    function setLimits(bytes32 id, uint32 maxMoveBps, uint32 minInterval) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _feed(id).setLimits(maxMoveBps, minInterval);
    }

    function setMethodology(string calldata methodology_) external onlyRole(DEFAULT_ADMIN_ROLE) {
        methodology = methodology_;
        emit MethodologyChanged(methodology_);
    }

    /// @notice Post a print. Reverts as a whole if any series moves more than its limit; use proposeLargeMove for that.
    /// @param timestamp when the values were observed
    function publish(FeedUpdate[] calldata updates, uint32 timestamp) external onlyRole(PUBLISHER_ROLE) {
        require(timestamp <= block.timestamp && block.timestamp - timestamp <= MAX_AGE, "bad timestamp");
        _post(updates, timestamp, false);
    }

    /// @notice First key: put forward a print whose move is above the limit. Nothing changes until it is confirmed.
    function proposeLargeMove(FeedUpdate[] calldata updates) external onlyRole(PUBLISHER_ROLE) returns (bytes32 batch) {
        batch = keccak256(abi.encode(updates));
        proposals[batch] = msg.sender;
        emit LargeMoveProposed(batch, msg.sender, updates);
    }

    /// @notice Second key: a different account confirms, and the print goes live at the current time.
    function confirmLargeMove(FeedUpdate[] calldata updates) external onlyRole(CONFIRMER_ROLE) {
        bytes32 batch = keccak256(abi.encode(updates));
        address proposer = proposals[batch];
        require(proposer != address(0), "not proposed");
        require(proposer != msg.sender, "needs a second key");
        delete proposals[batch];
        emit LargeMoveConfirmed(batch, msg.sender);
        _post(updates, uint32(block.timestamp), true);
    }

    function rejectLargeMove(bytes32 batch) external onlyRole(CONFIRMER_ROLE) {
        require(proposals[batch] != address(0), "not proposed");
        delete proposals[batch];
        emit LargeMoveRejected(batch, msg.sender);
    }

    function _post(FeedUpdate[] calldata updates, uint32 timestamp, bool confirmed) private {
        for (uint256 i = 0; i < updates.length; i++) {
            _feed(updates[i].id).post(updates[i], timestamp, confirmed, msg.sender);
        }
    }

    function _feed(bytes32 id) private view returns (PillarFeed feed) {
        feed = feeds[id];
        require(address(feed) != address(0), "unknown feed");
    }

    function feedCount() external view returns (uint256) {
        return ids.length;
    }

    /// @notice Look a feed up by name, e.g. feedOf("CDS.AAPL.5Y.SPREAD").
    function feedOf(string calldata name) external view returns (address) {
        return address(_feed(keccak256(bytes(name))));
    }
}
