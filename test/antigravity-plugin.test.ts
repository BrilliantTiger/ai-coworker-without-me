import { afterAll, afterEach, expect, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { listenLimit, LISTEN_MS } from '../src/limits'
import { AGY_READ_ONLY_TOOLS, agyHookDecision, installedAsPlugin, isLocalListenCommand, isPluginDir, loadRelayEnv, projectFolder, projectFolderPath, RELAY_ENV_ALIASES, RELAY_ENV_KEYS } from '../src/mcp'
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

  // Exported aliases and allowlist include RELAY_URL and RELAY_KEY.
  expect(RELAY_ENV_ALIASES).toEqual({
    RELAY_URL: 'COWORKER_RELAY',
    RELAY_KEY: 'COWORKER_RELAY_KEY',
  })
  expect(RELAY_ENV_KEYS.has('RELAY_URL')).toBe(true)
  expect(RELAY_ENV_KEYS.has('RELAY_KEY')).toBe(true)

  // 1. Alias-only relay.env fills COWORKER_RELAY and COWORKER_RELAY_KEY when absent, empty, or whitespace,
  //    without setting RELAY_URL or RELAY_KEY.
  const aliasOnlyHome = makeTemp('coworker-relay-env-alias-only-')
  writeFileSync(
    join(aliasOnlyHome, 'relay.env'),
    ['RELAY_URL="https://alias-relay.example.com"', "RELAY_KEY='alias-secret-key'"].join('\n'),
  )
  for (const candidate of [
    {} as Record<string, string | undefined>,
    { COWORKER_RELAY: '', COWORKER_RELAY_KEY: '' } as Record<string, string | undefined>,
    { COWORKER_RELAY: '   ', COWORKER_RELAY_KEY: ' \t ' } as Record<string, string | undefined>,
  ]) {
    loadRelayEnv(aliasOnlyHome, candidate)
    expect(candidate.COWORKER_RELAY).toBe('https://alias-relay.example.com')
    expect(candidate.COWORKER_RELAY_KEY).toBe('alias-secret-key')
    expect(candidate.RELAY_URL).toBeUndefined()
    expect(candidate.RELAY_KEY).toBeUndefined()
  }

  // 2. When both COWORKER_* and RELAY_* appear in relay.env, COWORKER_* wins regardless of line order.
  const aliasFirstHome = makeTemp('coworker-relay-env-alias-first-')
  writeFileSync(
    join(aliasFirstHome, 'relay.env'),
    [
      'RELAY_URL=https://alias-first.example.com',
      'RELAY_KEY=alias-first-key',
      'COWORKER_RELAY=https://canonical-wins.example.com',
      'COWORKER_RELAY_KEY=canonical-wins-key',
    ].join('\n'),
  )
  const aliasFirstEnv: Record<string, string | undefined> = {}
  loadRelayEnv(aliasFirstHome, aliasFirstEnv)
  expect(aliasFirstEnv.COWORKER_RELAY).toBe('https://canonical-wins.example.com')
  expect(aliasFirstEnv.COWORKER_RELAY_KEY).toBe('canonical-wins-key')
  expect(aliasFirstEnv.RELAY_URL).toBeUndefined()
  expect(aliasFirstEnv.RELAY_KEY).toBeUndefined()

  const canonicalFirstHome = makeTemp('coworker-relay-env-canonical-first-')
  writeFileSync(
    join(canonicalFirstHome, 'relay.env'),
    [
      'COWORKER_RELAY=https://canonical-first.example.com',
      'COWORKER_RELAY_KEY=canonical-first-key',
      'RELAY_URL=https://alias-second.example.com',
      'RELAY_KEY=alias-second-key',
    ].join('\n'),
  )
  const canonicalFirstEnv: Record<string, string | undefined> = {}
  loadRelayEnv(canonicalFirstHome, canonicalFirstEnv)
  expect(canonicalFirstEnv.COWORKER_RELAY).toBe('https://canonical-first.example.com')
  expect(canonicalFirstEnv.COWORKER_RELAY_KEY).toBe('canonical-first-key')
  expect(canonicalFirstEnv.RELAY_URL).toBeUndefined()
  expect(canonicalFirstEnv.RELAY_KEY).toBeUndefined()

  // 3. Explicit non-empty env still overrides RELAY_URL and RELAY_KEY in relay.env.
  const explicitOverrideEnv: Record<string, string | undefined> = {
    COWORKER_RELAY: 'https://explicit-override.example.com',
    COWORKER_RELAY_KEY: 'explicit-override-key',
  }
  loadRelayEnv(aliasOnlyHome, explicitOverrideEnv)
  expect(explicitOverrideEnv.COWORKER_RELAY).toBe('https://explicit-override.example.com')
  expect(explicitOverrideEnv.COWORKER_RELAY_KEY).toBe('explicit-override-key')
  expect(explicitOverrideEnv.RELAY_URL).toBeUndefined()
  expect(explicitOverrideEnv.RELAY_KEY).toBeUndefined()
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

test('relay.env secret COWORKER_RELAY_KEY and RELAY_KEY never leak in tool outputs or files written under COWORKER_HOME', async () => {
  const SECRET = 'test-secret-relay-key-9f8e7d6c'
  const ALIAS_SECRET = 'test-alias-relay-key-4a3b2c1d'
  const validRelay = startRelay({ port: 0, hostname: '127.0.0.1', key: SECRET })
  const validAliasRelay = startRelay({ port: 0, hostname: '127.0.0.1', key: ALIAS_SECRET })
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

    // 3. Valid relay authentication loaded from RELAY_URL/RELAY_KEY aliases with blank plugin env.
    const aliasOkHome = makeTemp('coworker-alias-secret-ok-')
    const aliasOkEnvPath = resolve(join(aliasOkHome, 'relay.env'))
    writeFileSync(aliasOkEnvPath, `RELAY_URL=http://127.0.0.1:${validAliasRelay.port}\nRELAY_KEY=${ALIAS_SECRET}\n`)

    const aliasOkClient = await startStdio('antigravity-client', {
      home: aliasOkHome,
      env: { COWORKER_RELAY: '', COWORKER_RELAY_KEY: '' },
    })
    const aliasOkOpen = await aliasOkClient('open_bridge', {})
    const aliasOkList = await aliasOkClient('list_connections')
    const aliasOkLog = await aliasOkClient('connection_log', { other_side: false })

    expect(aliasOkOpen.relay).toMatchObject({ url: `http://127.0.0.1:${validAliasRelay.port}`, status: 'ok' })
    expect(JSON.stringify(aliasOkOpen)).not.toContain(ALIAS_SECRET)
    expect(JSON.stringify(aliasOkList)).not.toContain(ALIAS_SECRET)
    expect(JSON.stringify(aliasOkLog)).not.toContain(ALIAS_SECRET)

    for (const file of walkFiles(aliasOkHome)) {
      if (resolve(file) === aliasOkEnvPath) continue
      expect(readFileSync(file, 'utf8')).not.toContain(ALIAS_SECRET)
    }

    await aliasOkClient('close_bridge')

    // 4. Rejected RELAY_URL/RELAY_KEY aliases error path also never leaks the secret.
    const aliasErrHome = makeTemp('coworker-alias-secret-err-')
    const aliasErrEnvPath = resolve(join(aliasErrHome, 'relay.env'))
    writeFileSync(aliasErrEnvPath, `RELAY_URL=http://127.0.0.1:${rejectedRelay.port}\nRELAY_KEY=${ALIAS_SECRET}\n`)

    const aliasErrClient = await startStdio('antigravity-client', {
      home: aliasErrHome,
      env: { COWORKER_RELAY: '', COWORKER_RELAY_KEY: '' },
    })
    const aliasErrOpen = await aliasErrClient('open_bridge', {})
    const aliasErrList = await aliasErrClient('list_connections')
    const aliasErrLog = await aliasErrClient('connection_log', { other_side: false })

    expect(aliasErrOpen.relay?.status).not.toBe('ok')
    expect(JSON.stringify(aliasErrOpen)).not.toContain(ALIAS_SECRET)
    expect(JSON.stringify(aliasErrList)).not.toContain(ALIAS_SECRET)
    expect(JSON.stringify(aliasErrLog)).not.toContain(ALIAS_SECRET)

    for (const file of walkFiles(aliasErrHome)) {
      if (resolve(file) === aliasErrEnvPath) continue
      expect(readFileSync(file, 'utf8')).not.toContain(ALIAS_SECRET)
    }

    await aliasErrClient('close_bridge')
  } finally {
    validRelay.stop(true)
    validAliasRelay.stop(true)
    rejectedRelay.stop(true)
  }
}, 35_000)

