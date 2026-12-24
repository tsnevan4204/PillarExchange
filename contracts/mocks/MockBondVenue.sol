// SPDX-License-Identifier: MIT
pragma solidity 0.8.10;

import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "../baskets/IBondVenue.sol";
import "../feeds/IPillarFeed.sol";
import "./MockUSDC.sol";

interface IMintBurn is IERC20 {
    function mint(address account, uint256 amount) external;

    function burn(address account, uint256 amount) external;
}

/// @notice Test stand-in for the corporate bond market. Fills any size at the bond's feed price plus or minus half a
///         spread, creating and destroying mock bond tokens. It is the minter and burner of every mock bond, and it
///         mints mock USDC if it runs short, so it must never be used with real money.
contract MockBondVenue is IBondVenue, Ownable {
    using SafeERC20 for IERC20;

    MockUSDC public immutable usdc;
    uint256 public halfSpreadBps;
    uint256 public maxAge;
    mapping(address => IPillarFeed) public feeds;

    event Traded(address indexed bond, address indexed trader, bool isBuy, uint256 units, uint256 usdc);

    constructor(MockUSDC usdc_, uint256 halfSpreadBps_, uint256 maxAge_) {
        usdc = usdc_;
        setTerms(halfSpreadBps_, maxAge_);
    }

    function setTerms(uint256 halfSpreadBps_, uint256 maxAge_) public onlyOwner {
        require(halfSpreadBps_ <= 500, "spread too wide");
        halfSpreadBps = halfSpreadBps_;
        maxAge = maxAge_;
    }

    function list(address bond, IPillarFeed feed) external onlyOwner {
        feeds[bond] = feed;
    }

    function quote(address bond) public view override returns (uint256 price, uint256 updatedAt, bool tradable) {
        IPillarFeed feed = feeds[bond];
        require(address(feed) != address(0), "bond not listed");
        (int256 answer, uint256 t, FeedStatus status, , ) = feed.latestDetail();
        return (uint256(answer), t, status != FeedStatus.HALTED && block.timestamp <= t + maxAge);
    }

    function _price(address bond) private view returns (uint256 price) {
        bool ok;
        (price, , ok) = quote(bond);
        require(ok, "bond price not tradable");
    }

    // units have 18 decimals, prices 8, USDC 6: usd6 = units * price / 1e20
    function buy(address bond, uint256 usdcIn) external override returns (uint256 units) {
        units = (usdcIn * 1e20 * 10000) / (_price(bond) * (10000 + halfSpreadBps));
        IERC20(address(usdc)).safeTransferFrom(msg.sender, address(this), usdcIn);
        IMintBurn(bond).mint(msg.sender, units);
        emit Traded(bond, msg.sender, true, units, usdcIn);
    }

    function sell(address bond, uint256 units) external override returns (uint256 usdcOut) {
        usdcOut = (units * _price(bond) * (10000 - halfSpreadBps)) / (1e20 * 10000);
        IERC20(bond).safeTransferFrom(msg.sender, address(this), units);
        IMintBurn(bond).burn(address(this), units);
        uint256 held = usdc.balanceOf(address(this));
        if (held < usdcOut) usdc.mint(address(this), usdcOut - held);
        IERC20(address(usdc)).safeTransfer(msg.sender, usdcOut);
        emit Traded(bond, msg.sender, false, units, usdcOut);
    }
}
