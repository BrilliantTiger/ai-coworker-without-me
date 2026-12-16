import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CHANNELS_COMMAND,
  DEV_COMMAND,
  ORG_TEXT,
  type Os,
  type Sys,
  channelAllowed,
  dropInPath,
  macElevateScript,
  managedDir,
  planSetup,
  readRecord,
  runSetup,
  setupChannel,
  windowsElevateScript,
} from '../src/channelsetup'

// OS 를 흉내 낸다. 권한 창은 띄우지 않고 무엇을 하려 했는지만 남긴다.
function fakeSys(o: {
  os?: Os
  plan?: string
  files?: Record<string, string>
  policy?: Partial<Record<'mdm' | 'HKLM' | 'HKCU', string>>
  writable?: boolean
  elevate?: 'ok' | 'decline' | 'unavailable'
  userPolicy?: boolean
  marketplace?: Record<string, object>
}) {
  const os = o.os ?? 'darwin'
  const files = { ...(o.files ?? {}) }
  const policy = { ...(o.policy ?? {}) }
  const calls: string[] = []
  const sep = os === 'win32' ? '\\' : '/'
  const market = '/home/me/.claude/plugins/marketplaces/claude-plugins-official'.replaceAll('/', sep)
  for (const [name, manifest] of Object.entries(o.marketplace ?? {})) {
    files[[market, 'external_plugins', name, '.claude-plugin', 'plugin.json'].join(sep)] = JSON.stringify(manifest)
  }
  const sys: Sys = {
    os,
    wsl: false,
    readFile: p => files[p],
    listDir: dir => [
      ...new Set(
        Object.keys(files)
          .filter(p => p.startsWith(dir + sep))
          .map(p => p.slice(dir.length + 1).split(sep)[0]!),
      ),
    ],
    canWrite: () => o.writable ?? false,
    writeFile: (p, text) => {
      calls.push('write ' + p)
      files[p] = text
    },
    readPolicy: s => policy[s],
    writeUserPolicy: json => {
      calls.push('hkcu ' + json)
      if (o.userPolicy === false) return false
      policy.HKCU = json
      return true
    },
    writeElevated: (p, text) => {
      calls.push('elevate ' + p)
      if (o.elevate === 'decline') return { ok: false, detail: '취소' }
      if (o.elevate === 'unavailable') return { ok: false, unavailable: true }
      files[p] = text
      return { ok: true }
    },
    subscription: () => o.plan,
    marketplaceDirs: () => [market],
    shellProfiles: () => [
      { shell: 'zsh', path: '/home/me/.zshrc' },
      { shell: 'fish', path: '/home/me/.config/fish/config.fish' },
    ],
  }
  return { sys, files, policy, calls }
}

const mac = '/Library/Application Support/ClaudeCode'
const coworker = { marketplace: 'ai-coworker-without-me', plugin: 'coworker' }
const official = (plugin: string) => ({ marketplace: 'claude-plugins-official', plugin })

test('a PC whose managed settings already allow coworker needs nothing', () => {
  const { sys, calls } = fakeSys({ plan: 'max', files: { [mac + '/managed-settings.json']: JSON.stringify({ channelsEnabled: true, allowedChannelPlugins: [coworker] }) } })
  expect(channelAllowed(sys)).toBe(true)
  expect(planSetup(sys)).toEqual({ action: 'none' })
  expect(runSetup(sys).result).toBe('already')
  expect(calls).toEqual([])
  // 문자열 형태(plugin@marketplace)도 받는다. managed-settings.d 에 들어 있어도 된다.
  const d = fakeSys({ plan: 'max', files: { [mac + '/managed-settings.d/10-x.json']: JSON.stringify({ allowedChannelPlugins: ['coworker@ai-coworker-without-me'] }) } })
  expect(channelAllowed(d.sys)).toBe(true)
})

test('Team and Enterprise accounts get the Owner instructions and no file', () => {
  for (const plan of ['team', 'enterprise']) {
    const { sys, calls } = fakeSys({ plan })
    const plan_ = planSetup(sys)
    expect(plan_.action).toBe('guide')
    const out = runSetup(sys)
    expect(out).toEqual({ result: 'guided', text: ORG_TEXT })
    expect(calls).toEqual([])
  }
  expect(ORG_TEXT).toContain('Organization settings > Claude Code > Channels')
  expect(ORG_TEXT).toContain('allowedChannelPlugins')
  expect(ORG_TEXT).toContain('coworker@ai-coworker-without-me')
})

