// doc3d-html — scrolling long document: left TOC (auto-built), scrollspy, 3D mount on view.
// Markup: body.doc > section.doc-hero + .doc-wrap > nav.doc-toc + main.doc-main > section.doc-sec[id][data-toc]
// deck3d mounts a .view3d only while its <section> has class "active"; here that class follows the viewport,
// so at most the tiles near the screen hold a WebGL context. Load after common.js.
(function () {
  const secs = Array.from(document.querySelectorAll('.doc-main > section.doc-sec'));
  const toc = document.querySelector('.doc-toc');

  // 목차: 섹션 h2(또는 data-toc) 순서대로, 번호 자동. 하위 항목은 섹션 안 h3[id]
  if (toc && !toc.querySelector('a')) {
    const h = toc.dataset.title || '목차';
    let html = `<div class="toc-h">${h}</div>`;
    secs.forEach((s, i) => {
      if (!s.id) s.id = 'sec' + (i + 1);
      const t = s.dataset.toc || (s.querySelector('h2') || {}).textContent || s.id;
      html += `<a href="#${s.id}" data-sec="${s.id}"><i>${String(i + 1).padStart(2, '0')}</i><span>${t}</span></a>`;
      s.querySelectorAll('h3[id]').forEach(h3 => { html += `<a class="sub" href="#${h3.id}" data-sec="${s.id}"><span>${h3.dataset.toc || h3.textContent}</span></a>`; });
    });
    toc.innerHTML = html;
  }
  // 섹션 번호: chapter-tag .num이 비어 있으면 채운다
  secs.forEach((s, i) => { const n = s.querySelector('.chapter-tag .num'); if (n && !n.textContent.trim()) n.textContent = String(i + 1).padStart(2, '0'); });

  // scrollspy: 화면 위쪽 1/3을 지나는 섹션을 목차에서 강조
  const links = toc ? Array.from(toc.querySelectorAll('a[data-sec]')) : [];
  const spy = new IntersectionObserver(es => {
    es.forEach(e => {
      if (!e.isIntersecting) return;
      links.forEach(a => a.classList.toggle('on', a.dataset.sec === e.target.id && !a.classList.contains('sub')));
      const on = links.find(a => a.classList.contains('on'));
      if (on && toc.scrollHeight > toc.clientHeight) on.scrollIntoView({ block: 'nearest' });
    });
  }, { rootMargin: '-20% 0px -70% 0px' });
  secs.forEach(s => spy.observe(s));

  // 3D 마운트: 그림이 있는 section이 화면 근처에 오면 active (deck3d가 MutationObserver로 감지)
  const setVideos = (s, play) => s.querySelectorAll('video').forEach(v => { if (play) { v.muted = true; const p = v.play(); if (p) p.catch(() => {}); } else v.pause(); });
  const live = new IntersectionObserver(es => es.forEach(e => {
    e.target.classList.toggle('active', e.isIntersecting);
    setVideos(e.target, e.isIntersecting);
  }), { rootMargin: '25% 0px 25% 0px' });
  document.querySelectorAll('section').forEach(s => { if (s.querySelector('.view3d, video')) live.observe(s); });

  // 인쇄: 캔버스는 CSS로 숨고 폴백 그림(.fb, tools/render3d.mjs로 채움)이 찍힌다. 접힌 문제 해결 항목은 펼쳐서 인쇄
  window.addEventListener('beforeprint', () => document.querySelectorAll('.faq details').forEach(d => { d.dataset.wasOpen = d.open ? '1' : ''; d.open = true; }));
  window.addEventListener('afterprint', () => document.querySelectorAll('.faq details').forEach(d => { d.open = d.dataset.wasOpen === '1'; }));

  // render3d.mjs / 외부에서 섹션 이동: docGo(index | id)
  window.docGo = k => { const s = typeof k === 'number' ? secs[k] : document.getElementById(k); if (s) s.scrollIntoView({ behavior: 'instant', block: 'start' }); return !!s; };
})();
