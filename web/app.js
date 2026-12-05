// Ditto dashboard: renders the on-chain record from /api/record, lets a visitor make the test leader trade,
// and lets anyone with MetaMask join the copy hub on Unichain Sepolia with their own funds and rules.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const fmt = (v, d = 2) => (v == null || Number.isNaN(v) ? "—" : Number(v).toLocaleString("en", { maximumFractionDigits: d }));
const small = (v) => (v == null ? "—" : Math.abs(v) >= 1 ? fmt(v, 2) : Number(Number(v).toPrecision(3)).toString());
const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "—");
const time = (ts) => new Date(ts * 1000).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const X = {
  base: (h) => `https://sepolia.basescan.org/tx/${h}`, ethereum: (h) => `https://sepolia.etherscan.io/tx/${h}`, lasna: (h) => `https://lasna.reactscan.net/tx/${h}`, uni: (h) => `https://sepolia.uniscan.xyz/tx/${h}`,
  baseA: (a) => `https://sepolia.basescan.org/address/${a}`, lasnaA: (a) => `https://lasna.reactscan.net/address/${a}`, uniA: (a) => `https://sepolia.uniscan.xyz/address/${a}`,
};
let REC = null; let seen = new Set(); let first = true; let pendingTx = null; let pendingAt = 0;

// ---------------- rendering ----------------
let LASTN = null;
function render(rec) {
  REC = rec; const s = rec.summary; const a = rec.addresses;
  $("#leaderShort").textContent = short(a.leader);
  $("#sVol").textContent = fmt(s.copiedVolume, 1);
  $("#sCopies").textContent = fmt(s.copies, 0);
  $("#sLat").textContent = s.medianLatency == null ? "—" : `${s.medianLatency} s`;
  $("#sLat2").textContent = s.medianLatency == null ? "—" : `${s.medianLatency} s`;
  $("#sMax").textContent = s.maxLatency == null ? "—" : `${s.maxLatency} s`;
  const buys = rec.trades.filter((t) => t.side === "buy").length;
  const onEth = rec.trades.filter((t) => t.originChain === "ethereum").length;
  $("#tiles").innerHTML = [
    ["Leader trades", rec.trades.length, `${rec.trades.length - onEth} on Base · ${onEth} on Ethereum`, "2 chains"],
    ["Copiers", `${s.followers}/3`, "each with their own funds", "Unichain"],
    ["Not copied", s.skips + (s.notCopied || 0), `${s.skips} by a copier's rule · ${s.notCopied || 0} coin not on Unichain`, "Safety"],
    ["dETH price", rec.price ? fmt(rec.price, 0) : "—", "dUSD on the copy pool", "Live"],
  ].map(([t, v, sub, tag]) => `<div class="tile"><div class="t-top"><span>${esc(t)}</span><em>${esc(tag)}</em></div><b>${esc(v)}</b><small>${esc(sub)}</small></div>`).join("");
  $("#tcount").textContent = rec.trades.length; $("#fslots").textContent = `${s.followers}/3`;
  $("#tBuys").textContent = buys; $("#tSells").textContent = rec.trades.length - buys;
  $("#tAddr").textContent = short(a.leader); $("#tAddr").href = X.baseA(a.leader);
  const fresh = LASTN != null && rec.trades.length > LASTN; LASTN = rec.trades.length;
  const idle = (q) => !$(q).classList.contains("anim"); // don't redraw a chart mid play-in
  if (idle("#latChart")) latChart(rec.trades, fresh);
  if (idle("#pxChart")) pxChart(rec.leaderSeries, fresh); else $("#pxNow").textContent = rec.price ? `${fmt(rec.price, 2)} dUSD` : "—";
  if (idle("#ring")) ring(s);
  if (idle("#bars")) bars(rec.leaderSeries, fresh);
  ['#latChart', '#pxChart', '#ring', '#bars'].forEach((q) => window.dittoFx?.after($(q)));
  $("#decisions").innerHTML = [["Copied", s.copies], ["Skipped by a copier's rule", s.skips], ["Coin not on Unichain", s.notCopied || 0], ["Waiting on testnets", s.pending]].map(([l, v]) => `<p><span>${l}</span><b>${v}</b></p>`).join("");
  followers(rec); ledger(rec); contracts(a); mine(rec); tracking(rec);
}

