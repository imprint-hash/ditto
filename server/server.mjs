// Ditto's live page server. Serves the page, keeps an on-chain record of every leader trade and Ditto's
// decision (read straight from Base Sepolia, Lasna and Unichain Sepolia logs), and lets a visitor make the
// test leader trade so they can watch Reactive Network copy it. Test networks and test tokens only.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWalletClient, http as viemHttp, encodeFunctionData, encodeAbiParameters, parseEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia, unichainSepolia } from "viem/chains";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.join(DIR, "..", "web");
const ADDR = JSON.parse(fs.readFileSync(process.env.DITTO_ADDRESSES || path.join(DIR, "addresses.json"), "utf8"));
const STATE = process.env.DITTO_STATE || path.join(DIR, "state.json");
const PORT = Number(process.env.PORT || 8091);
const RPC = {
  base: process.env.BASE_RPC || "https://base-sepolia-rpc.publicnode.com",
  baseSend: process.env.BASE_SEND_RPC || "https://sepolia.base.org",
  lasna: "https://lasna-rpc.rnk.dev/",
  ethereum: process.env.ETH_RPC || "https://ethereum-sepolia-rpc.publicnode.com",
  unichainArchive: "https://sepolia.unichain.org", // official node: full history, max 1000 blocks per log query
  unichain: process.env.UNICHAIN_RPC || "https://unichain-sepolia-rpc.publicnode.com",
};
const T = {
  swap: "0x176648f1f11cda284c124490086be42a926ddf0ae887ebe7b1d6b337d8942756",
  requested: "0x1d05974a7859a631bf23e7146810bec48ed117925b5fe25489a9fd257f0f488b",
  copied: "0x3e00e1660bd45372e9dcab316b10c425715c396f2dd2e43fa8d90b777f3efaf8",
  skipped: "0xadb7ed1447d449ad29c765baf8d49a1eebcefe4a4cc23cd0549b7e74c4426aaf",
  hubSeen: "0xea9e12542e7da363c909db6804d70b95e5296601ae50288c65b22d0cccf54c1b",
  hubCopied: "0xc5a23994eb7ea130116a6e5b643465301d7f2885f7a4d8b387f86d86813c9dee",
  hubSkipped: "0x21d52073ba5817c66a392fb08a50cc3e9390b80f4e5f6bc951f45c72c7f25e81",
  joined: "0x7073afa60b48e833a1a66ebb442bc8e0d19e9f3cc05f34bdcd1da22c8d87f275",
  left: "0xc97a8bf3a3af557fe56cca51d77eeb41b7c07ea6f2d28390ba9d1841a0bf466d",
  deposit: "0x74a132f462598ad738fcdf934a3f668aac78953afdb0c9fb953e16e07cca511c",
  withdraw: "0x4a48cb98c5be023b78a0b3ec94107a01a0397b2e389d4b5f252aef518e633ec3",
  requested2: "0x334622b0a21daa161b43ca21378c9e9feac7cf1cb7ab5a4fa83224d12728f555",
  notCopied: "0x83e3fa1be09b8474939e6e212384303689d58dd90af7a196dd832cf9631d3626",
};
const HUB = (ADDR.unichain.hub || "").toLowerCase();
const OLD_VAULT = ADDR.unichain.retiredVault || ADDR.unichain.vault;
const STEP = { base: 5000, lasna: 5000, unichain: 5000, ethereum: 5000 };

// ---- chain reads -------------------------------------------------------------------------------
async function rpc(chain, method, params) {
  let last;
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch(RPC[chain], { method: "POST", headers: { "content-type": "application/json", "user-agent": "ditto/1.0" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(25e3) });
      const j = await r.json();
      if (j.error) throw new Error(`${chain} ${method}: ${j.error.message}`);
      return j.result;
    } catch (e) { last = e; await new Promise((ok) => setTimeout(ok, 1500 * (i + 1))); }
  }
  throw last;
}
const words = (d) => { const s = d.slice(2); const out = []; for (let i = 0; i < s.length; i += 64) out.push(BigInt("0x" + s.slice(i, i + 64))); return out; };
const units = (v) => Number(v) / 1e18;

