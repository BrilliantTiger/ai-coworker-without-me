import { expect, test } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { CSP, createDashboard } from '../metrics/dashboard/serve.ts'
import type { Row } from '../metrics/store'
import { summarize } from '../metrics/summary'

// 대시보드를 내주는 서버: 읽기 토큰은 이 서버 안에만 있고, 화면 대신 부르는 길은 읽는 길 다섯뿐이다.
const DIR = join(import.meta.dir, '..', 'metrics', 'dashboard')
const TOKEN = 'read-token-that-must-not-leave-the-server'

function dashboard() {
  const calls: { url: string; method: string; auth: string | null; body: string | null }[] = []
  const upstream = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? 'GET', auth: new Headers(init?.headers).get('authorization'), body: typeof init?.body === 'string' ? init.body : null })
    return Response.json({ ok: true, echoed: String(input) })
  }) as typeof fetch
  const handle = createDashboard({ dir: DIR, upstream: 'https://collector.test', token: TOKEN, fetch: upstream })
  const get = (path: string, headers: Record<string, string> = {}) => handle(new Request(`http://dash.test${path}`, { headers }))
  const post = (path: string, body: string, headers: Record<string, string> = {}) => handle(new Request(`http://dash.test${path}`, { method: 'POST', body, headers }))
  return { calls, get, post }
}
const DASH = { 'x-coworker-dash': '1' }

test('the five read routes are passed on with the token, and the token never comes back', async () => {
  const d = dashboard()
  for (const path of ['/api/v1/summary?days=14', '/api/v1/rows?type=msg&limit=5', '/api/v1/changes?since=3', '/api/v1/schema']) {
    const res = await d.get(path, DASH)
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).not.toContain(TOKEN)
    expect([...res.headers].flat().join(' ')).not.toContain(TOKEN)
    expect(res.headers.get('cache-control')).toBe('no-store')
  }
  const q = await d.post('/api/v1/query', JSON.stringify({ sql: 'select 1' }), DASH)
  expect(q.status).toBe(200)
  expect(await q.text()).not.toContain(TOKEN)
  expect(d.calls.map(c => `${c.method} ${c.url}`)).toEqual([
    'GET https://collector.test/v1/summary?days=14',
    'GET https://collector.test/v1/rows?type=msg&limit=5',
    'GET https://collector.test/v1/changes?since=3',
    'GET https://collector.test/v1/schema',
    'POST https://collector.test/v1/query',
  ])
  // 저장한 조회 · 보드는 읽고 쓴다.
  expect((await d.get('/api/v1/saved', DASH)).status).toBe(200)
  expect((await d.post('/api/v1/saved', '{"op":"delete","id":1}', DASH)).status).toBe(200)
  expect(d.calls.slice(5).map(c => `${c.method} ${c.url} ${c.body ?? ''}`)).toEqual(['GET https://collector.test/v1/saved ', 'POST https://collector.test/v1/saved {"op":"delete","id":1}'])
  expect(d.calls.every(c => c.auth === `Bearer ${TOKEN}`)).toBe(true)
  expect(d.calls[4]!.body).toBe('{"sql":"select 1"}')
})

test('nothing else is passed on: no write route, no other method, no other path, and not without the page header', async () => {
  const d = dashboard()
  expect((await d.post('/api/v1/events', '{}', DASH)).status).toBe(404)
  expect((await d.get('/api/v1/events', DASH)).status).toBe(404)
  expect((await d.get('/api/v1/query', DASH)).status).toBe(404)
  expect((await d.post('/api/v1/rows', '{}', DASH)).status).toBe(404)
  expect((await d.get('/api/v1/tokens', DASH)).status).toBe(404)
  expect((await d.get('/api/health', DASH)).status).toBe(404)
  expect((await d.get('/api/v1/rows/../events', DASH)).status).toBe(404)
  // 다른 사이트의 페이지는 이 머리글을 붙이지 못한다(붙이면 브라우저가 먼저 허락을 묻고, 이 서버는 허락하지 않는다).
  expect((await d.get('/api/v1/rows')).status).toBe(403)
  expect((await d.post('/api/v1/saved', '{"op":"delete","id":1}')).status).toBe(403)
  expect((await handle0('PUT', '/api/v1/saved')).status).toBe(404)
  expect((await handle0('DELETE', '/api/v1/saved')).status).toBe(404)
  expect((await d.post('/api/v1/query', '{"sql":"select 1"}')).status).toBe(403)
  expect((await d.post('/api/v1/query', '{"sql":"select 1"}', { 'x-coworker-dash': 'yes' })).status).toBe(403)
  expect((await handle0('OPTIONS', '/api/v1/query')).headers.get('access-control-allow-origin')).toBeNull()
  expect((await d.post('/api/v1/query', 'x'.repeat(300 * 1024), DASH)).status).toBe(413)
  // 크기는 글자 수가 아니라 바이트로 잰다.
  expect((await d.post('/api/v1/query', '가'.repeat(100 * 1024), DASH)).status).toBe(413)
  expect(d.calls).toEqual([])
})
const handle0 = (method: string, path: string) => createDashboard({ dir: DIR, upstream: 'https://collector.test', token: TOKEN, fetch: (async () => Response.json({})) as unknown as typeof fetch })(new Request(`http://dash.test${path}`, { method, headers: { origin: 'https://evil.example', 'access-control-request-headers': 'x-coworker-dash' } }))

