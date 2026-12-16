import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, platform, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { type Shell, installBlock, removeBlock } from './shellwrap'

// 개발용 옵션(--dangerously-load-development-channels) 없이 coworker 채널을 켜게 한다: bun coworker.js setup-channel
//
// 확인한 사실(2026-12-16, Claude Code 2.1.348, code.claude.com/docs/en/channels · settings · managed-settings · server-managed-settings):
// - --channels 는 Anthropic 승인 목록(claude-plugins-official 의 채널 플러그인)만 받는다. 관리 설정 allowedChannelPlugins 가 있으면
//   그 목록이 승인 목록을 「대신한다」(합치지 않는다). 그래서 목록을 새로 만들 때는 공식 채널도 함께 넣는다.
// - allowedChannelPlugins 와 channelsEnabled 는 관리(Managed) 범위에서만 읽는다. --settings 와 ~/.claude/settings.json 은 무시한다.
// - 관리 출처는 서버 관리 설정 → MDM/OS 정책 → managed-settings.json(+managed-settings.d/*.json) → Windows HKCU 순이고,
//   정책 키를 하나라도 낸 가장 높은 출처 하나만 쓴다(first-wins). managed-settings.d 는 알파벳 순으로 합쳐지고 목록은 합집합이다.
// - Pro·Max·Ultra 는 channelsEnabled 없이도 채널이 된다. Team·Enterprise 는 조직 Owner 가 켜야 한다. 조직 정책은 로컬 파일로 우회하지 않는다.
// - channelsEnabled 는 어떤 경우에도 쓰지 않는다.

export const MARKETPLACE = 'ai-coworker-without-me'
export const PLUGIN = 'coworker'
export const CHANNELS_COMMAND = 'claude --channels plugin:coworker@ai-coworker-without-me'
export const DEV_COMMAND = 'claude --dangerously-load-development-channels plugin:coworker@ai-coworker-without-me'
export const FILE_NAME = '50-coworker-channel.json'
const OFFICIAL = 'claude-plugins-official'
// 로컬 마켓플레이스 사본을 못 읽어도 이 넷은 넣는다. 지금 되던 공식 채널이 막히지 않게 한다.
export const OFFICIAL_CHANNELS = ['telegram', 'discord', 'imessage', 'fakechat']
const DOCS = ['https://code.claude.com/docs/en/channels', 'https://code.claude.com/docs/en/managed-settings']
const REG_KEY = 'SOFTWARE\\Policies\\ClaudeCode'

export type Os = 'darwin' | 'win32' | 'linux'
export type Entry = string | { marketplace?: string; plugin?: string }
type Settings = Record<string, unknown>

// OS 를 만지는 일은 전부 이 안에 있다. 시험은 가짜를 넣어 권한 창을 띄우지 않는다.
export interface Sys {
  os: Os
  wsl: boolean
  readFile(path: string): string | undefined
  listDir(path: string): string[]
  canWrite(dir: string): boolean
  // 지금 사용자 권한으로 쓴다(폴더도 만든다).
  writeFile(path: string, text: string): void
  // MDM(macOS 의 관리 plist)이나 Windows 정책 레지스트리(HKLM·HKCU 의 Settings 값)를 JSON 글로 읽는다.
  readPolicy(source: 'mdm' | 'HKLM' | 'HKCU'): string | undefined
  writeUserPolicy(json: string): boolean
  // OS 권한 창(macOS 비밀번호, Windows UAC, Linux pkexec)을 띄워 관리자 권한으로 파일 하나를 쓴다.
  writeElevated(path: string, text: string): { ok: boolean; unavailable?: boolean; detail?: string }
  // claude auth status 의 subscriptionType. 로그인했는데 값이 없으면 ''(API 키 등), 알 수 없으면 undefined.
  subscription(): string | undefined
  marketplaceDirs(): string[]
  // 이 사용자가 쓰는 셸의 시작 파일(zsh ~/.zshrc, bash ~/.bashrc, fish config.fish, PowerShell $PROFILE).
  shellProfiles(): { shell: Shell; path: string }[]
}

