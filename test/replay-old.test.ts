import { afterAll, afterEach, expect, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readSaved, savedPath, stillRunning } from '../src/resume'

// 받은 봉투의 nonce 일지(2026-12-18)는 받는 쪽 혼자 쓰는 것이라 와이어는 그대로다.
// 릴리스된 0.23.1 과 이어진 세션이 다시 켜져도, 그 옛 판 상대와 그대로 주고받는지 본다.

const root = join(import.meta.dir, '..')
const temps: string[] = []
const clients: Client[] = []

function tempDir(label: string) {
  const dir = mkdtempSync(join(tmpdir(), `coworker-replay-old-${label}-`))
  temps.push(dir)
  return dir
}

afterEach(async () => {
  for (const c of clients.splice(0)) await c.close().catch(() => {})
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
        CLAUDECODE: '',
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
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] }
    const text = res.content[0]?.text ?? ''
    if (res.isError) throw new Error(text)
    return JSON.parse(text)
  }
  return { client, call }
}

async function waitEvent(call: (name: string, args?: Record<string, unknown>) => Promise<any>, predicate: (e: any) => boolean) {
  for (let i = 0; i < 40; i++) {
    const { events } = await call('wait_for_message', { timeout_sec: 1 })
    const found = events.find(predicate)
    if (found) return found
  }
  throw new Error('timed out waiting for event')
}

function releasedBundle() {
  const dir = tempDir('v0231')
  const bundle = join(dir, 'coworker.js')
  const shown = Bun.spawnSync(['git', 'show', 'v0.23.1:plugin/coworker.js'], { cwd: root })
  expect(shown.exitCode).toBe(0)
  writeFileSync(bundle, shown.stdout)
  return bundle
}

test('a session that restarts keeps talking with a peer on the released 0.23.1, and keeps its nonce journal', async () => {
  const home = tempDir('host')
  // 세션 ID 로 되살리는 것은 Claude Code 안(CLAUDECODE=1)에서만이다(mcp.ts).
  const env = { COWORKER_HOME: home, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'replay-host' }
  const host = await session('claude-code', env)
  const old = await session('codex-mcp-client', {}, { bundle: releasedBundle() })
  const made = await host.call('open_bridge', {})
  await old.call('connect', { code: made.code })
  await waitEvent(host.call, e => e.type === 'connected')
  const first = await old.call('send_question', { question: 'Before the restart?' })
  const got = await waitEvent(host.call, e => e.type === 'message' && e.thread === first.thread)
  await host.call('reply', { thread: got.thread, text: 'Yes.' })
  await waitEvent(old.call, e => e.type === 'message' && e.kind === 'answer')
  const journals = readdirSync(join(home, 'replay'))
  expect(journals).toHaveLength(1)

  // 이쪽 세션이 끝났다가 같은 세션 ID 로 다시 켜진다.
  await host.client.close()
  const saved = readSaved(savedPath(home, 'replay-host'))!
  for (let i = 0; i < 50 && (await stillRunning(saved)); i++) await Bun.sleep(100)
  const again = await session('claude-code', env)
  expect((await again.call('list_connections')).peers).toHaveLength(1)
  const second = await old.call('send_question', { question: 'After the restart?' })
  const got2 = await waitEvent(again.call, e => e.type === 'message' && e.thread === second.thread)
  expect(got2.text).toBe('After the restart?')
  await again.call('reply', { thread: got2.thread, text: 'Still here.' })
  expect(await waitEvent(old.call, e => e.type === 'message' && e.kind === 'answer' && e.text === 'Still here.')).toBeTruthy()
  expect(existsSync(join(home, 'replay', journals[0]!))).toBe(true)
}, 90_000)
