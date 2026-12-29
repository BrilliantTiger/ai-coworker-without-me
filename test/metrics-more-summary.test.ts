import { expect, test } from 'bun:test'
import type { Row } from '../metrics/store'
import { MemoryStore } from '../metrics/store'
import { summarize } from '../metrics/summary'

// 0.30.0 부터 모으는 사건으로 세는 숫자와 「일주일 안에 다시 씀」을, 정의대로 만든 사건으로 본다(metrics/more.ts).
const NOW = Date.parse('2026-12-29T03:00:00Z') // 한국 12-29 12:00
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
let seq = 0
const row = (who: string, agoMs: number, type: string, fields: Record<string, unknown>, n = 1): Row => ({ id: ++seq, at: new Date(NOW - agoMs).toISOString(), who, iid: who, type, n, fields: { t: type, sid: 's1', app: 'Claude Code', ...fields } as Row['fields'] })
const A = 'installA', B = 'installB'
const count = (who: string, ago: number, key: string, n = 1) => row(who, ago, 'viewer', { what: 'count', key }, n)

const ROWS: Row[] = [
  // 추천 답: A 는 그대로 둘 · 고쳐서 하나 · 답안 없이 하나, B(Codex, 쓰던 설치)는 다른 보기 하나 · 옛 판(갈래 없음) 하나. 「답 안 함」과 AI 대화의 답은 세지 않는다.
  row(A, 5 * HOUR, 'task', { what: 'answered', surface: 'window', how: 'answered', has_draft: true, draft_use: 'kept' }),
  row(A, 4 * HOUR, 'task', { what: 'answered', surface: 'web', how: 'answered', has_draft: true, draft_use: 'kept' }),
  row(A, 3 * HOUR, 'task', { what: 'answered', surface: 'window', how: 'answered', has_draft: true, draft_use: 'edited' }),
  row(A, 2 * HOUR, 'task', { what: 'answered', surface: 'window', how: 'answered', has_draft: false }),
  row(A, 2 * HOUR, 'task', { what: 'answered', surface: 'window', how: 'declined', has_draft: true }),
  row(A, 2 * HOUR, 'task', { what: 'answered', surface: 'chat', how: 'answered', has_draft: true }),
  row(B, 5 * HOUR, 'task', { what: 'answered', surface: 'window', how: 'answered', has_draft: true, draft_use: 'option', app: 'Codex' }),
  row(B, 4 * HOUR, 'task', { what: 'answered', surface: 'window', how: 'answered', has_draft: true, app: 'Codex' }),
  // 「사람이 봄」: 입력이 있던 것 3, 없던 것 5(그 뒤 10초 안 2, 10분 안 1 → 끝내 없음 2). 첫 입력 둘.
  count(A, 3 * HOUR, 'seen_active', 3),
  count(A, 3 * HOUR, 'seen_idle', 5),
  count(A, 3 * HOUR, 'seen_then_10s', 2),
  count(B, 3 * HOUR, 'seen_then_10m', 1),
  row(A, 3 * HOUR, 'viewer', { what: 'first_input', input: 'click', ms: 2000 }),
  row(B, 3 * HOUR, 'viewer', { what: 'first_input', input: 'wheel', ms: 6000 }),
  // 연 대화: A 는 그날 세션 둘(s1 · s2)로 AI가 답해 둔 대화 2번 · 그 밖 3번.
  count(A, 3 * HOUR, 'open_ai_answered', 2),
  { ...count(A, 3 * HOUR, 'open_conv', 3), fields: { t: 'viewer', what: 'count', key: 'open_conv', sid: 's2', app: 'Claude Code' } as Row['fields'] },
  // 화면의 모습: A 는 처음엔 따라가기를 켰다가 마지막엔 껐다(마지막 것을 센다). 좁은 창으로 두 번.
  row(A, 6 * HOUR, 'viewer', { what: 'state', width: 'narrow', follow: true, motion: true, convs: '3-5' }),
  row(A, 1 * HOUR, 'viewer', { what: 'state', width: 'narrow', follow: false, motion: true, convs: '6-10' }),
  row(B, 1 * HOUR, 'viewer', { what: 'state', width: 'wide', follow: true, motion: false, convs: '51+' }),
  count(A, 2 * HOUR, 'follow_jump', 4),
  count(A, 2 * HOUR, 'follow_back_3s', 1),
  count(A, 2 * HOUR, 'follow_back_60s', 1),
  count(A, 2 * HOUR, 'live_lost', 2),
  count(B, 2 * HOUR, 'find', 7),
  count(A, 2 * HOUR, 'rename_open', 4),
  count(A, 2 * HOUR, 'rename_idle', 3),
  // 머문 시간: A 는 오늘 4분 + 20분 = 24분(15분~1시간), B 는 2분(5분 안).
  row(A, 3 * HOUR, 'viewer', { what: 'visit', min: 4 }),
  row(A, 2 * HOUR, 'viewer', { what: 'visit', min: 20 }),
  row(B, 2 * HOUR, 'viewer', { what: 'visit', min: 2 }),
  // 접근키: A(처음 쓰는 설치)는 그룹 코드 셋을 만들어 하나가 5분 만에 쓰였고 하나는 버렸다. B(쓰던 설치)는 고정 접근키 하나를 만들어 이틀 뒤가 아닌 2시간 만에 쓰였다.
  row(A, 6 * HOUR, 'key', { what: 'made', kind: 'group' }, 3),
  row(A, 5 * HOUR, 'key', { what: 'used', kind: 'group', ms: 5 * MIN }),
  row(A, 5 * HOUR, 'key', { what: 'dropped', kind: 'group' }),
  row(B, 6 * HOUR, 'key', { what: 'made', kind: 'fixed' }),
  row(B, 4 * HOUR, 'key', { what: 'used', kind: 'fixed', ms: 2 * HOUR }),
  // 켜 둔 세션 수: A 는 1개와 3개(가장 많았던 때 3), B 는 8개.
  row(A, 5 * HOUR, 'install', { what: 'sessions', sessions: 1, claude: 1 }),
  row(A, 3 * HOUR, 'install', { what: 'sessions', sessions: 3, claude: 2, codex: 1 }),
  row(B, 3 * HOUR, 'install', { what: 'sessions', sessions: 8, codex: 8 }),
  // 한 물음: A 는 dev 를 골랐다가 pm 으로 바꿨다(마지막 답). B 는 닫았다.
  row(A, 3 * HOUR, 'survey', { what: 'shown', q: 'job' }),
  row(A, 3 * HOUR - MIN, 'survey', { what: 'answered', q: 'job', choice: 'dev' }),
  row(A, 3 * HOUR - 2 * MIN, 'survey', { what: 'answered', q: 'job', choice: 'pm' }),
  row(B, 3 * HOUR, 'survey', { what: 'shown', q: 'job' }),
  row(B, 3 * HOUR - MIN, 'survey', { what: 'closed', q: 'job' }),
]

