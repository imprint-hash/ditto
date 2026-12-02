// Ditto's live page server. Serves the page, keeps an on-chain record of every leader trade and Ditto's
// decision (read straight from Base Sepolia, Lasna and Unichain Sepolia logs), and lets a visitor make the
// test leader trade so they can watch Reactive Network copy it. Test networks and test tokens only.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWalletClient, http as viemHttp, encodeFunctionData, parseEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.join(DIR, "..", "web");
const ADDR = JSON.parse(fs.readFileSync(process.env.DITTO_ADDRESSES || path.join(DIR, "addresses.json"), "utf8"));
const STATE = process.env.DITTO_STATE || path.join(DIR, "state.json");
const PORT = Number(process.env.PORT || 8091);
const RPC = {
  base: process.env.BASE_RPC || "https://base-sepolia-rpc.publicnode.com",
  baseSend: process.env.BASE_SEND_RPC || "https://sepolia.base.org",
  lasna: "https://lasna-rpc.rnk.dev/",
  unichain: "https://sepolia.unichain.org",
};
const T = {
  swap: "0x176648f1f11cda284c124490086be42a926ddf0ae887ebe7b1d6b337d8942756",
  requested: "0x1d05974a7859a631bf23e7146810bec48ed117925b5fe25489a9fd257f0f488b",
  copied: "0x3e00e1660bd45372e9dcab316b10c425715c396f2dd2e43fa8d90b777f3efaf8",
  skipped: "0xadb7ed1447d449ad29c765baf8d49a1eebcefe4a4cc23cd0549b7e74c4426aaf",
};
const STEP = { base: 2000, lasna: 2000, unichain: 999 };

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

async function scan(chain, address, topic0, onLog) {
  const head = parseInt(await rpc(chain, "eth_blockNumber", []), 16);
  let from = state.from[chain];
  while (from <= head) {
    const to = Math.min(head, from + STEP[chain] - 1);
    const logs = await rpc(chain, "eth_getLogs", [{ address, topics: [topic0], fromBlock: "0x" + from.toString(16), toBlock: "0x" + to.toString(16) }]);
    for (const l of logs) await onLog(l);
    from = to + 1;
  }
  return head;
}

async function refresh() {
  const tr = state.trades;
  const leader = ADDR.leader.toLowerCase();
  // Each scan restarts a few blocks back so late-indexed logs are never missed; the keys make it idempotent.
  const heads = {};
  heads.base = await scan("base", ADDR.base.pool, T.swap, async (l) => {
    if ("0x" + l.topics[1].slice(-40) !== leader) return;
    const [aIn, aOut, ts] = words(l.data);
    const k = BigInt(l.transactionHash).toString();
    tr[k] = { ...(tr[k] || {}), originTx: l.transactionHash, originBlock: parseInt(l.blockNumber, 16), side: BigInt(l.topics[2]) ? "buy" : "sell", leaderIn: units(aIn), leaderOut: units(aOut), originTs: Number(ts) };
  });
  heads.lasna = await scan("lasna", ADDR.lasna.reactive, T.requested, async (l) => {
    const w = words(l.data); const k = w[5].toString();
    tr[k] = { ...(tr[k] || {}), reactiveTx: l.transactionHash };
  });
  heads.unichain = await scan("unichain", ADDR.unichain.vault, T.copied, async (l) => {
    const k = BigInt(l.topics[1]).toString(); const w = words(l.data);
    tr[k] = { ...(tr[k] || {}), result: "copied", copyTx: l.transactionHash, copyIn: units(w[3]), copyOut: units(w[4]), copyTs: Number(w[6]), latency: Number(w[7]) };
  });
  const uFrom = state.from.unichain;
  await scan("unichain", ADDR.unichain.vault, T.skipped, async (l) => {
    const k = BigInt(l.topics[1]).toString(); const d = l.data.slice(2);
    const off = parseInt(d.slice(0, 64), 16) * 2; const n = parseInt(d.slice(off, off + 64), 16);
    const reason = Buffer.from(d.slice(off + 64, off + 64 + n * 2), "hex").toString();
    const blk = await rpc("unichain", "eth_getBlockByNumber", [l.blockNumber, false]);
    const copyTs = parseInt(blk.timestamp, 16);
    tr[k] = { ...(tr[k] || {}), result: "skipped", reason, copyTx: l.transactionHash, copyTs, latency: tr[k]?.originTs ? Math.max(0, copyTs - tr[k].originTs) : null };
  });
  state.from = { base: Math.max(state.from.base, heads.base - 40), lasna: Math.max(state.from.lasna, heads.lasna - 40), unichain: Math.max(uFrom, heads.unichain - 60) };
  state.updatedAt = Date.now();
  save();
}

function record() {
  const rows = Object.values(state.trades).filter((r) => r.originTx).sort((a, b) => a.originTs - b.originTs || a.originBlock - b.originBlock);
  const lat = rows.filter((r) => r.result === "copied").map((r) => r.latency).sort((a, b) => a - b);
  return {
    updatedAt: state.updatedAt || null, addresses: ADDR, trades: rows,
    summary: { trades: rows.length, copied: lat.length, skipped: rows.filter((r) => r.result === "skipped").length, pending: rows.filter((r) => !r.result).length,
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
  const hash = await wallet.sendTransaction({ to: ADDR.base.pool, data: encodeFunctionData({ abi: POOL_ABI, functionName: "swap", args: [buy, amount, 0n, wallet.account.address] }) });
  return [200, { ok: true, tx: hash, side: buy ? "buy" : "sell", amount: units(amount), sentAt: now }];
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
    if (u.pathname === "/api/health") return send(res, 200, { ok: true, updatedAt: state.updatedAt, trades: Object.keys(state.trades).length });
    const file = path.join(WEB, u.pathname === "/" ? "index.html" : path.normalize(u.pathname).replace(/^(\.\.[/\\])+/, ""));
    if (!file.startsWith(WEB) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return send(res, 404, { error: "not found" });
    return send(res, 200, fs.readFileSync(file), TYPES[path.extname(file)] || "application/octet-stream");
  } catch (e) { return send(res, 500, { error: String(e.message || e).slice(0, 200) }); }
}).listen(PORT, "127.0.0.1", () => console.log(`ditto on 127.0.0.1:${PORT}`));

let busy = false;
const tick = async () => { if (busy) return; busy = true; try { await refresh(); } catch (e) { console.error("refresh", e.message); } busy = false; };
tick(); setInterval(tick, Number(process.env.DITTO_REFRESH_MS || 4000));
