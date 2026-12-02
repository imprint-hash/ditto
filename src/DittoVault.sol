// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { AbstractCallback } from "reactive-lib/base/AbstractCallback.sol";
import { IPayable } from "reactive-lib/interfaces/IPayable.sol";

interface IPoolLike {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function quote(bool buy, uint256 amountIn) external view returns (uint256);
    function swap(bool buy, uint256 amountIn, uint256 minOut, address to) external returns (uint256);
}

interface IERC20Like {
    function approve(address spender, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
    function balanceOf(address who) external view returns (uint256);
}

/// @title DittoVault
/// @notice The follower's vault on the destination chain. Reactive Network calls `copy()` when the followed
///         wallet trades on the origin chain; the vault copies the trade at the follower's size, but only inside
///         the follower's rules. Every decision (copied or skipped, and why) is an event, with the latency from
///         the leader's trade to the copy.
contract DittoVault is AbstractCallback {
    address public immutable owner;      // the follower
    IPoolLike public immutable pool;     // where copies are executed
    address public immutable leader;     // the only wallet this vault copies

    // Follower rules
    uint16 public sizeBps;               // copy size as a share of the leader's trade (10000 = same size)
    uint256 public maxPerTrade;          // cap on what one copy may spend (in the input token)
    uint16 public maxSlippageBps;        // skip if the copy's price is worse than the leader's by more than this
    bool public paused;

    uint256 public copies;
    uint256 public skips;
    mapping(uint256 => bool) public seen; // origin tx hash -> already handled (no double copies)

    event Copied(uint256 indexed originTxHash, bool buy, uint256 leaderIn, uint256 leaderOut, uint256 copyIn, uint256 copyOut, uint256 originTimestamp, uint256 copyTimestamp, uint256 latencySeconds);
    event Skipped(uint256 indexed originTxHash, string reason, uint256 originTimestamp);
    event RulesChanged(uint16 sizeBps, uint256 maxPerTrade, uint16 maxSlippageBps, bool paused);

    error NotOwner();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(
        address callbackProxy_,
        address reactiveContract_,
        address pool_,
        address leader_,
        uint16 sizeBps_,
        uint256 maxPerTrade_,
        uint16 maxSlippageBps_
    ) payable AbstractCallback(IPayable(payable(callbackProxy_)), reactiveContract_) {
        owner = msg.sender;
        pool = IPoolLike(pool_);
        leader = leader_;
        _setRules(sizeBps_, maxPerTrade_, maxSlippageBps_, false);
    }

    /// @notice Called by Reactive Network's callback proxy, on behalf of the follower's reactive contract only.
    function copy(
        address reactive_,
        address leader_,
        bool buy,
        uint256 leaderIn,
        uint256 leaderOut,
        uint256 originTimestamp,
        uint256, /* originBlock */
        uint256 originTxHash
    ) external onlyServiceProvider onlyCallbackSender(reactive_) {
        _copy(leader_, buy, leaderIn, leaderOut, originTimestamp, originTxHash);
    }

    function _copy(address leader_, bool buy, uint256 leaderIn, uint256 leaderOut, uint256 originTimestamp, uint256 originTxHash) internal {
        if (seen[originTxHash]) return _skip(originTxHash, "already copied", originTimestamp);
        seen[originTxHash] = true;
        if (paused) return _skip(originTxHash, "paused by follower", originTimestamp);
        if (leader_ != leader) return _skip(originTxHash, "not the followed wallet", originTimestamp);
        if (leaderIn == 0 || leaderOut == 0) return _skip(originTxHash, "empty trade", originTimestamp);

        uint256 size = (leaderIn * sizeBps) / 10_000;
        if (size > maxPerTrade) size = maxPerTrade;
        IERC20Like tokenIn = IERC20Like(buy ? pool.token0() : pool.token1());
        uint256 bal = tokenIn.balanceOf(address(this));
        if (size > bal) size = bal;
        if (size == 0) return _skip(originTxHash, "no funds", originTimestamp);

        // Price guard: at the leader's executed price this size would buy `fair`; refuse anything worse than
        // `maxSlippageBps` below it, so a copy never chases a price the leader didn't get.
        uint256 fair = (size * leaderOut) / leaderIn;
        uint256 minOut = (fair * (10_000 - maxSlippageBps)) / 10_000;
        if (pool.quote(buy, size) < minOut) return _skip(originTxHash, "price moved too far", originTimestamp);

        tokenIn.approve(address(pool), size);
        uint256 out = pool.swap(buy, size, minOut, address(this));
        copies += 1;
        uint256 latency = block.timestamp > originTimestamp ? block.timestamp - originTimestamp : 0;
        emit Copied(originTxHash, buy, leaderIn, leaderOut, size, out, originTimestamp, block.timestamp, latency);
    }

    function _skip(uint256 originTxHash, string memory reason, uint256 originTimestamp) internal {
        skips += 1;
        emit Skipped(originTxHash, reason, originTimestamp);
    }

    // ---- follower controls --------------------------------------------------------------------------

    function setRules(uint16 sizeBps_, uint256 maxPerTrade_, uint16 maxSlippageBps_, bool paused_) external onlyOwner {
        _setRules(sizeBps_, maxPerTrade_, maxSlippageBps_, paused_);
    }

    function setPaused(bool paused_) external onlyOwner {
        _setRules(sizeBps, maxPerTrade, maxSlippageBps, paused_);
    }

    function withdraw(address token, uint256 amount) external onlyOwner {
        require(IERC20Like(token).transfer(owner, amount), "transfer");
    }

    function coverDebt() external {
        _coverDebt();
    }

    function _setRules(uint16 sizeBps_, uint256 maxPerTrade_, uint16 maxSlippageBps_, bool paused_) internal {
        require(sizeBps_ > 0 && sizeBps_ <= 10_000, "size");
        require(maxSlippageBps_ <= 2_000, "slippage");
        sizeBps = sizeBps_;
        maxPerTrade = maxPerTrade_;
        maxSlippageBps = maxSlippageBps_;
        paused = paused_;
        emit RulesChanged(sizeBps_, maxPerTrade_, maxSlippageBps_, paused_);
    }
}
