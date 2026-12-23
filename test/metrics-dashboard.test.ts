import { expect, test } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { CSP, createDashboard } from '../metrics/dashboard/serve.ts'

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
  expect(names.length).toBe(12)
  for (const name of names) expect(analysis).toContain(`[${JSON.stringify(name)},`)
  // 주소의 # 뒤만 쓴다: 서버로 가지 않는다.
  expect(app).toContain("a.href = 'analysis.html#ex=' + encodeURIComponent(ex)")
})
