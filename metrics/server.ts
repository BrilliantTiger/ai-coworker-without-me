#!/usr/bin/env bun
import { createHash } from 'node:crypto'
import { cleanEvent } from '../src/metrics-schema'
import { buildSql, type Built, type Catalog } from './builder'
import { loadGeo, type Geo, type Place } from './geo'
import { checkSql, describe, gate, PgAnalyst, QUERY, SqlError, type Analyst } from './query'
import { PgStore, RAW_EQ, ROWS_CAP, type RawQuery, type Store, type Stored, type Token } from './store'
import { dayOf, summarize } from './summary'

// coworker 사용 · 불편 · 오류 수집 서버. 의존성 없이 Bun 하나로 돈다: bun metrics/server.ts
//   POST /v1/events   사건 묶음을 받는다. 목록(src/metrics-schema.ts)에 없는 종류와 칸은 버린다.
//                     모든 설치에서 똑같이, 토큰 없이 받는다(설치 id 로 묶는다). 사람을 가리는 이름은 없다.
//                     예전 판(0.27.0)이 토큰을 달고 보내도 거절하지 않고 똑같이 받는다(토큰은 읽지도 않는다).
//   GET  /v1/summary  읽기 토큰. 대시보드가 그리는 집계.
//   GET  /v1/rows     읽기 토큰. 원본 행(저장된 칸 그대로)을 새 것부터 쪽으로 나눠 준다.
//   GET  /v1/schema   읽기 토큰. 분석에 쓰는 표 · 칸과 사건 종류의 목록.
//   POST /v1/query    읽기 토큰. 분석 화면이 쓴 SELECT 한 문장을 분석 전용 역할로, 읽기만 되는 트랜잭션에서 돌린다(metrics/query.ts).
//   GET  /v1/changes  읽기 토큰. 새 사건이 올 때까지 기다렸다가 답한다(대시보드의 실시간 갱신).
//   GET  /health
// 토큰은 헤더로만 받는다(Authorization: Bearer …). DB 에는 토큰의 해시만 있다.
// 기록에는 토큰도 본문도 IP 도 남기지 않는다: 길, 상태, 사건 수만 찍는다(읽는 길은 읽기 토큰의 이름도).
// IP 는 쓰기의 속도 제한과 국가 · 지역 찾기에만, 메모리에서만 쓴다(앞의 프록시가 X-Forwarded-For 로 넘긴 것). DB 에도 기록에도 넣지 않는다. 저장하는 것은 찾은 국가 · 지역뿐이다.

export const MAX_BODY = 256 * 1024
// 저장한 조회 · 보드의 한도.
// items: 살아 있는 것. total: 지운 것까지(지운 것은 때가 지나도 없애지 않으므로, 표가 끝없이 자라지 않게 여기서 막는다). writes: 1분에 받는 저장 · 지우기 · 되살리기.
export const SAVED = { bytes: 64 * 1024, name: 80, items: 500, total: 5000, board: 24, writes: 30 }
// PostgreSQL 의 jsonb 는 글 안의 NUL 을 받지 않는다.
const hasNul = (v: unknown): boolean => (typeof v === 'string' ? v.includes('\0') : Array.isArray(v) ? v.some(hasNul) : v !== null && typeof v === 'object' ? Object.entries(v).some(([k, x]) => k.includes('\0') || hasNul(x)) : false)
// 저장할 것의 꼴을 본다. 아는 칸만 남긴다. 틀리면 까닭을 글로 돌려준다.
export function savedBody(kind: 'query' | 'board', input: unknown): Record<string, unknown> | string {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'body: not an object'
  if (hasNul(input)) return 'body: a NUL character cannot be stored'
  const b = input as Record<string, unknown>
  if (kind === 'board') {
    const items = b.items
    if (!Array.isArray(items) || items.length > SAVED.board || !items.every(i => Number.isSafeInteger(i) && (i as number) > 0)) return `board: items is a list of at most ${SAVED.board} saved query ids`
    return { items: [...new Set(items as number[])] }
  }
  // 조회 글은 여기서 돌리지 않는다. 열 때 /v1/query 가 다른 조회와 똑같이 검사하고 분석 역할로 돌린다.
  if (typeof b.sql !== 'string' || !b.sql.trim() || b.sql.length > QUERY.maxSql) return 'query: sql is missing or too long'
  const chart = b.chart
  if (chart !== undefined && chart !== null && (typeof chart !== 'object' || Array.isArray(chart) || JSON.stringify(chart).length > 2000)) return 'query: chart is not a small object'
  return { sql: b.sql, tz: b.tz === 'UTC' ? 'UTC' : 'Asia/Seoul', test: b.test === true, tab: b.tab === 'chart' ? 'chart' : 'table', ...(chart ? { chart } : {}) }
}
// 읽기 토큰 하나가 1분에 보낼 수 있는 요청 수.
const MAX_REQUESTS = 120
// 원본 행을 한 번에 주는 수(기본, 상한).
export const ROWS_DEFAULT = 100
export const ROWS_MAX = 500
// 쓰기의 한도(모든 설치가 같다). 본문 크기, 한 번에 싣는 사건 수, IP 하나의 분당 요청 수, 설치 id 하나의 분당 요청 수와 하루 사건 수,
// 익명 전체의 하루 사건 수, 그리고 DB 에 쌓인 사건이 이만큼이면 익명은 더 받지 않는다(DB 가 차지 않게).
export const ANON = { body: 64 * 1024, events: 100, ipPerMin: 60, iidPerMin: 30, iidPerDay: 5000, allPerDay: 300_000, maxRows: 3_000_000 }
const COUNT_CACHE_MS = 5 * 60_000
const MAX_KEYS = 100_000
const TOKEN_CACHE_MS = 30_000
const WAIT_MS = 25_000
// 시각은 클라이언트가 적은 것을 쓰되, 앞으로 5분 넘게 간 것과 없는 것은 받은 때로 바꾼다.
const AHEAD_MS = 5 * 60_000
// 이보다 오래된 때를 적어 보낸 사건은 시계가 틀린 것으로 보고 받은 때로 적는다(쌓아 뒀다 보내는 것은 이만큼 묵지 않는다).
const BEHIND_MS = 400 * 24 * 60 * 60_000

