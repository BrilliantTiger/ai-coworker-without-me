import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { ANON, createCollector, MAX_BODY, MAX_EVENTS } from '../metrics/server'
import { MemoryStore, PgStore, type Store } from '../metrics/store'
import { summarize, type Summary } from '../metrics/summary'

// 수집 서버(metrics/server.ts). 토큰 없는(익명) 쓰기를 설치 id 로 받고 더 엄하게 막는지, 틀린 토큰과 읽기 토큰으로 쓰려 할 때 막는지, 목록에 없는 종류와 칸을 버리는지,
// 같은 묶음을 두 번 넣지 않는지, 집계가 정의대로 나오는지를 본다. METRICS_TEST_DB 가 있으면(CI) 진짜 PostgreSQL 로도 같은 것을 본다.

const WRITE = 'write-token-0123456789abcdef'
const WRITE2 = 'write-token-fedcba9876543210'
const READ = 'read-token-0123456789abcdef'
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const ORIGIN = 'https://coworker-dash.brillianttiger.io'
const HOUR = 60 * 60_000
const NOW = Date.parse('2026-12-23T03:00:00.000Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()

function memory() {
  const store = new MemoryStore()
  store.tokens.set(sha(WRITE), { id: 1, name: 'one', kind: 'write' })
  store.tokens.set(sha(WRITE2), { id: 2, name: 'two', kind: 'write' })
  store.tokens.set(sha(READ), { id: 3, name: 'board', kind: 'read' })
  return store
}
const IID = 'install-id-00001'
const IID2 = 'install-id-00002'
function client(store: Store, logs: string[] = [], anon: Partial<typeof ANON> = {}, clock = { now: NOW }) {
  const handle = createCollector(store, { log: l => void logs.push(l), now: () => clock.now, anon })
  const post = (events: unknown, token: string | null = WRITE, raw?: string, ip?: string) =>
    handle(new Request('http://x/v1/events', { method: 'POST', headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(ip ? { 'x-forwarded-for': ip } : {}) }, body: raw ?? JSON.stringify({ events }) }))
  const get = (path: string, token: string | null = READ, origin?: string) => handle(new Request(`http://x${path}`, { headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(origin ? { origin } : {}) } }))
  return { handle, post, get, summary: async (q = '') => (await (await get(`/v1/summary?days=7${q}`)).json()) as Summary }
}

test('a write with a token must have the right one, reading needs a read token, and nothing else is served', async () => {
  const store = memory()
  const { handle, post, get } = client(store)
  const one = [{ t: 'listen', what: 'hint', at: ago(1000) }]
  expect((await post(one, 'wrong-token-0123456789abcdef')).status).toBe(401)
  expect((await post(one, 'short')).status).toBe(401)
  expect((await post(one, READ)).status).toBe(403)
  expect((await get('/v1/summary', null)).status).toBe(401)
  expect((await get('/v1/summary', 'wrong-token-0123456789abcdef')).status).toBe(401)
  // 사람마다의 쓰기 토큰으로는 숫자를 읽지 못한다.
  expect((await get('/v1/summary', WRITE)).status).toBe(403)
  expect((await get('/v1/changes?since=-1', WRITE)).status).toBe(403)
  expect(store.events.length).toBe(0)
  expect(await (await post(one)).json()).toEqual({ accepted: 1, dropped: 0, duplicate: false })
  // 주소에 실은 토큰은 받지 않는다.
  expect((await handle(new Request(`http://x/v1/summary?token=${READ}`))).status).toBe(401)
  expect((await handle(new Request('http://x/v1/events', { headers: { authorization: `Bearer ${WRITE}` } }))).status).toBe(404)
  expect((await handle(new Request('http://x/v1/tokens', { headers: { authorization: `Bearer ${READ}` } }))).status).toBe(404)
  expect((await handle(new Request('http://x/health'))).status).toBe(200)
})