let state = (() => { try { return JSON.parse(fs.readFileSync(STATE, "utf8")); } catch { return { from: ADDR.from, trades: {} }; } })();
const save = () => { try { fs.writeFileSync(STATE, JSON.stringify(state)); } catch {} };

// Read every watched contract on one chain in one eth_getLogs per block range, saving progress as it goes,
// staying a few blocks behind the head (public nodes lag) so a range never runs past it.
async function scanChain(chain, subs) {
  const addresses = [...new Set(subs.map((x) => x.address.toLowerCase()))];
  const topics = [...new Set(subs.flatMap((x) => x.topics))];
  const head = parseInt(await rpc(chain, "eth_blockNumber", []), 16) - 3;
  let from = state.from[chain];
  if (from == null) return;
  while (from <= head) {
    const to = Math.min(head, from + STEP[chain] - 1);
    const q = (c, a, b) => rpc(c, "eth_getLogs", [{ address: addresses, topics: [topics], fromBlock: "0x" + a.toString(16), toBlock: "0x" + b.toString(16) }]);
    let logs;
    try { logs = await q(chain, from, to); }
    catch (e) {
      if (chain !== "unichain" || !/pruned/i.test(e.message)) throw e;
      logs = []; // older than the fast node keeps: walk it on the official node, 1000 blocks at a time
      for (let a = from; a <= to; a += 1000) { logs.push(...(await q("unichainArchive", a, Math.min(to, a + 999)))); await new Promise((ok) => setTimeout(ok, 250)); }
    }
    logs.sort((a, b) => parseInt(a.blockNumber, 16) - parseInt(b.blockNumber, 16) || parseInt(a.logIndex, 16) - parseInt(b.logIndex, 16));
    for (const l of logs) for (const sub of subs) if (sub.address.toLowerCase() === l.address.toLowerCase() && sub.topics.includes(l.topics[0])) await sub.on(l);
    from = to + 1;
    state.from[chain] = Math.max(state.from[chain], to - (chain === "unichain" ? 40 : 20)); save();
  }
}

const decodeReason = (data, wordOffset) => {
  const d = data.slice(2); const off = parseInt(d.slice(wordOffset * 64, wordOffset * 64 + 64), 16) * 2;
  const n = parseInt(d.slice(off, off + 64), 16); return Buffer.from(d.slice(off + 64, off + 64 + n * 2), "hex").toString();
};
const addrOf = (topic) => "0x" + topic.slice(-40).toLowerCase();
const ME = (ADDR.follower || "").toLowerCase();