function latChart(trades, fresh) {
  const L = trades.filter((t) => t.latency != null).slice(-24).map((t) => t.latency);
  const svg = $("#latChart"); if (!L.length) { svg.innerHTML = ""; return; }
  const max = Math.max(5, ...L); const w = 300 / L.length;
  svg.innerHTML = `<line x1="0" x2="300" y1="${110 - (2 / max) * 100}" y2="${110 - (2 / max) * 100}" stroke="rgba(34,211,154,.25)" stroke-dasharray="3 4"/>` +
    L.map((v, i) => { const h = Math.max(3, (v / max) * 100); return `<rect class="${fresh && i === L.length - 1 ? "pop" : ""}" style="--i:${i}" x="${i * w + 2}" y="${110 - h}" width="${Math.max(2, w - 4)}" height="${h}" rx="2" fill="${v <= 2 ? "#22d39a" : v <= 4 ? "#f3c25b" : "#ff5f6d"}"><title>${v} s</title></rect>`; }).join("");
}

function pxChart(series, fresh) {
  const svg = $("#pxChart"); const P = series.filter((p) => p.price > 0);
  $("#pxNow").textContent = REC.price ? `${fmt(REC.price, 2)} dUSD` : "—";
  if (P.length < 2) { svg.innerHTML = ""; return; }
  const lo = Math.min(...P.map((p) => p.price)), hi = Math.max(...P.map((p) => p.price)); const pad = (hi - lo) * 0.15 || 1;
  const y = (v) => 200 - ((v - (lo - pad)) / (hi - lo + 2 * pad)) * 180; const x = (i) => 10 + (i / (P.length - 1)) * 620;
  const pts = P.map((p, i) => `${x(i).toFixed(1)},${y(p.price).toFixed(1)}`);
  const grid = [0, 1, 2, 3].map((g) => `<line x1="0" x2="640" y1="${20 + g * 60}" y2="${20 + g * 60}" stroke="rgba(57,214,155,.08)"/>`).join("");
  svg.innerHTML = `<defs><linearGradient id="g" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#22d39a" stop-opacity=".35"/><stop offset="1" stop-color="#22d39a" stop-opacity="0"/></linearGradient></defs>${grid}
    <path class="area" d="M${pts[0]} L${pts.join(" L")} L${x(P.length - 1)},220 L${x(0)},220 Z" fill="url(#g)"/>
    <polyline class="line" pathLength="1" points="${pts.join(" ")}" fill="none" stroke="#22d39a" stroke-width="2.2" stroke-linejoin="round"/>
    <circle class="halo" cx="${x(P.length - 1)}" cy="${y(P[P.length - 1].price)}" r="5" fill="none" stroke="${P[P.length - 1].side === "buy" ? "#22d39a" : "#ff5f6d"}" stroke-width="2"/>
    ${P.map((p, i) => `<circle class="dot${fresh && i === P.length - 1 ? " pop" : ""}" style="--i:${i}" cx="${x(i)}" cy="${y(p.price)}" r="4.5" fill="${p.side === "buy" ? "#22d39a" : "#ff5f6d"}" stroke="#050d0a" stroke-width="2"><title>${p.side} at ${fmt(p.price, 2)}</title></circle>`).join("")}
    <text x="636" y="${y(hi) - 6}" text-anchor="end" fill="#7f9c8f" font-size="11" font-family="JetBrains Mono">${fmt(hi, 1)}</text>
    <text x="636" y="${y(lo) + 14}" text-anchor="end" fill="#7f9c8f" font-size="11" font-family="JetBrains Mono">${fmt(lo, 1)}</text>`;
}

function ring(s) {
  const tot = s.copies + s.skips + (s.notCopied || 0); const pct = tot ? s.copies / tot : 0; const C = 2 * Math.PI * 48;
  $("#ring").innerHTML = `<circle cx="60" cy="60" r="48" fill="none" stroke="rgba(255,95,109,.35)" stroke-width="12"/>
    <circle cx="60" cy="60" r="48" fill="none" class="arc" stroke="#22d39a" stroke-width="12" stroke-linecap="round" stroke-dasharray="${(C * pct).toFixed(1)} ${C.toFixed(1)}"/>
    <circle cx="60" cy="60" r="34" fill="none" stroke="rgba(34,211,154,.15)" stroke-width="4"/>`;
  $("#ringPct").textContent = tot ? `${Math.round(pct * 100)}%` : "—";
}

function bars(series, fresh) {
  const S = series.slice(-30); const svg = $("#bars"); if (!S.length) { svg.innerHTML = ""; return; }
  const usd = S.map((p) => p.size); const max = Math.max(...usd); const w = 300 / S.length;
  svg.innerHTML = S.map((p, i) => { const h = Math.max(4, (usd[i] / max) * 30); return p.side === "buy"
    ? `<rect class="up${fresh && i === S.length - 1 ? " pop" : ""}" style="--i:${i}" x="${i * w + 1}" y="${35 - h}" width="${Math.max(2, w - 3)}" height="${h}" rx="1.5" fill="#22d39a"/>`
    : `<rect class="dn${fresh && i === S.length - 1 ? " pop" : ""}" style="--i:${i}" x="${i * w + 1}" y="35" width="${Math.max(2, w - 3)}" height="${h}" rx="1.5" fill="#ff5f6d"/>`; }).join("") + `<line x1="0" x2="300" y1="35" y2="35" stroke="rgba(57,214,155,.2)"/>`;
}

function followers(rec) {
  const me = wallet.address?.toLowerCase();
  $("#followers").innerHTML = rec.followers.length ? rec.followers.map((f) => {
    const up = f.pnl >= 0; const r = f.rules || {};
    return `<div class="frow${f.address === me ? " me" : ""}"><span class="fav">${esc(f.address.slice(2, 4).toUpperCase())}</span>
      <div><div class="fa">${esc(short(f.address))}${f.address === me ? " · you" : ""}</div><div class="fr">${r.sizeBps / 100}% size · max ${fmt(r.maxPerTrade, 0)} · guard ${r.maxSlippageBps / 100}%${r.paused ? " · paused" : ""}</div></div>
      <div class="fv">${fmt(f.value, 1)}<div class="fr">value</div></div>
      <div class="fv ${up ? "up" : "down"}">${up ? "+" : ""}${fmt(f.pnl, 2)}<div class="fr">${f.copies} copies</div></div></div>`;
  }).join("") : `<p class="empty">No copiers yet. Connect a wallet and press "Copy this trader".</p>`;
}

function ledger(rec) {
  const rows = [...rec.trades].reverse();
  $("#ledgerRows").innerHTML = rows.length ? rows.map((r) => {
    const asset = r.asset || "dETH";
    const tokIn = r.side === "buy" ? "dUSD" : asset, tokOut = r.side === "buy" ? asset : "dUSD";
    const chainName = r.originChain === "ethereum" ? "Ethereum" : "Base";
    const otx = (r.originChain === "ethereum" ? X.ethereum : X.base)(r.originTx);
    const copies = r.results.map((c) => c.result === "copied"
      ? `<div class="copyline"><span class="dmk">〃 〃</span>${esc(short(c.follower))} with ${small(c.copyIn)} ${tokIn} → ${small(c.copyOut)} ${tokOut}<a href="${X.uni(c.tx)}" target="_blank" rel="noopener">Unichain tx</a></div>`
      : `<div class="copyline skip"><span class="dmk">✕</span>${esc(short(c.follower))} not copied: <span class="why">${esc(c.reason)}</span><a href="${X.uni(c.tx)}" target="_blank" rel="noopener">Unichain tx</a></div>`).join("")
      || (r.unwatched ? `<div class="copyline skip">Made while setting up, before Ditto watched this pool. Nothing to copy.</div>` : "")
      || (r.notCopied ? `<div class="copyline skip"><span class="dmk">✕</span>Nobody copied: <span class="why">${esc(asset)} is ${esc(r.notCopied).replace("this chain", "Unichain")}</span>, so no money moved${r.hubTx ? `<a href="${X.uni(r.hubTx)}" target="_blank" rel="noopener">Unichain tx</a>` : ""}</div>`
      : `<div class="copyline skip">${r.reactiveTx ? "Reactive asked for the copy, landing on Unichain…" : "Waiting for Reactive Network…"}</div>`);
    const badge = r.unwatched ? `<span class="badge wait">setup</span>` : r.results.length || r.notCopied ? `<span class="badge ok">${r.latency ?? "?"} s</span>` : `<span class="badge wait">on its way</span>`;
    const fresh = !first && !seen.has(r.originTx) ? " fresh" : "";
    return `<div class="entry${fresh}"><span class="when">${esc(time(r.originTs))}</span>
      <div class="lead"><span class="chip ${r.originChain === "ethereum" ? "eth" : "base"}">${chainName}</span>${r.venue === "Uniswap v4" ? `<span class="chip uni">Uniswap v4</span>` : /any router/.test(r.venue || "") ? `<span class="chip uni">Uniswap v4 · any router</span>` : ""} Leader <b class="${r.side}">${r.side === "buy" ? "bought" : "sold"}</b> with ${small(r.leaderIn)} ${tokIn} → ${small(r.leaderOut)} ${tokOut}<a href="${otx}" target="_blank" rel="noopener">${chainName} tx</a>${r.reactiveTx ? `<a href="${X.lasna(r.reactiveTx)}" target="_blank" rel="noopener">Lasna tx</a>` : ""}</div>
      ${badge}<div class="copies">${copies}</div></div>`;
  }).join("") : `<p class="empty">No trades yet.</p>`;
  rows.forEach((r) => seen.add(r.originTx)); first = false;
}

function contracts(a) {
  $("#contracts").innerHTML = [["Leader pool dETH · Base Sepolia", X.baseA(a.base.pool), a.base.pool], ["Leader pool dETH · Ethereum Sepolia", `https://sepolia.etherscan.io/address/${a.ethereum?.pool}`, a.ethereum?.pool], ["Leader pool dMEME (not on Unichain) · Base Sepolia", X.baseA(a.base.memePool), a.base.memePool], ["DittoReactive · Lasna", X.lasnaA(a.lasna.reactive), a.lasna.reactive],
    ["DittoHub · Unichain Sepolia", X.uniA(a.unichain.hub), a.unichain.hub], ["Ditto router on Uniswap v4 · Unichain Sepolia (copies)", X.uniA(a.unichain.pool), a.unichain.pool], ["Ditto router on Uniswap v4 · Base Sepolia (leader)", X.baseA(a.uniswapV4?.base?.router), a.uniswapV4?.base?.router], ["Ditto router on Uniswap v4 · Ethereum Sepolia (leader)", `https://sepolia.etherscan.io/address/${a.uniswapV4?.ethereum?.router}`, a.uniswapV4?.ethereum?.router], ["DittoCopyHook (Uniswap v4 hook) · Base Sepolia (leader trades with any router)", X.baseA(a.uniswapV4?.base?.hook), a.uniswapV4?.base?.hook], ["DittoCopyHook (Uniswap v4 hook) · Ethereum Sepolia", `https://sepolia.etherscan.io/address/${a.uniswapV4?.ethereum?.hook}`, a.uniswapV4?.ethereum?.hook], ["Uniswap v4 PoolManager · Unichain Sepolia", X.uniA(a.uniswapV4?.unichain?.poolManager), a.uniswapV4?.unichain?.poolManager]]
    .map(([l, h, v]) => `<div>${esc(l)}: <a href="${h}" target="_blank" rel="noopener">${esc(v)}</a></div>`).join("");
}