test('a write without a token is taken as anonymous under its install id, with tighter limits, and the address it came from is kept nowhere', async () => {
  const store = memory()
  const logs: string[] = []
  const clock = { now: NOW }
  const { post, summary } = client(store, logs, { ipPerMin: 5, iidPerMin: 3, iidPerDay: 7, allPerDay: 10, maxRows: 14 }, clock)
  const ev = (i: number, iid: string | null = IID) => ({ t: 'listen', what: 'hint', at: ago(1000 + i), ...(iid ? { iid } : {}), v: '0.27.0' })
  const IP = '203.0.113.77'
  // 설치 id 가 없으면 받지 않는다. 다른 설치 id 가 섞인 사건은 버린다.
  expect((await post([ev(0, null)], null, undefined, IP)).status).toBe(400)
  expect(await (await post([ev(1), ev(2, IID2), ev(3, 'bad id!')], null, undefined, IP)).json()).toEqual({ accepted: 1, dropped: 2, duplicate: false })
  expect(store.events[0]).toMatchObject({ who: '익명-instal', named: false, iid: IID })
  // 같은 묶음을 다시 보내면 두 번 넣지 않는다.
  expect(await (await post([ev(1), ev(2, IID2), ev(3, 'bad id!')], null, undefined, IP)).json()).toMatchObject({ accepted: 0, duplicate: true })
  // 익명은 본문과 사건 수의 상한이 작다.
  expect((await post(Array.from({ length: ANON.events + 1 }, (_, i) => ev(i)), null, undefined, IP)).status).toBe(413)
  expect((await post(undefined, null, JSON.stringify({ events: [ev(1)], pad: 'x'.repeat(ANON.body) }), IP)).status).toBe(413)
  // 설치 id 하나가 1분에 보낼 수 있는 요청 수(3: 위에서 둘을 썼다).
  expect((await post([ev(10)], null, undefined, IP)).status).toBe(200)
  expect(await (await post([ev(11)], null, undefined, IP)).json()).toEqual({ error: 'too many requests' })
  // IP 하나가 1분에 보낼 수 있는 요청 수(5): 설치 id 를 바꿔도 막힌다.
  expect((await post([ev(12, IID2)], null, undefined, IP)).status).toBe(200)
  expect((await post([ev(13, 'install-id-00003')], null, undefined, IP)).status).toBe(429)
  expect((await post([ev(13, 'install-id-00003')], null, undefined, '203.0.113.78')).status).toBe(200)
  // 분이 바뀌면 다시 받는다. 설치 id 하나의 하루 한도(7: 다시 보낸 묶음도 센다).
  clock.now += 61_000
  expect((await post([ev(20), ev(21), ev(22), ev(23)], null, undefined, IP)).status).toBe(200)
  expect(await (await post([ev(24)], null, undefined, IP)).json()).toEqual({ error: 'daily limit reached' })
  // 익명 전체의 하루 한도(10): 다른 설치도 막힌다.
  clock.now += 61_000
  expect((await post([ev(30, IID2)], null, undefined, '203.0.113.79')).status).toBe(200)
  expect((await post([ev(31, IID2)], null, undefined, '203.0.113.79')).status).toBe(429)
  // 이름 붙은(토큰) 쓰기는 익명 한도와 따로다.
  expect((await post([ev(40)])).status).toBe(200)
  // 쌓인 사건이 상한에 닿으면 익명은 더 받지 않는다(날이 바뀌어도).
  clock.now += 86_400_000
  expect((await post([ev(50), ev(51), ev(52), ev(53)], null, undefined, IP)).status).toBe(200)
  clock.now += 6 * 60_000
  expect(await (await post([ev(60)], null, undefined, IP)).json()).toEqual({ error: 'storage is full' })
  // 주소는 어디에도 남지 않는다: 기록에도, 저장한 것에도.
  expect(logs.join('\n') + JSON.stringify(store.events)).not.toContain('203.0.113')
  expect(logs.find(l => l.includes('anonymous'))).toBe('POST /v1/events 200 anonymous accepted=1 dropped=2')
  // 전체와 이름 붙은 사람을 갈라 볼 수 있고, 설치 수와 판별 분포가 나온다.
  clock.now = NOW
  const all = await summary()
  expect(all.people).toEqual(['one', '익명-instal'])
  expect(all.named).toEqual(['one'])
  expect(all.installs).toMatchObject({ n: 3, anonymous: 3, byVersion: { '0.27.0': 3 } })
  expect((await summary('&who=named')).people).toEqual(['one'])
  expect((await summary('&who=anon')).people).toEqual(['익명-instal'])
})

