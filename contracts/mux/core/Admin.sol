// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.10;

import "../libraries/LibMarket.sol";
import "./Market.sol";

contract Admin is Market {
    function setMaintainer(address newMaintainer) external onlyOwner {
        require(_storage.maintainer != newMaintainer, "CHG"); // not CHanGed
        _storage.maintainer = newMaintainer;
        emit SetMaintainer(newMaintainer);
    }

    function setNumbers(uint32 liquidityFeeRate, uint32 exposureLimit) external onlyOwner {
        require(liquidityFeeRate < 1e5 && exposureLimit <= 1e5, "F>1"); // %fee > 100%
        _storage.liquidityFeeRate = liquidityFeeRate;
        _storage.exposureLimit = exposureLimit;
        emit SetNumbers(liquidityFeeRate, exposureLimit);
    }

    /// @notice Add an asset. The first is the collateral, the rest are credit markets, one per issuer.
    function addAsset(bytes32 symbol, uint8 decimals, address tokenAddress) external onlyOwner {
        uint256 assetId = _storage.assets.length;
        require(decimals <= 18, "DCM"); // invalid DeCiMals
        require(assetId < 0xFF, "FLL"); // assets list is FuLL
        require(symbol != "", "SYM"); // invalid SYMbol
        require((assetId == 0) == (tokenAddress != address(0)), "TKN"); // only the collateral has a ToKeN
        _storage.assets.push();
        Asset storage asset = _storage.assets[assetId];
        asset.symbol = symbol;
        asset.id = uint8(assetId);
        asset.decimals = decimals;
        asset.tokenAddress = tokenAddress;
        emit AddAsset(uint8(assetId), symbol, tokenAddress);
        _updateSequence();
    }

    /// @notice Configure a market, and open it the first time.
    function setMarket(uint8 assetId, MarketParams calldata p) external onlyOwner {
        require(assetId > 0 && assetId < _storage.assets.length, "LST"); // the asset is not LiSTed
        Asset storage m = _storage.assets[assetId];
        require(m.state == MarketState.None || m.state == MarketState.Open, "HLT"); // market is HaLTed or settled
        if (m.state == MarketState.Open) {
            _accruePremium(m); // at the old terms
        } else {
            m.state = MarketState.Open;
            m.lastPremiumTime = _blockTimestamp();
            emit MarketStateChanged(assetId, MarketState.Open, 0);
        }
        LibMarket.configure(m, p);
        emit SetMarket(assetId, p);
        _updateSequence();
    }

    // ------------------------------------------------------------------ credit events
    /// @notice Step 1: freeze a market while a possible credit event is checked. No trades, liquidations or premium, and
    ///         no LP deposits or withdrawals anywhere, so nobody can leave ahead of the loss.
    function haltMarket(uint8 assetId) external onlyMaintainer {
        Asset storage market = _market(assetId);
        require(market.state == MarketState.Open, "HLT"); // already HaLTed or settled
        _accruePremium(market);
        _setState(market, MarketState.Halted, 0);
    }

    /// @notice False alarm: trading resumes. No premium is charged for the time halted.
    function resumeMarket(uint8 assetId) external onlyOwner {
        Asset storage market = _market(assetId);
        require(market.state == MarketState.Halted, "!HT"); // Not HalTed
        market.lastPremiumTime = _blockTimestamp();
        _setState(market, MarketState.Open, 0);
    }

    /// @notice Step 2, by the owner and final: protection pays 100 minus the bonds' recovery.
    /// @param recoveryRate what defaulted bonds are worth, 1e5. 40% => settlement price 160
    function settleMarket(uint8 assetId, uint32 recoveryRate) external onlyOwner {
        Asset storage market = _market(assetId);
        require(market.state == MarketState.Halted, "!HT"); // Not HalTed
        require(recoveryRate <= 1e5, "R>1"); // Recovery > 100%
        _setState(market, MarketState.Settled, uint96(200e18 - uint256(recoveryRate) * 1e15));
    }

    function _setState(Asset storage market, MarketState state, uint96 settlementPrice) private {
        market.state = state;
        market.settlementPrice = settlementPrice;
        emit MarketStateChanged(market.id, state, settlementPrice);
        _updateSequence();
    }
}