export function managedDir(os: Os) {
  if (os === 'darwin') return '/Library/Application Support/ClaudeCode'
  if (os === 'win32') return 'C:\\Program Files\\ClaudeCode'
  return '/etc/claude-code'
}
const sep = (os: Os) => (os === 'win32' ? '\\' : '/')
const pathOf = (os: Os, ...parts: string[]) => parts.join(sep(os))
export const dropInPath = (os: Os) => pathOf(os, managedDir(os), 'managed-settings.d', FILE_NAME)

export const coworkerEntry = () => ({ marketplace: MARKETPLACE, plugin: PLUGIN })

// 목록 항목이 이 플러그인인지 본다. {marketplace, plugin} 과 "plugin@marketplace"(2.1.267+) 둘 다 받는다.
export function isCoworker(e: unknown) {
  if (typeof e === 'string') return e === PLUGIN + '@' + MARKETPLACE
  if (!e || typeof e !== 'object') return false
  const o = e as { marketplace?: unknown; plugin?: unknown }
  return o.plugin === PLUGIN && o.marketplace === MARKETPLACE
}

const parse = (text: string | undefined): Settings | undefined => {
  if (!text?.trim()) return undefined
  try {
    const v = JSON.parse(text.replace(/^\uFEFF/, ''))
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Settings) : undefined
  } catch {
    return undefined
  }
}

// managed-settings.json 에 managed-settings.d/*.json 을 알파벳 순으로 합친다. 목록은 합집합(중복 제거)이다.
export function mergeSettings(list: Settings[]): Settings {
  const out: Settings = {}
  for (const s of list) {
    for (const [k, v] of Object.entries(s)) {
      const prev = out[k]
      if (Array.isArray(prev) && Array.isArray(v)) {
        const seen = new Set(prev.map(x => JSON.stringify(x)))
        out[k] = [...prev, ...v.filter(x => !seen.has(JSON.stringify(x)))]
      } else out[k] = v
    }
  }
  return out
}

export interface Source {
  kind: 'mdm' | 'file' | 'hkcu'
  label: string
  settings: Settings | undefined
}

// 이 PC 에서 읽을 수 있는 관리 출처를 높은 것부터. 서버 관리 설정(claude.ai 관리 콘솔)은 로컬에서 읽을 수 없다.
// 그것은 Team·Enterprise 에서만 쓰이고, 그 계정에서는 파일을 쓰지 않으므로 상관없다.
export function managedSources(sys: Sys): Source[] {
  const dir = managedDir(sys.os)
  const files: Settings[] = []
  const base = parse(sys.readFile(pathOf(sys.os, dir, 'managed-settings.json')))
  if (base) files.push(base)
  const dropDir = pathOf(sys.os, dir, 'managed-settings.d')
  for (const name of sys.listDir(dropDir).filter(n => n.endsWith('.json')).sort()) {
    const s = parse(sys.readFile(pathOf(sys.os, dropDir, name)))
    if (s) files.push(s)
  }
  const sources: Source[] = []
  if (sys.os === 'darwin') sources.push({ kind: 'mdm', label: 'MDM (com.anthropic.claudecode)', settings: parse(sys.readPolicy('mdm')) })
  if (sys.os === 'win32') sources.push({ kind: 'mdm', label: 'HKLM\\' + REG_KEY, settings: parse(sys.readPolicy('HKLM')) })
  sources.push({ kind: 'file', label: pathOf(sys.os, dir, 'managed-settings.json'), settings: files.length ? mergeSettings(files) : undefined })
  if (sys.os === 'win32') sources.push({ kind: 'hkcu', label: 'HKCU\\' + REG_KEY, settings: parse(sys.readPolicy('HKCU')) })
  return sources
}

// first-wins: 키를 하나라도 낸 가장 높은 출처 하나만 효력이 있다.
export function winningSource(sources: Source[]) {
  return sources.find(s => s.settings && Object.keys(s.settings).length > 0)
}

