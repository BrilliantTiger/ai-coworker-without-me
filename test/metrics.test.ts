import { afterEach, expect, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, hostname, tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { Bridge, type BridgeEvent } from '../src/bridge'
import { loadRelayEnv } from '../src/mcp'
import { cleanStack, fingerprint, flushMetrics, initMetrics, metricsCommand, metricsConfig, metricsOn, scrubMessage, stopMetrics, submitReport, track, trackError } from '../src/metrics'
import { cleanEvent, EVENTS } from '../src/metrics-schema'
import { PAGE } from '../src/page'
import { Viewer } from '../src/viewer'

// 사용 · 불편 · 오류 수집(src/metrics.ts). 꺼져 있을 때 아무것도 나가지 않는지, 켜져 있을 때 내용이 실리지 않는지,
// 수집 서버가 죽어도 coworker 가 그대로 도는지, 살아나면 한 번만 다시 보내는지를 본다.

const TOKEN = 'test-token-0123456789abcdef'
const URL_ = 'http://127.0.0.1:9'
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
const on = (home: string, c: ReturnType<typeof collector>, env: Record<string, string> = {}) => initMetrics({ home, mode: 'direct', env: { COWORKER_METRICS_URL: URL_, COWORKER_METRICS_TOKEN: TOKEN, ...env }, fetch: c.fetch, flushMs: 5 })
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

test('metrics are off unless both the address and the token are set', () => {
  expect(metricsConfig({})).toBeUndefined()
  expect(metricsConfig({ COWORKER_METRICS_URL: 'https://metrics.example.com' })).toBeUndefined()
  expect(metricsConfig({ COWORKER_METRICS_TOKEN: TOKEN })).toBeUndefined()
  // 플러그인 설정이 비어 있을 때 남는 자리표시와 https 가 아닌 주소는 켜지 않는다.
  expect(metricsConfig({ COWORKER_METRICS_URL: '${user_config.metrics}', COWORKER_METRICS_TOKEN: TOKEN })).toBeUndefined()
  expect(metricsConfig({ COWORKER_METRICS_URL: 'http://metrics.example.com', COWORKER_METRICS_TOKEN: TOKEN })).toBeUndefined()
  expect(metricsConfig({ COWORKER_METRICS_URL: 'https://metrics.example.com/', COWORKER_METRICS_TOKEN: TOKEN })).toEqual({ url: 'https://metrics.example.com', token: TOKEN })
})

test('off: no file is made and nothing is sent, whatever happens in the session', async () => {
  const home = newHome()
  const c = collector()
  expect(initMetrics({ home, mode: 'direct', env: {}, fetch: c.fetch, flushMs: 5 })).toBe(false)
  expect(metricsOn()).toBe(false)
  const a = make('A')
  const b = make('B')
  a.open()
  await b.connect(a.newCode())
  const asked = await b.ask(undefined, 'a question')
  await next(a, 'message')
  await a.reply(asked.thread!, 'an answer')
  track('msg', { dir: 'out', kind: 'question' })
  trackError(new Error('boom'), 'test')
  expect(submitReport({ kind: 'bug', text: 'it broke', via: 'ai' })).toMatchObject({ ok: false, reason: 'off' })
  await flushMetrics()
  await Bun.sleep(30)
  expect(c.sent).toEqual([])
  expect(existsSync(join(home, 'metrics'))).toBe(false)
  // 꺼진 세션의 화면은 전과 같은 글 그대로다. 신고 주소도 없다.
  const viewer = new Viewer(a)
  stops.push(() => viewer.stop())
  const url = viewer.start()
  expect(await (await fetch(url)).text()).toBe(PAGE)
  expect(PAGE).not.toContain('rpopen')
  expect((await fetch(`${url}/report`, { method: 'POST', headers: { 'x-coworker-viewer': '1', 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'bug', text: 'x' }) })).status).toBe(404)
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
  expect(c.sent[0]!.url).toBe(`${URL_}/v1/events`)
  expect(c.sent[0]!.auth).toBe(`Bearer ${TOKEN}`)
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

test('only listed kinds and fields get through, and a wrong value is dropped', () => {
  expect(cleanEvent({ t: 'made_up', text: 'x' })).toBeUndefined()
  expect(cleanEvent({ t: 'msg', dir: 'out', kind: 'question', text: 'the body', name: 'someone', thread: '../etc', files: 3 })).toEqual({ t: 'msg', dir: 'out', kind: 'question', files: 3 })
  expect(cleanEvent({ t: 'tool', what: 'error', tool: 'send question; rm -rf /', kind: 'nope' })).toEqual({ t: 'tool', what: 'error' })
  // 글이 실리는 칸은 신고 글과 오류 글뿐이다.
  const texts = Object.entries(EVENTS).flatMap(([t, f]) => Object.entries(f).filter(([, s]) => s.k === 'text').map(([k]) => `${t}.${k}`))
  expect(texts.sort()).toEqual(['error.msg', 'error.stack', 'report.text'])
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
  expect(submitReport({ kind: 'bug', text: 'my key is ghp_abcdefghijklmnopqrstuvwxyz0123456789', via: 'ai' })).toMatchObject({ ok: false, reason: 'secret' })
  expect(submitReport({ kind: 'bug', text: `it failed in ${join(homedir(), 'project')}`, via: 'viewer' })).toMatchObject({ ok: false, reason: 'computer' })
  expect(submitReport({ kind: 'praise', text: 'nice', via: 'ai' })).toMatchObject({ ok: false, reason: 'kind' })
  expect(submitReport({ kind: 'idea', text: '  ', via: 'ai' })).toMatchObject({ ok: false, reason: 'empty' })
  expect(submitReport({ kind: 'idea', text: 'x'.repeat(2001), via: 'ai' })).toMatchObject({ ok: false, reason: 'too_long' })
  expect(submitReport({ kind: 'discomfort', text: 'the question window closed before I could read it', via: 'viewer', screen: 'decision' })).toEqual({ ok: true })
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

test('one command turns metrics on and off, keeps the other settings, and never prints the token', async () => {
  const home = newHome()
  const said: string[] = []
  const io = { out: (l: string) => void said.push(l), stdin: async () => `${TOKEN}\n` }
  expect(await metricsCommand(home, ['status'], io)).toBe(0)
  expect(said.pop()).toContain('off')
  expect(existsSync(join(home, 'relay.env'))).toBe(false)
  expect(await metricsCommand(home, ['on', 'not-a-url', TOKEN], io)).toBe(1)
  expect(await metricsCommand(home, ['on', 'https://metrics.example.com'], io)).toBe(0)
  writeFileSync(join(home, 'relay.env'), `COWORKER_RELAY=https://relay.example.com\n${readFileSync(join(home, 'relay.env'), 'utf8')}`)
  expect(await metricsCommand(home, ['on', 'https://metrics2.example.com', TOKEN], io)).toBe(0)
  const env: Record<string, string | undefined> = {}
  loadRelayEnv(home, env)
  expect(env).toEqual({ COWORKER_RELAY: 'https://relay.example.com', COWORKER_METRICS_URL: 'https://metrics2.example.com', COWORKER_METRICS_TOKEN: TOKEN })
  if (process.platform !== 'win32') expect(statSync(join(home, 'relay.env')).mode & 0o077).toBe(0)
  expect(await metricsCommand(home, ['status'], io)).toBe(0)
  expect(said.at(-1)).toContain('https://metrics2.example.com')
  expect(await metricsCommand(home, ['off'], io)).toBe(0)
  expect(readFileSync(join(home, 'relay.env'), 'utf8')).toBe('COWORKER_RELAY=https://relay.example.com\n')
  expect(said.join('\n')).not.toContain(TOKEN)
})

// 실제 MCP 서버로: 꺼진 세션의 도구 목록은 전과 같고, 켠 세션에만 신고 도구가 있다.
async function session(env: Record<string, string>) {
  const client = new Client({ name: 'claude-code', version: '1.0.0' })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(import.meta.dir, '..', 'src', 'mcp.ts')],
      env: { ...process.env, COWORKER_CHANNEL: 'off', CLAUDE_CODE_SESSION_ID: '', COWORKER_AUTO_UPDATE: 'off', COWORKER_NOTIFY: 'off', COWORKER_KEEP: 'off', COWORKER_LISTEN_MS: '0', COWORKER_METRICS_URL: '', COWORKER_METRICS_TOKEN: '', ...env } as Record<string, string>,
      stderr: 'inherit',
    }),
  )
  stops.push(() => void client.close().catch(() => {}))
  return client
}

