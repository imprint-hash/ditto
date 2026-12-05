// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Test, Vm } from "forge-std/Test.sol";
import { TestToken } from "../src/TestToken.sol";
import { DittoCopyHook } from "../src/DittoCopyHook.sol";
import { IPoolManager } from "v4-core/interfaces/IPoolManager.sol";
import { IHooks } from "v4-core/interfaces/IHooks.sol";
import { PoolKey } from "v4-core/types/PoolKey.sol";
import { Currency } from "v4-core/types/Currency.sol";
import { ModifyLiquidityParams, SwapParams } from "v4-core/types/PoolOperation.sol";
import { toBalanceDelta } from "v4-core/types/BalanceDelta.sol";

interface IModifyLiquidityHelper {
    function modifyLiquidity(PoolKey memory key, ModifyLiquidityParams memory params, bytes memory hookData) external payable returns (int256);
}
interface IPoolSwapTest {
    struct TestSettings { bool takeClaims; bool settleUsingBurn; }
    function swap(PoolKey memory key, SwapParams memory params, TestSettings memory s, bytes memory hookData) external payable returns (int256);
}
interface IUniversalRouter { function execute(bytes calldata commands, bytes[] calldata inputs, uint256 deadline) external payable; }
interface IPermit2 { function approve(address token, address spender, uint160 amount, uint48 expiration) external; }

struct ExactInputSingleParams { PoolKey poolKey; bool zeroForOne; uint128 amountIn; uint128 amountOutMinimum; bytes hookData; }

