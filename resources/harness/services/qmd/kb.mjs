// qmd-kb: Drive 사본(읽기만) → 정제 사본 → qmd 색인. 원본 폴더에는 아무것도 쓰지 않는다.
// 사용: node kb.mjs sync | refresh | start(뒤에서 serve) | serve | stop | status | bench [모드,모드]
import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'))
const STAGING = path.join(ROOT, 'staging')
const STATE = path.join(ROOT, 'state.json')
const PIDS = path.join(ROOT, 'pids.json')
const QMD = path.join(ROOT, 'app', 'node_modules', '@tobilu', 'qmd', 'dist', 'cli', 'qmd.js')
const PORT = Number(process.env.KB_PORT ?? cfg.port ?? 8181)
const INDEX = process.env.KB_INDEX ? ['--index', process.env.KB_INDEX] : [] // 모델 비교용 별도 색인
const env = {
  ...process.env,
  XDG_CACHE_HOME: path.join(ROOT, 'cache'),
  XDG_CONFIG_HOME: path.join(ROOT, 'config'),
  LLAMA_LOG_LEVEL: 'error', GGML_LOG_LEVEL: 'error', GGML_BACKEND_SILENT: '1',
}
const log = m => {
  const line = `${new Date().toISOString()} ${m}`
  console.log(line)
  fs.appendFileSync(path.join(ROOT, 'kb.log'), line + '\n')
}
const qmd = args => spawnSync(process.execPath, [QMD, ...INDEX, ...args],
  { env, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 })