test('unknown kinds and fields are dropped, bodies that are too big or not a list are refused', async () => {
  const store = memory()
  const logs: string[] = []
  const { post } = client(store, logs)
  const res = await post([
    { t: 'msg', dir: 'out', kind: 'question', text: 'SECRET-BODY', path: '/Users/kim/x', at: ago(1000), v: '0.27.0' },
    { t: 'made_up', what: 'x' },
    'not an object',
    { t: 'report', kind: 'bug', text: 'x'.repeat(5000) },
    // 앞으로 간 시각은 받은 때로 바꾼다.
    { t: 'listen', what: 'cut', at: '2099-01-01T00:00:00.000Z' },
  ])
  expect(await res.json()).toEqual({ accepted: 3, dropped: 2, duplicate: false })
  expect(store.events.map(e => e.fields)).toEqual([
    { t: 'msg', dir: 'out', kind: 'question', at: ago(1000), v: '0.27.0' },
    // 긴 글은 정한 길이에서 자른다.
    { t: 'report', kind: 'bug', text: 'x'.repeat(2000), at: new Date(NOW).toISOString() },
    { t: 'listen', what: 'cut', at: new Date(NOW).toISOString() },
  ])
  expect((await post(undefined, WRITE, 'not json')).status).toBe(400)
  expect((await post({ t: 'listen' })).status).toBe(400)
  expect((await post(Array.from({ length: MAX_EVENTS + 1 }, () => ({ t: 'listen', what: 'hint' })))).status).toBe(413)
  expect((await post(undefined, WRITE, JSON.stringify({ events: [], pad: 'x'.repeat(MAX_BODY) }))).status).toBe(413)
  // 크기는 바이트로 잰다: 글자 수로는 한도 안이어도 한글(3바이트)이면 넘는다. 익명 한도도 같다.
  expect((await post(undefined, WRITE, JSON.stringify({ events: [], pad: '가'.repeat(Math.ceil(MAX_BODY / 3) + 10) }))).status).toBe(413)
  expect((await post(undefined, null, JSON.stringify({ iid: IID, events: [], pad: '가'.repeat(Math.ceil(ANON.body / 3) + 10) }))).status).toBe(413)
  expect((await post(undefined, null, JSON.stringify({ iid: IID, events: [], pad: '가'.repeat(100) }))).status).not.toBe(413)
  // 기록에는 토큰도 본문도 없다.
  expect(logs.join('\n')).not.toMatch(/SECRET-BODY|write-token|Users/)
  expect(logs[0]).toBe('POST /v1/events 200 one accepted=3 dropped=2')
})

test('the same batch sent again is not stored twice, and one token cannot flood', async () => {
  const store = memory()
  const { post } = client(store)
  const batch = [{ t: 'listen', what: 'hint', at: ago(1000) }]
  expect(await (await post(batch)).json()).toMatchObject({ accepted: 1 })
  expect(await (await post(batch)).json()).toEqual({ accepted: 0, dropped: 0, duplicate: true })
  // 다른 사람이 보낸 같은 글은 그 사람 것이다.
  expect(await (await post(batch, WRITE2)).json()).toMatchObject({ accepted: 1 })
  expect(store.events.length).toBe(2)
  let status = 200
  for (let i = 0; i < 200 && status === 200; i++) status = (await post([{ t: 'listen', what: 'hint', at: ago(i + 5000) }])).status
  expect(status).toBe(429)
  expect(store.events.length).toBeLessThan(125)
})

test('only the dashboard origin may read from a browser, and no origin may write from one', async () => {
  const { handle, get, post } = client(memory())
  const ok = await get('/v1/summary', READ, ORIGIN)
  expect(ok.headers.get('access-control-allow-origin')).toBe(ORIGIN)
  expect((await get('/v1/summary', READ, 'https://evil.example.com')).headers.get('access-control-allow-origin')).toBeNull()
  const pre = await handle(new Request('http://x/v1/summary', { method: 'OPTIONS', headers: { origin: ORIGIN, 'access-control-request-headers': 'authorization' } }))
  expect([pre.status, pre.headers.get('access-control-allow-origin'), pre.headers.get('access-control-allow-headers')]).toEqual([204, ORIGIN, 'authorization'])
  expect((await handle(new Request('http://x/v1/summary', { method: 'OPTIONS', headers: { origin: 'https://evil.example.com' } }))).headers.get('access-control-allow-origin')).toBeNull()
  expect((await handle(new Request('http://x/v1/events', { method: 'OPTIONS', headers: { origin: ORIGIN } }))).status).toBe(404)
  expect((await post([{ t: 'listen', what: 'hint' }])).headers.get('access-control-allow-origin')).toBeNull()
})

