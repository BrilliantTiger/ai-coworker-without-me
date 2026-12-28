import { afterAll, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { buildGeo, csvLine, ipv4, ipv6, loadGeo } from '../metrics/geo'
import { createCollector } from '../metrics/server'
import { MemoryStore, type RawRow } from '../metrics/store'
import { WEEKLY_OVER, type Summary } from '../metrics/summary'

// 국가 · 지역(metrics/geo.ts)과 대시보드 기간(전체 · 직접 고르기).
// 서버가 보낸 쪽 주소를 어디에도 적지 않는지, 못 찾으면 비우는지, 기간의 끝일이 그날을 포함하는지를 본다.

const dir = mkdtempSync(join(tmpdir(), 'coworker-geo-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

// DB-IP 「IP to City Lite」와 같은 꼴: 처음 주소, 끝 주소, 대륙, 국가, 시 · 도, 도시, 위도, 경도.
const CSV = [
  '1.0.0.0,1.0.0.255,OC,AU,Queensland,South Brisbane,-27.4748,153.017',
  '1.0.1.0,1.0.3.255,AS,CN,Fujian,Fuzhou,26.0614,119.306',
  '1.0.4.0,1.0.4.255,OC,AU,Queensland,Brisbane,-27.4679,153.028',
  '1.0.5.0,1.0.7.255,OC,AU,Queensland,"Brisbane, Inner",-27.4679,153.028',
  // 사이가 빈다: 1.0.8.0 ~ 1.0.15.255 는 자료에 없다.
  '1.0.16.0,1.0.16.255,AS,JP,Tokyo,Chiyoda,35.6916,139.768',
  '10.0.0.0,10.255.255.255,ZZ,ZZ,,,0,0',
  '211.45.0.0,211.45.255.255,AS,KR,Seoul,"Seoul (Jung-gu)",37.5665,126.978',
  '211.46.0.0,211.46.255.255,AS,KR,Gyeonggi-do,Seongnam-si,37.4386,127.138',
  '2001:200::,2001:200:ffff:ffff:ffff:ffff:ffff:ffff,AS,JP,Tokyo,Tokyo,35.6895,139.692',
  '2001:2b8::,2001:2b8:ffff:ffff:ffff:ffff:ffff:ffff,AS,KR,Seoul,Seoul,37.5665,126.978',
].join('\n')

test('addresses are read as numbers, and a CSV line with a quoted comma is split right', () => {
  expect(ipv4('1.2.3.4')).toBe(0x01020304)
  expect(ipv4('255.255.255.255')).toBe(0xffffffff)
  for (const bad of ['1.2.3', '1.2.3.256', 'a.b.c.d', '', '1.2.3.4.5']) expect(ipv4(bad)).toBeUndefined()
  expect(ipv6('2001:2b8::1')).toEqual({ hi: 0x200102b800000000n })
  expect(ipv6('::ffff:211.45.1.2')).toEqual({ hi: 0n, v4: ipv4('211.45.1.2')! })
  for (const bad of ['2001:::1', '1:2:3', 'gggg::1', '1.2.3.4']) expect(ipv6(bad)).toBeUndefined()
  expect(csvLine('a,"b, c",,"d ""e"""')).toEqual(['a', 'b, c', '', 'd "e"'])
})

test('the built file keeps country and region only, finds them by address, and leaves what it does not know empty', async () => {
  const csv = join(dir, 'lite.csv.gz'), out = join(dir, 'geo.bin')
  writeFileSync(csv, gzipSync(CSV))
  const made = await buildGeo(csv, out, 'test data')
  // 이웃한 범위가 같은 곳이면 합쳐진다(퀸즐랜드 둘), 사이가 비면 「모름」이 끼어든다.
  expect(made).toMatchObject({ v6: 4, places: 5 })
  expect(made.v4).toBeLessThan(12)
  const geo = loadGeo(out)
  expect(geo.source).toBe('test data')
  expect(geo.lookup('1.0.0.7')).toEqual({ country: 'AU', region: 'Queensland' })
  expect(geo.lookup('1.0.2.9')).toEqual({ country: 'CN', region: 'Fujian' })
  expect(geo.lookup('1.0.7.255')).toEqual({ country: 'AU', region: 'Queensland' })
  expect(geo.lookup('211.45.9.9')).toEqual({ country: 'KR', region: 'Seoul' })
  expect(geo.lookup('211.46.0.0')).toEqual({ country: 'KR', region: 'Gyeonggi-do' })
  expect(geo.lookup('::ffff:211.45.9.9')).toEqual({ country: 'KR', region: 'Seoul' })
  expect(geo.lookup('2001:2b8:12:34::1')).toEqual({ country: 'KR', region: 'Seoul' })
  expect(geo.lookup('2001:200::9')).toEqual({ country: 'JP', region: 'Tokyo' })
  // 자료에 없는 주소, 범위 사이, 범위 뒤, 사설 · 로컬 주소, 주소가 아닌 글: 모두 모름이다. 추측하지 않는다.
  for (const ip of ['0.9.9.9', '1.0.9.1', '1.0.17.0', '8.8.8.8', '211.47.0.0', '10.1.2.3', '192.168.0.12', '172.20.1.1', '127.0.0.1', '169.254.1.1', '100.64.0.1', '::1', 'fe80::1', 'fd00::1', '2001:201::1', '2a00::1', 'direct', '', 'unknown', '1.0.0.7, 2.2.2.2']) expect([ip, geo.lookup(ip)]).toEqual([ip, undefined])
  // 도시와 좌표는 파일에 들어가지 않는다.
  const file = readFileSync(out).toString('latin1')
  for (const gone of ['Brisbane', 'Fuzhou', 'Chiyoda', 'Jung-gu', 'Seongnam', '153.0', '126.978']) expect(file).not.toContain(gone)
  expect(() => loadGeo(csv)).toThrow()
  writeFileSync(join(dir, 'short.csv'), '1.0.0.0,1.0.0.255\n')
  await expect(buildGeo(join(dir, 'short.csv'), join(dir, 'x.bin'), 'x')).rejects.toThrow(/columns/)
})

const NOW = Date.parse('2026-12-23T03:00:00.000Z')
const READ = 'read-token-0123456789abcdef'
const IID = 'install-id-00001'
function collector(geo?: (ip: string) => { country: string; region?: string } | undefined, now = NOW, rowsCap?: number) {
  const store = new MemoryStore()
  store.tokens.set(createHash('sha256').update(READ).digest('hex'), { id: 3, name: 'board', kind: 'read' })
  const logs: string[] = []
  const handle = createCollector(store, { log: l => void logs.push(l), now: () => now, geo, rowsCap })
  const post = (events: Record<string, unknown>[], ip?: string, iid = IID) => handle(new Request('http://x/v1/events', { method: 'POST', headers: ip ? { 'x-forwarded-for': ip } : {}, body: JSON.stringify({ events: events.map(e => ({ iid, ...e })) }) }))
  const get = async <T>(path: string) => {
    const res = await handle(new Request(`http://x${path}`, { headers: { authorization: `Bearer ${READ}` } }))
    return { status: res.status, body: (await res.json()) as T }
  }
  return { store, logs, post, get }
}

test('the collector stores the country and region it found and never the address: not in a row, not in its log', async () => {
  const out = join(dir, 'geo2.bin')
  writeFileSync(join(dir, 'lite2.csv'), CSV)
  await buildGeo(join(dir, 'lite2.csv'), out, 'test data')
  const geo = loadGeo(out)
  const c = collector(ip => geo.lookup(ip))
  const at = new Date(NOW - 60_000).toISOString()
  // 서울에서, 0.28.0(언어 · 모델을 모르는 옛 판)이 보낸 것에도 붙는다.
  expect((await c.post([{ t: 'session', what: 'started', v: '0.28.0', at }, { t: 'viewer', what: 'use', feature: 'reply', n: 2, lang: 'ko-KR', model: 'claude-fable-5.2', effort: 'high', app: 'Claude Code', at }], '211.45.33.44, 10.0.0.9')).status).toBe(200)
  // 자료에 없는 주소, 사설 주소, 주소 없음: 붙이지 않는다. 보낸 쪽이 적어 보낸 country · region 은 버린다.
  expect((await c.post([{ t: 'listen', what: 'hint', country: 'KP', region: 'Made Up', at }], '8.8.4.4', 'install-id-00002')).status).toBe(200)
  expect((await c.post([{ t: 'listen', what: 'cut', country: 'KP', at }], '192.168.0.77', 'install-id-00003')).status).toBe(200)
  expect((await c.post([{ t: 'listen', what: 'no_channel', at }], undefined, 'install-id-00004')).status).toBe(200)
  expect((await c.post([{ t: 'bridge', what: 'opened', at }], '2001:2b8:1:2:3:4:5:6', 'install-id-00005')).status).toBe(200)
  const rows = (await c.get<{ rows: RawRow[] }>('/v1/rows?days=7')).body.rows
  const where = (type: string, what: string) => { const f = rows.find(r => r.type === type && r.fields.what === what)!.fields; return [f.country, f.region] }
  expect(where('session', 'started')).toEqual(['KR', 'Seoul'])
  expect(where('viewer', 'use')).toEqual(['KR', 'Seoul'])
  expect(where('bridge', 'opened')).toEqual(['KR', 'Seoul'])
  for (const what of ['hint', 'cut', 'no_channel']) expect(where('listen', what)).toEqual([undefined, undefined])
  // 주소는 저장한 것에도, 서버 기록에도, 읽는 길의 답에도 없다.
  const summary = (await c.get<Summary>('/v1/summary?days=7')).body
  const everything = JSON.stringify(c.store.events) + c.logs.join('\n') + JSON.stringify(rows) + JSON.stringify(summary)
  for (const ip of ['211.45.33.44', '211.45', '10.0.0.9', '8.8.4.4', '192.168.0.77', '2001:2b8']) expect(everything).not.toContain(ip)
  expect(JSON.stringify(c.store.events)).not.toMatch(/Made Up|KP|forwarded|"ip"/)
  // 누가 쓰나: 값마다 설치 수와 사건 수. 모르는 것은 ''(모름)으로 센다. 사람 이름은 없다.
  expect(summary.segments.country).toEqual([{ value: '', events: 3, installs: 3 }, { value: 'KR', events: 4, installs: 2 }].sort((a, b) => b.installs - a.installs))
  expect(summary.segments.region!.find(x => x.value === 'KR · Seoul')).toEqual({ value: 'KR · Seoul', events: 4, installs: 2 })
  expect(summary.segments.lang!.find(x => x.value === 'ko-KR')).toEqual({ value: 'ko-KR', events: 2, installs: 1 })
  expect(summary.segments.model!.find(x => x.value === 'claude-fable-5.2')).toEqual({ value: 'claude-fable-5.2', events: 2, installs: 1 })
  expect(summary.segments.effort!.find(x => x.value === 'high')).toMatchObject({ events: 2, installs: 1 })
  expect(summary.segments.app!.find(x => x.value === 'Claude Code')).toMatchObject({ events: 2, installs: 1 })
  // 원본 행을 이 칸들로 거른다.
  const pick = async (q: string) => (await c.get<{ rows: RawRow[] }>(`/v1/rows?days=7&${q}`)).body.rows.length
  expect(await pick('country=KR')).toBe(3)
  expect(await pick('country=KR&region=Seoul&lang=ko-KR')).toBe(1)
  expect(await pick('model=claude-fable-5.2&effort=high&app=Claude%20Code&feature=reply')).toBe(1)
  expect(await pick('country=JP')).toBe(0)
  // 자료가 없는 서버는 아무것도 붙이지 않고 그대로 받는다. 찾다가 던져도 받는 일은 그대로다.
  const none = collector()
  expect((await none.post([{ t: 'listen', what: 'hint', at }], '211.45.33.44')).status).toBe(200)
  expect(none.store.events[0]!.fields.country).toBeUndefined()
  const broken = collector(() => { throw new Error('boom') })
  expect(await (await broken.post([{ t: 'listen', what: 'hint', at }], '211.45.33.44')).json()).toMatchObject({ accepted: 1 })
})

test('a chosen period takes both of its days whole, the whole period starts at the first event, and a long one is drawn by week', async () => {
  const c = collector()
  const ev = (at: string, what = 'hint') => ({ t: 'listen', what, at })
  // 한국 시간의 날: 12-18 은 UTC 12-17 15:00 부터 12-18 15:00 전까지다.
  expect((await c.post([
    ev('2026-08-01T03:00:00.000Z', 'no_channel'), // 첫 사건: 한국 시간 8월 1일(토요일)
    ev('2026-12-17T14:59:59.000Z'), // 12-17 의 마지막 초
    ev('2026-12-17T15:00:00.000Z'), // 12-18 의 첫 초
    ev('2026-12-20T14:59:59.000Z'), // 12-20 의 마지막 초
    ev('2026-12-20T15:00:00.000Z'), // 12-21 의 첫 초
    ev('2026-12-23T02:00:00.000Z', 'cut'), // 오늘
  ])).status).toBe(200)
  const sum = async (q: string) => (await c.get<Summary>(`/v1/summary?${q}`)).body
  const count = (s: Summary) => s.pain.reduce((n, p) => n + p.n, 0)
  const picked = await sum('from=2026-12-18&to=2026-12-20')
  expect(picked.period).toEqual({ from: '2026-12-18', to: '2026-12-20', unit: 'day', truncated: false })
  expect(picked.days).toEqual(['2026-12-18', '2026-12-19', '2026-12-20'])
  expect(count(picked)).toBe(2)
  expect(picked.pain[0]!.daily).toEqual({ '2026-12-18': 1, '2026-12-19': 0, '2026-12-20': 1 })
  expect(count(await sum('from=2026-12-17&to=2026-12-17'))).toBe(1)
  expect(count(await sum('from=2026-12-21&to=2026-12-23'))).toBe(2)
  // 원본 행도 같은 경계다.
  const rows = async (q: string) => (await c.get<{ rows: RawRow[] }>(`/v1/rows?${q}`)).body.rows.map(r => r.at)
  expect(await rows('from=2026-12-18&to=2026-12-20')).toEqual(['2026-12-20T14:59:59.000Z', '2026-12-17T15:00:00.000Z'])
  expect((await rows('all=1')).length).toBe(6)
  expect((await rows('days=7')).length).toBe(5)
  // 전체 기간: 첫 사건의 날부터 오늘까지. 날이 많으면 주(월요일부터) 단위로 묶고, 첫 칸은 기간의 첫날이다.
  const all = await sum('all=1')
  expect(all.period).toEqual({ from: '2026-08-01', to: '2026-12-23', unit: 'week', truncated: false })
  expect(count(all)).toBe(6)
  expect(all.days[0]).toBe('2026-08-01')
  expect(all.days[1]).toBe('2026-08-03')
  expect(all.days.at(-1)).toBe('2026-12-21')
  expect(all.days.length).toBe(22)
  const hint = all.pain.find(p => p.key === 'listen.hint')!
  expect(hint.daily['2026-12-14']).toBe(3)
  expect(hint.daily['2026-12-21']).toBe(1)
  expect(Object.values(hint.daily).reduce((a, b) => a + b, 0)).toBe(4)
  expect(WEEKLY_OVER).toBe(120)
  // 120일까지는 날마다다.
  expect((await sum('from=2026-08-26&to=2026-12-23')).period.unit).toBe('day')
  expect((await sum('from=2026-08-25&to=2026-12-23')).period.unit).toBe('week')
  // 틀린 기간은 받지 않는다.
  for (const bad of ['from=2026-12-20&to=2026-12-18', 'from=2026-12-20', 'to=2026-12-20', 'from=2026-13-01&to=2026-12-20', 'from=2026-02-30&to=2026-03-01', 'from=12/01/2026&to=2026-12-20', 'from=2010-01-01&to=2026-12-20']) expect([bad, (await c.get(`/v1/summary?${bad}`)).status]).toEqual([bad, 400])
  // 아직 아무것도 없는 서버의 전체 기간은 오늘 하루다.
  expect((await collector().get<Summary>('/v1/summary?all=1')).body.period).toMatchObject({ from: '2026-12-23', to: '2026-12-23' })
  // 행이 상한을 넘으면 새것 쪽만 세고, 넘었다고 알린다.
  const small = collector(undefined, NOW, 3)
  await small.post([ev('2026-12-20T01:00:00.000Z', 'no_channel'), ev('2026-12-21T01:00:00.000Z'), ev('2026-12-22T01:00:00.000Z'), ev('2026-12-22T02:00:00.000Z'), ev('2026-12-23T01:00:00.000Z', 'cut')])
  const cut = (await small.get<Summary>('/v1/summary?all=1')).body
  expect(cut.period.truncated).toBe(true)
  expect(cut.pain.map(p => [p.key, p.n]).sort()).toEqual([['listen.cut', 1], ['listen.hint', 2]])
  expect((await small.get<Summary>('/v1/summary?from=2026-12-23&to=2026-12-23')).body.period.truncated).toBe(false)
})

test('rows for IPv4 carried in IPv6 are skipped when building, and a file with a wrong header is refused before anything is read from it', async () => {
  const csv = join(dir, 'mapped.csv'), out = join(dir, 'mapped.bin')
  writeFileSync(csv, ['1.0.0.0,1.0.0.255,OC,AU,Queensland,Brisbane,0,0', '::,::ffff:ffff:ffff,ZZ,ZZ,,,0,0', '::ffff:1.0.0.0,::ffff:1.0.0.255,OC,AU,Queensland,Brisbane,0,0', '2001:2b8::,2001:2b8:ffff:ffff:ffff:ffff:ffff:ffff,AS,KR,Seoul,Seoul,0,0'].join('\n'))
  await buildGeo(csv, out, 'test data')
  const geo = loadGeo(out)
  expect(geo.lookup('::ffff:1.0.0.9')).toEqual({ country: 'AU', region: 'Queensland' })
  expect(geo.lookup('2001:2b8::7')).toEqual({ country: 'KR', region: 'Seoul' })
  expect(geo.lookup('::2')).toBeUndefined()
  // 머리글의 수가 파일 크기와 맞지 않으면 배열을 잡기 전에 거절한다.
  const good = readFileSync(out)
  const hlen = good.readUInt32LE(good.indexOf(0x7b) - 4)
  const at = good.indexOf(0x7b)
  const head = JSON.parse(good.subarray(at, at + hlen).toString('utf8'))
  for (const wrong of [{ ...head, v4: 4_000_000_000 }, { ...head, v6: -1 }, { ...head, v4: 1.5 }]) {
    const text = Buffer.from(JSON.stringify(wrong))
    const len = Buffer.alloc(4)
    len.writeUInt32LE(text.length)
    const bad = join(dir, 'bad.bin')
    writeFileSync(bad, Buffer.concat([good.subarray(0, at - 4), len, text, good.subarray(at + hlen)]))
    expect(() => loadGeo(bad)).toThrow('cut short or has extra bytes')
  }
})

test('a wrong clock does not stretch the whole period or break it, a decision answered the day after the last day is not late, and rows before the period do not raise the row-limit notice', async () => {
  // 아주 옛날을 적어 보낸 사건은 받은 때로 적는다: 전체 기간이 끝없이 늘지 않는다.
  const ev = (at: string, what = 'hint') => ({ t: 'listen', what, at })
  const old = collector()
  await old.post([ev('0001-01-01T00:00:00.000Z'), ev('1970-01-01T00:00:00.000Z')])
  const whole = (await old.get<Summary>('/v1/summary?all=1')).body
  expect([whole.period.from, whole.period.to, whole.period.unit]).toEqual(['2026-12-23', '2026-12-23', 'day'])
  // 자정 직전에, 시계가 몇 분 빠른 PC 의 사건이 첫 사건이다: 첫날이 오늘보다 뒤여도 전체 기간은 오늘 하루다.
  const late = collector(undefined, Date.parse('2026-12-29T14:58:00.000Z'))
  await late.post([ev('2026-12-29T15:01:00.000Z')])
  const one = await late.get<Summary>('/v1/summary?all=1')
  expect([one.status, one.body.period.from, one.body.period.to]).toEqual([200, '2026-12-29', '2026-12-29'])
  // 끝일 저녁에 생겨 이튿날 새벽에 답한 결정: 지난 기간을 다시 봐도 「하루 넘김」이 아니다.
  const c = collector()
  const task = (what: string, at: string, extra: Record<string, unknown> = {}) => ({ t: 'task', what, task: 'task0001', kind: 'decision', at, v: '0.29.0', os: 'darwin', mode: 'plugin', sid: 'sess0001', ...extra })
  await c.post([task('created', '2026-12-10T09:00:00.000Z', { origin: 'own_ai', assignee: 'human', owner: 'self', visibility: 'pair', source: 'src00001' }), task('answered', '2026-12-10T16:00:00.000Z', { how: 'answered', surface: 'web', opened_source: false })])
  const past = (await c.get<Summary>('/v1/summary?from=2026-12-01&to=2026-12-10')).body
  expect([past.prd.stale.num, past.prd.stale.den]).toEqual([0, 1])
  // 기간 앞날의 행 때문에 상한을 넘은 것은 기간 안의 숫자를 깎지 않는다: 알리지 않는다.
  const small = collector(undefined, NOW, 2)
  await small.post([ev('2026-12-22T01:00:00.000Z'), ev('2026-12-22T02:00:00.000Z'), ev('2026-12-22T03:00:00.000Z'), ev('2026-12-23T01:00:00.000Z')])
  expect((await small.get<Summary>('/v1/summary?from=2026-12-23&to=2026-12-23')).body.period.truncated).toBe(false)
  expect((await small.get<Summary>('/v1/summary?from=2026-12-22&to=2026-12-23')).body.period.truncated).toBe(true)
})
