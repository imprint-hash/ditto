// Ditto page: reads the on-chain record from /api/record and lets a visitor make the test leader trade.
const EXPL = {
  base: (h) => `https://sepolia.basescan.org/tx/${h}`,
  lasna: (h) => `https://lasna.reactscan.net/tx/${h}`,
  unichain: (h) => `https://sepolia.uniscan.xyz/tx/${h}`,
  baseAddr: (a) => `https://sepolia.basescan.org/address/${a}`,
  lasnaAddr: (a) => `https://lasna.reactscan.net/address/${a}`,
  uniAddr: (a) => `https://sepolia.uniscan.xyz/address/${a}`,
};
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const num = (v, d = 4) => (v == null ? "—" : Number(v) >= 1 ? Number(v).toLocaleString("en", { maximumFractionDigits: 2 }) : Number(Number(v).toPrecision(d)).toString());
const tok = (side, which) => (side === "buy" ? (which === "in" ? "dUSD" : "dETH") : (which === "in" ? "dETH" : "dUSD"));
const time = (ts) => new Date(ts * 1000).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });
let seen = new Set(); let first = true; let pendingTx = null; let pendingAt = 0;

function render(rec) {
  const s = rec.summary;
  $("#stats").innerHTML = [
    [s.copied, "copies"], [s.skipped, "skipped by your rules"],
    [s.medianLatency == null ? "—" : `${s.medianLatency} s`, "typical delay"], [s.maxLatency == null ? "—" : `${s.maxLatency} s`, "slowest copy"],
  ].map(([v, l]) => `<div class="stat"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join("");

  const rows = [...rec.trades].reverse();
  $("#ledgerRows").innerHTML = rows.length ? rows.map((r) => {
    const verb = r.side === "buy" ? "bought" : "sold";
    const leader = `<div class="line">Leader ${verb} with ${num(r.leaderIn)} ${tok(r.side, "in")} → ${num(r.leaderOut)} ${tok(r.side, "out")}<a href="${EXPL.base(r.originTx)}" target="_blank" rel="noopener">Base tx</a></div>`;
    let ditto, stamp;
    if (r.result === "copied") {
      ditto = `<div class="line ditto"><span class="dm">〃</span><span class="dm">〃</span> with ${num(r.copyIn)} ${tok(r.side, "in")} → ${num(r.copyOut)} ${tok(r.side, "out")}${r.reactiveTx ? `<a href="${EXPL.lasna(r.reactiveTx)}" target="_blank" rel="noopener">Lasna tx</a>` : ""}<a href="${EXPL.unichain(r.copyTx)}" target="_blank" rel="noopener">Unichain tx</a></div>`;
      stamp = `<span class="stamp ok">Copied · ${esc(r.latency)} s</span>`;
    } else if (r.result === "skipped") {
      ditto = `<div class="line ditto">Not copied: ${esc(r.reason)}${r.reactiveTx ? `<a href="${EXPL.lasna(r.reactiveTx)}" target="_blank" rel="noopener">Lasna tx</a>` : ""}<a href="${EXPL.unichain(r.copyTx)}" target="_blank" rel="noopener">Unichain tx</a></div>`;
      stamp = `<span class="stamp skip">Skipped · ${esc(r.latency ?? "")} s</span>`;
    } else {
      ditto = `<div class="line ditto">${r.reactiveTx ? "Reactive Network asked for the copy…" : "Waiting for Reactive Network…"}</div>`;
      stamp = `<span class="stamp wait">On its way</span>`;
    }
    const fresh = !first && !seen.has(r.originTx) ? " fresh" : "";
    return `<div class="entry${fresh}" role="listitem"><span class="when">${esc(time(r.originTs))}</span>${leader}${stamp}${ditto}</div>`;
  }).join("") : `<p class="empty">No trades yet. Press "Make the leader trade" above.</p>`;
  rows.forEach((r) => seen.add(r.originTx)); first = false;

  const a = rec.addresses;
  $("#contracts").innerHTML = [
    ["Leader pool (Base Sepolia)", EXPL.baseAddr(a.base.pool), a.base.pool],
    ["DittoReactive (Lasna)", EXPL.lasnaAddr(a.lasna.reactive), a.lasna.reactive],
    ["DittoVault (Unichain Sepolia)", EXPL.uniAddr(a.unichain.vault), a.unichain.vault],
    ["Copy pool (Unichain Sepolia)", EXPL.uniAddr(a.unichain.pool), a.unichain.pool],
    ["Leader wallet", EXPL.baseAddr(a.leader), a.leader],
  ].map(([l, h, v]) => `<div>${esc(l)}: <a href="${h}" target="_blank" rel="noopener">${esc(v)}</a></div>`).join("");

  if (pendingTx) {
    const r = rec.trades.find((t) => t.originTx?.toLowerCase() === pendingTx.toLowerCase());
    step("sent");
    if (r?.reactiveTx || r?.result) step("seen");
    if (r?.result) {
      step("done");
      $("#trymsg").textContent = r.result === "copied" ? `Copied on Unichain ${r.latency} s after the leader's trade.` : `Ditto chose not to copy: ${r.reason}.`;
      pendingTx = null; $("#lead").disabled = false;
    } else if (Date.now() - pendingAt > 90e3) {
      $("#trymsg").textContent = "Still waiting on the testnets. It will appear in the ledger when it lands.";
      pendingTx = null; $("#lead").disabled = false;
    }
  }
}

function step(name) {
  const li = document.querySelector(`#steps li[data-s="${name}"]`);
  if (li && !li.classList.contains("on")) {
    li.classList.add("on");
    li.insertAdjacentHTML("beforeend", `<small>${((Date.now() - pendingAt) / 1000).toFixed(1)} s</small>`);
  }
}

async function load() {
  try { const r = await fetch("/api/record", { cache: "no-store" }); if (r.ok) render(await r.json()); } catch {}
}

$("#lead").addEventListener("click", async () => {
  $("#lead").disabled = true; $("#trymsg").textContent = "";
  document.querySelectorAll("#steps li").forEach((li) => { li.classList.remove("on"); li.querySelector("small")?.remove(); });
  try {
    const r = await fetch("/api/lead", { method: "POST" });
    const j = await r.json();
    if (!r.ok) { $("#trymsg").textContent = j.error || "Could not trade right now."; $("#lead").disabled = false; return; }
    pendingTx = j.tx; pendingAt = j.sentAt || Date.now();
    $("#trymsg").innerHTML = `Leader ${j.side === "buy" ? "is buying with" : "is selling"} ${esc(j.amount)} ${j.side === "buy" ? "dUSD" : "dETH"}: <a href="${EXPL.base(j.tx)}" target="_blank" rel="noopener">Base tx</a>`;
    step("sent");
  } catch { $("#trymsg").textContent = "Could not reach the server."; $("#lead").disabled = false; }
});

load();
setInterval(load, 2500);
