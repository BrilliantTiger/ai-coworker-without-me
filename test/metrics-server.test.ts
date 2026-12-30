import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { ANON, createCollector, ROWS_MAX } from '../metrics/server'
import { MemoryStore, PgStore, type RawRow, type Store } from '../metrics/store'
import { summarize, type Summary } from '../metrics/summary'
import { versionsSeen } from '../metrics/installs'
import { FEATURES, TIERS } from '../metrics/features'
import { VIEWER_FEATURES } from '../src/metrics-schema'

// 수집 서버(metrics/server.ts). 모든 설치에서 똑같이, 토큰 없이 설치 id 로 받는지(예전 판이 토큰을 달고 와도 똑같이), 한도로 막는지,
// 목록에 없는 종류와 칸을 버리는지, 같은 묶음을 두 번 넣지 않는지, 집계가 정의대로 나오는지, 원본 행을 조건대로 쪽으로 나눠 주는지를 본다.
// METRICS_TEST_DB 가 있으면(CI) 진짜 PostgreSQL 로도 같은 것을 본다.

// 0.27.0 이 사람마다 달고 보내던 쓰기 토큰. 이제 서버는 읽지 않는다.
const OLD_WRITE = 'write-token-0123456789abcdef'
const READ = 'read-token-0123456789abcdef'
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const ORIGIN = 'https://coworker-dash.brillianttiger.io'
const HOUR = 60 * 60_000
const NOW = Date.parse('2026-12-23T03:00:00.000Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()

function memory() {
  const store = new MemoryStore()
  store.tokens.set(sha(OLD_WRITE), { id: 1, name: 'one', kind: 'write' })
  store.tokens.set(sha(READ), { id: 3, name: 'board', kind: 'read' })
  return store
}
const IID = 'install-id-00001'
const IID2 = 'install-id-00002'
type PostOptions = { token?: string; raw?: string; ip?: string }
function client(store: Store, logs: string[] = [], anon: Partial<typeof ANON> = {}, clock = { now: NOW }) {
  const handle = createCollector(store, { log: l => void logs.push(l), now: () => clock.now, anon })
  // iid: 사건에 설치 id 가 없으면 이것을 적어 보낸다(null 이면 적지 않는다).
  const post = (events: unknown, iid: string | null = IID, o: PostOptions = {}) => {
    const stamped = Array.isArray(events) && iid ? events.map(e => (e && typeof e === 'object' && !('iid' in e) ? { ...e, iid } : e)) : events
    return handle(new Request('http://x/v1/events', { method: 'POST', headers: { ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...(o.ip ? { 'x-forwarded-for': o.ip } : {}) }, body: o.raw ?? JSON.stringify({ events: stamped }) }))
  }
  const get = (path: string, token: string | null = READ, origin?: string) => handle(new Request(`http://x${path}`, { headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(origin ? { origin } : {}) } }))
  const rows = async (q = '') => (await (await get(`/v1/rows?days=7${q}`)).json()) as { rows: RawRow[]; next: number | null; last: number }
  return { handle, post, get, rows, summary: async (q = '') => (await (await get(`/v1/summary?days=7${q}`)).json()) as Summary }
}

test('writing needs no token and a token changes nothing; reading needs the read token, and nothing else is served', async () => {
  const store = memory()
  const logs: string[] = []
  const { handle, post, get } = client(store, logs)
  const one = (i: number) => [{ t: 'listen', what: 'hint', at: ago(1000 + i), v: '0.27.0' }]
  // 토큰이 없어도, 예전 판의 쓰기 토큰을 달아도, 틀린 토큰이나 읽기 토큰을 달아도 똑같이 받는다. 이름은 어디에도 남지 않는다.
  expect(await (await post(one(1))).json()).toEqual({ accepted: 1, dropped: 0, duplicate: false })
  for (const [i, token] of [OLD_WRITE, 'wrong-token-0123456789abcdef', 'short', READ].entries()) expect(await (await post(one(10 + i), IID, { token })).json()).toEqual({ accepted: 1, dropped: 0, duplicate: false })
  expect(store.events.map(e => e.who)).toEqual([IID, IID, IID, IID, IID])
  expect(JSON.stringify(store.events) + logs.join('\n')).not.toMatch(/"one"|write-token| one /)
  expect(logs[0]).toBe('POST /v1/events 200 accepted=1 dropped=0')
  // 읽는 길은 읽기 토큰만 연다.
  for (const path of ['/v1/summary', '/v1/changes?since=-1', '/v1/rows']) {
    expect((await get(path, null)).status).toBe(401)
    expect((await get(path, 'wrong-token-0123456789abcdef')).status).toBe(401)
    expect((await get(path, OLD_WRITE)).status).toBe(403)
  }
  // 주소에 실은 토큰은 받지 않는다.
  expect((await handle(new Request(`http://x/v1/summary?token=${READ}`))).status).toBe(401)
  expect((await handle(new Request('http://x/v1/events', { headers: { authorization: `Bearer ${READ}` } }))).status).toBe(404)
  expect((await handle(new Request('http://x/v1/tokens', { headers: { authorization: `Bearer ${READ}` } }))).status).toBe(404)
  expect((await handle(new Request('http://x/health'))).status).toBe(200)
})