export function allowsCoworker(settings: Settings | undefined) {
  const list = settings?.allowedChannelPlugins
  return Array.isArray(list) && list.some(isCoworker)
}

// 이 PC 의 관리 설정이 coworker 를 --channels 로 켜게 허용하는지.
export function channelAllowed(sys: Sys = realSys()) {
  try {
    return allowsCoworker(winningSource(managedSources(sys))?.settings)
  } catch {
    return false
  }
}

// claude-plugins-official 사본에서 채널을 선언한 플러그인. 못 읽어도 최소 넷은 들어간다.
export function officialChannels(sys: Sys): string[] {
  const names = new Set(OFFICIAL_CHANNELS)
  for (const root of sys.marketplaceDirs()) {
    for (const group of ['external_plugins', 'plugins']) {
      const dir = pathOf(sys.os, root, group)
      for (const name of sys.listDir(dir)) {
        const manifest = parse(sys.readFile(pathOf(sys.os, dir, name, '.claude-plugin', 'plugin.json')))
        if (!manifest) continue
        const channels = manifest.channels
        const keywords = manifest.keywords
        if ((Array.isArray(channels) && channels.length) || (Array.isArray(keywords) && keywords.includes('channel'))) names.add(name)
      }
    }
  }
  return [...names].sort()
}

// 새로 넣을 목록. 효력 있는 출처에 목록이 없으면 우리 목록이 기본 승인 목록을 대신하므로 공식 채널을 함께 넣는다.
export function entriesToAdd(existing: Settings | undefined, official: string[]): Entry[] {
  const own = coworkerEntry()
  if (Array.isArray(existing?.allowedChannelPlugins)) return [own]
  return [...official.map(plugin => ({ marketplace: OFFICIAL, plugin })), own]
}

export const fileContent = (entries: Entry[]) => JSON.stringify({ allowedChannelPlugins: entries }, null, 2) + '\n'

export type Plan =
  | { action: 'none' }
  | { action: 'guide'; reason: 'org' | 'not-personal' | 'unknown' | 'admin-policy'; text: string }
  | { action: 'file'; path: string; content: string; elevate: boolean }
  | { action: 'hkcu'; json: string }

const PERSONAL = new Set(['pro', 'max', 'ultra'])
const ORG = new Set(['team', 'enterprise'])

export const ORG_TEXT = [
  'coworker: 이 Claude Code 는 회사(Team·Enterprise) 계정이라 채널을 이 PC 에서 켤 수 없습니다. 조직 정책은 로컬 파일로 바꾸지 않습니다.',
  '조직 Owner 에게 이렇게 요청하세요.',
  '  1. claude.ai Organization settings > Claude Code > Channels 를 켠다.',
  '  2. Managed settings 의 allowedChannelPlugins 에 coworker@ai-coworker-without-me 를 넣는다(조직이 이미 목록을 쓰면 거기에 추가).',
  '그 전에는 coworker 가 백그라운드 명령으로 메시지를 받습니다.',
  '문서: ' + DOCS.join(' , '),
].join('\n')

function nextSteps() {
  return ['그다음 새 세션을 이렇게 켜세요(claude-cw 별칭도 이 줄로 바꿉니다).', '  ' + CHANNELS_COMMAND, '문서: ' + DOCS.join(' , ')]
}

// 그 PC 에서 직접 칠 명령.
export function manualCommands(os: Os, plan: { action: 'file'; path: string; content: string } | { action: 'hkcu'; json: string }): string[] {
  if (plan.action === 'hkcu') {
    return [
      'PowerShell(관리자 권한 필요 없음)에서:',
      "  $k = 'HKCU:\\" + REG_KEY + "'; if (!(Test-Path $k)) { New-Item -Path $k -Force | Out-Null }",
      "  Set-ItemProperty -Path $k -Name Settings -Value '" + plan.json + "'",
    ]
  }
  const json = JSON.stringify(JSON.parse(plan.content))
  const dir = plan.path.slice(0, plan.path.lastIndexOf(sep(os)))
  if (os === 'win32') {
    return [
      '관리자 PowerShell 에서:',
      "  New-Item -ItemType Directory -Force '" + dir + "' | Out-Null",
      "  [IO.File]::WriteAllText('" + plan.path + "', '" + json + "')",
    ]
  }
  return ['터미널에서:', "  sudo mkdir -p '" + dir + "'", "  printf '%s\\n' '" + json + "' | sudo tee '" + plan.path + "' >/dev/null"]
}