function tracking(rec) {
  if (!pendingTx) return;
  const r = rec.trades.find((t) => t.originTx?.toLowerCase() === pendingTx.toLowerCase());
  step("sent"); if (r?.reactiveTx || r?.results?.length) step("seen");
  if (r?.results?.length) {
    step("done");
    const c = r.results.filter((x) => x.result === "copied").length;
    $("#trymsg").textContent = `${c} of ${r.results.length} copiers copied it on Unichain, ${r.latency} s after the leader's trade.`;
    pendingTx = null; $("#lead").disabled = false;
  } else if (Date.now() - pendingAt > 90e3) { $("#trymsg").textContent = "Still on its way across the testnets. It will appear in the ledger."; pendingTx = null; $("#lead").disabled = false; }
}
function step(n) {
  const li = document.querySelector(`#steps li[data-s="${n}"]`);
  if (li && !li.classList.contains("on")) { li.classList.add("on"); li.insertAdjacentHTML("beforeend", `<small>${((Date.now() - pendingAt) / 1000).toFixed(1)} s</small>`); }
}

async function load() { try { const r = await fetch("/api/record", { cache: "no-store" }); if (r.ok) render(await r.json()); } catch {} }

$("#lead").addEventListener("click", async () => {
  $("#lead").disabled = true; $("#trymsg").textContent = ""; $("#steps").hidden = false;
  document.querySelectorAll("#steps li").forEach((li) => { li.classList.remove("on"); li.querySelector("small")?.remove(); });
  try {
    const r = await fetch("/api/lead", { method: "POST" }); const j = await r.json();
    if (!r.ok) { $("#trymsg").textContent = j.error || "Could not trade right now."; $("#lead").disabled = false; return; }
    pendingTx = j.tx; pendingAt = j.sentAt || Date.now(); step("sent");
    $("#trymsg").innerHTML = `Leader ${j.side === "buy" ? "is buying with" : "is selling"} ${esc(j.amount)} ${j.side === "buy" ? "dUSD" : "dETH"} · <a href="${X.base(j.tx)}" target="_blank" rel="noopener">Base tx</a>`;
  } catch { $("#trymsg").textContent = "Could not reach the server."; $("#lead").disabled = false; }
});