async function refresh() {
  const tr = state.trades; state.followers ||= {};
  const leader = ADDR.leader.toLowerCase();
  const res = (k, f, v) => { tr[k] = tr[k] || {}; tr[k].results = tr[k].results || {}; tr[k].results[f] = { ...(tr[k].results[f] || {}), ...v }; };
  const subs = { base: [], ethereum: [], lasna: [], unichain: [] };
  // 1. The leader's swaps on every origin (Ditto test pools and the Uniswap v4 routers).
  for (const o of ADDR.origins) subs[o.chain].push({ address: o.pool, topics: [T.swap], on: async (l) => {
    if (addrOf(l.topics[1]) !== leader) return;
    const [aIn, aOut, ts] = words(l.data);
    const k = BigInt(l.transactionHash).toString();
    tr[k] = { ...(tr[k] || {}), originTx: l.transactionHash, originChain: o.chain, asset: o.asset, venue: o.venue || "Ditto test pool", originBlock: parseInt(l.blockNumber, 16), side: BigInt(l.topics[2]) ? "buy" : "sell", leaderIn: units(aIn), leaderOut: units(aOut), originTs: Number(ts) };
  } });
  // 2. Reactive Network's copy requests on Lasna.
  const onReq = (idx) => async (l) => { const w = words(l.data); const k = w[idx].toString(); tr[k] = { ...(tr[k] || {}), reactiveTx: l.transactionHash }; };
  subs.lasna.push({ address: ADDR.lasna.reactive, topics: [T.requested2], on: onReq(4) });
  if (ADDR.lasna.reactiveV1) subs.lasna.push({ address: ADDR.lasna.reactiveV1, topics: [T.requested], on: onReq(5) });
  // 3. Decisions on Unichain Sepolia: the first single vault and every hub.
  subs.unichain.push({ address: OLD_VAULT, topics: [T.copied, T.skipped], on: async (l) => {
    const k = BigInt(l.topics[1]).toString();
    if (l.topics[0] === T.copied) {
      const w = words(l.data);
      tr[k] = { ...(tr[k] || {}), latency: Number(w[7]) };
      res(k, ME, { result: "copied", copyIn: units(w[3]), copyOut: units(w[4]), tx: l.transactionHash });
    } else {
      const blk = await rpc("unichain", "eth_getBlockByNumber", [l.blockNumber, false]); const ts = parseInt(blk.timestamp, 16);
      tr[k] = { ...(tr[k] || {}), latency: tr[k]?.originTs ? Math.max(0, ts - tr[k].originTs) : tr[k]?.latency ?? null };
      res(k, ME, { result: "skipped", reason: decodeReason(l.data, 0), tx: l.transactionHash });
    }
  } });
  for (const h of [ADDR.unichain.hubV1, ADDR.unichain.hubV2, ADDR.unichain.hub].filter(Boolean)) {
    const current = h.toLowerCase() === HUB;
    subs.unichain.push({ address: h, topics: [T.hubSeen, T.hubCopied, T.hubSkipped, T.notCopied, T.joined, T.left, T.deposit, T.withdraw], on: async (l) => {
      const t0 = l.topics[0];
      if (t0 === T.hubSeen) {
        const k = BigInt(l.topics[1]).toString(); const w = words(l.data);
        tr[k] = { ...(tr[k] || {}), latency: Number(w[4]), hubTx: l.transactionHash };
      } else if (t0 === T.notCopied) {
        const k = BigInt(l.topics[1]).toString(); const w = words(l.data);
        tr[k] = { ...(tr[k] || {}), latency: Number(w[3]), hubTx: l.transactionHash, notCopied: decodeReason(l.data, 2) };
      } else if (t0 === T.hubCopied) {
        const k = BigInt(l.topics[2]).toString(); const w = words(l.data);
        res(k, addrOf(l.topics[1]), { result: "copied", copyIn: units(w[1]), copyOut: units(w[2]), tx: l.transactionHash });
      } else if (t0 === T.hubSkipped) {
        const k = BigInt(l.topics[2]).toString();
        res(k, addrOf(l.topics[1]), { result: "skipped", reason: decodeReason(l.data, 0), tx: l.transactionHash });
      } else if (current) {
        const f = addrOf(l.topics[1]); const F = (state.followers[f] ||= { address: f, dep0: 0, dep1: 0, active: false, events: [] });
        const key = l.transactionHash + l.logIndex; if (F.events.includes(key)) return; F.events.push(key);
        if (t0 === T.joined) F.active = true;
        if (t0 === T.left) F.active = false;
        if (t0 === T.deposit || t0 === T.withdraw) {
          const w = words(l.data); const asset = w[0] === 1n; const amt = units(w[1]) * (t0 === T.deposit ? 1 : -1);
          if (asset) F.dep1 += amt; else F.dep0 += amt;
        }
      }
    } });
  }
  for (const c of ["base", "ethereum", "lasna", "unichain"]) {
    try { await scanChain(c, subs[c]); } catch (e) { console.error("scan", c, String(e.message).slice(0, 120)); }
  }
  try { await readLive(); } catch (e) { console.error("live", String(e.message).slice(0, 120)); }
  state.updatedAt = Date.now();
  save();
}

