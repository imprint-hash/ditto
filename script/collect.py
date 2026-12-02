#!/usr/bin/env python3
"""Collect Ditto's on-chain record: every leader trade on Base Sepolia, every copy request on Lasna,
every copy/skip on Unichain Sepolia, joined by the origin tx hash. Writes web/run.json."""
import json, subprocess, sys, time
ADDR = json.load(open(sys.argv[1]))
OUT = sys.argv[2]
RPC = {"base": "https://base-sepolia-rpc.publicnode.com", "lasna": "https://lasna-rpc.rnk.dev/", "unichain": "https://sepolia.unichain.org"}
CAST = "/home/imprint/.foundry/bin/cast"
def rpc(chain, method, params):
    import urllib.request
    req = urllib.request.Request(RPC[chain], data=json.dumps({"jsonrpc":"2.0","id":1,"method":method,"params":params}).encode(), headers={"content-type":"application/json","user-agent":"ditto-collector/1.0"})
    for _ in range(4):
        try: return json.load(urllib.request.urlopen(req, timeout=30))["result"]
        except Exception as e:
            err = e; body = getattr(e, "read", lambda: b"")()[:300]; time.sleep(2)
    raise SystemExit(f"{chain} {method} failed: {err} {body} {json.dumps(params)[:200]}")
def topic(sig): return subprocess.check_output([CAST, "keccak", sig]).decode().strip()
def logs(chain, address, sig, frm):
    head = int(rpc(chain, "eth_blockNumber", []), 16); out = []; step = 1000
    for start in range(frm, head + 1, step if chain != "unichain" else 999):
        out += rpc(chain, "eth_getLogs", [{"address": address, "topics": [topic(sig)], "fromBlock": hex(start), "toBlock": hex(min(head, start + step - 1))}])
    return out
words = lambda d: [int(d[2+i:2+i+64], 16) for i in range(0, len(d)-2, 64)]
FROM = json.load(open(sys.argv[3])) if len(sys.argv) > 3 else {"base": 0, "lasna": 0, "unichain": 0}
leader = ADDR["leader"].lower()
trades = {}
for l in logs("base", ADDR["base"]["pool"], "Swap(address,bool,uint256,uint256,uint256)", FROM["base"]):
    if "0x" + l["topics"][1][-40:] != leader: continue
    w = words(l["data"]); h = l["transactionHash"]
    trades[int(h, 16)] = {"originTx": h, "originBlock": int(l["blockNumber"], 16), "side": "buy" if int(l["topics"][2], 16) else "sell", "leaderIn": w[0]/1e18, "leaderOut": w[1]/1e18, "originTs": w[2]}
for l in logs("lasna", ADDR["lasna"]["reactive"], "CopyRequested(address,bool,uint256,uint256,uint256,uint256,uint256)", FROM["lasna"]):
    w = words(l["data"]); k = w[5]
    if k in trades: trades[k]["reactiveTx"] = l["transactionHash"]
for l in logs("unichain", ADDR["unichain"]["vault"], "Copied(uint256,bool,uint256,uint256,uint256,uint256,uint256,uint256,uint256)", FROM["unichain"]):
    k = int(l["topics"][1], 16); w = words(l["data"])
    if k in trades: trades[k].update({"result": "copied", "copyTx": l["transactionHash"], "copyIn": w[3]/1e18, "copyOut": w[4]/1e18, "copyTs": w[6], "latency": w[7]})
for l in logs("unichain", ADDR["unichain"]["vault"], "Skipped(uint256,string,uint256)", FROM["unichain"]):
    k = int(l["topics"][1], 16); d = l["data"][2:]
    off = int(d[0:64], 16) * 2; n = int(d[off:off+64], 16); reason = bytes.fromhex(d[off+64:off+64+n*2]).decode()
    if k in trades: trades[k].update({"result": "skipped", "reason": reason, "copyTx": l["transactionHash"], "copyTs": int(rpc("unichain","eth_getBlockByNumber",[l["blockNumber"], False])["timestamp"],16)})
rows = sorted(trades.values(), key=lambda r: r["originTs"])
for r in rows:
    if "copyTs" in r and "latency" not in r: r["latency"] = max(0, r["copyTs"] - r["originTs"])
lat = sorted(r["latency"] for r in rows if r.get("result") == "copied")
json.dump({"generatedAt": int(time.time()), "addresses": ADDR, "trades": rows,
           "summary": {"trades": len(rows), "copied": sum(r.get("result") == "copied" for r in rows), "skipped": sum(r.get("result") == "skipped" for r in rows),
                       "medianLatency": lat[len(lat)//2] if lat else None, "maxLatency": max(lat) if lat else None}}, open(OUT, "w"), indent=2)
print(json.dumps(json.load(open(OUT))["summary"]))
for r in rows: print(r["side"], r["leaderIn"], "->", r.get("result"), r.get("copyIn", r.get("reason")), "latency", r.get("latency"))
