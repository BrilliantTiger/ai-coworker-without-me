import { afterEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Bridge, type BridgeEvent } from '../src/bridge'
import { flushMetrics, initMetrics, noteSession, noteSurvey, stopMetrics, surveyPending } from '../src/metrics'
import { cleanEvent, convBin, SURVEY, SURVEY_KEYS, VIEWER_COUNTS } from '../src/metrics-schema'
import { PAGE } from '../src/page'
import { PAGE_WITH_REPORT, PAGE_WITH_SURVEY } from '../src/page-report'
import { draftUse, windowAnswer } from '../src/text'
import { Viewer } from '../src/viewer'

// 0.30.0 에 더한 수집(2026-12-29): 추천 답을 어떻게 보냈나, 화면이 센 그 밖의 횟수, 화면을 연 때의 모습, 머문 시간, 접근키를 만들고 쓴 것,
// 켜 둔 세션 수, 화면 안 카드의 한 물음. 정해진 이름 · 횟수 · 구간만 가는지, 한 설치에 한 번인지를 본다.

const homes: string[] = []
const opened: Bridge[] = []
const stops: (() => void)[] = []
const newHome = () => {
  const home = join(mkdtempSync(join(tmpdir(), 'coworker-metrics-more-')), '.coworker')
  homes.push(home)
  return home
}
afterEach(() => {
  stopMetrics()
  for (const b of opened.splice(0)) b.shutdown()
  for (const s of stops.splice(0)) s()
  for (const h of homes.splice(0)) rmSync(join(h, '..'), { recursive: true, force: true })
})
function collector() {
  const events: Record<string, unknown>[] = []
  const fake = (async (_url: string | URL | Request, init?: RequestInit) => {
    events.push(...(JSON.parse(String(init?.body)) as { events: Record<string, unknown>[] }).events)
    return new Response('{}', { status: 200 })
  }) as unknown as typeof fetch
  return { events, fetch: fake }
}
const on = (home: string, c: ReturnType<typeof collector>) => initMetrics({ home, mode: 'direct', env: {}, fetch: c.fetch, flushMs: 5 })
let nextPort = 19400
function make(name: string) {
  const start = nextPort
  nextPort += 10
  const b = new Bridge({ name, ports: [start, start + 9], addrs: () => ['127.0.0.1'], retryMs: 50, connectTimeoutMs: 500 })
  opened.push(b)
  return b
}
async function next(b: Bridge, type: BridgeEvent['type']) {
  for (let i = 0; i < 20; i++) {
    const found = (await b.wait(200)).find(e => e.type === type)
    if (found) return found
  }
  throw new Error(`no ${type} event`)
}

test('an answer from the question window gets its line breaks back, and a draft is told apart as kept, edited or rewritten', () => {
  expect(windowAnswer('가\uFFFD나\uFFFD\uFFFD다', '가\n나\n\n다')).toBe('가\n나\n\n다')
  expect(windowAnswer('a\r\nb\rc\u2028d\u2029e')).toBe('a\nb\nc\nd\ne')
  // 답안에 원래 그 글자가 있었으면 건드리지 않는다.
  expect(windowAnswer('깨진 글자 \uFFFD 를 그대로 옮깁니다', '깨진 글자 \uFFFD 를 그대로 옮깁니다')).toBe('깨진 글자 \uFFFD 를 그대로 옮깁니다')
  // 여러 줄 답안을 미리 채운 창이 아니면(답안이 없거나 한 줄) 사람이 적은 그 글자를 줄바꿈으로 바꾸지 않는다.
  expect(windowAnswer('출력에 \uFFFD 문자가 나옵니다')).toBe('출력에 \uFFFD 문자가 나옵니다')
  expect(windowAnswer('출력에 \uFFFD 문자가 나옵니다', '한 줄 답안')).toBe('출력에 \uFFFD 문자가 나옵니다')
  const draft = '11개 항목을 22일 오전에 넘겨받고, 비밀값 교체는 23일 18시까지 끝내겠습니다.'
  expect(draftUse(draft, `  ${draft}\n`)).toBe('kept')
  expect(draftUse('첫 줄\n둘째 줄', '첫 줄 둘째 줄')).toBe('kept')
  expect(draftUse(draft, draft.replace('23일', '24일'))).toBe('edited')
  expect(draftUse(draft, '이번 주에는 어렵습니다. 다음 주 월요일에 다시 이야기합시다.')).toBe('rewritten')
})