// Live balances and rules for each follower, and the copy pool's price, straight from Unichain.
const call = async (to, data) => rpc("unichain", "eth_call", [{ to, data }, "latest"]);
const pad = (a) => a.replace(/^0x/, "").toLowerCase().padStart(64, "0");
async function readLive() {
  // Price from the copy pool: Uniswap v4 StateView.getSlot0(poolId) -> sqrtPriceX96.
  const v4 = ADDR.uniswapV4?.unichain;
  if (v4?.poolId) {
    const [sqrtP] = words(await call(v4.stateView, "0xc815641c" + v4.poolId.slice(2)));
    const r = (Number(sqrtP) / 2 ** 96) ** 2; // currency1 per currency0
    state.price = r ? (v4.quoteIsCurrency0 ? 1 / r : r) : null; // dUSD per dETH
  }
  if (!HUB) return;
  for (const F of Object.values(state.followers)) {
    if (!F.active) continue;
    const [b0] = words(await call(ADDR.unichain.hub, "0x58a3cfa5" + pad(F.address)));
    const [b1] = words(await call(ADDR.unichain.hub, "0x57761a95" + pad(F.address)));
    const r = words(await call(ADDR.unichain.hub, "0x3c93c031" + pad(F.address)));
    F.bal0 = units(b0); F.bal1 = units(b1);
    F.rules = { sizeBps: Number(r[0]), maxSlippageBps: Number(r[1]), paused: r[2] === 1n, maxPerTrade: units(r[3]) };
  }
}

function record() {
  const rows = Object.values(state.trades).filter((r) => r.originTx).sort((a, b) => a.originTs - b.originTs || a.originBlock - b.originBlock)
    .map((r) => ({ ...r, results: Object.entries(r.results || {}).map(([follower, v]) => ({ follower, ...v })) }))
    .map((r) => (!r.reactiveTx && !r.results.length && !r.notCopied && r.originTs && Date.now() / 1000 - r.originTs > 900 ? { ...r, unwatched: true } : r));
  const lat = rows.filter((r) => r.results.some((x) => x.result === "copied") && r.latency != null).map((r) => r.latency).sort((a, b) => a - b);
  const notCopied = rows.filter((r) => r.notCopied).length;
  const all = rows.flatMap((r) => r.results);
  const price = state.price;
  const followers = Object.values(state.followers || {}).filter((F) => F.active).map((F) => {
    const value = (F.bal0 ?? 0) + (F.bal1 ?? 0) * (price || 0); const put = F.dep0 + F.dep1 * (price || 0);
    return { address: F.address, bal0: F.bal0, bal1: F.bal1, rules: F.rules, value, deposited: put, pnl: value - put,
      copies: all.filter((x) => x.follower === F.address && x.result === "copied").length };
  });
  const lastSide = rows.filter((r) => r.asset !== "dMEME").slice(-30).map((r) => ({ chain: r.originChain, side: r.side, size: r.side === "buy" ? r.leaderIn : r.leaderOut, price: r.side === "buy" ? r.leaderIn / r.leaderOut : r.leaderOut / r.leaderIn, ts: r.originTs }));
  return {
    updatedAt: state.updatedAt || null, addresses: ADDR, price, trades: rows, followers, leaderSeries: lastSide,
    summary: { trades: rows.length, copies: all.filter((x) => x.result === "copied").length, skips: all.filter((x) => x.result === "skipped").length,
      pending: rows.filter((r) => !r.results.length && !r.notCopied && !r.unwatched).length, followers: followers.length, notCopied,
      chains: [...new Set(rows.map((r) => r.originChain).filter(Boolean))],
      copiedVolume: all.filter((x) => x.result === "copied").reduce((a, x) => a + (rows.find((r) => r.results.includes(x))?.side === "buy" ? x.copyIn : x.copyOut || 0), 0),
      medianLatency: lat.length ? lat[Math.floor(lat.length / 2)] : null, maxLatency: lat.length ? lat[lat.length - 1] : null },
  };
}

