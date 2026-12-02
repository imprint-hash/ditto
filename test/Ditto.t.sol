// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Test } from "forge-std/Test.sol";
import { TestToken } from "../src/TestToken.sol";
import { MiniPool } from "../src/MiniPool.sol";
import { DittoVault } from "../src/DittoVault.sol";
import { DittoReactive } from "../src/DittoReactive.sol";
import { IReactive } from "reactive-lib/interfaces/IReactive.sol";
import { ISystemContract } from "reactive-lib/interfaces/ISystemContract.sol";

/// Stands in for Reactive Network's system contract and a destination callback proxy.
contract MockSystem {
    struct Sub { uint256 chainId; address c; uint256 t0; uint256 t1; }
    Sub[] public subs;
    uint256 public unsubs;
    ISystemContract.CallbackConfiguration_V_1_0 public last;
    uint256 public callbacks;
    function subscribe(uint256 a, address b, uint256 c, uint256 d, uint256, uint256) external { subs.push(Sub(a, b, c, d)); }
    function unsubscribe(uint256, address, uint256, uint256, uint256, uint256) external { unsubs++; }
    function requestCallbackV_1_0(ISystemContract.CallbackConfiguration_V_1_0 memory c) external { last = c; callbacks++; }
    function lastPayload() external view returns (bytes memory) { return last.payload; }
    function debt(address) external pure returns (uint256) { return 0; }
    function subCount() external view returns (uint256) { return subs.length; }
    receive() external payable {}
    /// Deliver a payload the way the callback proxy does: first 160 bits replaced by the requester's address.
    function deliver(address target, bytes memory payload, address requester) external {
        bytes memory p = payload;
        assembly { mstore(add(p, 36), requester) }
        (bool ok, bytes memory err) = target.call(p);
        if (!ok) assembly { revert(add(err, 32), mload(err)) }
    }
}

