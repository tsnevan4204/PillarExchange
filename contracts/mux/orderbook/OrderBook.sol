// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.10;

import "@openzeppelin/contracts-upgradeable/token/ERC20/utils/SafeERC20Upgradeable.sol";
import "@openzeppelin/contracts-upgradeable/security/ReentrancyGuardUpgradeable.sol";

import "../libraries/LibSubAccount.sol";
import "../libraries/LibOrderBook.sol";
import "./Types.sol";
import "./Admin.sol";

/// @notice Users place orders here; brokers (keepers) fill them. Fork of MUX's OrderBook. The keeper supplies no prices:
///         the pool reads the feeds itself and accepts only a price observed after the order was placed.
contract OrderBook is Storage, Admin, ReentrancyGuardUpgradeable {
    using LibSubAccount for bytes32;
    using SafeERC20Upgradeable for IERC20Upgradeable;
    using LibOrder for LibOrder.OrderList;
    using LibOrder for bytes32[3];
    using LibOrder for PositionOrder;
    using EnumerableSetUpgradeable for EnumerableSetUpgradeable.UintSet;

    // do not forget to update LibOrderBook if this line updates
    event NewPositionOrder(
        bytes32 indexed subAccountId,
        uint64 indexed orderId,
        uint96 collateral, // erc20.decimals
        uint96 size, // 1e18
        uint96 price, // 1e18
        uint8 flags,
        uint32 deadline // 1e0. 0 if market order. > 0 if limit order
    );
    // do not forget to update LibOrderBook if this line updates
    event NewPositionOrderExtra(bytes32 indexed subAccountId, uint64 indexed orderId, PositionOrderExtra extra);
    // do not forget to update LibOrderBook if this line updates
    event NewLiquidityOrder(address indexed account, uint64 indexed orderId, uint96 rawAmount, bool isAdding);
    event NewWithdrawalOrder(bytes32 indexed subAccountId, uint64 indexed orderId, uint96 rawAmount);
    event FillOrder(uint64 orderId, OrderType orderType, bytes32[3] orderData);
    // do not forget to update LibOrderBook if this line updates
    event CancelOrder(uint64 orderId, OrderType orderType, bytes32[3] orderData);

    modifier onlyAccountOwner(bytes32 subAccountId) {
        require(subAccountId.getSubAccountOwner() == _msgSender(), "SND"); // SeNDer is not authorized
        _;
    }

    function initialize(address pool, address lpToken) external initializer {
        __SafeOwnable_init();
        __ReentrancyGuard_init();
        _storage.pool = ILiquidityPool(pool);
        _storage.lpToken = IERC20Upgradeable(lpToken);
        _storage.maintainer = owner();
    }

    function getOrderCount() external view returns (uint256) {
        return _storage.orders.length();
    }

    /**
     * @notice Get an Order by orderId.
     */
    function getOrder(uint64 orderId) external view returns (bytes32[3] memory, bool) {
        return (_storage.orders.get(orderId), _storage.orders.contains(orderId));
    }

    function getOrders(
        uint256 begin,
        uint256 end
    ) external view returns (bytes32[3][] memory orderArray, uint256 totalCount) {
        totalCount = _storage.orders.length();
        if (begin >= end || begin >= totalCount) {
            return (orderArray, totalCount);
        }
        end = end <= totalCount ? end : totalCount;
        uint256 size = end - begin;
        orderArray = new bytes32[3][](size);
        for (uint256 i = 0; i < size; i++) {
            orderArray[i] = _storage.orders.at(i + begin);
        }
    }

    /**
     * @notice Open/close a position. called by Trader.
     *
     *         Market order will expire after marketOrderTimeout seconds.
     *         Limit/Trigger order will expire after deadline.
     * @param  subAccountId       sub account id. see LibSubAccount.decodeSubAccountId.
     * @param  collateralAmount   deposit collateral before open; or withdraw collateral after close. decimals = erc20.decimals.
     * @param  size               position size, in units of 100 USD of protection. decimals = 18.
     * @param  price              limit price. decimals = 18.
     * @param  flags              a bitset of LibOrder.POSITION_*.
     * @param  deadline           a unix timestamp after which the limit/trigger order MUST NOT be filled. 0 for market order.
     * @param  extra              take-profit and stop-loss prices, with POSITION_TPSL_STRATEGY.
     */
    function placePositionOrder(
        bytes32 subAccountId,
        uint96 collateralAmount,
        uint96 size,
        uint96 price,
        uint8 flags,
        uint32 deadline,
        PositionOrderExtra memory extra
    ) external nonReentrant whenPositionOrderEnabled onlyAccountOwner(subAccountId) {
        PositionOrder memory order;
        order.subAccountId = subAccountId;
        order.collateral = collateralAmount;
        order.size = size;
        order.price = price;
        order.flags = flags;
        LibOrderBook.placePositionOrder(_storage, _blockTimestamp(), order, deadline, extra);
    }

    /**
     * @notice Add/remove liquidity. called by Liquidity Provider.
     *
     * @param  rawAmount   if adding, USDC amount; if removing, LP token amount.
     * @param  isAdding    true if adding liquidity.
     */
    function placeLiquidityOrder(uint96 rawAmount, bool isAdding) external nonReentrant whenLiquidityOrderEnabled {
        LibOrderBook.placeLiquidityOrder(_storage, _blockTimestamp(), _msgSender(), rawAmount, isAdding);
    }

    /**
     * @notice Withdraw collateral behind an open position. called by Trader.
     *
     *         With no position, use withdrawAllCollateral, which needs no price.
     */
    function placeWithdrawalOrder(
        bytes32 subAccountId,
        uint96 rawAmount
    ) external nonReentrant onlyAccountOwner(subAccountId) {
        require(rawAmount != 0, "A=0"); // Amount Is Zero
        uint64 orderId = _storage.nextOrderId++;
        _storage.orders.add(
            orderId,
            LibOrder.encodeWithdrawalOrder(orderId, subAccountId, rawAmount, 0, false, _blockTimestamp())
        );
        emit NewWithdrawalOrder(subAccountId, orderId, rawAmount);
    }

    /**
     * @notice Open/close a position. called by Broker.
     */
    function fillPositionOrder(uint64 orderId) external onlyBroker whenPositionOrderEnabled nonReentrant {
        bytes32[3] memory orderData = _take(orderId, OrderType.PositionOrder);
        PositionOrder memory order = orderData.decodePositionOrder();
        require(_blockTimestamp() <= _positionOrderDeadline(order), "EXP"); // EXPired
        // An order without enough margin must not wait, and then be switched on by a deposit once its owner knows more than
        // the last price does. So a deposit counts as placing the order again: it needs a newer price.
        uint32 fundedAt = _storage.fundedAt[order.subAccountId];
        if (fundedAt > order.placeOrderTime) order.placeOrderTime = fundedAt;
        uint96 tradingPrice;
        if (order.isOpenPosition()) {
            tradingPrice = LibOrderBook.fillOpenPositionOrder(_storage, _blockTimestamp(), orderId, order);
        } else {
            tradingPrice = LibOrderBook.fillClosePositionOrder(_storage, orderId, order);
        }
        // price check
        if (!order.isMarketOrder()) {
            // open,long      0,0   0,1   1,1   1,0
            // limitOrder     <=    >=    <=    >=
            // triggerOrder   >=    <=    >=    <=
            bool isLess = (order.subAccountId.isLong() == order.isOpenPosition());
            if (order.isTriggerOrder()) {
                isLess = !isLess;
            }
            if (isLess) {
                require(tradingPrice <= order.price, "LMT"); // LiMiTed by limitPrice
            } else {
                require(tradingPrice >= order.price, "LMT"); // LiMiTed by limitPrice
            }
        }
        emit FillOrder(orderId, OrderType.PositionOrder, orderData);
    }

    /**
     * @notice Add/remove liquidity. called by Broker. The pool computes the LP token price itself.
     */
    function fillLiquidityOrder(uint64 orderId) external onlyBroker whenLiquidityOrderEnabled nonReentrant {
        bytes32[3] memory orderData = _take(orderId, OrderType.LiquidityOrder);
        LibOrderBook.fillLiquidityOrder(_storage, _blockTimestamp(), orderData.decodeLiquidityOrder());
        emit FillOrder(orderId, OrderType.LiquidityOrder, orderData);
    }

    /**
     * @notice Withdraw collateral. called by Broker.
     */
    function fillWithdrawalOrder(uint64 orderId) external onlyBroker nonReentrant {
        bytes32[3] memory orderData = _take(orderId, OrderType.WithdrawalOrder);
        WithdrawalOrder memory order = orderData.decodeWithdrawalOrder();
        require(_blockTimestamp() <= order.placeOrderTime + _storage.marketOrderTimeout, "EXP"); // EXPired
        _storage.pool.withdrawCollateral(order.subAccountId, order.rawAmount, order.placeOrderTime);
        emit FillOrder(orderId, OrderType.WithdrawalOrder, orderData);
    }

    function _take(uint64 orderId, OrderType orderType) private returns (bytes32[3] memory orderData) {
        require(_storage.orders.contains(orderId), "OID"); // can not find this OrderID
        orderData = _storage.orders.get(orderId);
        require(LibOrder.getOrderType(orderData) == orderType, "TYP"); // order TYPe mismatch
        _storage.orders.remove(orderId);
    }

    /**
     * @notice Cancel an Order by orderId. The owner can cancel after cancelCoolDown, a Broker after the order expired.
     *
     *         The cool-down gives keepers time to fill first. Without it, a trader could see the new price and cancel
     *         only the orders that turned out badly.
     */
    function cancelOrder(uint64 orderId) external nonReentrant {
        require(_storage.orders.contains(orderId), "OID"); // can not find this OrderID
        bytes32[3] memory orderData = _storage.orders.get(orderId);
        _storage.orders.remove(orderId);

        address account = orderData.getOrderOwner();
        OrderType orderType = LibOrder.getOrderType(orderData);
        uint32 placedAt;
        uint256 deadline;
        if (orderType == OrderType.PositionOrder) {
            PositionOrder memory order = orderData.decodePositionOrder();
            placedAt = order.placeOrderTime;
            deadline = _positionOrderDeadline(order);
            if (order.isOpenPosition() && order.collateral > 0) {
                LibOrderBook._usdc(_storage).safeTransfer(account, order.collateral);
            }
            // tp/sl strategy
            delete _storage.positionOrderExtras[orderId];
            _storage.activatedTpslOrders[order.subAccountId].remove(uint256(orderId));
        } else if (orderType == OrderType.LiquidityOrder) {
            LiquidityOrder memory order = orderData.decodeLiquidityOrder();
            placedAt = order.placeOrderTime;
            deadline = type(uint256).max; // only the owner cancels
            IERC20Upgradeable token = order.isAdding ? LibOrderBook._usdc(_storage) : _storage.lpToken;
            token.safeTransfer(account, order.rawAmount);
        } else {
            WithdrawalOrder memory order = orderData.decodeWithdrawalOrder();
            placedAt = order.placeOrderTime;
            deadline = order.placeOrderTime + _storage.marketOrderTimeout;
        }
        if (_msgSender() == account) {
            require(_blockTimestamp() >= placedAt + _storage.cancelCoolDown, "CLD"); // CooLDown
        } else {
            require(_storage.brokers[_msgSender()], "SND"); // SeNDer is not authorized
            require(_blockTimestamp() > deadline, "EXP"); // not EXPired yet
        }
        emit CancelOrder(orderId, orderType, orderData);
    }

    /**
     * @notice Trader can withdraw all collateral only when position = 0.
     */
    function withdrawAllCollateral(bytes32 subAccountId) external onlyAccountOwner(subAccountId) {
        _storage.pool.withdrawAllCollateral(subAccountId);
    }

    /**
     * @notice Deposit collateral into a subAccount.
     */
    function depositCollateral(
        bytes32 subAccountId,
        uint256 collateralAmount // erc20.decimals
    ) external nonReentrant onlyAccountOwner(subAccountId) {
        require(collateralAmount != 0, "C=0"); // Collateral Is Zero
        LibOrderBook._usdc(_storage).safeTransferFrom(_msgSender(), address(_storage.pool), collateralAmount);
        _storage.pool.depositCollateral(subAccountId, collateralAmount);
        _storage.fundedAt[subAccountId] = _blockTimestamp();
    }

    /**
     * @notice Close a position that no longer has its maintenance margin. called by Broker.
     */
    function liquidate(bytes32 subAccountId) external onlyBroker nonReentrant {
        _storage.pool.liquidate(subAccountId);
        // auto withdraw
        if (_storage.pool.getSubAccount(subAccountId).collateral > 0) {
            _storage.pool.withdrawAllCollateral(subAccountId);
        }
        // cancel activated tp/sl orders
        LibOrderBook.cancelActivatedTpslOrders(_storage, subAccountId);
    }

    function _blockTimestamp() internal view virtual returns (uint32) {
        return uint32(block.timestamp);
    }

    function _positionOrderDeadline(PositionOrder memory order) internal view returns (uint32) {
        if (order.isMarketOrder()) {
            return order.placeOrderTime + _storage.marketOrderTimeout;
        }
        // limit orders were checked against maxLimitOrderTimeout when placed
        return order.placeOrderTime + LibMath.min32(uint32(order.expire10s) * 10, _storage.maxLimitOrderTimeout);
    }
}
