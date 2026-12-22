// doc3d-html — capture 3D figures with local Chrome (puppeteer-core).
//
//   node render3d.mjs doc.html                 fallback: each .view3d → its .fb <img> file (default media/3d/<scene>.webp)
//   node render3d.mjs doc.html --mode shots    one PNG per slide / section → <html dir>/_shots/, plus WebGL mount count
//   node render3d.mjs doc.html --mode nogl     same with WebGL disabled → _shots/nogl-*.png (fallback check)
//   options: --only a,b (scene names) · --scale 2 (pixel ratio) · --out dir (shots folder)
//
// Run it on the source HTML (next to core/ and media/), then assemble.py. Console errors are printed; exit 1 if any.
// puppeteer-core is looked up normally, then in %LOCALAPPDATA%\doc3d-html (install once:
//   npm install --prefix "%LOCALAPPDATA%\doc3d-html" puppeteer-core ). Chrome: $CHROME or the standard install paths.
// Only the Chrome process started here is closed.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const src = argv.find(a => !a.startsWith('--') && !argv[argv.indexOf(a) - 1]?.startsWith('--'));
if (!src) { console.error('usage: node render3d.mjs doc.html [--mode fallback|shots|nogl] [--only a,b] [--scale 2]'); process.exit(2); }
const mode = opt('mode', 'fallback'), scale = +opt('scale', 2), only = opt('only') ? opt('only').split(',') : null;
const html = path.resolve(src), dir = path.dirname(html), shotDir = path.resolve(opt('out', path.join(dir, '_shots')));

function loadPuppeteer() {
  const tries = [import.meta.url, pathToFileURL(path.join(process.env.LOCALAPPDATA || '', 'doc3d-html', 'x.js')).href];
  for (const t of tries) { try { return createRequire(t)('puppeteer-core'); } catch { /* next */ } }
  return null;
}
const chromePath = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/Application/chrome.exe'), '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
  .find(p => p && fs.existsSync(p));

const puppeteer = loadPuppeteer();
if (!puppeteer) { console.error('puppeteer-core not found. Install: npm install --prefix "%LOCALAPPDATA%\\doc3d-html" puppeteer-core'); process.exit(2); }
if (!chromePath) { console.warn('Chrome not found (set CHROME=...). Skipped; fallback images stay as they are.'); process.exit(0); }

const gl = mode === 'nogl' ? ['--disable-webgl', '--disable-3d-apis'] : ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-webgl'];
const browser = await puppeteer.launch({ executablePath: chromePath, headless: 'new', args: ['--allow-file-access-from-files', '--hide-scrollbars', ...gl] });
const errors = [];
const wait = ms => new Promise(r => setTimeout(r, ms));
let code = 0;
try {
  const page = await browser.newPage();
  page.on('console', m => { if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) errors.push(m.text()); });   // file errors: see requestfailed
  page.on('pageerror', e => errors.push(String(e)));
  page.on('requestfailed', r => { if (!/\.(png|jpe?g|webp|mp4)$/i.test(r.url())) errors.push('request failed: ' + r.url()); });
  await page.evaluateOnNewDocument((sc, frozen) => {
    window.DECK3D_HQ = { pr: sc, shadow: 4096 };
    if (frozen) window.DECK3D_CLOCK = 3;
  }, scale, mode === 'fallback');
  const dsf = mode === 'fallback' ? scale : 1;
  await page.setViewport({ width: 1600, height: 900, deviceScaleFactor: dsf });
  await page.goto(pathToFileURL(html).href, { waitUntil: 'load' });
  await wait(400);
  const deck = await page.evaluate(() => !!document.getElementById('deck'));
  if (!deck) await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: dsf });
  await page.addStyleTag({ content: '.view3d-controls,.view3d .hint,.view3d .mtools,.tnav,.ttoast{display:none!important}' + (deck ? '' : 'html{scroll-behavior:auto!important}') });

  // bring the section holding element i of `sel` on screen (deck: go to its slide)
  const show = async (sel, i) => page.evaluate((sel, i, deck) => {
    const el = document.querySelectorAll(sel)[i], sec = el.closest('section');
    if (deck) { const all = [...document.querySelectorAll('#deck > section.slide')]; window.deckGo(all.indexOf(sec)); }
    else el.scrollIntoView({ block: 'center', behavior: 'instant' });
    return true;
  }, sel, i, deck);

  if (mode === 'fallback') {
    // fallback paths come from the source text: common.js removes <img> elements whose file does not exist yet
    const fbSrc = {};
    for (const m of fs.readFileSync(html, 'utf8').matchAll(/data-scene="([^"]+)"[^>]*>\s*<div class="fb">\s*<img\b[^>]*?\bsrc="([^"]+)"/g)) fbSrc[m[1]] ??= m[2];
    const list = await page.evaluate(() => [...document.querySelectorAll('.view3d[data-scene]')].map(b => b.dataset.scene))
      .then(a => a.map(scene => ({ scene, file: fbSrc[scene] || null })));
    const seen = new Set();
    for (let i = 0; i < list.length; i++) {
      const { scene, file } = list[i];
      if (seen.has(scene) || (only && !only.includes(scene))) continue;
      seen.add(scene);
      const rel = file || `media/3d/${scene}.webp`;
      if (!file) console.warn(`  ! ${scene}: no <div class="fb"><img src=…> in the HTML; saving ${rel} anyway`);
      await show('.view3d[data-scene]', i);
      const live = await page.waitForFunction(i => document.querySelectorAll('.view3d[data-scene]')[i].classList.contains('live'), { timeout: 8000 }, i).then(() => true, () => false);
      if (!live) { console.warn(`  ! ${scene}: WebGL did not mount — skipped`); code = 1; continue; }
      await wait(2600);
      const el = (await page.$$('.view3d[data-scene]'))[i];
      const out = path.resolve(dir, rel);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      await el.screenshot({ path: out, ...(/\.png$/i.test(out) ? {} : { quality: 88 }) });   // type follows the extension; .webp keeps the file small
      console.log(`  ${scene} → ${path.relative(dir, out)}`);
    }
  } else {
    fs.mkdirSync(shotDir, { recursive: true });
    const sel = deck ? '#deck > section.slide' : 'body > section, .doc-main > section';
    const n = await page.$$eval(sel, a => a.length);
    for (let i = 0; i < n; i++) {
      if (deck) await page.evaluate(i => window.deckGo(i), i); else await show(sel, i);
      await wait(mode === 'nogl' ? 300 : 2200);
      const name = `${mode === 'nogl' ? 'nogl-' : ''}${String(i + 1).padStart(2, '0')}.png`;
      if (deck) await page.screenshot({ path: path.join(shotDir, name) });
      else await (await page.$$(sel))[i].screenshot({ path: path.join(shotDir, name) });
    }
    const st = await page.evaluate(() => ({ boxes: document.querySelectorAll('.view3d[data-scene]').length, live: document.querySelectorAll('.view3d.live').length }));
    console.log(`  ${n} shots → ${shotDir}`);
    if (mode === 'shots') console.log(`  WebGL tiles live now: ${st.live} (total ${st.boxes}; only tiles near the current view mount)`);
  }
} finally {
  const proc = browser.process();
  await browser.close().catch(() => { if (proc) proc.kill(); });
}
if (errors.length) { console.error('console errors:\n  ' + [...new Set(errors)].join('\n  ')); code = 1; }
process.exit(code);
