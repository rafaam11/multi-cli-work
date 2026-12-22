#!/usr/bin/env python3
"""doc3d-html assembler: source HTML (+ core/, media/) -> one self-contained HTML file.

    python assemble.py doc.html -o doc_공유본.html     # inline everything
    python assemble.py --init guide D:/work/설치안내.html  # start a document from a template

Inlining rules (standard library only):
  <link rel="stylesheet" href>  -> <style>; url(...) inside the CSS -> data URI
  <script src>                  -> inline <script>
  <img src> · poster            -> data URI
  <video>/<audio>/<source> src  -> data-src + <script id="assets"> JSON, decoded to blob URLs at load
A path that is missing next to the HTML but starts with core/ falls back to this skill's core/ folder.
Missing .fb fallback images are dropped (the tile shows its plain background); run render3d.mjs to fill them.
"""
import argparse
import base64
import hashlib
import json
import mimetypes
import re
import shutil
import sys
from pathlib import Path

SKILL = Path(__file__).resolve().parent.parent
TEMPLATES = ('slides', 'review', 'guide', 'design')
MIME = {'.woff2': 'font/woff2', '.woff': 'font/woff', '.svg': 'image/svg+xml', '.webp': 'image/webp',
        '.mp4': 'video/mp4', '.webm': 'video/webm', '.glb': 'model/gltf-binary', '.js': 'text/javascript'}

warnings = []


def warn(msg):
    warnings.append(msg)
    print('  ! ' + msg, file=sys.stderr)


def is_remote(p):
    return re.match(r'^(?:[a-z]+:)?//', p, re.I) or p.startswith(('data:', 'blob:', '#', 'mailto:', 'javascript:'))


def resolve(ref, base):
    """Local file for a relative reference, or None."""
    ref = ref.split('#')[0].split('?')[0]
    p = (base / ref)
    if p.is_file():
        return p
    if ref.replace('\\', '/').startswith('core/'):
        q = SKILL / ref
        if q.is_file():
            return q
    return None


def mime(p):
    return MIME.get(p.suffix.lower()) or mimetypes.guess_type(p.name)[0] or 'application/octet-stream'


def data_uri(p):
    return 'data:%s;base64,%s' % (mime(p), base64.b64encode(p.read_bytes()).decode('ascii'))


def inline_css(css, base):
    def rep(m):
        ref = m.group(2)
        if is_remote(ref):
            return m.group(0)
        f = resolve(ref, base)
        if not f:
            warn('CSS url not found: %s' % ref)
            return m.group(0)
        return 'url(%s)' % data_uri(f)
    return re.sub(r'url\(\s*([\'"]?)([^\'")]+)\1\s*\)', rep, css)


