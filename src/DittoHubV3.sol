// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { AbstractCallback } from "reactive-lib/base/AbstractCallback.sol";
import { IPayable } from "reactive-lib/interfaces/IPayable.sol";

interface IPool {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function swap(bool buy, uint256 amountIn, uint256 minOut, address to) external returns (uint256);
}

interface IToken {
    function approve(address spender, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @title DittoHubV3 (routes + copies executed on a Uniswap v4 pool through DittoV4Router; the price guard is the swap's own minimum output)
/// @notice Many followers, one leader. Each follower deposits their own funds and sets their own rules. When
///         Reactive Network reports a leader trade, the hub copies it for every active follower at that
///         follower's size, inside that follower's rules, and records a copy or a skip (with the reason) for each.
///         Only Reactive Network's callback proxy, acting for this hub's own reactive contract, can trigger copies.
contract DittoHubV3 is AbstractCallback {
    struct Rules { uint16 sizeBps; uint16 maxSlippageBps; bool paused; uint256 maxPerTrade; }

    uint256 public constant MAX_FOLLOWERS = 3; // keeps one callback inside the reactive gas limit

    IPool public immutable pool;
    IToken public immutable token0; // quote token (dUSD)
    IToken public immutable token1; // traded asset (dETH)
    address public immutable leader;

    address[] public followers;
    mapping(address => bool) public isFollower;
    mapping(address => Rules) public rules;
    mapping(address => uint256) public bal0;
    mapping(address => uint256) public bal1;
    mapping(uint256 => bool) public seen; // origin tx -> handled once
    address public immutable owner;        // sets which origin markets map to this chain's pool
    mapping(bytes32 => bool) public routed; // keccak(originChainId, originPool) -> same market exists here

    event Joined(address indexed follower);
    event Left(address indexed follower);
    event Deposit(address indexed follower, bool asset, uint256 amount);
    event Withdraw(address indexed follower, bool asset, uint256 amount);
    event RulesSet(address indexed follower, uint16 sizeBps, uint256 maxPerTrade, uint16 maxSlippageBps, bool paused);
    event TradeSeen(uint256 indexed originTxHash, bool buy, uint256 leaderIn, uint256 leaderOut, uint256 originTimestamp, uint256 latencySeconds);
    event Copied(address indexed follower, uint256 indexed originTxHash, bool buy, uint256 copyIn, uint256 copyOut, uint256 latencySeconds);
    event Skipped(address indexed follower, uint256 indexed originTxHash, string reason);
    event TradeNotCopied(uint256 indexed originTxHash, uint256 originChainId, address originPool, string reason, uint256 latencySeconds);
    event Route(uint256 indexed originChainId, address indexed originPool, bool on);

    constructor(address callbackProxy_, address reactiveContract_, address pool_, address leader_)
        payable AbstractCallback(IPayable(payable(callbackProxy_)), reactiveContract_)
    {
        pool = IPool(pool_);
        token0 = IToken(IPool(pool_).token0());
        token1 = IToken(IPool(pool_).token1());
        leader = leader_;
        owner = msg.sender;
    }

    /// @notice Mark an origin market as "the same market exists here" (e.g. dETH/dUSD on Base and on Ethereum).
    function setRoute(uint256 originChainId_, address originPool_, bool on_) external {
        require(msg.sender == owner, "owner");
        routed[keccak256(abi.encode(originChainId_, originPool_))] = on_;
        emit Route(originChainId_, originPool_, on_);
    }

    // ---- followers ----------------------------------------------------------------------------------

    /// @notice Join (if new), set rules and deposit in one call. Approve the hub for `amount0`/`amount1` first.
    function follow(uint16 sizeBps_, uint256 maxPerTrade_, uint16 maxSlippageBps_, uint256 amount0, uint256 amount1) external {
        if (!isFollower[msg.sender]) {
            require(followers.length < MAX_FOLLOWERS, "hub full");
            isFollower[msg.sender] = true;
            followers.push(msg.sender);
            emit Joined(msg.sender);
        }
        _setRules(msg.sender, sizeBps_, maxPerTrade_, maxSlippageBps_, false);
        if (amount0 > 0) _deposit(false, amount0);
        if (amount1 > 0) _deposit(true, amount1);
    }

    function deposit(bool asset, uint256 amount) external {
        require(isFollower[msg.sender], "not following");
        _deposit(asset, amount);
    }

    function setRules(uint16 sizeBps_, uint256 maxPerTrade_, uint16 maxSlippageBps_, bool paused_) external {
        require(isFollower[msg.sender], "not following");
        _setRules(msg.sender, sizeBps_, maxPerTrade_, maxSlippageBps_, paused_);
    }

    function setPaused(bool paused_) external {
        Rules memory r = rules[msg.sender];
        require(isFollower[msg.sender], "not following");
        _setRules(msg.sender, r.sizeBps, r.maxPerTrade, r.maxSlippageBps, paused_);
    }

    function withdraw(bool asset, uint256 amount) public {
        if (asset) { require(bal1[msg.sender] >= amount, "balance"); bal1[msg.sender] -= amount; require(token1.transfer(msg.sender, amount), "transfer"); }
        else { require(bal0[msg.sender] >= amount, "balance"); bal0[msg.sender] -= amount; require(token0.transfer(msg.sender, amount), "transfer"); }
        emit Withdraw(msg.sender, asset, amount);
    }

    /// @notice Withdraw everything and leave, freeing a slot.
    function unfollow() external {
        require(isFollower[msg.sender], "not following");
        if (bal0[msg.sender] > 0) withdraw(false, bal0[msg.sender]);
        if (bal1[msg.sender] > 0) withdraw(true, bal1[msg.sender]);
        isFollower[msg.sender] = false;
        uint256 n = followers.length;
        for (uint256 i; i < n; i++) {
            if (followers[i] == msg.sender) { followers[i] = followers[n - 1]; followers.pop(); break; }
        }
        emit Left(msg.sender);
    }

    function followerCount() external view returns (uint256) { return followers.length; }

    function coverDebt() external { _coverDebt(); }

    // ---- the copy (Reactive Network only) -----------------------------------------------------------

    function copyFrom(
        address reactive_,
        address leader_,
        uint256 originChainId,
        address originPool,
        bool buy,
        uint256 leaderIn,
        uint256 leaderOut,
        uint256 originTimestamp,
        uint256 originTxHash
    ) external onlyServiceProvider onlyCallbackSender(reactive_) {
        if (seen[originTxHash] || leader_ != leader || leaderIn == 0 || leaderOut == 0) return;
        seen[originTxHash] = true;
        uint256 latency = block.timestamp > originTimestamp ? block.timestamp - originTimestamp : 0;
        if (!routed[keccak256(abi.encode(originChainId, originPool))]) {
            emit TradeNotCopied(originTxHash, originChainId, originPool, "token not on this chain", latency);
            return;
        }
        emit TradeSeen(originTxHash, buy, leaderIn, leaderOut, originTimestamp, latency);
        uint256 n = followers.length;
        for (uint256 i; i < n; i++) _copyFor(followers[i], buy, leaderIn, leaderOut, originTxHash, latency);
    }

    function _copyFor(address f, bool buy, uint256 leaderIn, uint256 leaderOut, uint256 originTxHash, uint256 latency) internal {
        Rules memory r = rules[f];
        if (r.paused) return _skip(f, originTxHash, "paused by follower");
        uint256 size = (leaderIn * r.sizeBps) / 10_000;
        if (size > r.maxPerTrade) size = r.maxPerTrade;
        uint256 avail = buy ? bal0[f] : bal1[f];
        if (size > avail) size = avail;
        if (size == 0) return _skip(f, originTxHash, "no funds for this side");
        uint256 fair = (size * leaderOut) / leaderIn;
        uint256 minOut = (fair * (10_000 - r.maxSlippageBps)) / 10_000;
        IToken tIn = buy ? token0 : token1;
        tIn.approve(address(pool), size);
        uint256 out;
        try pool.swap(buy, size, minOut, address(this)) returns (uint256 o) { out = o; }
        catch { tIn.approve(address(pool), 0); return _skip(f, originTxHash, "price moved too far"); }
        if (buy) { bal0[f] -= size; bal1[f] += out; } else { bal1[f] -= size; bal0[f] += out; }
        emit Copied(f, originTxHash, buy, size, out, latency);
    }

    function _skip(address f, uint256 originTxHash, string memory reason) internal {
        emit Skipped(f, originTxHash, reason);
    }

    function _deposit(bool asset, uint256 amount) internal {
        if (asset) { require(token1.transferFrom(msg.sender, address(this), amount), "transfer"); bal1[msg.sender] += amount; }
        else { require(token0.transferFrom(msg.sender, address(this), amount), "transfer"); bal0[msg.sender] += amount; }
        emit Deposit(msg.sender, asset, amount);
    }

    function _setRules(address f, uint16 sizeBps_, uint256 maxPerTrade_, uint16 maxSlippageBps_, bool paused_) internal {
        require(sizeBps_ > 0 && sizeBps_ <= 10_000, "size");
        require(maxSlippageBps_ <= 2_000, "slippage");
        rules[f] = Rules(sizeBps_, maxSlippageBps_, paused_, maxPerTrade_);
        emit RulesSet(f, sizeBps_, maxPerTrade_, maxSlippageBps_, paused_);
    }
}
