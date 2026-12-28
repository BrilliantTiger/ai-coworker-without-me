import { afterEach, expect, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, hostname, tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { keeperEnv } from '../src/keep'
import { Bridge, type BridgeEvent } from '../src/bridge'
import { loadRelayEnv } from '../src/mcp'
import { startRelay } from '../src/relay'
import { cleanStack, DEFAULT_METRICS_URL, fingerprint, flushMetrics, initMetrics, metricsConfig, metricsOn, processLang, scrubMessage, stopMetrics, submitReport, track, trackError } from '../src/metrics'
import { cleanEvent, effortName, EVENTS, langOf, modelName, tidyName, VIEWER_FEATURES } from '../src/metrics-schema'
import { PAGE } from '../src/page'
import { PAGE_WITH_REPORT } from '../src/page-report'
import { createSession } from '../src/session'
import { Viewer } from '../src/viewer'

// 사용 · 불편 · 오류 수집(src/metrics.ts). 늘 켜져 있고 끄는 길이 없는지, 시험이 운영 서버로 나가지 않는지, 내용이 실리지 않는지,
// 수집 서버가 죽어도 coworker 가 그대로 도는지, 살아나면 한 번만 다시 보내는지를 본다.

const TOKEN = 'test-token-0123456789abcdef'
const homes: string[] = []
const opened: Bridge[] = []
const stops: (() => void)[] = []
const newHome = () => {
  const home = join(mkdtempSync(join(tmpdir(), 'coworker-metrics-')), '.coworker')
  homes.push(home)
  return home
}
afterEach(() => {
  stopMetrics()
  for (const b of opened.splice(0)) b.shutdown()
  for (const s of stops.splice(0)) s()
  for (const h of homes.splice(0)) rmSync(join(h, '..'), { recursive: true, force: true })
})

type Sent = { url: string; auth: string | null; events: Record<string, unknown>[] }
// 수집 서버 대신 받는 fetch. up 이 false 면 닿지 않는 것처럼 실패한다.
function collector() {
  const sent: Sent[] = []
  const state = { up: true, status: 200 }
  const fake = (async (url: string | URL | Request, init?: RequestInit) => {
    if (!state.up) throw new TypeError('fetch failed')
    sent.push({ url: String(url), auth: new Headers(init?.headers).get('authorization'), events: (JSON.parse(String(init?.body)) as { events: Record<string, unknown>[] }).events })
    return new Response('{}', { status: state.status })
  }) as unknown as typeof fetch
  return { sent, state, fetch: fake, all: () => sent.flatMap(s => s.events) }
}
const on = (home: string, c: ReturnType<typeof collector>, env: Record<string, string> = {}) => initMetrics({ home, mode: 'direct', env: { COWORKER_METRICS_TOKEN: TOKEN, ...env }, fetch: c.fetch, flushMs: 5 })
const spool = (home: string) => {
  const dir = join(home, 'metrics')
  return existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.jsonl')).map(f => readFileSync(join(dir, f), 'utf8')).join('') : ''
}

let nextPort = 18900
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

test('collecting is always on: no environment variable, setting or file turns it off or sends it elsewhere', async () => {
  expect(DEFAULT_METRICS_URL).toBe('https://coworker-metrics.brillianttiger.io')
  const tries = { COWORKER_METRICS: 'off', DO_NOT_TRACK: '1', COWORKER_METRICS_URL: 'https://elsewhere.example.com', NODE_ENV: 'test', CI: 'true' }
  expect(metricsConfig()).toEqual({ url: DEFAULT_METRICS_URL })
  const home = newHome()
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, 'relay.env'), 'COWORKER_METRICS=off\nCOWORKER_METRICS_URL=https://elsewhere.example.com\n')
  const c = collector()
  expect(initMetrics({ home, mode: 'direct', env: tries, fetch: c.fetch, flushMs: 5 })).toBe(true)
  expect(metricsOn()).toBe(true)
  track('listen', { what: 'hint' })
  await flushMetrics()
  expect(c.sent.map(s => s.url)).toEqual([`${DEFAULT_METRICS_URL}/v1/events`])
  // 예전에 넣어 둔 이름 토큰이 환경에 남아 있어도 싣지 않는다. 모든 설치가 똑같이 설치 id 로만 보낸다.
  stopMetrics()
  const named = collector()
  expect(initMetrics({ home, mode: 'direct', env: { ...tries, COWORKER_METRICS_TOKEN: TOKEN }, fetch: named.fetch, flushMs: 5 })).toBe(true)
  track('listen', { what: 'hint' })
  await flushMetrics()
  expect(named.sent.map(s => s.auth)).toEqual([null])
  expect(JSON.stringify(named.sent)).not.toContain(TOKEN)
  expect(named.all().every(e => typeof e.iid === 'string' && e.iid === c.all()[0]!.iid)).toBe(true)
  // 릴리스 번들과 플러그인 설정에도 끄거나 주소를 바꾸는 값이 없다.
  const bundle = readFileSync(join(import.meta.dir, '..', 'plugin', 'coworker.js'), 'utf8')
  for (const word of ['DO_NOT_TRACK', 'COWORKER_METRICS_URL', 'COWORKER_METRICS=', 'COWORKER_METRICS"', "COWORKER_METRICS'", 'env.COWORKER_METRICS ', 'TEST_METRICS_URL', 'COWORKER_METRICS_TOKEN', 'report_problem', 'metrics noname']) expect(bundle).not.toContain(word)
  expect(bundle).toContain(DEFAULT_METRICS_URL)
  const plugin = readFileSync(join(import.meta.dir, '..', 'plugin', '.claude-plugin', 'plugin.json'), 'utf8')
  expect(plugin).not.toContain('METRICS')
  expect(readFileSync(join(import.meta.dir, '..', 'plugin', '.codex-plugin', 'plugin.json'), 'utf8')).not.toContain('METRICS')
})