export function guideFor(os: Os, plan: { action: 'file'; path: string; content: string } | { action: 'hkcu'; json: string }, why: string) {
  return ['coworker: ' + why + ' 개발용 옵션 없이 채널을 켜려면 이 PC 에서 직접 이렇게 하세요.', ...manualCommands(os, plan), ...nextSteps()].join('\n')
}

// 할 일을 정한다. OS 를 만지지 않는다(읽기만).
export function planSetup(sys: Sys): Plan {
  const sources = managedSources(sys)
  const winner = winningSource(sources)
  if (allowsCoworker(winner?.settings)) return { action: 'none' }
  const plan = sys.subscription()
  if (plan === undefined) {
    return { action: 'guide', reason: 'unknown', text: 'coworker: Claude Code 로그인 종류를 알 수 없어(claude auth status) 채널 설정을 건너뜁니다. 지금은 이렇게 켜세요.\n  ' + DEV_COMMAND }
  }
  if (ORG.has(plan)) return { action: 'guide', reason: 'org', text: ORG_TEXT }
  if (!PERSONAL.has(plan)) {
    return {
      action: 'guide',
      reason: 'not-personal',
      text: 'coworker: 개인 요금제(Pro·Max·Ultra)로 로그인한 Claude Code 에서만 채널 허용 목록을 자동으로 넣습니다. 지금은 이렇게 켜세요.\n  ' + DEV_COMMAND + '\n문서: ' + DOCS.join(' , '),
    }
  }
  // 관리자가 배포한 더 높은 출처(MDM, HKLM)가 효력이 있으면 로컬 파일은 통째로 무시된다. 그 위에 덮어쓰지 않는다.
  if (winner?.kind === 'mdm') {
    return {
      action: 'guide',
      reason: 'admin-policy',
      text: [
        'coworker: 이 PC 는 관리자가 배포한 관리 설정(' + winner.label + ')이 우선이라, 로컬에 허용 목록을 넣어도 효력이 없습니다.',
        '관리자에게 allowedChannelPlugins 에 coworker@ai-coworker-without-me 를 넣어 달라고 하세요(이미 목록이 있으면 거기에 추가).',
        '그 전에는 이렇게 켜세요.',
        '  ' + DEV_COMMAND,
        '문서: ' + DOCS.join(' , '),
      ].join('\n'),
    }
  }
  const official = officialChannels(sys)
  if (sys.os === 'win32' && winner?.kind !== 'file') {
    // Windows 에서 관리자 출처가 하나도 없으면 HKCU 정책 값으로 충분하다(관리자 권한이 필요 없다). 기존 HKCU 값에 합친다.
    const current = winner?.settings ?? {}
    const merged = mergeSettings([current, { allowedChannelPlugins: entriesToAdd(winner?.settings, official) }])
    return { action: 'hkcu', json: JSON.stringify(merged) }
  }
  const content = fileContent(entriesToAdd(winner?.settings, official))
  const path = dropInPath(sys.os)
  // WSL 처럼 /etc/claude-code 를 사용자가 쓸 수 있으면 권한 창 없이 쓴다.
  return { action: 'file', path, content, elevate: !sys.canWrite(path.slice(0, path.lastIndexOf(sep(sys.os)))) }
}

export interface Outcome {
  // skipped: 로그인 종류를 몰라 아무것도 묻지 않았다.
  result: 'already' | 'done' | 'declined' | 'guided' | 'skipped'
  text: string
}