// 직접 고른 기간의 가장 긴 길이(날).
export const MAX_SPAN_DAYS = 3660

export type CollectorOptions = { origin?: string; log?: (line: string) => void; now?: () => number; anon?: Partial<typeof ANON>; analyst?: Analyst; query?: Partial<typeof QUERY>; geo?: (ip: string) => Place | undefined; rowsCap?: number }

export function createCollector(store: Store, opts: CollectorOptions = {}) {
  const origin = opts.origin ?? 'https://coworker-dash.brillianttiger.io'
  const log = opts.log ?? (() => {})
  const now = opts.now ?? Date.now
  const cache = new Map<string, { token: Token | undefined; at: number }>()
  const used = new Map<number, { minute: number; requests: number }>()
  const waiters = new Set<() => void>()
  let last = -1
  const lim = { ...ANON, ...opts.anon }
  const ql = { ...QUERY, ...opts.query }
  const oneOf = gate(ql.concurrent)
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

  const placeOf = (req: Request, geo: (ip: string) => Place | undefined): Place | undefined => {
    try {
      const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0]!.trim()
      const found = ip ? geo(ip) : undefined
      return found && /^[A-Z]{2}$/.test(found.country) ? { country: found.country, ...(found.region ? { region: found.region.slice(0, 60) } : {}) } : undefined
    } catch {
      return undefined
    }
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

  function limited(token: Token) {
    const minute = Math.floor(now() / 60_000)
    let u = used.get(token.id)
    if (!u || u.minute !== minute) used.set(token.id, (u = { minute, requests: 0 }))
    return ++u.requests > MAX_REQUESTS
  }

  // 대시보드(NAS 의 한 출처)만 읽는 길을 부를 수 있다. 쓰는 길에는 CORS 머리글을 붙이지 않는다.
  const cors = (req: Request): Record<string, string> => (req.headers.get('origin') === origin ? { 'access-control-allow-origin': origin, 'access-control-allow-headers': 'authorization', 'access-control-max-age': '600', vary: 'Origin' } : { vary: 'Origin' })

  async function events(req: Request): Promise<Response> {
    // 쓰는 길에는 토큰이 없다. 예전 판이 Authorization 을 달고 와도 읽지 않고, 다른 설치와 똑같이 받는다.
    const maxBody = lim.body
    const maxEvents = lim.events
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
    const t = now()
    let clean: Stored[] = []
    for (const raw of body.events) {
      const e = cleanEvent(raw)
      if (!e) continue
      const at = typeof e.at === 'string' ? Date.parse(e.at) : NaN
      clean.push({ ...e, at: new Date(Number.isFinite(at) && at <= t + AHEAD_MS && at >= t - BEHIND_MS ? at : t).toISOString() })
    }
    // 묶음은 설치 id 하나의 것이어야 한다. 설치 id 가 없거나 다른 사건은 버린다.
    const iid = typeof clean[0]?.iid === 'string' ? clean[0].iid : undefined
    if (!iid) return json(400, { error: 'events need an install id' })
    clean = clean.filter(e => e.iid === iid)
    const why = await anonLimited(req, iid, clean.length)
    if (why) return json(429, { error: why })
    // 보낸 쪽 주소로 국가와 지역을 찾아 그 둘만 사건에 붙인다. 주소는 여기서 쓰고 버린다(DB 에도 기록에도 적지 않는다). 못 찾으면 붙이지 않는다.
    // 클라이언트가 보낸 country · region 은 위의 cleanEvent 가 이미 버렸다(목록에 없는 칸이다).
    const where = opts.geo ? placeOf(req, opts.geo) : undefined
    if (where) clean = clean.map(e => ({ ...e, country: where.country, ...(where.region ? { region: where.region } : {}) }))
    const dropped = body.events.length - clean.length
    // 같은 묶음이 다시 오면 두 번 넣지 않는다. 지문은 받은 본문에서 서버가 만든다.
    const fresh = clean.length ? await store.insert(createHash('sha256').update(text).digest('hex'), clean) : true
    if (fresh && clean.length) {
      last = -1
      for (const wake of [...waiters]) wake()
    }
    log(`POST /v1/events 200 accepted=${fresh ? clean.length : 0} dropped=${dropped}${fresh ? '' : ' duplicate'}`)
    return json(200, { accepted: fresh ? clean.length : 0, dropped, duplicate: !fresh })
  }

  const lastId = async () => (last >= 0 ? last : (last = await store.lastId()))

  async function read(req: Request, url: URL): Promise<Response> {
    const headers = cors(req)
    const token = await auth(req)
    if (!token) return json(401, { error: 'unauthorized' }, headers)
    // 읽는 길은 읽기 토큰만 연다.
    if (token.kind !== 'read') return json(403, { error: 'this token cannot read' }, headers)
    if (limited(token)) return json(429, { error: 'too many requests' }, headers)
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
    // 기간: days(오늘까지 며칠), all=1(첫 사건의 날부터 오늘까지), from · to(직접 고른 날. 둘 다 그날을 포함한다). 날은 한국 시간이다.
    const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
    const dayStart = (d: string) => Date.parse(`${d}T00:00:00+09:00`)
    const today = dayOf(now())
    let span: { from: string; to: string } | undefined
    const pf = url.searchParams.get('from'), pt = url.searchParams.get('to')
    if (url.searchParams.get('all') === '1') {
      const first = await store.first(test)
      // 첫 사건이 오늘보다 뒤(시계가 몇 분 빠른 PC, 자정 무렵)면 오늘부터다. 가장 긴 기간보다 길지는 않다.
      const oldest = dayOf(dayStart(today) - MAX_SPAN_DAYS * 24 * 60 * 60_000)
      const firstDay = first ? dayOf(first) : today
      span = { from: firstDay > today ? today : firstDay < oldest ? oldest : firstDay, to: today }
    } else if (pf !== null || pt !== null) {
      if (!pf || !pt || !DAY_RE.test(pf) || !DAY_RE.test(pt) || !Number.isFinite(dayStart(pf)) || !Number.isFinite(dayStart(pt)) || dayOf(dayStart(pf)) !== pf || dayOf(dayStart(pt)) !== pt) return json(400, { error: 'from and to must be days like 2026-12-01' }, headers)
      if (pf > pt) return json(400, { error: 'from must not be after to' }, headers)
      if (dayStart(pt) - dayStart(pf) > MAX_SPAN_DAYS * 24 * 60 * 60_000) return json(400, { error: `at most ${MAX_SPAN_DAYS} days` }, headers)
      span = { from: pf, to: pt }
    }
    if (url.pathname === '/v1/rows') {
      // 원본 행. 기간(days)이나 하루(day, 한국 시간의 날)로 자르고, 종류 · 갈래 · 판 · 설치 id · 오류 지문으로 거른다. 새 것부터, 한 번에 ROWS_MAX 개까지.
      const p = (k: string, re: RegExp) => {
        const v = url.searchParams.get(k)
        return v && re.test(v) ? v : undefined
      }
      const day = p('day', /^\d{4}-\d{2}-\d{2}$/)
      const start = (d: string) => Date.parse(`${d}T00:00:00+09:00`)
      const from = day ? start(day) : span ? start(span.from) : start(dayOf(now() - (days - 1) * 24 * 60 * 60_000))
      if (!Number.isFinite(from)) return json(400, { error: 'bad day' }, headers)
      const before = Number(url.searchParams.get('before'))
      const limit = Math.min(Math.max(Math.round(Number(url.searchParams.get('limit')) || ROWS_DEFAULT), 1), ROWS_MAX)
      const q: RawQuery = {
        since: new Date(from).toISOString(),
        ...(day ? { until: new Date(from + 24 * 60 * 60_000).toISOString() } : span ? { until: new Date(start(span.to) + 24 * 60 * 60_000).toISOString() } : {}),
        test,
        type: p('type', /^[a-z_]{1,20}$/),
        what: p('what', /^[a-z_]{1,40}$/),
        v: p('v', /^[0-9A-Za-z.+-]{1,40}$/),
        iid: p('iid', /^[A-Za-z0-9_-]{1,64}$/),
        fp: p('fp', /^[A-Za-z0-9_-]{1,64}$/),
        eq: Object.fromEntries(RAW_EQ.flatMap(k => {
          const v = url.searchParams.get(k)
          return v && v.length <= 80 && !/[\u0000-\u001f]/.test(v) ? [[k, v]] : []
        })),
        ...(Number.isSafeInteger(before) && before > 0 ? { before } : {}),
        limit: limit + 1,
      }
      const got = await store.raw(q)
      const rows = got.slice(0, limit)
      log(`GET /v1/rows 200 ${token.name} rows=${rows.length}`)
      // next: 다음 쪽을 부를 때 before 로 줄 id. 더 없으면 null.
      return json(200, { rows, next: got.length > limit ? rows[rows.length - 1]!.id : null, last: await lastId() }, headers)
    }
    // 하루 넘긴 결정을 보려면 기간보다 하루 앞의 것부터, 끝일에 생긴 결정이 하루 안에 답을 받았는지 보려면 하루 뒤의 것까지 읽는다. 숫자는 기간 안의 행만 센다.
    const since = new Date(span ? dayStart(span.from) - 24 * 60 * 60_000 : now() - (days + 1) * 24 * 60 * 60_000).toISOString()
    const until = span ? new Date(dayStart(span.to) + 2 * 24 * 60 * 60_000).toISOString() : undefined
    const firstDayAt = new Date(dayStart(span ? span.from : dayOf(dayStart(today) - (days - 1) * 24 * 60 * 60_000))).toISOString()
    const cap = opts.rowsCap ?? ROWS_CAP
    const [got, groups, id, firsts, activity, surveys, versions] = await Promise.all([store.rows(since, test, until, cap), store.errors(test), lastId(), store.firsts(test), store.activity(test), store.surveys(test), store.versions(test)])
    // 상한을 넘으면 새것 쪽만 센다. 기간 안의 행이 빠졌으면(남은 것 가운데 가장 오래된 것이 기간 안이면) 화면이 알린다.
    const all = got.length > cap ? got.slice(got.length - cap) : got
    const truncated = got.length > cap && all[0]!.at >= firstDayAt
    log(`GET /v1/summary 200 ${token.name} rows=${all.length}${truncated ? ' cut' : ''}`)
    return json(200, summarize(all, groups, { ...(span ?? { days }), now: now(), lastId: id, truncated, firsts, activity, surveys, versions }), headers)
  }

  // 분석: 표와 칸의 목록, 그리고 SELECT 한 문장.
  // 분석 역할이 읽을 수 있는 표와 칸. 고른 것으로 조회를 만들 때 이름을 여기서만 찾는다. 1분 동안 기억한다.
  let known: { at: number; value: Catalog } | undefined
  async function catalog(analyst: Analyst): Promise<Catalog> {
    if (known && now() - known.at < 60_000) return known.value
    const value: Catalog = {}
    for (const c of await analyst.columns()) (value[c.table] ??= {})[c.column] = c.type
    known = { at: now(), value }
    return value
  }

  async function analysis(req: Request, url: URL): Promise<Response> {
    const headers = cors(req)
    const token = await auth(req)
    if (!token) return json(401, { error: 'unauthorized' }, headers)
    if (token.kind !== 'read') return json(403, { error: 'this token cannot read' }, headers)
    if (limited(token)) return json(429, { error: 'too many requests' }, headers)
    const analyst = opts.analyst
    if (!analyst) return json(503, { error: 'analysis is not set up on this server' }, headers)
    if (url.pathname === '/v1/schema') return json(200, await describe(analyst), headers)
    let body: { sql?: unknown; params?: unknown; tz?: unknown; limit?: unknown; test?: unknown; build?: unknown; dry?: unknown }
    try {
      const text = await req.text()
      if (Buffer.byteLength(text) > MAX_BODY) return json(413, { error: 'too large' }, headers)
      body = JSON.parse(text) as typeof body
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('shape')
    } catch {
      return json(400, { error: 'send JSON: { "sql": "select …" }' }, headers)
    }
    // 고른 것으로 만든 조회(build): 서버가 목록에 있는 이름과 매개변수만으로 SQL 을 만든다. 만든 것도 손으로 쓴 것과 같은 검사와 같은 역할을 지난다.
    let built: Extract<Built, { ok: true }> | undefined
    if (body.build !== undefined) {
      const made = buildSql(body.build, await catalog(analyst))
      if (!made.ok) return json(400, { error: made.error }, headers)
      if (body.dry === true) return json(200, { sql: made.text }, headers)
      built = made
    }
    const checked = checkSql(built ? built.sql : body.sql)
    if (!checked.ok) return json(400, { error: checked.error }, headers)
    const params = built ? built.params : body.params === undefined ? [] : body.params
    if (!Array.isArray(params) || params.length > ql.maxParams || !params.every(p => p === null || typeof p === 'string' || typeof p === 'number' || typeof p === 'boolean')) return json(400, { error: 'params must be a short list of text, numbers, true/false or null' }, headers)
    const limit = Math.min(Math.max(Math.round(Number(body.limit)) || ql.defaultRows, 1), ql.maxRows)
    const tz = typeof body.tz === 'string' ? body.tz : 'Asia/Seoul'
    const started = now()
    // 기록: 때(로그가 붙인다), 걸린 시간, 행 수, SQL 의 앞부분. 값(매개변수)은 적지 않는다.
    const head = checked.sql.replace(/\s+/g, ' ').trim().slice(0, 200)
    try {
      const got = await oneOf(() => analyst.run(checked, params, { tz, limit, test: body.test === true }))
      if (got === 'busy') {
        log(`POST /v1/query 429 ${token.name} busy`)
        return json(429, { error: 'other queries are running. Try again in a moment.' }, headers)
      }
      const ms = now() - started
      log(`POST /v1/query 200 ${token.name} ms=${ms} rows=${got.rows.length}${got.truncated ? ` cut=${got.truncated}` : ''} sql=${head}`)
      return json(200, { ...got, ms, limit, ...(built ? { sql: built.text } : {}) }, headers)
    } catch (e) {
      if (!(e instanceof SqlError)) throw e
      log(`POST /v1/query 400 ${token.name} ms=${now() - started} code=${e.info.code ?? ''} sql=${head}`)
      return json(400, e.info, headers)
    }
  }

  // 팀이 이름 붙여 저장한 조회와 보드. 읽기 토큰으로 읽고 쓴다(대시보드에 로그인한 팀이 쓴다). 조회 글과 그래프 설정만 두고 결과는 두지 않는다.
  // 지우기는 표시만 한다: 되살릴 수 있고, 때가 지났다고 없애지 않는다.
  let savedWrites: number[] = []
  async function savedItems(req: Request): Promise<Response> {
    const headers = cors(req)
    const token = await auth(req)
    if (!token) return json(401, { error: 'unauthorized' }, headers)
    if (token.kind !== 'read') return json(403, { error: 'this token cannot read' }, headers)
    if (limited(token)) return json(429, { error: 'too many requests' }, headers)
    if (req.method === 'GET') return json(200, { items: await store.saved() }, headers)
    let body: { op?: unknown; id?: unknown; kind?: unknown; name?: unknown; body?: unknown }
    try {
      const text = await req.text()
      if (Buffer.byteLength(text) > SAVED.bytes) return json(413, { error: 'too large' }, headers)
      body = JSON.parse(text) as typeof body
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('shape')
    } catch {
      return json(400, { error: 'send JSON: { "op": "save", "kind": "query", "name": "…", "body": { … } }' }, headers)
    }
    const id = body.id === undefined ? undefined : Number(body.id)
    if (id !== undefined && !(Number.isSafeInteger(id) && id > 0)) return json(400, { error: 'bad id' }, headers)
    const at = now()
    savedWrites = savedWrites.filter(t => at - t < 60_000)
    if (savedWrites.length >= SAVED.writes) return json(429, { error: 'too many requests' }, headers)
    savedWrites.push(at)
    const full = async () => ((await store.saved()).filter(i => !i.deleted_at && i.id !== id).length >= SAVED.items ? json(400, { error: `at most ${SAVED.items} saved items: delete some first` }, headers) : undefined)
    if (body.op === 'delete' || body.op === 'restore') {
      if (id === undefined) return json(400, { error: 'bad id' }, headers)
      // 되살리는 것도 살아 있는 것의 수에 든다.
      const over = body.op === 'restore' ? await full() : undefined
      if (over) return over
      const item = await store.markSaved(id, body.op === 'delete')
      return item ? json(200, { item }, headers) : json(404, { error: 'no such saved item' }, headers)
    }
    if (body.op !== 'save') return json(400, { error: 'op: save, delete or restore' }, headers)
    const kind = body.kind === 'query' || body.kind === 'board' ? body.kind : undefined
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (!kind) return json(400, { error: 'kind: query or board' }, headers)
    if (!name || name.length > SAVED.name || /[\u0000-\u001f]/.test(name)) return json(400, { error: `name: 1 to ${SAVED.name} characters` }, headers)
    const content = savedBody(kind, body.body)
    if (typeof content === 'string') return json(400, { error: content }, headers)
    if (id === undefined) {
      const over = await full()
      if (over) return over
      if ((await store.saved()).length >= SAVED.total) return json(400, { error: `at most ${SAVED.total} saved items in all, deleted ones included: restore and reuse a deleted one` }, headers)
    }
    const item = await store.saveItem({ id, kind, name, body: content })
    return item ? json(200, { item }, headers) : json(404, { error: 'no such saved item' }, headers)
  }

  return async function handle(req: Request): Promise<Response> {
    try {
      const url = new URL(req.url)
      if (url.pathname === '/health' && req.method === 'GET') return new Response('coworker metrics\n')
      if (url.pathname === '/v1/events' && req.method === 'POST') return await events(req)
      if (url.pathname === '/v1/summary' || url.pathname === '/v1/changes' || url.pathname === '/v1/rows') {
        if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) })
        if (req.method === 'GET') return await read(req, url)
      }
      if (url.pathname === '/v1/saved') {
        if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) })
        if (req.method === 'GET' || req.method === 'POST') return await savedItems(req)
      }
      if (url.pathname === '/v1/schema' || url.pathname === '/v1/query') {
        if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) })
        if (req.method === (url.pathname === '/v1/query' ? 'POST' : 'GET')) return await analysis(req, url)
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
  // METRICS_DB_TLS=off: TLS 없는 DB(이 PC 에 띄운 개발용)에 붙을 때만 쓴다.
  const tls = process.env.METRICS_DB_TLS === 'off' ? false : ca ? { rejectUnauthorized: true, ca } : { rejectUnauthorized: false }
  const store = new PgStore(need('METRICS_DB_WRITE_URL'), need('METRICS_DB_READ_URL'), tls)
  // 분석 조회는 따로 둔 분석 전용 역할로만 돈다. 주소가 없으면 그 길은 503 으로 답한다.
  const analyst = process.env.METRICS_DB_ANALYSIS_URL ? new PgAnalyst(process.env.METRICS_DB_ANALYSIS_URL, tls) : undefined
  // METRICS_GEO_FILE: 국가 · 지역을 찾는 자료(metrics/geo.ts 가 만든 파일). 없거나 읽지 못하면 국가 · 지역을 붙이지 않고 그대로 돈다.
  let geo: Geo | undefined
  if (process.env.METRICS_GEO_FILE) {
    try {
      geo = loadGeo(process.env.METRICS_GEO_FILE)
      console.log(`geo: ${geo.ranges} ranges, ${geo.places} places, built ${geo.built}`)
    } catch (e) {
      console.log(`geo: not loaded (${e instanceof Error ? e.name : 'error'})`)
    }
  }
  const handle = createCollector(store, { origin: process.env.METRICS_ORIGIN || undefined, log: line => console.log(line), analyst, geo: geo ? ip => geo.lookup(ip) : undefined })
  const server = Bun.serve({ hostname: '127.0.0.1', port: Number(process.env.PORT) || 8788, idleTimeout: 60, maxRequestBodySize: MAX_BODY, fetch: handle })
  console.log(`coworker metrics listening at 127.0.0.1:${server.port}`)
}