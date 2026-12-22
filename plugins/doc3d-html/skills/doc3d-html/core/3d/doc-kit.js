// doc3d-html — declarative 3D figures on top of deck3d.js (three.js r128). Load after deck3d.js.
// A document declares a figure with data only; no three.js code is needed:
//
//   DocKit.scene('install-flow', { type: 'pipeline', steps: [{ label: '다운로드', sub: 'exe', color: 'blue' }, …] });
//   <div class="view3d" data-scene="install-flow"><div class="fb"><img src="media/3d/install-flow.webp" alt=""></div>
//     <div class="readout"></div><div class="hint">드래그 회전 · 휠 확대</div></div>
//
// Types: pipeline · stack · network · bars · board · tree · hero (fields in references/deck3d-api.md).
// Common fields: stages [{focus: [index | id …], text, yaw, pitch}], yaw, pitch, fill, auto, panel, readout.
// Stage controls in the same <section>: .stepsel button[data-st] (+ "auto"), .steps > li[data-st], .stepdoc [data-doc].
// Colours: 'blue' 'navy' 'cyan' 'orange' 'ok' 'warn' 'bad' 'purple' 'steel' 'soft' 'white' 'dark' 'folder', a hex number or '#rrggbb'.
// Units: scene units ≈ cm, y up, ground at y = 0.
window.DocKit = (function () {
  const D = window.Deck3D;
  const C = {
    navy: 0x0f2a4a, blue: 0x1e5aa8, cyan: 0x00a6e8, orange: 0xe07b22, ok: 0x2a9d8f, green: 0x2a9d8f, warn: 0xd69e2e,
    bad: 0xd9534f, red: 0xd9534f, purple: 0x6b46c1, steel: 0x8796a8, soft: 0xc9d4e2, white: 0xeef2f7, dark: 0x2d3748,
    folder: 0xe9b44c, line: 0x9fb0c6, base: 0xe3e9f1
  };
  const LBC = { blue: 'n', navy: 'n', cyan: 'c', orange: 'o', warn: 'o', folder: 'o', ok: 'g', green: 'g', bad: 'r', red: 'r' };
  const STATUS = { ok: 'ok', warn: 'warn', bad: 'bad', todo: 'soft', na: 'soft' };
  const STATUS_TXT = { ok: '완료', warn: '주의', bad: '미흡', todo: '대기', na: '해당 없음' };

  function col(c) {
    if (c === undefined || c === null) return C.blue;
    if (typeof c === 'number') return c;
    if (C[c] !== undefined) return C[c];
    return new THREE.Color(c).getHex();
  }
  const lbc = c => (typeof c === 'string' && LBC[c]) || 'n';
  const tint = (c, k) => new THREE.Color(col(c)).lerp(new THREE.Color(0xffffff), k).getHex();
  const ease = (x, a, b) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const strip = h => String(h || '').replace(/<small>.*?<\/small>/g, '').replace(/<[^>]+>/g, '').trim();
  const labelHtml = (label, sub) => (label || '') + (sub ? '<small>' + sub + '</small>' : '');
  const mat = (color, o) => D.mat(THREE, col(color), Object.assign({ rough: 0.42 }, o || {}));

  // rounded block, bottom on y = 0
  function block(w, h, d, color, r, o) {
    const m = new THREE.Mesh(D.rbox(THREE, w, h, d, r === undefined ? Math.min(3, h / 3) : r), mat(color, o));
    m.position.y = h / 2;
    return m;
  }

  // icon-like props; each returns {g, h} with the group's bottom at y = 0
  function shape(kind, color) {
    const g = new THREE.Group(), add = (o, x, y, z) => { o.position.set(x || 0, (y || 0) + o.position.y, z || 0); g.add(o); return o; };
    let h = 12;
    switch (kind) {
      case 'pc': {
        add(block(12, 1.2, 8, 'steel', 0.5), 0, 0, 0);
        const neck = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.1, 8, 12), mat('steel')); neck.position.y = 5; g.add(neck);
        add(block(30, 19, 2, 'dark', 1), 0, 8, 0);
        add(block(27, 16, 0.4, color, 0.2, { emissive: tint(color, 0.3) }), 0, 9.5, 1.1).material.emissiveIntensity = 0.25;
        add(block(9, 22, 20, 'white', 1.5), 23, 0, -2);
        h = 27; break;
      }
      case 'server': {
        add(block(20, 36, 20, 'dark', 1.5), 0, 0, 0);
        for (let i = 0; i < 4; i++) add(block(15, 1.6, 0.6, color, 0.2, { emissive: col(color) }), 0, 6 + i * 7.5, 10.1);
        h = 36; break;
      }
      case 'db': {
        for (let i = 0; i < 3; i++) { const c = new THREE.Mesh(new THREE.CylinderGeometry(11, 11, 7, 32), mat(color)); c.position.y = 3.5 + i * 8.2; g.add(c); }
        h = 24; break;
      }
      case 'camera': {
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 0.9, 26, 10), mat('steel', { metal: 0.5, rough: 0.3 })); pole.position.y = 13; g.add(pole);
        add(block(10, 1, 10, 'steel', 0.4), 0, 0, 0);
        add(block(34, 6, 7, 'dark', 2), 0, 26, 0);
        [-12, 12].forEach(x => { const l = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 2.4, 1, 20), mat(color, { emissive: col(color) })); l.rotation.x = Math.PI / 2; l.position.set(x, 29, 3.8); g.add(l); });
        h = 32; break;
      }
      case 'user': {
        const b = new THREE.Mesh(new THREE.CylinderGeometry(4.6, 6, 15, 20), mat(color)); b.position.y = 7.5; g.add(b);
        const hd = new THREE.Mesh(new THREE.SphereGeometry(4.6, 20, 14), mat('white')); hd.position.y = 20.5; g.add(hd);
        h = 25; break;
      }
      case 'doc': {
        add(block(18, 24, 1.5, 'white', 0.6), 0, 0, 0);
        add(block(18, 4, 1.7, color, 0.6), 0, 20, 0);
        for (let i = 0; i < 3; i++) add(block(12, 1, 1.7, 'soft', 0.3), -1.5, 7 + i * 4, 0);
        g.rotation.x = -0.12;
        h = 24; break;
      }
      case 'folder': {
        add(block(24, 17, 4, color, 1), 0, 0, 0);
        add(block(9, 3, 4, color, 0.8), -7.5, 16, 0);
        h = 20; break;
      }
      case 'device': {
        add(block(28, 6, 22, color, 2), 0, 0, 0);
        add(block(16, 0.6, 10, 'dark', 0.2), 0, 6, -2);
        h = 7; break;
      }
      case 'cloud': {
        [[-8, 7, 0, 7], [0, 11, 0, 9], [8, 7, 0, 7], [0, 6, 4, 7]].forEach(([x, y, z, r]) => { const s = new THREE.Mesh(new THREE.SphereGeometry(r, 24, 16), mat(color)); s.position.set(x, y, z); g.add(s); });
        h = 20; break;
      }
      default: add(block(34, 12, 26, color, 3), 0, 0, 0); h = 12;
    }
    return { g, h };
  }

  // stage binding — .stepsel button[data-st] (0-based | "auto"), .steps > li[data-st], .stepdoc [data-doc].
  // Sets box.dataset.on/ph (1-based, for label ph filters), calls set(i) with i 0-based, dispatches 'stage' (0-based).
  // "auto" cycles every opt.dwell ms while the tile is not paused. Returns an unbind function.
  function stages(box, n, set, opt) {
    opt = opt || {};
    const sec = box.closest('section') || document;
    const bar = sec.querySelector('.stepsel'), docs = sec.querySelector('.stepdoc');
    const btns = bar ? [...bar.querySelectorAll('button[data-st]')] : [];
    const items = [...sec.querySelectorAll('.steps > li[data-st]')];
    let auto = (btns.some(b => b.dataset.st === 'auto') && opt.auto !== false) || opt.auto === true, cur = opt.start || 0, timer = 0;
    const pick = i => {
      cur = Math.max(0, Math.min(n - 1, i));
      btns.forEach(b => b.classList.toggle('on', b.dataset.st === 'auto' ? auto : +b.dataset.st === cur));
      items.forEach(li => li.classList.toggle('on', +li.dataset.st === cur));
      if (docs) docs.querySelectorAll('[data-doc]').forEach(d => d.classList.toggle('on', +d.dataset.doc === cur));
      box.dataset.on = cur + 1; box.dataset.ph = cur + 1; set(cur);
      box.dispatchEvent(new CustomEvent('stage', { detail: cur }));
    };
    const arm = () => {
      clearInterval(timer);
      if (auto && n > 1) timer = setInterval(() => { if (!box.classList.contains('paused3d') && !box.classList.contains('expanded3d')) pick((cur + 1) % n); }, opt.dwell || 6500);
    };
    const hBar = e => {
      const b = e.target.closest('button[data-st]'); if (!b) return; e.stopPropagation();
      if (b.dataset.st === 'auto') { auto = true; pick(cur); } else { auto = false; pick(+b.dataset.st); }
      arm();
    };
    const hItem = e => { auto = false; pick(+e.currentTarget.dataset.st); arm(); };
    if (bar) bar.addEventListener('click', hBar);
    items.forEach(li => li.addEventListener('click', hItem));
    pick(cur); arm();
    return () => { clearInterval(timer); if (bar) bar.removeEventListener('click', hBar); items.forEach(li => li.removeEventListener('click', hItem)); };
  }

  // part panel (top-left, collapsible): parts = [{label, color, obj, on}]
  function panel(box, parts, opt) {
    opt = opt || {};
    const el = document.createElement('div'); el.className = 'mtools' + (opt.closed ? ' closed' : '');
    let h = '<button type="button" class="mt-h" aria-expanded="true">' + (opt.title || '표시') + ' <i>▾</i></button><div class="mt-b">';
    parts.forEach((p, i) => {
      h += '<label><input type="checkbox" data-i="' + i + '"' + (p.on === false ? '' : ' checked') + '><span class="sw" style="background:#' +
        new THREE.Color(col(p.color)).getHexString() + '"></span>' + strip(p.label) + '</label>';
    });
    h += '<button type="button" class="mt-reset">시점 초기화</button></div>';
    el.innerHTML = h;
    parts.forEach(p => { if (p.on === false) p.obj.visible = false; });
    ['pointerdown', 'click', 'wheel', 'touchstart', 'keydown'].forEach(t => el.addEventListener(t, e => e.stopPropagation(), { passive: t !== 'wheel' }));
    el.addEventListener('change', e => { const i = e.target.dataset.i; if (i !== undefined) parts[+i].obj.visible = e.target.checked; });
    el.querySelector('.mt-h').addEventListener('click', () => { const c = el.classList.toggle('closed'); el.querySelector('.mt-h').setAttribute('aria-expanded', String(!c)); });
    el.querySelector('.mt-reset').addEventListener('click', () => { const c = box.querySelector('.view3d-controls [data-act="reset"]'); if (c) c.click(); });
    box.appendChild(el);
    return el;
  }

  // ---- layouts: each returns {root, els: [{id, obj, h, label, color, lift:[x,y,z]}], packets(s, focus), extra labels} ----
  const pkGeo = () => new THREE.SphereGeometry(1, 16, 12);
  function packetMesh(color, r) {
    const m = new THREE.Mesh(pkGeo(), mat(color || 'cyan', { emissive: col(color || 'cyan') }));
    m.scale.setScalar(r || 2.2); m.userData.noShadow = true; m.renderOrder = 6;
    return m;
  }

  function pipeline(spec, root) {
    const steps = spec.steps || [], n = steps.length, SP = spec.spacing || 50, els = [], fx = [];
    const xs = steps.map((_, i) => i * SP - (n - 1) * SP / 2);
    root.add(block(n * SP + 6, 3, 30, 'base', 1.5)).position.y = -3;
    steps.forEach((s, i) => {
      const sh = shape(s.kind || 'box', s.color || 'blue');
      sh.g.position.set(xs[i], 0, 0); root.add(sh.g);
      els.push({ id: s.id || String(i), obj: sh.g, h: sh.h, label: labelHtml(s.label, s.sub), color: s.color || 'blue', lift: [0, 5, 0] });
    });
    const half = 17, yC = 5;
    for (let i = 0; i < n - 1; i++) {
      const a = xs[i] + half + 1, b = xs[i + 1] - half - 1, len = b - a;
      if (len <= 2) continue;
      const ar = D.arrow(THREE, [a, yC, 0], [1, 0, 0], len, mat('steel'), 0.9); ar.userData.link = i; root.add(ar);
      for (let j = 0; j < 2; j++) { const p = packetMesh(spec.packet); root.add(p); fx.push({ p, a, b, j }); }
    }
    return {
      els,
      tick(s) {
        fx.forEach(f => {
          const k = (s * 0.45 + f.j / 2) % 1;
          f.p.position.set(f.a + (f.b - f.a) * k, yC + 2.2 * Math.sin(k * Math.PI), 0);
        });
      },
      defaultStages: steps.map((st, i) => ({ focus: [i], text: st.text || strip(st.label) + (st.sub ? ' — ' + st.sub : '') }))
    };
  }

  function stack(spec, root) {
    const L = spec.layers || [], n = L.length, W = spec.width || 90, DP = spec.depth || 50, T = 7, G = spec.gap || 6, els = [], fx = [];
    L.forEach((l, i) => {
      const g = new THREE.Group(), y = (n - 1 - i) * (T + G);
      g.add(block(W, T, DP, l.color || 'blue', 2.5));
      const tag = new THREE.Object3D(); tag.position.set(W / 2 - 4, T, DP / 2 - 4); g.add(tag);
      g.position.y = y; root.add(g);
      els.push({ id: l.id || String(i), obj: g, h: T, anchor: tag, label: labelHtml(l.label, l.sub), color: l.color || 'blue', lift: [0, 0, 14] });
    });
    const top = (n - 1) * (T + G) + T + 6;
    if (spec.flow !== false) [-W / 3, 0, W / 3].forEach((x, c) => { for (let j = 0; j < 2; j++) { const p = packetMesh(spec.packet, 1.6); root.add(p); fx.push({ p, x, c, j }); } });
    return {
      els,
      tick(s) {
        fx.forEach(f => {
          const k = (s * 0.18 + f.j / 2 + f.c * 0.17) % 1, up = f.c === 1;
          f.p.position.set(f.x, up ? -2 + k * top : top - k * top, -DP / 2 - 3);
        });
      },
      defaultStages: L.map((l, i) => ({ focus: [i], text: l.text || strip(l.label) + (l.sub ? ' — ' + l.sub : '') }))
    };
  }

  function network(spec, root) {
    const nodes = spec.nodes || [], links = spec.links || [], els = [], idx = {}, fx = [], lk = [];
    nodes.forEach((nd, i) => {
      const pos = nd.pos || [Math.cos(i / nodes.length * Math.PI * 2) * 60, Math.sin(i / nodes.length * Math.PI * 2) * 60];
      const sh = shape(nd.kind || 'box', nd.color || 'blue');
      sh.g.position.set(pos[0], 0, pos[1]); root.add(sh.g);
      idx[nd.id || String(i)] = els.length;
      els.push({ id: nd.id || String(i), obj: sh.g, h: sh.h, label: labelHtml(nd.label, nd.sub), color: nd.color || 'blue', lift: [0, 5, 0] });
    });
    const V = THREE.Vector3, Y = 3;
    links.forEach((l, i) => {
      const [a, b, o] = Array.isArray(l) ? [l[0], l[1], l[2] || {}] : [l.from, l.to, l];
      const A = els[idx[a]], B = els[idx[b]]; if (!A || !B) { console.warn('DocKit link: unknown node', a, b); return; }
      const pa = new V(A.obj.position.x, Y, A.obj.position.z), pb = new V(B.obj.position.x, Y, B.obj.position.z), d = new V().subVectors(pb, pa);
      const cyl = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 0.8, 1, 10), mat(o.color || 'steel'));
      cyl.position.copy(pa).addScaledVector(d, 0.5); cyl.scale.y = d.length(); cyl.quaternion.setFromUnitVectors(new V(0, 1, 0), d.clone().normalize());
      cyl.userData.noShadow = true; root.add(cyl);
      const mid = new THREE.Object3D(); mid.position.copy(pa).addScaledVector(d, 0.5); mid.position.y = Y + 3; root.add(mid);
      const L = { id: o.id || a + '-' + b, a: idx[a], b: idx[b], obj: cyl, mid, label: o.label, k: 1 };
      lk.push(L);
      const dirs = o.both ? [1, -1] : [1];
      dirs.forEach(dr => { for (let j = 0; j < 2; j++) { const p = packetMesh(o.packet || spec.packet || (o.color && o.color !== 'steel' ? o.color : 'cyan'), 1.9); root.add(p); fx.push({ p, pa, pb, j, dr, L, sp: o.speed || 0.35 }); } });
    });
    return {
      els, links: lk,
      tick(s, F, FL) {
        fx.forEach(f => {
          const on = !F.size || FL.has(f.L.id) || (F.has(f.L.a) && F.has(f.L.b));
          f.p.visible = on;
          if (!on) return;
          let k = (s * f.sp + f.j / 2) % 1; if (f.dr < 0) k = 1 - k;
          f.p.position.lerpVectors(f.pa, f.pb, k); f.p.position.y += 3 * Math.sin(k * Math.PI);
        });
        lk.forEach(L => {
          const t = !F.size || FL.has(L.id) || (F.has(L.a) && F.has(L.b)) ? 1 : 0.2;
          if (Math.abs(L.k - t) > 0.003) { L.k += (t - L.k) * 0.12; D.mute(L.obj, L.k); }
        });
      }
    };
  }

  function bars(spec, root) {
    const it = spec.items || [], n = it.length, SP = spec.spacing || 24, H = spec.height || 60, els = [];
    const max = spec.max || Math.max(1e-9, ...it.map(x => x.value)) * 1.12, unit = spec.unit || '';
    const xs = it.map((_, i) => i * SP - (n - 1) * SP / 2);
    root.add(block(n * SP + 8, 2, 30, 'base', 1)).position.y = -2;
    const geo = new THREE.BoxGeometry(14, 1, 14); geo.translate(0, 0.5, 0);
    it.forEach((b, i) => {
      const g = new THREE.Group(); g.position.set(xs[i], 0, 0);
      const bar = new THREE.Mesh(geo, mat(b.color || 'blue')); g.add(bar);
      bar.scale.y = Math.max(0.01, H * b.value / max);   // full height for framing; tick() grows it from 0
      const top = new THREE.Object3D(); g.add(top);
      const foot = new THREE.Object3D(); foot.position.set(0, 0, 9); g.add(foot);
      root.add(g);
      els.push({ id: b.id || String(i), obj: g, bar, top, foot, h: H * b.value / max, label: '<b>' + (b.display || b.value + unit) + '</b>', name: b.label, color: b.color || 'blue', lift: [0, 0, 0] });
    });
    let tgt = null;
    if (spec.target) {
      const ty = H * spec.target.value / max;
      tgt = new THREE.Mesh(new THREE.BoxGeometry(n * SP + 6, 0.5, 0.5), mat('bad', { emissive: col('bad') }));
      tgt.position.set(0, ty, 8); tgt.userData.noShadow = true; root.add(tgt);
      const ta = new THREE.Object3D(); ta.position.set(n * SP / 2 + 3, ty, 8); root.add(ta);
      tgt.userData.anchor = ta;
    }
    let t0 = -1;
    return {
      els, target: tgt,
      restart() { t0 = -1; },
      tick(s) {
        if (t0 < 0) t0 = s;
        const dt = window.DECK3D_CLOCK !== undefined ? 99 : s - t0;   // frozen clock (still capture): fully grown
        els.forEach((e, i) => {
          const k = Math.max(0.001, ease(dt, i * 0.08, 1.1 + i * 0.08));
          e.bar.scale.y = Math.max(0.01, e.h * k); e.top.position.y = e.h * k + 1;
        });
      }
    };
  }

  function board(spec, root) {
    const it = spec.items || [], n = it.length, cols = spec.cols || Math.ceil(Math.sqrt(n * 1.6)), rows = Math.ceil(n / cols);
    const TW = 32, TD = 22, G = 8, els = [], lamps = [];
    it.forEach((t, i) => {
      const st = t.status || 'todo', c = STATUS[st] || 'soft', r = Math.floor(i / cols), q = i % cols;
      const g = new THREE.Group(); g.position.set((q - (cols - 1) / 2) * (TW + G), 0, (r - (rows - 1) / 2) * (TD + G));
      g.add(block(TW, 3, TD, tint(c, 0.72), 2));
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(3.4, 20, 14), mat(c, { emissive: col(c) })); lamp.position.set(0, 6.4, -3); g.add(lamp);
      lamps.push({ lamp, pulse: st === 'warn' || st === 'bad', i });
      root.add(g);
      els.push({ id: t.id || String(i), obj: g, h: 10, anchor: lamp, label: labelHtml(t.label, t.sub || STATUS_TXT[st]), color: c, lbc: lbc(c), lift: [0, 4, 0] });
    });
    return {
      els,
      tick(s) { lamps.forEach(l => { if (l.pulse) l.lamp.scale.setScalar(1 + 0.16 * Math.sin(s * 4 + l.i)); }); }
    };
  }

  function tree(spec, root) {
    const rows = [], els = [];
    (function walk(nd, depth, parent) {
      const r = { nd, depth, parent, i: rows.length }; rows.push(r);
      (nd.children || []).forEach(ch => walk(ch, depth + 1, r));
    })(spec.root || { name: 'root', children: [] }, 0, null);
    const DX = 22, DZ = 14, z0 = -(rows.length - 1) * DZ / 2;
    const ln = D.segs(THREE, rows.length * 2, C.line, 0.9); root.add(ln);
    let si = 0;
    rows.forEach(r => {
      const nd = r.nd, dir = nd.kind ? nd.kind === 'dir' : !!(nd.children && nd.children.length), x = r.depth * DX, z = z0 + r.i * DZ;
      const g = new THREE.Group(); g.position.set(x, 0, z);
      const c = nd.color || (dir ? 'folder' : 'white');
      if (dir) { g.add(block(16, 4, 10, c, 1.2)); const tab = block(6, 1.4, 4, c, 0.5); tab.position.set(-5, 4.4, -3); g.add(tab); }
      else { g.add(block(11, 2.4, 9, c, 0.8)); const st = block(11.2, 0.5, 2, nd.accent || 'blue', 0.2); st.position.set(0, 2.4, -3.4); g.add(st); }
      const tag = new THREE.Object3D(); tag.position.set(dir ? 8 : 5.5, dir ? 4 : 2.4, 0); g.add(tag);
      root.add(g);
      els.push({ id: nd.id || nd.name, obj: g, h: 4, anchor: tag, label: labelHtml(nd.name, nd.sub), color: c, lbc: dir ? 'o' : 'n', lift: [0, 3, 0] });
      if (r.parent) {
        const px = r.parent.depth * DX, pz = z0 + r.parent.i * DZ, V = THREE.Vector3;
        ln.set(si++, new V(px, 0.3, pz + 5), new V(px, 0.3, z)); ln.set(si++, new V(px, 0.3, z), new V(x - 8, 0.3, z));
      }
    });
    return { els };
  }

  function hero(spec, root) {
    const items = spec.items || [], n = Math.max(3, spec.cards || items.length || 4), cs = spec.colors || ['navy', 'blue', 'cyan', 'orange', 'ok'];
    const cards = [], els = [], dots = [];
    for (let i = 0; i < n; i++) {
      const g = new THREE.Group(), c = cs[i % cs.length];
      const card = new THREE.Mesh(D.rbox(THREE, 46, 28, 2.4, 2.5), mat(c, { rough: 0.35 })); g.add(card);
      for (let j = 0; j < 3; j++) {
        const bar = new THREE.Mesh(new THREE.BoxGeometry(j === 0 ? 26 : 34 - j * 8, 1.6, 0.3), mat('white', { opacity: 0.75 }));
        bar.position.set(-6 + (j === 0 ? -4 : -(j * 4) + 2), 7 - j * 5.5, 1.35); bar.userData.noShadow = true; g.add(bar);
      }
      const tag = new THREE.Object3D(); tag.position.set(20, 14, 0); g.add(tag);
      g.position.set(i * 12 - (n - 1) * 6, 24 + i * 9, -i * 12); g.rotation.set(-0.18, 0.32, 0);
      root.add(g); cards.push(g);
      if (items[i]) els.push({ id: String(i), obj: g, h: 0, anchor: tag, label: items[i], color: c, lift: [0, 0, 0] });
    }
    const ring = new THREE.Mesh(new THREE.TorusGeometry(48, 0.7, 12, 96), mat('cyan', { emissive: col('cyan') }));
    ring.rotation.x = Math.PI / 2; ring.position.y = 0.8; ring.userData.noShadow = true; root.add(ring);
    root.add(block(70, 1.2, 70, 'base', 0.6)).position.y = -1.2;
    for (let i = 0; i < 6; i++) { const p = packetMesh(i % 2 ? 'cyan' : 'orange', 1.8); root.add(p); dots.push(p); }
    return {
      els, noFocus: true,
      tick(s) {
        cards.forEach((g, i) => { g.position.y = 24 + i * 9 + 1.6 * Math.sin(s * 0.9 + i * 0.8); });
        dots.forEach((p, i) => { const a = s * 0.5 + i * Math.PI / 3; p.position.set(48 * Math.cos(a), 1.6 + 0.6 * Math.sin(s * 2 + i), 48 * Math.sin(a)); });
      }
    };
  }

  const LAYOUT = { pipeline, stack, network, bars, board, tree, hero };
  const VIEW = {
    pipeline: [0.3, 0.34], stack: [0.62, 0.36], network: [0.45, 0.72], bars: [0.28, 0.3], board: [0.3, 0.78], tree: [0.55, 0.82], hero: [0.7, 0.3]
  };

  // DocKit.scene(name, spec) — registers a deck3d scene built from data
  function scene(name, spec) {
    const make = LAYOUT[spec.type];
    if (!make) { console.warn('DocKit: unknown type', spec.type); return; }
    const v = VIEW[spec.type];
    D.register(name, {
      yaw: spec.yaw !== undefined ? spec.yaw : v[0], pitch: spec.pitch !== undefined ? spec.pitch : v[1],
      fov: spec.fov || 30, near: 1, far: 5000, exposure: spec.exposure || 1.05, autoYaw: spec.autoYaw !== undefined ? spec.autoYaw : 0.12,
      ground: spec.ground, ao: spec.ao,
      build(sc, THREE_, box, camera, ctl) {
        const root = new THREE.Group(); sc.add(root);
        const L = make(spec, root), els = L.els, rd = box.querySelector('.readout');
        // framing: content box (+ headroom for labels) at the scene's yaw/pitch
        root.updateMatrixWorld(true);
        const bb = new THREE.Box3().setFromObject(root);
        const fit = () => [[bb.min.x, bb.min.y, bb.min.z], [bb.max.x, bb.max.y + (spec.headroom !== undefined ? spec.headroom : 10), bb.max.z]];
        const yaw0 = spec.yaw !== undefined ? spec.yaw : v[0], pitch0 = spec.pitch !== undefined ? spec.pitch : v[1];
        ctl.goTo({ yaw: yaw0, pitch: pitch0, box: fit(), fill: spec.fill || 0.9 });

        // labels: element labels, link labels, target label
        const anchors = {}, list = [];
        els.forEach((e, i) => {
          const key = 'e' + i; anchors[key] = e.anchor || e.top || e.obj;
          const off = e.anchor || e.top ? [0, 2, 0] : [0, e.h + 3, 0];
          if (e.label) list.push({ t: e.label, c: (e.lbc || lbc(e.color)) + ' s', obj: key, off });
          if (e.foot && e.name) { anchors['f' + i] = e.foot; list.push({ t: e.name, c: 's', obj: 'f' + i, off: [0, 0, 0] }); }
        });
        (L.links || []).forEach((l, i) => { if (l.label) { anchors['l' + i] = l.mid; list.push({ t: l.label, c: 's', obj: 'l' + i, off: [0, 0, 0] }); } });
        if (L.target && spec.target.label) { anchors.tgt = L.target.userData.anchor; list.push({ t: spec.target.label, c: 'r s', obj: 'tgt', off: [0, 0, 0] }); }
        D.labels(box, list);

        // stages → focus set
        const st = spec.stages || (spec.stageless ? null : L.defaultStages) || null;
        const F = new Set(), FL = new Set();
        els.forEach(e => { e.kA = 0; e.kM = 1; e.base = e.obj.position.clone(); });
        let unbind = null;
        const find = k => (typeof k === 'number' ? k : els.findIndex(e => e.id === k));
        if (rd && spec.readout) rd.textContent = spec.readout;
        const hasUI = !!(box.closest('section') && box.closest('section').querySelector('.stepsel, .steps > li[data-st]'));
        if (st && st.length && !L.noFocus && (hasUI || spec.auto)) {
          unbind = stages(box, st.length, i => {
            const s = st[i]; F.clear(); FL.clear();
            (s.focus || []).forEach(k => { const j = find(k); if (j >= 0) F.add(j); else FL.add(k); });
            if (rd) rd.textContent = s.text || '';
            if (s.yaw !== undefined || s.pitch !== undefined) ctl.goTo({ yaw: s.yaw !== undefined ? s.yaw : yaw0, pitch: s.pitch !== undefined ? s.pitch : pitch0, box: fit(), fill: spec.fill || 0.9 });
            if (L.restart) L.restart();
          }, { auto: spec.auto, dwell: spec.dwell });
        }
        if (spec.panel) panel(box, els.map(e => ({ label: e.name || e.label, color: e.color, obj: e.obj })));
        return {
          anchors,
          tick(s) {
            els.forEach((e, i) => {
              const tA = F.has(i) ? 1 : 0, tM = F.size && !F.has(i) ? 0.22 : 1;
              e.kA += (tA - e.kA) * 0.14;
              if (Math.abs(e.kM - tM) > 0.003) { e.kM += (tM - e.kM) * 0.14; D.mute(e.obj, e.kM); }
              e.obj.position.set(e.base.x + e.lift[0] * e.kA, e.obj.position.y, e.base.z + e.lift[2] * e.kA);
              if (!L.noFocus) e.obj.position.y = e.base.y + e.lift[1] * e.kA;
            });
            if (L.tick) L.tick(s, F, FL);
          },
          dispose() { if (unbind) unbind(); box.querySelectorAll('.mtools').forEach(x => x.remove()); }
        };
      }
    });
  }

  return { C, col, tint, ease, block, shape, stages, panel, scene, labelHtml };
})();
