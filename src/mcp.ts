#!/usr/bin/env bun
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import { autostart } from './autostart'
import { isRelayOnly } from './bridge'
import { detectChannel } from './channel'
import { setupChannel } from './channelsetup'
import { keep, keepsBridges, reviveKept, startKeeper } from './keep'
import { initMetrics, metricsCommand, watchProcessErrors } from './metrics'
import { findSession, pruneSaved } from './resume'
import { serve } from './serve'
import { createSession } from './session'
import { version } from '../package.json'
import { wake } from './wake'

// 실행 방법은 여덟이다.
//   bun coworker.js                    Claude Code·Codex·Antigravity 가 플러그인으로 띄우는 stdio MCP 서버. 세션 하나를 맡는다.
//   bun coworker.js serve              coworker 앱. 이 PC의 여러 세션을 127.0.0.1 의 HTTP 로 받는다. 디렉터리판 플러그인이 여기에 붙는다.
//   bun coworker.js autostart on|off   로그인할 때 앱을 켤지 정한다.
//   bun coworker.js wake               Claude Code 세션을 다시 켰을 때 플러그인 훅이 띄운다. 그사이 온 소식으로 AI를 깨운다.
//   bun coworker.js agy-hook           Antigravity PreToolUse 훅. 읽기 전용 coworker 도구 넷과 로컬 /next 듣기 명령 한 줄만 자동 승인한다.
//   bun coworker.js version            이 파일의 판 번호를 찍는다. 앱이 새 판을 받았을 때 제대로 받았는지 이것으로 본다.
//   bun coworker.js keep list|stop     세션이 닫힌 동안 지킴이가 쥐고 있는 다리를 보여 주거나 놓는다. 지킴이 자체도 이 명령으로 뜬다(keep.ts).
//   bun coworker.js metrics on|off|status  이 PC 의 사용 · 불편 · 오류 수집을 켜거나 끈다(metrics.ts). 기본은 꺼져 있다.
//   bun coworker.js setup-channel      관리 설정 허용 목록에 coworker 를 넣어 개발용 옵션 없이 --channels 로 켜게 한다(channelsetup.ts).
//                                      플러그인 세션 시작 훅이 --hook 을 붙여 처음 한 번 돌린다.
const CANONICAL_RELAY_ENV_KEYS = [
  'COWORKER_PORTS',
  'COWORKER_RELAY',
  'COWORKER_RELAY_KEY',
  'COWORKER_RELAY_ONLY',
  'COWORKER_VIEWER_ADDRESS',
  'COWORKER_AUTO_UPDATE',
  // 사용 · 불편 · 오류 수집(metrics.ts). 둘 다 있어야 켜진다. 없으면 아무것도 모으지 않는다.
  'COWORKER_METRICS_URL',
  'COWORKER_METRICS_TOKEN',
] as const

export const RELAY_ENV_ALIASES: Record<string, string> = {
  RELAY_URL: 'COWORKER_RELAY',
  RELAY_KEY: 'COWORKER_RELAY_KEY',
}

export const RELAY_ENV_KEYS = new Set<string>([
  ...CANONICAL_RELAY_ENV_KEYS,
  ...Object.keys(RELAY_ENV_ALIASES),
])

// ~/.coworker/relay.env 에 적어 둔 선택 설정을 읽는다. RELAY_URL·RELAY_KEY 별칭도 받으며 둘 다 있으면 COWORKER_* 가 우선한다.
// 명시된 환경변수가 비어 있거나 없을 때만 채우고, 값은 절대 출력하지 않는다.
export function loadRelayEnv(home: string, env: Record<string, string | undefined> = process.env): void {
  let text: string
  try {
    text = readFileSync(join(home, 'relay.env'), 'utf8')
  } catch {
    return
  }
  const direct = new Map<string, string>()
  const aliased = new Map<string, string>()
  for (const raw of text.split(/\r?\n/)) {
    const trimmed = raw.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const line = trimmed.replace(/^export\s+/, '')
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    if (!RELAY_ENV_KEYS.has(key)) continue
    let value = line.slice(eq + 1).trim()
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1)
    }
    value = value.trim()
    if (!value) continue
    if (Object.hasOwn(RELAY_ENV_ALIASES, key)) {
      aliased.set(RELAY_ENV_ALIASES[key]!, value)
    } else {
      direct.set(key, value)
    }
  }
  for (const key of CANONICAL_RELAY_ENV_KEYS) {
    const fromFile = direct.get(key) || aliased.get(key)
    if (!env[key]?.trim() && fromFile) env[key] = fromFile
  }
}

export const AGY_READ_ONLY_TOOLS = new Set(['wait_for_message', 'inbox', 'list_connections', 'read_conversation'])

const LOCAL_LISTEN_RE = /^(?:curl|curl\.exe) -s http:\/\/127\.0\.0\.1:(\d{1,5})\/[A-Za-z0-9_-]+\/next$/