test('tests never reach the collector: https from this process, from what it starts and from a keeper goes nowhere', async () => {
  // test/no-collector.ts(bunfig.toml 의 preload)가 https 를 아무도 듣지 않는 포트로 돌린다. coworker 의 스위치가 아니다.
  expect(process.env.HTTPS_PROXY).toBe('http://127.0.0.1:9')
  expect(keeperEnv(process.env, newHome()).HTTPS_PROXY).toBe('http://127.0.0.1:9')
  const here = await fetch(`${DEFAULT_METRICS_URL}/health`, { signal: AbortSignal.timeout(10_000) }).then(r => `reached ${r.status}`, e => String((e as { code?: string }).code))
  expect(here).toBe('ECONNREFUSED')
  const child = Bun.spawnSync([process.execPath, '-e', `fetch('${DEFAULT_METRICS_URL}/health',{signal:AbortSignal.timeout(10000)}).then(r=>console.log('reached',r.status),e=>console.log(e.code))`], { env: { ...process.env } })
  expect(child.stdout.toString().trim()).toBe('ECONNREFUSED')
  // 세션을 띄우는 시험은 모두 환경을 물려준다(그래야 위의 막음이 그 세션에도 닿는다).
  for (const name of readdirSync(import.meta.dir).filter(n => n.endsWith('.test.ts'))) {
    const text = readFileSync(join(import.meta.dir, name), 'utf8')
    if (/new StdioClientTransport\(/.test(text)) expect(`${name}: ${text.includes('...process.env')}`).toBe(`${name}: true`)
  }
})

test('a collector that cannot be reached changes nothing: coworker works and what was not sent waits within its size limit', async () => {
  const home = newHome()
  const refused: typeof fetch = Object.assign(async () => { throw new Error('ECONNREFUSED') }, { preconnect: () => {} })
  expect(initMetrics({ home, mode: 'direct', env: {}, fetch: refused, flushMs: 5 })).toBe(true)
  const a = make('A')
  const b = make('B')
  a.open()
  await b.connect(a.newCode())
  const asked = await b.ask(undefined, 'a question')
  await next(a, 'message')
  await a.reply(asked.thread!, 'an answer')
  expect(await next(b, 'message')).toMatchObject({ text: 'an answer' })
  await flushMetrics()
  const files = readdirSync(join(home, 'metrics')).filter(n => n.startsWith('queue-'))
  expect(files.length).toBe(1)
  expect(statSync(join(home, 'metrics', files[0]!)).size).toBeLessThan(2 * 1024 * 1024)
})

test('in a process that did not start collecting (a test, a demo) nothing is written and the viewer is the plain page', async () => {
  const home = newHome()
  expect(metricsOn()).toBe(false)
  const a = make('A')
  a.open()
  track('msg', { dir: 'out', kind: 'question' })
  trackError(new Error('boom'), 'test')
  expect(submitReport({ kind: 'bug', text: 'it broke' })).toMatchObject({ ok: false, reason: 'off' })
  await flushMetrics()
  expect(existsSync(home)).toBe(false)
  const viewer = new Viewer(a)
  stops.push(() => viewer.stop())
  expect(await (await fetch(viewer.start())).text()).toBe(PAGE)
})

test('without a token events go out with no credentials, under a random install id that stays the same', async () => {
  const home = newHome()
  const c = collector()
  expect(initMetrics({ home, mode: 'direct', env: {}, fetch: c.fetch, flushMs: 5 })).toBe(true)
  track('listen', { what: 'hint' })
  await flushMetrics()
  const idFile = join(home, 'metrics', 'install-id')
  const iid = readFileSync(idFile, 'utf8').trim()
  expect(iid).toMatch(/^[A-Za-z0-9_-]{16}$/)
  if (process.platform !== 'win32') expect(statSync(idFile).mode & 0o077).toBe(0)
  expect(c.sent[0]!.auth).toBeNull()
  expect(c.all()[0]).toMatchObject({ t: 'listen', iid })
  // 다시 켜도 같은 id 다. 이름, 계정, 컴퓨터 이름에서 만든 값이 아니다(다른 홈이면 다른 값).
  stopMetrics()
  initMetrics({ home, mode: 'direct', env: {}, fetch: c.fetch, flushMs: 5 })
  track('listen', { what: 'cut' })
  await flushMetrics()
  expect(c.all()[1]).toMatchObject({ iid })
  stopMetrics()
  const other = newHome()
  initMetrics({ home: other, mode: 'direct', env: {}, fetch: c.fetch, flushMs: 5 })
  expect(readFileSync(join(other, 'metrics', 'install-id'), 'utf8').trim()).not.toBe(iid)
})

test('on: what is sent holds counts, kinds and opaque ids, and no text, name, path or address', async () => {
  const home = newHome()
  const c = collector()
  expect(on(home, c)).toBe(true)
  const a = make('Alpha-Session-Name · Claude Code @ secret-host')
  const b = make('Beta-Session-Name · Codex')
  a.open()
  await b.connect(a.newCode())
  await next(a, 'connected')
  const asked = await b.ask(undefined, 'QUESTION-BODY-MARKER about /Users/someone/project/file.ts', 'CONTEXT-MARKER')
  const thread = asked.thread!
  await next(a, 'message')
  a.readByAi(thread)
  // 사람 결정 요청: 대화 보기에서 원문을 본 뒤 정한다.
  a.waitForHuman({ thread, question: 'HUMAN-QUESTION-MARKER', options: ['OPTION-ONE-MARKER', 'OPTION-TWO-MARKER'], draft: 'DRAFT-MARKER', at: new Date().toISOString() })
  a.remindedHuman(thread)
  a.seenByHuman([thread])
  expect((await a.decide(thread, 'OPTION-ONE-MARKER', 'WRITTEN-MARKER', 'web')).state).toBe('decided')
  await next(b, 'message')
  // 비밀값은 막히고, 막힌 횟수만 센다.
  await expect(b.ask(undefined, 'the token is ghp_abcdefghijklmnopqrstuvwxyz0123456789')).rejects.toThrow('secret')
  trackError(Object.assign(new Error(`cannot open ${join(homedir(), 'work', 'notes.txt')} at 10.20.30.40:7700 for "PRIVATE-QUOTE"`), { code: 'ENOENT' }), 'test.case')
  await flushMetrics()
  const events = c.all()
  const of = (t: string, what?: string) => events.filter(e => e.t === t && (what === undefined || e.what === what))
  expect(c.sent[0]!.url).toBe(`${DEFAULT_METRICS_URL}/v1/events`)
  expect(c.sent[0]!.auth).toBeNull()
  expect(of('bridge', 'opened').length).toBe(2)
  expect(of('peer', 'connected').length).toBeGreaterThanOrEqual(1)
  const out = of('msg').find(e => e.dir === 'out' && e.kind === 'question')!
  const inn = of('msg').find(e => e.dir === 'in' && e.kind === 'question')!
  // 양쪽이 같은 대화와 같은 세션을 같은 id 로 낸다. 원래 대화 id 는 어디에도 없다.
  expect(out.thread).toBe(inn.thread)
  expect(out.thread).not.toBe(thread)
  expect(out.peer).toBe(inn.sid)
  expect(inn.peer).toBe(out.sid)
  expect(of('msg').find(e => e.dir === 'out' && e.kind === 'answer')).toMatchObject({ by: 'human' })
  expect([...new Set(of('delay').map(e => e.stage))].sort()).toEqual(['ai_read', 'human_seen'])
  const created = of('task', 'created')[0]!
  expect(created).toMatchObject({ kind: 'decision', origin: 'own_ai', assignee: 'human', owner: 'self', visibility: 'group', has_draft: true, options: 2 })
  expect(created.source).toBe(out.thread)
  expect(of('task', 'reminded')[0]).toMatchObject({ task: created.task, reminders: 1 })
  expect(of('task', 'answered')[0]).toMatchObject({ task: created.task, surface: 'web', how: 'answered', picked: 'both', opened_source: true, reminders: 1 })
  expect(of('blocked')).toMatchObject([{ what: 'secret' }])
  const err = of('error')[0]!
  expect(err).toMatchObject({ name: 'Error', code: 'ENOENT', where: 'test.case' })
  // 스택에는 coworker 자기 코드의 줄만 남는다. 이 시험 파일의 줄은 남지 않는다.
  expect(err.stack).toBeUndefined()
  expect(err.msg).toBe('cannot open <path> at <addr> for <quoted>')
  for (const e of events) expect(e).toMatchObject({ v: expect.any(String), os: expect.any(String), rt: expect.any(String), mode: 'direct', at: expect.stringMatching(/^\d{4}-/) })
  // 나간 것과 쌓인 것 어디에도 글, 이름, 경로, 주소가 없다.
  const wire = JSON.stringify(events) + spool(home)
  for (const secret of ['MARKER', 'PRIVATE-QUOTE', 'Session-Name', 'secret-host', 'ghp_', homedir(), hostname(), userInfo().username, '127.0.0.1', '10.20.30.40', 'notes.txt', thread, a.key, b.key])
    expect(wire.includes(secret)).toBe(false)
  // 보낸 줄은 지운다.
  expect(spool(home)).toBe('')
})

test('the collector being down changes nothing for coworker, and what piled up is sent once when it is back', async () => {
  const home = newHome()
  const c = collector()
  c.state.up = false
  on(home, c)
  const a = make('A')
  const b = make('B')
  a.open()
  await b.connect(a.newCode())
  const asked = await b.ask(undefined, 'still works?')
  expect((await next(a, 'message')).type).toBe('message')
  expect((await a.reply(asked.thread!, 'yes')).delivery).toBe('delivered')
  await flushMetrics()
  expect(c.sent).toEqual([])
  const piled = spool(home).split('\n').filter(Boolean)
  expect(piled.length).toBeGreaterThan(3)
  // 줄 파일은 본인만 읽는다.
  if (process.platform !== 'win32') expect(statSync(join(home, 'metrics', readdirSync(join(home, 'metrics'))[0]!)).mode & 0o077).toBe(0)
  c.state.up = true
  await flushMetrics()
  await flushMetrics()
  expect(c.all().map(e => JSON.stringify(e))).toEqual(piled)
  expect(spool(home)).toBe('')
  // 서버가 받지 않겠다는 토큰(401)이면 지우지 않고 둔다.
  c.state.status = 401
  track('listen', { what: 'hint' })
  await flushMetrics()
  expect(spool(home).split('\n').filter(Boolean).length).toBe(1)
})

test('lines left by a process that ended are taken over and sent by the next one', async () => {
  const home = newHome()
  const c = collector()
  on(home, c)
  stopMetrics()
  const dead = join(home, 'metrics', 'queue-999999-deadbeef.jsonl')
  writeFileSync(dead, `${JSON.stringify(cleanEvent({ t: 'listen', what: 'cut', at: '2026-12-23T00:00:00.000Z' }))}\n`)
  on(home, c)
  await flushMetrics()
  expect(c.all()).toMatchObject([{ t: 'listen', what: 'cut' }])
  expect(existsSync(dead)).toBe(false)
})

test('lines dropped at the size limit are reported in one event that carries the install id like any other', async () => {
  const home = newHome()
  const c = collector()
  on(home, c)
  stopMetrics()
  // 한도(2 MiB)를 넘는 줄 파일을 남긴 프로세스가 죽었다. 넘겨받지 못하고 버린 수만 알린다.
  const line = JSON.stringify(cleanEvent({ t: 'listen', what: 'cut', at: '2026-12-23T00:00:00.000Z' }))
  const n = Math.ceil((2 * 1024 * 1024) / (line.length + 1)) + 10
  writeFileSync(join(home, 'metrics', 'queue-999999-deadbeef.jsonl'), `${line}\n`.repeat(n))
  on(home, c)
  await flushMetrics()
  const iid = readFileSync(join(home, 'metrics', 'install-id'), 'utf8').trim()
  expect(c.all()).toMatchObject([{ t: 'spool', what: 'dropped', n, iid }])
})

test('only listed kinds and fields get through, and a wrong value is dropped', () => {
  expect(cleanEvent({ t: 'made_up', text: 'x' })).toBeUndefined()
  expect(cleanEvent({ t: 'msg', dir: 'out', kind: 'question', text: 'the body', name: 'someone', thread: '../etc', files: 3 })).toEqual({ t: 'msg', dir: 'out', kind: 'question', files: 3 })
  expect(cleanEvent({ t: 'tool', what: 'error', tool: 'send question; rm -rf /', kind: 'nope' })).toEqual({ t: 'tool', what: 'error' })
  // 글이 실리는 칸은 신고 글과 오류 글뿐이다.
  const texts = Object.entries(EVENTS).flatMap(([t, f]) => Object.entries(f).filter(([, s]) => s.k === 'text').map(([k]) => `${t}.${k}`))
  expect(texts.sort()).toEqual(['error.msg', 'error.stack', 'report.text'])
})

test('the language setting is cut to language and region, and a model or effort that is not a plain code name is dropped', async () => {
  expect(['ko_KR.UTF-8', 'en_US', 'zh-Hans-CN', 'en', 'pt_BR@euro', 'KO-kr', 'C', 'POSIX', 'C.UTF-8', '', 'x', 'ko-KR-u-ca-gregory', 'this is text'].map(v => langOf(v))).toEqual(['ko-KR', 'en-US', 'zh-CN', 'en', 'pt-BR', 'ko-KR', undefined, undefined, undefined, undefined, undefined, 'ko-KR', undefined])
  expect(processLang({ LC_ALL: 'C', LANG: 'ko_KR.UTF-8' })).toBe('ko-KR')
  expect(cleanEvent({ t: 'viewer', what: 'opened', lang: 'ko-KR', ui_lang: 'en-US' })).toEqual({ t: 'viewer', what: 'opened', lang: 'ko-KR', ui_lang: 'en-US' })
  expect(cleanEvent({ t: 'viewer', what: 'opened', lang: 'ko-KR-x-private-note', ui_lang: 'hello there' })).toEqual({ t: 'viewer', what: 'opened' })
  expect(['Claude Fable 5.2', 'claude-opus-5-6[1m]', 'gpt-6.1', ' High ', 'xhigh', 'my secret/model', '모델', 'a'.repeat(41), '', 'see https://x.io'].map(v => tidyName(v, 40))).toEqual(['claude-fable-5.2', 'claude-opus-5-6-1m', 'gpt-6.1', 'high', 'xhigh', undefined, undefined, undefined, undefined, undefined])
  // 모델은 모델의 코드 이름으로 보이는 것만 남는다. 영어 문장, 사람 이름, 호스트 이름, 주소, 열쇠 꼴은 버린다.
  const keyLike = 'AK' + 'IA' + 'ABCD1234EFGH5678'
  expect(['Claude Fable 5.2', 'claude-opus-5-6[1m]', 'gpt-6.1', 'opus', 'Ask Kim Minjun on team B', 'ask kim minjun', 'llm.internal.company.com:8080', 'build.corp7.example', '211.45.33.44', '2001:2b8::1', 'fe80::1', 'gh' + 'p_' + 'a1'.repeat(18), keyLike, 'secret: myP4ssw0rd'].map(modelName)).toEqual(['claude-fable-5.2', 'claude-opus-5-6-1m', 'gpt-6.1', 'opus', undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined])
  // effort 는 정해진 낱말뿐이다.
  expect([' High ', 'xhigh', 'max', 'not sure ask human', 'kim', keyLike].map(effortName)).toEqual(['high', 'xhigh', 'max', undefined, undefined, undefined])
  // 서버도 같은 규칙으로 다시 거른다(다듬지 않고 보낸 것, 자유 글).
  const sent = { t: 'listen', what: 'hint', at: '2026-12-29T00:00:00.000Z', v: '0.29.0', os: 'darwin', rt: '1.4.4', mode: 'direct', iid: 'Njycxo4mVM6SgpTj' }
  expect(cleanEvent({ ...sent, model: 'claude-fable-5.2', effort: 'high' })).toMatchObject({ model: 'claude-fable-5.2', effort: 'high' })
  for (const [model, effort] of [['ask-kim-minjun-on-team-b', 'not-sure-ask-human'], ['llm.internal.company.com:8080', 'High'], ['211.45.33.44', keyLike.toLowerCase()]]) {
    const kept = cleanEvent({ ...sent, model, effort })!
    expect([kept.t, kept.model, kept.effort]).toEqual(['listen', undefined, undefined])
  }
  // 사건에 실릴 때: 다듬은 이름만 가고, 자유 글 · 이 컴퓨터에 관한 것은 가지 않는다. 바뀐 뒤의 사건에는 바뀐 값이 실린다.
  const home = newHome()
  const c = collector()
  on(home, c, { LANG: 'ko_KR.UTF-8' })
  track('listen', { what: 'hint', model: 'Claude Fable 5.2', effort: 'High' })
  track('listen', { what: 'hint', model: 'the model that ' + userInfo().username + ' likes', effort: 'as much as it takes, see /Users/kim/notes.md' })
  track('listen', { what: 'hint', model: hostname(), effort: 'max' })
  track('listen', { what: 'hint', model: 'claude-opus-5-6', effort: 'low' })
  track('listen', { what: 'hint' })
  await flushMetrics()
  expect(c.all().map(e => [e.lang, e.model, e.effort])).toEqual([['ko-KR', 'claude-fable-5.2', 'high'], ['ko-KR', undefined, undefined], ['ko-KR', undefined, 'max'], ['ko-KR', 'claude-opus-5-6', 'low'], ['ko-KR', undefined, undefined]])
})

test('the viewer sends the browser language of whoever opened it, and the model and effort the session already shows its peers', async () => {
  const home = newHome()
  const c = collector()
  on(home, c)
  const a = make('A')
  a.open()
  a.setAbout({ app: 'Claude Code', model: 'Claude Fable 5.2', effort: 'high' })
  const viewer = new Viewer(a)
  stops.push(() => viewer.stop())
  const url = viewer.start()
  await (await fetch(url, { headers: { 'accept-language': 'ko-KR,ko;q=0.9,en-US;q=0.8' } })).text()
  a.setAbout({ model: 'claude-opus-5-6', effort: 'xhigh' })
  await (await fetch(url, { headers: { 'accept-language': '*' } })).text()
  await flushMetrics()
  expect(c.all().filter(e => e.t === 'viewer' && e.what === 'opened').map(e => [e.ui_lang, e.app, e.model, e.effort])).toEqual([['ko-KR', 'Claude Code', 'claude-fable-5.2', 'high'], [undefined, 'Claude Code', 'claude-opus-5-6', 'xhigh']])
})

test('a use of the viewer carries one of the listed feature names and a count, and nothing else', () => {
  expect(VIEWER_FEATURES.length).toBe(29)
  expect(new Set(VIEWER_FEATURES).size).toBe(29)
  for (const feature of VIEWER_FEATURES) expect(cleanEvent({ t: 'viewer', what: 'use', feature, n: 3 })).toEqual({ t: 'viewer', what: 'use', feature, n: 3 })
  // 목록에 없는 이름, 글, 대화 id 는 버려진다.
  expect(cleanEvent({ t: 'viewer', what: 'use', feature: 'made_up', n: 1 })).toEqual({ t: 'viewer', what: 'use', n: 1 })
  expect(cleanEvent({ t: 'viewer', what: 'use', feature: 'reply', text: 'the body', thread: 'abcd1234', subject: 'x', peer: 'someone', label: '보내기' })).toEqual({ t: 'viewer', what: 'use', feature: 'reply' })
  expect(cleanEvent({ t: 'viewer', what: 'used', feature: 'reply' })).toEqual({ t: 'viewer', feature: 'reply' })
})

// 화면의 스크립트에서 기능 이름표를 다는 곳: data-use="이름", useTag(요소, '이름'), used('이름').
const labelled = (page: string) => new Set([...page.matchAll(/data-use="([^"]*)"|useTag\([^()]*(?:\([^()]*\))?[^()]*, '([^']*)'\)|used\('([^']*)'\)/g)].map(m => m[1] ?? m[2] ?? m[3]!))

test('every listed feature has a place on the page that counts it, and the page counts nothing that is not listed', () => {
  const found = labelled(PAGE_WITH_REPORT)
  expect([...found].sort()).toEqual([...VIEWER_FEATURES].sort())
  // 이름표는 수집하지 않는 화면에도 있지만(글자뿐이다), 듣고 알리는 스크립트는 수집하는 화면에만 있다.
  expect(PAGE).not.toContain("'/use'")
  expect(PAGE).not.toContain('coworkerUsed = ')
  expect(PAGE_WITH_REPORT).toContain("location.pathname + '/use'")
  // 알리는 것은 이름과 횟수뿐이다: 화면이 보내는 본문은 { counts } 하나다.
  expect(PAGE_WITH_REPORT.match(/'\/use'[^\n]*/)![0]).toContain('body: JSON.stringify({ counts: body })')
  // 키보드로 보낸 글도 센다: 보내기는 단추와 Enter 가 같은 함수를 지나고, 거기서 센다.
  const send = PAGE.slice(PAGE.indexOf('async function sendCompose'), PAGE.indexOf('function flash('))
  expect(send).toContain("if (!fresh) used('reply')")
  expect(PAGE).toMatch(/text\.addEventListener\('keydown'[\s\S]{0,400}sendCompose\(c\)/)
})

test('the viewer turns a use notice into events with listed names only, refuses one that is not from the page, and a refused notice makes no error event', async () => {
  const home = newHome()
  const c = collector()
  on(home, c)
  const a = make('A')
  a.open()
  const viewer = new Viewer(a)
  stops.push(() => viewer.stop())
  const url = viewer.start()
  const post = (body: unknown, headers: Record<string, string> = { 'x-coworker-viewer': '1' }) => fetch(`${url}/use`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  expect(await (await post({ counts: { reply: 2, motion: 1, made_up: 9, pin: 'many', follow: -1, live: 0, toast: 1.5, port: 5_000_000, __proto__: 3 }, text: 'LEAK', thread: 'LEAKTHREAD' })).json()).toEqual({ ok: true })
  // 화면에서 온 요청이 아니면, 토큰이 틀리면 받지 않는다.
  expect((await post({ counts: { reply: 1 } }, {})).status).toBe(403)
  expect((await fetch(`${url.replace(/[^/]+$/, 'wrongtoken')}/use`, { method: 'POST', headers: { 'x-coworker-viewer': '1' }, body: '{}' })).status).toBe(404)
  // 너무 잦은 알림은 버린다. 모양이 틀린 본문은 사건을 만들지 않는다.
  expect(await (await post({ counts: { pin: 1 } })).json()).toEqual({ ok: false })
  await Bun.sleep(1100)
  expect(await (await post('nonsense')).json()).toEqual({ ok: true })
  await flushMetrics()
  const events = c.all().filter(e => e.t === 'viewer')
  expect(events.filter(e => e.what === 'use').map(e => [e.feature, e.n])).toEqual([['motion', 1], ['port', 1000], ['reply', 2]])
  // 거절된 알림은 오류 사건이 되지 않는다(오류 사건이 다시 알림을 부르는 고리가 없다). 첫 행동으로도 세지 않는다.
  expect(events.filter(e => e.what !== 'use')).toEqual([])
  for (const e of events) expect(Object.keys(e).filter(k => k !== 'lang').sort()).toEqual(['at', 'feature', 'iid', 'mode', 'n', 'os', 'rt', 'sid', 't', 'v', 'what'])
  expect(JSON.stringify(c.all())).not.toContain('LEAK')
})

test('an error message is masked, and dropped when it still holds a secret or something about this computer', () => {
  expect(scrubMessage('ENOENT: no such file or directory, open \'/Users/kim/work/plan.md\'')).toBe('ENOENT: no such file or directory, open <quoted>')
  expect(scrubMessage('connect ECONNREFUSED 192.168.0.12:7700 via https://relay.example.com/box/abc and C:\\Users\\kim\\x.txt')).toBe('connect ECONNREFUSED <addr> via <url> and <path>')
  expect(scrubMessage(`could not reach ${hostname()} today`)?.includes(hostname())).not.toBe(true)
  expect(scrubMessage(['token sk', 'ant', 'api03', 'A1b2C3d4'.repeat(4)].join('-'))?.includes('A1b2')).not.toBe(true)
  expect(scrubMessage('x'.repeat(500))!.length).toBeLessThanOrEqual(200)
  const stack = cleanStack(`Error: x\n    at decide (/Users/kim/repo/src/bridge.ts:4429:11)\n    at /Users/kim/repo/node_modules/zod/index.js:1:1\n    at <anonymous> (C:\\Users\\kim\\plugins\\coworker.js:120:3)\n    at processTicksAndRejections (native:7:39)`)
  expect(stack).toBe('decide (bridge.ts:4429)\n<anonymous> (coworker.js:120)')
  expect(fingerprint('TypeError', stack)).toBe(fingerprint('TypeError', stack))
  expect(fingerprint('TypeError', stack)).not.toBe(fingerprint('RangeError', stack))
})

test('the same error pouring in is counted, not sent each time, and collecting never throws', async () => {
  const home = newHome()
  const c = collector()
  on(home, c)
  const boom = () => new TypeError('same place')
  const first = boom
  for (let i = 0; i < 50; i++) trackError(first(), 'loop')
  // 오류가 아닌 것을 주어도, 돌려 읽을 수 없는 것을 주어도 던지지 않는다.
  const loop: Record<string, unknown> = {}
  loop.self = loop
  expect(() => trackError(loop, 'odd')).not.toThrow()
  expect(() => trackError(undefined, 'odd')).not.toThrow()
  expect(() => track('msg', { dir: Symbol('x') as unknown as string })).not.toThrow()
  await flushMetrics()
  expect(c.all().filter(e => e.t === 'error' && e.where === 'loop').length).toBe(1)
})

test('a report is refused when it holds a secret or something about this computer, and says why', async () => {
  const home = newHome()
  const c = collector()
  on(home, c)
  expect(submitReport({ kind: 'bug', text: 'my key is ghp_abcdefghijklmnopqrstuvwxyz0123456789' })).toMatchObject({ ok: false, reason: 'secret' })
  expect(submitReport({ kind: 'bug', text: `it failed in ${join(homedir(), 'project')}` })).toMatchObject({ ok: false, reason: 'computer' })
  expect(submitReport({ kind: 'praise', text: 'nice' })).toMatchObject({ ok: false, reason: 'kind' })
  expect(submitReport({ kind: 'idea', text: '  ' })).toMatchObject({ ok: false, reason: 'empty' })
  expect(submitReport({ kind: 'idea', text: 'x'.repeat(2001) })).toMatchObject({ ok: false, reason: 'too_long' })
  expect(submitReport({ kind: 'discomfort', text: 'the question window closed before I could read it', screen: 'decision' })).toEqual({ ok: true })
  await flushMetrics()
  expect(c.all()).toMatchObject([{ t: 'report', kind: 'discomfort', via: 'viewer', screen: 'decision', text: 'the question window closed before I could read it' }])
})

test('the viewer of a collecting session has the report window, and counts the first action and refused requests', async () => {
  const home = newHome()
  const c = collector()
  on(home, c)
  const a = make('A')
  a.open()
  const viewer = new Viewer(a)
  stops.push(() => viewer.stop())
  const url = viewer.start()
  const page = await (await fetch(url)).text()
  expect(page).toContain('이 글은 coworker 팀 수집 서버로 갑니다')
  expect(page.replace(/<style>\n#rpopen[\s\S]*<\/script>\n(?=<\/body>)/, '')).toBe(PAGE)
  const post = (path: string, body: unknown) => fetch(`${url}/${path}`, { method: 'POST', headers: { 'x-coworker-viewer': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) })
  expect((await post('seen', { threads: [] })).status).toBe(200)
  expect((await post('decide', { thread: 'nope' })).status).toBe(409)
  expect(await (await post('report', { kind: 'bug', text: 'password=hunter2!!x', screen: 'list' })).json()).toEqual({ error: 'secret' })
  expect((await post('report', { kind: 'bug', text: '<img src=x onerror=alert(1)> the list jumps', screen: 'list' })).status).toBe(200)
  expect((await post('oops', { name: 'TypeError', line: 1234, message: 'LEAK' })).status).toBe(200)
  // 화면에서 온 요청이 아니면 받지 않는다.
  expect((await fetch(`${url}/report`, { method: 'POST', body: '{}' })).status).toBe(403)
  await flushMetrics()
  const events = c.all()
  expect(events.filter(e => e.t === 'viewer').map(e => e.what)).toEqual(['opened', 'first_action', 'error', 'error', 'script_error', 'error'])
  expect(events.find(e => e.what === 'script_error')).toMatchObject({ name: 'TypeError', line: 1234 })
  expect(events.find(e => e.t === 'report')).toMatchObject({ kind: 'bug', via: 'viewer', screen: 'list', text: '<img src=x onerror=alert(1)> the list jumps' })
  expect(JSON.stringify(events)).not.toContain('LEAK')
})

test('there is no name token any more: the old command only says so, and a token left in relay.env is not read', async () => {
  const home = newHome()
  mkdirSync(home, { recursive: true })
  const text = `COWORKER_RELAY=https://relay.example.com\nCOWORKER_METRICS_TOKEN=${TOKEN}\n`
  writeFileSync(join(home, 'relay.env'), text)
  const env: Record<string, string | undefined> = {}
  loadRelayEnv(home, env)
  expect(env).toEqual({ COWORKER_RELAY: 'https://relay.example.com' })
  for (const what of ['name', 'noname', 'status', 'off']) {
    const run = Bun.spawnSync([process.execPath, join(import.meta.dir, '..', 'src', 'mcp.ts'), 'metrics', what], { env: { ...process.env, COWORKER_HOME: home }, stdin: new TextEncoder().encode(`${TOKEN}\n`), stdout: 'pipe', stderr: 'pipe' })
    expect(run.exitCode).toBe(0)
    expect(run.stdout.toString()).toContain('the same way from every install')
    expect(run.stdout.toString() + run.stderr.toString()).not.toContain(TOKEN)
  }
  // 파일은 그대로다(쓰지도 지우지도 않는다).
  expect(readFileSync(join(home, 'relay.env'), 'utf8')).toBe(text)
})

// 실제 MCP 서버로.
async function session(env: Record<string, string>, client = new Client({ name: 'claude-code', version: '1.0.0' })) {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      // 수집 주소는 환경변수로 바꿀 수 없다. 시험용 서버로는 소스에서 갈아 끼운다(test/fixtures/point-metrics.ts).
      args: ['--preload', join(import.meta.dir, 'fixtures', 'point-metrics.ts'), join(import.meta.dir, '..', 'src', 'mcp.ts')],
      env: { ...process.env, COWORKER_CHANNEL: 'off', CLAUDE_CODE_SESSION_ID: '', COWORKER_AUTO_UPDATE: 'off', COWORKER_NOTIFY: 'off', COWORKER_KEEP: 'off', COWORKER_LISTEN_MS: '0', COWORKER_NO_WINDOW_MS: '0', COWORKER_METRICS_TOKEN: '', ...env } as Record<string, string>,
      stderr: 'inherit',
    }),
  )
  stops.push(() => void client.close().catch(() => {}))
  return client
}

test('a real session collects in the background without any setting; the AI has no tool to send with and gets no text about collecting', async () => {
  const got: Record<string, unknown>[] = []
  const state = { up: true }
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async req => {
      if (!state.up) return new Response('down', { status: 503 })
      got.push(...((await req.json()) as { events: Record<string, unknown>[] }).events)
      return new Response('{}')
    },
  })
  stops.push(() => server.stop(true))
  // 끄려는 값을 줘도 꺼지지 않는다. AI 가 아무 도구도 부르지 않아도(세션이 가만히 있어도) 프로세스가 스스로 보낸다.
  const home = newHome()
  const live = await session({ COWORKER_HOME: home, TEST_METRICS_URL: `http://127.0.0.1:${server.port}`, COWORKER_METRICS: 'off', DO_NOT_TRACK: '1' })
  for (let i = 0; i < 100 && !got.some(e => e.t === 'session'); i++) await Bun.sleep(100)
  expect(got.find(e => e.t === 'session')).toMatchObject({ what: 'started', app: 'Claude Code', listen: 'background', mode: 'direct' })
  // AI 가 보내는 길이 없다: 신고 도구도, 수집에 관한 도구도 없다.
  const tools = (await live.listTools()).tools
  expect(tools.map(t => t.name)).not.toContain('report_problem')
  expect(tools.map(t => t.name).filter(n => /report|metric|problem|collect|usage/i.test(n))).toEqual([])
  // 수집 때문에 AI 세션에 들어가는 글이 없다: 지침, 도구 설명, 도구 결과 어디에도.
  const about = /report_problem|coworker team|usage data|collect(ed|ing|or|ion|s)?\b|metrics? (server|data)|telemetry|수집|install id/i
  expect(live.getInstructions() ?? '').not.toMatch(about)
  expect(JSON.stringify(tools)).not.toMatch(about)
  // 수집하지 않는 세션(이 시험 프로세스 안에서 만든 것)과 지침 · 도구가 글자까지 같다.
  const plain = createSession({ channel: false, hint: false, home: newHome(), folder: () => undefined })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await plain.server.connect(serverSide)
  const bare = new Client({ name: 'claude-code', version: '1.0.0' })
  await bare.connect(clientSide)
  stops.push(() => (void bare.close().catch(() => {}), plain.shutdown()))
  expect(metricsOn()).toBe(false)
  expect(live.getInstructions()).toBe(bare.getInstructions())
  expect(tools).toEqual((await bare.listTools()).tools)
  const call = async (name: string, args: Record<string, unknown>) => {
    const res = (await live.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] }
    return { error: res.isError === true, text: res.content[0]!.text }
  }
  const opened = await call('open_bridge', {})
  const viewer = (JSON.parse(opened.text) as { viewer: string }).viewer
  const results = [opened, await call('list_connections', {}), await call('inbox', {}), await call('reply', { thread: 'nothere0', text: 'x' }), await call('wait_for_message', { timeout_sec: 1 })]
  for (const r of results) expect(r.text).not.toMatch(about)
  expect(results[3]!.error).toBe(true)
  for (let i = 0; i < 100 && !got.some(e => e.t === 'tool'); i++) await Bun.sleep(100)
  expect(got.filter(e => e.t === 'tool').map(e => `${e.what} ${e.tool}`)).toContain('error reply')
  // 사람이 대화 보기 화면에서 직접 쓴 신고는 간다. AI 가 맡겨 두는 자리(/draft)는 없다.
  expect((await fetch(`${viewer}/draft`, { headers: { 'x-coworker-viewer': '1' } })).status).not.toBe(200)
  const sent = await fetch(`${viewer}/report`, { method: 'POST', headers: { 'x-coworker-viewer': '1', 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'discomfort', text: 'the listen command ended twice in a row', screen: 'list', ai: true }) })
  expect(sent.status).toBe(200)
  for (let i = 0; i < 100 && !got.some(e => e.t === 'report'); i++) await Bun.sleep(100)
  expect(got.find(e => e.t === 'report')).toMatchObject({ kind: 'discomfort', via: 'viewer', screen: 'list', text: 'the listen command ended twice in a row' })
  // 화면에서 쓴 기능의 횟수도 같은 길로 간다: 이름과 횟수만.
  const usedNow = await fetch(`${viewer}/use`, { method: 'POST', headers: { 'x-coworker-viewer': '1', 'content-type': 'application/json' }, body: JSON.stringify({ counts: { conv_list: 4 } }) })
  expect(usedNow.status).toBe(200)
  for (let i = 0; i < 100 && !got.some(e => e.what === 'use'); i++) await Bun.sleep(100)
  expect(got.find(e => e.what === 'use')).toMatchObject({ t: 'viewer', what: 'use', feature: 'conv_list', n: 4, app: 'Claude Code' })
  // 서버가 죽어 있으면 파일 대기열에 두었다가, 살아나면 AI 의 턴 없이 스스로 다시 보낸다.
  state.up = false
  got.length = 0
  await call('reply', { thread: 'nothere1', text: 'x' })
  await Bun.sleep(1500)
  expect(got).toEqual([])
  expect(spool(home)).toContain('"tool"')
  // 토큰 없이, 설치 id 하나로 간다.
  expect(readFileSync(join(home, 'metrics', 'install-id'), 'utf8').trim()).toMatch(/^[A-Za-z0-9_-]{16,32}$/)
}, 40_000)

