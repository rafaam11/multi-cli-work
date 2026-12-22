// doc3d-html — 1600x900 deck: fit to window, slide navigation, counter, TOC links, touch.
// Markup: .stage > #deck.deck[data-runner] > section.slide[data-sid] (… section.slide.apx for appendix).
// Load after common.js. deck3d mounts a slide's .view3d only while that section has class "active".
(function () {
  const deck = document.getElementById('deck');
  const slides = Array.from(deck.querySelectorAll('section.slide')), total = slides.length;
  const add = (cls, html) => { let el = deck.querySelector('.' + cls); if (!el) { el = document.createElement('div'); el.className = cls; el.innerHTML = html || ''; deck.appendChild(el); } return el; };
  const progress = add('progress');
  const counter = add('counter', '<span class="cur">01</span> / <span class="tot">--</span>');
  if (deck.dataset.runner) add('runner').textContent = deck.dataset.runner;
  const curEl = counter.querySelector('.cur'), totEl = counter.querySelector('.tot');

  // 목차: data-goto="sid" → 그 장의 쪽 번호(표지 = 01)를 채우고, 누르면 그 장으로
  const mainCount = slides.filter(x => !x.classList.contains('apx')).length;
  const label = i => (i >= mainCount ? 'A' + (i - mainCount + 1) : String(i + 1).padStart(2, '0'));
  document.querySelectorAll('[data-goto]').forEach(el => {
    const idx = slides.findIndex(x => x.dataset.sid === el.dataset.goto); const i = el.querySelector('i');
    if (idx < 0) { el.style.opacity = 0.4; return; }
    if (i) i.textContent = label(idx);
    el.addEventListener('click', ev => { ev.stopPropagation(); go(idx); });
  });
  // 부록 장 번호(A1, A2 …)를 chapter-tag .num에 채운다(비어 있을 때만)
  slides.forEach((s, i) => { const n = s.querySelector('.chapter-tag .num'); if (n && !n.textContent.trim()) n.textContent = label(i); });

  function fitDeck() { deck.style.transform = `scale(${Math.min(window.innerWidth / 1600, window.innerHeight / 900)})`; }
  window.addEventListener('resize', fitDeck); fitDeck();
  totEl.textContent = String(mainCount).padStart(2, '0');

  let current = 0;
  function setVideos(slide, play) { slide.querySelectorAll('video').forEach(v => { if (play) { v.muted = true; const p = v.play(); if (p) p.catch(() => {}); } else v.pause(); }); }
  function go(idx, fromHash) {
    if (idx < 0 || idx >= total) return;
    if (window.docZoomClose) window.docZoomClose();
    setVideos(slides[current], false);
    slides[current].classList.remove('active'); current = idx; slides[current].classList.add('active');
    setVideos(slides[current], true);
    curEl.textContent = label(current);
    progress.style.width = ((current + 1) / total * 100) + '%';
    deck.classList.toggle('dark', slides[current].classList.contains('s-closing'));
    if (!fromHash) history.replaceState(null, '', '#' + (current + 1));
    syncNav();
  }
  window.deckGo = go;
  window.deckIndex = () => current;

  document.addEventListener('keydown', e => {
    if (e.target.closest && e.target.closest('.mtools, input, textarea, select')) return;
    if (window.docZoomOpen && window.docZoomOpen()) return;
    if (['ArrowRight', ' ', 'PageDown', 'ArrowDown'].includes(e.key)) { e.preventDefault(); go(current + 1); }
    else if (['ArrowLeft', 'PageUp', 'ArrowUp'].includes(e.key)) { e.preventDefault(); go(current - 1); }
    else if (e.key === 'Home') go(0); else if (e.key === 'End') go(total - 1);
  });

  // 넘기기 버튼(화면 양옆)
  const nav = document.createElement('div'); nav.className = 'tnav';
  nav.innerHTML = '<button class="tp" aria-label="이전 장" title="이전 장 (←)">‹</button><button class="tn" aria-label="다음 장" title="다음 장 (→)">›</button>';
  document.body.appendChild(nav);
  nav.querySelector('.tp').addEventListener('click', e => { e.stopPropagation(); go(current - 1); });
  nav.querySelector('.tn').addEventListener('click', e => { e.stopPropagation(); go(current + 1); });
  function syncNav() { nav.querySelector('.tp').disabled = current === 0; nav.querySelector('.tn').disabled = current === total - 1; }

  // 터치: 한 손가락 좌우 스와이프 = 넘기기, 3D는 두 손가락 회전 · 핀치 확대
  (function touchNav() {
    const isTouch = matchMedia('(hover: none), (pointer: coarse)').matches || 'ontouchstart' in window;
    let sx = 0, sy = 0, multi = false, active = false;
    document.addEventListener('touchstart', e => {
      if (e.touches.length > 1) { multi = true; return; }
      multi = false; active = true; sx = e.touches[0].clientX; sy = e.touches[0].clientY;
    }, { passive: true });
    document.addEventListener('touchmove', e => { if (e.touches.length > 1) multi = true; }, { passive: true });
    document.addEventListener('touchend', e => {
      if (!active || multi || e.touches.length) { if (!e.touches.length) active = false; return; }
      active = false;
      if (e.target.closest && e.target.closest('.mtools')) return;
      const t = e.changedTouches[0], dx = t.clientX - sx, dy = t.clientY - sy;
      if (window.docZoomOpen && window.docZoomOpen()) { if (Math.abs(dx) > 60 || Math.abs(dy) > 60) window.docZoomClose(); return; }
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.4) go(current + (dx < 0 ? 1 : -1));
    }, { passive: true });
    if (!isTouch) return;
    document.body.classList.add('touch');
    document.querySelectorAll('.view3d .hint').forEach(h => { h.textContent = '두 손가락: 회전 · 확대'; });
    const toast = document.createElement('div'); toast.className = 'ttoast';
    toast.innerHTML = '좌우로 밀어서 넘기기<small>3D 그림은 두 손가락으로 돌리고 벌려 확대</small>';
    document.body.appendChild(toast);
    setTimeout(() => toast.classList.add('on'), 400); setTimeout(() => toast.classList.remove('on'), 4200);
  })();

  const start = parseInt((location.hash || '#1').slice(1), 10);
  go(Number.isFinite(start) ? Math.min(Math.max(start, 1), total) - 1 : 0, true);
})();
