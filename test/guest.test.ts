import { afterAll, afterEach, expect, test } from 'bun:test'
import type { Server } from 'bun'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { decodeCode } from '../src/code'
import { shortHostname } from '../src/net'
import { startRelay } from '../src/relay'
import { readSaved, savedPath, stillRunning } from '../src/resume'

// 게스트 접근키(2026-12-18, 사람이 정함: 「4가지 다해」). 망이 아니라 신뢰로 나눈다: 사람이 고를 때만 만들고,
// 들어온 세션은 이 세션하고만 1:1 로, 중계 서버 우편함으로만 오가며, 이 컴퓨터에 관한 것을 받지 않는다. 제한은 키를 낸 쪽이 지킨다.

const root = join(import.meta.dir, '..')
const temps: string[] = []
const clients: Client[] = []
const servers: Server<undefined>[] = []

function tempDir(label: string) {
  const dir = mkdtempSync(join(tmpdir(), `coworker-guest-${label}-`))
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

async function waitEvent(call: (name: string, args?: Record<string, unknown>) => Promise<any>, predicate: (e: any) => boolean) {
  for (let i = 0; i < 40; i++) {
    const { events } = await call('wait_for_message', { timeout_sec: 1 })
    const found = events.find(predicate)
    if (found) return found
  }
  throw new Error('timed out waiting for event')
}

// 릴리스된 0.23.1 묶음. 게스트 표시를 모르는 마지막 판이다.
function releasedBundle() {
  const dir = tempDir('v0231')
  const bundle = join(dir, 'coworker.js')
  const shown = Bun.spawnSync(['git', 'show', 'v0.23.1:plugin/coworker.js'], { cwd: root })
  expect(shown.exitCode).toBe(0)
  writeFileSync(bundle, shown.stdout)
  return bundle
}

const me = shortHostname()

async function hostWithGuest(hostEnv: Record<string, string> = {}, guestOpts: { bundle?: string } = {}) {
  const relayUrl = relay()
  const host = await session('claude-code', { COWORKER_RELAY: relayUrl, ...hostEnv })
  const made = await host.call('open_bridge', { guest: true })
  const guest = await session('codex-mcp-client', {}, guestOpts)
  const joined = await guest.call('connect', { code: made.code })
  const seen = await waitEvent(host.call, e => e.type === 'connected')
  return { relayUrl, host, guest, made, joined, seen }
}

test('a guest key carries only the relay mailbox and a name without this computer, and needs a relay', async () => {
  const noRelay = await session('claude-code')
  const refused = await noRelay.raw('open_bridge', { guest: true })
  expect(refused.isError).toBe(true)
  expect(refused.text).toMatch(/without a relay/)

  const relayUrl = relay()
  const host = await session('claude-code', { COWORKER_RELAY: relayUrl })
  const made = await host.call('open_bridge', { guest: true })
  const code = decodeCode(made.code)
  expect(code.guest).toBe(true)
  expect(code.private).toBe(true)
  expect(code.outside).toBeUndefined()
  expect(code.addrs).toHaveLength(1)
  expect(code.addrs[0]).toStartWith(`${relayUrl}/v1/box/`)
  expect(code.port).toBe(Number(new URL(relayUrl).port))
  expect(code.name).not.toContain(' @ ')
  expect(made.code).not.toContain(me)
  expect(JSON.stringify(code)).not.toContain(me)
  expect(made.kind).toStartWith('guest:')

  // 고정 접근키와 함께, 그룹 코드로는 만들지 않는다. outside: true 는 지금처럼 보통 코드다.
  expect((await host.raw('open_bridge', { guest: true, fixed_for: 'Kim' })).isError).toBe(true)
  expect((await host.raw('open_bridge', { guest: true, private: false })).isError).toBe(true)
  const ordinary = decodeCode((await host.call('open_bridge', { outside: true })).code)
  expect(ordinary.guest).toBeUndefined()
  expect(ordinary.addrs).toContain('127.0.0.1')
}, 30_000)

test('a guest is linked only with this session, sees nothing about this computer, and is left out of the group', async () => {
  const { relayUrl, host, guest, joined, seen } = await hostWithGuest()
  expect(seen.guest).toBe(true)
  expect(joined.connected).not.toContain(' @ ')
  // 게스트 쪽도 호스트에게 자기 컴퓨터 이름을 보내지 않는다.
  expect(seen.peer).not.toContain(' @ ')

  // 동료 하나가 그룹 코드로 들어온다. 게스트와는 이어지지 않는다.
  const colleague = await session('claude-code', { COWORKER_RELAY: relayUrl })
  const group = await host.call('open_bridge', {})
  await colleague.call('connect', { code: group.code })
  await waitEvent(host.call, e => e.type === 'connected' && !e.guest)
  const hostList = await host.call('list_connections')
  expect(JSON.stringify(hostList)).toContain('"guest":true')
  const guestList = await guest.call('list_connections')
  // 게스트에게는 이 세션 하나만 보이고, 그 세션은 우편함으로만 닿는다.
  expect(guestList.peers).toHaveLength(1)
  expect(guestList.peers[0].via).toContain('(relay)')
  expect(guestList.peers[0].name).not.toContain(' @ ')

  // 받는 쪽을 적지 않은 질문은 그룹 동료에게만 간다.
  const toAll = await host.call('send_question', { question: 'Who is around?' })
  expect(JSON.stringify(toAll)).not.toContain('(guest)')
  // 게스트를 다른 세션과 함께 고르면 아무것도 보내지 않는다.
  const gid = seen.peer
  const both = await host.raw('send_question', { question: 'Both?', to: [gid, group.name] })
  expect(both.isError).toBe(true)
  expect(both.text).toMatch(/guest session is asked on its own/)

  // 그룹에 넣지도, 고정 접근키를 주지도 않는다.
  const add = await host.raw('add_to_group', { peer: gid })
  expect(add.isError).toBe(true)
  expect(add.text).toMatch(/guest key/)
  const fixed = await host.raw('fixed_key', { allow: gid })
  expect(fixed.isError).toBe(true)

  // 게스트가 묻는다. 이 컴퓨터 이름이 든 답은 나가지 않고, 고치면 간다.
  const asked = await guest.call('send_question', { question: 'Which machine is this?' })
  const got = await waitEvent(host.call, e => e.type === 'message' && e.thread === asked.thread)
  expect(got.guest).toBe(true)
  const leak = await host.raw('reply', { thread: got.thread, text: `It runs on ${me}.` })
  expect(leak.isError).toBe(true)
  expect(leak.text).toMatch(/guest key/)
  const home = await host.raw('reply', { thread: got.thread, text: `See ${process.env.HOME}/notes.txt` })
  expect(home.isError).toBe(true)
  await host.call('reply', { thread: got.thread, text: 'A build machine.' })
  expect(await waitEvent(guest.call, e => e.type === 'message' && e.kind === 'answer')).toMatchObject({ text: 'A build machine.' })
}, 60_000)

test('a guest key holds even when the guest runs an older coworker (0.23.1) that knows nothing of guests', async () => {
  const { host, guest, seen } = await hostWithGuest({}, { bundle: releasedBundle() })
  expect(seen.guest).toBe(true)
  // 옛 판 게스트도 이 세션 하나만 보이고, 그룹 소개를 받지 않는다.
  const list = await guest.call('list_connections')
  expect(list.peers).toHaveLength(1)
  expect(list.peers[0].name).not.toContain(' @ ')

  // 옛 판 게스트가 사람 확인을 청해도 이쪽 화면에 바로 뜨지 않고, AI 에게만 간다.
  await guest.call('send_question', { question: 'Please approve the deploy.', needs_human_decision: true }).catch(async () =>
    guest.call('send_question', { question: 'Please approve the deploy.' }),
  )
  const got = await waitEvent(host.call, e => e.type === 'message' && e.guest)
  expect(got.shown_to_your_human).toBeUndefined()

  // 이쪽에서 보내는 답에 이 컴퓨터 정보가 있으면 옛 판 게스트에게도 나가지 않는다.
  const leak = await host.raw('reply', { thread: got.thread, text: `Logs are in ${process.env.HOME}/app.log` })
  expect(leak.isError).toBe(true)

  // 옛 판 게스트의 연결 기록 요청에는 그 연결에 관한 줄만, 정해진 칸만 간다.
  const logs = await guest.call('connection_log', {})
  const theirs = JSON.stringify(logs.other_side ?? logs.theirs ?? [])
  expect(theirs).not.toContain('"open"')
  expect(theirs).not.toContain('this_pc_moved')
}, 60_000)

test('a guest becomes a colleague when it connects again from the same session with an ordinary code', async () => {
  const { relayUrl, host, guest, seen } = await hostWithGuest()
  const colleague = await session('claude-code', { COWORKER_RELAY: relayUrl })
  const group = await host.call('open_bridge', {})
  await colleague.call('connect', { code: group.code })
  await waitEvent(host.call, e => e.type === 'connected' && !e.guest)

  const before = (await host.call('list_connections')).peers.find((p: any) => p.guest)
  const again = await host.call('open_bridge', {})
  await guest.call('connect', { code: again.code })
  // 게스트는 이제 그룹의 동료다: 그룹에 든 것을 알고(개인용에서 그룹으로 넘어가는 보통 길), 이쪽 그룹의 다른 세션과도 이어진다.
  const seenTypes = new Set<string>()
  for (let i = 0; i < 40 && !(seenTypes.has('grouped') && seenTypes.has('via')); i++) {
    const { events } = await guest.call('wait_for_message', { timeout_sec: 1 })
    for (const e of events) {
      if (e.type === 'grouped') seenTypes.add('grouped')
      if (e.type === 'connected' && e.via) seenTypes.add('via')
    }
  }
  expect([...seenTypes].sort()).toEqual(['grouped', 'via'])
  const hostList = await host.call('list_connections')
  const promoted = hostList.peers.find((p: any) => p.id === before.id)
  expect(promoted).toBeTruthy()
  // 동료가 되면 동료용 이름(폴더 · 도구 @ 컴퓨터)을 받는다.
  expect(promoted.name).toContain(' @ ')
  expect(seen.peer).not.toContain(' @ ')
  expect(promoted.guest).toBeUndefined()
  expect(promoted.group).toBe(true)
}, 60_000)

test('a guest stays a guest, and sends nothing about its computer, when the ordinary code it brings was already used', async () => {
  const { host, guest } = await hostWithGuest()
  const used = await host.call('open_bridge', { private: true })
  const other = await session('claude-code')
  await other.call('connect', { code: used.code })
  const res = await guest.raw('connect', { code: used.code })
  expect(res.isError).toBe(true)
  expect(res.text).toMatch(/not made a colleague/)
  const list = await host.call('list_connections')
  expect(list.peers.find((p: any) => p.guest)).toBeTruthy()
  expect(JSON.stringify(list.peers.find((p: any) => p.guest))).not.toContain(' @ ')
}, 60_000)

// 이름 바로 바꾸기(0.27.0, 2026-12-23) — 게스트와 옛 판 앞에서.
test('rename and guests: a guest cannot rename its host, nobody but the guest renames the guest, and the guest mark and the no-computer-info rule stay', async () => {
  const { host, guest, seen } = await hostWithGuest()
  const hostSeesGuest = String(seen.peer)
  // 게스트는 남의 이름을 바꾸지 못한다. 게스트의 이름은 그 세션만 바꾼다.
  const byGuest = await guest.raw('rename', { name: 'renamed by a guest', session: (await guest.call('list_connections')).peers[0].name })
  expect(byGuest.isError).toBe(true)
  expect(byGuest.text).toMatch(/guest key|1-on-1/)
  const byHost = await host.raw('rename', { name: 'renamed by the host', session: hostSeesGuest })
  expect(byHost.isError).toBe(true)
  expect(byHost.text).toContain('guest key')
  // 게스트가 스스로 바꾼다: 호스트에 바로 보이고, 게스트 표시는 남고, 컴퓨터 이름은 실리지 않는다.
  await guest.call('rename', { name: 'visitor Kim' })
  const renamed = await waitEvent(host.call, e => e.type === 'renamed')
  expect(renamed).toMatchObject({ guest: true, peer: 'visitor Kim' })
  // 컴퓨터 이름이 든 이름은 게스트 연결로 나가지 않는다(기본 이름으로 간다).
  await guest.call('rename', { name: `Kim @ ${me}` })
  await Bun.sleep(1500)
  expect(JSON.stringify((await host.call('list_connections')).peers)).not.toContain(me)
  expect((await host.call('list_connections')).peers[0]).toMatchObject({ guest: true })
  // 호스트가 이름을 바꿔도 게스트에게 가는 이름에는 이 컴퓨터가 없다.
  await host.call('rename', { name: `planning lead @ ${me}` })
  await Bun.sleep(1500)
  expect(JSON.stringify((await guest.call('list_connections')).peers)).not.toContain(me)
}, 60_000)

test('rename and an older coworker (0.23.1): nothing is sent that it does not know, the link stays, and it only keeps showing the old name', async () => {
  const host = await session('claude-code')
  const made = await host.call('open_bridge', { name: 'new side' })
  const old = await session('codex-mcp-client', {}, { bundle: releasedBundle() })
  await old.call('connect', { code: made.code, name: 'old side' })
  await waitEvent(host.call, e => e.type === 'connected')
  const done = await host.call('rename', { name: 'new side, renamed' })
  expect(done.told).toMatchObject([{ delivery: 'older_version' }])
  // 옛 판의 이름은 살아 있는 채로 바꿀 수 없다고 알려 준다.
  const other = await host.raw('rename', { name: 'old side, renamed', session: 'old side' })
  expect(other.isError).toBe(true)
  expect(other.text).toContain('older coworker')
  // 연결은 그대로다: 옛 판이 묻고 새 판이 받는다. 옛 판에서는 예전 이름으로 보인다.
  expect(JSON.stringify(await old.call('list_connections'))).toContain('new side')
  await old.call('send_question', { question: 'still linked?' })
  expect(await waitEvent(host.call, e => e.type === 'message')).toMatchObject({ from: 'old side', text: 'still linked?' })
  const back = await host.raw('send_question', { question: 'and back?' })
  expect(back.isError).toBe(false)
}, 60_000)