/// Runs against Uniswap's real v4 deployments on Base Sepolia (forked): PoolManager, the PoolSwapTest router and
/// the Universal Router (the router the Uniswap app uses). The leader trades with them, not with a Ditto router.
contract DittoCopyHookForkTest is Test {
    address constant POOL_MANAGER = 0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408;
    address constant LIQ_HELPER = 0x37429cD17Cb1454C34E7F50b09725202Fd533039;
    address constant SWAP_TEST = 0x8B5bcC363ddE2614281aD875bad385E0A785D3B9;
    address constant UNIVERSAL_ROUTER = 0x492E6456D9528771018DeB9E87ef7750EF184104;
    address constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    bytes32 constant SWAP_TOPIC = keccak256("Swap(address,bool,uint256,uint256,uint256)");

    address leader = address(0xA11CE);
    TestToken usd; TestToken eth; DittoCopyHook hook; PoolKey key;

    function setUp() public {
        vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC", string("https://sepolia.base.org")));
        usd = new TestToken("Ditto USD", "dUSD"); eth = new TestToken("Ditto ETH", "dETH");
        // A hook's permissions are read from its address: only the afterSwap bit (1 << 6) is set.
        address at = address(uint160(0xD1770000000000000000000000000000000000) << 16 | uint160(1 << 6));
        deployCodeTo("DittoCopyHook.sol:DittoCopyHook", abi.encode(POOL_MANAGER, address(usd), address(eth)), at);
        hook = DittoCopyHook(at);
        (address c0, address c1) = address(usd) < address(eth) ? (address(usd), address(eth)) : (address(eth), address(usd));
        key = PoolKey(Currency.wrap(c0), Currency.wrap(c1), 3000, 60, IHooks(at));
        uint160 sqrtP = address(usd) < address(eth) ? 1446501726624926496477173928 : 4339505179874779489431521786241;
        IPoolManager(POOL_MANAGER).initialize(key, sqrtP);
        usd.mint(address(this), 400_000e18); eth.mint(address(this), 200e18);
        usd.approve(LIQ_HELPER, type(uint256).max); eth.approve(LIQ_HELPER, type(uint256).max);
        IModifyLiquidityHelper(LIQ_HELPER).modifyLiquidity(key, ModifyLiquidityParams(-887220, 887220, int256(5477e18), bytes32(0)), "");
    }

    function _found(Vm.Log[] memory logs, bool buy) internal view returns (uint256 amountIn, uint256 amountOut) {
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter == address(hook) && logs[i].topics[0] == SWAP_TOPIC
                && logs[i].topics[1] == bytes32(uint256(uint160(leader))) && logs[i].topics[2] == bytes32(uint256(buy ? 1 : 0))) {
                (amountIn, amountOut,) = abi.decode(logs[i].data, (uint256, uint256, uint256));
            }
        }
    }

    function test_uniswapTestRouterSwapNamesTheWallet() public {
        usd.mint(leader, 60e18);
        vm.startPrank(leader, leader);
        usd.approve(SWAP_TEST, 60e18);
        bool zeroForOne = address(usd) < address(eth);
        vm.recordLogs();
        IPoolSwapTest(SWAP_TEST).swap(key, SwapParams(zeroForOne, -60e18, zeroForOne ? 4295128740 : 1461446703485210103287273052203988822378723970341), IPoolSwapTest.TestSettings(false, false), "");
        vm.stopPrank();
        (uint256 amountIn, uint256 amountOut) = _found(vm.getRecordedLogs(), true);
        assertEq(amountIn, 60e18, "buy of 60 dUSD reported");
        assertEq(amountOut, eth.balanceOf(leader), "reported output = what the leader received");
        assertApproxEqRel(amountOut, 0.02e18, 0.01e18);
    }

    function test_universalRouterSwapNamesTheWallet() public {
        eth.mint(leader, 1e18);
        vm.startPrank(leader, leader);
        eth.approve(PERMIT2, type(uint256).max);
        IPermit2(PERMIT2).approve(address(eth), UNIVERSAL_ROUTER, type(uint160).max, uint48(block.timestamp + 1 days));
        bool zeroForOne = address(eth) < address(usd); // selling dETH
        bytes[] memory params = new bytes[](3);
        params[0] = abi.encode(ExactInputSingleParams(key, zeroForOne, 0.01e18, 0, ""));
        params[1] = abi.encode(address(eth), uint256(0.01e18)); // SETTLE_ALL
        params[2] = abi.encode(address(usd), uint256(0));       // TAKE_ALL
        bytes[] memory inputs = new bytes[](1);
        inputs[0] = abi.encode(abi.encodePacked(uint8(0x06), uint8(0x0c), uint8(0x0f)), params);
        vm.recordLogs();
        IUniversalRouter(UNIVERSAL_ROUTER).execute(hex"10", inputs, block.timestamp + 60); // V4_SWAP
        vm.stopPrank();
        (uint256 amountIn, uint256 amountOut) = _found(vm.getRecordedLogs(), false);
        assertEq(amountIn, 0.01e18, "sell of 0.01 dETH reported");
        assertEq(amountOut, usd.balanceOf(leader), "reported output = what the leader received");
        assertApproxEqRel(amountOut, 29.9e18, 0.01e18);
    }

    function test_onlyThePoolManagerCanCallTheHook() public {
        vm.expectRevert(DittoCopyHook.NotPoolManager.selector);
        hook.afterSwap(address(this), key, SwapParams(true, -1, 0), toBalanceDelta(0, 0), "");
    }

    function test_otherPoolsUsingTheHookAreIgnored() public {
        TestToken scam = new TestToken("Scam", "SCAM");
        (address c0, address c1) = address(usd) < address(scam) ? (address(usd), address(scam)) : (address(scam), address(usd));
        PoolKey memory other = PoolKey(Currency.wrap(c0), Currency.wrap(c1), 3000, 60, IHooks(address(hook)));
        IPoolManager(POOL_MANAGER).initialize(other, 79228162514264337593543950336);
        usd.mint(address(this), 1000e18); scam.mint(address(this), 1000e18);
        usd.approve(LIQ_HELPER, type(uint256).max); scam.approve(LIQ_HELPER, type(uint256).max);
        IModifyLiquidityHelper(LIQ_HELPER).modifyLiquidity(other, ModifyLiquidityParams(-600, 600, int256(100e18), bytes32(0)), "");
        usd.mint(leader, 1e18);
        vm.startPrank(leader, leader); usd.approve(SWAP_TEST, 1e18);
        bool z = address(usd) < address(scam);
        vm.recordLogs();
        IPoolSwapTest(SWAP_TEST).swap(other, SwapParams(z, -1e18, z ? 4295128740 : 1461446703485210103287273052203988822378723970341), IPoolSwapTest.TestSettings(false, false), "");
        vm.stopPrank();
        (uint256 a,) = _found(vm.getRecordedLogs(), true);
        assertEq(a, 0, "a swap in someone else's pool is not reported as the leader's");
    }
}
