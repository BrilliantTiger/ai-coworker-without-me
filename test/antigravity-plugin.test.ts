import { afterAll, afterEach, expect, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { installedAsPlugin, isPluginDir, loadRelayEnv, projectFolder, projectFolderPath } from '../src/mcp'
import { startRelay } from '../src/relay'

const clients: Client[] = []
const temps: string[] = []

function makeTemp(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

function walkFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkFiles(full))
    else out.push(full)
  }
  return out
}

async function startStdio(clientName: string, opts: { home: string; cwd?: string; env?: Record<string, string> }) {
  const client = new Client({ name: clientName, version: '1.0.0' })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(import.meta.dir, '..', 'src', 'mcp.ts')],
      cwd: opts.cwd,
      env: {
        ...process.env,
        COWORKER_HOME: opts.home,
        COWORKER_CHANNEL: 'off',
        CLAUDECODE: '',
        CLAUDE_CODE_SESSION_ID: '',
        CLAUDE_PLUGIN_ROOT: '',
        PLUGIN_ROOT: '',
        COWORKER_PROJECT_DIR: '',
        COWORKER_AUTO_UPDATE: 'off',
        COWORKER_NOTIFY: 'off',
        COWORKER_LISTEN_MS: '0',
        COWORKER_RELAY: '',
        COWORKER_RELAY_KEY: '',
        COWORKER_RELAY_ONLY: '',
        COWORKER_VIEWER_ADDRESS: '',
        ...opts.env,
      } as Record<string, string>,
      stderr: 'inherit',
    }),
  )
  clients.push(client)
  return async (name: string, args: Record<string, unknown> = {}) => {
    const res = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] }
    const text = res.content[0]!.text
    if (res.isError) throw new Error(text)
    return JSON.parse(text)
  }
}

afterEach(async () => {
  for (const c of clients.splice(0)) await c.close().catch(() => {})
})

afterAll(async () => {
  for (const dir of temps) {
    for (let i = 0; ; i++) {
      try {
        rmSync(dir, { recursive: true, force: true })
        break
      } catch (e) {
        if (i >= 40) throw e
        await Bun.sleep(250)
      }
    }
  }
})

test('loadRelayEnv applies allowlisted keys when unset, respects explicit env overrides, ignores comments/unknown keys, and handles missing files', () => {
  const missingHome = makeTemp('coworker-relay-env-missing-')
  const emptyEnv: Record<string, string | undefined> = {}
  expect(() => loadRelayEnv(missingHome, emptyEnv)).not.toThrow()
  expect(emptyEnv).toEqual({})

  const home = makeTemp('coworker-relay-env-')
  writeFileSync(
    join(home, 'relay.env'),
    [
      '# comment line',
      '',
      '  COWORKER_PORTS=8800-8810  ',
      'export COWORKER_RELAY="https://relay.example.com"',
      "COWORKER_RELAY_KEY='secret-from-file#123'",
      'COWORKER_RELAY_ONLY=on',
      'COWORKER_VIEWER_ADDRESS=tailscale',
      'COWORKER_AUTO_UPDATE=off',
      'OPENAI_API_KEY=sk-should-be-ignored',
      'PATH=/tmp/evil',
      'COWORKER_HOME=/tmp/evil-home',
      'MALFORMED_LINE_WITHOUT_EQUALS',
    ].join('\n'),
  )

  const env: Record<string, string | undefined> = {
    COWORKER_RELAY: 'https://explicit.example.com',
    COWORKER_RELAY_KEY: '',
  }
  loadRelayEnv(home, env)

  // Explicit non-empty env always wins; empty string is treated as unset.
  expect(env.COWORKER_RELAY).toBe('https://explicit.example.com')
  expect(env.COWORKER_RELAY_KEY).toBe('secret-from-file#123')
  expect(env.COWORKER_PORTS).toBe('8800-8810')
  expect(env.COWORKER_RELAY_ONLY).toBe('on')
  expect(env.COWORKER_VIEWER_ADDRESS).toBe('tailscale')
  expect(env.COWORKER_AUTO_UPDATE).toBe('off')

  // Non-allowlisted keys are ignored.
  expect(env.OPENAI_API_KEY).toBeUndefined()
  expect(env.PATH).toBeUndefined()
  expect(env.COWORKER_HOME).toBeUndefined()
})

