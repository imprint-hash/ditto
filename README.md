# 〃 Ditto

**Follow a trader's wallet. When they trade on Base or Ethereum, the same trade lands for you on Unichain's Uniswap v4 pool about 2–3 seconds later, at your size and inside your rules. You run no bot and no server, and your private key sits on no machine. The trader doesn't have to do anything special: they swap on Uniswap with any router, including the Universal Router the Uniswap app uses.**

Reactive Omni Buildathon · track **Every Second Counts** · test networks and test tokens only.

- **Live page:** https://ditto.16-192-237-212.sslip.io. Press **Make the leader trade** and watch the copy land, or connect MetaMask and follow the leader with test dUSD.
- **Route:** Base Sepolia + Ethereum Sepolia (origin) → Reactive Lasna → Unichain Sepolia (destination), settled in **Uniswap v4's PoolManager** on all three chains.

## The story

You see a trader's call in a Telegram group. By the time you open your wallet, switch chains and buy, the price has moved and you paid more than they did. Copy-trading tools fix this with a bot, but then you have a new problem: you rent a server, keep your private key on it, and hope it never sleeps. And if the trader is on Base while your money is on Unichain, you have to bridge as well.

Ditto turns the trader's swap itself into the trigger. Reactive Network sees that one wallet's swap, and the Unichain contract holding your funds makes your copy. Nobody signs for you, so no key has to be online.

## What it does, in one line per piece

| Piece | Chain | What it does |
|---|---|---|
| `DittoCopyHook` | Base, Ethereum | **A Uniswap v4 hook (afterSwap only).** Uniswap's own `Swap` event names the contract that called the PoolManager (the Universal Router, an aggregator), never the wallet that traded. After every swap in its dUSD/dETH pool the hook emits `Swap(trader indexed, buy indexed, in, out, ts)` with the wallet that signed the transaction. So the leader trades through **any router** and Reactive still follows **one wallet**. It never changes the swap: no fee, no delta. Swaps in other pools that attach the hook are ignored. |
| `DittoV4Router` | Base, Ethereum, Unichain | The first way in, still used for the copies on Unichain: a small exact-input router for one Uniswap v4 pool. Every swap settles in the real `PoolManager` (`unlock` → `swap` → `sync`/`settle` → `take`). It exists because Uniswap's own `Swap` event names the contract that called the PoolManager, not the wallet that traded. The router emits `Swap(trader indexed, buy indexed, in, out, ts)` with the real trader, so Reactive can follow **one wallet**. |
| `DittoReactiveV2` | Reactive Lasna | Subscribes to the leader's swaps on every watched pool (`topic1 = leader`, so other traders cost nothing). For each one it asks for a callback to the hub with the origin chain, pool, amounts, time and tx hash. |
| `DittoHubV3` | Unichain Sepolia | Holds each follower's funds and rules. On a callback it checks the market is routed to this chain, then for every follower either copies through Uniswap v4 or writes the reason it didn't. |

```
Base Sepolia / Ethereum Sepolia        Reactive Lasna                       Unichain Sepolia
──────────────────────────────         ──────────────                       ────────────────
Leader swaps on Uniswap v4     ──▶   DittoReactiveV2.react()       ──▶   Callback proxy → DittoHubV3.copyFrom()
with ANY router (Universal             filters: this hook, this wallet        route check → for each follower:
Router, PoolSwapTest, …);              requestCallbackV_1_0(hub)               rules → swap in Uniswap v4
DittoCopyHook emits Swap                                                       → Copied / Skipped / TradeNotCopied
naming the real trader
```

**Without Reactive** you would need a process polling two chains every block, holding a hot key to sign on a third, and staying up forever. With Ditto, the only always-on part is Reactive Network, and the hub only acts when Reactive's callback proxy calls it on behalf of Ditto's own reactive contract (`onlyServiceProvider` + the injected reactive address).

## The follower's rules, enforced on-chain

Set with `follow(sizeBps, maxPerTrade, maxSlippageBps, dUSD, dETH)` and changeable with `setRules` at any time:

- **Size:** copy a share of the leader's trade (e.g. 50%).
- **Cap:** never more than `maxPerTrade` in one copy.
- **Price guard:** the copy must get within `maxSlippageBps` of the price the leader got. Ditto passes that as `minOut` to the Uniswap v4 swap; if the pool has moved further, the swap is refused, the approval is reset and the skip is recorded as `price moved too far`. A copy never chases.
- **Pause / leave:** `setPaused(true)` stops copying; `unfollow()` returns all funds.
- **Once only:** each origin tx is copied at most once.
- **Up to 3 followers per hub** in this build, which keeps a callback within Reactive's gas budget.

