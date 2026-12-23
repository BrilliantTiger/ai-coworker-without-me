#!/usr/bin/env bun
// 대시보드를 내주는 작은 서버. 화면 파일을 주고, 화면 대신 수집 서버를 부른다: bun metrics/dashboard/serve.ts
//   METRICS_READ_TOKEN_FILE  읽기 토큰이 든 파일(또는 METRICS_READ_TOKEN). 토큰은 이 서버 안에만 있고 브라우저로 가지 않는다.
//   METRICS_URL              수집 서버 주소(기본 https://coworker-metrics.brillianttiger.io)
//   PORT(기본 8080), HOST(기본 0.0.0.0)
// 이 서버 앞에는 로그인(회사 계정 + coworker 그룹)을 거는 프록시가 있어야 한다. 이 서버는 누가 부르는지 가리지 않는다.
// 대신 부르는 길은 읽는 길 다섯(/api/v1/summary · rows · changes · schema · query)과, 팀이 저장한 조회 · 보드를 읽고 쓰는 길(/api/v1/saved)뿐이다.
// 수집을 받는 길(/v1/events)은 넘기지 않는다.
// 다른 사이트의 페이지가 로그인한 사람의 브라우저로 이 길을 부르지 못하게, 화면이 붙이는 머리글(x-coworker-dash)이 있어야 받는다.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, normalize } from 'node:path'

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' }
const READS: Record<string, string[]> = { '/api/v1/summary': ['GET'], '/api/v1/rows': ['GET'], '/api/v1/changes': ['GET'], '/api/v1/schema': ['GET'], '/api/v1/query': ['POST'], '/api/v1/saved': ['GET', 'POST'] }
export const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
const MAX_BODY = 256 * 1024

export type ServeOptions = { dir: string; upstream: string; token: string; fetch?: typeof fetch }

export function createDashboard(o: ServeOptions) {
  const call = o.fetch ?? fetch
  const safe = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'content-security-policy': CSP }
  return async function handle(req: Request): Promise<Response> {
    const url = new URL(req.url)
    if (url.pathname.startsWith('/api/')) {
      const method = READS[url.pathname]?.find(m => m === req.method)
      if (!method) return Response.json({ error: 'not found' }, { status: 404 })
      if (req.headers.get('x-coworker-dash') !== '1') return Response.json({ error: 'only the dashboard page may call this' }, { status: 403 })
      let body: string | undefined
      if (method === 'POST') {
        body = await req.text()
        if (Buffer.byteLength(body) > MAX_BODY) return Response.json({ error: 'too large' }, { status: 413 })
      }
      try {
        const res = await call(`${o.upstream}${url.pathname.slice('/api'.length)}${url.search}`, { method, headers: { authorization: `Bearer ${o.token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body, signal: req.signal })
        return new Response(res.body, { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } })
      } catch {
        return Response.json({ error: 'the collector cannot be reached' }, { status: 502 })
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('not found\n', { status: 404 })
    // 화면이 읽는 설정. 수집 서버는 이 서버를 거쳐 부르고, 토큰은 없다.
    if (url.pathname === '/config.js') return new Response("window.METRICS_CONFIG = { url: 'api' }\n", { headers: { 'content-type': TYPES['.js']!, 'cache-control': 'no-store', ...safe } })
    let decoded: string
    try {
      decoded = decodeURIComponent(url.pathname)
    } catch {
      return new Response('not found\n', { status: 404, headers: safe })
    }
    const path = normalize(decoded).replace(/^[/\\]+/, '') || 'index.html'
    const ext = /\.[a-z0-9]+$/.exec(path)?.[0] ?? ''
    // 화면 파일만 준다: 점으로 시작하는 것, 소스(.ts), 폴더 밖은 없다.
    if (path.split(/[/\\]/).some(part => part.startsWith('.') || part === '..') || !TYPES[ext]) return new Response('not found\n', { status: 404, headers: safe })
    const file = join(o.dir, path)
    if (!file.startsWith(o.dir) || !existsSync(file) || !statSync(file).isFile()) return new Response('not found\n', { status: 404, headers: safe })
    return new Response(Bun.file(file), { headers: { 'content-type': TYPES[ext]!, 'cache-control': 'no-cache', ...safe } })
  }
}

if (import.meta.main) {
  const token = (process.env.METRICS_READ_TOKEN_FILE ? readFileSync(process.env.METRICS_READ_TOKEN_FILE, 'utf8') : (process.env.METRICS_READ_TOKEN ?? '')).trim()
  if (!token) throw new Error('METRICS_READ_TOKEN_FILE (or METRICS_READ_TOKEN) is not set')
  const dir = process.env.DASHBOARD_DIR || new URL('.', import.meta.url).pathname.replace(/\/$/, '')
  const handle = createDashboard({ dir, upstream: (process.env.METRICS_URL || 'https://coworker-metrics.brillianttiger.io').replace(/\/$/, ''), token })
  const server = Bun.serve({ hostname: process.env.HOST || '0.0.0.0', port: Number(process.env.PORT) || 8080, idleTimeout: 60, maxRequestBodySize: MAX_BODY, fetch: handle })
  console.log(`coworker dashboard listening at ${server.hostname}:${server.port}`)
}