// ---- the visitor's "make the leader trade" button ---------------------------------------------
const leaderKey = (() => { try { return fs.readFileSync(process.env.DITTO_LEADER_KEY || path.join(process.env.HOME, ".ditto", "leader.key"), "utf8").trim(); } catch { return null; } })();
const wallet = leaderKey ? createWalletClient({ account: privateKeyToAccount(leaderKey), chain: baseSepolia, transport: viemHttp(RPC.baseSend) }) : null;
const POOL_ABI = [{ type: "function", name: "swap", stateMutability: "nonpayable", inputs: [{ name: "buy", type: "bool" }, { name: "amountIn", type: "uint256" }, { name: "minOut", type: "uint256" }, { name: "to", type: "address" }], outputs: [{ type: "uint256" }] }];
const perIp = new Map();
let lastTrade = 0; let today = { day: "", n: 0 };
const DAILY_CAP = Number(process.env.DITTO_DAILY_CAP || 20);

// The leader trades like any Uniswap user: Uniswap's Universal Router (V4_SWAP: exact-in single, settle all, take all)
// on the dUSD/dETH v4 pool that carries DittoCopyHook. The hook, not a Ditto router, names the trader for Reactive.
const UR_ABI = [{ type: "function", name: "execute", stateMutability: "payable", inputs: [{ name: "commands", type: "bytes" }, { name: "inputs", type: "bytes[]" }, { name: "deadline", type: "uint256" }], outputs: [] }];
function universalRouterSwap(buy, amount) {
  const v = ADDR.uniswapV4.base; const usd = ADDR.base.dUSD, eth = ADDR.base.dETH;
  const [c0, c1] = usd.toLowerCase() < eth.toLowerCase() ? [usd, eth] : [eth, usd];
  const tokenIn = buy ? usd : eth, tokenOut = buy ? eth : usd;
  const key = { currency0: c0, currency1: c1, fee: 3000, tickSpacing: 60, hooks: v.hook };
  const p0 = encodeAbiParameters([{ type: "tuple", components: [{ name: "poolKey", type: "tuple", components: [{ name: "currency0", type: "address" }, { name: "currency1", type: "address" }, { name: "fee", type: "uint24" }, { name: "tickSpacing", type: "int24" }, { name: "hooks", type: "address" }] }, { name: "zeroForOne", type: "bool" }, { name: "amountIn", type: "uint128" }, { name: "amountOutMinimum", type: "uint128" }, { name: "hookData", type: "bytes" }] }],
    [{ poolKey: key, zeroForOne: tokenIn.toLowerCase() === c0.toLowerCase(), amountIn: amount, amountOutMinimum: 0n, hookData: "0x" }]);
  const p1 = encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [tokenIn, amount]);
  const p2 = encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [tokenOut, 0n]);
  const input = encodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], ["0x060c0f", [p0, p1, p2]]);
  return { to: v.universalRouter, gas: 600000n, data: encodeFunctionData({ abi: UR_ABI, functionName: "execute", args: ["0x10", [input], BigInt(Math.floor(Date.now() / 1000) + 300)] }) };
}

async function leaderTrade(ip) {
  if (!wallet) return [503, { error: "leader key not configured" }];
  const now = Date.now(); const day = new Date().toISOString().slice(0, 10);
  if (today.day !== day) today = { day, n: 0 };
  if ((perIp.get(ip) || 0) > now - 60e3) return [429, { error: "One trade per minute per visitor. Watch the last one land first." }];
  if (lastTrade > now - 15e3) return [429, { error: "Someone just made the leader trade. Wait a few seconds and watch it copy." }];
  if (today.n >= DAILY_CAP) return [429, { error: `Today's ${DAILY_CAP} demo trades are used up (each copy costs test REACT). Every past copy is below.` }];
  perIp.set(ip, now); lastTrade = now; today.n++;
  const buy = Math.random() < 0.7;
  const amount = buy ? parseEther(String(30 + Math.floor(Math.random() * 50))) : parseEther((0.01 + Math.floor(Math.random() * 3) / 100).toFixed(2));
  const hash = await wallet.sendTransaction(ADDR.uniswapV4?.base?.hook ? universalRouterSwap(buy, amount) : { to: ADDR.uniswapV4?.base?.router || ADDR.base.pool, data: encodeFunctionData({ abi: POOL_ABI, functionName: "swap", args: [buy, amount, 0n, wallet.account.address] }) });
  return [200, { ok: true, tx: hash, side: buy ? "buy" : "sell", amount: units(amount), sentAt: now }];
}