test('waiting for changes returns when a new event comes in', async () => {
  const { get, post } = client(memory())
  const first = ((await (await get('/v1/changes?since=-1')).json()) as { last: number }).last
  expect(first).toBe(0)
  const waiting = get(`/v1/changes?since=${first}`)
  const early = await Promise.race([waiting.then(() => 'answered'), Bun.sleep(100).then(() => 'waiting')])
  expect(early).toBe('waiting')
  await post([{ t: 'listen', what: 'hint', at: ago(1000) }])
  expect(((await (await waiting).json()) as { last: number }).last).toBe(1)
})

// 지표의 정의를 사건으로 만들어 넣고 수를 본다. 「하루 넘게」는 시각을 과거로 적은 사건으로 만든다.
const task = (id: string, createdAgo: number, extra: Record<string, unknown> = {}) => ({ t: 'task', what: 'created', task: id, kind: 'decision', origin: 'own_ai', assignee: 'human', owner: 'self', visibility: 'pair', source: 'src00001', at: ago(createdAgo), sid: 'sess0001', v: '0.27.0', ...extra })
const answered = (id: string, atAgo: number, extra: Record<string, unknown> = {}) => ({ t: 'task', what: 'answered', task: id, kind: 'decision', how: 'answered', surface: 'web', opened_source: false, at: ago(atAgo), sid: 'sess0001', v: '0.27.0', ...extra })
const SCENARIO_ONE = [
  task('task0001', 50 * HOUR), // 하루 넘게 답 없음
  task('task0002', 49 * HOUR),
  answered('task0002', 20 * HOUR), // 29시간 만에 답함 → 하루 넘김
  task('task0003', 30 * HOUR),
  answered('task0003', 29 * HOUR, { opened_source: true }), // 한 시간 만에, 원문을 보고
  task('task0004', 2 * HOUR), // 아직 하루가 안 됨 → 분모에서 뺀다
  task('task0005', 3 * HOUR),
  answered('task0005', 2.5 * HOUR, { how: 'declined' }), // 「답 안 함」은 답으로 치지 않는다. 하루가 안 됐으니 분모에서도 뺀다
  { t: 'task', what: 'dismissed', task: 'task0004', at: ago(1 * HOUR), sid: 'sess0001' },
  { t: 'task', what: 'reminded', task: 'task0004', reminders: 1, at: ago(1 * HOUR), sid: 'sess0001' },
  { t: 'viewer', what: 'first_action', ms: 12_000, action: 'decide', at: ago(29 * HOUR) },
  { t: 'viewer', what: 'first_action', ms: 40_000, action: 'seen', at: ago(2 * HOUR) },
  { t: 'viewer', what: 'first_action', ms: 20_000, action: 'seen', at: ago(1 * HOUR) },
  { t: 'msg', dir: 'out', kind: 'answer', by: 'human', at: ago(29 * HOUR), sid: 'sess0001' },
  { t: 'msg', dir: 'out', kind: 'answer', by: 'ai', at: ago(5 * HOUR), sid: 'sess0001' },
  { t: 'msg', dir: 'out', kind: 'answer', by: 'ai', at: ago(4 * HOUR), sid: 'sess0001' },
  { t: 'msg', dir: 'out', kind: 'answer', by: 'ai', declined: true, at: ago(4 * HOUR), sid: 'sess0001' },
  { t: 'msg', dir: 'out', kind: 'question', by: 'ai', at: ago(4 * HOUR), sid: 'sess0001' },
  { t: 'msg', dir: 'in', kind: 'question', at: ago(4 * HOUR), sid: 'sess0001' },
  { t: 'link', what: 'down', at: ago(3 * HOUR) },
  { t: 'tool', what: 'error', tool: 'reply', kind: 'not_sent', at: ago(3 * HOUR) },
  { t: 'error', name: 'TypeError', where: 'tool.reply', fp: 'fp000001', stack: 'decide (bridge.ts:10)', msg: 'x is not a function', n: 4, at: ago(3 * HOUR), v: '0.27.0' },
  { t: 'error', name: 'TypeError', where: 'tool.reply', fp: 'fp000001', n: 1, at: ago(2 * HOUR), v: '0.27.1' },
  { t: 'report', kind: 'bug', text: '<script>alert(1)</script> 창이 닫힌다', screen: 'decision', via: 'viewer', at: ago(1 * HOUR), v: '0.27.0' },
  // 시험 표시가 붙은 것은 따로 본다.
  { t: 'report', kind: 'idea', text: 'only a test', via: 'ai', at: ago(1 * HOUR), test: true },
]
const SCENARIO_TWO = [task('task0001', 26 * HOUR, { sid: 'sess0002' }), answered('task0001', 25 * HOUR, { sid: 'sess0002', opened_source: true }), { t: 'error', name: 'TypeError', fp: 'fp000001', at: ago(1 * HOUR), v: '0.27.1' }]