contract DittoTest is Test {
    address constant SYSTEM = 0x8888888888888888888888888888888888888888;
    address leader = address(0xA11CE);
    address stranger = address(0xBAD);
    TestToken usd; TestToken eth;
    MiniPool originPool; MiniPool copyPool;
    MockSystem proxy;
    DittoReactive rc;
    DittoVault vault;

    function setUp() public {
        vm.etch(SYSTEM, address(new MockSystem()).code);
        usd = new TestToken("Ditto USD", "dUSD");
        eth = new TestToken("Ditto ETH", "dETH");
        originPool = new MiniPool(address(usd), address(eth));
        copyPool = new MiniPool(address(usd), address(eth));
        _seed(originPool); _seed(copyPool);

        rc = new DittoReactive(84532, address(originPool), leader, 1301);
        proxy = new MockSystem();
        vault = new DittoVault(address(proxy), address(rc), address(copyPool), leader, 5_000, 100e18, 100);
        rc.setVault(address(vault));
        usd.mint(address(vault), 1_000e18);
        eth.mint(address(vault), 1e18);
    }

    function _seed(MiniPool p) internal {
        usd.mint(address(this), 300_000e18); eth.mint(address(this), 100e18);
        usd.approve(address(p), type(uint256).max); eth.approve(address(p), type(uint256).max);
        p.addLiquidity(300_000e18, 100e18); // 1 dETH = 3,000 dUSD
    }

    function _leaderTrades(bool buy, uint256 amountIn) internal returns (IReactive.LogRecord memory log) {
        TestToken tin = buy ? usd : eth;
        tin.mint(leader, amountIn);
        vm.startPrank(leader);
        tin.approve(address(originPool), amountIn);
        vm.recordLogs();
        originPool.swap(buy, amountIn, 0, leader);
        vm.stopPrank();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].topics[0] == bytes32(rc.SWAP_TOPIC0())) {
                log = IReactive.LogRecord(84532, address(originPool), uint256(logs[i].topics[0]), uint256(logs[i].topics[1]), uint256(logs[i].topics[2]), 0, logs[i].data, block.number, 3, 0, uint256(keccak256(abi.encode(i, amountIn, buy, block.timestamp))), i);
            }
        }
    }

    function _react(IReactive.LogRecord memory log) internal {
        vm.prank(SYSTEM);
        rc.react(log);
    }

    function _deliver() internal {
        proxy.deliver(address(vault), MockSystem(payable(SYSTEM)).lastPayload(), address(rc));
    }

    function test_subscribesOnlyToTheLeaderOnThePool() public view {
        (uint256 chainId, address c, uint256 t0, uint256 t1) = MockSystem(payable(SYSTEM)).subs(0);
        assertEq(chainId, 84532);
        assertEq(c, address(originPool));
        assertEq(t0, rc.SWAP_TOPIC0());
        assertEq(t1, uint256(uint160(leader)));
    }

    function test_leaderBuyIsCopiedAtFollowerSize() public {
        _react(_leaderTrades(true, 60e18));
        assertEq(MockSystem(payable(SYSTEM)).callbacks(), 1);
        uint256 ethBefore = eth.balanceOf(address(vault));
        _deliver();
        assertEq(vault.copies(), 1);
        assertEq(usd.balanceOf(address(vault)), 1_000e18 - 30e18); // 50% of 60 dUSD
        assertGt(eth.balanceOf(address(vault)), ethBefore);
    }

    function test_sizeIsCappedPerTrade() public {
        _react(_leaderTrades(true, 1_000e18)); // 50% = 500 dUSD, cap 100
        _deliver();
        assertEq(usd.balanceOf(address(vault)), 900e18);
    }

    function test_skipsWhenPriceMovedTooFar() public {
        _react(_leaderTrades(true, 60e18));
        // Someone moves the copy pool's price up 5% before the copy lands.
        usd.mint(address(this), 8_000e18);
        copyPool.swap(true, 8_000e18, 0, address(this));
        _deliver();
        assertEq(vault.copies(), 0);
        assertEq(vault.skips(), 1);
        assertEq(usd.balanceOf(address(vault)), 1_000e18);
    }

    function test_pausedVaultSkips() public {
        vault.setPaused(true);
        _react(_leaderTrades(true, 60e18));
        _deliver();
        assertEq(vault.copies(), 0);
        assertEq(vault.skips(), 1);
    }

    function test_noDoubleCopyOfTheSameTrade() public {
        _react(_leaderTrades(true, 60e18));
        bytes memory p = MockSystem(payable(SYSTEM)).lastPayload();
        proxy.deliver(address(vault), p, address(rc));
        proxy.deliver(address(vault), p, address(rc));
        assertEq(vault.copies(), 1);
        assertEq(vault.skips(), 1);
    }

    function test_otherTradersAreIgnored() public {
        IReactive.LogRecord memory log = _leaderTrades(true, 60e18);
        log.topic1 = uint256(uint160(stranger));
        _react(log);
        assertEq(MockSystem(payable(SYSTEM)).callbacks(), 0);
    }

    function test_onlyTheSystemCanCallReact() public {
        IReactive.LogRecord memory log = _leaderTrades(true, 60e18);
        vm.prank(stranger);
        vm.expectRevert();
        rc.react(log);
    }

    function test_strangersCannotCallCopyDirectly() public {
        vm.prank(stranger);
        vm.expectRevert();
        vault.copy(address(rc), leader, true, 60e18, 1e16, block.timestamp, 1, 1);
    }

    function test_otherReactiveContractsCannotDriveTheVault() public {
        _react(_leaderTrades(true, 60e18));
        bytes memory p = MockSystem(payable(SYSTEM)).lastPayload();
        vm.expectRevert();
        proxy.deliver(address(vault), p, stranger); // right proxy, wrong requester
    }

    function test_sellIsCopiedToo() public {
        _react(_leaderTrades(false, 0.2e18));
        _deliver();
        assertEq(vault.copies(), 1);
        assertEq(eth.balanceOf(address(vault)), 1e18 - 0.1e18);
    }

    function test_unfollowUnsubscribes() public {
        rc.setFollowing(false);
        assertEq(MockSystem(payable(SYSTEM)).unsubs(), 1);
        _react(_leaderTrades(true, 60e18));
        assertEq(MockSystem(payable(SYSTEM)).callbacks(), 0);
    }

    function test_onlyOwnerSetsVaultAndWithdraws() public {
        vm.deal(address(rc), 1 ether);
        vm.prank(stranger);
        vm.expectRevert();
        rc.setVault(stranger);
        vm.prank(stranger);
        vm.expectRevert();
        rc.withdraw(1);
        uint256 before = address(this).balance;
        rc.withdraw(0.4 ether);
        assertEq(address(this).balance, before + 0.4 ether);
    }

    receive() external payable {}

    function test_onlyFollowerChangesRules() public {
        vm.prank(stranger);
        vm.expectRevert();
        vault.setRules(10_000, 1e30, 2_000, false);
    }
}

import { Vm } from "forge-std/Vm.sol";
