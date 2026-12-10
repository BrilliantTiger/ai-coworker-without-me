import { afterAll, afterEach, expect, test } from 'bun:test'
import type { Server } from 'bun'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { decodeCode } from '../src/code'
import { startRelay } from '../src/relay'
import { readSaved, savedPath, stillRunning } from '../src/resume'

// 접근키는 한 가지다(2026-12-07, 사람이 정함: 「외부용과 내부용 따로 없어! 내부망에서 연결이 되지 않아서 중계서버를 두는 것뿐」).
// 화면에서 접근키를 쓸 수 있는 시간을 고른다(사람이 정함: 「30분이나 1시간 단위로 설정할 수 있게」).
// 0.17.0 이하가 만든 외부용 코드와, 그 판에서 외부용으로 이어 둔 연결은 그대로 이어진다.

const root = join(import.meta.dir, '..')
const temps: string[] = []
const clients: Client[] = []
const servers: Server<undefined>[] = []

function tempDir(label: string) {
  const dir = mkdtempSync(join(tmpdir(), `coworker-onekey-${label}-`))
  temps.push(dir)
  return dir
}

// 세션은 시험마다 닫는다. 쌓아 두면 Windows 러너에서 뒤의 시험이 느려진다(test/mcp.test.ts 참고).
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close().catch(() => {})
  for (const s of servers.splice(0)) s.stop(true)
})

afterAll(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true })
})

async function session(clientName: string, env: Record<string, string> = {}, options: { bundle?: string } = {}) {
  const client = new Client({ name: clientName, version: '1.0.0' })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: options.bundle ? ['--no-install', options.bundle] : [join(root, 'src', 'mcp.ts')],
      cwd: options.bundle ? join(options.bundle, '..') : undefined,
      env: {
        ...process.env,
        COWORKER_HOME: env.COWORKER_HOME ?? tempDir('home'),
        COWORKER_CHANNEL: 'off',
        CLAUDE_CODE_SESSION_ID: '',
        COWORKER_AUTO_UPDATE: 'off',
        COWORKER_NOTIFY: 'off',
        COWORKER_KEEP: 'off',
        COWORKER_RELAY: '',
        COWORKER_RELAY_KEY: '',
        ...env,
      } as Record<string, string>,
      stderr: 'inherit',
    }),
  )
  clients.push(client)
  const raw = async (name: string, args: Record<string, unknown> = {}) => {
    const res = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] }
    const text = res.content[0]?.text ?? ''
    return res.isError ? { isError: true, text, data: undefined as any } : { isError: false, text, data: JSON.parse(text) }
  }
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = await raw(name, args)
    if (res.isError) throw new Error(res.text)
    return res.data
  }
  return { client, call, raw }
}

function relay() {
  const r = startRelay({ port: 0, hostname: '127.0.0.1', holdMs: 30_000 })
  servers.push(r)
  return `http://127.0.0.1:${r.port}`
}

// 릴리스된 0.17.0 묶음(v0.17.0 태그의 plugin/coworker.js). 외부용 코드를 만들던 마지막 판이다.
function releasedBundle() {
  const dir = tempDir('v0170')
  const bundle = join(dir, 'coworker.js')
  const shown = Bun.spawnSync(['git', 'show', 'v0.17.0:plugin/coworker.js'], { cwd: root })
  expect(shown.exitCode).toBe(0)
  writeFileSync(bundle, shown.stdout)
  return bundle
}

async function waitEvent(call: (name: string, args?: Record<string, unknown>) => Promise<any>, predicate: (e: any) => boolean) {
  for (let i = 0; i < 40; i++) {
    const { events } = await call('wait_for_message', { timeout_sec: 1 })
    const found = events.find(predicate)
    if (found) return found
  }
  throw new Error('timed out waiting for event')
}

test('there is one kind of access key: outside: true makes the same code as without it, with this computer and the relay mailbox in it', async () => {
  const relayUrl = relay()
  const host = await session('claude-code', { COWORKER_RELAY: relayUrl })
  for (const args of [{}, { outside: true }, { outside: true, outside_files: false }]) {
    const opened = await host.call('open_bridge', args)
    const code = decodeCode(opened.code)
    expect(code.outside).toBeUndefined()
    expect(code.addrs).toContain('127.0.0.1')
    expect(code.addrs.some(a => a.startsWith(`${relayUrl}/v1/box/`))).toBe(true)
    expect(code.name).toContain(' @ ')
    expect(opened.kind).toStartWith('group:')
  }
  // 그 코드로 들어온 세션은 그룹에 든다.
  const guest = await session('codex-mcp-client')
  const opened = await host.call('open_bridge', { outside: true })
  expect((await guest.call('connect', { code: opened.code })).connected).toBe(opened.name)
  const group = (await host.call('open_bridge', {})).group
  expect(group).toHaveLength(1)
}, 30_000)