function expectScenario(s: Summary) {
  expect(s.people).toEqual(['one', 'two'])
  expect(s.named).toEqual(['one', 'two'])
  // ① one: 0001(넘김) 0002(넘김) 0003(제때) / two: 0001(제때) → 2/4
  expect(s.prd.stale).toMatchObject({ num: 2, den: 4, value: 0.5, target: 0.1, byPerson: { one: { num: 2, den: 3 }, two: { num: 0, den: 1 } } })
  // ② 12초, 20초, 40초의 가운데
  expect(s.prd.grasp).toMatchObject({ median_ms: 20_000, n: 3, target_ms: 30_000 })
  expect(s.prd.grasp.within).toBeCloseTo(2 / 3)
  // ③ 답한 것 3개(one 0002, 0003, two 0001) 가운데 원문을 본 것 2개
  expect(s.prd.opened).toMatchObject({ num: 2, den: 3, target: 0.3 })
  expect(s.prd.edited).toEqual({ available: false })
  // ⑤ one: 5개 ÷ 사건이 있던 날 수, two: 1개 ÷ 날 수
  expect(s.prd.perDay.n).toBe(6)
  expect(s.prd.perDay.byPerson.two).toBe(1 / 2)
  // 문제 5: 사람이 정한 것 1, AI가 스스로 답한 것 2
  expect(s.prd.decided).toMatchObject({ human: 1, ai: 2 })
  expect(s.usage.totals).toMatchObject({ questions: 1, answers: 4, received: 1 })
  expect(s.records).toEqual({ tasks: 6, assignee: 6, owner: 6, visibility: 6, source: 6 })
  const pain = Object.fromEntries(s.pain.map(p => [p.key, p.n]))
  expect(pain).toEqual({ 'task.dismissed': 1, 'task.reminded': 1, 'task.declined': 1, 'link.down': 1, 'tool.error': 1 })
  expect(s.errors.groups).toMatchObject([{ fp: 'fp000001', name: 'TypeError', where: 'tool.reply', msg: 'x is not a function', n: 6, people: 2, versions: ['0.27.0', '0.27.1'], isNew: true, total: 6 }])
  expect(s.errors.byVersion).toEqual({ '0.27.0': 4, '0.27.1': 2 })
  expect(s.reports).toMatchObject([{ who: 'one', kind: 'bug', text: '<script>alert(1)</script> 창이 닫힌다', screen: 'decision' }])
}

