// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

interface IERC20Min {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address who) external view returns (uint256);
}

/// @title MiniPool
/// @notice A constant-product (x*y=k) pool with a 0.3% fee, deployed on each testnet because public
///         testnet DEX pools are empty. It emits one `Swap` event per trade, with the trader indexed so a
///         reactive contract can follow exactly one wallet.
contract MiniPool {
    IERC20Min public immutable token0; // the quote token (dUSD)
    IERC20Min public immutable token1; // the traded asset (dETH)
    uint256 public reserve0;
    uint256 public reserve1;

    /// @param trader     wallet that traded (indexed: the follow key)
    /// @param buy        true = paid token0 for token1, false = sold token1 for token0
    /// @param amountIn   amount paid in
    /// @param amountOut  amount received
    /// @param timestamp  block timestamp of the trade (used to measure copy latency)
    event Swap(address indexed trader, bool indexed buy, uint256 amountIn, uint256 amountOut, uint256 timestamp);
    event Sync(uint256 reserve0, uint256 reserve1);

    constructor(address token0_, address token1_) {
        token0 = IERC20Min(token0_);
        token1 = IERC20Min(token1_);
    }

    /// @notice Add liquidity at any ratio (testnet only; no LP tokens).
    function addLiquidity(uint256 amount0, uint256 amount1) external {
        require(token0.transferFrom(msg.sender, address(this), amount0), "t0");
        require(token1.transferFrom(msg.sender, address(this), amount1), "t1");
        _sync();
    }

    function quote(bool buy, uint256 amountIn) public view returns (uint256) {
        (uint256 rIn, uint256 rOut) = buy ? (reserve0, reserve1) : (reserve1, reserve0);
        uint256 inWithFee = amountIn * 997;
        return (inWithFee * rOut) / (rIn * 1000 + inWithFee);
    }

    /// @notice Swap `amountIn` and send the output to `to`. Reverts if the output is below `minOut`.
    function swap(bool buy, uint256 amountIn, uint256 minOut, address to) external returns (uint256 out) {
        require(amountIn > 0, "zero");
        out = quote(buy, amountIn);
        require(out >= minOut, "slippage");
        (IERC20Min tIn, IERC20Min tOut) = buy ? (token0, token1) : (token1, token0);
        require(tIn.transferFrom(msg.sender, address(this), amountIn), "in");
        require(tOut.transfer(to, out), "out");
        _sync();
        emit Swap(msg.sender, buy, amountIn, out, block.timestamp);
    }

    function _sync() internal {
        reserve0 = token0.balanceOf(address(this));
        reserve1 = token1.balanceOf(address(this));
        emit Sync(reserve0, reserve1);
    }
}