test('every write is taken under its install id with the same limits, and the address it came from is kept nowhere', async () => {
  const store = memory()
  const logs: string[] = []
  const clock = { now: NOW }
  const { post, summary } = client(store, logs, { ipPerMin: 5, iidPerMin: 3, iidPerDay: 7, allPerDay: 10, maxRows: 13 }, clock)
  const ev = (i: number, iid: string | null = IID) => ({ t: 'listen', what: 'hint', at: ago(1000 + i), ...(iid ? { iid } : {}), v: '0.27.0' })
  const IP = '203.0.113.77'
  const from = (ip: string, token?: string) => ({ ip, ...(token ? { token } : {}) })
  // 설치 id 가 없으면 받지 않는다. 다른 설치 id 가 섞인 사건은 버린다.
  expect((await post([ev(0, null)], null, from(IP))).status).toBe(400)
  expect(await (await post([ev(1), ev(2, IID2), ev(3, 'bad id!')], null, from(IP))).json()).toEqual({ accepted: 1, dropped: 2, duplicate: false })
  expect(store.events[0]).toMatchObject({ who: IID, iid: IID })
  // 같은 묶음을 다시 보내면 두 번 넣지 않는다.
  expect(await (await post([ev(1), ev(2, IID2), ev(3, 'bad id!')], null, from(IP))).json()).toMatchObject({ accepted: 0, duplicate: true })
  // 본문과 사건 수의 상한.
  expect((await post(Array.from({ length: ANON.events + 1 }, (_, i) => ev(i)), null, from(IP))).status).toBe(413)
  expect((await post(undefined, null, { ip: IP, raw: JSON.stringify({ events: [ev(1)], pad: 'x'.repeat(ANON.body) }) })).status).toBe(413)
  // 설치 id 하나가 1분에 보낼 수 있는 요청 수(3: 위에서 둘을 썼다). 토큰을 달아도 같은 한도다.
  expect((await post([ev(10)], null, from(IP))).status).toBe(200)
  expect(await (await post([ev(11)], null, from(IP, OLD_WRITE))).json()).toEqual({ error: 'too many requests' })
  // IP 하나가 1분에 보낼 수 있는 요청 수(5): 설치 id 를 바꿔도 막힌다.
  expect((await post([ev(12, IID2)], null, from(IP))).status).toBe(200)
  expect((await post([ev(13, 'install-id-00003')], null, from(IP))).status).toBe(429)
  expect((await post([ev(13, 'install-id-00003')], null, from('203.0.113.78'))).status).toBe(200)
  // 분이 바뀌면 다시 받는다. 설치 id 하나의 하루 한도(7: 다시 보낸 묶음도 센다).
  clock.now += 61_000
  expect((await post([ev(20), ev(21), ev(22), ev(23)], null, from(IP))).status).toBe(200)
  expect(await (await post([ev(24)], null, from(IP))).json()).toEqual({ error: 'daily limit reached' })
  // 전체의 하루 한도(10): 다른 설치도 막힌다.
  clock.now += 61_000
  expect((await post([ev(30, IID2)], null, from('203.0.113.79'))).status).toBe(200)
  expect((await post([ev(31, IID2)], null, from('203.0.113.79', OLD_WRITE))).status).toBe(429)
  // 쌓인 사건이 상한에 닿으면 더 받지 않는다(날이 바뀌어도).
  clock.now += 86_400_000
  expect((await post([ev(50), ev(51), ev(52), ev(53)], null, from(IP))).status).toBe(200)
  clock.now += 6 * 60_000
  expect(await (await post([ev(60)], null, from(IP))).json()).toEqual({ error: 'storage is full' })
  // 주소는 어디에도 남지 않는다: 기록에도, 저장한 것에도.
  expect(logs.join('\n') + JSON.stringify(store.events)).not.toContain('203.0.113')
  expect(logs[0]).toBe('POST /v1/events 200 accepted=1 dropped=2')
  // 설치 수와 판별 분포가 나온다. 사람을 가리는 칸은 없다.
  clock.now = NOW
  const all = await summary()
  expect(all.installs).toMatchObject({ n: 3, byVersion: { '0.27.0': 3 }, total: 3, used: 3, new: 3, upgraded: { installs: 0, n: 0 } })
  expect(Object.keys(all)).not.toContain('people')
  expect(Object.keys(all)).not.toContain('named')
  // 예전의 who= 는 아무것도 가르지 않는다.
  expect((await summary('&who=named')).events).toBe(all.events)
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
    { t: 'msg', dir: 'out', kind: 'question', at: ago(1000), v: '0.27.0', iid: IID },
    // 긴 글은 정한 길이에서 자른다.
    { t: 'report', kind: 'bug', text: 'x'.repeat(2000), at: new Date(NOW).toISOString(), iid: IID },
    { t: 'listen', what: 'cut', at: new Date(NOW).toISOString(), iid: IID },
  ])
  expect((await post(undefined, null, { raw: 'not json' })).status).toBe(400)
  expect((await post({ t: 'listen' })).status).toBe(400)
  expect((await post(Array.from({ length: ANON.events + 1 }, () => ({ t: 'listen', what: 'hint' })))).status).toBe(413)
  // 크기는 바이트로 잰다: 글자 수로는 한도 안이어도 한글(3바이트)이면 넘는다. 토큰을 달아도 한도가 늘지 않는다.
  expect((await post(undefined, null, { raw: JSON.stringify({ events: [], pad: '가'.repeat(Math.ceil(ANON.body / 3) + 10) }) })).status).toBe(413)
  expect((await post(undefined, null, { token: OLD_WRITE, raw: JSON.stringify({ events: [], pad: 'x'.repeat(ANON.body) }) })).status).toBe(413)
  expect((await post(undefined, null, { raw: JSON.stringify({ events: [], pad: '가'.repeat(100) }) })).status).not.toBe(413)
  // 기록에는 토큰도 본문도 없다.
  expect(logs.join('\n')).not.toMatch(/SECRET-BODY|write-token|Users/)
  expect(logs[0]).toBe('POST /v1/events 200 accepted=3 dropped=2')
})

