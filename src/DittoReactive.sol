// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { AbstractReactive } from "reactive-lib/base/AbstractReactive.sol";
import { ISystemContract } from "reactive-lib/interfaces/ISystemContract.sol";

/// @title DittoReactive
/// @notice Lives on Reactive Network (Lasna). Follows one leader wallet on one pool on the origin chain and, for
///         every trade that wallet makes, asks Reactive Network to call the follower's vault on the destination
///         chain. No bot, no server: the subscription filters on the leader's address (topic1), so other traders'
///         swaps never reach this contract and cost nothing.
contract DittoReactive is AbstractReactive {
    /// keccak256("Swap(address,bool,uint256,uint256,uint256)") — MiniPool's trade event.
    uint256 public constant SWAP_TOPIC0 = uint256(keccak256("Swap(address,bool,uint256,uint256,uint256)"));
    uint64 public constant CALLBACK_GAS_LIMIT = 600_000;

    address public immutable owner;
    uint256 public immutable originChainId;
    address public immutable originPool;
    address public immutable leader;
    uint256 public immutable destinationChainId;
    address public vault;          // set once, after the vault is deployed with this contract's address
    bool public following = true;  // owner can pause and resume

    event CopyRequested(address indexed leader, bool buy, uint256 amountIn, uint256 amountOut, uint256 originTimestamp, uint256 originBlock, uint256 originTxHash);
    event Following(bool on);

    error NotOwner();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(uint256 originChainId_, address originPool_, address leader_, uint256 destinationChainId_) payable {
        owner = msg.sender;
        originChainId = originChainId_;
        originPool = originPool_;
        leader = leader_;
        destinationChainId = destinationChainId_;
        _subscribe();
    }

    event VaultSet(address vault);

    /// @notice Point the copies at the follower's vault (owner only; can be changed if the vault is redeployed).
    function setVault(address vault_) external onlyOwner {
        vault = vault_;
        emit VaultSet(vault_);
    }

    /// @notice Withdraw REACT this contract holds beyond what it needs (owner only).
    function withdraw(uint256 amount_) external onlyOwner {
        _pay(payable(owner), amount_);
    }

    /// @notice Stop or resume following. Unsubscribing means the network stops charging for the leader's trades.
    function setFollowing(bool on_) external payable onlyOwner {
        if (on_ == following) return;
        following = on_;
        if (on_) {
            _coverDebt();
            _subscribe();
        } else {
            _unsubscribe();
        }
        emit Following(on_);
    }

    /// @notice Anyone may top up and settle this contract's debt so it keeps running.
    function coverDebt() external {
        _coverDebt();
    }

    function react(LogRecord calldata log_) external onlySystem {
        // Filter by falling through (never revert: reverts are still billed).
        if (log_.topic0 != SWAP_TOPIC0 || log_.opCode != 3) return;
        if (log_.chainId != originChainId || log_.contractAddress != originPool) return;
        if (address(uint160(log_.topic1)) != leader || vault == address(0) || !following) return;

        bool buy = log_.topic2 != 0;
        (uint256 amountIn, uint256 amountOut, uint256 ts) = abi.decode(log_.data, (uint256, uint256, uint256));

        bytes memory payload = abi.encodeWithSignature(
            "copy(address,address,bool,uint256,uint256,uint256,uint256,uint256)",
            address(0), // replaced by Reactive Network with this contract's address
            leader,
            buy,
            amountIn,
            amountOut,
            ts,
            log_.blockNumber,
            log_.txHash
        );
        SYSTEM.requestCallbackV_1_0(ISystemContract.CallbackConfiguration_V_1_0({
            chainId: destinationChainId,
            recipient: vault,
            gasLimit: CALLBACK_GAS_LIMIT,
            payload: payload
        }));
        emit CopyRequested(leader, buy, amountIn, amountOut, ts, log_.blockNumber, log_.txHash);
    }

    function _subscribe() internal {
        SYSTEM.subscribe(originChainId, originPool, SWAP_TOPIC0, uint256(uint160(leader)), REACTIVE_IGNORE, REACTIVE_IGNORE);
    }

    function _unsubscribe() internal {
        SYSTEM.unsubscribe(originChainId, originPool, SWAP_TOPIC0, uint256(uint160(leader)), REACTIVE_IGNORE, REACTIVE_IGNORE);
    }
}
