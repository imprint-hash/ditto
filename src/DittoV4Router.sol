// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { IPoolManager } from "v4-core/interfaces/IPoolManager.sol";
import { IUnlockCallback } from "v4-core/interfaces/callback/IUnlockCallback.sol";
import { IHooks } from "v4-core/interfaces/IHooks.sol";
import { PoolKey } from "v4-core/types/PoolKey.sol";
import { Currency } from "v4-core/types/Currency.sol";
import { BalanceDelta, BalanceDeltaLibrary } from "v4-core/types/BalanceDelta.sol";
import { SwapParams } from "v4-core/types/PoolOperation.sol";

interface IERC20T {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @title DittoV4Router
/// @notice A thin exact-input router for one Uniswap v4 pool (quote token / asset, no hook). Every trade settles
///         in Uniswap v4's PoolManager. The router exists for one reason: Uniswap's own Swap event names the
///         contract that called the PoolManager, not the wallet that traded, and a copy-trader has to follow a
///         wallet. So the router emits `Swap(trader indexed, buy indexed, amountIn, amountOut, timestamp)`
///         with the real trader, which a Reactive contract can subscribe to with the trader as a topic filter.
contract DittoV4Router is IUnlockCallback {
    using BalanceDeltaLibrary for BalanceDelta;

    uint160 internal constant MIN_SQRT_PRICE = 4295128739;
    uint160 internal constant MAX_SQRT_PRICE = 1461446703485210103287273052203988822378723970342;

    IPoolManager public immutable poolManager;
    address public immutable token0; // quote token (dUSD), whatever Uniswap's currency order is
    address public immutable token1; // traded asset (dETH)
    uint24 public immutable fee;
    int24 public immutable tickSpacing;
    bool internal immutable quoteIsCurrency0;

    event Swap(address indexed trader, bool indexed buy, uint256 amountIn, uint256 amountOut, uint256 timestamp);

    struct Job { address payer; address to; bool buy; uint256 amountIn; uint256 minOut; }

    constructor(address poolManager_, address quote_, address asset_, uint24 fee_, int24 tickSpacing_) {
        poolManager = IPoolManager(poolManager_);
        token0 = quote_;
        token1 = asset_;
        fee = fee_;
        tickSpacing = tickSpacing_;
        quoteIsCurrency0 = quote_ < asset_;
    }

    function poolKey() public view returns (PoolKey memory) {
        (address c0, address c1) = quoteIsCurrency0 ? (token0, token1) : (token1, token0);
        return PoolKey(Currency.wrap(c0), Currency.wrap(c1), fee, tickSpacing, IHooks(address(0)));
    }

    /// @notice buy = pay `amountIn` of the quote token for the asset; sell = pay the asset for the quote token.
    ///         Reverts if the output is below `minOut`.
    function swap(bool buy, uint256 amountIn, uint256 minOut, address to) external returns (uint256 out) {
        require(amountIn > 0 && amountIn < uint256(uint128(type(int128).max)), "amount");
        out = abi.decode(poolManager.unlock(abi.encode(Job(msg.sender, to, buy, amountIn, minOut))), (uint256));
        emit Swap(msg.sender, buy, amountIn, out, block.timestamp);
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        require(msg.sender == address(poolManager), "only PoolManager");
        Job memory j = abi.decode(data, (Job));
        address tokenIn = j.buy ? token0 : token1;
        address tokenOut = j.buy ? token1 : token0;
        bool zeroForOne = tokenIn < tokenOut;
        BalanceDelta d = poolManager.swap(
            poolKey(),
            SwapParams({ zeroForOne: zeroForOne, amountSpecified: -int256(j.amountIn), sqrtPriceLimitX96: zeroForOne ? MIN_SQRT_PRICE + 1 : MAX_SQRT_PRICE - 1 }),
            ""
        );
        int128 a0 = d.amount0(); int128 a1 = d.amount1();
        int128 inDelta = zeroForOne ? a0 : a1;
        int128 outDelta = zeroForOne ? a1 : a0;
        uint256 paid = uint256(int256(-inDelta));
        uint256 got = uint256(int256(outDelta));
        require(got >= j.minOut, "slippage");
        // Pay what the pool took, straight from the trader, then hand the output to the recipient.
        poolManager.sync(Currency.wrap(tokenIn));
        require(IERC20T(tokenIn).transferFrom(j.payer, address(poolManager), paid), "pay");
        poolManager.settle();
        poolManager.take(Currency.wrap(tokenOut), j.to, got);
        return abi.encode(got);
    }
}
