// Ditto vs. ordinary copy bots. The leader makes N trades on Uniswap v4 (Base Sepolia). Two keeper bots poll
// Base for the leader's swaps (every 2 s and every 250 ms) and copy each one on Uniswap v4 (Unichain Sepolia)
// from their own wallets. Ditto needs no bot: Reactive Network delivers the copy. Every latency is measured from
// block timestamps on-chain: copy block time - leader trade block time. Writes bench/results.json.
import fs from "node:fs";
import { createPublicClient, createWalletClient, http, parseAbi, parseEther, decodeEventLog } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia, unichainSepolia } from "viem/chains";

const N = Number(process.env.N || 30), GAP_MS = Number(process.env.GAP_MS || 22000);
const A = JSON.parse(fs.readFileSync(new URL("../server/addresses.json", import.meta.url)));
const BASE_ROUTER = A.uniswapV4.base.router, UNI_ROUTER = A.uniswapV4.unichain.router, HUB = A.unichain.hub;
const key = (f) => fs.readFileSync(`${process.env.HOME}/.ditto/${f}`, "utf8").trim();
const base = createPublicClient({ chain: baseSepolia, transport: http(process.env.BASE_RPC || "https://base-sepolia-rpc.publicnode.com") });
const uni = createPublicClient({ chain: unichainSepolia, transport: http(process.env.UNICHAIN_RPC || "https://unichain-sepolia-rpc.publicnode.com") });
const leader = createWalletClient({ account: privateKeyToAccount(key("leader.key")), chain: baseSepolia, transport: http("https://sepolia.base.org") });
const ROUTER = parseAbi(["function swap(bool buy, uint256 amountIn, uint256 minOut, address to) returns (uint256)", "event Swap(address indexed trader, bool indexed buy, uint256 amountIn, uint256 amountOut, uint256 timestamp)"]);
const HUBABI = parseAbi(["event TradeSeen(uint256 indexed originTxHash, bool buy, uint256 leaderIn, uint256 leaderOut, uint256 originTimestamp, uint256 latencySeconds)"]);

const results = {}; // origin tx -> { originBlock, originTs, ditto, basic, tuned }
const out = () => fs.writeFileSync(new URL("./results.json", import.meta.url), JSON.stringify({ n: N, at: new Date().toISOString(), rows: Object.values(results) }, null, 2));

function bot(name, everyMs, keyFile) {
  const w = createWalletClient({ account: privateKeyToAccount(key(keyFile)), chain: unichainSepolia, transport: http("https://sepolia.unichain.org") });
  let from = null; let stop = false; const seen = new Set();
  (async () => {
    while (!stop) {
      try {
        const head = await base.getBlockNumber();
        if (from == null) from = head;
        if (head >= from) {
          const logs = await base.getLogs({ address: BASE_ROUTER, event: ROUTER[1], args: { trader: leader.account.address }, fromBlock: from, toBlock: head });
          from = head + 1n;
          for (const l of logs) {
            if (seen.has(l.transactionHash)) continue; seen.add(l.transactionHash);
            const amt = l.args.amountIn / 2n; // copy at 50%, like the Ditto copier
            const r = (results[l.transactionHash] ||= { originTx: l.transactionHash });
            w.writeContract({ address: UNI_ROUTER, abi: ROUTER, functionName: "swap", args: [l.args.buy, amt, 0n, w.account.address] })
              .then(async (hash) => {
                const rc = await uni.waitForTransactionReceipt({ hash, timeout: 120_000 });
                const blk = await uni.getBlock({ blockNumber: rc.blockNumber });
                r[name] = rc.status === "success" ? { tx: hash, ts: Number(blk.timestamp) } : { failed: "reverted", tx: hash };
              })
              .catch((e) => { r[name] = { failed: String(e.shortMessage || e.message).slice(0, 80) }; });
          }
        }
      } catch (e) { /* a missed poll is part of what a bot lives with */ }
      await new Promise((ok) => setTimeout(ok, everyMs));
    }
  })();
  return () => { stop = true; };
}

const stopBasic = bot("basic", 2000, "bot-basic.key");
const stopTuned = bot("tuned", 250, "bot-tuned.key");
await new Promise((ok) => setTimeout(ok, 4000));

for (let i = 0; i < N; i++) {
  const buy = i % 4 !== 3; // mostly buys, every fourth a sell
  const amt = buy ? parseEther(String(20 + (i % 7) * 5)) : parseEther("0.006");
  try {
    const hash = await leader.writeContract({ address: BASE_ROUTER, abi: ROUTER, functionName: "swap", args: [buy, amt, 0n, leader.account.address] });
    const rc = await base.waitForTransactionReceipt({ hash, timeout: 120_000 });
    const blk = await base.getBlock({ blockNumber: rc.blockNumber });
    Object.assign((results[hash] ||= { originTx: hash }), { i, side: buy ? "buy" : "sell", originBlock: Number(rc.blockNumber), originTs: Number(blk.timestamp) });
    console.log(`#${i + 1} leader ${buy ? "buy" : "sell"} ${hash.slice(0, 12)} @ ${blk.timestamp}`);
  } catch (e) { console.log(`#${i + 1} leader trade failed: ${String(e.shortMessage || e.message).slice(0, 80)}`); }
  out();
  await new Promise((ok) => setTimeout(ok, GAP_MS));
}
await new Promise((ok) => setTimeout(ok, 45000));
stopBasic(); stopTuned();

// Ditto's copies: the hub's TradeSeen event carries the origin tx hash and the on-chain latency.
const startBlock = (await uni.getBlockNumber()) - 4000n;
const seenLogs = await uni.getLogs({ address: HUB, event: HUBABI[0], fromBlock: startBlock, toBlock: "latest" });
for (const l of seenLogs) {
  const tx = "0x" + l.args.originTxHash.toString(16).padStart(64, "0");
  if (results[tx]) results[tx].ditto = { latency: Number(l.args.latencySeconds), tx: l.transactionHash };
}
for (const r of Object.values(results)) for (const k of ["basic", "tuned"]) if (r[k]?.ts && r.originTs) r[k].latency = r[k].ts - r.originTs;
const rows = Object.values(results).filter((r) => r.originTs);
const stat = (k) => {
  const L = rows.map((r) => r[k]?.latency).filter((x) => x != null).sort((a, b) => a - b);
  return { copied: L.length, failed: rows.length - L.length, median: L[Math.floor(L.length / 2)] ?? null, p90: L[Math.floor(L.length * 0.9)] ?? null, worst: L[L.length - 1] ?? null, mean: L.length ? +(L.reduce((a, b) => a + b, 0) / L.length).toFixed(2) : null };
};
const summary = { trades: rows.length, ditto: stat("ditto"), tunedBot: stat("tuned"), basicBot: stat("basic") };
fs.writeFileSync(new URL("./results.json", import.meta.url), JSON.stringify({ n: N, at: new Date().toISOString(), summary, rows }, null, 2));
console.log(JSON.stringify(summary, null, 2));
process.exit(0);