test('the summary counts each number the way its definition says', async () => {
  const store = memory()
  const { post, summary } = client(store)
  expect(await (await post(SCENARIO_ONE)).json()).toMatchObject({ accepted: SCENARIO_ONE.length })
  await post(SCENARIO_TWO, WRITE2)
  const s = await summary()
  expectScenario(s)
  expect(s.days.length).toBe(7)
  expect(s.days.at(-1)).toBe('2026-12-23')
  // 기간 바로 앞날의 것(하루 넘긴 결정을 세려고 함께 읽는 날)은 사건 수 · 신고 · 오류 · 설치 수에 들어가지 않는다.
  const before = { events: s.events, installs: s.installs.n, reports: s.reports.length, errors: s.errors.groups[0]!.n }
  const dayBefore = ago(7 * 24 * HOUR + HOUR)
  await post([{ t: 'report', kind: 'bug', text: 'from the day before the period', via: 'viewer', at: dayBefore, v: '0.26.9' }, { t: 'error', name: 'TypeError', fp: 'fp000001', at: dayBefore, v: '0.26.9' }, { t: 'error', name: 'RangeError', fp: 'fp000002', at: dayBefore, v: '0.26.9' }], null, JSON.stringify({ iid: IID2, events: [{ t: 'report', kind: 'bug', text: 'from the day before the period', via: 'viewer', at: dayBefore, v: '0.26.9', iid: IID2 }, { t: 'error', name: 'TypeError', fp: 'fp000001', at: dayBefore, v: '0.26.9', iid: IID2 }, { t: 'error', name: 'RangeError', fp: 'fp000002', at: dayBefore, v: '0.26.9', iid: IID2 }] }))
  const after = await summary()
  expect({ events: after.events, installs: after.installs.n, reports: after.reports.length, errors: after.errors.groups[0]!.n }).toEqual(before)
  expect(after.errors.groups.length).toBe(1)
  expect(after.installs.byVersion['0.26.9']).toBeUndefined()
  expect(store.events.some(e => e.fields.text === 'from the day before the period')).toBe(true)
  // 시험으로 넣은 것은 따로 보인다.
  expect((await summary('&test=1')).reports).toMatchObject([{ kind: 'idea', text: 'only a test' }])
  // 아무것도 없을 때도 답한다.
  const empty = summarize([], [], { days: 7, now: NOW })
  expect(empty.prd.stale.value).toBeNull()
  expect(empty.prd.grasp.median_ms).toBeNull()
  expect(empty.pain).toEqual([])
})