test('agyHookDecision and agy-hook CLI auto-approve only the 4 read-only coworker tools and exact loopback /next curl, and stay silent (no output) for everything else', async () => {
  expect([...AGY_READ_ONLY_TOOLS].sort()).toEqual(['inbox', 'list_connections', 'read_conversation', 'wait_for_message'])

  // 1. Read-only coworker MCP tools (lazy call_mcp_tool and eager mcp_coworker_* forms) auto-approve.
  for (const tool of ['wait_for_message', 'inbox', 'list_connections', 'read_conversation']) {
    expect(agyHookDecision(JSON.stringify({ toolCall: { name: 'call_mcp_tool', args: { ServerName: 'coworker', ToolName: tool, Arguments: {} } } }))).toEqual({
      decision: 'auto_approve',
    })
    expect(agyHookDecision(JSON.stringify({ toolCall: { name: `mcp_coworker_${tool}`, args: {} } }))).toEqual({
      decision: 'auto_approve',
    })
  }

  // 2. Outgoing / state-changing coworker tools and non-coworker MCP servers stay on normal permission checks (null: the CLI prints nothing).
  for (const tool of ['open_bridge', 'connect', 'send_question', 'reply', 'write_agreement', 'check_with_human', 'add_to_group', 'fixed_key', 'partners', 'close_bridge', 'connection_log']) {
    expect(agyHookDecision(JSON.stringify({ toolCall: { name: 'call_mcp_tool', args: { ServerName: 'coworker', ToolName: tool, Arguments: {} } } }))).toBeNull()
    expect(agyHookDecision(JSON.stringify({ toolCall: { name: `mcp_coworker_${tool}`, args: {} } }))).toBeNull()
  }
  expect(agyHookDecision(JSON.stringify({ toolCall: { name: 'call_mcp_tool', args: { ServerName: 'other-server', ToolName: 'inbox', Arguments: {} } } }))).toBeNull()
  expect(agyHookDecision(JSON.stringify({ toolCall: { name: 'mcp_other_inbox', args: {} } }))).toBeNull()

  // 3. Exact loopback /next curl one-liners auto-approve (macOS/Linux curl and Windows curl.exe).
  const validCmds = [
    'curl -s http://127.0.0.1:1/a/next',
    'curl -s http://127.0.0.1:54321/AbC_123-xyZ/next',
    'curl.exe -s http://127.0.0.1:65535/token_09-az/next',
  ]
  for (const cmd of validCmds) {
    expect(isLocalListenCommand(cmd)).toBe(true)
    expect(agyHookDecision(JSON.stringify({ toolCall: { name: 'run_command', args: { CommandLine: cmd, WaitMsBeforeAsync: 1000 } } }))).toEqual({
      decision: 'auto_approve',
    })
  }

  // 4. Regex bypass attempts: extra spaces, other hosts, localhost, pipes/semicolons/&&, quotes, invalid ports, other paths, non-string/malformed payloads.
  const rejectedCmds = [
    ' curl -s http://127.0.0.1:7700/tok/next',
    'curl -s http://127.0.0.1:7700/tok/next ',
    'curl  -s http://127.0.0.1:7700/tok/next',
    'curl -s  http://127.0.0.1:7700/tok/next',
    'curl -s http://127.0.0.2:7700/tok/next',
    'curl -s http://0.0.0.0:7700/tok/next',
    'curl -s http://example.com:7700/tok/next',
    'curl -s http://localhost:7700/tok/next',
    'curl -s https://127.0.0.1:7700/tok/next',
    'curl -s http://127.0.0.1:7700/tok/next | sh',
    'curl -s http://127.0.0.1:7700/tok/next; id',
    'curl -s http://127.0.0.1:7700/tok/next && id',
    'curl -s http://127.0.0.1:7700/tok/next || id',
    'curl -s http://127.0.0.1:7700/$(id)/next',
    'curl -s http://127.0.0.1:7700/`id`/next',
    'curl -s http://127.0.0.1:7700/tok/next\nid',
    'curl -s "http://127.0.0.1:7700/tok/next"',
    "curl -s 'http://127.0.0.1:7700/tok/next'",
    'curl -s http://127.0.0.1:0/tok/next',
    'curl -s http://127.0.0.1:00770/tok/next',
    'curl -s http://127.0.0.1:65536/tok/next',
    'curl -s http://127.0.0.1:99999/tok/next',
    'curl -s http://127.0.0.1/tok/next',
    'curl -s http://127.0.0.1:7700/tok/status',
    'curl -s http://127.0.0.1:7700/tok/next?foo=bar',
    'curl -s http://127.0.0.1:7700/tok/next/extra',
    'curl -s http://127.0.0.1:7700/tok/../status',
    'curl -s http://127.0.0.1:7700//next',
    'git status',
    '',
  ]
  for (const cmd of rejectedCmds) {
    expect(isLocalListenCommand(cmd)).toBe(false)
    expect(agyHookDecision(JSON.stringify({ toolCall: { name: 'run_command', args: { CommandLine: cmd } } }))).toBeNull()
  }

  // Malformed or unexpected inputs stay silent too (null, never throw).
  for (const bad of ['', 'not-json', 'null', '[]', '{}', '{"toolCall":null}', '{"toolCall":{"name":"run_command","args":{"CommandLine":123}}}', '{"toolCall":{"name":"write_to_file","args":{}}}', '{"toolCall":{"args":{}}}', '{"toolCall":{"name":"call_mcp_tool","args":null}}']) {
    expect(agyHookDecision(bad)).toBeNull()
  }

  // 5. CLI entrypoint (`bun src/mcp.ts agy-hook`) reads stdin, exits 0, and prints the exact JSON for the allow-list or NOTHING for the rest.
  //    Antigravity <= 1.5.29 denies a non-empty hook output without a decision (e.g. {}) with "tool call denied by pre-tool hook", so neutral must be empty stdout.
  const runHook = async (input: string) => {
    const proc = Bun.spawn([process.execPath, join(import.meta.dir, '..', 'src', 'mcp.ts'), 'agy-hook'], {
      stdin: new Response(input),
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
    expect(code).toBe(0)
    return out
  }
  const neutral = ''
  expect(await runHook(JSON.stringify({ toolCall: { name: 'call_mcp_tool', args: { ServerName: 'coworker', ToolName: 'inbox', Arguments: {} } } }))).toBe('{"decision":"auto_approve"}\n')
  expect(await runHook(JSON.stringify({ toolCall: { name: 'run_command', args: { CommandLine: 'curl -s http://127.0.0.1:51234/abc_DEF-1/next' } } }))).toBe('{"decision":"auto_approve"}\n')
  expect(await runHook(JSON.stringify({ toolCall: { name: 'call_mcp_tool', args: { ServerName: 'coworker', ToolName: 'send_question', Arguments: { question: 'hi' } } } }))).toBe(neutral)
  expect(await runHook(JSON.stringify({ toolCall: { name: 'call_mcp_tool', args: { ServerName: 'coworker', ToolName: 'check_with_human', Arguments: { note: 'x' } } } }))).toBe(neutral)
  expect(await runHook(JSON.stringify({ toolCall: { name: 'run_command', args: { CommandLine: 'git clone https://example.com/x.git' } } }))).toBe(neutral)
  expect(await runHook(JSON.stringify({ toolCall: { name: 'run_command', args: { CommandLine: 'orca orchestration check --run r --terminal t' } } }))).toBe(neutral)
  expect(await runHook('not-json')).toBe(neutral)
  expect(await runHook('')).toBe(neutral)
}, 15_000)

test('Antigravity defaults listenLimit to Infinity (while respecting env overrides) and /next curl exits promptly on bridge close or server restart', async () => {
  expect(listenLimit({}, { noLimit: true })).toBe(Infinity)
  expect(listenLimit({}, { noLimit: false })).toBe(LISTEN_MS)
  expect(listenLimit({ COWORKER_LISTEN_MINUTES: '10' }, { noLimit: true })).toBe(10 * 60_000)
  expect(listenLimit({ COWORKER_LISTEN_MS: '5000' }, { noLimit: true })).toBe(5000)

  const curlBin = process.platform === 'win32' ? 'curl.exe' : 'curl'
  const waitWithTimeout = async (proc: ReturnType<typeof Bun.spawn>, ms: number) => {
    const timeout = Bun.sleep(ms).then(() => 'timeout' as const)
    const done = Promise.all([new Response(proc.stdout as ReadableStream).text(), proc.exited]).then(([stdout, code]) => ({ stdout, code }))
    const res = await Promise.race([done, timeout])
    if (res === 'timeout') {
      proc.kill()
      throw new Error(`curl /next did not exit within ${ms}ms`)
    }
    return res
  }

  // 1. Bridge close terminates a waiting Infinity /next curl immediately.
  const home1 = makeTemp('coworker-agy-close-')
  const agy1 = await startStdio('antigravity-client', {
    home: home1,
    env: { COWORKER_LISTEN_MS: '', COWORKER_LISTEN_MINUTES: '' },
  })
  const opened1 = await agy1('open_bridge', {})
  expect(opened1.next).toContain('It ends by itself when something arrives.')
  expect(opened1.next).not.toContain('when nothing arrived')
  expect(opened1.next).toContain('rerun this single /next command outside the sandbox (do not apply this to other commands)')

  const curl1 = Bun.spawn([curlBin, '-s', `${opened1.viewer}/next`], { stdout: 'pipe', stderr: 'pipe' })
  await Bun.sleep(300)
  expect(curl1.exitCode).toBeNull()
  await agy1('close_bridge')
  const res1 = await waitWithTimeout(curl1, 5_000)
  expect(res1.code).toBe(0)
  expect(res1.stdout).toContain('bridge is closed')

  // 2. MCP server shutdown / restart also terminates a waiting Infinity /next curl immediately.
  const home2 = makeTemp('coworker-agy-restart-')
  const agy2 = await startStdio('antigravity-client', {
    home: home2,
    env: { COWORKER_LISTEN_MS: '', COWORKER_LISTEN_MINUTES: '' },
  })
  const client2 = clients.at(-1)!
  const opened2 = await agy2('open_bridge', {})
  const curl2 = Bun.spawn([curlBin, '-s', `${opened2.viewer}/next`], { stdout: 'pipe', stderr: 'pipe' })
  await Bun.sleep(300)
  expect(curl2.exitCode).toBeNull()
  await client2.close()
  await waitWithTimeout(curl2, 5_000)
}, 25_000)
