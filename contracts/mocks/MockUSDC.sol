// SPDX-License-Identifier: MIT
pragma solidity 0.8.10;

import "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import "@openzeppelin/contracts/access/AccessControl.sol";

/// @notice Test money with no value. Anyone can take FAUCET_AMOUNT once per FAUCET_WAIT.
contract MockUSDC is ERC20, AccessControl {
    bytes32 public constant MINTER_ROLE = keccak256("MINTER_ROLE");
    uint256 public constant FAUCET_AMOUNT = 100_000e6;
    uint256 public constant FAUCET_WAIT = 1 hours;
    mapping(address => uint256) public lastFaucet;

    constructor() ERC20("Mock USDC", "mUSDC") {
        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
        _grantRole(MINTER_ROLE, msg.sender);
    }

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external onlyRole(MINTER_ROLE) {
        _mint(to, amount);
    }

    function faucet() external {
        require(lastFaucet[msg.sender] == 0 || block.timestamp >= lastFaucet[msg.sender] + FAUCET_WAIT, "faucet: wait an hour");
        lastFaucet[msg.sender] = block.timestamp;
        _mint(msg.sender, FAUCET_AMOUNT);
    }
}
