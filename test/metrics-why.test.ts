import { expect, test } from 'bun:test'
import type { Row } from '../metrics/store'
import { summarize } from '../metrics/summary'

// 「사람이 왜 답하지 못했나」와 그 둘레의 숫자를, 정의대로 만든 사건으로 본다(metrics/why.ts).
const NOW = Date.parse('2026-12-23T03:00:00Z') // 한국 12-23 12:00
const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN
let seq = 0
const row = (who: string, agoMs: number, type: string, fields: Record<string, unknown>): Row => ({ id: ++seq, at: new Date(NOW - agoMs).toISOString(), who, iid: who, type, n: 1, fields: { t: type, sid: 's1', app: 'Claude Code', ...fields } as Row['fields'] })
const task = (who: string, id: string, ago: number, what: string, f: Record<string, unknown> = {}) => row(who, ago, 'task', { what, task: id, source: 'th' + id, ...f })
const msg = (who: string, thread: string, ago: number, f: Record<string, unknown>) => row(who, ago, 'msg', { thread, ...f })

const A = 'installA', B = 'installB'
const ROWS: Row[] = [
  // A t1: 창을 띄움 → 20초 뒤 답 없이 닫음 → 다시 뜬 창에서 답함(닫은 지 1시간 뒤). 보기가 있었는데 직접 써서 답했다.
  task(A, 't1', 10 * HOUR, 'created', { options: 2 }),
  task(A, 't1', 10 * HOUR - 1 * SEC, 'shown', { surface: 'window' }),
  task(A, 't1', 10 * HOUR - 21 * SEC, 'dismissed', { surface: 'window', how: 'closed' }),
  task(A, 't1', 9 * HOUR - 20 * SEC, 'shown', { surface: 'window' }),
  task(A, 't1', 9 * HOUR - 21 * SEC, 'answered', { surface: 'window', how: 'answered', picked: 'written', opened_source: true }),
  // 답한 뒤 30초 만에 상대의 다음 글, 그 뒤 합의문.
  msg(A, 'tht1', 9 * HOUR - 51 * SEC, { dir: 'in', kind: 'answer' }),
  msg(A, 'tht1', 8 * HOUR, { dir: 'in', kind: 'agreement' }),
  // A t2: t1 이 기다리는 중에 생김(둘이 함께 기다림). 창을 띄움 → 2초 뒤 닫음(답 칸이 빔) → AI 대화에서 답이 나감(사람 표시 없음).
  task(A, 't2', 9.5 * HOUR, 'created', { options: 0 }),
  task(A, 't2', 9.5 * HOUR - 1 * SEC, 'shown', { surface: 'window' }),
  task(A, 't2', 9.5 * HOUR - 3 * SEC, 'dismissed', { surface: 'window', how: 'empty' }),
  task(A, 't2', 9.5 * HOUR - 13 * SEC, 'answered', { surface: 'chat', how: 'answered' }),
  msg(A, 'tht2', 9.5 * HOUR - 13 * SEC - 200, { dir: 'out', kind: 'answer', by: 'ai' }),
  // A t3: 앱이 창을 띄우지 못함. 다시 알림 3번. 아직 답 없음.
  task(A, 't3', 5 * HOUR, 'created', { options: 0 }),
  task(A, 't3', 5 * HOUR - 1 * SEC, 'shown', { surface: 'window' }),
  task(A, 't3', 5 * HOUR - 1.5 * SEC, 'dismissed', { surface: 'window', how: 'not_shown' }),
  task(A, 't3', 4 * HOUR, 'reminded', { reminders: 3 }),
  // B t1: 띄운 기록이 없고 「답 안 함」으로 넘김(Codex).
  task(B, 't1', 6 * HOUR, 'created', { options: 3, app: 'Codex' }),
  task(B, 't1', 5 * HOUR, 'answered', { surface: 'web', how: 'declined', app: 'Codex' }),
  // B: AI가 답할 질문 둘을 받고 AI가 답함. 그 뒤 사람이 같은 대화에 다시 답함. 다른 대화의 질문 하나는 남음.
  msg(B, 'x1', 7 * HOUR, { dir: 'in', kind: 'question' }),
  msg(B, 'x1', 7 * HOUR - MIN, { dir: 'in', kind: 'question' }),
  msg(B, 'x1', 7 * HOUR - 2 * MIN, { dir: 'out', kind: 'answer', by: 'ai' }),
  msg(B, 'x1', 6.5 * HOUR, { dir: 'out', kind: 'answer', by: 'human' }),
  msg(B, 'x2', 3 * HOUR, { dir: 'in', kind: 'question' }),
  msg(B, 'x3', 3 * HOUR, { dir: 'in', kind: 'question', needs_human: true }),
  // 처음 쓰는 흐름: A 는 연결 → 화면 → 질문 → 답, B 는 연결(글이 오감)까지와 질문 · 답.
  row(A, 11 * HOUR, 'session', { what: 'started' }),
  row(A, 10.5 * HOUR, 'peer', { what: 'connected' }),
  row(A, 10.2 * HOUR, 'viewer', { what: 'opened', ui_lang: 'ko-KR' }),
  row(B, 8 * HOUR, 'session', { what: 'started' }),
  // A 는 그날 세션 둘(s1, s2). 상대 셋: 같은 설치의 s2, 다른 설치 B 의 sB, 사건을 보낸 적 없는 세션.
  row(A, 2 * HOUR, 'peer', { what: 'session_open', sid: 's2', peer: 's1' }),
  row(A, 2 * HOUR, 'peer', { what: 'session_open', peer: 's2' }),
  row(A, 2 * HOUR, 'peer', { what: 'session_open', peer: 'sB' }),
  row(A, 2 * HOUR, 'peer', { what: 'session_open', peer: 'gone' }),
  row(B, 2 * HOUR, 'session', { what: 'started', sid: 'sB' }),
]