test('the numbers from the events added in 0.30.0 follow their definitions', () => {
  const firsts = { [A]: new Date(NOW - 2 * DAY).toISOString(), [B]: new Date(NOW - 30 * DAY).toISOString() }
  const m = summarize(ROWS, [], { days: 2, now: NOW, firsts }).more
  const n = (x: { n: number; installs: number }) => [x.n, x.installs]
  expect(Object.fromEntries(Object.entries(m.draft.all).map(([k, v]) => [k, n(v)]))).toEqual({ kept: [2, 1], edited: [1, 1], rewritten: [0, 0], option: [1, 1], unknown: [1, 1], no_draft: [1, 1] })
  expect(n(m.draft.fresh.kept)).toEqual([2, 1])
  expect(n(m.draft.old.option)).toEqual([1, 1])
  expect(m.draft.by_app.map(a => [a.app, a.kept.n, a.option.n, a.unknown.n])).toEqual([['Claude Code', 2, 0, 0], ['Codex', 0, 1, 1]])
  expect(m.seen).toMatchObject({ active: { n: 3, installs: 1 }, idle: { n: 5, installs: 1 }, then: [0, 2, 0, 1, 0], never: 2, first_input: { n: 2, installs: 2, median_ms: 4000, by: { click: 1, wheel: 1, key: 0 } } })
  expect(m.ai_opened).toMatchObject({ ai: { n: 2, installs: 1 }, other: { n: 3, installs: 1 } })
  expect(m.ai_opened.by_sessions.map(b => [b.ai, b.other, b.install_days])).toEqual([[0, 0, 0], [2, 3, 1], [0, 0, 0], [0, 0, 0]])
  expect(m.ai_opened.daily['2026-12-29']).toEqual({ ai: 2, other: 3 })
  expect(m.settings).toMatchObject({ installs: 2, follow_on: 1, follow_off: 1, motion_on: 1, motion_off: 1 })
  expect(m.settings.convs).toMatchObject({ '3-5': 0, '6-10': 1, '51+': 1 })
  expect(m.widths).toEqual({ narrow: { n: 2, installs: 1 }, medium: { n: 0, installs: 0 }, wide: { n: 1, installs: 1 } })
  expect(m.follow).toEqual({ jump: { n: 4, installs: 1 }, back: [1, 0, 1] })
  expect([n(m.live_lost), n(m.find)]).toEqual([[2, 1], [7, 1]])
  expect(m.panels.find(p => p.key === 'rename')).toEqual({ key: 'rename', open: { n: 4, installs: 1 }, idle: { n: 3, installs: 1 } })
  expect(m.visits).toMatchObject({ n: 3, installs: 2, install_days: 2, bins: [1, 0, 1, 0, 0], per_day_median: 13 })
  const group = m.keys.all.find(k => k.kind === 'group')!
  expect(group).toMatchObject({ made: { n: 3, installs: 1 }, used: { n: 1, installs: 1 }, dropped: { n: 1, installs: 1 }, bins: [0, 1, 0, 0, 0], median_ms: 5 * MIN })
  expect(m.keys.fresh.find(k => k.kind === 'group')!.made.n).toBe(3)
  expect(m.keys.old.find(k => k.kind === 'group')!.made.n).toBe(0)
  expect(m.keys.old.find(k => k.kind === 'fixed')).toMatchObject({ made: { n: 1 }, used: { n: 1 }, bins: [0, 0, 0, 1, 0] })
  expect(m.sessions_now).toMatchObject({ samples: { n: 3, installs: 2 }, bins: [1, 1, 0, 1], max_by_install: [0, 1, 0, 1], apps: { claude: 3, codex: 9 } })
  expect(m.survey).toMatchObject({ shown: 2, answered: 1, closed: 1 })
  expect(m.survey.choices.filter(c => c.installs).map(c => [c.key, c.installs])).toEqual([['pm', 1]])
  // 한 물음은 전체 기간에서 센다: 수집 서버가 따로 읽어 준 그 사건들(고른 기간 밖의 것도)로 센다.
  const old = [row(A, 40 * DAY, 'survey', { what: 'shown', q: 'job' }), row(A, 40 * DAY - MIN, 'survey', { what: 'answered', q: 'job', choice: 'dev' })]
  expect(summarize([], [], { days: 2, now: NOW, surveys: old }).more.survey).toMatchObject({ shown: 1, answered: 1, closed: 0 })
})