// ---- a little Unichain Sepolia gas for new followers (only if a drip key is configured and funded) -------
const dripKey = (() => { try { return fs.readFileSync(process.env.DITTO_DRIP_KEY || path.join(process.env.HOME, ".ditto", "drip.key"), "utf8").trim(); } catch { return null; } })();
const dripWallet = dripKey ? createWalletClient({ account: privateKeyToAccount(dripKey), chain: unichainSepolia, transport: viemHttp(RPC.unichain) }) : null;
const dripped = new Set(); const gasIp = new Map(); let dripDay = { day: "", n: 0 };
const DRIP = parseEther(process.env.DITTO_DRIP || "0.0003");
async function drip(ip, address) {
  if (!dripWallet) return [503, { error: "Gas drip is off. Get Unichain Sepolia ETH from a faucet, or bridge Sepolia ETH." }];
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(address))) return [400, { error: "bad address" }];
  const a = address.toLowerCase(); const day = new Date().toISOString().slice(0, 10);
  if (dripDay.day !== day) dripDay = { day, n: 0 };
  if (dripped.has(a)) return [429, { error: "This wallet already got test gas. Press Refresh to see it." }];
  if ((gasIp.get(ip) || 0) >= 3) return [429, { error: "Test gas limit reached for your network today (3 wallets)." }];
  if (dripDay.n >= 15) return [429, { error: "Today's test gas is used up." }];
  const bal = BigInt(await rpc("unichain", "eth_getBalance", [a, "latest"]));
  if (bal >= DRIP) return [200, { ok: true, note: "You already have enough test gas." }];
  dripped.add(a); gasIp.set(ip, (gasIp.get(ip) || 0) + 1); dripDay.n++;
  const hash = await dripWallet.sendTransaction({ to: a, value: DRIP });
  return [200, { ok: true, tx: hash }];
}

// ---- http ---------------------------------------------------------------------------------------
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp" };
const send = (res, code, body, type = "application/json") => { res.writeHead(code, { "content-type": type, "cache-control": "no-store" }); res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };

http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress).split(",")[0].trim();
  try {
    if (u.pathname === "/api/record") return send(res, 200, record());
    if (u.pathname === "/api/lead" && req.method === "POST") { const [c, b] = await leaderTrade(ip); return send(res, c, b); }
    if (u.pathname === "/api/gas" && req.method === "POST") {
      let body = ""; for await (const c of req) { body += c; if (body.length > 2000) break; }
      let addr = null; try { addr = JSON.parse(body).address; } catch {}
      const [c, b] = await drip(ip, addr); return send(res, c, b);
    }
    if (u.pathname === "/api/health") return send(res, 200, { ok: true, updatedAt: state.updatedAt, trades: Object.keys(state.trades).length });
    const file = path.join(WEB, u.pathname === "/" ? "index.html" : path.normalize(u.pathname).replace(/^(\.\.[/\\])+/, ""));
    if (!file.startsWith(WEB) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return send(res, 404, { error: "not found" });
    return send(res, 200, fs.readFileSync(file), TYPES[path.extname(file)] || "application/octet-stream");
  } catch (e) { return send(res, 500, { error: String(e.message || e).slice(0, 200) }); }
}).listen(PORT, "127.0.0.1", () => console.log(`ditto on 127.0.0.1:${PORT}`));

let busy = false;
const tick = async () => { if (busy) return; busy = true; try { await refresh(); } catch (e) { console.error("refresh", e.message); } busy = false; };
tick(); setInterval(tick, Number(process.env.DITTO_REFRESH_MS || 4000));
