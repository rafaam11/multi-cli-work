/* Pure helpers shared by the live renderer and the offline checks. */
(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Deck3DLayout = api;
})(typeof window === 'object' ? window : globalThis, function() {
  function clock() {
    let start = null, stopped = null, offset = 0;
    return {
      time(now) { if(start === null) start = now; return ((stopped === null ? now : stopped)-start-offset)/1000; },
      pause(now) { if(start === null) start = now; if(stopped === null) stopped = now; },
      resume(now) { if(stopped !== null) { offset += now-stopped; stopped = null; } },
      get paused() { return stopped !== null; }
    };
  }

  // Leader-line label layout. Labels stay next to their anchor: candidates are 8 directions around the
  // anchor point at a few short distances (never pushed to the frame edge). Input order = priority;
  // a label with no free slot is hidden instead of drifting away from what it names.
  // input: [{ax, ay, w, h, prev}]  (anchor in px, label size, previous slot index for stability)
  // obstacles: [{x, y, w, h}]  (controls, readout, …)
  // returns [{x, y, w, h, hidden, slot}]  (top-left corner)
  const DIRS = [[0, -1], [1, -1], [-1, -1], [1, 0], [-1, 0], [1, 1], [-1, 1], [0, 1]];
  const GAPS = [10, 22, 38];
  function slots(a) {
    const out = [];
    GAPS.forEach(g => DIRS.forEach(([dx, dy]) => {
      // horizontal neighbours sit beside the anchor; diagonal ones keep the label corner near it
      const cx = a.ax + dx * (a.w / 2 + g * (dy ? 0.6 : 1)), cy = a.ay + dy * (a.h / 2 + g);
      out.push({ x: cx - a.w / 2, y: cy - a.h / 2 });
    }));
    return out;
  }
  function labels(input, width, height, obstacles, pad) {
    pad = pad === undefined ? 4 : pad;
    const placed = [], gap = 4, out = [];
    const hit = (b, p) => b.x < p.x + p.w + gap && p.x < b.x + b.w + gap && b.y < p.y + p.h + gap && p.y < b.y + b.h + gap;
    const dots = input.map(a => ({ x: a.ax - 3, y: a.ay - 3, w: 6, h: 6 }));
    input.forEach((a, i) => {
      const cand = slots(a);
      const ok = s => {
        const b = { x: s.x, y: s.y, w: a.w, h: a.h };
        if (b.x < pad || b.y < pad || b.x + b.w > width - pad || b.y + b.h > height - pad) return null;
        if (placed.some(p => hit(b, p)) || (obstacles || []).some(p => hit(b, p))) return null;
        if (dots.some((d, j) => j !== i && hit(b, d))) return null;
        return b;
      };
      let best = null, slot = -1;
      if (a.prev !== undefined && a.prev >= 0 && cand[a.prev]) { best = ok(cand[a.prev]); if (best) slot = a.prev; }
      for (let k = 0; !best && k < cand.length; k++) { best = ok(cand[k]); if (best) slot = k; }
      if (best) { placed.push(best); out.push(Object.assign(best, { hidden: false, slot })); }
      else out.push({ x: a.ax - a.w / 2, y: a.ay - a.h - 10, w: a.w, h: a.h, hidden: true, slot: -1 });
    });
    return out;
  }
  // end point of a leader line: the point of rect r closest to (ax, ay)
  function edge(r, ax, ay) {
    return { x: Math.max(r.x, Math.min(r.x + r.w, ax)), y: Math.max(r.y, Math.min(r.y + r.h, ay)) };
  }
  return { clock, labels, edge };
});