test('coming back within a week is counted by the week an install was first seen, from every day on record', async () => {
  const store = new MemoryStore()
  const at = (day: string, hour = 3) => `${day}T0${hour}:00:00.000Z`
  let batch = 0
  const put = (iid: string, day: string, t: string, what: string) => store.insert(`b${++batch}`, [{ t, what, iid, at: at(day), v: '0.30.0' } as never])
  // old: 수집을 시작한 날(12-21)에 처음 보인 설치 → 뺀다.
  await put('old', '2026-12-21', 'session', 'started')
  await put('old', '2026-12-25', 'viewer', 'opened')
  // w1a: 12-22(월요일이 12-21 인 주)에 처음, 12-24 에 세션만 켜짐 → 다시 켜짐. 씀은 아님.
  await put('w1a', '2026-12-22', 'session', 'started')
  await put('w1a', '2026-12-24', 'session', 'started')
  // w1b: 12-22 에 처음, 12-29 에 화면을 엶(7일째) → 다시 씀.
  await put('w1b', '2026-12-22', 'session', 'started')
  await put('w1b', '2026-12-29', 'viewer', 'opened')
  // w1c: 12-22 에 처음, 12-31 에야 다시(9일째) → 7일 안에는 다시 쓰지 않음.
  await put('w1c', '2026-12-22', 'session', 'started')
  await put('w1c', '2026-12-31', 'msg', 'x')
  // w2a: 12-30 에 처음, 아직 7일이 안 지났고 다시 쓰지 않음 → 아직 모름. w2b: 12-30 에 처음, 12-31 에 글 → 이미 다시 씀.
  await put('w2a', '2026-12-30', 'session', 'started')
  await put('w2b', '2026-12-30', 'session', 'started')
  await put('w2b', '2026-12-31', 'msg', 'x')
  const now = Date.parse('2027-01-01T03:00:00Z')
  const m = summarize([], [], { days: 7, now, activity: await store.activity(false) }).more
  expect(m.retention).toEqual({
    start: '2026-12-21',
    old_installs: 1,
    weeks: [
      { week: '2026-12-21', installs: 3, known: 3, back: 2, back_used: 1, pending: 0 },
      { week: '2026-12-28', installs: 2, known: 0, back: 1, back_used: 1, pending: 1 },
    ],
  })
})