test('projectFolderPath and isPluginDir ignore Antigravity, Codex, Claude plugin directories and PLUGIN_ROOT', () => {
  const geminiPlugin = join('/Users/dev', '.gemini', 'config', 'plugins', 'coworker')
  const agentsPlugin = join('/Users/dev', '.agents', 'plugins', 'coworker')
  const cachePlugin = join('/Users/dev', '.claude', 'plugins', 'cache', 'mkt', 'coworker', '0.22.0')
  const customRoot = resolve('/opt/custom-plugins/coworker')
  const siblingDir = resolve('/opt/custom-plugins/coworker-workspace')

  expect(isPluginDir(geminiPlugin, {})).toBe(true)
  expect(isPluginDir(agentsPlugin, {})).toBe(true)
  expect(isPluginDir(cachePlugin, {})).toBe(true)
  expect(isPluginDir(customRoot, { PLUGIN_ROOT: customRoot })).toBe(true)
  expect(isPluginDir(join(customRoot, 'nested'), { PLUGIN_ROOT: customRoot })).toBe(true)
  expect(isPluginDir(siblingDir, { PLUGIN_ROOT: customRoot })).toBe(false)

  // Falls back to PWD when cwd is a plugin directory, or undefined when neither is a workspace.
  expect(projectFolderPath({ cwd: geminiPlugin, env: { PWD: '/work/orbit-app' } })).toBe('/work/orbit-app')
  expect(projectFolder({ cwd: geminiPlugin, env: { PWD: '/work/orbit-app' } })).toBe('orbit-app')
  expect(projectFolderPath({ cwd: geminiPlugin, env: { PWD: geminiPlugin } })).toBeUndefined()
  expect(projectFolderPath({ cwd: customRoot, env: { PLUGIN_ROOT: customRoot, PWD: '' } })).toBeUndefined()
  expect(projectFolderPath({ cwd: siblingDir, env: { PLUGIN_ROOT: customRoot } })).toBe(siblingDir)

  // installedAsPlugin detects PLUGIN_ROOT when COWORKER_AUTO_UPDATE is not off.
  expect(installedAsPlugin({ PLUGIN_ROOT: customRoot }, join(customRoot, 'coworker.js'))).toBe(true)
  expect(installedAsPlugin({ PLUGIN_ROOT: customRoot, COWORKER_AUTO_UPDATE: 'off' }, join(customRoot, 'coworker.js'))).toBe(false)
  expect(installedAsPlugin({ PLUGIN_ROOT: customRoot }, join(siblingDir, 'coworker.js'))).toBe(false)
  expect(installedAsPlugin({ PLUGIN_ROOT: customRoot }, join(customRoot, 'mcp.ts'))).toBe(false)
})

