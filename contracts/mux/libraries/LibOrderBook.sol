// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.10;

import "@openzeppelin/contracts-upgradeable/token/ERC20/utils/SafeERC20Upgradeable.sol";
import "../libraries/LibSubAccount.sol";
import "../libraries/LibMath.sol";
import "../orderbook/Types.sol";
import "../orderbook/Storage.sol";

library LibOrderBook {
    using LibSubAccount for bytes32;
    using SafeERC20Upgradeable for IERC20Upgradeable;
    using LibOrder for LibOrder.OrderList;
    using LibOrder for bytes32[3];
    using LibOrder for PositionOrder;
    using EnumerableSetUpgradeable for EnumerableSetUpgradeable.UintSet;

    uint256 public constant MAX_TP_SL_ORDERS = 32;

    // do not forget to update OrderBook if this line updates
    event CancelOrder(uint64 orderId, OrderType orderType, bytes32[3] orderData);
    // do not forget to update OrderBook if this line updates
    event NewLiquidityOrder(address indexed account, uint64 indexed orderId, uint96 rawAmount, bool isAdding);
    // do not forget to update OrderBook if this line updates
    event NewPositionOrder(
        bytes32 indexed subAccountId,
        uint64 indexed orderId,
        uint96 collateral, // erc20.decimals
        uint96 size, // 1e18
        uint96 price, // 1e18
        uint8 flags,
        uint32 deadline // 1e0. 0 if market order. > 0 if limit order
    );
    // do not forget to update OrderBook if this line updates
    event NewPositionOrderExtra(bytes32 indexed subAccountId, uint64 indexed orderId, PositionOrderExtra extra);

    function _usdc(OrderBookStorage storage _storage) internal view returns (IERC20Upgradeable) {
        return IERC20Upgradeable(_storage.pool.getAssetAddress(0));
    }

    function placeLiquidityOrder(
        OrderBookStorage storage _storage,
        uint32 blockTimestamp,
        address account,
        uint96 rawAmount, // erc20.decimals
        bool isAdding
    ) external {
        require(rawAmount != 0, "A=0"); // Amount Is Zero
        IERC20Upgradeable token = isAdding ? _usdc(_storage) : _storage.lpToken;
        token.safeTransferFrom(account, address(this), rawAmount);
        uint64 orderId = _storage.nextOrderId++;
        bytes32[3] memory data = LibOrder.encodeLiquidityOrder(
            orderId,
            account,
            0,
            rawAmount,
            isAdding,
            blockTimestamp
        );
        _storage.orders.add(orderId, data);
        emit NewLiquidityOrder(account, orderId, rawAmount, isAdding);
    }

    function fillLiquidityOrder(
        OrderBookStorage storage _storage,
        uint32 blockTimestamp,
        LiquidityOrder memory order
    ) external returns (uint256 outAmount) {
        require(blockTimestamp >= order.placeOrderTime + _storage.liquidityLockPeriod, "LCK"); // lp token is LoCKed
        if (order.isAdding) {
            _usdc(_storage).safeTransfer(address(_storage.pool), order.rawAmount);
            outAmount = _storage.pool.addLiquidity(order.account, order.rawAmount, order.placeOrderTime);
        } else {
            // the tokens go to the pool only afterwards, because it prices them by how many are in circulation
            outAmount = _storage.pool.removeLiquidity(order.account, order.rawAmount, order.placeOrderTime);
            _storage.lpToken.safeTransfer(address(_storage.pool), order.rawAmount);
        }
    }

    function cancelActivatedTpslOrders(OrderBookStorage storage _storage, bytes32 subAccountId) public {
        EnumerableSetUpgradeable.UintSet storage orderIds = _storage.activatedTpslOrders[subAccountId];
        uint256 length = orderIds.length();
        for (uint256 i = 0; i < length; i++) {
            uint64 orderId = uint64(orderIds.at(i));
            require(_storage.orders.contains(orderId), "OID"); // can not find this OrderID
            bytes32[3] memory orderData = _storage.orders.get(orderId);
            _storage.orders.remove(orderId);

            OrderType orderType = LibOrder.getOrderType(orderData);
            require(orderType == OrderType.PositionOrder, "TYP"); // order TYPe mismatch

            PositionOrder memory order = orderData.decodePositionOrder();
            require(!order.isOpenPosition() && order.collateral == 0, "CLS"); // should be CLoSe position order and no withdraw

            delete _storage.positionOrderExtras[orderId]; // tp/sl strategy

            emit CancelOrder(orderId, orderType, orderData);
        }

        delete _storage.activatedTpslOrders[subAccountId]; // tp/sl strategy
    }

    function placePositionOrder(
        OrderBookStorage storage _storage,
        uint32 blockTimestamp,
        PositionOrder memory order, // NOTE: id, placeOrderTime, expire10s will be ignored
        uint32 deadline, // 1e0
        PositionOrderExtra memory extra
    ) external {
        require(order.size != 0, "S=0"); // order Size Is Zero
        require(order.subAccountId.getSubAccountCollateralId() == 0, "LST"); // only USDC is collateral
        {
            uint96 lotSize = _storage.lotSizes[order.subAccountId.getSubAccountAssetId()];
            if (lotSize > 0) {
                require(order.size % lotSize == 0, "LOT"); // LOT size mismatch
            }
        }
        if (order.isMarketOrder()) {
            require(order.price == 0, "P!0"); // market order does not need a limit Price
            require(deadline == 0, "D!0"); // market order does not need a deadline
        } else {
            _checkDeadline(_storage, blockTimestamp, deadline);
        }
        if (order.isTpslStrategy()) {
            _checkDeadline(_storage, blockTimestamp, extra.tpslDeadline);
            if (!order.isOpenPosition()) {
                // tp/sl strategy
                require(order.price == 0, "P!0"); // use extra.tpPrice and extra.slPrice instead
                require(order.collateral == 0, "C!0"); // tp/sl strategy only supports POSITION_WITHDRAW_ALL_IF_EMPTY
                require(!order.isMarketOrder(), "MKT"); // tp/sl strategy does not support MarKeT order
                require(extra.tpPrice > 0 && extra.slPrice > 0, "TPSL"); // tp/sl strategy need tpPrice and slPrice. otherwise use POSITION_TRIGGER_ORDER instead
                _placeTpslOrders(_storage, blockTimestamp, order.subAccountId, order.size, extra);
                return;
            }
            require((extra.tpPrice > 0 || extra.slPrice > 0), "TPSL"); // TP/SL strategy need tpPrice and/or slPrice
        }
        uint64 orderId = _placePositionOrder(_storage, blockTimestamp, deadline, order);
        if (order.isTpslStrategy()) {
            _storage.positionOrderExtras[orderId] = extra;
            emit NewPositionOrderExtra(order.subAccountId, orderId, extra);
        }
        if (order.isOpenPosition() && order.collateral > 0) {
            // fetch collateral
            _usdc(_storage).safeTransferFrom(
                order.subAccountId.getSubAccountOwner(),
                address(this),
                order.collateral
            );
        }
    }

    function _checkDeadline(OrderBookStorage storage _storage, uint32 blockTimestamp, uint32 deadline) private view {
        require(deadline > blockTimestamp, "D<0"); // Deadline is earlier than now
        require(deadline - blockTimestamp <= _storage.maxLimitOrderTimeout, "DTL"); // Deadline is Too Large
    }

    function _placePositionOrder(
        OrderBookStorage storage _storage,
        uint32 blockTimestamp,
        uint32 deadline, // 1e0. NOTE: deadline should be 0 for market order; > _blockTimestamp() for limit/trigger order
        PositionOrder memory order
    ) private returns (uint64 newOrderId) {
        uint32 expire10s;
        if (deadline > 0) {
            expire10s = (deadline - blockTimestamp) / 10;
            require(expire10s <= type(uint24).max, "DTL"); // Deadline is Too Large
        }
        newOrderId = _storage.nextOrderId++;
        bytes32[3] memory newOrderData = LibOrder.encodePositionOrder(
            newOrderId,
            order.subAccountId,
            order.collateral,
            order.size,
            order.price,
            0,
            order.flags,
            blockTimestamp,
            uint24(expire10s)
        );
        _storage.orders.add(newOrderId, newOrderData);
        emit NewPositionOrder(
            order.subAccountId,
            newOrderId,
            order.collateral,
            order.size,
            order.price,
            order.flags,
            deadline
        );
    }

    function fillOpenPositionOrder(
        OrderBookStorage storage _storage,
        uint32 blockTimestamp,
        uint64 orderId,
        PositionOrder memory order
    ) external returns (uint96 tradingPrice) {
        // auto deposit
        uint96 collateralAmount = order.collateral;
        if (collateralAmount > 0) {
            _usdc(_storage).safeTransfer(address(_storage.pool), collateralAmount);
            _storage.pool.depositCollateral(order.subAccountId, collateralAmount);
        }
        // open
        tradingPrice = _storage.pool.openPosition(order.subAccountId, order.size, order.placeOrderTime);
        // tp/sl strategy
        if (order.isTpslStrategy()) {
            PositionOrderExtra memory extra = _storage.positionOrderExtras[orderId];
            delete _storage.positionOrderExtras[orderId];
            _placeTpslOrders(_storage, blockTimestamp, order.subAccountId, order.size, extra);
        }
    }

    function fillClosePositionOrder(
        OrderBookStorage storage _storage,
        uint64 orderId,
        PositionOrder memory order
    ) external returns (uint96 tradingPrice) {
        // a take profit or stop loss closes what is left, if part of the position was closed after it was placed
        if (_storage.activatedTpslOrders[order.subAccountId].contains(uint256(orderId))) {
            order.size = LibMath.min(order.size, _storage.pool.getSubAccount(order.subAccountId).size);
        }
        tradingPrice = _storage.pool.closePosition(order.subAccountId, order.size, order.placeOrderTime);
        // auto withdraw
        if (order.collateral > 0) {
            _storage.pool.withdrawCollateral(order.subAccountId, order.collateral, order.placeOrderTime);
        }
        // tp/sl strategy
        _storage.activatedTpslOrders[order.subAccountId].remove(uint256(orderId));
        // is the position completely closed
        SubAccount memory account = _storage.pool.getSubAccount(order.subAccountId);
        if (account.size == 0) {
            // auto withdraw
            if (order.isWithdrawIfEmpty() && account.collateral > 0) {
                _storage.pool.withdrawAllCollateral(order.subAccountId);
            }
            // cancel activated tp/sl orders
            cancelActivatedTpslOrders(_storage, order.subAccountId);
        }
    }

    function _placeTpslOrders(
        OrderBookStorage storage _storage,
        uint32 blockTimestamp,
        bytes32 subAccountId,
        uint96 size,
        PositionOrderExtra memory extra
    ) private {
        // the open order may have waited longer than the tp/sl orders were meant to live
        if (extra.tpslDeadline <= blockTimestamp) return;
        PositionOrder memory order;
        order.subAccountId = subAccountId;
        order.size = size;
        order.flags = LibOrder.POSITION_WITHDRAW_ALL_IF_EMPTY;
        if (extra.tpPrice > 0) {
            order.price = extra.tpPrice;
            _placeTpslOrder(_storage, blockTimestamp, extra.tpslDeadline, order);
        }
        if (extra.slPrice > 0) {
            order.price = extra.slPrice;
            order.flags |= LibOrder.POSITION_TRIGGER_ORDER;
            _placeTpslOrder(_storage, blockTimestamp, extra.tpslDeadline, order);
        }
    }

    function _placeTpslOrder(
        OrderBookStorage storage _storage,
        uint32 blockTimestamp,
        uint32 deadline,
        PositionOrder memory order
    ) private {
        uint64 orderId = _placePositionOrder(_storage, blockTimestamp, deadline, order);
        _storage.activatedTpslOrders[order.subAccountId].add(uint256(orderId));
        require(_storage.activatedTpslOrders[order.subAccountId].length() <= MAX_TP_SL_ORDERS, "TMO"); // Too Many TP/SL Orders
    }
}