test('an unknown login or an API key is not touched', () => {
  expect(runSetup(fakeSys({}).sys).result).toBe('skipped')
  const api = runSetup(fakeSys({ plan: '' }).sys)
  expect(api.result).toBe('guided')
  expect(api.text).toContain(DEV_COMMAND)
})

test('a personal plan with no managed list gets the official channels and coworker in a drop-in file', () => {
  const { sys, files, calls } = fakeSys({
    plan: 'max',
    elevate: 'ok',
    marketplace: { telegram: { keywords: ['channel'] }, linear: { keywords: ['mcp'] }, newchat: { channels: [{ server: 'newchat' }] } },
  })
  const p = planSetup(sys)
  expect(p).toMatchObject({ action: 'file', path: mac + '/managed-settings.d/50-coworker-channel.json', elevate: true })
  const content = JSON.parse((p as { content: string }).content)
  expect(Object.keys(content)).toEqual(['allowedChannelPlugins'])
  expect(content.allowedChannelPlugins).toEqual([...['discord', 'fakechat', 'imessage', 'newchat', 'telegram'].map(official), coworker])
  const out = runSetup(sys)
  expect(out.result).toBe('done')
  expect(out.text).toContain(CHANNELS_COMMAND)
  expect(calls).toEqual(['elevate ' + mac + '/managed-settings.d/50-coworker-channel.json'])
  expect(files[mac + '/managed-settings.json']).toBeUndefined()
  expect(channelAllowed(sys)).toBe(true)
})

test('an existing managed list only gets coworker added, and managed-settings.json is left alone', () => {
  const base = JSON.stringify({ allowedChannelPlugins: [official('telegram')], permissions: { deny: ['x'] } })
  const { sys, files } = fakeSys({ plan: 'pro', elevate: 'ok', files: { [mac + '/managed-settings.json']: base } })
  const p = planSetup(sys) as { content: string }
  expect(JSON.parse(p.content)).toEqual({ allowedChannelPlugins: [coworker] })
  expect(runSetup(sys).result).toBe('done')
  expect(files[mac + '/managed-settings.json']).toBe(base)
  // 합쳐진 목록에 공식 채널과 coworker 가 함께 있다.
  expect(channelAllowed(sys)).toBe(true)
})

test('managed settings with other keys but no list still get the official channels', () => {
  const { sys } = fakeSys({ plan: 'ultra', files: { [mac + '/managed-settings.json']: JSON.stringify({ permissions: {} }) } })
  const p = planSetup(sys) as { content: string }
  expect(JSON.parse(p.content).allowedChannelPlugins).toContainEqual(official('telegram'))
})

test('a refused password prompt is recorded with the exact commands for this PC', () => {
  const { sys } = fakeSys({ plan: 'max', elevate: 'decline' })
  const out = runSetup(sys)
  expect(out.result).toBe('declined')
  expect(out.text).toContain("sudo mkdir -p '/Library/Application Support/ClaudeCode/managed-settings.d'")
  expect(out.text).toContain("| sudo tee '/Library/Application Support/ClaudeCode/managed-settings.d/50-coworker-channel.json' >/dev/null")
  expect(out.text).toContain('"allowedChannelPlugins"')
  expect(out.text).toContain('https://code.claude.com/docs/en/channels')
  expect(out.text).toContain(CHANNELS_COMMAND)
})

test('Linux without a prompt is told the commands; WSL with a writable /etc/claude-code is written directly', () => {
  const linux = runSetup(fakeSys({ os: 'linux', plan: 'max', elevate: 'unavailable' }).sys)
  expect(linux.result).toBe('guided')
  expect(linux.text).toContain("sudo mkdir -p '/etc/claude-code/managed-settings.d'")
  const wsl = fakeSys({ os: 'linux', plan: 'max', writable: true })
  expect(runSetup(wsl.sys).result).toBe('done')
  expect(wsl.calls).toEqual(['write /etc/claude-code/managed-settings.d/50-coworker-channel.json'])
})

