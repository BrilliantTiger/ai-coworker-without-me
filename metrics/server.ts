#!/usr/bin/env bun
import { createHash } from 'node:crypto'
import { cleanEvent } from '../src/metrics-schema'
import { PgStore, type Store, type Stored, type Token } from './store'
import { summarize } from './summary'

// coworker 사용 · 불편 · 오류 수집 서버. 의존성 없이 Bun 하나로 돈다: bun metrics/server.ts
//   POST /v1/events   사건 묶음을 받는다. 목록(src/metrics-schema.ts)에 없는 종류와 칸은 버린다.
//                     토큰 없이도 받는다(익명, 설치 id 로 묶는다). 쓰기 토큰이 있으면 그 이름으로 받는다. 익명은 더 엄하게 받는다.
//   GET  /v1/summary  읽기 토큰. 대시보드가 그리는 집계.
//   GET  /v1/changes  읽기 토큰. 새 사건이 올 때까지 기다렸다가 답한다(대시보드의 실시간 갱신).
//   GET  /health
// 토큰은 헤더로만 받는다(Authorization: Bearer …). DB 에는 토큰의 해시만 있다.
// 기록에는 토큰도 본문도 IP 도 남기지 않는다: 길, 상태, 토큰 이름(또는 anonymous), 사건 수만 찍는다.
// IP 는 익명 쓰기의 속도 제한에만, 메모리에서만 쓴다(앞의 프록시가 X-Forwarded-For 로 넘긴 것). DB 에도 기록에도 넣지 않는다.

export const MAX_BODY = 256 * 1024
export const MAX_EVENTS = 200
// 토큰 하나가 1분에 보낼 수 있는 요청 수와 사건 수.
const MAX_REQUESTS = 120
const MAX_EVENTS_PER_MIN = 3000
// 익명(토큰 없는) 쓰기의 한도. 본문 크기, 한 번에 싣는 사건 수, IP 하나의 분당 요청 수, 설치 id 하나의 분당 요청 수와 하루 사건 수,
// 익명 전체의 하루 사건 수, 그리고 DB 에 쌓인 사건이 이만큼이면 익명은 더 받지 않는다(DB 가 차지 않게).
export const ANON = { body: 64 * 1024, events: 100, ipPerMin: 60, iidPerMin: 30, iidPerDay: 5000, allPerDay: 300_000, maxRows: 3_000_000 }
const COUNT_CACHE_MS = 5 * 60_000
const MAX_KEYS = 100_000
const TOKEN_CACHE_MS = 30_000
const WAIT_MS = 25_000
// 시각은 클라이언트가 적은 것을 쓰되, 앞으로 5분 넘게 간 것과 없는 것은 받은 때로 바꾼다.
const AHEAD_MS = 5 * 60_000

export type CollectorOptions = { origin?: string; log?: (line: string) => void; now?: () => number; anon?: Partial<typeof ANON> }