// ---------------- wallet (MetaMask, Unichain Sepolia) ----------------
const CHAIN = { id: "0x515", name: "Unichain Sepolia", rpc: "https://sepolia.unichain.org", explorer: "https://sepolia.uniscan.xyz" };
const wallet = { address: null };
const E = window.ethereum;
const hex = (n) => BigInt(n).toString(16).padStart(64, "0");
const addrW = (a) => a.toLowerCase().replace("0x", "").padStart(64, "0");
const wei = (v) => BigInt(Math.round(Number(v) * 1e6)) * 10n ** 12n;
const fromWei = (h) => Number(BigInt(h)) / 1e18;
async function call(to, data) { return E.request({ method: "eth_call", params: [{ to, data }, "latest"] }); }
async function sendTx(to, data, label) {
  const li = document.createElement("li"); li.textContent = `${label}: confirm in your wallet…`; $("#txSteps").append(li);
  // MetaMask refuses (4100) when the site's permission for this account has lapsed (wallet locked, account
  // switched, or the site disconnected). Ask again for the account and the right network, then send.
  const ready = async () => {
    let accs = await E.request({ method: "eth_accounts" }).catch(() => []);
    if (!accs.length || !accs.map((a) => a.toLowerCase()).includes(String(wallet.address).toLowerCase())) accs = await E.request({ method: "eth_requestAccounts" });
    if (!accs.length) throw new Error("wallet: unlock MetaMask and connect it to this site");
    if (String(wallet.address).toLowerCase() !== accs[0].toLowerCase()) { wallet.address = accs[0]; await refreshWallet(); }
    if ((await E.request({ method: "eth_chainId" })) !== CHAIN.id) await E.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN.id }] });
  };
  let hash;
  try { await ready(); hash = await E.request({ method: "eth_sendTransaction", params: [{ from: wallet.address, to, data }] }); }
  catch (e) {
    if (e?.code !== 4100 && !/not been authorized/i.test(e?.message || "")) { li.remove(); throw e; }
    await E.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] }).catch(() => {});
    try { await ready(); hash = await E.request({ method: "eth_sendTransaction", params: [{ from: wallet.address, to, data }] }); }
    catch (e2) { li.remove(); throw new Error("wallet: MetaMask didn't allow this account. Open MetaMask, unlock it, pick the account shown here and connect it to this site, then try again."); }
  }
  li.innerHTML = `${esc(label)}: sent · <a href="${X.uni(hash)}" target="_blank" rel="noopener">tx</a>`;
  for (let i = 0; i < 90; i++) {
    const rc = await E.request({ method: "eth_getTransactionReceipt", params: [hash] }).catch(() => null);
    if (rc) { if (rc.status !== "0x1") throw new Error(`${label} failed`); li.classList.add("done"); li.innerHTML = `${esc(label)}: done · <a href="${X.uni(hash)}" target="_blank" rel="noopener">tx</a>`; return hash; }
    await new Promise((ok) => setTimeout(ok, 1500));
  }
  throw new Error(`${label} is taking long; check the explorer`);
}
async function connect() {
  if (!E) { $("#pmsg").textContent = "No wallet found. Install MetaMask, then reload."; return false; }
  const [acc] = await E.request({ method: "eth_requestAccounts" });
  try { await E.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN.id }] }); }
  catch (e) {
    if (e.code === 4902 || /Unrecognized|not been added/i.test(e.message || "")) await E.request({ method: "wallet_addEthereumChain", params: [{ chainId: CHAIN.id, chainName: CHAIN.name, rpcUrls: [CHAIN.rpc], nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, blockExplorerUrls: [CHAIN.explorer] }] });
    else throw e;
  }
  wallet.address = acc; $("#connect").textContent = short(acc); $("#wAct").textContent = "Refresh";
  await refreshWallet(); return true;
}
async function refreshWallet() {
  if (!wallet.address || !REC) return;
  const a = REC.addresses.unichain;
  const [eth, usd, deth] = await Promise.all([E.request({ method: "eth_getBalance", params: [wallet.address, "latest"] }), call(a.dUSD, "0x70a08231" + addrW(wallet.address)), call(a.dETH, "0x70a08231" + addrW(wallet.address))]);
  wallet.eth = fromWei(eth); wallet.usd = fromWei(usd); wallet.deth = fromWei(deth);
  $("#wName").textContent = `Wallet · ${short(wallet.address)}`;
  $("#wBal").textContent = `${fmt(wallet.usd, 1)} dUSD · ${small(wallet.deth)} dETH · ${small(wallet.eth)} ETH for gas`;
  mine(REC);
}
function mine(rec) {
  const me = wallet.address?.toLowerCase(); const f = rec.followers.find((x) => x.address === me);
  $("#newBox").hidden = !!f; $("#mineBox").hidden = !f; if (!f) return;
  $("#mValue").textContent = `${fmt(f.value, 2)} dUSD`; $("#mPnl").textContent = `${f.pnl >= 0 ? "+" : ""}${fmt(f.pnl, 2)}`;
  $("#mB0").textContent = fmt(f.bal0, 2); $("#mB1").textContent = small(f.bal1); $("#mCopies").textContent = f.copies;
  $("#mRules").textContent = `${f.rules.sizeBps / 100}% · ≤${fmt(f.rules.maxPerTrade, 0)} · ${f.rules.maxSlippageBps / 100}%`;
  $("#pause").textContent = f.rules.paused ? "Resume" : "Pause"; $("#pause").dataset.paused = f.rules.paused ? "1" : "";
}
const guard = (fn) => async () => { $("#pmsg").textContent = ""; try { if (!wallet.address && !(await connect())) return; await fn(); await refreshWallet(); load(); } catch (e) { $("#pmsg").textContent = (e?.message || String(e)).replace(/^.*?:\s*/, "").slice(0, 160); } };
function open() { $("#panel").classList.add("open"); $("#panel").setAttribute("aria-hidden", "false"); $("#scrim").hidden = false; }
function close() { $("#panel").classList.remove("open"); $("#panel").setAttribute("aria-hidden", "true"); $("#scrim").hidden = true; }
$("#copyBtn").addEventListener("click", open);
document.querySelectorAll("[data-open]").forEach((b) => b.addEventListener("click", open));
document.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", close));
$("#scrim").addEventListener("click", close);
$("#connect").addEventListener("click", guard(async () => { await connect(); open(); }));
$("#wAct").addEventListener("click", guard(async () => { if (!wallet.address) await connect(); else await refreshWallet(); }));
$("#size").addEventListener("input", (e) => { $("#sizeLbl").textContent = `${e.target.value}%`; });
$("#max").addEventListener("click", () => { if (wallet.usd != null) $("#amt").value = Math.floor(wallet.usd); });
$("#getUsd").addEventListener("click", guard(async () => { await sendTx(REC.addresses.unichain.dUSD, "0x40c10f19" + addrW(wallet.address) + hex(wei(1000)), "Mint 1,000 test dUSD"); }));
$("#getGas").addEventListener("click", guard(async () => {
  const r = await fetch("/api/gas", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: wallet.address }) }); const j = await r.json();
  $("#pmsg").textContent = j.ok ? (j.tx ? "Test gas sent. Waiting for it to land…" : j.note) : j.error;
  if (j.tx) for (let i = 0; i < 10; i++) { await new Promise((ok) => setTimeout(ok, 2000)); await refreshWallet(); if (wallet.eth > 0) { $("#pmsg").textContent = "Test gas arrived. Next: Get 1,000 test dUSD."; break; } }
}));
$("#start").addEventListener("click", guard(async () => {
  if (REC.summary.followers >= 3) throw new Error("full: this testnet hub has 3 copiers already. Try again later.");
  const amt = Number($("#amt").value), cap = Number($("#cap").value), size = Number($("#size").value) * 100, slip = Number($("#slip").value);
  if (!(amt > 0)) throw new Error("amount: enter how much dUSD to invest");
  if (wallet.eth < 0.00005) throw new Error("gas: you need a little Unichain Sepolia ETH. Press Get test gas.");
  if (wallet.usd < amt) throw new Error(`funds: you have ${fmt(wallet.usd, 1)} dUSD. Press Get 1,000 test dUSD first.`);
  const hub = REC.addresses.unichain.hub; const amtW = wei(amt);
  const allow = BigInt(await call(REC.addresses.unichain.dUSD, "0xdd62ed3e" + addrW(wallet.address) + addrW(hub)));
  if (allow < amtW) await sendTx(REC.addresses.unichain.dUSD, "0x095ea7b3" + addrW(hub) + hex(amtW), "Allow the hub to take your dUSD");
  await sendTx(hub, "0x3edc7e3b" + hex(size) + hex(wei(cap)) + hex(slip) + hex(amtW) + hex(0), "Start copying");
  $("#pmsg").textContent = "You're copying. Press 'Make the leader trade' to see your first copy.";
}));
$("#pause").addEventListener("click", guard(async () => { const p = !$("#pause").dataset.paused; await sendTx(REC.addresses.unichain.hub, "0x16c38b3c" + hex(p ? 1 : 0), p ? "Pause copying" : "Resume copying"); }));
$("#leave").addEventListener("click", guard(async () => { if (!confirm("Withdraw everything and stop copying? Your dUSD and dETH go back to your wallet.")) return; await sendTx(REC.addresses.unichain.hub, "0x7865bc11", "Withdraw all and stop"); }));
if (E) E.on?.("accountsChanged", (accs) => { wallet.address = accs[0] || null; refreshWallet(); });

// left menu: hidden until the ☰ button is clicked
const side = $("#side");
function setSide(on) { side.classList.toggle("open", on); side.setAttribute("aria-hidden", on ? "false" : "true"); $("#menuBtn").setAttribute("aria-expanded", on ? "true" : "false"); $("#sideScrim").hidden = !on; }
$("#menuBtn").addEventListener("click", () => setSide(!side.classList.contains("open")));
$("#sideScrim").addEventListener("click", () => setSide(false));
side.querySelectorAll("a").forEach((a) => a.addEventListener("click", () => setSide(false)));
document.addEventListener("keydown", (e) => { if (e.key === "Escape") { setSide(false); close(); } });

load(); setInterval(load, 2500);
