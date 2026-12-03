// Scroll reveal, chart play-in and count-up. Charts animate once when first seen, not on every 2.5 s refresh.
(() => {
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const fx = (window.dittoFx = { after() {} });
  if (still || !("IntersectionObserver" in window)) return;

  const play = (svg) => {
    if (!svg.childElementCount) { svg.dataset.want = "1"; return; }
    svg.dataset.want = "0";
    svg.classList.remove("anim"); void svg.getBoundingClientRect(); svg.classList.add("anim");
    clearTimeout(svg._t); svg._t = setTimeout(() => svg.classList.remove("anim"), 2300);
  };
  // app.js calls this after each chart redraw: plays a chart that was revealed before its data arrived.
  fx.after = (svg) => { if (svg.dataset.want === "1" && svg.childElementCount) play(svg); };

  const countUp = (el) => {
    const m = /^(\D*)([\d,]+(?:\.\d+)?)(.*)$/.exec(el.textContent.trim());
    if (!m) { if ((el._tries = (el._tries || 0) + 1) < 8) setTimeout(() => countUp(el), 500); return; }
    const target = parseFloat(m[2].replace(/,/g, "")); const dec = (m[2].split(".")[1] || "").length;
    const t0 = performance.now(); let last = null;
    const tick = (now) => {
      if (last !== null && el.textContent !== last) return; // live data replaced it; stop
      const p = Math.min(1, (now - t0) / 1100); const e = 1 - Math.pow(1 - p, 3);
      last = m[1] + (target * e).toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec }) + m[3];
      el.textContent = last;
      if (p < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };

  const targets = [...document.querySelectorAll("main .card, main .tiles, .card")].filter((el, i, a) => a.indexOf(el) === i && !el.closest(".panel, .side"));
  const byParent = new Map();
  for (const el of targets) {
    const k = el.parentElement; const n = byParent.get(k) || 0; byParent.set(k, n + 1);
    el.style.setProperty("--d", `${n * 110}ms`);
    el.classList.add("rv");
  }

  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      const el = e.target; io.unobserve(el);
      el.classList.add("in");
      const delay = parseInt(el.style.getPropertyValue("--d")) || 0;
      setTimeout(() => {
        el.querySelectorAll("svg[id]").forEach(play);
        el.querySelectorAll(".hero-stats b, .speed-big b, .ring-mid b, .trader-stats b:not(:has(a))").forEach(countUp);
      }, delay + 150);
    }
  }, { threshold: 0, rootMargin: "0px 0px -8% 0px" });   // any part in view (a tall card can never be 18% visible)
  targets.forEach((el) => io.observe(el));
  // Safety net: nothing stays hidden if the observer never fires (old browsers, print, odd zoom levels).
  setTimeout(() => targets.forEach((el) => { if (!el.classList.contains("in") && el.getBoundingClientRect().top < innerHeight) el.classList.add("in"); }), 2500);
  addEventListener("scroll", () => targets.forEach((el) => { if (!el.classList.contains("in") && el.getBoundingClientRect().top < innerHeight * 0.95) el.classList.add("in"); }), { passive: true });
})();