test('why people did not answer: each number is counted the way the dashboard says', () => {
  const s = summarize(ROWS, [], { days: 7, now: NOW })
  const w = s.why
  expect(w.tasks).toMatchObject({ created: { n: 4, installs: 2 }, answered: { n: 2, installs: 1 }, declined: { n: 1, installs: 1 }, waiting: { n: 1, installs: 1 }, ended: { n: 0 } })
  // 세 갈래
  expect(w.unseen).toMatchObject({ never_shown: { n: 0 }, not_shown: { n: 1, installs: 1 }, stale: { n: 0 }, reminded: { n: 1, installs: 1, reminders: 3 } })
  expect(w.hard).toMatchObject({ closed: { n: 1 }, came_back: { n: 2 }, declined: { n: 1, installs: 1 }, opened_source: { n: 1 } })
  expect(w.nofit).toMatchObject({ had_options: { n: 2, installs: 2 }, no_options: { n: 2, installs: 1 }, wrote: { n: 1 }, both: { n: 0 }, empty: { n: 1 } })
  // 답 없이 닫은 둘: 하나는 다시 뜬 창에서 1시간 뒤, 하나는 AI 대화에서 사람 표시 없이 10초 뒤.
  expect(w.after_close).toMatchObject({ n: 2, installs: 1 })
  const by = Object.fromEntries(w.after_close.by.map(x => [x.key, x]))
  expect(by.window).toMatchObject({ n: 1, median_ms: HOUR })
  expect(by.chat_ai).toMatchObject({ n: 1, median_ms: 10 * SEC })
  expect(w.after_close.by.reduce((n, x) => n + x.n, 0)).toBe(2)
  // 창이 뜬 뒤 닫히기까지: 2초(1~3초 칸), 20초(10초 뒤 칸). 못 띄운 것은 따로.
  expect(w.windows.by).toEqual([{ app: 'Claude Code', shown: 4, answered: 1, closed: [0, 1, 0, 1], closed_installs: 1, empty: 1, not_shown: 1, installs: 1 }])
  // 함께 기다림: A 에서 t2 가 생길 때 t1 이 기다리고 있었다. t3 때는 둘 다 끝나 있었다.
  expect(w.together).toMatchObject({ tasks: 4, times: 1, overlapped: 1, max: 2, installs: 1, max_by_install: { '1': 1, '2': 1 }, unknown_end: 1 })
  // 받은 질문: AI 몫 3(둘은 AI가 답함, 하나 남음). 사람 결정이 필요한 질문은 AI 몫에 넣지 않는다.
  expect(w.questions.ai).toMatchObject({ received: { n: 3, installs: 1 }, by_ai: { n: 2 }, by_human: { n: 0 }, waiting: { n: 1 } })
  expect(w.questions.human.received).toEqual({ n: 4, installs: 2 })
  // 결정한 뒤: 사람이 답한 둘 가운데 하나에 30초 만에 다음 글이 오고 합의로 끝났다.
  expect(w.after_decision).toMatchObject({ decided: { n: 2 }, got: { n: 1 }, median_ms: 30 * SEC, by_bin: [1, 0, 0, 0, 0], ended: { n: 1 }, silent: { n: 1 } })
  // AI가 스스로 답한 뒤 사람이 다시 답함
  expect(w.ai_then_human).toMatchObject({ ai: { n: 2, installs: 2 }, human_after: { n: 1, installs: 1 } })
  expect(Object.values(w.ai_then_human.daily).reduce((n, d) => n + d.human_after, 0)).toBe(1)
  // 처음 쓰는 흐름: 두 설치 모두 기간 안에 처음 보였다.
  expect(w.first_run).toMatchObject({ installs: 2, old_installs: 0, stopped_at_start: 0 })
  expect(w.first_run.steps.map(x => [x.key, x.reached, x.stopped])).toEqual([['connected', 2, 1], ['opened', 1, 1], ['question', 1, 0], ['answer', 1, 0]])
  expect(w.first_run.steps[0]!.median_ms).toBe(Math.round((0.5 * HOUR + HOUR) / 2))
  // 화면 언어는 화면을 연 사건에서만 센다. 비율 옆에 둘 설치 수도 함께 온다.
  expect(w.sessions).toEqual({ bins: ['1', '2~3', '4~6', '7+'], install_days: [0, 2, 0, 0], installs: [0, 2, 0, 0] })
  expect(w.with_whom).toEqual({ same: { n: 2, installs: 1 }, other: { n: 1, installs: 1 }, unknown: { n: 1, installs: 1 } })
  expect(w.viewer_opens).toEqual({ n: 1, installs: 1, install_days: 1, per_day_median: 1, per_day_max: 1 })
  expect(s.ui_lang).toEqual([{ value: 'ko-KR', events: 1, installs: 1 }])
  expect(s.prd.decided.installs).toBe(2)
  // 이름 · 글 · 대화 id 는 어디에도 없다.
  expect(JSON.stringify(w)).not.toMatch(/tht1|installA|"who"/)
})

test('an install first seen before the period is not in the first-run table, and nothing breaks with no rows', () => {
  const s = summarize(ROWS, [], { days: 7, now: NOW, firsts: { [A]: '2026-11-01T00:00:00.000Z', [B]: new Date(NOW - 8 * HOUR).toISOString() } })
  expect(s.why.first_run).toMatchObject({ installs: 1, old_installs: 1 })
  const empty = summarize([], [], { days: 7, now: NOW }).why
  expect(empty.tasks.created).toEqual({ n: 0, installs: 0 })
  expect(empty.after_close.by.length).toBe(9)
  expect(empty.windows.by).toEqual([])
  expect(empty.first_run.installs).toBe(0)
})
