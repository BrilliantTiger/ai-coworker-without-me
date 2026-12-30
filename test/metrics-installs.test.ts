import { expect, test } from 'bun:test'
import { compareVersions, parseVersion } from '../metrics/installs'
import type { Row } from '../metrics/store'
import { summarize } from '../metrics/summary'

// 요약의 「설치」 묶음(metrics/installs.ts): 전체 설치, 쓴 설치, 신규 설치, 업데이트(판 올림), 판마다의 설치를 정의대로 만든 사건으로 본다.
// 수집 서버와 저장소(메모리 · PostgreSQL)를 거치는 것은 test/metrics-server.test.ts 에 있다(PostgreSQL 잡이 그 파일을 돌린다).
const NOW = Date.parse('2026-12-30T03:00:00.000Z') // 한국 12-30 12:00
const at = (day: string, hour = 3) => `2026-12-${day}T${String(hour).padStart(2, '0')}:00:00.000Z`
let seq = 0
const row = (who: string, when: string, v?: string, fields: Record<string, unknown> = {}): Row => ({ id: ++seq, at: when, who, iid: who === 'none' ? undefined : who, type: 'session', n: 1, fields: { t: 'session', what: 'started', ...(v === undefined ? {} : { v }), ...fields } as Row['fields'] })
const A = 'install-id-0000a', B = 'install-id-0000b', C = 'install-id-0000c', D = 'install-id-0000d'

const ROWS: Row[] = [
  // A: 기간(12-24 ~ 12-30) 앞부터 쓰던 설치. 0.28.0 으로 올린 뒤에도 옛 판(0.27.0) 세션이 남아 두 판의 사건이 번갈아 온다. 그 뒤 0.30.0 으로 건너뛴다.
  row(A, at('20'), '0.27.0'),
  row(A, at('25'), '0.28.0'),
  row(A, at('26'), '0.27.0'),
  row(A, at('26', 4), '0.28.0'),
  row(A, at('27'), '0.27.0'),
  row(A, at('29'), '0.30.0'),
  row(A, at('29', 4), '0.28.0'),
  // B: 기간 안에 처음 보였다. 0.9.0 → 0.10.0 (글자 차례로는 내려간 것처럼 보인다). 그 뒤 더 낮은 0.9.5 가 처음 보인다(판을 내림).
  row(B, at('26'), '0.9.0'),
  row(B, at('27', 2), '0.10.0'),
  row(B, at('28', 1), '0.9.5'),
  // C: 기간 안에 처음 보였고 판이 꼴에 맞지 않거나 없다.
  row(C, at('28'), 'dev'),
  row(C, at('28', 4)),
  // D: 기간 앞에만 보였다. 전체 설치에는 들고, 쓴 설치 · 최근 7일에는 들지 않는다.
  row(D, at('15'), '0.30.0'),
  // 설치 id 가 없는 행은 설치로 세지 않는다.
  row('none', at('27'), '0.30.0'),
]

test('versions are compared as numbers and only in the major.minor.fix shape', () => {
  expect(compareVersions(parseVersion('0.9.0')!, parseVersion('0.10.0')!)).toBeLessThan(0)
  expect(compareVersions(parseVersion('1.0.0')!, parseVersion('0.99.99')!)).toBeGreaterThan(0)
  expect(compareVersions(parseVersion('0.30.0')!, parseVersion('0.30.0')!)).toBe(0)
  for (const v of ['', 'dev', 'v0.30.0', '0.30', '0.30.0-rc1', '0.30.0.1', ' 0.30.0', '1e3.0.0', '9999999.0.0']) expect([v, parseVersion(v)]).toEqual([v, undefined])
})

