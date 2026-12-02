// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { AbstractReactive } from "reactive-lib/base/AbstractReactive.sol";
import { ISystemContract } from "reactive-lib/interfaces/ISystemContract.sol";

/// @title DittoReactiveV2
/// @notice Follows one leader wallet on several pools across several origin chains (e.g. Base Sepolia and
///         Ethereum Sepolia). Each subscription filters on the leader's address, so other traders cost nothing.
///         Every leader swap becomes one callback to the copy hub, carrying the origin chain and pool so the hub
///         can decide whether that market exists on the destination chain.
contract DittoReactiveV2 is AbstractReactive {
    uint256 public constant SWAP_TOPIC0 = uint256(keccak256("Swap(address,bool,uint256,uint256,uint256)"));

    address public immutable owner;
    address public immutable leader;
    uint256 public immutable destinationChainId;
    address public hub;
    uint64 public callbackGasLimit = 800_000;
    bool public following = true;

    struct Watch { uint256 chainId; address pool; }
    Watch[] public watches;
    mapping(bytes32 => bool) public watching;

    event Watching(uint256 indexed chainId, address indexed pool);
    event CopyRequested(uint256 indexed originChainId, address indexed originPool, bool buy, uint256 amountIn, uint256 amountOut, uint256 originTimestamp, uint256 originTxHash);
    event HubSet(address hub);
    event Following(bool on);

    error NotOwner();
    modifier onlyOwner() { if (msg.sender != owner) revert NotOwner(); _; }

    constructor(address leader_, uint256 destinationChainId_) payable {
        owner = msg.sender;
        leader = leader_;
        destinationChainId = destinationChainId_;
    }

    /// @notice Start following the leader on another pool (any chain Reactive monitors).
    function watch(uint256 chainId_, address pool_) external onlyOwner {
        bytes32 k = keccak256(abi.encode(chainId_, pool_));
        require(!watching[k], "already");
        watching[k] = true;
        watches.push(Watch(chainId_, pool_));
        if (following) SYSTEM.subscribe(chainId_, pool_, SWAP_TOPIC0, uint256(uint160(leader)), REACTIVE_IGNORE, REACTIVE_IGNORE);
        emit Watching(chainId_, pool_);
    }

    function watchCount() external view returns (uint256) { return watches.length; }

    function setHub(address hub_) external onlyOwner { hub = hub_; emit HubSet(hub_); }

    function setCallbackGasLimit(uint64 gas_) external onlyOwner { require(gas_ >= 100_000, "low"); callbackGasLimit = gas_; }

    /// @notice Stop or resume following everywhere (unsubscribing stops all charges).
    function setFollowing(bool on_) external payable onlyOwner {
        if (on_ == following) return;
        following = on_;
        if (on_) _coverDebt();
        for (uint256 i; i < watches.length; i++) {
            Watch memory w = watches[i];
            if (on_) SYSTEM.subscribe(w.chainId, w.pool, SWAP_TOPIC0, uint256(uint160(leader)), REACTIVE_IGNORE, REACTIVE_IGNORE);
            else SYSTEM.unsubscribe(w.chainId, w.pool, SWAP_TOPIC0, uint256(uint160(leader)), REACTIVE_IGNORE, REACTIVE_IGNORE);
        }
        emit Following(on_);
    }

    function coverDebt() external { _coverDebt(); }
    function withdraw(uint256 amount_) external onlyOwner { _pay(payable(owner), amount_); }

    function react(LogRecord calldata log_) external onlySystem {
        if (log_.topic0 != SWAP_TOPIC0 || log_.opCode != 3) return;
        if (!watching[keccak256(abi.encode(log_.chainId, log_.contractAddress))]) return;
        if (address(uint160(log_.topic1)) != leader || hub == address(0) || !following) return;
        bool buy = log_.topic2 != 0;
        (uint256 amountIn, uint256 amountOut, uint256 ts) = abi.decode(log_.data, (uint256, uint256, uint256));
        bytes memory payload = abi.encodeWithSignature(
            "copyFrom(address,address,uint256,address,bool,uint256,uint256,uint256,uint256)",
            address(0), leader, log_.chainId, log_.contractAddress, buy, amountIn, amountOut, ts, log_.txHash
        );
        SYSTEM.requestCallbackV_1_0(ISystemContract.CallbackConfiguration_V_1_0({
            chainId: destinationChainId, recipient: hub, gasLimit: callbackGasLimit, payload: payload
        }));
        emit CopyRequested(log_.chainId, log_.contractAddress, buy, amountIn, amountOut, ts, log_.txHash);
    }
}
