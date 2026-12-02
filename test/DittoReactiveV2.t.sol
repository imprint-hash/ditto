// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Test } from "forge-std/Test.sol";
import { DittoReactiveV2 } from "../src/DittoReactiveV2.sol";
import { IReactive } from "reactive-lib/interfaces/IReactive.sol";
import { MockSystem } from "./Ditto.t.sol";

contract DittoReactiveV2Test is Test {
    address constant SYSTEM = 0x8888888888888888888888888888888888888888;
    address leader = address(0xA11CE);
    address basePool = address(0xBA5E); address ethPool = address(0xE7E); address memePool = address(0x3E3E);
    DittoReactiveV2 rc;

    function setUp() public {
        vm.etch(SYSTEM, address(new MockSystem()).code);
        rc = new DittoReactiveV2(leader, 1301);
        rc.watch(84532, basePool);
        rc.watch(11155111, ethPool);
        rc.watch(84532, memePool);
        rc.setHub(address(0x4B));
    }

    function _log(uint256 chainId, address pool, address trader) internal view returns (IReactive.LogRecord memory) {
        return IReactive.LogRecord(chainId, pool, rc.SWAP_TOPIC0(), uint256(uint160(trader)), 1, 0, abi.encode(60e18, 2e16, block.timestamp), 1, 3, 0, 0xABC, 0);
    }

    function test_subscribesToTheLeaderOnEveryWatchedPool() public view {
        assertEq(MockSystem(payable(SYSTEM)).subCount(), 3);
        (uint256 c, address p, , uint256 t1) = MockSystem(payable(SYSTEM)).subs(1);
        assertEq(c, 11155111); assertEq(p, ethPool); assertEq(t1, uint256(uint160(leader)));
    }

    function test_tradesOnBothChainsBecomeCallbacksCarryingTheirOrigin() public {
        { IReactive.LogRecord memory l = _log(84532, basePool, leader); vm.prank(SYSTEM); rc.react(l); }
        { IReactive.LogRecord memory l = _log(11155111, ethPool, leader); vm.prank(SYSTEM); rc.react(l); }
        assertEq(MockSystem(payable(SYSTEM)).callbacks(), 2);
        bytes memory p = MockSystem(payable(SYSTEM)).lastPayload();
        (, , uint256 originChain, address originPool) = abi.decode(_strip(p), (address, address, uint256, address));
        assertEq(originChain, 11155111); assertEq(originPool, ethPool);
    }

    function test_unwatchedPoolsAndOtherTradersAreIgnored() public {
        { IReactive.LogRecord memory l = _log(84532, address(0xDEAD), leader); vm.prank(SYSTEM); rc.react(l); }
        { IReactive.LogRecord memory l = _log(84532, basePool, address(0xBAD)); vm.prank(SYSTEM); rc.react(l); }
        assertEq(MockSystem(payable(SYSTEM)).callbacks(), 0);
    }

    function test_onlyOwnerWatchesAndOnlySystemReacts() public {
        vm.prank(address(0xBAD)); vm.expectRevert(); rc.watch(1, address(1));
        { IReactive.LogRecord memory l = _log(84532, basePool, leader); vm.prank(address(0xBAD)); vm.expectRevert(); rc.react(l); }
    }

    function test_unfollowUnsubscribesEverywhere() public {
        rc.setFollowing(false);
        assertEq(MockSystem(payable(SYSTEM)).unsubs(), 3);
    }

    function _strip(bytes memory p) internal pure returns (bytes memory out) {
        out = new bytes(p.length - 4);
        for (uint256 i; i < out.length; i++) out[i] = p[i + 4];
    }
}
