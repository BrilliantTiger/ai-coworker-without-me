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

// 고정 접근키(2026-12-07, 사람이 정함: 「특정 채널의 특정 사람이 세션 바껴도 바로 접근가능하게 고정 키가 있으면 좋을거 같은데」).
// 시간 제한 없이 여러 번 쓰지만, 처음 쓴 컴퓨터(그 PC의 신원 키)에서만 다시 들어온다. 저절로 들어가지는 않는다.

const root = join(import.meta.dir, '..')
const temps: string[] = []
const clients: Client[] = []
const servers: Server<undefined>[] = []

function tempDir(label: string) {
  const dir = mkdtempSync(join(tmpdir(), `coworker-fixed-${label}-`))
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


const press = async (viewer: string, path: string, body: Record<string, unknown>) =>
  fetch(`${viewer}/${path}`, { method: 'POST', headers: { 'x-coworker-viewer': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) })

test('a fixed key lets a person back in from new sessions on the same computer, never from another computer, and not by itself', async () => {
  const host = await session('claude-code')
  const made = await host.call('open_bridge', { fixed_for: '손채연' })
  const code = decodeCode(made.code)
  expect(code.fixed).toBe(true)
  expect(made.kind).toStartWith('fixed:')

  // 손채연의 PC(같은 홈 폴더)에서 첫 세션이 들어온다. 그 PC가 키를 받아 둔다.
  const pc = tempDir('pc')
  const first = await session('codex-mcp-client', { COWORKER_HOME: pc })
  const joined = await first.call('connect', { code: made.code })
  expect(joined.connected).toBe(made.name)
  expect(joined.next).toMatch(/fixed access key: this computer keeps it/)

  // 같은 PC의 새 세션: 저절로 들어가지 않고, 받아 둔 키를 알려 준다. 사람이 붙으라고 하면 코드 없이 들어간다.
  const second = await session('claude-code', { COWORKER_HOME: pc })
  const opened = await second.call('open_bridge', {})
  expect(opened.saved_fixed_keys).toEqual([expect.objectContaining({ name: made.name })])
  expect(opened.next).toMatch(/Do not connect by yourself: ask your human once/)
  expect((await second.call('list_connections')).saved_fixed_keys).toHaveLength(1)
  expect((await second.call('connect', { saved: made.name })).connected).toBe(made.name)
  // 두 세션이 나란히 이어진다. 앞 세션을 밀어내지 않는다.
  const fixed = (await host.call('list_connections')).fixed_keys
  expect(fixed).toEqual([expect.objectContaining({ name: '손채연', bound_to_a_computer: true })])
  expect(fixed[0].sessions).toHaveLength(2)

  // 다른 컴퓨터에서는 같은 키로 들어오지 못한다.
  const stranger = await session('codex-mcp-client')
  const refused = await stranger.raw('connect', { code: made.code })
  expect(refused.isError).toBe(true)
  expect(refused.text).toMatch(/belongs to another computer/)
}, 40_000)

test('a fixed key from a version older than 0.18.0 is refused with the reason, and a one-time code still works there', async () => {
  const host = await session('claude-code')
  const made = await host.call('open_bridge', { fixed_for: 'old' })
  const old = await session('codex-mcp-client', {}, { bundle: releasedBundle() })
  const refused = await old.raw('connect', { code: made.code })
  expect(refused.isError).toBe(true)
  expect(refused.text).toMatch(/0\.18\.0 or later/)
  const once = await host.call('open_bridge', {})
  expect((await old.call('connect', { code: once.code })).connected).toBe(once.name)
}, 40_000)

test('a human gives a connected session a fixed key, its computer keeps it, and taking it back ends those connections', async () => {
  const host = await session('claude-code')
  const once = await host.call('open_bridge', {})
  const pc = tempDir('pc')
  const guest = await session('codex-mcp-client', { COWORKER_HOME: pc })
  const joined = await guest.call('connect', { code: once.code })
  await waitEvent(host.call, e => e.type === 'connected')

  // 화면에서 「고정 허용」: 그 세션이 0.18.0 이상이라 고정 키를 바로 받아 둔다.
  const data = (await (await fetch(`${once.viewer}/data`)).json()) as { links: { id: string; canFix?: boolean }[] }
  expect(data.links[0]!.canFix).toBe(true)
  const allowed = (await (await press(once.viewer, 'fixed', { action: 'allow', peer: `[${data.links[0]!.id}]` })).json()) as { sent: boolean; id: string }
  expect(allowed.sent).toBe(true)
  expect(await waitEvent(guest.call, e => e.type === 'fixed_key')).toMatchObject({ peer: joined.connected })
  const after = (await (await fetch(`${once.viewer}/data`)).json()) as { links: { fixed?: boolean; canFix?: boolean }[]; fixed: { id: string }[] }
  expect(after.links[0]).toMatchObject({ fixed: true })
  expect(after.links[0]!.canFix).toBeUndefined()

  // 같은 PC의 새 세션은 화면의 「붙기」로 들어간다.
  const next = await session('claude-code', { COWORKER_HOME: pc })
  const nextOpen = await next.call('open_bridge', {})
  const kept = ((await (await fetch(`${nextOpen.viewer}/data`)).json()) as { kept: { id: string; name: string }[] }).kept
  expect(kept).toEqual([{ id: expect.any(String), name: once.name }])
  expect(await (await press(nextOpen.viewer, 'fixed', { action: 'join', id: kept[0]!.id })).json()).toEqual({ joined: once.name })
  expect(await waitEvent(next.call, e => e.type === 'connected' && e.peer === once.name)).toMatchObject({ via: expect.stringContaining('fixed access key') })

  // 거두면 그 키로 이어진 연결이 끝나고, 그 PC의 키도 다음에 쓰려 할 때 지워진다.
  const revoked = await host.call('fixed_key', { revoke: allowed.id })
  expect(revoked.ended).toHaveLength(2)
  const third = await session('claude-code', { COWORKER_HOME: pc })
  const failed = await third.raw('connect', { saved: once.name })
  expect(failed.isError).toBe(true)
  expect(failed.text).toMatch(/took it back/)
  expect((await third.call('list_connections')).saved_fixed_keys).toBeUndefined()
}, 60_000)

test('the conversation view makes and takes back fixed keys, and closing the bridge says they end', async () => {
  const host = await session('claude-code')
  const opened = await host.call('open_bridge', {})
  const made = (await (await press(opened.viewer, 'fixed', { action: 'make', name: '서비스기획' })).json()) as { id: string; code: string }
  expect(decodeCode(made.code)).toMatchObject({ fixed: true })
  expect(((await (await fetch(`${opened.viewer}/data`)).json()) as { fixed: unknown[] }).fixed).toEqual([expect.objectContaining({ name: '서비스기획', bound_to_a_computer: false, sessions: [] })])
  expect((await press(opened.viewer, 'fixed', { action: 'make', name: '  ' })).status).toBe(400)
  const page = await (await fetch(opened.viewer)).text()
  for (const words of ['고정 접근키 만들기', '한 번 쓰는 접근키', '처음 쓴 컴퓨터에서만 다시 들어옵니다', '고정 허용']) expect(page).toContain(words)
  expect((await host.call('close_bridge')).fixed_keys_ended).toBe(1)
}, 30_000)