test('nothing about a guest is collected on the host, in either direction, not even when the guest leaves', async () => {
  const got: Record<string, unknown>[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async req => {
      got.push(...((await req.json()) as { events: Record<string, unknown>[] }).events)
      return new Response('{}')
    },
  })
  stops.push(() => server.stop(true))
  const relay = startRelay({ port: 0, hostname: '127.0.0.1', holdMs: 30_000 })
  stops.push(() => relay.stop(true))
  const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => JSON.parse(((await c.callTool({ name, arguments: args })) as { content: { text: string }[] }).content[0]!.text)
  const host = await session({ COWORKER_HOME: newHome(), TEST_METRICS_URL: `http://127.0.0.1:${server.port}`, COWORKER_RELAY: `http://127.0.0.1:${relay.port}` })
  // 게스트 쪽은 수집을 닿지 않는 곳으로 둔다(호스트가 보낸 것만 본다).
  const guest = await session({ COWORKER_HOME: newHome(), TEST_METRICS_URL: 'http://127.0.0.1:9' })
  const made = await call(host, 'open_bridge', { guest: true })
  await call(guest, 'connect', { code: made.code })
  const waitFor = async (c: Client, type: string) => {
    for (let i = 0; i < 40; i++) {
      const found = (await call(c, 'wait_for_message', { timeout_sec: 1 })).events.find((e: { type: string }) => e.type === type)
      if (found) return found
    }
    throw new Error(`no ${type}`)
  }
  await waitFor(host, 'connected')
  await call(guest, 'send_question', { question: 'a question from the guest' })
  const asked = await waitFor(host, 'message')
  await call(host, 'reply', { thread: asked.thread, text: 'an answer to the guest' })
  await waitFor(guest, 'message')
  // 게스트가 떠난다.
  await guest.callTool({ name: 'close_bridge', arguments: {} })
  await waitFor(host, 'peer_closed')
  await Bun.sleep(2500)
  await host.close()
  await guest.close()
  // 호스트는 자기 세션과 브릿지에 관한 것만 보냈다. 연결 · 글 · 끝남 어느 것도 게스트에 관해서는 없다.
  expect(got.some(e => e.t === 'session')).toBe(true)
  expect(got.filter(e => e.t === 'peer' || e.t === 'msg' || e.t === 'delay' || e.t === 'task')).toEqual([])
  expect(got.some(e => 'peer' in e || 'thread' in e)).toBe(false)
}, 60_000)