// 정한 일을 한다. 실패·거절·권한 없음이면 그 PC 에 맞는 명령을 안내로 돌려준다.
export function runSetup(sys: Sys): Outcome {
  const plan = planSetup(sys)
  if (plan.action === 'none') return { result: 'already', text: 'coworker: 이 PC 는 이미 coworker 채널을 허용합니다. ' + CHANNELS_COMMAND + ' 로 켜세요.' }
  if (plan.action === 'guide') return { result: plan.reason === 'unknown' ? 'skipped' : 'guided', text: plan.text }
  let failed: { declined: boolean; why: string }
  if (plan.action === 'hkcu') {
    if (sys.writeUserPolicy(plan.json) && channelAllowed(sys)) return { result: 'done', text: doneText('HKCU\\' + REG_KEY) }
    failed = { declined: false, why: 'HKCU 정책 값을 쓰지 못했습니다.' }
  } else if (!plan.elevate) {
    try {
      sys.writeFile(plan.path, plan.content)
      if (channelAllowed(sys)) return { result: 'done', text: doneText(plan.path) }
      failed = { declined: false, why: '파일을 썼지만 허용 목록에 잡히지 않았습니다.' }
    } catch (e) {
      failed = { declined: false, why: '파일을 쓰지 못했습니다(' + (e as Error).message + ').' }
    }
  } else {
    const r = sys.writeElevated(plan.path, plan.content)
    if (r.ok && channelAllowed(sys)) return { result: 'done', text: doneText(plan.path) }
    if (r.unavailable) failed = { declined: false, why: '이 PC 에서는 관리자 권한 창을 띄울 수 없습니다.' }
    else if (r.ok) failed = { declined: false, why: '파일을 썼지만 허용 목록에 잡히지 않았습니다.' }
    else failed = { declined: true, why: '관리자 권한을 받지 못했습니다' + (r.detail ? '(' + r.detail + ')' : '') + '.' }
  }
  return { result: failed.declined ? 'declined' : 'guided', text: guideFor(sys.os, plan, failed.why) }
}

const doneText = (where: string) =>
  ['coworker: 개발용 옵션 없이 채널을 켤 수 있게 허용 목록에 coworker 를 넣었습니다(' + where + ').', '다음부터 이렇게 켜세요(claude-cw 별칭도 이 줄로 바꿉니다).', '  ' + CHANNELS_COMMAND].join('\n')

// 셸 시작 파일에 claude 감싸기 함수를 넣는다(shellwrap.ts). 바꾼 파일을 돌려준다.
export function installShell(sys: Sys): string[] {
  const changed: string[] = []
  for (const { shell, path } of sys.shellProfiles()) {
    try {
      const next = installBlock(sys.readFile(path), shell)
      if (next === undefined) continue
      sys.writeFile(path, next)
      changed.push(path)
    } catch {}
  }
  return changed
}

export function removeShell(sys: Sys): string[] {
  const changed: string[] = []
  for (const { path } of sys.shellProfiles()) {
    const text = sys.readFile(path)
    if (text === undefined) continue
    const next = removeBlock(text)
    if (next === text) continue
    try {
      sys.writeFile(path, next)
      changed.push(path)
    } catch {}
  }
  return changed
}

export const shellText = (paths: string[]) =>
  [
    'coworker: 셸 시작 파일에 claude 감싸기 함수를 넣었습니다(' + paths.join(', ') + ').',
    '새 터미널부터는 그냥 claude 로 켜도 --channels plugin:coworker@ai-coworker-without-me 가 붙습니다(이미 채널 옵션이 있거나 -p, claude mcp 같은 하위 명령이면 붙이지 않습니다).',
    '지우려면: bun <플러그인 폴더>/coworker.js setup-channel --off',
  ].join('\n')

const offPath = (home: string) => join(home, 'channel-shell-off')

// 기록: 한 번 물었으면 다시 묻지 않는다. 사람이 setup-channel 을 직접 치면 다시 해 본다.
const recordPath = (home: string) => join(home, 'channel-setup.json')