test('how the drafted answer was used goes with the decision as one word; making and using an access key is counted without the key', async () => {
  const home = newHome()
  const c = collector()
  expect(on(home, c)).toBe(true)
  const a = make('A')
  const b = make('B')
  a.open()
  const unused = a.makeCode({ private: true })
  expect(a.dropCode(unused.token)).toBe(true)
  const code = a.newCode()
  await b.connect(code)
  await next(a, 'connected')
  const draft = 'DRAFT-MARKER 월요일 10시에 배포하고 화요일에 확인합니다.'
  const decide = async (picked: string | undefined, written: string | undefined, withDraft = true) => {
    const thread = (await b.ask(undefined, 'QUESTION-MARKER'))!.thread!
    await next(a, 'message')
    a.waitForHuman({ thread, question: 'HUMAN-MARKER', options: ['OPTION-MARKER'], ...(withDraft ? { draft } : {}), at: new Date().toISOString() })
    expect((await a.decide(thread, picked, written, 'web')).state).toBe('decided')
    await next(b, 'message')
  }
  await decide(undefined, draft)
  await decide(undefined, draft.replace('10시', '11시'))
  await decide(undefined, 'WRITTEN-MARKER 전혀 다른 답을 새로 씁니다.')
  await decide('OPTION-MARKER', draft)
  await decide('OPTION-MARKER', undefined, false)
  await flushMetrics()
  const of = (t: string, what: string) => c.events.filter(e => e.t === t && e.what === what)
  expect(of('task', 'answered').map(e => [e.has_draft, e.picked, e.draft_use])).toEqual([
    [true, 'written', 'kept'],
    [true, 'written', 'edited'],
    [true, 'written', 'rewritten'],
    [true, 'option', 'option'],
    [false, 'option', undefined],
  ])
  expect(of('key', 'made').map(e => e.kind)).toEqual(['private', 'group'])
  expect(of('key', 'dropped').map(e => e.kind)).toEqual(['private'])
  expect(of('key', 'used')).toMatchObject([{ kind: 'group', ms: expect.any(Number) }])
  const wire = JSON.stringify(c.events)
  for (const secret of ['MARKER', code, unused.code, unused.token]) expect(wire.includes(secret)).toBe(false)
})