test('the conversation view makes a key for the time the human picks, and a key made again before it was copied stops working', async () => {
  const host = await session('claude-code')
  const opened = await host.call('open_bridge', {})
  const press = async (body: Record<string, unknown>) => {
    await Bun.sleep(1100)
    return fetch(`${opened.viewer}/code`, { method: 'POST', headers: { 'x-coworker-viewer': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) })
  }
  type Made = { code: string; token: string; minutes: number; expires: string | null }

  const ninety = (await (await press({ minutes: 90 })).json()) as Made
  expect(ninety.minutes).toBe(90)
  const left = Date.parse(ninety.expires!) - Date.now()
  expect(left).toBeGreaterThan(89 * 60_000)
  expect(left).toBeLessThan(91 * 60_000)
  expect(decodeCode(ninety.code).addrs).toContain('127.0.0.1')
  expect(((await (await press({})).json()) as Made).minutes).toBe(60)
  const forever = (await (await press({ minutes: 0 })).json()) as Made
  expect(forever.expires).toBeNull()
  // 30분 단위가 아니거나 24시간을 넘으면 만들지 않는다.
  for (const minutes of [45, 1470, -30, '60']) expect((await press({ minutes })).status).toBe(400)

  // 시간을 바꿔 다시 만들었다: 복사하지 않은 앞 코드(90분)는 무효다.
  const remade = (await (await press({ minutes: 180, drop: ninety.token })).json()) as Made
  expect(remade.minutes).toBe(180)
  const late = await session('codex-mcp-client')
  const refused = await late.raw('connect', { code: ninety.code })
  expect(refused.isError).toBe(true)
  expect(refused.text).toMatch(/refused this code/)
  // 다른 코드는 그대로 쓴다. 이 화면이 만들지 않은 코드(AI가 만든 것)는 drop 으로 무효가 되지 않는다.
  await press({ minutes: 30, drop: decodeCode(opened.code).token })
  const first = await session('codex-mcp-client')
  expect((await first.call('connect', { code: opened.code })).connected).toBe(opened.name)
  const second = await session('codex-mcp-client')
  expect((await second.call('connect', { code: forever.code })).connected).toBe(opened.name)

  // 화면에는 접근키가 한 가지이고, 시간을 고르는 칸이 있다.
  const page = await (await fetch(opened.viewer)).text()
  for (const words of ['쓸 수 있는 시간', '이 시간으로 다시 만들기', '30분 줄이기', '중계 서버로 이어집니다']) expect(page).toContain(words)
  for (const words of ['외부용 접근키', '동료용 접근키', '(외부)', '외부 세션']) expect(page).not.toContain(words)
}, 30_000)

test('an outside code made by version 0.17.0 still connects, through its relay mailbox, and this side hides nothing', async () => {
  const relayUrl = relay()
  const bundle = releasedBundle()
  const oldHost = await session('claude-code', { COWORKER_RELAY: relayUrl }, { bundle })
  const outOpen = await oldHost.call('open_bridge', { outside: true })
  expect(decodeCode(outOpen.code).outside).toBe(true)

  const now = await session('codex-mcp-client')
  const joined = await now.call('connect', { code: outOpen.code })
  expect(joined.connected).toBe('Claude Code')
  expect(joined.myName).toContain(' @ ')
  const seen = await waitEvent(oldHost.call, e => e.type === 'connected')
  expect(seen.peer).toContain(' @ ')

  const asked = await now.call('send_question', { question: `Is ${hostname()} fine to name?` })
  const got = await waitEvent(oldHost.call, e => e.type === 'message' && e.thread === asked.thread)
  expect(got.text).toBe(`Is ${hostname()} fine to name?`)
  await oldHost.call('reply', { thread: got.thread, text: 'Yes.' })
  expect(await waitEvent(now.call, e => e.type === 'message' && e.kind === 'answer')).toMatchObject({ text: 'Yes.' })
}, 40_000)