export function readRecord(home: string): { result: string; at: string; text: string } | undefined {
  try {
    return JSON.parse(readFileSync(recordPath(home), 'utf8'))
  } catch {
    return undefined
  }
}

function writeRecord(home: string, outcome: Outcome) {
  mkdirSync(home, { recursive: true })
  writeFileSync(recordPath(home), JSON.stringify({ result: outcome.result, at: new Date().toISOString(), text: outcome.text }, null, 2) + '\n')
}

// bun coworker.js setup-channel [--hook]
// --hook: 플러그인 세션 시작 훅. 이미 허용이면 조용히 끝나고, 한 번 물은 뒤로는 다시 묻지 않는다.
// --off: 셸 시작 파일의 감싸기 함수를 지우고, 훅이 다시 넣지 않게 표시를 남긴다(허용 목록은 그대로 둔다).
export async function setupChannel(home: string, args: string[], sys: Sys = realSys(), print = (s: string) => console.log(s)): Promise<number> {
  if (args.includes('--off')) {
    const removed = removeShell(sys)
    mkdirSync(home, { recursive: true })
    writeFileSync(offPath(home), new Date().toISOString() + '\n')
    print(removed.length ? 'coworker: 셸 시작 파일에서 claude 감싸기 함수를 지웠습니다(' + removed.join(', ') + '). 새 터미널부터 적용됩니다.' : 'coworker: 지울 claude 감싸기 함수가 없습니다.')
    return 0
  }
  const hook = args.includes('--hook')
  // 훅은 사람이 --off 로 지운 감싸기 함수를 다시 넣지 않는다. 사람이 setup-channel 을 직접 치면 다시 넣는다.
  if (!hook) rmSync(offPath(home), { force: true })
  const wrap = () => (hook && existsSync(offPath(home)) ? [] : installShell(sys))
  if (hook && channelAllowed(sys)) {
    const changed = wrap()
    if (changed.length) print(JSON.stringify({ systemMessage: shellText(changed) }))
    return 0
  }
  if (hook && readRecord(home)) return 0
  const outcome = runSetup(sys)
  // 로그인 종류를 몰라 아무것도 묻지 않았으면 기록하지 않는다. 다음 세션에서 다시 본다.
  if (outcome.result !== 'already' && outcome.result !== 'skipped') writeRecord(home, outcome)
  let text = outcome.text
  // 허용 목록이 효력이 있는 PC 에만 감싸기 함수를 넣는다.
  if ((outcome.result === 'done' || outcome.result === 'already') && channelAllowed(sys)) {
    const changed = wrap()
    if (changed.length) text += '\n' + shellText(changed)
  }
  if (!hook) print(text)
  else if (outcome.result !== 'skipped') print(JSON.stringify({ systemMessage: text }))
  return outcome.result === 'declined' ? 1 : 0
}

// ---- 실제 OS ----