test('new installs, upgrades, downgrades and unknown versions are counted by the first time each install sent each version', () => {
  const s = summarize(ROWS, [], { now: NOW, days: 7 }).installs
  expect(s).toMatchObject({
    total: 4,
    used: 3,
    // 기간 앞의 이력이 있는 A 는 기간 안의 첫 사건이 있어도 신규가 아니다.
    new: 2,
    // A 는 판이 번갈아 와도 두 번(0.27.0 → 0.28.0, 0.28.0 → 0.30.0), B 는 한 번(0.9.0 → 0.10.0).
    upgraded: { installs: 2, n: 3 },
    downgraded: { installs: 1, n: 1 },
    unknown: { installs: 1, events: 2, versions: ['', 'dev'] },
    no_iid: 1,
    first_at: at('15'),
    latest: '0.30.0',
    // 가장 높은 판보다 낮은 판에 머문 설치: B(0.10.0). 판을 알 수 없는 C 는 여기에 넣지 않는다.
    behind: { installs: 1, recent: 1 },
    // A: 0.28.0 의 첫 사건 뒤로 하루 넘게 0.27.0 의 사건이 왔다.
    lingering: 1,
    byVersion: { '0.30.0': 1, '0.10.0': 1, '': 1 },
    update_events: { installed: { n: 0, installs: 0 }, rejected: { n: 0, installs: 0 }, install_failed: { n: 0, installs: 0 } },
  })
  expect(s.versions).toEqual([
    { v: '0.30.0', new: 1, new_in: 0, up: 1, up_in: 1, now: 2, recent: 1 },
    { v: '0.28.0', new: 0, new_in: 0, up: 1, up_in: 1, now: 0, recent: 0 },
    { v: '0.27.0', new: 1, new_in: 0, up: 0, up_in: 0, now: 0, recent: 0 },
    { v: '0.10.0', new: 0, new_in: 0, up: 1, up_in: 1, now: 1, recent: 1 },
    { v: '0.9.0', new: 1, new_in: 1, up: 0, up_in: 0, now: 0, recent: 0 },
    { v: '', new: 1, new_in: 1, up: 0, up_in: 0, now: 1, recent: 1 },
  ])
  expect(s.paths).toEqual([
    { from: '0.28.0', to: '0.30.0', n: 1, total: 1, first: at('29'), last: at('29') },
    { from: '0.27.0', to: '0.28.0', n: 1, total: 1, first: at('25'), last: at('25') },
    { from: '0.9.0', to: '0.10.0', n: 1, total: 1, first: at('27', 2), last: at('27', 2) },
  ])
  expect(s.daily).toEqual({
    '2026-12-24': { new: 0, upgraded: 0, upgrades: 0, used: 0 },
    '2026-12-25': { new: 0, upgraded: 1, upgrades: 1, used: 1 },
    '2026-12-26': { new: 1, upgraded: 0, upgrades: 0, used: 2 },
    '2026-12-27': { new: 0, upgraded: 1, upgrades: 1, used: 2 },
    '2026-12-28': { new: 1, upgraded: 0, upgrades: 0, used: 2 },
    '2026-12-29': { new: 0, upgraded: 1, upgrades: 1, used: 1 },
    '2026-12-30': { new: 0, upgraded: 0, upgrades: 0, used: 0 },
  })
})

test('an upgrade before the chosen period is not counted in it, but its path and its version stay in the totals', () => {
  const s = summarize(ROWS, [], { now: NOW, from: '2026-12-26', to: '2026-12-30' }).installs
  expect(s).toMatchObject({ total: 4, used: 3, new: 2, upgraded: { installs: 2, n: 2 } })
  expect(s.paths.find(p => p.to === '0.28.0')).toMatchObject({ n: 0, total: 1 })
  expect(s.versions.find(x => x.v === '0.28.0')).toMatchObject({ up: 1, up_in: 0 })
  // 기간을 앞으로 넓히면 그때 처음 보인 설치가 신규다.
  expect(summarize(ROWS, [], { now: NOW, from: '2026-12-15', to: '2026-12-30' }).installs).toMatchObject({ used: 4, new: 4, upgraded: { installs: 2, n: 3 } })
})

test('a long period is counted by week, and an install is counted once in a week', () => {
  const sum = summarize(ROWS, [], { now: NOW, from: '2026-08-01', to: '2026-12-30' })
  expect(sum.period.unit).toBe('week')
  const d = sum.installs.daily
  expect(d['2026-12-14']).toEqual({ new: 2, upgraded: 0, upgrades: 0, used: 2 })
  // 12-21 주: A 가 한 번, B 가 한 번 올렸다. A 는 그 주에 사흘 보였어도 쓴 설치로 한 번이다.
  expect(d['2026-12-21']).toEqual({ new: 1, upgraded: 2, upgrades: 2, used: 2 })
  expect(d['2026-12-28']).toEqual({ new: 1, upgraded: 1, upgrades: 1, used: 3 })
  expect(Object.values(d).reduce((n, x) => n + x.new, 0)).toBe(sum.installs.new)
})

test('nothing received: every number is zero and nothing breaks', () => {
  const s = summarize([], [], { now: NOW, days: 7 }).installs
  expect(s).toMatchObject({ n: 0, total: 0, used: 0, new: 0, upgraded: { installs: 0, n: 0 }, downgraded: { installs: 0, n: 0 }, unknown: { installs: 0, events: 0, versions: [] }, no_iid: 0, first_at: null, latest: null, behind: { installs: 0, recent: 0 }, versions: [], paths: [], lingering: 0, byVersion: {} })
  expect(Object.keys(s.daily)).toHaveLength(7)
})