test('when the collector cannot be reached the answer says so and holds no token', async () => {
  const handle = createDashboard({ dir: DIR, upstream: 'https://collector.test', token: TOKEN, fetch: (async () => { throw new Error(`connect failed with Bearer ${TOKEN}`) }) as unknown as typeof fetch })
  const res = await handle(new Request('http://dash.test/api/v1/rows', { headers: DASH }))
  expect(res.status).toBe(502)
  expect(await res.text()).toBe('{"error":"the collector cannot be reached"}')
})

test('only screen files are served: no source, no dot files, nothing outside the folder', async () => {
  const d = dashboard()
  for (const path of ['/', '/index.html', '/analysis.html', '/analysis.js', '/analysis.css', '/app.js', '/style.css']) {
    const res = await d.get(path)
    expect([path, res.status]).toEqual([path, 200])
    expect(res.headers.get('content-security-policy')).toBe(CSP)
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  }
  for (const path of ['/serve.ts', '/build.ts', '/src/vendor-editor.ts', '/.gitignore', '/config.example.ts', '/../server.ts', '/..%2fserver.ts', '/%2e%2e/%2e%2e/package.json', '/vendor/../../server.ts', '/nope.html', '/src'])
    expect([path, (await d.get(path)).status]).toEqual([path, 404])
  expect((await d.post('/index.html', '')).status).toBe(404)
  // 잘못된 % 표기는 오류 화면(서버의 파일 경로가 찍힌다)이 아니라 없는 것으로 답한다.
  expect((await d.get('/%E0%A4%A')).status).toBe(404)
  expect((await d.get('/%')).status).toBe(404)
  const config = await d.get('/config.js')
  expect(await config.text()).toBe("window.METRICS_CONFIG = { url: 'api' }\n")
  expect(d.calls).toEqual([])
})