test('the dashboard puts what it received in as text only, runs no inline script and loads nothing from outside', async () => {
  const dir = new URL('../metrics/dashboard/', import.meta.url)
  const read = (name: string) => Bun.file(new URL(name, dir)).text()
  for (const page of ['index.html', 'setup.html']) {
    const html = await read(page)
    const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)?.[1] ?? ''
    expect(csp).toContain("default-src 'none'")
    expect(csp).toContain("script-src 'self'")
    expect(csp).not.toContain('unsafe')
    if (page === 'index.html') expect(csp).toContain('connect-src https://coworker-metrics.brillianttiger.io;')
    else expect(csp).not.toContain('connect-src')
    // 스크립트는 모두 따로 둔 파일이고, 글 안에 넣은 스크립트와 이벤트 속성과 style 속성이 없다.
    expect(html.match(/<script(?![^>]*\bsrc="[\w.-]+")[^>]*>/g)).toBeNull()
    expect(html).not.toMatch(/\son\w+=|\sstyle=|<style|javascript:/i)
    expect(html.match(/(?:src|href)="(?:https?:)?\/\//g)).toBeNull()
  }
  for (const script of ['app.js', 'setup.js']) {
    const js = await read(script)
    expect(js).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function|setAttribute\('(?:on|style)/)
  }
  expect(await read('style.css')).not.toMatch(/url\(|@import/)
  // 토큰이 든 파일은 저장소에 없다.
  expect(await Bun.file(new URL('config.js', dir)).exists() && process.env.CI === 'true').toBe(false)
  expect(await read('config.example.js')).toContain("token: ''")
})

// CI 는 PostgreSQL 을 띄우고 METRICS_TEST_DB 를 준다. 저장소에 있는 스키마 파일을 그대로 넣고, 쓰기 · 읽기 역할을 나눠 본다.
const DB = process.env.METRICS_TEST_DB
// 그 CI 잡에서는 이 시험이 건너뛰어지면 안 된다.
test.skipIf(!process.env.METRICS_TEST_DB_REQUIRED)('the PostgreSQL job has a database to test with', () => expect(DB).toBeTruthy())
test.skipIf(!DB)('with PostgreSQL: the schema file, the two roles, the same numbers', async () => {
  const { SQL } = await import('bun')
  const admin = new SQL({ url: DB!, max: 1 })
  await admin.unsafe('drop schema if exists coworker_metrics cascade')
  for (const file of ['001_init.sql', '002_anonymous.sql', '001_init.sql', '002_anonymous.sql']) await admin.unsafe(await Bun.file(new URL(`../metrics/migrations/${file}`, import.meta.url)).text())
  await admin.unsafe(`
    do $$ begin
      if not exists (select from pg_roles where rolname = 'cm_test_writer') then create role cm_test_writer login password 'writer-pw'; end if;
      if not exists (select from pg_roles where rolname = 'cm_test_reader') then create role cm_test_reader login password 'reader-pw'; end if;
    end $$;`)
  await admin.unsafe((await Bun.file(new URL('../metrics/migrations/grants.sql', import.meta.url)).text()).replaceAll(':writer', 'cm_test_writer').replaceAll(':reader', 'cm_test_reader'))
  for (const [name, kind, token] of [['one', 'write', WRITE], ['two', 'write', WRITE2], ['board', 'read', READ]] as const) await admin`insert into coworker_metrics.tokens (name, kind, hash) values (${name}, ${kind}, ${sha(token)})`
  const as = (user: string, pw: string) => {
    const u = new URL(DB!)
    u.username = user
    u.password = pw
    return u.href
  }
  const store = new PgStore(as('cm_test_writer', 'writer-pw'), as('cm_test_reader', 'reader-pw'), false)
  try {
    const { post, summary } = client(store)
    expect(await (await post(SCENARIO_ONE)).json()).toMatchObject({ accepted: SCENARIO_ONE.length, duplicate: false })
    expect(await (await post(SCENARIO_ONE)).json()).toMatchObject({ accepted: 0, duplicate: true })
    await post(SCENARIO_TWO, WRITE2)
    expectScenario(await summary())
    expect((await admin`select count(*)::int as n from coworker_metrics.events`)[0].n).toBe(SCENARIO_ONE.length + SCENARIO_TWO.length)
    // 익명: 토큰 없이, 설치 id 로. 같은 묶음은 한 번만.
    const anon = [{ t: 'listen', what: 'hint', at: ago(1000), iid: IID, v: '0.27.0', test: true }, { t: 'report', kind: 'idea', text: 'from nobody', via: 'viewer', at: ago(900), iid: IID, test: true }]
    expect(await (await post(anon, null)).json()).toEqual({ accepted: 2, dropped: 0, duplicate: false })
    expect(await (await post(anon, null)).json()).toMatchObject({ accepted: 0, duplicate: true })
    expect([...(await admin`select token_id, iid, type from coworker_metrics.events where iid is not null order by id`)].map(r => ({ ...r }))).toEqual([{ token_id: null, iid: IID, type: 'listen' }, { token_id: null, iid: IID, type: 'report' }])
    const t = await summary('&test=1')
    expect(t.people).toEqual(['one', '익명-instal'])
    expect(t.installs).toMatchObject({ anonymous: 1 })
    expect((await summary('&test=1&who=anon')).reports).toMatchObject([{ who: '익명-instal', text: 'from nobody' }])
    expect([...(await admin`select kind, body, test from coworker_metrics.reports order by id`)].map(r => ({ ...r }))).toEqual([{ kind: 'bug', body: '<script>alert(1)</script> 창이 닫힌다', test: false }, { kind: 'idea', body: 'only a test', test: true }, { kind: 'idea', body: 'from nobody', test: true }])
    expect([...(await admin`select fp, count::int as count, first_v, last_v from coworker_metrics.errors where not test`)].map(r => ({ ...r }))).toEqual([{ fp: 'fp000001', count: 6, first_v: '0.27.0', last_v: '0.27.1' }])
    // 읽기 역할은 쓰지 못하고, 쓰기 역할은 토큰을 만들거나 고치지 못하고 사건을 지우지 못한다.
    const reader = new SQL({ url: as('cm_test_reader', 'reader-pw'), max: 1 })
    const writer = new SQL({ url: as('cm_test_writer', 'writer-pw'), max: 1 })
    const refused = (q: Promise<unknown>) => q.then(() => 'allowed', (e: unknown) => String(e))
    expect(await refused(reader`insert into coworker_metrics.batches (who, hash) values ('t:1', 'x')`)).toContain('permission denied')
    expect(await refused(reader`delete from coworker_metrics.events`)).toContain('permission denied')
    expect(await refused(writer`insert into coworker_metrics.tokens (name, kind, hash) values ('x', 'write', 'y')`)).toContain('permission denied')
    expect(await refused(writer`delete from coworker_metrics.events`)).toContain('permission denied')
    expect(await refused(writer`create table public.cm_nope (x int)`)).toContain('permission denied')
    await Promise.all([reader.close(), writer.close()])
  } finally {
    await store.close()
    await admin.unsafe('drop schema if exists coworker_metrics cascade')
    await admin.close()
  }
})