## The leader trades on normal Uniswap (Uniswap v4 hook)

Before the hook, a leader had to trade through Ditto's own router to be followed. With `DittoCopyHook` the leader just trades on Uniswap. These two trades used Uniswap's own routers, not a Ditto contract:

| Origin | Router the leader used | Leader | Reactive | Ditto on Unichain | Latency |
|---|---|---|---|---|---|
| Base Sepolia | **Universal Router** (the Uniswap app's router), `V4_SWAP` | [buy 40 dUSD](https://sepolia.basescan.org/tx/0x6f85ee27e11f50355233592b36f60af28ea9d308a862a9f368613c6bf7e0fc25) | [Lasna](https://lasna.reactscan.net/tx/0xbb10f74bd86b0f11ac7effdfc9cf2136af78fa1d316a6afc01d107437a039ed1) | [copied 20 dUSD](https://sepolia.uniscan.xyz/tx/0xda3fd32ab83d0655a8b0a74e98dd239126f956bb4fb428209bbbb7d31876d718) | 2 s |
| Ethereum Sepolia | Uniswap's **PoolSwapTest** router | [buy 30 dUSD](https://sepolia.etherscan.io/tx/0x82c24f3f666d4fbb8065ba56ce46f8f233d1807a73aeb4072c906b957e690927) | [Lasna](https://lasna.reactscan.net/tx/0x955a13443f9bc2c8e4632059762f937b9ffbc9aa0af72783f9bebc7b29687a5e) | [copied 15 dUSD](https://sepolia.uniscan.xyz/tx/0xe7d0f8d86013780190feab9098392fc857c7ff22889bb73d13569808c9b54248) | 3 s |

**Then 16 more in a row** (5 Dec, about 25 s apart, alternating Base and Ethereum, buys and sells, all through the **Universal Router**): **15 copied, median 2 s, slowest 3 s**. The one skip is the copier running out of dETH after several sells: the hub wrote `Skipped(…, "no funds for this side")` and moved nothing. Every hash is in [PROOF.md](PROOF.md#16-trades-in-a-row-through-uniswaps-universal-router). The script is [`bench/hook-run.sh`](bench/hook-run.sh).

Adding the hook needed no new Reactive contract or hub: one `watch(chainId, hook)` on Lasna and one `setRoute(chainId, hook, true)` on Unichain per chain. Anything that emits the same `Swap(trader, …)` event can be plugged in the same way. The live page's **Make the leader trade** button now trades through the Universal Router too.

## When the coin isn't on Unichain

Each origin market is routed on the hub (`setRoute(chainId, pool, on)`). If the leader trades a coin that has no market on Unichain (our test `dMEME` on Base), the trade still arrives, and the hub emits `TradeNotCopied(…, "token not on this chain")`. The page shows it as **Nobody copied**, with the reason. Nothing is guessed, swapped into something else or left silent.

## Proof on-chain

**65 leader trades** reached the hub through Reactive: **61 copied**, **3 skipped by a rule** (paused; price moved too far; no funds for that side), **1 recorded as not copyable** (coin not on Unichain). **19 of them** were made with Uniswap's own routers through the Ditto hook (18 copied, 1 skipped: no funds). Median latency **2 s**, slowest **3 s**, from Base and Ethereum Sepolia. Each one is a Reactive transaction on Lasna plus a callback on Unichain.

Every row below is a leader swap on an origin chain, the Reactive Lasna transaction that turned it into a callback, and the Unichain transaction with the hub's decision. Latency is `Unichain block time − origin block time`. Both are on-chain, and the origin time travels inside the callback, so the hub records the latency itself in `TradeSeen`/`Copied`. Block times are whole seconds, so each figure is ±1 s.

| Origin | Leader | Reactive | Ditto on Unichain | Latency |
|---|---|---|---|---|
| Base · Ditto test pool | [buy 250 dUSD](https://sepolia.basescan.org/tx/0xf6dbc27a3d14c35679a86b08c5209ab0dfd90f9a2e22e158d3ac4a2990c4083f) | [Lasna](https://lasna.reactscan.net/tx/0x92e9b990ffe036f37aed5c623c7239bdf313e89616a95abe4f502fa9d85f750c) | [copied 100 dUSD](https://sepolia.uniscan.xyz/tx/0x31a5ba2333470f4d493ad825bc2dc29d7125956d4fac1f370a28c93f22b6b459) | 2 s |
| Base · Ditto test pool | [buy 40 dUSD](https://sepolia.basescan.org/tx/0x25fa063fdcf806a304edea902308c2bba256b65b8686dba0df55ee708a4ecfcf) | [Lasna](https://lasna.reactscan.net/tx/0xd5f5372cc12e23254413c46a3e2071faaf32e3493cce3bcb40bfef2d1395f229) | [**skipped: paused by follower**](https://sepolia.uniscan.xyz/tx/0x05534be13597506a694de2332c0cb22c634471efc0a2c1c28336f3d34944d09f) | 2 s |
| Base · Ditto test pool | [buy 40 dUSD](https://sepolia.basescan.org/tx/0xb5272167d1567e57d9038b51300349c627e8b16c8ae7e3e28d281e29c6a14d6d) | [Lasna](https://lasna.reactscan.net/tx/0x4333affa142eb17789a5e9252e2ac022ed1aaf508a2ce8c5c3998cbe7fef3faa) | [**skipped: price moved too far**](https://sepolia.uniscan.xyz/tx/0x0e075c562d59c53e7bf4eb8506660838a1c571b44cf82519b1a86e97e539c96e) | 2 s |
| Base · Ditto test pool | [buy 25 dUSD](https://sepolia.basescan.org/tx/0xfe8a152c3c9b9bd9f7c22d6569b012011904fd76a1e6ae04d525c4d105c5f663) | [Lasna](https://lasna.reactscan.net/tx/0x29fe496622a27c6c430636cf1cb9321b7991f59fd09e3c604750599b18e71ebf) | **not copied: token not on this chain** ([tx](https://sepolia.uniscan.xyz/tx/0x6c477f67508104f48e4755432cb0e9b9e6693ddf56bb943555472a3b367d1594)) | 2 s |
| Base · Uniswap v4 | [buy 60 dUSD](https://sepolia.basescan.org/tx/0x8a121636d86507d07f6c68152010e9f3d6208afc725b2551d4a300481487ed73) | [Lasna](https://lasna.reactscan.net/tx/0x74e5b40d7cc2a76ebebbf5d1d8f8d64147ebf33a570d2a78fbf6dc5a634fb725) | [copied 30 dUSD](https://sepolia.uniscan.xyz/tx/0x972c01eb168f37a705e02379309c06215f30c72561639c490b6f7d89269663f2) | 3 s |
| Ethereum · Uniswap v4 | [buy 40 dUSD](https://sepolia.etherscan.io/tx/0x768bbc16617d9b3ad84f71d46debd22e07a455d49b23d694cfc6cd2376043271) | [Lasna](https://lasna.reactscan.net/tx/0x1ac53639b1a5a31488310f29bf42a73e857567c5c9bc4470681412874c5ded01) | [copied 20 dUSD](https://sepolia.uniscan.xyz/tx/0x2b8814a4f6750babd158825861e823894eb26aec2698fe3047339725c48bb835) | 3 s |
| Base · Uniswap v4 | [buy 20 dUSD](https://sepolia.basescan.org/tx/0xc2140ff2d198d848c2729e0c62dfded06a0c3118e3b19470ea951575a58e7ceb) | [Lasna](https://lasna.reactscan.net/tx/0xb5562effe7bb1c28c89c51a10e2295c73e7bdcbc2a9d872e79cdaeed1ebbc25c) | [copied 10 dUSD](https://sepolia.uniscan.xyz/tx/0x3c50bd38f073a18acefb6e1528d78d23ac89b34c9a5cf19db3a3735369464723) | 2 s |
| Base · Uniswap v4 | [sell 0.006 dETH](https://sepolia.basescan.org/tx/0x648ed55fb1d23f82c3ce06ae86530faba40ba4a3cd11978a13f0f97d5bc73f27) | [Lasna](https://lasna.reactscan.net/tx/0xa52a6c7ec90cdcb4d8b96d67dcf6f6283104926d12102cf5207a05c5fc0e9e42) | [copied 0.003 dETH](https://sepolia.uniscan.xyz/tx/0x702e2977590dfa4a03d9deeaee1df13ad2d2c49fa15e10e962c19b918e06b24a) | 2 s |

That's one of each kind. **All 65 rows, every hash, are in [PROOF.md](PROOF.md).**

The live page reads all of this straight from the three chains' logs, and new trades appear within seconds.

## Why not just use a bot? Same speed, no hot key

Copy-trading today means a bot that signs trades for you, so it holds your private key or wallet. That is where people lose money: in September 2024 users of the Banana Gun Telegram trading bot had about **$3M** drained from their bot wallets (the team refunded them) ([The Block](https://www.theblock.co/post/318074/banana-gun-exploit-refund)). Running your own bot instead means your key sits on a server you have to keep safe and awake.

Ditto removes the signing key from the copy path. Nobody signs your copies. Your funds sit in the hub, and only Reactive's callback proxy, acting for Ditto's own reactive contract, can make it trade, and only inside the rules you set on-chain. (Contract risk remains: this build is unaudited and on testnet.)

The race below checks that you give up no speed for that. We ran two ordinary copy bots next to Ditto, on the same trades, from our always-on server (AWS):

- **Basic bot:** checks Base for the leader's swaps every 2 s, then signs a copy on Unichain with its own hot key.
- **Tuned bot:** the same, checking every 0.25 s.

The leader made 30 trades on Base's Uniswap v4 pool (buys and sells, 22 s apart). All three copied into the same Unichain Uniswap v4 pool, and latency was measured from block timestamps, the same way for all three. The script is [`bench/race.mjs`](bench/race.mjs) and every transaction is in [`bench/results.json`](bench/results.json).

| | Copied | Missed | Median | 90th pct | Worst | Mean |
|---|---|---|---|---|---|---|
| **Ditto (Reactive)** | 30 / 30 | 0 | 2 s | 3 s | 3 s | 2.43 s |
| Tuned bot (0.25 s polling) | 30 / 30 | 0 | 3 s | 3 s | 3 s | 2.47 s |
| Basic bot (2 s polling) | 30 / 30 | 0 | 3 s | 4 s | 4 s | 3.3 s |

**What this shows, honestly:** a well-tuned bot is about as fast as Ditto. Unichain's 1-second blocks set the floor for everyone. Ditto doesn't win by being faster. It matches a tuned bot's speed **without** the things that make bots risky:

| | Your own bot | Ditto |
|---|---|---|
| Speed (30-trade race) | tuned: median 3 s, worst 3 s; basic: median 3 s, worst 4 s | median 2 s, worst 3 s |
| A server you keep running | yes | no |
| Your private key online | yes, on that server | no, funds sit in a contract only Reactive's proxy can trigger |
| Rules (size, cap, price guard, pause) | whatever the bot's code does, off-chain | enforced by the hub, with a reason for every skip |
| Watching a second origin chain | another poller, more RPC | one more `watch()` subscription |
| If it crashes overnight | you miss trades | nothing to crash on your side |

## Contracts

| | Network | Address |
|---|---|---|
| `DittoReactiveV2` | Reactive Lasna (5318007) | [`0xa4e3F5dFBf3E418f3276624B8921581E1828C577`](https://lasna.reactscan.net/address/0xa4e3F5dFBf3E418f3276624B8921581E1828C577) |
| `DittoHubV3` | Unichain Sepolia (1301) | [`0x6034edC25C583D3F70Cc7db3b30786e637350673`](https://sepolia.uniscan.xyz/address/0x6034edC25C583D3F70Cc7db3b30786e637350673) |
| `DittoV4Router` (copy pool) | Unichain Sepolia | [`0x41EC70970c98880BD3213878a6655b53D541C03F`](https://sepolia.uniscan.xyz/address/0x41EC70970c98880BD3213878a6655b53D541C03F) |
| `DittoV4Router` (leader) | Base Sepolia (84532) | [`0xe7824CE34Ca33Da761db2e55bCDFA883840d6367`](https://sepolia.basescan.org/address/0xe7824CE34Ca33Da761db2e55bCDFA883840d6367) |
| `DittoV4Router` (leader) | Ethereum Sepolia (11155111) | [`0x9c1F331563BD53A34096B5D45622f03fB2053fdF`](https://sepolia.etherscan.io/address/0x9c1F331563BD53A34096B5D45622f03fB2053fdF) |
| Uniswap v4 `PoolManager` | Unichain / Base / Ethereum Sepolia | `0x00b036b5…62ac` / `0x05E73354…3408` / `0xE03A1074…3543` (Uniswap's official deployments) |
| `DittoCopyHook` (Uniswap v4 hook) | Base Sepolia | [`0x60AdAf5260A1E9475e39C75B347b1Fe82cD20040`](https://sepolia.basescan.org/address/0x60AdAf5260A1E9475e39C75B347b1Fe82cD20040) (the address ends in `…0040`: afterSwap only) |
| `DittoCopyHook` (Uniswap v4 hook) | Ethereum Sepolia | [`0x9d545ab3fafB37cD41109E46E67ab79b8e180040`](https://sepolia.etherscan.io/address/0x9d545ab3fafB37cD41109E46E67ab79b8e180040) |
| Uniswap routers the leader used | Base / Ethereum Sepolia | Universal Router `0x492E6456…F184104` (Base); PoolSwapTest `0x9B6b46e2…7B6eEe` (Ethereum); Uniswap's official deployments |
| Unichain v4 pool id | Unichain Sepolia | `0x2a02188b6338f977e4c17115c989113294ecb8d2f929c302e091c5537e90b8fe` (dUSD/dETH, 0.3%, tick spacing 60, no hook) |
| dUSD / dETH (open-mint test tokens) | Unichain | `0xa3533eF9c9BD7e6B2641fb5830Ae1A602a9ba8c0` / `0xD32f5636Fe0D255554b6792C722c1aacD146Ded4` |
| dUSD / dETH | Base | `0xa3533eF9c9BD7e6B2641fb5830Ae1A602a9ba8c0` / `0xA1b74fB32b55e629f99C1fC7594405c344a743D1` |
| dUSD / dETH | Ethereum | `0x68Ec13E7B4f757D8c22F6B7Ab25bBaB3F524dAd4` / `0x1a984Ab71de58C8894b7d2Ec5417813D652A7615` |
| Leader wallet (test) | all | `0xAb9253333077e200819E153D88F91C13E8AE6d42` |
| Reactive callback proxy | Unichain Sepolia | `0x775c9B990ADe401060B78D0e98684eEf8d2466C1` (from Reactive's docs) |

**Earlier versions, kept for the record:** the first build used our own `x·y=k` test pools (`MiniPool`) and a one-follower vault; those copies are the first rows of the proof table. Retired addresses: vault `0x8d1FA565…6074`, hubs `0xD1dF982A…DCAF` and `0x6FdE3fcB…bd22`, and the first reactive contract `0x75B1D0C3…4D9f` on Lasna. Some addresses repeat across chains (`0xa4e3F5…C577` is our reactive contract on Lasna *and* the old test pool on Unichain). That's only because the same deployer wallet made its Nth transaction on each chain; they're unrelated contracts.

## Run it

```bash
git submodule update --init   # forge-std, reactive-lib-omni, Uniswap v4-core
forge test --no-match-path "test/*.fork.t.sol"   # 42 unit tests (48 with the fork tests)
forge test --match-path test/DittoV4.fork.t.sol   # 2 tests against the real Uniswap v4 PoolManager (Unichain Sepolia fork)
forge test --match-path test/DittoCopyHook.fork.t.sol   # 4 tests on a Base Sepolia fork: Universal Router and PoolSwapTest swaps name the wallet
```

The unit tests cover: subscribing only to the leader; buys and sells on both origin chains becoming callbacks that carry their origin; other traders and unwatched pools ignored; copies at each follower's size; the per-trade cap; the price guard; pause; no double copy; untouched funds on a skip; unrouted markets recorded as not copied; only Reactive's proxy plus our reactive contract can trigger a copy; only the owner routes markets; follow, deposit, withdraw and unfollow. The fork tests swap through the real PoolManager, check that the router names the trader, and check that a hub copy that would get a worse price than allowed is refused with funds untouched.

`script/deploy-hook.sh` deploys the hook at a flag-matching CREATE2 address, creates its pool, adds liquidity and approves the leader on Uniswap's routers. `script/deploy-v4.sh` deploys a router, starts the Uniswap v4 pool and adds liquidity on any chain. `server/server.mjs` serves the live page and builds the record from the chains' logs. `bench/race.mjs` is the bot race.

## Costs seen on testnet

- Reactive Lasna: about **0.013 lREACT per copied trade**, covering the reactive transaction and the callback.
- Unichain: the callback's gas is paid from the hub's balance at the callback proxy; a copy for one follower uses roughly 250–300k gas.

## Limits

- Test networks and test tokens. Public test pools have no real liquidity, so the Uniswap v4 pools are ours (official PoolManager, our dUSD/dETH, full-range liquidity).
- The leader can trade with any router, but only in pools that carry `DittoCopyHook`, because Uniswap's own `Swap` event never names the wallet. A hook is chosen when a pool is created, so on mainnet this means Ditto-hooked pools (or a pool creator who adds it). The hook names the wallet that signed the transaction (`tx.origin`). A smart-contract wallet trading through a bundler shows up as the bundler, so it is not followed.
- Ditto copies; it does not judge whether the trader is any good.
- Up to 3 followers per hub in this build because of the callback gas budget. More followers means more hubs, not a new design.