// ---------- 정제 ----------
const SECRET = /-----BEGIN [A-Z ]*PRIVATE KEY|\bAKIA[0-9A-Z]{16}\b|\bgh[pousr]_[A-Za-z0-9]{30,}|\bsk-[A-Za-z0-9_-]{20,}|\bAIza[0-9A-Za-z_-]{30,}/
function clean(raw) {
  raw = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const fm = raw.match(/^---\n([\s\S]*?)\n---\n?/)
  const head = fm ? fm[1] : ''
  let body = fm ? raw.slice(fm[0].length) : raw
  const pick = k => (head.match(new RegExp(`^${k}:\\s*(.+)$`, 'm'))?.[1] ?? '').trim().replace(/^"(.*)"$/, '$1')
  body = body
    .replace(/<!--\s*deck:\w+\s*(\{.*?\})\s*-->/g, (_, j) => {
      try { const o = JSON.parse(j); return [o.title, o.description, o.url].filter(Boolean).join(' — ') } catch { return '' }
    })
    .replace(/https?:\/\/[^\s)"']*\/storage\/v1\/object\/sign\/[^\s)"']*/g, '')
    .replace(/([?&](?:token|sig|signature|access_token)=)[^\s)"'&]+/gi, '$1제거됨')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/^[ \t\\]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n').trim()
  const title = pick('title')
  if (!/^#\s/m.test(body) && title) body = `# ${title}\n\n${body}`
  const meta = [['요약', pick('summary')], ['날짜', pick('date') || pick('created')], ['라벨', pick('labels') || pick('tags')], ['deck_url', pick('deck_url')]]
    .filter(([, v]) => v && v !== '[]').map(([k, v]) => `${k}: ${v}`).join('\n')
  const words = body.replace(/^#.*$/gm, '').replace(/https?:\/\/\S+/g, '').replace(/\s+/g, '')
  return { text: body + (meta ? `\n\n${meta}\n` : '\n'), empty: words.length < 4 && /제목 없음/.test(body) }
}
function* walk(dir, rel = '') {
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.isSymbolicLink()) continue
    const r = rel ? `${rel}/${e.name}` : e.name
    if (e.isDirectory()) yield* walk(dir, r)
    else if (e.isFile() && /\.md$/i.test(e.name)) yield r
  }
}
function sync() {
  const prev = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : { counts: {} }
  const denyPath = cfg.denyPaths.map(s => new RegExp(s, 'i'))
  const denyWord = cfg.denyWords.map(s => new RegExp(s, 'i'))
  const allow = new Set(cfg.allow ?? [])
  const out = { changed: 0, removed: 0, kept: 0, counts: {}, excluded: [] }
  for (const [name, src] of Object.entries(cfg.sources)) {
    const dst = path.join(STAGING, name)
    let rels
    try { rels = [...walk(src)] } catch (e) { log(`${name}: 원본을 못 읽어 건너뜀(${e.code})`); out.counts[name] = prev.counts[name] ?? 0; continue }
    // Drive가 덜 올라온 상태에서 지우지 않게: 지난번의 70%보다 적으면 이 컬렉션은 건드리지 않는다
    if (rels.length < (prev.counts[name] ?? 0) * 0.7) { log(`${name}: 파일 수 급감 ${prev.counts[name]}→${rels.length}, 건너뜀`); out.counts[name] = prev.counts[name]; continue }
    out.counts[name] = rels.length
    const want = new Set()
    for (const rel of rels) {
      const id = `${name}/${rel}`.normalize('NFC')
      const hitPath = denyPath.find(r => r.test(id))
      if (hitPath) { out.excluded.push({ file: id, why: `경로 ${hitPath.source}` }); continue }
      let raw
      try { raw = fs.readFileSync(path.join(src, rel), 'utf8') } catch (e) {
        log(`${id}: 읽기 실패(${e.code}), 이전 사본 유지`); want.add(rel); continue
      }
      if (SECRET.test(raw)) { out.excluded.push({ file: id, why: '비밀값 모양' }); continue }
      if (!allow.has(id)) {
        const w = denyWord.find(r => r.test(rel) || r.test(raw))
        if (w) { out.excluded.push({ file: id, why: `낱말 ${w.source}` }); continue }
      }
      const { text, empty } = clean(raw)
      if (empty) { out.excluded.push({ file: id, why: '내용 없음' }); continue }
      want.add(rel); out.kept++
      const f = path.join(dst, rel)
      if (fs.existsSync(f) && fs.readFileSync(f, 'utf8') === text) continue
      fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); out.changed++
    }
    if (fs.existsSync(dst)) for (const rel of [...walk(dst)]) if (!want.has(rel)) { fs.unlinkSync(path.join(dst, rel)); out.removed++ }
  }
  fs.writeFileSync(STATE, JSON.stringify({ at: new Date().toISOString(), counts: out.counts, kept: out.kept }, null, 1))
  fs.writeFileSync(path.join(ROOT, 'excluded.json'), JSON.stringify(out.excluded, null, 1))
  log(`sync 남김 ${out.kept} 바뀜 ${out.changed} 지움 ${out.removed} 제외 ${out.excluded.length}`)
  return out
}
function refresh() {
  const flag = path.join(ROOT, 'pending') // 색인이 중간에 실패하면 다음 회차가 이어서 한다
  const s = sync()
  if (s.changed || s.removed) fs.writeFileSync(flag, '')
  if (!fs.existsSync(flag)) return true
  for (const a of [['update'], ['embed']]) {
    const r = qmd(a)
    if (r.status !== 0 || /DisposedError|still failed/i.test(`${r.stdout}${r.stderr}`)) { log(`qmd ${a[0]} 실패: ${(r.stderr || r.stdout || '').trim().slice(-400)}`); return false }
  }
  fs.unlinkSync(flag); log('색인 갱신 끝'); return true
}

// ---------- 상주 ----------
const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
const health = async () => { try { return (await fetch(`http://localhost:${PORT}/health`, { signal: AbortSignal.timeout(2000) })).ok } catch { return false } }
async function serve() {
  if (await health()) { log(`포트 ${PORT}에 이미 떠 있음`); return }
  let child, stopping = false, fails = 0
  const start = () => {
    const t0 = Date.now()
    const fd = fs.openSync(path.join(ROOT, 'mcp.log'), 'a')
    child = spawn(process.execPath, [QMD, 'mcp', '--http', '--port', String(PORT)], { env, windowsHide: true, stdio: ['ignore', fd, fd] })
    fs.closeSync(fd)
    fs.writeFileSync(PIDS, JSON.stringify({ parent: process.pid, child: child.pid }))
    log(`MCP 시작 pid ${child.pid}`)
    child.on('exit', c => {
      if (stopping) return
      fails = Date.now() - t0 > 600000 ? 0 : fails + 1
      log(`MCP 종료 code ${c}, 연속 ${fails}회`)
      if (fails >= 5) { log('5회 연속 실패, 멈춤'); process.exit(1) }
      setTimeout(start, 10000 * fails + 1000)
    })
  }
  const end = () => { stopping = true; child?.kill(); process.exit(0) }
  process.on('SIGINT', end); process.on('SIGTERM', end)
  start()
  const tick = () => { const p = spawn(process.execPath, [fileURLToPath(import.meta.url), 'refresh'], { env, windowsHide: true, stdio: 'ignore' }); p.on('exit', () => setTimeout(tick, (cfg.refreshMinutes ?? 30) * 60000)) }
  setTimeout(tick, (cfg.firstRefreshSeconds ?? 120) * 1000)
}
function stop() {
  if (!fs.existsSync(PIDS)) return log('실행 기록 없음')
  const { parent, child } = JSON.parse(fs.readFileSync(PIDS, 'utf8'))
  for (const pid of [parent, child]) {
    if (!alive(pid)) continue
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true })
    else try { process.kill(pid) } catch {}
  }
  fs.unlinkSync(PIDS); log('멈춤')
}

