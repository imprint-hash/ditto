// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Test, Vm } from "forge-std/Test.sol";
import { TestToken } from "../src/TestToken.sol";
import { DittoV4Router } from "../src/DittoV4Router.sol";
import { DittoHubV3 } from "../src/DittoHubV3.sol";
import { IPoolManager } from "v4-core/interfaces/IPoolManager.sol";
import { PoolKey } from "v4-core/types/PoolKey.sol";
import { ModifyLiquidityParams } from "v4-core/types/PoolOperation.sol";

interface IModifyLiquidityHelper {
    function modifyLiquidity(PoolKey memory key, ModifyLiquidityParams memory params, bytes memory hookData) external payable returns (int256);
}

contract ProxyMock {
    function deliver(address target, bytes memory payload, address requester) external {
        bytes memory p = payload;
        assembly { mstore(add(p, 36), requester) }
        (bool ok, bytes memory err) = target.call(p);
        if (!ok) assembly { revert(add(err, 32), mload(err)) }
    }
    function debt(address) external pure returns (uint256) { return 0; }
    receive() external payable {}
}

/// Runs against the real Uniswap v4 PoolManager deployed on Unichain Sepolia (forked).
contract DittoV4ForkTest is Test {
    address constant POOL_MANAGER = 0x00B036B58a818B1BC34d502D3fE730Db729e62AC;
    address constant LIQ_HELPER = 0x5fa728C0A5cfd51BEe4B060773f50554c0C8A7AB; // Uniswap's PoolModifyLiquidityTest
    address leader = address(0xA11CE); address ada = address(0xADA); address rc = address(0x5C0);
    TestToken usd; TestToken eth; DittoV4Router router; DittoHubV3 hub; ProxyMock proxy;

    function setUp() public {
        vm.createSelectFork(vm.envOr("UNICHAIN_SEPOLIA_RPC", string("https://sepolia.unichain.org")));
        usd = new TestToken("Ditto USD", "dUSD"); eth = new TestToken("Ditto ETH", "dETH");
        router = new DittoV4Router(POOL_MANAGER, address(usd), address(eth), 3000, 60);
        PoolKey memory key = router.poolKey();
        uint160 sqrtP = address(usd) < address(eth) ? 1446501726624926496477173928 : 4339505179874779489431521786241;
        IPoolManager(POOL_MANAGER).initialize(key, sqrtP);
        usd.mint(address(this), 400_000e18); eth.mint(address(this), 200e18);
        usd.approve(LIQ_HELPER, type(uint256).max); eth.approve(LIQ_HELPER, type(uint256).max);
        IModifyLiquidityHelper(LIQ_HELPER).modifyLiquidity(key, ModifyLiquidityParams(-887220, 887220, int256(5477e18), bytes32(0)), "");
        proxy = new ProxyMock();
        hub = new DittoHubV3(address(proxy), rc, address(router), leader);
        hub.setRoute(84532, address(0xBA5E), true);
    }

    function test_swapsSettleInUniswapV4AndNameTheTrader() public {
        usd.mint(leader, 60e18);
        vm.startPrank(leader); usd.approve(address(router), 60e18);
        vm.recordLogs();
        uint256 out = router.swap(true, 60e18, 0, leader);
        vm.stopPrank();
        assertApproxEqRel(out, 0.02e18, 0.01e18); // ~60 / 3000 minus the 0.3% fee
        assertEq(eth.balanceOf(leader), out);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool sawUniswap; bool sawDitto;
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter == POOL_MANAGER) sawUniswap = true;
            if (logs[i].emitter == address(router) && logs[i].topics[1] == bytes32(uint256(uint160(leader)))) sawDitto = true;
        }
        assertTrue(sawUniswap, "Uniswap v4 PoolManager emitted the swap");
        assertTrue(sawDitto, "router names the leader");
    }

    function test_hubCopiesThroughUniswapAndThePriceGuardSkips() public {
        usd.mint(ada, 500e18);
        vm.startPrank(ada); usd.approve(address(hub), 500e18); hub.follow(5_000, 1_000e18, 100, 500e18, 0); vm.stopPrank();
        // A normal copy: leader got the pool price, copier gets about the same.
        uint256 fairOut = 0.0199e18; // what 60 dUSD bought at ~3000
        proxy.deliver(address(hub), abi.encodeWithSignature("copyFrom(address,address,uint256,address,bool,uint256,uint256,uint256,uint256)", address(0), leader, 84532, address(0xBA5E), true, 60e18, fairOut, block.timestamp, 1), rc);
        assertEq(hub.bal0(ada), 470e18);
        assertGt(hub.bal1(ada), 0);
        // The leader reportedly got a much better price than this pool now gives: the copy is refused, funds untouched.
        proxy.deliver(address(hub), abi.encodeWithSignature("copyFrom(address,address,uint256,address,bool,uint256,uint256,uint256,uint256)", address(0), leader, 84532, address(0xBA5E), true, 60e18, 0.03e18, block.timestamp, 2), rc);
        assertEq(hub.bal0(ada), 470e18);
        assertEq(usd.allowance(address(hub), address(router)), 0);
    }
}
