// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Test } from "forge-std/Test.sol";
import { TestToken } from "../src/TestToken.sol";
import { MiniPool } from "../src/MiniPool.sol";
import { DittoHub } from "../src/DittoHub.sol";

contract Proxy {
    function deliver(address target, bytes memory payload, address requester) external {
        bytes memory p = payload;
        assembly { mstore(add(p, 36), requester) }
        (bool ok, bytes memory err) = target.call(p);
        if (!ok) assembly { revert(add(err, 32), mload(err)) }
    }
    function debt(address) external pure returns (uint256) { return 0; }
    receive() external payable {}
}

contract DittoHubTest is Test {
    address rc = address(0x5C0);
    address leader = address(0xA11CE);
    address ada = address(0xADA); address bo = address(0xB0B); address cy = address(0xC1);
    TestToken usd; TestToken eth; MiniPool pool; Proxy proxy; DittoHub hub;
    uint256 nonce;

    function setUp() public {
        usd = new TestToken("Ditto USD", "dUSD"); eth = new TestToken("Ditto ETH", "dETH");
        pool = new MiniPool(address(usd), address(eth));
        usd.mint(address(this), 300_000e18); eth.mint(address(this), 100e18);
        usd.approve(address(pool), type(uint256).max); eth.approve(address(pool), type(uint256).max);
        pool.addLiquidity(300_000e18, 100e18);
        proxy = new Proxy();
        hub = new DittoHub(address(proxy), rc, address(pool), leader);
    }

    function _join(address who, uint16 size, uint256 cap, uint16 slip, uint256 a0, uint256 a1) internal {
        usd.mint(who, a0); eth.mint(who, a1);
        vm.startPrank(who);
        usd.approve(address(hub), a0); eth.approve(address(hub), a1);
        hub.follow(size, cap, slip, a0, a1);
        vm.stopPrank();
    }

    function _copy(bool buy, uint256 leaderIn) internal {
        uint256 out = pool.quote(buy, leaderIn);
        bytes memory p = abi.encodeWithSignature("copy(address,address,bool,uint256,uint256,uint256,uint256,uint256)", address(0), leader, buy, leaderIn, out, block.timestamp, 1, ++nonce);
        proxy.deliver(address(hub), p, rc);
    }

    function test_eachFollowerCopiesAtTheirOwnSize() public {
        _join(ada, 5_000, 1_000e18, 100, 500e18, 0);
        _join(bo, 10_000, 1_000e18, 100, 500e18, 0);
        _copy(true, 100e18);
        assertEq(hub.bal0(ada), 450e18);
        assertEq(hub.bal0(bo), 400e18);
        assertGt(hub.bal1(ada), 0);
        assertGt(hub.bal1(bo), hub.bal1(ada));
    }

    function test_capAndFundsLimitTheCopy() public {
        _join(ada, 10_000, 20e18, 500, 500e18, 0);
        _join(bo, 10_000, 1_000e18, 500, 30e18, 0);
        _copy(true, 100e18);
        assertEq(hub.bal0(ada), 480e18); // capped at 20
        assertEq(hub.bal0(bo), 0);       // only had 30
    }

    function test_pausedFollowerIsSkippedOthersCopy() public {
        _join(ada, 5_000, 1_000e18, 100, 500e18, 0);
        _join(bo, 5_000, 1_000e18, 100, 500e18, 0);
        vm.prank(ada); hub.setPaused(true);
        _copy(true, 100e18);
        assertEq(hub.bal0(ada), 500e18);
        assertEq(hub.bal0(bo), 450e18);
    }

    function test_tightPriceGuardSkipsLooseOneCopies() public {
        _join(ada, 10_000, 1_000e18, 0, 500e18, 0);    // 0% slippage: the second copy in the same call gets a worse price
        _join(bo, 10_000, 1_000e18, 1_000, 500e18, 0); // 10%
        // move ada to the back so bo trades first and moves the price
        vm.prank(ada); hub.unfollow();
        _join(ada, 10_000, 1_000e18, 0, 500e18, 0);
        _copy(true, 200e18);
        assertLt(hub.bal0(bo), 500e18);
        assertEq(hub.bal0(ada), 500e18);
    }

    function test_sellsUseTheAssetBalance() public {
        _join(ada, 5_000, 1_000e18, 100, 0, 1e18);
        _copy(false, 0.2e18);
        assertEq(hub.bal1(ada), 0.9e18);
        assertGt(hub.bal0(ada), 0);
    }

    function test_noDoubleCopy() public {
        _join(ada, 5_000, 1_000e18, 100, 500e18, 0);
        uint256 out = pool.quote(true, 100e18);
        bytes memory p = abi.encodeWithSignature("copy(address,address,bool,uint256,uint256,uint256,uint256,uint256)", address(0), leader, true, 100e18, out, block.timestamp, 1, 77);
        proxy.deliver(address(hub), p, rc);
        proxy.deliver(address(hub), p, rc);
        assertEq(hub.bal0(ada), 450e18);
    }

    function test_onlyReactiveCanTriggerCopies() public {
        _join(ada, 5_000, 1_000e18, 100, 500e18, 0);
        vm.expectRevert();
        hub.copy(rc, leader, true, 100e18, 1e16, block.timestamp, 1, 1); // not via the proxy
        bytes memory p = abi.encodeWithSignature("copy(address,address,bool,uint256,uint256,uint256,uint256,uint256)", address(0), leader, true, 100e18, 1e16, block.timestamp, 1, 2);
        vm.expectRevert();
        proxy.deliver(address(hub), p, address(0xBAD)); // via the proxy, but another reactive contract
    }

    function test_withdrawAndUnfollowReturnFunds() public {
        _join(ada, 5_000, 1_000e18, 100, 500e18, 0);
        _copy(true, 100e18);
        uint256 e = hub.bal1(ada);
        vm.prank(ada); hub.unfollow();
        assertEq(usd.balanceOf(ada), 450e18);
        assertEq(eth.balanceOf(ada), e);
        assertEq(hub.followerCount(), 0);
    }

    function test_nobodyCanTakeAnotherFollowersFunds() public {
        _join(ada, 5_000, 1_000e18, 100, 500e18, 0);
        vm.prank(bo);
        vm.expectRevert();
        hub.withdraw(false, 1);
    }

    function test_hubIsCappedAtThreeFollowersAndGasFitsTheCallback() public {
        address[3] memory fs = [ada, bo, cy];
        for (uint256 i; i < 3; i++) _join(fs[i], 5_000, 1_000e18, 300, 500e18, 0);
        usd.mint(address(0xF1), 1e18);
        vm.startPrank(address(0xF1)); usd.approve(address(hub), 1e18);
        vm.expectRevert(bytes("hub full")); hub.follow(5_000, 1e18, 100, 1e18, 0);
        vm.stopPrank();
        uint256 g = gasleft();
        _copy(true, 100e18);
        assertLt(g - gasleft(), 400_000); // DittoReactive asks for 600k; the proxy keeps ~130k back
    }
}
