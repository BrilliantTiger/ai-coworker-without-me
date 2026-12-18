import { realpathSync } from 'node:fs'
import { homedir, hostname, networkInterfaces, platform, userInfo } from 'node:os'
import { basename } from 'node:path'
import type { RelayState } from './bridge'
import { fileText } from './text'
import { shortHostname } from './net'

// 게스트 접근키(guest: true)로 들어온 상대에게는 이 컴퓨터가 누구 것인지 드러나는 값이 나가지 않게 막는다(2026-12-18, 사람이 정함: 「4가지 다해」).
// 0.17 의 외부용 코드 검사(src/outside.ts, 0.18.0 에서 지움)를 되살렸다. 망이 아니라 신뢰로 나눈다: 사람이 게스트 접근키를 고를 때만 쓴다.
// 컴퓨터 이름(여러 꼴), 계정 이름, 홈 폴더와 그 아래 경로, 작업·프로젝트 폴더 경로, 네트워크 인터페이스 주소와 사내·VPN 대역을 본다.

type Mark = { kind: string; test: (text: string) => boolean }

const PRIVATE_OR_VPN_IPV4 =
  /(?<![\d.])(?:10(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}|192\.168(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){2}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){2})(?![\d.])/

// IPv6 사설(fc00::/7)과 링크 로컬(fe80::/10) 주소. 콜론이 둘 이상 들어 있는 꼴만 본다.
const PRIVATE_IPV6 = /(?<![0-9a-f:])(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):[0-9a-f:]*:[0-9a-f:]*(?![0-9a-f:])/i

const COMMON_SHORT_WORDS = new Set(['user', 'root', 'test', 'main', 'code', 'node', 'work', 'home', 'info', 'admin', 'dev'])

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function scutilGet(key: string): string | undefined {
  if (platform() !== 'darwin') return undefined
  try {
    const out = Bun.spawnSync(['scutil', '--get', key])
    if (out.exitCode !== 0) return undefined
    return out.stdout.toString().trim() || undefined
  } catch {
    return undefined
  }
}

function pathVariants(dir: string | undefined): string[] {
  const raw = dir?.trim()
  if (!raw || raw.includes('${')) return []
  const candidates = new Set<string>([raw])
  try {
    candidates.add(realpathSync(raw))
  } catch {}
  const out: string[] = []
  for (const c of candidates) {
    const clean = c.replace(/[\\/]+$/, '')
    if (clean.length < 4 || clean === '/' || /^[A-Za-z]:$/.test(clean)) continue
    out.push(clean)
    if (clean.includes('\\')) out.push(clean.replace(/\\/g, '/'))
  }
  return [...new Set(out)]
}

let cachedHostMarks: Mark[] | undefined