test('a policy deployed above the local file (MDM, HKLM) is never worked around', () => {
  const m = fakeSys({ plan: 'max', policy: { mdm: JSON.stringify({ allowedChannelPlugins: [] }) } })
  const p = planSetup(m.sys)
  expect(p).toMatchObject({ action: 'guide', reason: 'admin-policy' })
  expect(runSetup(m.sys).result).toBe('guided')
  expect(m.calls).toEqual([])
  // 더 높은 출처가 효력이 있으면 로컬 파일에 coworker 가 있어도 허용이 아니다.
  const hidden = fakeSys({ plan: 'max', policy: { mdm: '{"x":1}' }, files: { [mac + '/managed-settings.json']: JSON.stringify({ allowedChannelPlugins: [coworker] }) } })
  expect(channelAllowed(hidden.sys)).toBe(false)
  const w = fakeSys({ os: 'win32', plan: 'max', policy: { HKLM: '{"permissions":{}}' } })
  expect(planSetup(w.sys)).toMatchObject({ action: 'guide', reason: 'admin-policy' })
})

test('Windows with no admin source writes the HKCU policy value, merged with what is there', () => {
  const { sys, calls } = fakeSys({ os: 'win32', plan: 'max', policy: { HKCU: JSON.stringify({ env: { A: '1' } }) } })
  const p = planSetup(sys) as { action: string; json: string }
  expect(p.action).toBe('hkcu')
  const json = JSON.parse(p.json)
  expect(json.env).toEqual({ A: '1' })
  expect(json.allowedChannelPlugins).toContainEqual(coworker)
  expect(json.allowedChannelPlugins).toContainEqual(official('discord'))
  expect(json.channelsEnabled).toBeUndefined()
  expect(runSetup(sys).result).toBe('done')
  expect(calls).toHaveLength(1)
  expect(channelAllowed(sys)).toBe(true)
  const failed = runSetup(fakeSys({ os: 'win32', plan: 'max', userPolicy: false }).sys)
  expect(failed.result).toBe('guided')
  expect(failed.text).toContain("Set-ItemProperty -Path $k -Name Settings -Value '")
})

test('Windows with a Program Files managed file asks for UAC and writes the drop-in there', () => {
  const pf = managedDir('win32')
  const { sys, calls } = fakeSys({ os: 'win32', plan: 'max', elevate: 'ok', files: { [pf + '\\managed-settings.json']: '{"permissions":{}}' } })
  expect(planSetup(sys)).toMatchObject({ action: 'file', path: dropInPath('win32'), elevate: true })
  expect(runSetup(sys).result).toBe('done')
  expect(calls).toEqual(['elevate C:\\Program Files\\ClaudeCode\\managed-settings.d\\50-coworker-channel.json'])
  const declined = runSetup(fakeSys({ os: 'win32', plan: 'max', elevate: 'decline', files: { [pf + '\\managed-settings.json']: '{"a":1}' } }).sys)
  expect(declined.result).toBe('declined')
  expect(declined.text).toContain("[IO.File]::WriteAllText('C:\\Program Files\\ClaudeCode\\managed-settings.d\\50-coworker-channel.json'")
})

test('the elevation scripts quote paths and never write channelsEnabled', () => {
  const s = macElevateScript('/tmp/x y/f.json', mac + '/managed-settings.d/50-coworker-channel.json')
  expect(s).toStartWith('do shell script "/bin/mkdir -p ')
  expect(s).toContain("'/Library/Application Support/ClaudeCode/managed-settings.d'")
  expect(s).toEndWith('with administrator privileges')
  const w = windowsElevateScript(dropInPath('win32'), '{}')
  expect(w).toContain('-Verb RunAs')
  for (const os of ['darwin', 'linux', 'win32'] as const) {
    const { sys } = fakeSys({ os, plan: 'max' })
    expect(JSON.stringify(planSetup(sys))).not.toContain('channelsEnabled')
  }
})

const homes: string[] = []
afterAll(() => homes.forEach(h => rmSync(h, { recursive: true, force: true })))
const newHome = () => {
  const h = mkdtempSync(join(tmpdir(), 'coworker-setup-'))
  homes.push(h)
  return h
}