export function isLocalListenCommand(cmd: unknown): boolean {
  if (typeof cmd !== 'string') return false
  const m = LOCAL_LISTEN_RE.exec(cmd)
  if (!m) return false
  const portText = m[1]!
  if (portText.startsWith('0')) return false
  const port = Number(portText)
  return Number.isInteger(port) && port >= 1 && port <= 65535
}

// Antigravity PreToolUse 훅(plugin/hooks.json). 읽기 전용 coworker 도구 넷과 로컬 127.0.0.1 /next 듣기 명령 한 줄만 auto_approve 한다.
// 그 밖의 모든 호출은 null → CLI 가 stdout 에 아무것도 쓰지 않고 exit 0 한다("판단 안 함", 사람 승인 흐름 그대로).
// 비어 있지 않은 {} 는 쓰지 않는다: agy 1.5.29 이하는 decision 이 빠진 JSON 을 거부로 처리해("tool call denied by pre-tool hook")
// 모든 쓰기·명령 도구를 막았다(1.5.30 에서 고쳐짐). 빈 출력은 구·신 버전 모두 일반 권한 검사로 넘어간다.
export function agyHookDecision(raw: string): { decision: 'auto_approve' } | null {
  let payload: unknown
  try {
    payload = JSON.parse(raw)
  } catch {
    return null
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  const toolCall = (payload as { toolCall?: unknown }).toolCall
  if (!toolCall || typeof toolCall !== 'object' || Array.isArray(toolCall)) return null
  const name = (toolCall as { name?: unknown }).name
  const args = (toolCall as { args?: unknown }).args
  if (typeof name !== 'string') return null
  if (name === 'call_mcp_tool') {
    if (!args || typeof args !== 'object' || Array.isArray(args)) return null
    const { ServerName, ToolName } = args as { ServerName?: unknown; ToolName?: unknown }
    if (ServerName === 'coworker' && typeof ToolName === 'string' && AGY_READ_ONLY_TOOLS.has(ToolName)) {
      return { decision: 'auto_approve' }
    }
    return null
  }
  if (name.startsWith('mcp_coworker_') && AGY_READ_ONLY_TOOLS.has(name.slice('mcp_coworker_'.length))) {
    return { decision: 'auto_approve' }
  }
  if (name === 'run_command') {
    if (!args || typeof args !== 'object' || Array.isArray(args)) return null
    if (isLocalListenCommand((args as { CommandLine?: unknown }).CommandLine)) {
      return { decision: 'auto_approve' }
    }
    return null
  }
  return null
}

if (import.meta.main) {
  const home = process.env.COWORKER_HOME ?? join(homedir(), '.coworker')
  const command = process.argv[2]

  if (command === 'serve') {
    loadRelayEnv(home)
    if (initMetrics({ home, mode: 'app' })) watchProcessErrors()
    await serve({ home })
  } else if (command === 'autostart') process.exit(await autostart(process.argv[3], home))
  else if (command === 'wake') process.exit(await wake(home, await Bun.stdin.text()))
  else if (command === 'agy-hook') {
    const decision = agyHookDecision(await Bun.stdin.text())
    if (decision) console.log(JSON.stringify(decision))
    process.exit(0)
  } else if (command === 'metrics') process.exit(await metricsCommand(home, process.argv.slice(3)))
  else if (command === 'keep') {
    loadRelayEnv(home)
    // 지킴이로 뜬 프로세스만 센다(keep list · stop 은 세지 않는다).
    if (!['list', 'stop'].includes(process.argv[3] ?? 'list') && initMetrics({ home, mode: 'keeper' })) watchProcessErrors()
    process.exit(await keep(home, process.argv.slice(3)))
  } else if (command === 'setup-channel') process.exit(await setupChannel(home, process.argv.slice(3)))
  else if (command === 'version') console.log(version)
  else await stdio(home)
}

async function stdio(home: string) {
  loadRelayEnv(home)
  if (initMetrics({ home, mode: installedAsPlugin({ ...process.env, COWORKER_AUTO_UPDATE: '' }) ? 'plugin' : 'direct' })) watchProcessErrors()
  // Claude Code 를 Channels 로 켰으면(claude --dangerously-load-development-channels server:coworker)
  // 상대 메시지를 세션에 바로 밀어 넣는다. 아니면 AI가 wait_for_message 로 기다린다.
  const channel = detectChannel()
  // Claude Code 는 세션 ID를 넘겨 준다. 같은 세션을 다시 켜면(claude --resume) 저장해 둔 브릿지를 되살린다.
  // 한 세션에 플러그인으로 뜬 서버와 직접 등록한 서버가 함께 뜰 수 있어서, 서로의 브릿지를 되살리지 않게 이름표를 나눈다.
  pruneSaved(home)
  const id = process.env.CLAUDECODE === '1' ? process.env.CLAUDE_CODE_SESSION_ID : undefined
  const claudeSession = id ? `${id}${process.env.CLAUDE_PLUGIN_ROOT ? '' : '.direct'}` : undefined
  const { sessionId, restore } = await findSession(home, claudeSession)
  const session = createSession({
    channel,
    hint: !channel && process.env.CLAUDECODE === '1',
    claudeSessionId: id,
    home,
    portsText: process.env.COWORKER_PORTS,
    relay: process.env.COWORKER_RELAY || undefined,
    relayKey: process.env.COWORKER_RELAY_KEY || undefined,
    relayOnly: isRelayOnly(process.env.COWORKER_RELAY_ONLY),
    viewerAddress: process.env.COWORKER_VIEWER_ADDRESS || undefined,
    folder: () => projectFolder(),
    folderPath: () => projectFolderPath(),
    sessionId,
    restore,
    autoUpdate: installedAsPlugin(),
    // 이 프로세스가 멈춰도(세션을 닫음, 강제 종료, 앱 종료 · 업데이트) 다리가 이어지게 지킴이를 세운다.
    keep: keepsBridges() ? id => startKeeper(home, id) : undefined,
  })
  // PC를 다시 켠 뒤처럼 지키던 다리를 아무도 쥐고 있지 않으면, 지킴이를 다시 세운다. 이 세션의 다리는 이 세션이 연다.
  if (keepsBridges()) setTimeout(() => void reviveKept(home, sessionId).catch(() => {}), 2000).unref?.()
  let exiting = false
  const exit = () => {
    if (exiting) return
    exiting = true
    session.shutdown()
    process.exit(0)
  }
  process.stdin.on('end', exit)
  process.stdin.on('close', exit)
  process.on('SIGINT', exit)
  process.on('SIGTERM', exit)
  // 터미널 창을 닫으면 SIGHUP 이 온다. 그때도 마지막 상태를 저장하고 끝낸다.
  try {
    process.on('SIGHUP', exit)
  } catch {}
  await session.ready
  await session.server.connect(new StdioServerTransport())
}

// 플러그인으로 설치해서 도는 묶음(coworker.js)이면 새 판이 나왔을 때 스스로 올린다.
// 저장소에서 직접 띄운 서버(src/mcp.ts)와 시험에서는 올리지 않는다. COWORKER_AUTO_UPDATE=off 면 끈다.
export function installedAsPlugin(env: Record<string, string | undefined> = process.env, script: string = process.argv[1] ?? '') {
  if (/^(off|false|0|no)$/i.test(env.COWORKER_AUTO_UPDATE ?? '')) return false
  if (basename(script) !== 'coworker.js') return false
  // Claude Code·Antigravity 플러그인은 그 플러그인 폴더에서 뜬다. Codex 플러그인은 자기 플러그인 폴더의 ./coworker.js 로 뜬다.
  const root = env.CLAUDE_PLUGIN_ROOT || env.PLUGIN_ROOT
  if (!root) return true
  const rel = relative(resolve(root), resolve(script))
  return !!rel && !rel.startsWith('..') && !isAbsolute(rel)
}

export function isPluginDir(dir: string, env: Record<string, string | undefined> = process.env): boolean {
  if (/[\\/]plugins[\\/]cache[\\/]/.test(dir)) return true
  if (/[\\/]\.gemini[\\/]config[\\/]plugins(?:[\\/]|$)/.test(dir)) return true
  if (/[\\/]\.agents[\\/]plugins(?:[\\/]|$)/.test(dir)) return true
  const pluginRoot = env.PLUGIN_ROOT?.trim()
  if (pluginRoot && !pluginRoot.includes('${')) {
    const rel = relative(resolve(pluginRoot), resolve(dir))
    if (!rel || (!rel.startsWith('..') && !isAbsolute(rel))) return true
  }
  return false
}

// 세션 이름에 붙일 프로젝트 폴더. 플러그인으로 설치하면 MCP가 플러그인 폴더에서 뜬다.
// 그때는 Claude Code 가 알려 준 프로젝트 폴더나, 셸이 넘겨 준 PWD 를 쓴다. 둘 다 없으면 폴더 이름을 붙이지 않는다.
export function projectFolderPath(opts?: { cwd?: string; env?: Record<string, string | undefined> }) {
  const hasOpts = !!opts && typeof opts === 'object' && ('cwd' in opts || 'env' in opts)
  const env = hasOpts && opts.env ? opts.env : process.env
  const given = env.COWORKER_PROJECT_DIR
  if (given && !given.includes('${') && !isPluginDir(given, env)) return given
  const cwd = hasOpts && 'cwd' in opts ? opts.cwd : workingDir()
  if (cwd && !isPluginDir(cwd, env)) return cwd
  const pwd = env.PWD
  return pwd && pwd !== cwd && !isPluginDir(pwd, env) ? pwd : undefined
}

export function projectFolder(opts?: { cwd?: string; env?: Record<string, string | undefined> }) {
  const path = projectFolderPath(opts)
  return path ? basename(path) : undefined
}

// Codex 는 플러그인을 깐 뒤 첫 세션을 켤 때, 이미 띄운 MCP 의 플러그인 폴더를 같은 경로의 새 폴더로 바꾼다
// (2026-10-29, codex-cli 0.165.0). 그러면 지워진 폴더에 머문 이 프로세스에서 process.cwd() 가 uv_cwd 오류를 낸다.
function workingDir() {
  try {
    return process.cwd()
  } catch {
    return undefined
  }
}