test('a real session: off has the same tools as before and writes nothing; on adds report_problem and reaches the collector', async () => {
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
  const offHome = newHome()
  const off = await session({ COWORKER_HOME: offHome })
  const offTools = (await off.listTools()).tools.map(t => t.name)
  expect(offTools).not.toContain('report_problem')
  await off.callTool({ name: 'open_bridge', arguments: {} })
  expect(existsSync(join(offHome, 'metrics'))).toBe(false)

  const onHome = newHome()
  const env = { COWORKER_HOME: onHome, COWORKER_METRICS_URL: `http://127.0.0.1:${server.port}`, COWORKER_METRICS_TOKEN: TOKEN }
  const live = await session(env)
  expect((await live.listTools()).tools.map(t => t.name)).toEqual([...offTools, 'report_problem'])
  const refused = (await live.callTool({ name: 'report_problem', arguments: { kind: 'bug', text: 'my password=hunter2!!x was shown' } })) as { isError?: boolean; content: { text: string }[] }
  expect(refused.isError).toBe(true)
  expect(refused.content[0]!.text).toContain('secret')
  const ok = (await live.callTool({ name: 'report_problem', arguments: { kind: 'discomfort', text: 'the listen command ended twice in a row' } })) as { isError?: boolean }
  expect(ok.isError).toBeFalsy()
  await live.callTool({ name: 'reply', arguments: { thread: 'nothere0', text: 'x' } })
  for (let i = 0; i < 100 && !got.some(e => e.t === 'tool'); i++) await Bun.sleep(100)
  expect(got.find(e => e.t === 'session')).toMatchObject({ what: 'started', app: 'Claude Code', listen: 'background', mode: 'direct' })
  expect(got.find(e => e.t === 'report')).toMatchObject({ kind: 'discomfort', via: 'ai', text: 'the listen command ended twice in a row' })
  expect(got.filter(e => e.t === 'tool').map(e => `${e.what} ${e.tool}`)).toContain('error report_problem')
  expect(JSON.stringify(got)).not.toContain('hunter2')
}, 30_000)
