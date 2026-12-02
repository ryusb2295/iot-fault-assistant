// 장치 시뮬레이터(목업)로 시연 영상 녹화. 격리 스택: MQTT 1884, API 8001, 웹 4174. 실행 중인 데모는 건드리지 않음
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { spawn, execFileSync } from 'node:child_process'

// 사용법: node scripts/record_mock_demo.mjs <작업 폴더>  (frontend/dist 빌드 필요, 결과: <작업 폴더>/mock_demo.mp4)
const outDir = path.resolve(process.argv[2] ?? 'tmp/mock_demo'); fs.mkdirSync(outDir, { recursive: true })
const root = path.resolve(import.meta.dirname, '..')
const dist = path.join(root, 'frontend', 'dist')
const py = path.join(root, '.venv', 'Scripts', 'python.exe')
const API = 'http://127.0.0.1:8001'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const frames = path.join(outDir, 'frames'); fs.rmSync(frames, { recursive: true, force: true }); fs.mkdirSync(frames, { recursive: true })
const db = path.join(outDir, 'mock.sqlite3'); fs.rmSync(db, { force: true })
execFileSync(py, [path.join(root, 'scripts', 'prepare_presentation_db.py'), '--output', db])
const env = { ...process.env, IOT_DB_PATH: db, MQTT_PORT: '1884', PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' }
const procs = []
const run = (exe, args, opts = {}) => { const p = spawn(exe, args, { cwd: root, env, windowsHide: true, stdio: 'ignore', ...opts }); procs.push(p); return p }

// 장치 로그를 화면 오른쪽 패널로 보냄
let log = []
const push = (text, kind = '') => { log.push({ text, kind }); log = log.slice(-200) }
let device
const startDevice = () => {
  device = run(py, ['-m', 'raspberry_pi.device_simulator', '--mode', 'normal', '--port', '1884'], { stdio: ['ignore', 'pipe', 'pipe'] })
  const onData = (d) => d.toString('utf8').split(/\r?\n/).filter((l) => l && !l.includes('응답 발행')).forEach((l) => { const m = l.match(/^\S+ (\d\d:\d\d:\d\d)\S* \w+ (.*)$/); push(m ? `${m[1]}  ${m[2]}` : l) })
  device.stdout.on('data', onData); device.stderr.on('data', onData)
}
const stopDevice = () => { device.kill(); push('■ 장치 정지 (전원 차단 상황)', 'err') }

const stage = fs.readFileSync(path.join(import.meta.dirname, 'record_stage.html'))
const types = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.ico': 'image/x-icon' }
const server = http.createServer((req, res) => {
  if (req.url === '/stage.html') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(stage) }
  if (req.url === '/devlog') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(log)) }
  if (req.url.startsWith('/api')) {
    const p = http.request(API + req.url, { method: req.method, headers: req.headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res) })
    p.on('error', () => { res.writeHead(502); res.end() }); req.pipe(p); return
  }
  let file = path.join(dist, decodeURIComponent(req.url.split('?')[0]))
  if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dist, 'index.html')
  res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' }); fs.createReadStream(file).pipe(res)
})