test('clientLabel maps antigravity-client to Antigravity and gemini-cli to Gemini CLI, and ignores plugin cwd', async () => {
  const home = makeTemp('coworker-agy-client-')
  const fakePluginRoot = join(home, '.gemini', 'config', 'plugins', 'coworker')
  mkdirSync(fakePluginRoot, { recursive: true })

  const agy = await startStdio('antigravity-client', {
    home,
    cwd: fakePluginRoot,
    env: { PLUGIN_ROOT: fakePluginRoot, PWD: '' },
  })
  const gemini = await startStdio('gemini-cli', {
    home: makeTemp('coworker-gemini-client-'),
    cwd: fakePluginRoot,
    env: { PLUGIN_ROOT: fakePluginRoot, PWD: '/work/orbit-app' },
  })

  const opened = await agy('open_bridge', {})
  expect(opened.name).toStartWith('Antigravity @ ')
  expect(opened.name).not.toStartWith('coworker · ')
  expect(opened.listen_command).toBe(`${process.platform === 'win32' ? 'curl.exe' : 'curl'} -s ${opened.viewer}/next`)
  expect(opened.next).toContain('WaitMsBeforeAsync: 1000')
  expect((await agy('list_connections')).listen_command).toBe(opened.listen_command)

  const joined = await gemini('connect', { code: opened.code })
  expect(joined.myName).toStartWith('orbit-app · Gemini CLI @ ')

  const events = (await agy('wait_for_message', { timeout_sec: 5 })).events
  expect(events[0]).toMatchObject({ type: 'connected', peer: joined.myName, about: { app: 'Gemini CLI' } })
  expect((await gemini('list_connections')).peers[0].about).toEqual({ app: 'Antigravity' })

  await agy('close_bridge')
  await gemini('close_bridge')
}, 20_000)

test('relay.env secret COWORKER_RELAY_KEY never leaks in tool outputs or files written under COWORKER_HOME', async () => {
  const SECRET = 'test-secret-relay-key-9f8e7d6c'
  const validRelay = startRelay({ port: 0, hostname: '127.0.0.1', key: SECRET })
  const rejectedRelay = startRelay({ port: 0, hostname: '127.0.0.1', key: 'some-other-relay-key' })

  try {
    // 1. Valid relay authentication loaded from relay.env.
    const okHome = makeTemp('coworker-secret-ok-')
    const okEnvPath = resolve(join(okHome, 'relay.env'))
    writeFileSync(okEnvPath, `COWORKER_RELAY=http://127.0.0.1:${validRelay.port}\nCOWORKER_RELAY_KEY=${SECRET}\n`)

    const okClient = await startStdio('antigravity-client', { home: okHome })
    const okOpen = await okClient('open_bridge', {})
    const okList = await okClient('list_connections')
    const okLog = await okClient('connection_log', { other_side: false })

    expect(okOpen.relay).toMatchObject({ url: `http://127.0.0.1:${validRelay.port}`, status: 'ok' })
    expect(JSON.stringify(okOpen)).not.toContain(SECRET)
    expect(JSON.stringify(okList)).not.toContain(SECRET)
    expect(JSON.stringify(okLog)).not.toContain(SECRET)

    for (const file of walkFiles(okHome)) {
      if (resolve(file) === okEnvPath) continue
      expect(readFileSync(file, 'utf8')).not.toContain(SECRET)
    }

    await okClient('close_bridge')

    // 2. Rejected relay key error path also never leaks the secret.
    const errHome = makeTemp('coworker-secret-err-')
    const errEnvPath = resolve(join(errHome, 'relay.env'))
    writeFileSync(errEnvPath, `COWORKER_RELAY=http://127.0.0.1:${rejectedRelay.port}\nCOWORKER_RELAY_KEY=${SECRET}\n`)

    const errClient = await startStdio('antigravity-client', { home: errHome })
    const errOpen = await errClient('open_bridge', {})
    const errList = await errClient('list_connections')
    const errLog = await errClient('connection_log', { other_side: false })

    expect(errOpen.relay?.status).not.toBe('ok')
    expect(JSON.stringify(errOpen)).not.toContain(SECRET)
    expect(JSON.stringify(errList)).not.toContain(SECRET)
    expect(JSON.stringify(errLog)).not.toContain(SECRET)

    for (const file of walkFiles(errHome)) {
      if (resolve(file) === errEnvPath) continue
      expect(readFileSync(file, 'utf8')).not.toContain(SECRET)
    }

    await errClient('close_bridge')
  } finally {
    validRelay.stop(true)
    rejectedRelay.stop(true)
  }
}, 25_000)
