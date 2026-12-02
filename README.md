# 〃 Ditto

**When the trader you follow trades on Base, you trade on Unichain about two seconds later. No bot, no server, and your key never leaves your wallet.**

Built for the **Reactive Omni Buildathon**, track **Every Second Counts**.

- **Live:** https://ditto.16-192-237-212.sslip.io (press **Make the leader trade** and watch the copy land)
- **Networks:** Base Sepolia (origin) → Reactive Lasna → Unichain Sepolia (destination). Test networks and test tokens only.

## The problem

Copy-trading today means running a bot that polls the chain every block, holds your private key on a server, and has to stay up. If it sleeps, crashes or lags, you miss the trade or copy it late at a worse price. Cross-chain copying is worse: the bot has to watch one chain and sign on another.

## What Ditto does

You pick a wallet to follow. When that wallet trades on a pool on **Base Sepolia**, your vault on **Unichain Sepolia** makes the same trade at your size, inside your rules, typically **2 seconds** later. If the trade breaks a rule, Ditto writes down why and does nothing.

## Who does what

```
Base Sepolia                     Reactive Network (Lasna)                    Unichain Sepolia
────────────                     ────────────────────────                    ────────────────
Leader swaps on MiniPool  ──▶    DittoReactive is subscribed to Swap   ──▶   DittoVault.copy() is called by
pool emits Swap(trader            events of THAT pool with topic1 =           Reactive's callback proxy, with
indexed, buy indexed,             the leader's address. react() reads         DittoReactive's address injected.
amountIn, amountOut, ts)          the trade and calls                         It checks both, applies the
                                  SYSTEM.requestCallbackV_1_0(vault)          follower's rules, then swaps on
                                                                              the copy pool or records why not.
```

| Step | Who emits / acts | Contract |
|---|---|---|
| 1. The leader trades | Leader wallet, on Base Sepolia | `MiniPool.swap` emits `Swap` |
| 2. Reactive sees **only** the leader's swaps | Reactive Network (Lasna) | `DittoReactive.react` (subscription filters on `topic1 = leader`, so other traders cost nothing) |
| 3. A callback is requested to the follower's vault | `DittoReactive` → system contract | `SYSTEM.requestCallbackV_1_0` |
| 4. The copy, or a recorded skip | Reactive's callback proxy on Unichain Sepolia | `DittoVault.copy` (guarded by `onlyServiceProvider` + `onlyCallbackSender`) |

**Without Reactive** you would need a server that polls Base every block, keeps a private key online to sign on Unichain, and pays for uptime and RPC. With Ditto the only always-on part is Reactive Network, and nobody holds the follower's key: the vault acts only when Reactive's proxy calls it on behalf of the follower's own reactive contract.

## The follower's rules (enforced on-chain by `DittoVault`)

- **Size:** copy 50% of the leader's trade (`sizeBps = 5000`).
- **Cap:** at most 100 tokens per copy (`maxPerTrade`).
- **Price guard:** skip if the copy's price would be more than 1% worse than the price the leader got (`maxSlippageBps = 100`). A copy never chases.
- **Pause:** `setPaused(true)` stops copying; `DittoReactive.setFollowing(false)` unsubscribes so the network stops charging.
- **Once only:** each origin transaction hash is copied at most once.
- **Only Reactive, only yours:** the proxy check plus the injected reactive address mean no one else, and no other reactive contract, can make the vault trade.

## Proof on-chain

Run on 2 Dec 2026. All six cases, from the vault's own `Copied` / `Skipped` events:

| Leader on Base Sepolia | Ditto on Unichain Sepolia | Latency |
|---|---|---|
| bought with 60 dUSD ([tx](https://sepolia.basescan.org/tx/0xcbec77d2282f0fed3ce986d345f865483be583645c12f4d66d5795afcd38ab65)) | copied with 30 dUSD (50%) ([tx](https://sepolia.uniscan.xyz/tx/0x9355c646ed547b11688c55ee830039051643c5c5fec4d8b7442d40dce1dff680)) | 2 s |
| sold 0.02 dETH ([tx](https://sepolia.basescan.org/tx/0x62aae59cbcd9570f40e13fdc48e667067c12906d6a9366106bc15f6dd461d1c6)) | copied 0.01 dETH | 2 s |
| bought with 45 dUSD ([tx](https://sepolia.basescan.org/tx/0x3448387a7e236f4a4a227a13f02c9ab89d9232fe0e66e776e7d9c56a5577a9dd)) | copied with 22.5 dUSD | 3 s |
| bought with 250 dUSD ([tx](https://sepolia.basescan.org/tx/0xf6dbc27a3d14c35679a86b08c5209ab0dfd90f9a2e22e158d3ac4a2990c4083f)) | copied with **100** dUSD (the per-trade cap) | 2 s |
| bought with 40 dUSD ([tx](https://sepolia.basescan.org/tx/0x25fa063fdcf806a304edea902308c2bba256b65b8686dba0df55ee708a4ecfcf)) | **skipped: paused by follower** | 2 s |
| bought with 40 dUSD ([tx](https://sepolia.basescan.org/tx/0xb5272167d1567e57d9038b51300349c627e8b16c8ae7e3e28d281e29c6a14d6d)), after someone pushed the Unichain price up ~5% | **skipped: price moved too far** | 2 s |

Every row, with its Lasna `CopyRequested` transaction and Unichain transaction, is on the live page, read directly from the three chains. New trades made from the page appear there too.

**Latency** is `copy block timestamp − origin block timestamp`, both recorded on-chain (the origin timestamp travels in the `Swap` event and the callback payload). Typical **2 s**, slowest **3 s** across these runs. Block timestamps are whole seconds, so the true figure is within ±1 s.

## Contracts

| | Network | Address |
|---|---|---|
| Leader pool (`MiniPool`) | Base Sepolia (84532) | [`0x75B1D0C31D8BA9ae0E7C23A132005B3A5B514D9f`](https://sepolia.basescan.org/address/0x75B1D0C31D8BA9ae0E7C23A132005B3A5B514D9f) |
| dUSD / dETH (test tokens) | Base Sepolia | `0xa3533eF9c9BD7e6B2641fb5830Ae1A602a9ba8c0` / `0xA1b74fB32b55e629f99C1fC7594405c344a743D1` |
| `DittoReactive` | Reactive Lasna (5318007) | [`0x75B1D0C31D8BA9ae0E7C23A132005B3A5B514D9f`](https://lasna.reactscan.net/address/0x75B1D0C31D8BA9ae0E7C23A132005B3A5B514D9f) |
| `DittoVault` | Unichain Sepolia (1301) | [`0x8d1FA56519c3AD137408A4A2CBe4128c92F66074`](https://sepolia.uniscan.xyz/address/0x8d1FA56519c3AD137408A4A2CBe4128c92F66074) |
| Copy pool (`MiniPool`) | Unichain Sepolia | [`0xa4e3F5dFBf3E418f3276624B8921581E1828C577`](https://sepolia.uniscan.xyz/address/0xa4e3F5dFBf3E418f3276624B8921581E1828C577) |
| dUSD / dETH (test tokens) | Unichain Sepolia | `0xa3533eF9c9BD7e6B2641fb5830Ae1A602a9ba8c0` / `0xD32f5636Fe0D255554b6792C722c1aacD146Ded4` |
| Leader wallet (test) | — | `0xAb9253333077e200819E153D88F91C13E8AE6d42` |

The reactive contract and the Base leader pool share an address string only because each was the deployer's third transaction on its chain. A first reactive contract at `0xa3533e…a8c0` on Lasna was retired after a mis-wired testnet deployment; it is not used.

Callback proxy on Unichain Sepolia: `0x775c9B990ADe401060B78D0e98684eEf8d2466C1` (from Reactive's docs).

## Why the pools are ours

Public testnet DEX pools on Base Sepolia and Unichain Sepolia have no liquidity, so Ditto deploys a small constant-product pool (`MiniPool`, 0.3% fee, `x·y=k`) on each chain with test tokens. The pool's `Swap` event indexes the trader, which is what lets a reactive contract follow one wallet cheaply. On mainnet the same reactive contract would subscribe to a real DEX's swap event.

## Run it

```bash
forge install          # forge-std, Reactive-Network/reactive-lib-omni
forge test             # 14 tests
```

Tests cover: subscription only to the leader on the pool; buy and sell copied at the follower's size; the per-trade cap; skip when the price moved too far; skip when paused; no double copy; other traders ignored; only the system contract can call `react`; strangers and other reactive contracts cannot drive the vault; unfollow unsubscribes; only the owner changes rules, the vault link or withdraws.

`script/lead.sh buy 60` makes the test leader trade and waits for Ditto's decision. `server/server.mjs` serves the live page and builds the record from the three chains' logs.

## Costs seen on testnet

- Reactive: about 0.013 test REACT per copied trade on Lasna.
- Callback: a fraction of a cent of Unichain Sepolia ETH, paid by the vault's balance at the callback proxy.

## Limits, honestly

- Test networks and test tokens. The pools are ours (see above).
- Copying is only as good as the leader. Ditto copies; it does not judge the trader.
- Latency is measured in block-timestamp seconds.
- One leader, one pool per reactive contract in this build. More leaders means more subscriptions (one per leader), which the contract shape already supports.
