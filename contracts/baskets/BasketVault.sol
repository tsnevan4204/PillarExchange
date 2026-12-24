// SPDX-License-Identifier: MIT
pragma solidity 0.8.10;

import "@openzeppelin/contracts/access/AccessControl.sol";
import "@openzeppelin/contracts/security/ReentrancyGuard.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "../feeds/IPillarFeed.sol";
import "./IBondVenue.sol";

interface IBasketToken is IERC20 {
    function mint(address account, uint256 amount) external;

    function burn(address account, uint256 amount) external;
}

/// @notice One issuer's bond basket. Holds the issuer's bond tokens at the index weights and issues a basket token
///         against them.
///
/// Orders wait for the next price: a buy or sell placed now can only settle on bond prices observed after it was placed,
/// so nobody can trade on a price they already know is out of date. Anyone may settle an order that is ready.
///
/// Each order pays its own trading cost: a buyer gets tokens for the value of the bonds their money bought, a seller
/// gets what their share of the bonds sold for. Other holders are never diluted.
contract BasketVault is AccessControl, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum State {
        None,
        Pending,
        Settled,
        Cancelled
    }

    struct Order {
        address owner;
        uint64 placedAt;
        State state;
        bool isBuy;
        uint256 amount; // buy: USDC in. sell: basket tokens in
        uint256 result; // buy: basket tokens out. sell: USDC out
    }

    bytes32 public constant REBALANCER_ROLE = keccak256("REBALANCER_ROLE");
    uint256 public constant WEIGHT_ONE = 1e8;
    uint256 public constant MIN_USDC = 10e6;
    uint256 public constant CANCEL_DELAY = 1 hours;
    uint256 public constant MAX_BONDS = 30;

    IERC20 public immutable usdc;
    IBasketToken public immutable token;
    IBondVenue public immutable venue;
    IPillarFeed public immutable indexFeed; // sets the token's price when the basket is empty

    address[] private _bonds;
    mapping(address => uint256) public weightOf; // target weight of each bond, sums to WEIGHT_ONE
    mapping(address => uint256) public unitsOf; // bonds held for token holders. Tokens sent here by mistake don't count
    Order[] private _orders;

    event OrderPlaced(uint256 indexed id, address indexed owner, bool isBuy, uint256 amount);
    event OrderSettled(uint256 indexed id, address indexed owner, bool isBuy, uint256 amount, uint256 result);
    event OrderCancelled(uint256 indexed id, address indexed owner);
    event Rebalanced(address[] bonds, uint256[] weights, uint256 valueBefore, uint256 valueAfter);

    constructor(
        address admin,
        IERC20 usdc_,
        IBasketToken token_,
        IBondVenue venue_,
        IPillarFeed indexFeed_,
        address[] memory bonds,
        uint256[] memory weights
    ) {
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(REBALANCER_ROLE, admin);
        usdc = usdc_;
        token = token_;
        venue = venue_;
        indexFeed = indexFeed_;
        usdc_.safeApprove(address(venue_), type(uint256).max);
        _setWeights(bonds, weights);
    }

    // ------------------------------------------------------------------ orders
    function placeBuy(uint256 usdcIn) external nonReentrant returns (uint256 id) {
        require(usdcIn >= MIN_USDC, "below minimum");
        usdc.safeTransferFrom(msg.sender, address(this), usdcIn);
        return _place(true, usdcIn);
    }

    function placeSell(uint256 tokens) external nonReentrant returns (uint256 id) {
        require(tokens > 0, "zero amount");
        IERC20(address(token)).safeTransferFrom(msg.sender, address(this), tokens);
        return _place(false, tokens);
    }

    function _place(bool isBuy, uint256 amount) private returns (uint256 id) {
        id = _orders.length;
        _orders.push(Order(msg.sender, uint64(block.timestamp), State.Pending, isBuy, amount, 0));
        emit OrderPlaced(id, msg.sender, isBuy, amount);
    }

    /// @notice True once every bond in the basket has a tradable price observed after the order was placed.
    function isReady(uint256 id) public view returns (bool) {
        Order storage o = _orders[id];
        if (o.state != State.Pending) return false;
        for (uint256 i = 0; i < _bonds.length; i++) {
            (, uint256 t, bool tradable) = venue.quote(_bonds[i]);
            if (!tradable || t <= o.placedAt) return false;
        }
        return true;
    }

    function settle(uint256 id) external nonReentrant returns (uint256 result) {
        require(isReady(id), "waiting for the next price");
        Order storage o = _orders[id];
        o.state = State.Settled;
        result = o.isBuy ? _buy(o.owner, o.amount) : _sell(o.owner, o.amount);
        o.result = result;
        emit OrderSettled(id, o.owner, o.isBuy, o.amount, result);
    }

    /// @notice Get the money back if no usable price has arrived for an hour. An order that could settle can't be
    ///         cancelled: that would be a free option on the new price.
    function cancel(uint256 id) external nonReentrant {
        Order storage o = _orders[id];
        require(o.owner == msg.sender, "not your order");
        require(o.state == State.Pending, "not pending");
        require(block.timestamp >= o.placedAt + CANCEL_DELAY && !isReady(id), "can't cancel yet");
        o.state = State.Cancelled;
        if (o.isBuy) usdc.safeTransfer(o.owner, o.amount);
        else IERC20(address(token)).safeTransfer(o.owner, o.amount);
        emit OrderCancelled(id, o.owner);
    }

    function _buy(address to, uint256 usdcIn) private returns (uint256 tokens) {
        uint256 price = tokenPrice();
        uint256 before = totalValue();
        _invest(usdcIn);
        tokens = ((totalValue() - before) * 1e18) / price;
        require(tokens > 0, "too small");
        token.mint(to, tokens);
    }

    function _sell(address to, uint256 tokens) private returns (uint256 usdcOut) {
        uint256 supply = token.totalSupply();
        token.burn(address(this), tokens);
        for (uint256 i = 0; i < _bonds.length; i++) {
            address b = _bonds[i];
            uint256 units = (unitsOf[b] * tokens) / supply;
            usdcOut += _sellBond(b, units);
        }
        usdc.safeTransfer(to, usdcOut);
    }

    // ------------------------------------------------------------------ rebalance
    /// @notice Move the basket to new index weights: sell what is overweight, then buy what is underweight.
    function rebalance(address[] calldata bonds, uint256[] calldata weights) external onlyRole(REBALANCER_ROLE) nonReentrant {
        uint256 value = totalValue();
        address[] memory old = _bonds;
        for (uint256 i = 0; i < old.length; i++) weightOf[old[i]] = 0;
        _setWeights(bonds, weights);

        uint256 cash;
        for (uint256 i = 0; i < old.length; i++) {
            (uint256 held, uint256 price) = _bondValue(old[i]);
            uint256 target = (value * weightOf[old[i]]) / WEIGHT_ONE;
            if (weightOf[old[i]] == 0) cash += _sellBond(old[i], unitsOf[old[i]]);
            else if (held > target) cash += _sellBond(old[i], ((held - target) * 1e8) / price);
        }
        // Costs leave slightly less cash than planned, so share it in proportion to each shortfall.
        uint256 n = _bonds.length;
        uint256[] memory gap = new uint256[](n);
        uint256 total;
        for (uint256 i = 0; i < n; i++) {
            (uint256 held, ) = _bondValue(_bonds[i]);
            uint256 target = (value * weightOf[_bonds[i]]) / WEIGHT_ONE;
            if (target > held) gap[i] = target - held;
            total += gap[i];
        }
        if (total == 0) {
            if (cash > 0) _invest(cash);
        } else {
            uint256 left = cash;
            uint256 leftGap = total;
            for (uint256 i = 0; i < n; i++) {
                if (gap[i] == 0) continue;
                uint256 part = (left * gap[i]) / leftGap; // the last one takes exactly what is left
                left -= part;
                leftGap -= gap[i];
                _buyBond(_bonds[i], part);
            }
        }
        emit Rebalanced(bonds, weights, value, totalValue());
    }

    function _setWeights(address[] memory bonds, uint256[] memory weights) private {
        require(bonds.length > 0 && bonds.length == weights.length && bonds.length <= MAX_BONDS, "bad list");
        uint256 sum;
        for (uint256 i = 0; i < bonds.length; i++) {
            require(weights[i] > 0 && weightOf[bonds[i]] == 0, "zero weight or duplicate");
            (, , bool tradable) = venue.quote(bonds[i]);
            require(tradable, "bond price not tradable");
            weightOf[bonds[i]] = weights[i];
            sum += weights[i];
        }
        require(sum == WEIGHT_ONE, "weights must sum to 1");
        _bonds = bonds;
    }

    // ------------------------------------------------------------------ trading
    /// @dev Spend all of `cash`, split like the basket: by current holdings, or by target weights when it is empty.
    function _invest(uint256 cash) private {
        uint256 value = totalValue();
        uint256 left = cash;
        uint256 leftShare = value == 0 ? WEIGHT_ONE : value;
        for (uint256 i = 0; i < _bonds.length; i++) {
            uint256 share = weightOf[_bonds[i]];
            if (value > 0) (share, ) = _bondValue(_bonds[i]);
            if (share == 0) continue;
            uint256 part = (left * share) / leftShare;
            left -= part;
            leftShare -= share;
            _buyBond(_bonds[i], part);
            if (value > 0 && leftShare == 0) break;
        }
    }

    function _buyBond(address bond, uint256 usdcIn) private {
        if (usdcIn > 0) unitsOf[bond] += venue.buy(bond, usdcIn);
    }

    function _sellBond(address bond, uint256 units) private returns (uint256) {
        if (units == 0) return 0;
        unitsOf[bond] -= units;
        IERC20(bond).safeIncreaseAllowance(address(venue), units);
        return venue.sell(bond, units);
    }

    // ------------------------------------------------------------------ views
    function _bondValue(address bond) private view returns (uint256 value, uint256 price) {
        (price, , ) = venue.quote(bond);
        value = (unitsOf[bond] * price) / 1e8;
    }

    /// @notice Value of the bonds held, 18 decimals.
    function totalValue() public view returns (uint256 value) {
        for (uint256 i = 0; i < _bonds.length; i++) {
            (uint256 v, ) = _bondValue(_bonds[i]);
            value += v;
        }
    }

    /// @notice USD value of one basket token, 18 decimals.
    function tokenPrice() public view returns (uint256) {
        uint256 supply = token.totalSupply();
        uint256 value = totalValue();
        if (supply == 0 || value == 0) return uint256(indexFeed.latestAnswer()) * 1e10;
        return (value * 1e18) / supply;
    }

    /// @notice Everything backing the basket token, bond by bond. Balances can be checked on each bond token.
    function reserves()
        external
        view
        returns (address[] memory bonds, uint256[] memory units, uint256[] memory usdValues, uint256[] memory weights)
    {
        bonds = _bonds;
        units = new uint256[](bonds.length);
        usdValues = new uint256[](bonds.length);
        weights = new uint256[](bonds.length);
        for (uint256 i = 0; i < bonds.length; i++) {
            units[i] = unitsOf[bonds[i]];
            (usdValues[i], ) = _bondValue(bonds[i]);
            weights[i] = weightOf[bonds[i]];
        }
    }

    function orderCount() external view returns (uint256) {
        return _orders.length;
    }

    function getOrder(uint256 id) external view returns (Order memory) {
        return _orders[id];
    }

    /// @notice Orders [from, to), for keepers and the app.
    function getOrders(uint256 from, uint256 to) external view returns (Order[] memory list) {
        if (to > _orders.length) to = _orders.length;
        if (from > to) from = to;
        list = new Order[](to - from);
        for (uint256 i = from; i < to; i++) list[i - from] = _orders[i];
    }
}
