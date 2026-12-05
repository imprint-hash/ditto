// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { IHooks } from "v4-core/interfaces/IHooks.sol";
import { IPoolManager } from "v4-core/interfaces/IPoolManager.sol";
import { Hooks } from "v4-core/libraries/Hooks.sol";
import { PoolKey } from "v4-core/types/PoolKey.sol";
import { Currency } from "v4-core/types/Currency.sol";
import { BalanceDelta, BalanceDeltaLibrary } from "v4-core/types/BalanceDelta.sol";
import { BeforeSwapDelta } from "v4-core/types/BeforeSwapDelta.sol";
import { ModifyLiquidityParams, SwapParams } from "v4-core/types/PoolOperation.sol";

/// @title DittoCopyHook
/// @notice A Uniswap v4 hook that makes a pool copy-tradable with no special router. Uniswap's own Swap event
///         names whichever contract called the PoolManager (the Universal Router, a test router, an aggregator),
///         never the wallet that traded. After every swap in its pool this hook emits
///         `Swap(trader indexed, buy indexed, amountIn, amountOut, timestamp)` with trader = the wallet that
///         signed the transaction (tx.origin). A Reactive contract subscribes to that event, filtered to one
///         leader. The leader trades with any router, including the one the Uniswap app uses.
/// @dev    Only the afterSwap permission is used, so the hook's address must end in exactly that flag bit.
///         It never changes the swap (no deltas, no fees). Limitation: for a smart-contract wallet that trades
///         through a bundler, tx.origin is the bundler, so such a leader is not followed.
contract DittoCopyHook is IHooks {
    using BalanceDeltaLibrary for BalanceDelta;

    IPoolManager public immutable poolManager;
    address public immutable quote; // dUSD: paying it in is a buy
    address public immutable asset; // dETH

    event Swap(address indexed trader, bool indexed buy, uint256 amountIn, uint256 amountOut, uint256 timestamp);

    error NotPoolManager();
    error HookNotImplemented();

    constructor(IPoolManager poolManager_, address quote_, address asset_) {
        poolManager = poolManager_;
        quote = quote_;
        asset = asset_;
        Hooks.validateHookPermissions(IHooks(address(this)), Hooks.Permissions({
            beforeInitialize: false, afterInitialize: false, beforeAddLiquidity: false, afterAddLiquidity: false,
            beforeRemoveLiquidity: false, afterRemoveLiquidity: false, beforeSwap: false, afterSwap: true,
            beforeDonate: false, afterDonate: false, beforeSwapReturnDelta: false, afterSwapReturnDelta: false,
            afterAddLiquidityReturnDelta: false, afterRemoveLiquidityReturnDelta: false
        }));
    }

    function afterSwap(address, PoolKey calldata key, SwapParams calldata params, BalanceDelta delta, bytes calldata)
        external
        returns (bytes4, int128)
    {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
        address c0 = Currency.unwrap(key.currency0);
        address c1 = Currency.unwrap(key.currency1);
        // Anyone can attach a hook to a new pool; only this hook's own market (quote/asset) is reported.
        if ((c0 == quote && c1 == asset) || (c0 == asset && c1 == quote)) {
            int128 a0 = delta.amount0();
            int128 a1 = delta.amount1();
            // The swapper pays the input side (negative delta) and receives the output side (positive delta).
            (int128 inD, int128 outD) = params.zeroForOne ? (a0, a1) : (a1, a0);
            address tokenIn = params.zeroForOne ? c0 : c1;
            if (inD < 0 && outD > 0) {
                emit Swap(tx.origin, tokenIn == quote, uint256(int256(-inD)), uint256(int256(outD)), block.timestamp);
            }
        }
        return (IHooks.afterSwap.selector, 0);
    }

    // ---- every other hook point is switched off by the address bits; the PoolManager never calls them ----
    function beforeInitialize(address, PoolKey calldata, uint160) external pure returns (bytes4) { revert HookNotImplemented(); }
    function afterInitialize(address, PoolKey calldata, uint160, int24) external pure returns (bytes4) { revert HookNotImplemented(); }
    function beforeAddLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata) external pure returns (bytes4) { revert HookNotImplemented(); }
    function afterAddLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, BalanceDelta, BalanceDelta, bytes calldata) external pure returns (bytes4, BalanceDelta) { revert HookNotImplemented(); }
    function beforeRemoveLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata) external pure returns (bytes4) { revert HookNotImplemented(); }
    function afterRemoveLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, BalanceDelta, BalanceDelta, bytes calldata) external pure returns (bytes4, BalanceDelta) { revert HookNotImplemented(); }
    function beforeSwap(address, PoolKey calldata, SwapParams calldata, bytes calldata) external pure returns (bytes4, BeforeSwapDelta, uint24) { revert HookNotImplemented(); }
    function beforeDonate(address, PoolKey calldata, uint256, uint256, bytes calldata) external pure returns (bytes4) { revert HookNotImplemented(); }
    function afterDonate(address, PoolKey calldata, uint256, uint256, bytes calldata) external pure returns (bytes4) { revert HookNotImplemented(); }
}