export function createCollector(store: Store, opts: CollectorOptions = {}) {
  const origin = opts.origin ?? 'https://coworker-dash.brillianttiger.io'
  const log = opts.log ?? (() => {})
  const now = opts.now ?? Date.now
  const cache = new Map<string, { token: Token | undefined; at: number }>()
  const used = new Map<number, { minute: number; requests: number; events: number }>()
  const waiters = new Set<() => void>()
  let last = -1
  const lim = { ...ANON, ...opts.anon }
  // 익명 쓰기를 세는 칸. 분이 바뀌면 분 단위 칸을, 날이 바뀌면 날 단위 칸을 비운다. 열쇠가 너무 많아지면 통째로 비운다.
  const perMin = new Map<string, number>()
  const perDay = new Map<string, number>()
  let minuteNow = 0
  let dayNow = 0
  let rows = { n: 0, at: 0 }
  const bump = (m: Map<string, number>, key: string, by: number) => {
    if (m.size > MAX_KEYS) m.clear()
    const n = (m.get(key) ?? 0) + by
    m.set(key, n)
    return n
  }
  // 익명 묶음을 받아도 되는가. 안 되면 까닭을 돌려준다.
  async function anonLimited(req: Request, iid: string, events: number): Promise<string | undefined> {
    const t = now()
    const minute = Math.floor(t / 60_000)
    const day = Math.floor(t / 86_400_000)
    if (minute !== minuteNow) (minuteNow = minute), perMin.clear()
    if (day !== dayNow) (dayNow = day), perDay.clear()
    const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0]!.trim() || 'direct'
    if (bump(perMin, `ip:${ip}`, 1) > lim.ipPerMin) return 'too many requests'
    if (bump(perMin, `i:${iid}`, 1) > lim.iidPerMin) return 'too many requests'
    if ((perDay.get(`i:${iid}`) ?? 0) + events > lim.iidPerDay) return 'daily limit reached'
    if ((perDay.get('all') ?? 0) + events > lim.allPerDay) return 'daily limit reached'
    if (t - rows.at > COUNT_CACHE_MS || !rows.at) rows = { n: await store.count(), at: t }
    if (rows.n >= lim.maxRows) return 'storage is full'
    bump(perDay, `i:${iid}`, events)
    bump(perDay, 'all', events)
    rows.n += events
    return undefined
  }

  const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } })

  async function auth(req: Request): Promise<Token | undefined> {
    const m = /^Bearer ([A-Za-z0-9_-]{16,200})$/.exec(req.headers.get('authorization') ?? '')
    if (!m) return undefined
    const hash = createHash('sha256').update(m[1]!).digest('hex')
    const hit = cache.get(hash)
    if (hit && now() - hit.at < TOKEN_CACHE_MS) return hit.token
    const token = await store.token(hash)
    cache.set(hash, { token, at: now() })
    if (cache.size > 1000) cache.delete(cache.keys().next().value!)
    return token
  }

  function limited(token: Token, events: number) {
    const minute = Math.floor(now() / 60_000)
    let u = used.get(token.id)
    if (!u || u.minute !== minute) used.set(token.id, (u = { minute, requests: 0, events: 0 }))
    u.requests++
    u.events += events
    return u.requests > MAX_REQUESTS || u.events > MAX_EVENTS_PER_MIN
  }

  // 대시보드(NAS 의 한 출처)만 읽는 길을 부를 수 있다. 쓰는 길에는 CORS 머리글을 붙이지 않는다.
  const cors = (req: Request): Record<string, string> => (req.headers.get('origin') === origin ? { 'access-control-allow-origin': origin, 'access-control-allow-headers': 'authorization', 'access-control-max-age': '600', vary: 'Origin' } : { vary: 'Origin' })

  async function events(req: Request): Promise<Response> {
    // 토큰을 실었으면 그 토큰이 맞아야 한다. 싣지 않았으면 익명이다.
    const named = req.headers.has('authorization')
    const token = named ? await auth(req) : undefined
    if (named && !token) return json(401, { error: 'unauthorized' })
    if (token && token.kind !== 'write') return json(403, { error: 'this token cannot write' })
    const maxBody = token ? MAX_BODY : lim.body
    const maxEvents = token ? MAX_EVENTS : lim.events
    if (Number(req.headers.get('content-length') ?? 0) > maxBody) return json(413, { error: 'too large' })
    const text = await req.text()
    // 글자 수가 아니라 바이트로 잰다(한글은 한 글자가 3바이트다).
    if (Buffer.byteLength(text) > maxBody) return json(413, { error: 'too large' })
    let body: { events?: unknown }
    try {
      body = JSON.parse(text) as { events?: unknown }
    } catch {
      return json(400, { error: 'not json' })
    }
    if (!body || typeof body !== 'object' || !Array.isArray(body.events)) return json(400, { error: 'expected { events: [...] }' })
    if (body.events.length > maxEvents) return json(413, { error: `at most ${maxEvents} events in one request` })
    if (token && limited(token, body.events.length)) return json(429, { error: 'too many requests' })
    const t = now()
    let clean: Stored[] = []
    for (const raw of body.events) {
      const e = cleanEvent(raw)
      if (!e) continue
      const at = typeof e.at === 'string' ? Date.parse(e.at) : NaN
      clean.push({ ...e, at: new Date(Number.isFinite(at) && at <= t + AHEAD_MS ? at : t).toISOString() })
    }
    if (!token) {
      // 익명 묶음은 설치 id 하나의 것이어야 한다. 설치 id 가 없거나 다른 사건은 버린다.
      const iid = typeof clean[0]?.iid === 'string' ? clean[0].iid : undefined
      if (!iid) return json(400, { error: 'events without a token need an install id' })
      clean = clean.filter(e => e.iid === iid)
      const why = await anonLimited(req, iid, clean.length)
      if (why) return json(429, { error: why })
    }
    const dropped = body.events.length - clean.length
    // 같은 묶음이 다시 오면 두 번 넣지 않는다. 지문은 받은 본문에서 서버가 만든다.
    const fresh = clean.length ? await store.insert(token, createHash('sha256').update(text).digest('hex'), clean) : true
    if (fresh && clean.length) {
      last = -1
      for (const wake of [...waiters]) wake()
    }
    log(`POST /v1/events 200 ${token?.name ?? 'anonymous'} accepted=${fresh ? clean.length : 0} dropped=${dropped}${fresh ? '' : ' duplicate'}`)
    return json(200, { accepted: fresh ? clean.length : 0, dropped, duplicate: !fresh })
  }

  const lastId = async () => (last >= 0 ? last : (last = await store.lastId()))

  async function read(req: Request, url: URL): Promise<Response> {
    const headers = cors(req)
    const token = await auth(req)
    if (!token) return json(401, { error: 'unauthorized' }, headers)
    // 읽는 길은 읽기 토큰만 연다. 쓰기 토큰(사람마다의 것)으로는 남의 숫자를 읽지 못한다.
    if (token.kind !== 'read') return json(403, { error: 'this token cannot read' }, headers)
    if (limited(token, 0)) return json(429, { error: 'too many requests' }, headers)
    if (url.pathname === '/v1/changes') {
      const since = Number(url.searchParams.get('since') ?? -1)
      if ((await lastId()) <= since)
        await new Promise<void>(done => {
          const wake = () => {
            waiters.delete(wake)
            clearTimeout(timer)
            done()
          }
          const timer = setTimeout(wake, WAIT_MS)
          waiters.add(wake)
          req.signal.addEventListener('abort', wake, { once: true })
        })
      return json(200, { last: await lastId() }, headers)
    }
    const days = Math.min(Math.max(Math.round(Number(url.searchParams.get('days')) || 14), 1), 90)
    const test = url.searchParams.get('test') === '1'
    // 하루 넘긴 결정을 보려면 기간보다 하루 앞의 것까지 읽는다.
    const since = new Date(now() - (days + 1) * 24 * 60 * 60_000).toISOString()
    // who: all(전체) | named(이름 붙은 사람, 토큰으로 온 것) | anon(익명)
    const who = url.searchParams.get('who')
    const [all, groups, id] = await Promise.all([store.rows(since, test), store.errors(test), lastId()])
    const picked = who === 'named' ? all.filter(r => r.named) : who === 'anon' ? all.filter(r => !r.named) : all
    log(`GET /v1/summary 200 ${token.name} rows=${picked.length}`)
    return json(200, summarize(picked, groups, { days, now: now(), lastId: id }), headers)
  }

  return async function handle(req: Request): Promise<Response> {
    try {
      const url = new URL(req.url)
      if (url.pathname === '/health' && req.method === 'GET') return new Response('coworker metrics\n')
      if (url.pathname === '/v1/events' && req.method === 'POST') return await events(req)
      if (url.pathname === '/v1/summary' || url.pathname === '/v1/changes') {
        if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) })
        if (req.method === 'GET') return await read(req, url)
      }
      return json(404, { error: 'not found' })
    } catch (e) {
      // 오류 글에는 DB 주소가 섞일 수 있다. 이름만 찍는다.
      log(`${req.method} ${new URL(req.url).pathname} 500 ${e instanceof Error ? e.name : 'error'}`)
      return json(500, { error: 'server error' })
    }
  }
}

if (import.meta.main) {
  const need = (name: string) => {
    const v = process.env[name]
    if (!v) throw new Error(`${name} is not set`)
    return v
  }
  // DB 접속은 TLS 다. METRICS_DB_CA 에 인증서 묶음(PEM) 경로를 주면 그것으로 서버를 확인하고, 없으면 암호화만 한다.
  const ca = process.env.METRICS_DB_CA ? await Bun.file(process.env.METRICS_DB_CA).text() : undefined
  const store = new PgStore(need('METRICS_DB_WRITE_URL'), need('METRICS_DB_READ_URL'), ca ? { rejectUnauthorized: true, ca } : { rejectUnauthorized: false })
  const handle = createCollector(store, { origin: process.env.METRICS_ORIGIN || undefined, log: line => console.log(line) })
  const server = Bun.serve({ hostname: '127.0.0.1', port: Number(process.env.PORT) || 8788, idleTimeout: 60, maxRequestBodySize: MAX_BODY, fetch: handle })
  console.log(`coworker metrics listening at 127.0.0.1:${server.port}`)
}
