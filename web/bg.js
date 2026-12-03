// Ditto background: an ASCII field with two parallel ribbons (the 〃 mark), drifting slowly.
(() => {
  const c = document.createElement("canvas");
  c.className = "ascii-bg";
  c.setAttribute("aria-hidden", "true");
  document.body.prepend(c);
  const ctx = c.getContext("2d");
  const CH = " .·:-=+*%#$&@01xyz/\\|(){}[]<>~";
  const DENSE = "#$&@%*01";
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let W, H, cols, rows, cell, seed;

  function size() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    W = innerWidth; H = innerHeight;
    c.width = W * dpr; c.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cell = W < 700 ? 9 : 11;
    cols = Math.ceil(W / (cell * 0.62)); rows = Math.ceil(H / cell);
    seed = Array.from({ length: cols * rows }, () => Math.random());
    ctx.font = `${cell}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.textBaseline = "top";
  }

  // distance-based intensity for one ribbon running bottom-left to top-right
  function ribbon(x, y, t, offset) {
    const center = 0.62 - x * 0.55 + Math.sin(x * 5.2 + t * 0.35 + offset) * 0.06 + offset * 0.09;
    const d = Math.abs(y - center);
    const width = 0.045 + 0.02 * Math.sin(x * 3 + t * 0.2);
    return Math.max(0, 1 - d / width);
  }

  function frame(ms) {
    const t = ms / 1000;
    ctx.clearRect(0, 0, W, H);
    const cw = cell * 0.62;
    for (let j = 0; j < rows; j++) {
      const y = j / rows;
      for (let i = 0; i < cols; i++) {
        const x = i / cols;
        const r = Math.max(ribbon(x, y, t, 0), ribbon(x, y, t, 1));
        const s = seed[j * cols + i];
        const flicker = (Math.sin(t * 1.3 + s * 40) + 1) / 2;
        const v = r * (0.55 + 0.45 * flicker);
        if (v < 0.04 && s > 0.035) continue; // sparse dust away from the ribbons
        const a = v > 0.04 ? 0.1 + v * 0.55 : 0.08;
        const ch = v > 0.55 ? DENSE[((s * DENSE.length + t * 2) | 0) % DENSE.length] : CH[((s * CH.length | 0) + (v * 6 | 0)) % CH.length];
        // green on the left fading to violet on the right
        const g = Math.round(211 - x * 120), rr = Math.round(34 + x * 89), b = Math.round(154 + x * 101);
        ctx.fillStyle = `rgba(${rr},${g},${b},${a.toFixed(3)})`;
        ctx.fillText(ch, i * cw, j * cell);
      }
    }
    if (!still) requestAnimationFrame(frame);
  }

  addEventListener("resize", () => { size(); if (still) frame(0); });
  size();
  still ? frame(0) : requestAnimationFrame(frame);
})();