function baseMarks(): Mark[] {
  if (cachedHostMarks) return cachedHostMarks
  const marks: Mark[] = []
  const seen = new Set<string>()
  const addSubstring = (kind: string, value: string | undefined) => {
    const v = value?.trim()
    if (!v || v.length < 2) return
    const lower = v.toLowerCase()
    const key = `${kind}:${lower}`
    if (seen.has(key)) return
    seen.add(key)
    marks.push({ kind, test: text => text.toLowerCase().includes(lower) })
  }

  // 컴퓨터 이름(hostname, 짧은 이름, .local, macOS LocalHostName·ComputerName·HostName, Windows COMPUTERNAME).
  const names = new Set<string>()
  const addName = (n: string | undefined) => {
    const v = n?.trim()
    if (!v || v.toLowerCase() === 'localhost') return
    names.add(v)
    if (v.includes('’')) names.add(v.replace(/’/g, "'"))
  }
  const host = hostname()
  const short = shortHostname()
  addName(host)
  addName(short)
  if (short && short.toLowerCase() !== 'localhost') names.add(`${short}.local`)
  for (const key of ['LocalHostName', 'ComputerName', 'HostName']) {
    const v = scutilGet(key)
    addName(v)
    if (v && key === 'LocalHostName') names.add(`${v}.local`)
  }
  if (platform() === 'linux' && host && host.toLowerCase() !== 'localhost') names.add(`${host}.local`)
  if (platform() === 'win32') addName(process.env.COMPUTERNAME)
  for (const n of names) {
    if (n.length <= 3) {
      const re = new RegExp(`(?<![A-Za-z0-9])${escapeRegex(n)}(?![A-Za-z0-9])`, 'i')
      marks.push({ kind: 'computer name', test: text => re.test(text) })
    } else {
      addSubstring('computer name', n)
    }
  }

  // 홈 폴더와 그 아래 경로.
  for (const p of pathVariants(homedir())) addSubstring('home folder path', p)

  // 계정 이름.
  const accounts = new Set<string>()
  try {
    if (userInfo().username) accounts.add(userInfo().username.trim())
  } catch {}
  for (const envUser of [process.env.USER, process.env.USERNAME, basename(homedir())]) {
    if (envUser?.trim()) accounts.add(envUser.trim())
  }
  for (const u of accounts) {
    if (!u || u.length < 2) continue
    const lower = u.toLowerCase()
    const pathRe = new RegExp(`(?:[/\\\\](?:Users|home)[/\\\\]|~)${escapeRegex(u)}(?=$|[/\\\\\\s"'\`:,;)])`, 'i')
    marks.push({ kind: 'account name', test: text => pathRe.test(text) })
    if (COMMON_SHORT_WORDS.has(lower)) continue
    if (u.length >= 5) {
      addSubstring('account name', u)
    } else {
      const tokenRe = new RegExp(`(?<![A-Za-z0-9])${escapeRegex(u)}(?![A-Za-z0-9])`, 'i')
      marks.push({ kind: 'account name', test: text => tokenRe.test(text) })
    }
  }

  // 이 기계의 네트워크 인터페이스 주소(루프백 제외)와 사내·VPN IPv4 주소.
  for (const list of Object.values(networkInterfaces())) {
    for (const nic of list ?? []) {
      if (nic.internal) continue
      const addr = nic.address.trim()
      if (!addr) continue
      const bare = addr.split('%')[0]!
      if (bare.includes(':')) {
        addSubstring('internal or VPN address', addr)
        addSubstring('internal or VPN address', bare)
      } else {
        const re = new RegExp(`(?<![\\d.])${escapeRegex(bare)}(?![\\d.])`)
        marks.push({ kind: 'internal or VPN address', test: text => re.test(text) })
      }
    }
  }
  marks.push({ kind: 'internal or VPN address', test: text => PRIVATE_OR_VPN_IPV4.test(text) })
  marks.push({ kind: 'internal or VPN address', test: text => PRIVATE_IPV6.test(text) })

  cachedHostMarks = marks
  return marks
}

function workingDirSafe(): string | undefined {
  try {
    return process.cwd()
  } catch {
    return undefined
  }
}

const unpercent = (s: string) => s.replace(/(?:%[0-9a-f]{2})+/gi, run => Buffer.from(run.replace(/%/g, ''), 'hex').toString('utf8'))

export function findComputerInfo(fields: Record<string, string | undefined>, extraDirs: (string | undefined)[] = []): { kind: string; field: string }[] {
  const dirs = new Set<string>()
  for (const d of [workingDirSafe(), process.env.PWD, process.env.COWORKER_PROJECT_DIR, ...extraDirs]) {
    for (const v of pathVariants(d)) dirs.add(v.toLowerCase())
  }
  const dirList = [...dirs]
  const marks: Mark[] = [
    ...baseMarks(),
    ...dirList.map(d => ({ kind: 'project folder path', test: (text: string) => text.toLowerCase().includes(d) })),
  ]
  const found: { kind: string; field: string }[] = []
  for (const [field, text] of Object.entries(fields)) {
    if (!text) continue
    // 모양만 다른 글자(전각 글자, 합쳐 쓴 글자)로 적어도 같은 것으로 본다.
    const plain = text.normalize('NFKC')
    // file:// 링크처럼 %로 바꾼 글자로 적어도 찾는다.
    // 이어진 %XX 묶음마다 UTF-8 로 푼다(글 어딘가의 「80%」 때문에 전체 풀기가 실패해도 다른 곳은 푼다). 두 번 바꾼 것(%25)까지 푼다.
    const once = unpercent(plain)
    const forms = [...new Set([text, plain, once, unpercent(once)])]
    for (const m of marks) {
      if (forms.some(f => m.test(f))) found.push({ kind: m.kind, field })
    }
  }
  return found
}