test('a bridge that version 0.17.0 opened for outsiders comes back as an ordinary bridge, keeps its outside session and lifts the limits on it', async () => {
  const relayUrl = relay()
  const bundle = releasedBundle()
  const home = tempDir('host')
  const env = { COWORKER_HOME: home, COWORKER_RELAY: relayUrl, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'old-outside-host', CLAUDE_PLUGIN_ROOT: join(home, 'plugin') }
  const oldHost = await session('claude-code', env, { bundle })
  const outOpen = await oldHost.call('open_bridge', { outside: true })
  const guest = await session('codex-mcp-client', {}, { bundle })
  await guest.call('connect', { code: outOpen.code })
  await waitEvent(oldHost.call, e => e.type === 'connected')

  // 그 세션이 이 판으로 다시 켜진다.
  await oldHost.client.close()
  for (let i = 0; i < 100; i++) {
    const saved = readSaved(savedPath(home, 'old-outside-host'))
    if (saved && !(await stillRunning(saved))) break
    await Bun.sleep(50)
  }
  expect(readSaved(savedPath(home, 'old-outside-host'))?.outsideOnly).toBe(true)
  const host = await session('claude-code', env)

  // 보통 코드를 만든다(전에는 외부용 전용이라 거절했다).
  const opened = await host.call('open_bridge', {})
  expect(decodeCode(opened.code).addrs).toContain('127.0.0.1')
  expect(decodeCode(opened.code).outside).toBeUndefined()

  // 이어 둔 외부 세션과 그대로 묻고 답한다. 이 컴퓨터의 이름이 든 답도 막지 않는다.
  const asked = await guest.call('send_question', { question: 'Still there after the update?' })
  const got = await waitEvent(host.call, e => e.type === 'message' && e.thread === asked.thread)
  expect(got.outside).toBeUndefined()
  await host.call('reply', { thread: got.thread, text: `Yes, on ${hostname()}.` })
  expect(await waitEvent(guest.call, e => e.type === 'message' && e.kind === 'answer')).toMatchObject({ text: `Yes, on ${hostname()}.` })
}, 60_000)

test('relay_only mode (A3) puts only the relay mailbox in codes and greetings, omits "@ computer", and fails closed without a relay', async () => {
  // 중계 서버 없이 relay_only 로 열면 막는다.
  const noRelay = await session('claude-code')
  const failOpen = await noRelay.raw('open_bridge', { relay_only: true })
  expect(failOpen.isError).toBe(true)
  expect(failOpen.text).toMatch(/relay_only requires a relay server/)

  const relayUrl = relay()
  const host = await session('claude-code', { COWORKER_RELAY: relayUrl })
  const opened = await host.call('open_bridge', { relay_only: true })
  const code = decodeCode(opened.code)
  expect(code.addrs).toHaveLength(1)
  expect(code.addrs[0]).toStartWith(`${relayUrl}/v1/box/`)
  expect(opened.addresses).toEqual(code.addrs)
  expect(opened.name).not.toContain(' @ ')
  expect(code.name).not.toContain(' @ ')

  // 같은 브릿지에서 다시 코드를 발급해도 relay_only 가 유지된다.
  const secondCode = decodeCode((await host.call('open_bridge', {})).code)
  expect(secondCode.addrs).toEqual(code.addrs)

  // 중계 서버가 없는 게스트도 relay_only: true 로 연결할 수 있고, 이름에서 "@ 컴퓨터" 와 직접 주소를 모두 뺀다.
  const guest = await session('codex-mcp-client')
  const joined = await guest.call('connect', { code: opened.code, relay_only: true })
  expect(joined.connected).toBe(opened.name)
  expect(joined.myName).not.toContain(' @ ')
  const seen = await waitEvent(host.call, e => e.type === 'connected')
  expect(seen.peer).not.toContain(' @ ')

  // 양방향 질문·답이 중계 우편함만으로 오간다.
  const asked = await guest.call('send_question', { question: 'Can you hear me through relay_only?' })
  const got = await waitEvent(host.call, e => e.type === 'message' && e.thread === asked.thread)
  expect(got.text).toBe('Can you hear me through relay_only?')
  await host.call('reply', { thread: got.thread, text: 'Loud and clear.' })
  expect(await waitEvent(guest.call, e => e.type === 'message' && e.kind === 'answer')).toMatchObject({ text: 'Loud and clear.' })

  // 중계 우편함이 없는 일반 코드에는 relay_only: true 로 연결하지 않는다.
  const directHost = await session('claude-code')
  const directCode = (await directHost.call('open_bridge', {})).code
  const failConn = await (await session('codex-mcp-client')).raw('connect', { code: directCode, relay_only: true })
  expect(failConn.isError).toBe(true)
  expect(failConn.text).toMatch(/no relay mailbox/)

  // 환경변수 COWORKER_RELAY_ONLY=on 으로도 기본 동작이 중계 전용이 된다.
  const envHost = await session('claude-code', { COWORKER_RELAY: relayUrl, COWORKER_RELAY_ONLY: 'on' })
  const envOpen = await envHost.call('open_bridge', {})
  expect(decodeCode(envOpen.code).addrs).toHaveLength(1)
  expect(decodeCode(envOpen.code).addrs[0]).toStartWith(`${relayUrl}/v1/box/`)
  expect(envOpen.name).not.toContain(' @ ')
}, 40_000)