test('the viewer turns what the page counted into events with listed names, bins and times only', async () => {
  const home = newHome()
  const c = collector()
  on(home, c)
  const a = make('A')
  a.open()
  const viewer = new Viewer(a)
  stops.push(() => viewer.stop())
  const url = viewer.start()
  const post = (path: string, body: unknown, headers: Record<string, string> = { 'x-coworker-viewer': '1' }) => fetch(`${url}/${path}`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  expect(
    await (
      await post('note', {
        counts: { find: 2, follow_jump: 1, seen_idle: 3, made_up: 9, open_conv: 'many', live_lost: -1 },
        state: { width: 'narrow', follow: false, motion: true, px: 1234, title: 'LEAK' },
        first: { ms: 4200, input: 'wheel', target: 'LEAK' },
        fg: 125,
        text: 'LEAK',
        thread: 'LEAKTHREAD',
      })
    ).json(),
  ).toEqual({ ok: true })
  expect((await post('note', { counts: { find: 1 } }, {})).status).toBe(403)
  // 너무 잦은 알림은 버린다.
  expect(await (await post('note', { counts: { find: 1 } })).json()).toEqual({ ok: false })
  // 화면 서버가 멈추면 그때까지 앞에 있던 시간을 한 번의 머묾으로 보낸다.
  viewer.stop()
  await flushMetrics()
  const events = c.events.filter(e => e.t === 'viewer')
  expect(events.filter(e => e.what === 'count').map(e => [e.key, e.n])).toEqual([['follow_jump', 1], ['find', 2], ['seen_idle', 3]])
  expect(events.filter(e => e.what === 'state')).toMatchObject([{ width: 'narrow', follow: false, motion: true, convs: '0' }])
  expect(events.filter(e => e.what === 'first_input')).toMatchObject([{ input: 'wheel', ms: 4200 }])
  expect(events.filter(e => e.what === 'visit')).toMatchObject([{ min: 2 }])
  expect(events.filter(e => e.what === 'error')).toEqual([])
  const wire = JSON.stringify(c.events)
  for (const leak of ['LEAK', '"px"', 'made_up']) expect(wire.includes(leak)).toBe(false)
  // 목록에 없는 이름과 값은 스키마에서도 버려진다.
  expect(cleanEvent({ t: 'viewer', what: 'count', key: 'made_up', n: 1 })).toEqual({ t: 'viewer', what: 'count', n: 1 })
  expect(cleanEvent({ t: 'viewer', what: 'state', width: '1280px', convs: '7' })).toEqual({ t: 'viewer', what: 'state' })
  expect([0, 1, 2, 3, 5, 6, 10, 11, 20, 21, 50, 51].map(convBin)).toEqual(['0', '1-2', '1-2', '3-5', '3-5', '6-10', '6-10', '11-20', '11-20', '21-50', '21-50', '51+'])
})

test('the one-question card: listed choices only, once per install, shown only until it is answered or closed', async () => {
  const home = newHome()
  const c = collector()
  // 수집하지 않는 프로세스에는 카드가 없다.
  expect(surveyPending()).toBe(false)
  on(home, c)
  const a = make('A')
  a.open()
  const viewer = new Viewer(a)
  stops.push(() => viewer.stop())
  const url = viewer.start()
  const page = async () => await (await fetch(url)).text()
  const post = (body: unknown) => fetch(`${url}/survey`, { method: 'POST', headers: { 'x-coworker-viewer': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json())
  expect(await page()).toContain('var SURVEY_ON = true')
  expect(await post({ what: 'shown' })).toEqual({ ok: true })
  expect(await post({ what: 'shown' })).toEqual({ ok: false })
  // 정해진 보기의 키가 아니면, 글이면 받지 않는다.
  expect(await post({ what: 'answered', choice: 'astronaut' })).toEqual({ ok: false })
  expect(await post({ what: 'answered', choice: '저는 LEAK 일을 합니다' })).toEqual({ ok: false })
  expect(await post({ what: 'answered', text: 'LEAK' })).toEqual({ ok: false })
  expect(await page()).toContain('var SURVEY_ON = true')
  expect(await post({ what: 'answered', choice: 'dev', text: 'LEAK' })).toEqual({ ok: true })
  // 잘못 눌렀으면 곧바로 다시 고를 수 있다. 같은 보기를 다시 누른 것은 세지 않는다.
  expect(await post({ what: 'answered', choice: 'dev' })).toEqual({ ok: false })
  expect(await post({ what: 'answered', choice: 'pm' })).toEqual({ ok: true })
  // 답한 뒤에는 닫음도 보임도 받지 않고, 화면은 카드 없이 내려간다. 다른 세션(같은 설치)도 같다.
  expect(await post({ what: 'closed' })).toEqual({ ok: false })
  expect(await page()).toContain('var SURVEY_ON = false')
  expect(surveyPending()).toBe(false)
  await flushMetrics()
  expect(c.events.filter(e => e.t === 'survey').map(e => [e.what, e.q, e.choice])).toEqual([['shown', 'job', undefined], ['answered', 'job', 'dev'], ['answered', 'job', 'pm']])
  expect(JSON.stringify(c.events)).not.toContain('LEAK')
  // 닫은 설치: 다시 뜨지 않고, 그 뒤의 답은 받지 않는다.
  stopMetrics()
  const other = newHome()
  on(other, c)
  expect(surveyPending()).toBe(true)
  expect(noteSurvey('closed', undefined)).toBe(true)
  expect(surveyPending()).toBe(false)
  expect(noteSurvey('answered', 'dev')).toBe(false)
  expect(noteSurvey('closed', undefined)).toBe(false)
})

test('the card is in the collecting page only, has no text box, and the plain page does not report anything', () => {
  expect(PAGE).not.toContain("'/note'")
  expect(PAGE).not.toContain("'/survey'")
  expect(PAGE).not.toContain('coworkerNoted = ')
  expect(PAGE_WITH_REPORT).toContain('var SURVEY_ON = false')
  expect(PAGE_WITH_SURVEY).toContain('var SURVEY_ON = true')
  expect(PAGE_WITH_SURVEY.replace('var SURVEY_ON = true', 'var SURVEY_ON = false')).toBe(PAGE_WITH_REPORT)
  const card = PAGE_WITH_SURVEY.slice(PAGE_WITH_SURVEY.indexOf('var SURVEY_ON'))
  expect(card).not.toMatch(/textarea|make\('input'|showModal|<dialog/)
  for (const choice of SURVEY.choices) expect(card).toContain(JSON.stringify(choice))
  expect(SURVEY_KEYS.length).toBe(new Set(SURVEY_KEYS).size)
  // 화면이 세는 이름은 목록에 있는 것뿐이다.
  const script = PAGE_WITH_REPORT.slice(PAGE_WITH_REPORT.indexOf("'/note'") - 3000)
  const bumped = [...script.matchAll(/bump\((?:[^()']*\? )?'([a-z_0-9]+)'/g)].map(m => m[1]!).concat([...script.matchAll(/[?:] '([a-z_0-9]+)'/g)].map(m => m[1]!)).filter(k => /^(seen|open|follow|live|find)/.test(k))
  for (const key of bumped) expect(VIEWER_COUNTS as readonly string[]).toContain(key)
  for (const key of ['key_issue', 'rename', 'report', 'new_conv']) expect(script).toContain(`('${key}', `)
})

test('the sessions kept on at once are counted from marker files, once an hour for the whole install', async () => {
  const home = newHome()
  const c = collector()
  on(home, c)
  const dir = join(home, 'metrics', 'live')
  mkdirSync(dir, { recursive: true })
  // 같은 설치의 다른 세션 둘이 켜져 있다(표시 파일). 이름은 프로세스 번호와 난수뿐이고 내용은 AI 도구의 갈래 한 낱말이다.
  writeFileSync(join(dir, '111-aaaaaa'), 'codex')
  writeFileSync(join(dir, '222-bbbbbb'), 'claude')
  const hour = 60 * 60_000
  noteSession({ app: 'Claude Code' }, () => 500 * hour + 1000)
  // 같은 시간 안에는 다시 세지 않는다.
  noteSession({ app: 'Claude Code' }, () => 500 * hour + 2000)
  await flushMetrics()
  expect(c.events.filter(e => e.t === 'install')).toMatchObject([{ what: 'sessions', sessions: 3, claude: 2, codex: 1 }])
  expect(readdirSync(dir).filter(f => f.startsWith('.hour-'))).toEqual(['.hour-500'])
  // 한 프로세스의 세션 둘은 표시도 둘이다(앱 모드). 끝난 세션의 것만 지워진다.
  const mine = () => readdirSync(dir).filter(f => !f.startsWith('.') && !/^(111|222)-/.test(f))
  expect(mine().length).toBe(2)
  const stopThird = noteSession({ app: 'Codex' }, () => 500 * hour + 3000)
  expect(mine().length).toBe(3)
  stopThird()
  stopThird()
  expect(mine().length).toBe(2)
  stopMetrics()
  // 끝난 세션은 자기 표시를 지운다.
  expect(existsSync(dir) ? readdirSync(dir).filter(f => !f.startsWith('.') && !/^(111|222)-/.test(f)) : []).toEqual([])
})