// BOM 없이 UTF-16 으로 쓴 글을 알아본다. 영문자 · 숫자 · 경로 구분자마다 0 바이트가 한쪽(짝수 또는 홀수) 자리에만 낀다.
// 앞 4 KiB 에서 한쪽 자리의 0 바이트가 40% 를 넘고 다른 쪽은 5% 아래이면 그 순서로 읽는다. 아니면 undefined.
export function utf16Guess(bytes: Uint8Array): string | undefined {
  const n = Math.min(bytes.length, 4096) & ~1
  if (n < 8) return undefined
  let even = 0, odd = 0
  for (let i = 0; i < n; i += 2) {
    if (bytes[i] === 0) even++
    if (bytes[i + 1] === 0) odd++
  }
  const half = n / 2
  const enc = odd > half * 0.4 && even < half * 0.05 ? 'utf-16le' : even > half * 0.4 && odd < half * 0.05 ? 'utf-16be' : undefined
  return enc ? new TextDecoder(enc).decode(bytes.subarray(0, bytes.length & ~1)) : undefined
}

export function assertNoComputerInfo(fields: Record<string, string | undefined>, extraDirs: (string | undefined)[] = []) {
  const found = findComputerInfo(fields, extraDirs)
  if (!found.length) return
  const what = [...new Set(found.map(f => `${f.kind} in ${f.field}`))].slice(0, 8).join(', ')
  throw new Error(
    `nothing was sent: that session joined with a guest key, and the content holds information about this computer (${what}). Remove it, and write file references as paths relative to the project instead of full paths on this PC.`,
  )
}

// 게스트에게 보내는 파일의 글. 이름은 언제나, 내용은 글로 읽힐 때(UTF-8, BOM 이 있거나 없는 UTF-16, 0 바이트 없는 옛 인코딩) 본다.
// 글이 아닌 파일(PDF, 오피스 문서, 그림, 압축 파일)은 이름만 본다.
export function guestFileTexts(files: { name: string; bytes: Uint8Array }[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const f of files) {
    out[`the file name "${f.name}"`] = f.name
    const body = fileText(f.bytes) ?? utf16Guess(f.bytes) ?? (f.bytes.includes(0) ? undefined : Buffer.from(f.bytes).toString('latin1'))
    if (body !== undefined) out[`the file ${f.name}`] = body
  }
  return out
}

// 게스트 세션이 정한 이름. 사람과 AI에게 한 줄로, 80자까지만 보인다.
// 보이지 않는 글자와 글 방향을 바꾸는 글자는 빼고, 줄바꿈 같은 제어 글자와 여러 빈칸은 빈칸 하나로 줄이고, 대괄호는 소괄호로 바꾼다: 대괄호는 이쪽이 세션의 ID를 적는 자리다.
const MAX_GUEST_NAME = 80
export const cleanGuestName = (name: unknown) =>
  Array.from(
    (typeof name === 'string' ? name : '')
      .normalize('NFKC')
      .replace(/[\p{Cf}\p{Co}\p{Cs}\p{Cn}\u115f\u1160\u2800\u3164\uffa0]/gu, '')
      .replace(/\[/g, '(')
      .replace(/\]/g, ')')
      .replace(/[\p{Cc}\s]+/gu, ' ')
      .trim(),
  )
    .slice(0, MAX_GUEST_NAME)
    .join('')
    .trim() || 'guest session'

export function relayPortOf(relayUrl: string): number {
  try {
    const u = new URL(relayUrl)
    const port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80)
    return Number.isInteger(port) && port > 0 && port < 65536 ? port : 443
  } catch {
    return 443
  }
}

export function guestRelayError(relay: string | undefined, state: RelayState): string {
  const why = 'a guest key carries only the relay mailbox, so that nothing about this computer goes out with it'
  if (!relay)
    return `cannot make a guest key without a relay: ${why}. Set a relay server URL first (in Claude Code: /plugin configure coworker@ai-coworker-without-me -> Relay server, or COWORKER_RELAY=https://relay.example.com, and Relay key / COWORKER_RELAY_KEY if the relay uses a key), then restart this session. Or give an ordinary code instead, if your human trusts that person as a colleague`
  const detail = typeof state === 'object' ? state.error : state === 'connecting' ? 'the relay did not answer yet' : 'the relay is not answering'
  return `cannot make a guest key now: ${why}, and the relay ${relay} is not working (${detail}). Check that ${relay}/healthz answers "coworker relay" and that COWORKER_RELAY_KEY is right, then try again`
}