// ---------- 검증 ----------
async function bench(modes) {
  const files = [...walk(STAGING)].map(f => f.toLowerCase())
  const has = q => q.answer.some(a => files.some(f => f.includes(a.toLowerCase())))
  const all = JSON.parse(fs.readFileSync(path.join(ROOT, 'queries.json'), 'utf8')), qs = all.filter(has)
  if (qs.length < all.length) log(`정답 파일이 정제 사본에 없어 뺀 질의: ${all.filter(q => !has(q)).map(q => q.id).join(', ')}`)
  const cli = args => { const r = qmd([...args, '--json', '-n', '10']); try { return JSON.parse(r.stdout).map(x => x.file) } catch { return [] } }
  const http = async (searches, rerank) => {
    const r = await fetch(`http://localhost:${PORT}/query`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ searches, rerank, limit: 10 }) })
    if (!r.ok) throw new Error(`HTTP ${r.status} ${await r.text()}`)
    return (await r.json()).results.map(x => x.file)
  }
  const run = {
    'bm25-문장': q => cli(['search', q.q]),
    'bm25-핵심어': q => cli(['search', q.kw]),
    'vec': q => http([{ type: 'vec', query: q.q }], false),
    'lex+vec': q => http([{ type: 'lex', query: q.kw }, { type: 'vec', query: q.q }], false),
    'lex+vec+재순위': q => http([{ type: 'lex', query: q.kw }, { type: 'vec', query: q.q }], true),
    'query-자동': q => cli(['query', q.q]),
  }
  const rows = [], detail = []
  for (const m of modes ?? Object.keys(run)) {
    const ranks = [], ms = []
    for (const q of qs) {
      const t = Date.now(); let files = []
      try { files = await run[m](q) } catch (e) { log(`${m} ${q.id}: ${e.message.slice(0, 200)}`) }
      ms.push(Date.now() - t)
      const i = files.findIndex(f => q.answer.some(a => decodeURIComponent(f).toLowerCase().includes(a.toLowerCase())))
      ranks.push(i < 0 ? null : i + 1); detail.push({ mode: m, id: q.id, rank: i < 0 ? null : i + 1, hits: files.length })
    }
    const n = qs.length, hit = k => ranks.filter(r => r && r <= k).length
    ms.sort((a, b) => a - b)
    rows.push({ 방식: m, '1위': `${hit(1)}/${n}`, '3위 안': `${hit(3)}/${n}`, '10위 안': `${hit(10)}/${n}`, MRR: (ranks.reduce((s, r) => s + (r ? 1 / r : 0), 0) / n).toFixed(2), '중앙값 ms': ms[n >> 1] })
  }
  console.table(rows)
  fs.writeFileSync(path.join(ROOT, `bench-${new Date().toISOString().replace(/[:.]/g, '-')}.json`), JSON.stringify({ rows, detail }, null, 1))
}

const [cmd, arg] = process.argv.slice(2)
if (cmd === 'sync') sync()
else if (cmd === 'refresh') process.exit(refresh() ? 0 : 1)
else if (cmd === 'serve') await serve()
else if (cmd === 'start') spawn(process.execPath, [fileURLToPath(import.meta.url), 'serve'], { cwd: ROOT, env, detached: true, windowsHide: true, stdio: 'ignore' }).unref()
else if (cmd === 'stop') stop()
else if (cmd === 'status') console.log({ mcp: await health(), port: PORT, state: fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : null })
else if (cmd === 'qmd') { const r = spawnSync(process.execPath, [QMD, ...INDEX, ...process.argv.slice(3)], { env, stdio: 'inherit' }); process.exit(r.status ?? 1) }
else if (cmd === 'bench') await bench(arg?.split(','))
else { console.log('sync | refresh | start | serve | stop | status | qmd ... | bench [모드,...]'); process.exit(1) }