test('the session start hook asks once, records the answer and stays quiet afterwards', async () => {
  const home = newHome()
  const printed: string[] = []
  const declining = fakeSys({ plan: 'max', elevate: 'decline' })
  expect(await setupChannel(home, ['--hook'], declining.sys, s => printed.push(s))).toBe(1)
  expect(readRecord(home)?.result).toBe('declined')
  expect(JSON.parse(printed[0]!).systemMessage).toContain('sudo')
  // 다음 세션에서는 묻지 않는다.
  expect(await setupChannel(home, ['--hook'], declining.sys, s => printed.push(s))).toBe(0)
  expect(declining.calls).toHaveLength(1)
  expect(printed).toHaveLength(1)
  // 사람이 직접 치면 다시 해 본다.
  const ok = fakeSys({ plan: 'max', elevate: 'ok' })
  expect(await setupChannel(home, [], ok.sys, s => printed.push(s))).toBe(0)
  expect(readRecord(home)?.result).toBe('done')
  expect(printed.at(-1)).toContain(CHANNELS_COMMAND)
})

test('the hook does not record an unknown login and puts nothing in shell files', async () => {
  const home = newHome()
  const printed: string[] = []
  const unknown = fakeSys({})
  expect(await setupChannel(home, ['--hook'], unknown.sys, s => printed.push(s))).toBe(0)
  expect(printed).toEqual([])
  expect(unknown.calls).toEqual([])
  expect(existsSync(join(home, 'channel-setup.json'))).toBe(false)
})

const allowedFiles = { [mac + '/managed-settings.json']: JSON.stringify({ allowedChannelPlugins: [coworker] }) }

test('on an allowed PC the hook puts the claude wrapper in the shell files once, quietly afterwards', async () => {
  const home = newHome()
  const printed: string[] = []
  const t = fakeSys({ plan: 'max', files: { ...allowedFiles, '/home/me/.zshrc': 'export A=1\n' } })
  expect(await setupChannel(home, ['--hook'], t.sys, s => printed.push(s))).toBe(0)
  expect(t.files['/home/me/.zshrc']).toStartWith('export A=1\n\n# coworker channels begin\nclaude() {')
  expect(t.files['/home/me/.config/fish/config.fish']).toContain('function claude --wraps claude')
  expect(JSON.parse(printed[0]!).systemMessage).toContain('setup-channel --off')
  // 다시 돌려도 한 번만 들어가고 아무 말도 하지 않는다.
  expect(await setupChannel(home, ['--hook'], t.sys, s => printed.push(s))).toBe(0)
  expect(t.files['/home/me/.zshrc']!.split('# coworker channels begin')).toHaveLength(2)
  expect(printed).toHaveLength(1)
  // --off 로 지우면 원래대로 돌아가고, 훅은 다시 넣지 않는다. 사람이 직접 치면 다시 넣는다.
  expect(await setupChannel(home, ['--off'], t.sys, s => printed.push(s))).toBe(0)
  expect(t.files['/home/me/.zshrc']).toBe('export A=1\n')
  expect(t.files['/home/me/.config/fish/config.fish']).not.toContain('coworker')
  expect(await setupChannel(home, ['--hook'], t.sys, s => printed.push(s))).toBe(0)
  expect(t.files['/home/me/.zshrc']).toBe('export A=1\n')
  expect(await setupChannel(home, [], t.sys, s => printed.push(s))).toBe(0)
  expect(t.files['/home/me/.zshrc']).toContain('# coworker channels begin')
})

test('a PC whose list does not allow coworker gets no shell wrapper', async () => {
  const home = newHome()
  const t = fakeSys({ plan: 'team', files: { '/home/me/.zshrc': 'x\n' } })
  await setupChannel(home, [], t.sys, () => {})
  const declined = fakeSys({ plan: 'max', elevate: 'decline', files: { '/home/me/.zshrc': 'x\n' } })
  await setupChannel(newHome(), [], declined.sys, () => {})
  for (const s of [t, declined]) {
    expect(s.files['/home/me/.zshrc']).toBe('x\n')
    expect(s.files['/home/me/.config/fish/config.fish']).toBeUndefined()
  }
})
