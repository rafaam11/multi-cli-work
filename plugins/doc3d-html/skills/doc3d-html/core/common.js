// doc3d-html — behaviour shared by deck and scroll layouts.
// Stage selector fallback, missing media markers, fallback image cleanup, click-to-zoom.
(function () {
  const A = () => window.DECK_ASSETS || {};
  const res = p => A()[p] || p;

  // 단계 선택기 — 3D가 살아 있으면 XRKit/DocKit.stages가 맡고, WebGL이 없을 때만 버튼 · 설명을 직접 바꾼다
  document.querySelectorAll('section').forEach(sec => {
    const bar = sec.querySelector('.stepsel'), docs = sec.querySelector('.stepdoc'), box = sec.querySelector('.view3d');
    if (!bar) return;
    bar.addEventListener('click', e => {
      if (box && box.classList.contains('live')) return;
      const b = e.target.closest('button[data-st]'); if (!b) return; e.stopPropagation();
      const st = b.dataset.st === 'auto' ? 0 : +b.dataset.st;
      bar.querySelectorAll('button[data-st]').forEach(x => x.classList.toggle('on', x === b || (b.dataset.st === 'auto' && x.dataset.st === '0')));
      if (docs) docs.querySelectorAll('[data-doc]').forEach(d => d.classList.toggle('on', +d.dataset.doc === st));
      if (box) box.dispatchEvent(new CustomEvent('stage', { detail: st }));
    });
  });

  // 3D 폴백 그림이 아직 없으면 빈 배경으로 둔다
  document.querySelectorAll('.view3d .fb img').forEach(i => { const kill = () => i.remove(); if (i.complete && !i.naturalWidth) kill(); else i.addEventListener('error', kill); });
  // 영상 · 그림 파일이 없으면 자리 표시
  document.querySelectorAll('.m > img').forEach(i => { const k = () => i.parentNode.classList.add('missing'); if (i.complete && !i.naturalWidth) k(); else i.addEventListener('error', k); });
  document.querySelectorAll('.m video').forEach(v => v.addEventListener('error', () => v.parentNode.classList.add('missing'), true));

  // 확대 보기: [data-zoom] 타일을 누르면 원본 크기로
  let zoom = document.querySelector('.zoom');
  if (!zoom) { zoom = document.createElement('div'); zoom.className = 'zoom'; (document.getElementById('deck') || document.body).appendChild(zoom); }
  function closeZoom() { if (!zoom.classList.contains('on')) return; zoom.querySelectorAll('video').forEach(v => v.pause()); zoom.innerHTML = ''; zoom.classList.remove('on'); }
  window.docZoomClose = closeZoom;
  window.docZoomOpen = () => zoom.classList.contains('on');
  document.querySelectorAll('[data-zoom]').forEach(fig => fig.addEventListener('click', () => {
    const src = fig.querySelector('video, img'); if (!src || fig.classList.contains('missing')) return;
    const cap = fig.querySelector('figcaption b');
    let el;
    if (src.tagName === 'VIDEO') { el = document.createElement('video'); el.src = src.currentSrc || res(src.getAttribute('src')); el.muted = true; el.loop = true; el.controls = true; el.autoplay = true; el.playsInline = true; }
    else { el = document.createElement('img'); el.src = src.currentSrc || src.src; }
    zoom.innerHTML = ''; zoom.appendChild(el);
    if (cap) { const c = document.createElement('div'); c.className = 'zc'; c.textContent = cap.textContent; zoom.appendChild(c); }
    zoom.classList.add('on');
  }));
  zoom.addEventListener('click', e => { if (e.target.tagName !== 'VIDEO') closeZoom(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeZoom(); });
})();