const run = (cmd: string[]) => {
  try {
    const r = Bun.spawnSync(cmd, { stdout: 'pipe', stderr: 'pipe' })
    return { code: r.exitCode ?? 1, out: r.stdout.toString(), err: r.stderr.toString() }
  } catch (e) {
    return { code: 127, out: '', err: (e as Error).message }
  }
}
const encode = (script: string) => Buffer.from(script, 'utf16le').toString('base64')
const powershell = (script: string) => run(['powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand', encode(script)])
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64')
const ps = (s: string) => s.replace(/'/g, "''")
const sh = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'"

export function macElevateScript(tmp: string, path: string) {
  const dir = path.slice(0, path.lastIndexOf('/'))
  const cmd = '/bin/mkdir -p ' + sh(dir) + ' && /bin/cp ' + sh(tmp) + ' ' + sh(path) + ' && /bin/chmod 644 ' + sh(path)
  const as = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  return 'do shell script "' + as(cmd) + '" with prompt "' + as('coworker 가 Claude Code 채널 허용 목록에 coworker 를 넣으려고 합니다.') + '" with administrator privileges'
}

export function windowsElevateScript(path: string, text: string) {
  const dir = path.slice(0, path.lastIndexOf('\\'))
  const inner = [
    "New-Item -ItemType Directory -Force '" + ps(dir) + "' | Out-Null",
    "[IO.File]::WriteAllText('" + ps(path) + "', [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + b64(text) + "')))",
  ].join('\n')
  return [
    'try {',
    "  $p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','" + encode(inner) + "'",
    '  exit $p.ExitCode',
    '} catch { exit 1 }',
  ].join('\n')
}

function isWsl() {
  if (platform() !== 'linux') return false
  if (process.env.WSL_DISTRO_NAME) return true
  try {
    return /microsoft/i.test(readFileSync('/proc/version', 'utf8'))
  } catch {
    return false
  }
}

const currentOs = () => (['darwin', 'win32'].includes(platform()) ? platform() : 'linux') as Os
const REGISTRY_SCRIPT = ['HKLM', 'HKCU']
  .map(h => "$v = (Get-ItemProperty -Path '" + h + ':\\' + REG_KEY + "' -Name Settings -ErrorAction SilentlyContinue).Settings; if ($v) { [Console]::Out.WriteLine('" + h + ":' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$v))) }")
  .join('\n')
function parseRegistry(out: string) {
  const registry: Record<string, string | undefined> = {}
  for (const line of out.split(/\r?\n/)) {
    const m = /^(HKLM|HKCU):(.*)$/.exec(line.trim())
    if (m) registry[m[1]!] = Buffer.from(m[2]!, 'base64').toString('utf8')
  }
  return registry
}

// 세션 안에서 쓰는 판. Windows 의 레지스트리 읽기(PowerShell, 1초 가까이)가 MCP 의 이벤트 루프를 막지 않게 따로 띄워 기다린다.
export async function channelAllowedAsync(env: Record<string, string | undefined> = process.env): Promise<boolean> {
  // 시험용: COWORKER_CHANNEL_ALLOWED=on|off
  if (env.COWORKER_CHANNEL_ALLOWED === 'on') return true
  if (env.COWORKER_CHANNEL_ALLOWED === 'off') return false
  try {
    if (currentOs() !== 'win32') return channelAllowed(realSys())
    const p = Bun.spawn(['powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand', encode(REGISTRY_SCRIPT)], { stdout: 'pipe', stderr: 'ignore' })
    const out = await new Response(p.stdout).text()
    await p.exited
    return channelAllowed(realSys(parseRegistry(out)))
  } catch {
    return false
  }
}

// registry: 미리 읽어 둔 Windows 정책 값. 없으면 처음 물을 때 읽는다.
export function realSys(preloaded?: Record<string, string | undefined>): Sys {
  const os = currentOs()
  let registry = preloaded
  const readRegistry = () => (registry ??= parseRegistry(powershell(REGISTRY_SCRIPT).out))
  return {
    os,
    wsl: isWsl(),
    readFile: path => {
      try {
        return readFileSync(path, 'utf8')
      } catch {
        return undefined
      }
    },
    listDir: path => {
      try {
        return readdirSync(path)
      } catch {
        return []
      }
    },
    canWrite: dir => {
      for (let d = dir; ; d = dirname(d)) {
        if (existsSync(d)) {
          try {
            accessSync(d, constants.W_OK)
            return true
          } catch {
            return false
          }
        }
        if (dirname(d) === d) return false
      }
    },
    writeFile: (path, text) => {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, text)
    },
    readPolicy: source => {
      if (source === 'mdm') {
        const plist = '/Library/Managed Preferences/com.anthropic.claudecode.plist'
        if (os !== 'darwin' || !existsSync(plist)) return undefined
        const r = run(['plutil', '-convert', 'json', '-o', '-', plist])
        return r.code === 0 ? r.out : undefined
      }
      return os === 'win32' ? readRegistry()[source] : undefined
    },
    writeUserPolicy: json => {
      registry = undefined
      const script = [
        "$k = 'HKCU:\\" + REG_KEY + "'",
        'if (!(Test-Path $k)) { New-Item -Path $k -Force | Out-Null }',
        "Set-ItemProperty -Path $k -Name Settings -Value ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + b64(json) + "')))",
      ].join('\n')
      return powershell(script).code === 0
    },
    writeElevated: (path, text) => {
      if (os === 'win32') {
        const r = powershell(windowsElevateScript(path, text))
        return r.code === 0 ? { ok: true } : { ok: false, detail: 'UAC' }
      }
      const tmpDir = mkdtempSync(join(tmpdir(), 'coworker-channel-'))
      const tmp = join(tmpDir, FILE_NAME)
      writeFileSync(tmp, text)
      try {
        if (os === 'darwin') {
          const r = run(['osascript', '-e', macElevateScript(tmp, path)])
          if (r.code === 0) return { ok: true }
          // 화면이 없는 곳(SSH 등)에서는 권한 창을 띄울 수 없다.
          if (/-128/.test(r.err)) return { ok: false, detail: '취소' }
          return /-1713|-1719|No user interaction/i.test(r.err) ? { ok: false, unavailable: true } : { ok: false, detail: r.err.trim().slice(0, 120) }
        }
        if (run(['sh', '-c', 'command -v pkexec']).code !== 0) return { ok: false, unavailable: true }
        const dir = path.slice(0, path.lastIndexOf('/'))
        const r = run(['pkexec', 'sh', '-c', 'mkdir -p ' + sh(dir) + ' && cp ' + sh(tmp) + ' ' + sh(path) + ' && chmod 644 ' + sh(path)])
        if (r.code === 0) return { ok: true }
        // 126: 사람이 거절, 127: 인증 에이전트 없음.
        return r.code === 127 ? { ok: false, unavailable: true } : { ok: false, detail: 'pkexec ' + r.code }
      } finally {
        rmSync(tmpDir, { recursive: true, force: true })
      }
    },
    subscription: () => {
      const r = run(['claude', 'auth', 'status'])
      if (r.code !== 0) return undefined
      try {
        const s = JSON.parse(r.out)
        if (!s.loggedIn) return undefined
        return typeof s.subscriptionType === 'string' ? s.subscriptionType.toLowerCase() : ''
      } catch {
        return undefined
      }
    },
    shellProfiles: () => {
      const home = homedir()
      const shell = process.env.SHELL ?? ''
      const out: { shell: Shell; path: string }[] = []
      const zshrc = join(home, '.zshrc')
      const bashrc = join(home, '.bashrc')
      const fishDir = join(home, '.config', 'fish')
      if (os !== 'win32' && (existsSync(zshrc) || /zsh$/.test(shell) || os === 'darwin')) out.push({ shell: 'zsh', path: zshrc })
      // Windows 의 Git Bash 도 ~/.bashrc 를 읽는다.
      if (existsSync(bashrc) || (os !== 'win32' && /bash$/.test(shell))) out.push({ shell: 'bash', path: bashrc })
      if (existsSync(fishDir) || /fish$/.test(shell)) out.push({ shell: 'fish', path: join(fishDir, 'config.fish') })
      if (os === 'win32') {
        // Windows PowerShell 과 PowerShell 7 은 프로필이 다르다. 문서 폴더가 OneDrive 로 옮겨졌을 수 있어 PowerShell 에게 묻는다.
        for (const exe of ['powershell.exe', 'pwsh.exe']) {
          const r = run([exe, '-NoProfile', '-NonInteractive', '-Command', '$PROFILE.CurrentUserCurrentHost'])
          const path = r.code === 0 ? r.out.trim() : ''
          if (path && !out.some(p => p.path === path)) out.push({ shell: 'powershell', path })
        }
      }
      return out
    },
    marketplaceDirs: () => {
      const roots = [process.env.CLAUDE_CONFIG_DIR, join(homedir(), '.claude')].filter((d): d is string => !!d)
      return [...new Set(roots)].map(r => join(r, 'plugins', 'marketplaces', OFFICIAL))
    },
  }
}