test('the same batch sent again is not stored twice, and one install cannot flood', async () => {
  const store = memory()
  const { post } = client(store)
  const batch = [{ t: 'listen', what: 'hint', at: ago(1000) }]
  expect(await (await post(batch)).json()).toMatchObject({ accepted: 1 })
  expect(await (await post(batch)).json()).toEqual({ accepted: 0, dropped: 0, duplicate: true })
  // 토큰을 달아 다시 보내도 같은 설치의 같은 묶음이다.
  expect(await (await post(batch, IID, { token: OLD_WRITE })).json()).toEqual({ accepted: 0, dropped: 0, duplicate: true })
  // 다른 설치가 보낸 같은 글은 그 설치 것이다.
  expect(await (await post(batch, IID2)).json()).toMatchObject({ accepted: 1 })
  expect(store.events.length).toBe(2)
  let status = 200
  for (let i = 0; i < 200 && status === 200; i++) status = (await post([{ t: 'listen', what: 'hint', at: ago(i + 5000) }])).status
  expect(status).toBe(429)
  expect(store.events.length).toBeLessThan(ANON.iidPerMin + 2)
})

test('only the dashboard origin may read from a browser, and no origin may write from one', async () => {
  const { handle, get, post } = client(memory())
  for (const path of ['/v1/summary', '/v1/rows']) {
    const ok = await get(path, READ, ORIGIN)
    expect(ok.headers.get('access-control-allow-origin')).toBe(ORIGIN)
    expect((await get(path, READ, 'https://evil.example.com')).headers.get('access-control-allow-origin')).toBeNull()
    const pre = await handle(new Request(`http://x${path}`, { method: 'OPTIONS', headers: { origin: ORIGIN, 'access-control-request-headers': 'authorization' } }))
    expect([pre.status, pre.headers.get('access-control-allow-origin'), pre.headers.get('access-control-allow-headers')]).toEqual([204, ORIGIN, 'authorization'])
    expect((await handle(new Request(`http://x${path}`, { method: 'OPTIONS', headers: { origin: 'https://evil.example.com' } }))).headers.get('access-control-allow-origin')).toBeNull()
  }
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
  { t: 'viewer', what: 'use', feature: 'reply', n: 3, at: ago(2 * HOUR) },
  { t: 'viewer', what: 'use', feature: 'reply', n: 1, at: ago(1 * HOUR) },
  { t: 'viewer', what: 'use', feature: 'motion', n: 1, at: ago(1 * HOUR) },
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
  { t: 'report', kind: 'idea', text: 'only a test', via: 'viewer', at: ago(1 * HOUR), test: true },
]
const SCENARIO_TWO = [task('task0001', 26 * HOUR, { sid: 'sess0002' }), answered('task0001', 25 * HOUR, { sid: 'sess0002', opened_source: true }), { t: 'error', name: 'TypeError', fp: 'fp000001', at: ago(1 * HOUR), v: '0.27.1' }]

function expectScenario(s: Summary) {
  expect(s.installs.n).toBe(2)
  // ① 첫 설치: 0001(넘김) 0002(넘김) 0003(제때) / 둘째 설치: 0001(제때) → 2/4
  expect(s.prd.stale).toMatchObject({ num: 2, den: 4, value: 0.5, target: 0.1, byInstall: { [IID]: { num: 2, den: 3 }, [IID2]: { num: 0, den: 1 } } })
  // ② 12초, 20초, 40초의 가운데
  expect(s.prd.grasp).toMatchObject({ median_ms: 20_000, n: 3, target_ms: 30_000 })
  expect(s.prd.grasp.within).toBeCloseTo(2 / 3)
  // ③ 답한 것 3개(첫 설치 0002, 0003, 둘째 설치 0001) 가운데 원문을 본 것 2개
  expect(s.prd.opened).toMatchObject({ num: 2, den: 3, target: 0.3 })
  expect(s.prd.edited).toEqual({ available: false })
  // ⑤ 첫 설치: 5개 ÷ 사건이 있던 날 수, 둘째 설치: 1개 ÷ 날 수
  expect(s.prd.perDay.n).toBe(6)
  expect(s.prd.perDay.byInstall[IID2]).toBe(1 / 2)
  // 문제 5: 사람이 정한 것 1, AI가 스스로 답한 것 2
  expect(s.prd.decided).toMatchObject({ human: 1, ai: 2 })
  expect(s.usage.totals).toMatchObject({ questions: 1, answers: 4, received: 1 })
  expect(s.records).toEqual({ tasks: 6, assignee: 6, owner: 6, visibility: 6, source: 6 })
  const pain = Object.fromEntries(s.pain.map(p => [p.key, p.n]))
  expect(pain).toEqual({ 'task.dismissed': 1, 'task.reminded': 1, 'task.declined': 1, 'link.down': 1, 'tool.error': 1 })
  expect(s.pain.every(p => p.installs === 1)).toBe(true)
  expect(s.errors.groups).toMatchObject([{ fp: 'fp000001', name: 'TypeError', where: 'tool.reply', msg: 'x is not a function', n: 6, installs: 2, versions: ['0.27.0', '0.27.1'], isNew: true, total: 6 }])
  expect(s.errors.byVersion).toEqual({ '0.27.0': 4, '0.27.1': 2 })
  expect(s.reports).toMatchObject([{ iid: IID, kind: 'bug', text: '<script>alert(1)</script> 창이 닫힌다', screen: 'decision' }])
  // 기능별 사용: 목록의 29줄이 모두 있고, 쓰이지 않은 것은 0 이다.
  expect(s.features.map(f => f.id)).toEqual([...VIEWER_FEATURES])
  expect(s.features.find(f => f.id === 'reply')).toMatchObject({ n: 4, installs: 1, place: '글 쓰는 곳', tier: '꼭 필요' })
  expect(s.features.find(f => f.id === 'motion')).toMatchObject({ n: 1, installs: 1 })
  expect(s.features.filter(f => f.n === 0).length).toBe(27)
  expect(s.features.every(f => f.place && f.label && TIERS.includes(f.tier))).toBe(true)
  expect(JSON.stringify(s)).not.toMatch(/"who"|"named"|"people"/)
}

// 원본 행: 저장된 칸 그대로, 새 것부터, 조건대로, 쪽으로 나눠.
async function expectRows(c: ReturnType<typeof client>) {
  const all = await c.rows()
  const total = SCENARIO_ONE.length - 1 + SCENARIO_TWO.length
  expect(all.rows.length).toBe(total)
  expect(all.next).toBeNull()
  expect(all.rows.map(r => r.id)).toEqual([...all.rows.map(r => r.id)].sort((a, b) => b - a))
  // 한 행은 때, 설치 id, 판, 앱 · OS, 종류, 횟수와 그 행의 칸 전부다. 사람 이름 칸은 없다.
  const err = all.rows.find(r => r.type === 'error' && r.n === 4)!
  expect(err).toMatchObject({ iid: IID, v: '0.27.0', type: 'error', n: 4, fields: { t: 'error', name: 'TypeError', where: 'tool.reply', fp: 'fp000001', stack: 'decide (bridge.ts:10)', msg: 'x is not a function' } })
  expect(Object.keys(err).sort()).toEqual(['at', 'fields', 'id', 'iid', 'n', 'type', 'v'])
  // 거르기: 종류, 갈래, 판, 설치 id, 오류 지문, 하루.
  expect((await c.rows('&type=task')).rows.length).toBe(12)
  expect((await c.rows('&type=task&what=created')).rows.length).toBe(6)
  expect((await c.rows('&type=task&what=created&iid=' + IID2)).rows.map(r => r.fields.task)).toEqual(['task0001'])
  expect((await c.rows('&v=0.27.1')).rows.map(r => r.type)).toEqual(['error', 'error'])
  expect((await c.rows('&fp=fp000001')).rows.length).toBe(3)
  expect((await c.rows('&type=report')).rows.map(r => r.fields.text)).toEqual(['<script>alert(1)</script> 창이 닫힌다'])
  expect((await c.rows('&type=report&test=1')).rows.map(r => r.fields.text)).toEqual(['only a test'])
  // 하루는 한국 시간의 날이다: 12-21 (50시간 전 = 12-21 10:00 KST, 49시간 전 = 11:00 KST)
  expect((await c.rows('&day=2026-12-21&type=task')).rows.map(r => r.fields.task).sort()).toEqual(['task0001', 'task0002'])
  expect((await c.rows('&day=2026-12-01')).rows).toEqual([])
  // 틀린 조건 값은 조건으로 쓰지 않는다(SQL 로 가지 않는다).
  expect((await c.rows("&type=task';drop")).rows.length).toBe(total)
  // 쪽 나눔: 한 번에 limit 개, next 를 before 로 주면 그다음 것.
  const first = await c.rows('&limit=10')
  expect(first.rows.length).toBe(10)
  expect(first.next).toBe(first.rows[9]!.id)
  const seen = [...first.rows]
  for (let next = first.next; next; ) {
    const page = await c.rows(`&limit=10&before=${next}`)
    seen.push(...page.rows)
    next = page.next
  }
  expect(seen.map(r => r.id)).toEqual(all.rows.map(r => r.id))
  // 한 번에 주는 수에는 상한이 있다.
  expect((await c.rows('&limit=100000')).rows.length).toBeLessThanOrEqual(ROWS_MAX)
}

test('the summary counts each number the way its definition says, and the raw rows behind it can be read', async () => {
  const store = memory()
  const c = client(store)
  const { post, summary } = c
  expect(await (await post(SCENARIO_ONE)).json()).toMatchObject({ accepted: SCENARIO_ONE.length })
  // 둘째 설치는 예전 판처럼 토큰을 달고 보낸다. 똑같이 들어간다.
  await post(SCENARIO_TWO, IID2, { token: OLD_WRITE })
  const s = await summary()
  expectScenario(s)
  await expectRows(c)
  expect(s.days.length).toBe(7)
  expect(s.days.at(-1)).toBe('2026-12-23')
  // 기간 바로 앞날의 것(하루 넘긴 결정을 세려고 함께 읽는 날)은 사건 수 · 신고 · 오류 · 설치 수에 들어가지 않는다. 원본 행에도 나오지 않는다.
  const before = { events: s.events, installs: s.installs.n, reports: s.reports.length, errors: s.errors.groups[0]!.n }
  const dayBefore = ago(7 * 24 * HOUR + HOUR)
  await post([{ t: 'report', kind: 'bug', text: 'from the day before the period', via: 'viewer', at: dayBefore, v: '0.26.9' }, { t: 'error', name: 'TypeError', fp: 'fp000001', at: dayBefore, v: '0.26.9' }, { t: 'error', name: 'RangeError', fp: 'fp000002', at: dayBefore, v: '0.26.9' }], 'install-id-00003')
  const after = await summary()
  expect({ events: after.events, installs: after.installs.n, reports: after.reports.length, errors: after.errors.groups[0]!.n }).toEqual(before)
  expect(after.errors.groups.length).toBe(1)
  expect(after.installs.byVersion['0.26.9']).toBeUndefined()
  expect(store.events.some(e => e.fields.text === 'from the day before the period')).toBe(true)
  expect((await c.rows('&v=0.26.9')).rows).toEqual([])
  expect((await c.rows('&v=0.26.9&day=2026-12-16')).rows.length).toBe(3)
  // 시험으로 넣은 것은 따로 보인다.
  expect((await summary('&test=1')).reports).toMatchObject([{ kind: 'idea', text: 'only a test' }])
  // 아무것도 없을 때도 답한다.
  const empty = summarize([], [], { days: 7, now: NOW })
  expect(empty.prd.stale.value).toBeNull()
  expect(empty.prd.grasp.median_ms).toBeNull()
  expect(empty.pain).toEqual([])
})

test('the dashboard puts what it received in as text only, runs no inline script, loads nothing from outside, and has no way to tell people apart', async () => {
  const dir = new URL('../metrics/dashboard/', import.meta.url)
  const read = (name: string) => Bun.file(new URL(name, dir)).text()
  const html = await read('index.html')
  const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)?.[1] ?? ''
  expect(csp).toContain("default-src 'none'")
  expect(csp).toContain("script-src 'self'")
  expect(csp).not.toContain('unsafe')
  // 화면은 자기 출처만 부른다: 수집 서버는 대시보드 서버(metrics/dashboard/serve.ts)가 대신 부르고, 읽기 토큰은 그 서버 안에만 있다.
  expect(csp).toContain("connect-src 'self';")
  // 스크립트는 모두 따로 둔 파일이고, 글 안에 넣은 스크립트와 이벤트 속성과 style 속성이 없다.
  expect(html.match(/<script(?![^>]*\bsrc="[\w.-]+")[^>]*>/g)).toBeNull()
  expect(html).not.toMatch(/\son\w+=|\sstyle=|<style|javascript:/i)
  expect(html.match(/(?:src|href)="(?:https?:)?\/\//g)).toBeNull()
  const js = await read('app.js')
  expect(js).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function|setAttribute\('(?:on|style)/)
  expect(await read('style.css')).not.toMatch(/url\(|@import/)
  // 「이름으로 보이게 하기」 쪽과 사람을 가르는 고르기는 없다. 원본 데이터 표와 내려받기가 있다.
  for (const gone of ['setup.html', 'setup.js', 'people.example.js']) expect(await Bun.file(new URL(gone, dir)).exists()).toBe(false)
  expect(html + js).not.toMatch(/setup\.html|people\.js|id="who"|who=|이름 붙은|이름으로 보이게|report_problem/)
  for (const id of ['raw', 'rtype', 'rwhat', 'rv', 'riid', 'rday', 'rbody', 'rmore', 'rcsv', 'rjson']) expect(html).toContain(`id="${id}"`)
  expect(js).toContain('/v1/rows')
  // 토큰이 든 파일은 저장소에 없다.
  expect(await Bun.file(new URL('config.js', dir)).exists() && process.env.CI === 'true').toBe(false)
  expect(await read('config.example.js')).not.toMatch(/token/i)
  expect(js).not.toMatch(/Bearer|cfg\.token/)
})

// CI 는 PostgreSQL 을 띄우고 METRICS_TEST_DB 를 준다. 저장소에 있는 스키마 파일을 그대로 넣고, 쓰기 · 읽기 역할을 나눠 본다.
const DB = process.env.METRICS_TEST_DB
// 그 CI 잡에서는 이 시험이 건너뛰어지면 안 된다.
test.skipIf(!process.env.METRICS_TEST_DB_REQUIRED)('the PostgreSQL job has a database to test with', () => expect(DB).toBeTruthy())
test.skipIf(!DB)('with PostgreSQL: the schema files, the two roles, the same numbers and rows, and names taken off what 0.27.0 stored', async () => {
  const { SQL } = await import('bun')
  const admin = new SQL({ url: DB!, max: 1 })
  await admin.unsafe('drop schema if exists coworker_metrics cascade')
  const run = async (file: string) => void (await admin.unsafe(await Bun.file(new URL(`../metrics/migrations/${file}`, import.meta.url)).text()))
  for (const file of ['001_init.sql', '002_anonymous.sql', '001_init.sql', '002_anonymous.sql']) await run(file)
  await admin.unsafe(`
    do $$ begin
      if not exists (select from pg_roles where rolname = 'cm_test_writer') then create role cm_test_writer login password 'writer-pw'; end if;
      if not exists (select from pg_roles where rolname = 'cm_test_reader') then create role cm_test_reader login password 'reader-pw'; end if;
    end $$;`)
  await admin.unsafe((await Bun.file(new URL('../metrics/migrations/grants.sql', import.meta.url)).text()).replaceAll(':writer', 'cm_test_writer').replaceAll(':reader', 'cm_test_reader'))
  for (const [name, kind, token] of [['one', 'write', OLD_WRITE], ['board', 'read', READ]] as const) await admin`insert into coworker_metrics.tokens (name, kind, hash) values (${name}, ${kind}, ${sha(token)})`
  // 0.27.0 의 서버가 이름(토큰)으로 넣어 둔 행. 003 이 이름을 지운다.
  await admin.unsafe(`
    insert into coworker_metrics.events (at, token_id, iid, type, v, test, fields) values (now(), 1, 'install-id-old01', 'listen', '0.27.0', true, '{"t":"listen","what":"hint","iid":"install-id-old01","v":"0.27.0","test":true}');
    insert into coworker_metrics.reports (event_id, at, token_id, kind, body, test) select id, at, 1, 'idea', 'stored under a name', true from coworker_metrics.events;
    insert into coworker_metrics.batches (who, hash) values ('t:1', 'old-batch'), ('i:install-id-old01', 'kept-batch');`)
  for (const file of ['003_common.sql', '003_common.sql', '006_who.sql', '006_who.sql']) await run(file)
  expect([...(await admin`select name, kind, revoked_at is null as live from coworker_metrics.tokens order by id`)].map(r => ({ ...r }))).toEqual([{ name: 'one', kind: 'write', live: false }, { name: 'board', kind: 'read', live: true }])
  expect((await admin`select count(*)::int as n from coworker_metrics.events where token_id is not null`)[0].n).toBe(0)
  expect((await admin`select count(*)::int as n from coworker_metrics.reports where token_id is not null`)[0].n).toBe(0)
  expect([...(await admin`select who from coworker_metrics.batches`)].map(r => r.who)).toEqual(['i:install-id-old01'])
  await admin.unsafe('delete from coworker_metrics.events; delete from coworker_metrics.batches')
  const as = (user: string, pw: string) => {
    const u = new URL(DB!)
    u.username = user
    u.password = pw
    return u.href
  }
  const store = new PgStore(as('cm_test_writer', 'writer-pw'), as('cm_test_reader', 'reader-pw'), false)
  try {
    const c = client(store)
    const { post, summary } = c
    expect(await (await post(SCENARIO_ONE)).json()).toMatchObject({ accepted: SCENARIO_ONE.length, duplicate: false })
    expect(await (await post(SCENARIO_ONE)).json()).toMatchObject({ accepted: 0, duplicate: true })
    // 거둔 토큰을 달고 와도 똑같이 받는다.
    expect(await (await post(SCENARIO_TWO, IID2, { token: OLD_WRITE })).json()).toMatchObject({ accepted: SCENARIO_TWO.length, duplicate: false })
    expectScenario(await summary())
    await expectRows(c)
    expect((await admin`select count(*)::int as n from coworker_metrics.events`)[0].n).toBe(SCENARIO_ONE.length + SCENARIO_TWO.length)
    expect((await admin`select count(*)::int as n from coworker_metrics.events where token_id is not null or iid is null`)[0].n).toBe(0)
    expect([...(await admin`select kind, body, test, token_id from coworker_metrics.reports order by id`)].map(r => ({ ...r }))).toEqual([{ kind: 'bug', body: '<script>alert(1)</script> 창이 닫힌다', test: false, token_id: null }, { kind: 'idea', body: 'only a test', test: true, token_id: null }])
    expect([...(await admin`select fp, count::int as count, first_v, last_v from coworker_metrics.errors where not test`)].map(r => ({ ...r }))).toEqual([{ fp: 'fp000001', count: 6, first_v: '0.27.0', last_v: '0.27.1' }])
    // 읽기 역할은 쓰지 못하고, 쓰기 역할은 토큰을 만들거나 고치지 못하고 사건을 지우지 못한다.
    const reader = new SQL({ url: as('cm_test_reader', 'reader-pw'), max: 1 })
    const writer = new SQL({ url: as('cm_test_writer', 'writer-pw'), max: 1 })
    const refused = (q: Promise<unknown>) => q.then(() => 'allowed', (e: unknown) => String(e))
    expect(await refused(reader`insert into coworker_metrics.batches (who, hash) values ('i:x', 'x')`)).toContain('permission denied')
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

{
  // ── 요약의 「설치」 묶음(metrics/installs.ts) ── 수집 서버를 거쳐: 저장소가 전체 기간의 「설치 × 판」을 주고, 시험 표시가 붙은 사건은 따로 센다.
  const at = (day: string, hour = 3) => `2026-12-${day}T${String(hour).padStart(2, '0')}:00:00.000Z`
  const A = 'install-id-0000a', B = 'install-id-0000b', C = 'install-id-0000c', D = 'install-id-0000d'
  const NOW = Date.parse('2026-12-30T03:00:00.000Z') // 한국 12-30 12:00
  const ev = (iid: string, when: string, v: string, more: Record<string, unknown> = {}) => ({ t: 'session', what: 'started', at: when, iid, sid: 's1', v, app: 'Claude Code', os: 'darwin', ...more })
  const BATCHES = [
    [ev(A, at('20'), '0.27.0'), ev(A, at('25'), '0.28.0'), ev(A, at('26'), '0.27.0'), ev(A, at('27'), '0.27.0'), ev(A, at('29'), '0.30.0'), { t: 'update', what: 'installed', at: at('29', 4), iid: A, sid: 's1', v: '0.30.0' }],
    [ev(B, at('26'), '0.9.0'), ev(B, at('27', 2), '0.10.0'), ev(B, at('28', 1), '0.9.5')],
    [ev(D, at('15'), '0.30.0')],
  ]
  // 시험으로 넣은 것: 다른 설치 하나가 판을 올렸다.
  const TEST_BATCH = [ev(C, at('27'), '0.29.0', { test: true }), ev(C, at('28'), '0.30.0', { test: true })]
  async function through(store: Store) {
    const handle = createCollector(store, { log: () => {}, now: () => NOW })
    const post = async (events: unknown[]) => expect(await (await handle(new Request('http://x/v1/events', { method: 'POST', body: JSON.stringify({ events }) }))).json()).toMatchObject({ accepted: events.length })
    const summary = async (q: string) => ((await (await handle(new Request(`http://x/v1/summary?${q}`, { headers: { authorization: `Bearer ${READ}` } }))).json()) as Summary).installs
    for (const b of BATCHES) await post(b)
    return { post, summary }
  }
  const EXPECTED = {
    total: 3, used: 2, new: 1, upgraded: { installs: 2, n: 3 }, downgraded: { installs: 1, n: 1 }, unknown: { installs: 0, events: 0, versions: [] }, no_iid: 0, latest: '0.30.0', behind: { installs: 1, recent: 1 }, lingering: 1,
    update_events: { installed: { n: 1, installs: 1 }, rejected: { n: 0, installs: 0 }, install_failed: { n: 0, installs: 0 } },
  }
  const sorted = <T extends { who: string; v: string }>(xs: T[]) => [...xs].sort((a, b) => (a.who + a.v < b.who + b.v ? -1 : 1))

  test('through the collector: the summary reads every version each install ever sent, and test events are counted apart', async () => {
    const store = new MemoryStore()
    store.tokens.set(sha(READ), { id: 1, name: 'board', kind: 'read' })
    const { post, summary } = await through(store)
    expect(await summary('days=7')).toMatchObject(EXPECTED)
    // 기간이 하루여도 기간 앞의 판 이력을 본다: 12-29 의 A 는 신규가 아니고 0.28.0 에서 올라온 것이다.
    const day = await summary('from=2026-12-29&to=2026-12-29')
    expect(day).toMatchObject({ total: 3, used: 1, new: 0, upgraded: { installs: 1, n: 1 } })
    expect(day.paths.map(p => [p.from, p.to, p.n, p.total])).toEqual([['0.28.0', '0.30.0', 1, 1], ['0.27.0', '0.28.0', 0, 1], ['0.9.0', '0.10.0', 0, 1]])
    await post(TEST_BATCH)
    expect(await summary('days=7')).toMatchObject(EXPECTED)
    expect(await summary('days=7&test=1')).toMatchObject({ total: 1, used: 1, new: 1, upgraded: { installs: 1, n: 1 }, latest: '0.30.0' })
    expect(sorted(await store.versions(true))).toEqual([{ who: C, v: '0.29.0', first: at('27'), last: at('27'), n: 1 }, { who: C, v: '0.30.0', first: at('28'), last: at('28'), n: 1 }])
    expect(sorted(await store.versions(false))).toEqual(sorted(versionsSeen(store.events.filter(e => !e.test))))
  })

  // 분석 화면의 예시 조회 둘. 현황 화면과 같은 숫자가 나와야 한다.
  const example = (name: string) => {
    const line = readFileSync(new URL('../metrics/dashboard/analysis.js', import.meta.url), 'utf8').split('\n').find(l => l.trim().startsWith(`[${JSON.stringify(name)},`))
    if (!line) throw new Error(`no example named ${name}`)
    return (JSON.parse(line.trim().replace(/,$/, '')) as [string, string])[1]
  }
  test('the analysis screen has the two examples', () => {
    expect(example('신규 설치와 업데이트: 날마다')).toContain('신규_설치')
    expect(example('판 올림 경로: 어느 판에서 어느 판으로')).toContain('경로')
  })

  test.skipIf(!DB)('with PostgreSQL: the same install numbers as in memory, and the two analysis examples agree with them', async () => {
    const { SQL } = await import('bun')
    const admin = new SQL({ url: DB!, max: 1 })
    const file = async (name: string) => await Bun.file(new URL(`../metrics/migrations/${name}`, import.meta.url)).text()
    await admin.unsafe('drop schema if exists coworker_metrics cascade')
    for (const name of ['001_init.sql', '002_anonymous.sql', '003_common.sql', '006_who.sql']) await admin.unsafe(await file(name))
    await admin.unsafe(`
      do $$ begin
        if not exists (select from pg_roles where rolname = 'cm_test_writer') then create role cm_test_writer login password 'writer-pw'; end if;
        if not exists (select from pg_roles where rolname = 'cm_test_reader') then create role cm_test_reader login password 'reader-pw'; end if;
      end $$;`)
    await admin.unsafe((await file('grants.sql')).replaceAll(':writer', 'cm_test_writer').replaceAll(':reader', 'cm_test_reader'))
    await admin`insert into coworker_metrics.tokens (name, kind, hash) values ('board', 'read', ${sha(READ)})`
    const as = (user: string, pw: string) => {
      const u = new URL(DB!)
      u.username = user
      u.password = pw
      return u.href
    }
    const store = new PgStore(as('cm_test_writer', 'writer-pw'), as('cm_test_reader', 'reader-pw'), false)
    try {
      const memory = new MemoryStore()
      memory.tokens.set(sha(READ), { id: 1, name: 'board', kind: 'read' })
      const mem = await through(memory)
      const { post, summary } = await through(store)
      expect(sorted(await store.versions(false))).toEqual(sorted(await memory.versions(false)))
      for (const q of ['days=7', 'from=2026-12-29&to=2026-12-29', 'all=1']) expect([q, await summary(q)]).toEqual([q, await mem.summary(q)])
      expect(await summary('days=7')).toMatchObject(EXPECTED)
      // 분석 화면의 예시를 같은 자료에 돌린다(분석 역할은 표 이름을 스키마 없이 쓰고, 날은 한국 시간이다).
      await admin.unsafe("set search_path to coworker_metrics, public; set timezone to 'Asia/Seoul'")
      const daily = [...(await admin.unsafe(example('신규 설치와 업데이트: 날마다')))].map(r => [new Date(Date.parse(String(r['날'])) + 9 * 3600_000).toISOString().slice(0, 10), Number(r['쓴_설치']), Number(r['신규_설치']), Number(r['업데이트한_설치']), Number(r['업데이트_횟수'])])
      const all = await summary('all=1')
      expect(daily).toEqual(Object.entries(all.daily).filter(([, x]) => x.used).map(([day, x]) => [day, x.used, x.new, x.upgraded, x.upgrades]))
      const paths = [...(await admin.unsafe(example('판 올림 경로: 어느 판에서 어느 판으로')))].map(r => [r['경로'], Number(r['설치'])])
      expect(paths).toEqual([['0.9.0 → 0.10.0', 1], ['0.27.0 → 0.28.0', 1], ['0.28.0 → 0.30.0', 1]])
      await post(TEST_BATCH)
      expect(await summary('days=7')).toMatchObject(EXPECTED)
      expect(await summary('days=7&test=1')).toMatchObject({ total: 1, used: 1, new: 1, upgraded: { installs: 1, n: 1 } })
    } finally {
      await store.close()
      await admin.unsafe('drop schema if exists coworker_metrics cascade')
      await admin.close()
    }
  })
}