def assemble(src, out):
    base = src.parent
    html = src.read_text(encoding='utf-8')

    # .fb fallback images: drop the <img> when the file does not exist yet (before inlining, so code comments are not matched)
    def rep_fb(m):
        img = m.group(2)
        s = re.search(r'src\s*=\s*["\']([^"\']+)', img)
        if s and not is_remote(s.group(1)) and not resolve(s.group(1), base):
            warn('fallback image missing (run render3d.mjs): %s' % s.group(1))
            return m.group(1) + m.group(3)
        return m.group(0)
    html = re.sub(r'(<div class="fb">)\s*(<img\b[^>]*>)\s*(</div>)', rep_fb, html)

    # images and posters -> data URI; video/audio/source -> assets JSON
    assets = {}

    def rep_attr(m):
        tag, between, attr, q, ref = m.groups()
        if is_remote(ref):
            return m.group(0)
        f = resolve(ref, base)
        if not f:
            warn('%s not found: %s' % (attr, ref))
            return m.group(0)
        if tag.lower() in ('video', 'audio', 'source') and attr.lower() == 'src':
            assets[ref] = [mime(f), base64.b64encode(f.read_bytes()).decode('ascii')]
            return '<%s%sdata-src=%s%s%s' % (tag, between, q, ref, q)
        return '<%s%s%s=%s%s%s' % (tag, between, attr, q, data_uri(f), q)
    pat = r'''<(img|video|audio|source)(\s(?:[^>]*?\s)?)(src|poster)\s*=\s*(["'])([^"']+)\4'''
    html = re.sub(pat, rep_attr, html, flags=re.I)

    if assets:
        boot = ('<script id="assets" type="application/json">%s</script>\n<script>(function(){'
                'var A=JSON.parse(document.getElementById("assets").textContent),U={};'
                'for(var k in A){var b=atob(A[k][1]),u=new Uint8Array(b.length);for(var i=0;i<b.length;i++)u[i]=b.charCodeAt(i);'
                'U[k]=URL.createObjectURL(new Blob([u],{type:A[k][0]}));}window.DECK_ASSETS=U;'
                'document.querySelectorAll("[data-src]").forEach(function(e){var s=U[e.dataset.src];if(s){e.src=s;'
                'var v=e.closest("video,audio");if(v&&v!==e)v.load();}});})();</script>\n') % json.dumps(assets)
        html = re.sub(r'(<body\b[^>]*>)', lambda m: m.group(1) + '\n' + boot, html, count=1, flags=re.I)

    # stylesheets
    def rep_link(m):
        tag = m.group(0)
        href = re.search(r'href\s*=\s*["\']([^"\']+)', tag)
        if not href or is_remote(href.group(1)):
            if href:
                warn('external stylesheet kept: %s' % href.group(1))
            return tag
        f = resolve(href.group(1), base)
        if not f:
            warn('stylesheet not found: %s' % href.group(1))
            return tag
        return '<style>\n%s\n</style>' % inline_css(f.read_text(encoding='utf-8'), f.parent)
    html = re.sub(r'<link\b[^>]*rel\s*=\s*["\']stylesheet["\'][^>]*>', rep_link, html, flags=re.I)

    # scripts
    def rep_script(m):
        ref = m.group(1)
        if is_remote(ref):
            warn('external script kept: %s' % ref)
            return m.group(0)
        f = resolve(ref, base)
        if not f:
            warn('script not found: %s' % ref)
            return m.group(0)
        code = f.read_text(encoding='utf-8').replace('</script', '<\\/script')
        return '<script>\n%s\n</script>' % code
    html = re.sub(r'<script\b[^>]*\bsrc\s*=\s*["\']([^"\']+)["\'][^>]*>\s*</script>', rep_script, html, flags=re.I)

    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(html, encoding='utf-8')
    data = out.read_bytes()
    remote = sorted(set(re.findall(r'(?:src|href)\s*=\s*["\'](https?://[^"\']+)', html)))
    for r in remote:
        warn('remote reference left: %s' % r)
    print('%s  %.2f MB  sha256 %s' % (out, len(data) / 1048576, hashlib.sha256(data).hexdigest()[:16]))
    return 1 if any(w.startswith(('stylesheet not found', 'script not found')) for w in warnings) else 0


def init(kind, dest):
    if kind not in TEMPLATES:
        sys.exit('template must be one of: ' + ', '.join(TEMPLATES))
    dest = Path(dest)
    if dest.suffix.lower() != '.html':
        dest = dest / (kind + '.html')
    if dest.exists():
        sys.exit('already exists: %s' % dest)
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(SKILL / 'templates' / (kind + '.html'), dest)
    core = dest.parent / 'core'
    if not core.exists():
        shutil.copytree(SKILL / 'core', core)
    (dest.parent / 'media' / '3d').mkdir(parents=True, exist_ok=True)
    print('created %s (+ core/, media/3d/)' % dest)


def main():
    ap = argparse.ArgumentParser(description='doc3d-html assembler')
    ap.add_argument('src', nargs='?', help='source HTML')
    ap.add_argument('-o', '--out', help='output HTML (default: <src>_공유본.html)')
    ap.add_argument('--init', nargs=2, metavar=('TYPE', 'DEST'), help='copy a template (%s) to DEST' % '|'.join(TEMPLATES))
    a = ap.parse_args()
    if a.init:
        init(*a.init)
        return 0
    if not a.src:
        ap.error('source HTML required')
    src = Path(a.src).resolve()
    out = Path(a.out).resolve() if a.out else src.with_name(src.stem + '_공유본.html')
    if out == src:
        sys.exit('output must differ from source')
    return assemble(src, out)


if __name__ == '__main__':
    sys.exit(main())