let chrome
try {
  run('C:/Program Files/mosquitto/mosquitto.exe', ['-p', '1884'])
  await sleep(1000)
  startDevice(); await sleep(3000)
  run(py, ['-m', 'backend.mqtt_worker'])
  run(py, ['-m', 'uvicorn', 'backend.main:app', '--host', '127.0.0.1', '--port', '8001'])
  for (let i = 0; i < 40; i++) { try { if ((await fetch(API + '/api/health')).ok) break } catch {} await sleep(500) }
  await sleep(5000)

  // 사전 준비: 같은 유형 장애 1건과 조치 기록 (상세 화면에 '이전 조치'가 보이도록)
  stopDevice(); await sleep(14000)
  const first = (await (await fetch(API + '/api/events')).json())[0]
  await fetch(`${API}/api/events/${first.id}/actions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ checklist: [0, 1], action_text: '설비 전원이 꺼져 있어 다시 켬. 연결 표시등 확인', resolved: true }) })
  startDevice(); await sleep(10000)
  log = []; push('RPI-01 장치 시뮬레이터 실행 중')

  await new Promise((r) => server.listen(4174, '127.0.0.1', r))
  chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--remote-debugging-port=9334', `--user-data-dir=${path.join(outDir, 'chrome-rec')}`, 'about:blank'], { stdio: 'ignore' })
  let target
  for (let i = 0; i < 40 && !target; i++) { try { target = (await (await fetch('http://127.0.0.1:9334/json/list')).json()).find((t) => t.type === 'page') } catch { await sleep(250) } }
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((r) => ws.addEventListener('open', r))
  let seq = 0; const pending = new Map(); const shots = []
  const cdp = (method, params = {}) => new Promise((r) => { const id = ++seq; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })) })
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data)
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
    if (m.method === 'Page.screencastFrame') {
      const f = path.join(frames, `${String(shots.length).padStart(5, '0')}.jpg`)
      fs.writeFileSync(f, Buffer.from(m.params.data, 'base64')); shots.push({ f, t: m.params.metadata.timestamp })
      cdp('Page.screencastFrameAck', { sessionId: m.params.sessionId })
    }
  })
  const js = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(expr + '\n' + JSON.stringify(r.result.exceptionDetails)); return r.result?.result?.value }
  const waitFor = async (expr, ms = 30000) => { for (let t = 0; t < ms; t += 250) { if (await js(expr)) return; await sleep(250) } throw new Error('timeout: ' + expr) }
  const cap = (n, text) => js(`caption(${n}, ${JSON.stringify(text)})`)
  const click = (sel) => js(`clickIn(${JSON.stringify(sel)})`)

  await cdp('Page.enable')
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false })
  await cdp('Page.navigate', { url: 'http://127.0.0.1:4174/stage.html' })
  await waitFor(`!!window.app?.document.querySelector('.live-top h3')`)
  await sleep(2500)
  await cdp('Page.startScreencast', { format: 'jpeg', quality: 88, maxWidth: 1920, maxHeight: 1080 })

  await cap(1, '정상 수신: 2초마다 상태 메시지'); await sleep(7000)
  await cap(2, '장치 정지 (전원 차단 상황 재현)'); stopDevice()
  await waitFor(`window.app.document.querySelector('.kpi-bad')`, 20000)
  await cap(3, "10초 넘으면 '통신 끊김' 자동 판정"); await sleep(5000)
  await click('.compact-row'); await waitFor(`window.app.document.querySelector('.response-simple__status')`)
  await cap(4, '장애 대응 화면: 할 일이 순서대로'); await sleep(4500)
  await click('.response-simple__more summary'); await sleep(600)
  await js(`scrollApp('.response-simple__more')`); await sleep(4500)
  await js(`scrollApp(null)`); await click('.response-simple__more summary'); await sleep(1200)
  await cap(5, '확인 항목 체크, 조치 내용 저장')
  const items = await js(`window.app.document.querySelectorAll('.checklist-item').length`)
  for (let i = 0; i < Math.min(2, items); i++) { await click(`.checklist-item:nth-of-type(${i + 1})`); await sleep(700) }
  await click('textarea'); await js(`typeApp('textarea', '설비 전원 케이블이 빠져 있어 다시 연결함')`)
  await sleep(600); await click('.response-simple__main .el-checkbox:not(.checklist-item)'); await sleep(700)
  await click('.form-actions button'); await sleep(3500)
  await cap(6, '장치 다시 켜기: 복구 시각 자동 기록'); startDevice(); push('▶ 장치 다시 켬', 'ok')
  await waitFor(`window.app.document.querySelector('.response-simple__status.is-recovered')`, 20000); await sleep(5000)
  await click('.brand'); await waitFor(`window.app.document.querySelector('.kpi-ok')`); await sleep(5000)

  await cdp('Page.stopScreencast'); await sleep(500)
  ws.close()
  // 프레임 간격 그대로 이어붙여 mp4 생성
  const list = shots.map((s, i) => `file '${s.f.replace(/\\/g, '/')}'\nduration ${((shots[i + 1]?.t ?? s.t + 0.5) - s.t).toFixed(3)}`).join('\n') + `\nfile '${shots.at(-1).f.replace(/\\/g, '/')}'\n`
  fs.writeFileSync(path.join(outDir, 'frames.txt'), list)
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(outDir, 'frames.txt'), '-vf', 'fps=30,scale=1600:900', '-c:v', 'libx264', '-crf', '28', '-preset', 'slow', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', path.join(outDir, 'mock_demo.mp4')])
  console.log('frames', shots.length, 'seconds', (shots.at(-1).t - shots[0].t).toFixed(1))
} catch (e) { console.error("FAIL", e) } finally {
  chrome?.kill(); server.close()
  for (const p of procs.reverse()) p.kill()
  process.exit(0)
}