test('the pages load nothing from another site and carry no token', () => {
  const names = readdirSync(DIR).filter(n => /\.(html|js|css)$/.test(n) && n !== 'config.js')
  expect(names).toEqual(expect.arrayContaining(['index.html', 'analysis.html', 'app.js', 'analysis.js', 'style.css', 'analysis.css']))
  for (const name of names) {
    const text = readFileSync(join(DIR, name), 'utf8')
    // 밖에서 가져오는 스크립트 · 스타일 · 글꼴 · 그림이 없다.
    expect([name, [...text.matchAll(/(?:src|href)\s*=\s*["'](?:https?:)?\/\//g)].length]).toEqual([name, 0])
    expect([name, /@import|url\(\s*["']?https?:/.test(text)]).toEqual([name, false])
    expect([name, /Bearer|authorization|cfg\.token/i.test(text)]).toEqual([name, false])
    // 받은 값은 글로만 넣는다.
    if (name.endsWith('.js')) expect([name, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function|setAttribute\('(?:on|style)/.test(text)]).toEqual([name, false])
    if (name.endsWith('.html')) {
      const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(text)?.[1] ?? ''
      expect([name, csp.includes("script-src 'self'") && csp.includes("style-src 'self'") && csp.includes("connect-src 'self'") && csp.includes("default-src 'none'")]).toEqual([name, true])
      expect([name, /unsafe-inline|unsafe-eval|https?:|\*/.test(csp)]).toEqual([name, false])
      // 글로 넣은 스크립트 · 스타일이 없다(CSP 가 막는다).
      expect([name, /<script(?![^>]*\bsrc=)[^>]*>|<style|\sstyle=|\son[a-z]+=/.test(text)]).toEqual([name, false])
    }
  }
})

test('every "open in analysis" link on the overview names an example the analysis screen has', () => {
  const read = (name: string) => readFileSync(new URL(`../metrics/dashboard/${name}`, import.meta.url), 'utf8')
  const app = read('app.js')
  const analysis = read('analysis.js')
  const names = [...app.matchAll(/section\('[^\n]*, '([^']+)'\)$/gm)].map(m => m[1]!)
  expect(names.length).toBe(14)
  for (const name of names) expect(analysis).toContain(`[${JSON.stringify(name)},`)
  // 주소의 # 뒤만 쓴다: 서버로 가지 않는다.
  expect(app).toContain("a.href = 'analysis.html#ex=' + encodeURIComponent(ex)")
})

// 현황 화면(app.js)을 아주 작은 가짜 문서에 그려 본다. 브라우저가 아니므로 모양은 보지 않고, 받은 요약으로 끝까지 그려지는지와 글자만 본다.
class El {
  children: El[] = []
  own = ''
  attrs: Record<string, string> = {}
  style: Record<string, string> = {}
  dataset: Record<string, string> = {}
  className = ''
  value = ''
  checked = false
  hidden = false
  type = ''
  href = ''
  constructor(public tag: string) {}
  appendChild(c: El) {
    this.children.push(c)
    return c
  }
  insertBefore(c: El, ref: El | null) {
    const i = ref ? this.children.indexOf(ref) : -1
    if (i < 0) this.children.push(c)
    else this.children.splice(i, 0, c)
    return c
  }
  get firstChild(): El | null {
    return this.children[0] ?? null
  }
  set textContent(v: string) {
    this.children = []
    this.own = String(v)
  }
  get textContent(): string {
    return [this.own, ...this.children.map(c => c.textContent)].filter(Boolean).join(' ')
  }
  setAttribute(k: string, v: string) {
    this.attrs[k] = String(v)
  }
  getAttribute(k: string) {
    return this.attrs[k] ?? null
  }
  addEventListener() {}
  removeEventListener() {}
  focus() {}
  scrollIntoView() {}
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 0, height: 0 }
  }
  all(): El[] {
    return [this, ...this.children.flatMap(c => c.all())]
  }
}
async function render(summary: unknown) {
  const byId = new Map<string, El>()
  const document = {
    getElementById: (id: string) => byId.get(id) ?? (byId.set(id, new El(id)), byId.get(id)!),
    createElement: (tag: string) => new El(tag),
    createElementNS: (_ns: string, tag: string) => new El(tag),
    addEventListener() {},
  }
  document.getElementById('days').value = '14'
  const reply = (body: unknown) => Promise.resolve({ ok: true, status: 200, json: async () => body })
  const fetched: string[] = []
  const fetch = (url: string) => {
    fetched.push(url)
    if (url.includes('/v1/summary')) return reply(summary)
    if (url.includes('/v1/rows')) return reply({ rows: [], next: null, last: 0 })
    return new Promise(() => {})
  }
  const window = { METRICS_CONFIG: { url: 'api' }, innerWidth: 1200, innerHeight: 800, addEventListener() {} }
  const Option = function (this: El, text: string, value: string) {
    const o = new El('option')
    o.own = text
    o.value = value
    return o
  }
  const code = readFileSync(join(DIR, 'app.js'), 'utf8')
  new Function('window', 'document', 'fetch', 'Node', 'Option', 'setTimeout', 'clearTimeout', 'location', 'history', code)(window, document, fetch, El, Option, () => 0, () => {}, { hash: '', href: 'http://dash.test/' }, { replaceState() {} })
  for (let i = 0; i < 20; i++) await Promise.resolve()
  await new Promise(r => setTimeout(r, 0))
  return { app: document.getElementById('app'), versions: document.getElementById('rv'), fetched }
}
const NOW = Date.parse('2026-12-30T03:00:00.000Z')
let seq = 0
const started = (who: string, day: string, v: string): Row => ({ id: ++seq, at: `2026-12-${day}T03:00:00.000Z`, who, iid: who, type: 'session', n: 1, fields: { t: 'session', what: 'started', v, sid: 's1', app: 'Claude Code' } as Row['fields'] })

test('the overview draws the installs block from a summary: totals, the per-version table and the upgrade paths', async () => {
  const rows = [started('install-id-0000a', '20', '0.29.0'), started('install-id-0000a', '29', '0.30.0'), started('install-id-0000b', '28', '0.9.0'), started('install-id-0000b', '29', '0.10.0'), started('install-id-0000c', '29', '0.30.0')]
  const { app, versions, fetched } = await render(JSON.parse(JSON.stringify(summarize(rows, [], { now: NOW, days: 14 }))))
  expect(fetched[0]).toBe('api/v1/summary?days=14')
  const text = app.textContent
  expect(text).not.toContain('불러오지 못했습니다')
  // 맨 위 묶음이다.
  const blocks = app.children.filter(c => c.tag === 'section')
  expect(blocks[0]!.children[0]!.textContent).toBe('설치: 신규 설치와 업데이트')
  const block = blocks[0]!.textContent
  expect(block).toContain('전체 설치 3곳 · 기간 안에 쓴 설치 3곳 · 신규 설치 3곳 · 업데이트한 설치 2곳(2번)')
  expect(block).toContain('가장 높은 판 0.30.0 보다 낮은 판에 머문 설치 1곳 · 그 가운데 최근 7일 안에 보인 설치 1곳')
  const cells = (table: El) => table.all().filter(e => e.tag === 'tr').map(tr => tr.children.map(td => td.textContent))
  const tables = blocks[0]!.all().filter(e => e.tag === 'table').map(cells)
  expect(tables[0]!.slice(1).map(r => r.slice(0, 5))).toEqual([
    ['0.30.0', '1곳 (기간 안 1곳)', '1곳 (기간 안 1곳)', '2곳', '2곳'],
    ['0.29.0', '1곳 (기간 안 1곳)', '0곳 (기간 안 0곳)', '0곳', '0곳'],
    ['0.10.0', '0곳 (기간 안 0곳)', '1곳 (기간 안 1곳)', '1곳', '1곳'],
    ['0.9.0', '1곳 (기간 안 1곳)', '0곳 (기간 안 0곳)', '0곳', '0곳'],
  ])
  expect(tables[1]!.slice(1).map(r => r.slice(0, 4))).toEqual([['0.29.0', '0.30.0', '1곳', '1곳'], ['0.9.0', '0.10.0', '1곳', '1곳']])
  expect(tables[2]!.map(r => r[0])).toEqual(['무엇', '판을 내림', '알 수 없는 판', '설치 id 가 없는 사건', '올린 뒤에도 옛 판 사건이 이어진 설치', '「새 판」 사건 (update)'])
  // 날마다 그래프 둘(신규 + 업데이트, 쓴 설치)과 원본으로 가는 길.
  expect(blocks[0]!.all().filter(e => e.tag === 'svg' && e.attrs.class === 'chart')).toHaveLength(2)
  expect(blocks[0]!.all().filter(e => e.tag === 'button' && e.own === '원본').length).toBe(4 + 2)
  // 원본 데이터의 판 고르기는 높은 판부터다. 사람 이름과 설치 id 는 이 묶음에 없다.
  expect(versions.children.map(o => o.value)).toEqual(['', '0.30.0', '0.29.0', '0.10.0', '0.9.0'])
  expect(block).not.toContain('install-id-')
  // 예전의 판별 표는 이 묶음으로 옮겨졌다.
  expect(text).not.toContain('설치와 판')
})

test('the overview does not break with nothing received, or with a summary from a collector that has no installs block yet', async () => {
  const empty = await render(JSON.parse(JSON.stringify(summarize([], [], { now: NOW, days: 14 }))))
  expect(empty.app.textContent).toContain('아직 받은 사건이 없습니다')
  expect(empty.app.textContent).not.toContain('설치: 신규 설치와 업데이트')
  // 기간 안에는 사건이 없어도 전체 기간으로 세는 설치 수는 보인다.
  const quiet = await render(JSON.parse(JSON.stringify(summarize([started('install-id-0000a', '01', '0.30.0')], [], { now: NOW, days: 7 }))))
  expect(quiet.app.textContent).toContain('전체 설치 1곳 · 기간 안에 쓴 설치 0곳 · 신규 설치 0곳 · 업데이트한 설치 0곳(0번)')
  expect(quiet.app.textContent).toContain('아직 받은 사건이 없습니다')
  // 옛 수집 서버의 요약: installs 에 n 과 byVersion 만 있다.
  const old = JSON.parse(JSON.stringify(summarize([started('install-id-0000a', '29', '0.30.0')], [], { now: NOW, days: 7 })))
  old.installs = { n: 1, byVersion: { '0.30.0': 1 } }
  const drawn = await render(old)
  expect(drawn.app.textContent).not.toContain('불러오지 못했습니다')
  expect(drawn.app.textContent).not.toContain('설치: 신규 설치와 업데이트')
  expect(drawn.app.textContent).toContain('PRD 성공 기준')
  expect(drawn.versions.children.map(o => o.value)).toEqual(['', '0.30.0'])
})
