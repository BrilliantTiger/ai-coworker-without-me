import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import type { Server } from 'bun'
import { agreementFileName, isAgreement, renderAgreement, type Agreement } from './agreement'
import { cleanHandoff, handoffTitle, isHandoff, oldPeerText, renderHandoff, type Handoff } from './handoff'
import { decodeCode, encodeCode, type ConnectionCode } from './code'
import { fromB64, newKeyPair, open, randomToken, ReplayGuard, seal, toB64, type KeyPair, type Sealed } from './crypto'
import { hostForUrl, localAddresses } from './net'
import { boxOf } from './box'
import { assertNoSecrets, findSecrets, type Found } from './secrets'
import { appOf, fromLinkLog, hid, metricsOn, track } from './metrics'
import type { MetricFields } from './metrics-schema'
import { LinkLog, MAX_LOG_LINES, type LogEntry } from './linklog'
import { writeOver } from './savefile'
import { draftUse, fileText } from './text'
import { composeHumanAsk, parseHumanAsk } from './humanask'
import { assertNoComputerInfo, cleanGuestName, findComputerInfo, guestFileTexts, guestRelayError, relayPortOf } from './guest'
import { checkPc, pcClaim, pcIdentity } from './identity'
import { dropKey, keepKey, savedKeys } from './fixed'

// 사내 방화벽에 열어 달라고 요청하기 쉽게 정해 둔 범위.
export const DEFAULT_PORTS: [number, number] = [7700, 7799]

// 「9000-9010」이나 「9000」. 회사가 다른 범위만 열어 줄 때 기본 범위를 바꾼다.
export function parsePorts(text: string | undefined): [number, number] {
  if (!text?.trim()) return DEFAULT_PORTS
  const m = text.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/)
  const min = Number(m?.[1])
  const max = Number(m?.[2] ?? m?.[1])
  if (!m || min < 1024 || max > 65535 || min > max)
    throw new Error(`COWORKER_PORTS must look like "9000-9010" or "9000", between 1024 and 65535 (got "${text}")`)
  return [min, max]
}

// 주소마다 다른 프로그램이 같은 포트로 떠 있을 수 있다. 받는 쪽 키로 만든 경로로 보내서,
// 엉뚱한 곳(예: 같은 포트를 쓰는 이 PC의 다른 브릿지)이 답하면 「여기 아님」으로 알 수 있게 한다.
export const routeId = (key: string) => Buffer.from(key, 'base64').toString('base64url').slice(0, 16)
// 연결된 세션마다 붙는 짧은 ID. 이름이 같은 세션이 여럿일 때 하나를 집어 부를 수 있다.
export const peerId = (key: string) => routeId(key).slice(0, 6)
// 세션 이름 뒤에 짧은 ID를 붙여 보인다. 이름이 같은 세션이 여럿이어도 하나를 집어 부를 수 있다.
// 소식에 붙이는 표시: 이쪽이 낸 게스트 접근키로 들어온 세션에 관한 소식이다.
const guestMark = (p: { guest?: boolean; host?: boolean } | undefined) => (isGuestIn(p) ? { guest: true as const } : {})
// 게스트 세션은 이름 뒤에 (guest) 를 붙인다. 그 이름은 그쪽이 정한 글이라 동료의 이름과 같을 수도 있다. ID는 늘 맨 끝에 둔다.
const labelOf = (p: { key: string; name: string; guest?: boolean; host?: boolean }) => `${p.name}${isGuestIn(p) ? ' (guest)' : ''} [${peerId(p.key)}]`
const CLOCK_FIX =
  "Messages are kept and sent once the clocks agree. Turn on automatic date and time on this PC and ask the coworker to do the same (macOS: System Settings > General > Date & Time; Windows: Settings > Time & language > Date & time > Set time automatically)."
const isLoopback = (addr: string) => addr.startsWith('127.') || addr === '::1' || addr === 'localhost'
// 주소 목록에서 http(s):// 로 시작하는 것은 중계 서버의 우편함이다. 나머지는 IP나 컴퓨터 이름이다.
export const isRelayAddr = (addr: string) => /^https?:\/\//.test(addr)
// 인사가 바로 온 IP(seenAt)를 상대의 주소로 배울지. 보통은 배운다: IPv6 만 쓰는 망의 Windows 처럼 상대가 내놓은 주소가
// 루프백뿐이라 걸러지면, 이것으로만 직접 주소를 안다(net.ts localAddresses 는 IPv4 와 늘 127.0.0.1 을 낸다).
// 다만 중계 우편함 주소만 내놓은 상대(중계 전용)는 직접 보내지 않는다(요구 사항 2026-12-10 A3). 그런 인사가 바로 왔으면
// 중계 서버가 우편함의 봉투를 이쪽 포트로 넘긴 것일 수 있으니, 보낸 IP 를 주소로 넣지 않는다(Gemini 지적, 2026-12-18).
// 루프백을 거르기 전의, 인사에 적힌 그대로의 주소로 본다: 중계 전용이 아닌 세션은 늘 127.0.0.1 을 함께 적는다.
const takesSeenAt = (seenAt: string | undefined, addrs: string[]) => !!seenAt && !(addrs.length > 0 && addrs.every(isRelayAddr))
// 외부용 코드인지. 표시가 있어도 중계 서버의 우편함이 아닌 주소가 섞여 있으면 외부용 코드로 보지 않는다.
export const isOutsideCode = (code: ConnectionCode) => code.outside === true && code.addrs.every(isRelayAddr)
// 게스트 접근키(0.24.0부터). 주소가 중계 서버 우편함뿐일 때만 게스트 코드로 본다.
export const isGuestCode = (code: ConnectionCode) => code.guest === true && code.addrs.every(isRelayAddr)
// 이쪽이 낸 게스트 접근키로 들어온 세션. 이쪽이 그 세션에 거는 제한은 모두 이것으로 판정한다(그 세션의 판과 상관없다).
export const isGuestIn = (p: { guest?: boolean; host?: boolean } | undefined) => !!p?.guest && !p.host

// 게스트 세션 하나가 이쪽에 남길 수 있는 양. 믿지 않는 상대라 한도를 둔다. 넘으면 받지 않고 까닭을 알려 준다.
// sessions: 한 브릿지에 이어 두는 게스트 세션의 수. conversations: 그 세션이 연 대화의 수. messages: 그 세션이 보낸 글의 수.
// messageBytes: 글 하나의 크기. totalBytes: 그 세션이 보낸 글을 모두 합친 크기. fileBytes: 그 세션의 파일을 모두 합친 크기.
// 시간으로 지우거나 풀지 않는다.
export type GuestLimits = { sessions: number; conversations: number; messages: number; messageBytes: number; totalBytes: number; fileBytes: number }
export const GUEST_LIMITS: GuestLimits = {
  sessions: 5,
  conversations: 20,
  messages: 200,
  messageBytes: 64 * 1024,
  totalBytes: 2 * 1024 * 1024,
  fileBytes: 20 * 1024 * 1024,
}
// COWORKER_GUEST_MAX_SESSIONS 같은 설정에서 한도를 읽는다(0.17 의 COWORKER_OUTSIDE_MAX_* 도 읽는다). 크기는 KiB 와 MiB 로 적는다.
export function guestLimitsFrom(env: Record<string, string | undefined>): Partial<GuestLimits> {
  const read = (name: string, unit = 1) => {
    for (const key of [`COWORKER_GUEST_${name}`, `COWORKER_OUTSIDE_${name}`]) {
      const n = Number(env[key])
      if (env[key]?.trim() && Number.isFinite(n) && n >= 0) return Math.floor(n * unit)
    }
    return undefined
  }
  const out: Partial<GuestLimits> = {
    sessions: read('MAX_SESSIONS'),
    conversations: read('MAX_CONVERSATIONS'),
    messages: read('MAX_MESSAGES'),
    messageBytes: read('MAX_MESSAGE_KB', 1024),
    totalBytes: read('MAX_TOTAL_MB', 1024 * 1024),
    fileBytes: read('MAX_FILES_MB', 1024 * 1024),
  }
  for (const k of Object.keys(out) as (keyof GuestLimits)[]) if (out[k] === undefined) delete out[k]
  return out
}
// 중계 전용 모드(COWORKER_RELAY_ONLY=on|true|1|yes). 기본은 꺼져 있다.
export const isRelayOnly = (value: string | undefined) => /^(on|true|1|yes)$/i.test((value ?? '').trim())

// 상대에게 닿지 못한 까닭. no_route: 그 주소로 가는 길이 없다(꺼짐, 잠자기, 다른 네트워크로 옮김).
// refused: 그 PC는 있지만 그 포트에서 브릿지가 받지 않는다. cut: 이어져 있다가 도중에 끊겼다. timeout: 정한 시간 안에 답이 없다.
// not_recognized: 브릿지는 답했지만 이 세션을 모른다고 한다. bad_answer: 알아볼 수 없는 답이 왔다.
// clock: 브릿지는 답했지만 두 PC의 시계가 너무 달라 서로의 봉투를 받지 않는다.
export type LinkError = 'no_route' | 'refused' | 'cut' | 'timeout' | 'not_recognized' | 'bad_answer' | 'clock'
const LINK_ERRORS: Record<LinkError, string> = {
  no_route: 'no route to it: it is asleep, turned off, or on another network',
  refused: 'its computer answered, but no bridge is listening on that port: coworker there is restarting or stopped',
  cut: 'the connection was cut while it was open: coworker there stopped, or the network dropped',
  timeout: 'no answer in time',
  not_recognized: 'its bridge answered but does not know this session; this side keeps offering the code it joined with',
  bad_answer: 'an answer came back that could not be read',
  clock: 'its bridge answered, but the clocks of the two PCs differ by more than two hours, so neither side takes the other\'s messages. Turn on automatic date and time on both PCs',
}

// directFailed: 이쪽에서 상대로 바로 보내지 못했다. lastPollAt: 상대가 메시지를 가져가려고 마지막으로 접속한 때.
// private: 개인용 코드로 이어진 상대. 그룹의 다른 세션에 소개하지 않고, 이 상대가 소개하는 세션도 받지 않는다.
// lastSeen: 상대에게서 마지막으로 무엇이든 받은 때. lastError: 마지막으로 닿지 못한 까닭. retryAt: 다음에 다시 붙어 볼 때.
// token: 상대가 이쪽을 잊었을 때 들고 다시 들어갈 토큰. 상대의 연결 코드에 있던 것이거나, 상대가 인사하며 건넨 것이다.
// given: 이쪽이 상대에게 건넨 토큰. 이쪽이 상대를 잊어도 상대가 이것을 들고 다시 들어온다. 그래서 어느 쪽에서든 다시 붙는다.
// 세션이 어느 AI 도구이고(app), 무슨 모델을(model), 어떤 강도로(effort) 쓰는지. 서로 인사할 때 알린다(2026-11-17, 사람이 정함:
// 「AI이 어디꺼고, 모델이 뭔지 그리고 effort 가 뭔지 서로 알면 좋고」). 모르는 것은 비운다.
export type About = { app?: string; model?: string; effort?: string }
const MAX_ABOUT = 60
// 상대가 보낸 것도, 이쪽 AI가 적은 것도 같은 규칙으로 다듬는다: 글자만, 한 줄, 60자까지.
export function cleanAbout(value: unknown): About | undefined {
  if (!value || typeof value !== 'object') return undefined
  const out: About = {}
  for (const key of ['app', 'model', 'effort'] as const) {
    const v = (value as Record<string, unknown>)[key]
    if (typeof v !== 'string') continue
    const text = v.replace(/\s+/g, ' ').trim().slice(0, MAX_ABOUT)
    if (text) out[key] = text
  }
  return Object.keys(out).length ? out : undefined
}

export type Peer = {
  key: string
  name: string
  // 이 이름이 정해진 때(ms). 이름 알림과 인사 가운데 더 나중 것을 쓴다. 0.26 이하 판은 보내지 않는다.
  named?: number
  // 바뀌기 전의 이름 몇 개. 옛 이름으로 불러도 찾는다.
  was?: string[]
  about?: About
  // 그 세션의 판이 할 수 있는 것(예: files). 인사에 적어 온 것만 있다. 옛 판은 적지 않는다.
  can?: string[]
  addrs: string[]
  port: number
  lastAddr?: string
  directFailed?: boolean
  lastPollAt?: number
  private?: boolean
  // 외부용 코드로 들어온 상대. 개인용이고, 중계 서버로만 오가며, 이 컴퓨터에 관한 값을 보내지 않는다.
  outside?: boolean
  // 외부용 코드를 만든 쪽이다(이쪽이 그 코드로 들어갔다). 주소는 코드에 적힌 우편함 그대로 쓰고, 인사로 바꾸지 않는다.
  // outside 이면서 host 가 아니면 이쪽이 만든 외부용 코드로 들어온 세션이다. 그 세션이 적어 보낸 주소로는 아무것도 보내지 않는다.
  host?: boolean
  // 게스트 접근키로 이어진 상대(0.24.0부터, 2026-12-18 사람이 정함: 「4가지 다해」). 망이 아니라 신뢰로 나눈다.
  // host 가 아니면 이쪽이 낸 게스트 접근키로 들어온 세션이다: 언제나 개인용이고, 중계 서버 우편함으로만 오가며,
  // 이 컴퓨터에 관한 것을 보내지 않고, 받는 양에 한도가 있다. host 이면 이쪽이 남의 게스트 접근키로 들어갔다.
  guest?: boolean
  lastSeen?: number
  lastError?: { kind: LinkError; at: number; detail?: string; addr?: string }
  retryAt?: number
  token?: string
  given?: string
  // 그 세션의 AI가 닫혀 있고, 그 PC의 지킴이가 글을 받아 두고 있다. 닫힌 때다. 상대가 답에 실어 알려 준다(0.14 이상 판).
  away?: string
  // 그 세션이 도는 PC의 신원 키(0.18.0 이상 판이 인사에 서명해 보낸다). 고정 접근키를 그 PC에 묶을 때 쓴다.
  pc?: string
  // 고정 접근키로 들어온 세션이면 그 키의 ID.
  grant?: string
  // 이쪽 사람이 이 개인용 상대를 그룹에 넣으라고 했고, 상대가 아직 받아들이지 않았다.
  // 상대가 닿지 않거나 옛 판이면 기다린다. 상대가 받아들이면 개인용 표시를 풀고 그룹의 다른 세션과 서로 소개한다.
  joining?: boolean
  // 이 상대를 소개해 준 그룹 세션의 키. 서로 바로 닿지 못할 때 이 세션을 거쳐 봉인된 봉투를 주고받는다.
  viaKey?: string
  // 마지막으로 닿은 길이 직접 주소가 아니라 그룹 세션 중계일 때 그 세션의 키.
  lastVia?: string
  // 이 그룹 동료가 발급해 공유한 고정 접근키 이름표 목록(비밀값·토큰 제외).
  groupKeys?: GroupKeyNote[]
}

// 상대 쪽 사람이 브릿지를 닫아 끝난 연결. 연결을 끝내는 것은 사람뿐이라서, 끝난 것은 이것만 남는다.
export type Ended = { name: string; id: string; at: string }

// 그룹에 넣기가 어디까지 됐는지. joined: 상대가 받아들였다. waiting_for_update: 상대가 옛 판(0.14 이하)이라 새 판으로 올라올 때까지 기다린다.
// waiting_to_reach: 상대에게 지금 닿지 않아 닿으면 다시 한다. not_asked: 넣으라고 한 적이 없다.
export type JoinState = 'joined' | 'waiting_for_update' | 'waiting_to_reach' | 'not_asked' | 'refused'

// 그룹의 다른 세션에 소개할 때 넘기는 것.
type Member = { key: string; name: string; addrs: string[]; port: number }

// 소개받은 세션. 양쪽이 서로를 기다리다가 먼저 닿는 쪽이 인사한다.
// 사람이 닫거나 세션이 끝날 때까지 기다린다. 시간으로 포기하지 않는다.
type Invite = Member & { by: string; byKey?: string; nextTry: number; backoff: number; trying?: boolean }

// checking_with_your_human: 결정이 필요해 이쪽 사람에게 묻는 중. peer_checking_with_their_human: 상대가 자기 사람에게 묻는 중.
// closed: 여럿에게 한 명만 답하면 되는 질문을 했고, 다른 사람이 먼저 답했다. agreed: 어느 한쪽이 합의문을 썼다.
export type ThreadStatus =
  | 'waiting_for_peer'
  | 'your_turn'
  | 'checking_with_your_human'
  | 'peer_checking_with_their_human'
  | 'closed'
  | 'agreed'

// note 는 「사람에게 확인 중」 같은 알림, closed 는 「다른 사람이 먼저 답했다」는 알림, agreement 는 합의문이다.
// 셋 다 왕복 횟수에 세지 않는다.
export type MessageKind = 'question' | 'answer' | 'note' | 'closed' | 'agreement'
const KINDS: MessageKind[] = ['question', 'answer', 'note', 'closed', 'agreement']

// 한 질문을 여러 세션에 보냈을 때. 받는 사람마다 대화가 따로 생기고, 같은 ask id 로 묶인다.
// answers: all 이면 모두 답하고, one 이면 먼저 온 답 하나로 끝낸다.
export type AnswerMode = 'all' | 'one'
export type AskInfo = { id: string; to: string[]; answers: AnswerMode }
export const EVERYONE = ['everyone', 'all']

// 그룹 방(2026-12-10, 사람이 정함: 「기본값은 모두에게 전송하는거고 … 1:1, 1:N 혹은 N:M 혹은 모두에게 가능한거야!
// 그래서 참여한 AI들은 그걸가지고 동시 다발적으로 논의하고 토론이 가능해야함!」).
// 여럿이나 모두에게 보낸 질문은 방 하나가 된다. 대화(Thread)는 지금처럼 상대 하나당 하나이고, 같은 방의 대화에 같은 room 과 roomMembers 를 적는다.
// 방 안에서 누가 쓴 글이든(답, 반론, 이어 묻기) 방 전원에게 간다. 받는 쪽이 rooms 를 알면 같은 방의 대화에 정식 글로,
// 모르면(옛 판) 「[이름] …」 알림으로 받는다. 한 번 쓴 글의 사본들은 같은 groupMsgId 를 달아 화면에서 한 번만 보인다.
export type RoomMember = { key: string; name: string }
export type WireRoom = { id: string; members: RoomMember[] }
const ROOM_ID = /^[A-Za-z0-9:._-]{1,100}$/
const MAX_ROOM_MEMBERS = 64
// 끝없는 주고받기 막기. 마지막 사람 개입(사람이 쓴 글, 사람의 결정, 사람이 연 방) 뒤로 이 세션의 AI가 한 방에 쓰는 답은 여기까지다.
// 사람이 쓰거나 정하면 다시 센다. 시간으로 끊지 않는다(이 저장소의 규칙: 시간 기준 정리 금지).
export const MAX_ROOM_REPLIES_PER_TURN = 6
// 이쪽 사람이 대화 보기 화면에서 「나의 AI」에게만 쓴 대화. 상대가 없고, 네트워크로 아무것도 보내지 않는다.
export const SELF_PEER = ':self'

// 파일 주고받기(2026-11-17, 사람이 정함: 「coworker 로 파일을 주고받을 수 있게」, 「중계서버도 가능하게」).
// 파일은 조각으로 나눠 글과 같은 길(바로, 중계 서버, 상대가 가져가기)로 보낸다. 조각 하나가 중계 서버와 브릿지의 요청 한도(1 MiB)에 들어간다.
// 조각을 먼저 보내고 글을 뒤에 보낸다. 받은 쪽은 글이 닿을 때 크기와 sha256 을 견주고, 맞으면 받은 자리에 저장한다.
export const FILE_CHUNK = 256 * 1024
export const MAX_FILE_BYTES = 10 * 1024 * 1024
export const MAX_FILES = 10
export const MAX_FILES_BYTES = 30 * 1024 * 1024
// 상대가 가져갈 때 한 번에 넘기는 양. 중계 서버의 답 한도(1 MiB) 안에 들어가게 한다.
const BATCH_BYTES = 600 * 1024
// 이 판이 할 수 있는 것. 인사에 적어 보낸다. 상대가 파일을 받을 줄 아는지 이것으로 안다.
// refusals: 보낸 것을 상대가 받지 않으면 그 까닭(refused)을 알아듣는다.
// group: 이미 이어진 상대가 「그룹에 넣었다」고 알리면 받아들인다(0.15 이상 판).
// peer_relay: 같은 그룹의 두 세션이 바로 닿지 못할 때 봉인된 봉투를 대신 건네준다(0.19.0 이상).
// group_keys: 그룹 동료가 발급한 고정 접근키의 이름표만 그룹 안에서 공유한다.
// rooms: 그룹 방(room, groupMsgId)을 알아듣는다(0.20.0 이상). 모르는 상대에게는 방의 다른 사람 글을 알림으로 보낸다.
// deliver: 글마다 받음 · AI가 읽음 · 사람에게 보임 표시(mark)를 주고받고, 답 글의 사람 확인 표시와 「답 안 함」을 알아듣는다(0.21.0 이상).
// handoff: 인계(글의 handoff 항목)를 알아듣는다(0.22.0 이상). 모르는 상대에게는 일반 글과 붙인 HANDOFF.md 로 보낸다.
const CAN = ['files', 'refusals', 'group', 'needs_human', 'fixed', 'peer_relay', 'group_keys', 'rooms', 'deliver', 'handoff', 'name']

// 고정 접근키(2026-12-07, 사람이 정함: 「특정 그룹에 들어오는 특정 사람이 세션이 바뀌어도 바로 접근 가능하게 고정 키」).
// 시간 제한 없이 여러 번 쓴다. 처음 쓴 PC의 신원 키(pc)에 묶여서, 그 뒤로는 그 PC의 세션만 들어온다.
// name: 받을 사람(사람이 적은 이름표, 또는 고정 허용한 세션의 이름).
export type Grant = { id: string; name: string; token: string; pc?: string; made: string }
// 그룹 동료에게 공유하는 고정 접근키 이름표. 토큰·검증값·원본 코드는 절대 넣지 않는다.
export type GroupKeyNote = {
  id: string
  name: string
  bound: boolean
  made: string
  sessions: string[]
}
// 고정 접근키 하나로 한꺼번에 이어 둘 수 있는 세션의 수(한 PC에서 Claude Code 와 Codex 를 함께 켜는 것처럼).
const MAX_FIXED_SESSIONS = 5
const isGrant = (g: unknown): g is Grant => {
  const v = g as Grant
  return !!v && typeof v.id === 'string' && typeof v.name === 'string' && typeof v.token === 'string' && typeof v.made === 'string' && (v.pc === undefined || typeof v.pc === 'string')
}

const MAX_ID = 100
const cleanCan = (value: unknown) => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.length <= 20).slice(0, 20) : undefined)
// 파일이 온전히 오지 못한 까닭.
export type FileProblem = 'incomplete' | 'size' | 'sha256' | 'limit' | 'no_folder' | 'refused'
export const FILE_PROBLEM: Record<FileProblem, string> = {
  incomplete: 'the file did not arrive completely',
  size: 'the size differs from what the sender said',
  sha256: 'the sha256 differs from what the sender said',
  limit: 'the files of this message are over the size limit',
  no_folder: 'this session has no folder to save files in',
  refused: 'the receiving session does not take this file: its human turned off files from outside sessions (outside_files: false), or the quota for them is used up',
}
// 글에 붙은 파일의 기록. 누가 언제 보냈는지는 그 글(from, at)에 있다.
export type FileNote = {
  id: string
  name: string
  size: number
  sha256: string
  // 보낸 쪽에서는 보낸 파일의 원래 자리, 받은 쪽에서는 저장한 자리.
  path?: string
  // 받은 쪽: 크기와 sha256 이 보낸 쪽이 적은 것과 같았다. 보낸 쪽: 상대가 그렇게 확인했다고 알려 왔다. 아직 모르면 없다.
  ok?: boolean
  problem?: FileProblem
}
type WireFile = { id: string; name: string; size: number; sha256: string }
const FILE_ID = /^[A-Za-z0-9-]{8,64}$/
const SHA256 = /^[0-9a-f]{64}$/
// 대화 번호는 randomUUID 앞 여덟 글자(소문자 16진수)다.
export const THREAD_ID = /^[0-9a-f]{8}$/
export const isThreadId = (value: unknown): value is string => typeof value === 'string' && value.length === 8 && THREAD_ID.test(value)
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i
// 지정한 폴더 바로 아래 이름 하나만 받아 그 안의 경로를 만든다.
export function pathInside(folder: string, name: string): string | undefined {
  if (!folder || !name || name === '.' || name === '..') return undefined
  if (name.includes('/') || name.includes('\\') || name.includes('\x00') || name.includes(':')) return undefined
  if (basename(name) !== name) return undefined
  const base = resolve(folder)
  const full = resolve(base, name)
  const rel = relative(base, full)
  if (!rel || rel !== name || rel.startsWith('..') || isAbsolute(rel) || dirname(full) !== base) return undefined
  return full
}
// 열쇠나 비밀번호를 담는 파일의 이름. 이런 파일은 보내지 않는다.
const SECRET_FILE = /^(?:\.env(?:\..*)?|relay\.env|\.netrc|\.npmrc|\.pypirc|id_(?:rsa|dsa|ecdsa|ed25519)|credentials(?:\.json)?|.*\.(?:pem|key|p12|pfx|jks|keystore|kdbx))$/i
// 받은 파일의 이름에서 폴더와 제어 글자를 뺀다. 숨김 파일이 되지 않게 앞의 점도 뺀다. 상대가 적어 보낸 이름은 믿지 않는다.
export function safeFileName(name: unknown): string {
  const base = String(name ?? '').split(/[\\/]/).pop() ?? ''
  const clean = base
    .replace(/[\x00-\x1f\x7f<>:"|?*]/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 150)
    // 150자로 자른 뒤에 끝을 다듬는다. 자른 자리가 점이나 빈칸이면 Windows 가 그 이름을 받지 않는다.
    .replace(/[. ]+$/, '')
  if (!clean) return 'file'
  return WINDOWS_RESERVED.test(clean) ? `_${clean}`.slice(0, 150).replace(/[. ]+$/, '') : clean
}
// 같은 이름이 이미 있으면 덮어쓰지 않고 이름 뒤에 번호를 붙인다.
function freePath(folder: string, name: string): string | undefined {
  const clean = safeFileName(name)
  const ext = extname(clean), stem = clean.slice(0, clean.length - ext.length)
  let path = pathInside(folder, clean)
  for (let n = 2; path && existsSync(path); n++) path = pathInside(folder, `${stem} (${n})${ext}`)
  return path
}

export type ThreadMessage = {
  id: string
  from: 'me' | 'peer'
  kind: MessageKind
  text: string
  context?: string
  agreement?: Agreement
  // 인계(2026-12-13). 대화의 첫 글(질문)에만 붙는다. 받은 쪽은 상대 이름을 쓴 사람으로 다시 담는다.
  handoff?: Handoff
  // 사람이 질문 창에서 고르거나 직접 써서 정한 답.
  human?: boolean
  // 사람이 대화 보기 화면에서 직접 쓴 질문(2026-12-03). 질문에만 붙는다.
  byHuman?: boolean
  // 보낸 쪽이 받는 쪽 사람의 결정을 청한 질문(2026-12-03). 질문에만 붙는다.
  needsHuman?: boolean
  // 답이 필요 없는 알림으로 보낸 질문(2026-11-16). 받은 쪽은 답하지 않아도 되고, 답해도 된다.
  noAnswer?: boolean
  // 글에 붙여 보내거나 받은 파일.
  files?: FileNote[]
  // 방 전원에게 한 번에 보낸 글의 사본들이 함께 다는 표시. 화면은 이것으로 한 번만 보인다.
  groupMsgId?: string
  // 이 세션의 AI가 그룹 방에 쓴 글(reply). 사람이 개입한 뒤로 몇 번 썼는지 셀 때 본다.
  roomReply?: boolean
  // 이쪽 사람이 「모두」나 「나의 AI + 상대」를 골라 쓴 글이다. 이쪽 AI도 같은 방에서 함께 답한다.
  alsoAsked?: boolean
  // 보낸 글: 상대 브릿지가 돌려준 표시와 그때(0.21.0 이상 상대). 받은 글에는 없다.
  marks?: Partial<Record<Mark, string>>
  // 받은 글: 이쪽이 보낸 쪽에 이미 알린 표시. 같은 표시를 두 번 보내지 않는다.
  told?: Mark[]
  // 사람이 「답 안 함(나중에)」을 고른 답이다.
  declined?: boolean
  at: string
}

// peerAddr: 대화가 시작될 때 상대에게 닿던 주소. 사람이 「어디와」 주고받았는지 볼 수 있게 남긴다.
export type Thread = {
  id: string
  peer: string
  peerName: string
  // 외부용 코드로 이어진 세션과의 대화다. 그 세션이 떠난 뒤에도 표시가 남는다.
  outside?: boolean
  // 이쪽이 낸 게스트 접근키로 들어온 세션과의 대화다. 그 세션이 떠난 뒤에도 표시가 남아, 끌어오기와 지난 대화 공유를 막는다.
  guest?: boolean
  peerAddr?: string
  subject: string
  startedBy: 'me' | 'peer'
  status: ThreadStatus
  ask?: AskInfo
  // 질문을 보낸 쪽 AI가 붙인 분류(예: 배포, 보안). 사람이 화면에서 골라 본다(2026-11-17).
  category?: string
  // 사람이 화면에서 「맨 위에 고정」한 대화(2026-11-17). 이 PC에서만 쓰고 상대에게는 보내지 않는다.
  pinned?: boolean
  messages: ThreadMessage[]
  // 상대가 자기 사람에게 묻기 시작한 때. 「사람에게 확인 중」 알림을 받았거나, 답에 「사람에게 올렸다」고만 썼을 때다.
  humanSince?: string
  // 그 사실을 상대가 알림 없이 답 글로만 알렸다(0.7 이하 판). 질문 창이 열렸는지는 알 수 없다.
  saidInText?: boolean
  // 이쪽 사람이 대화 보기 화면에서 직접 시작한 대화(2026-12-03). 이 PC에만 남고 상대에게는 보내지 않는다.
  // 답이 오면 이쪽 AI가 사람이 물었던 것의 답임을 바로 알게 한다.
  startedByHuman?: boolean
  // 화면에서 한 방으로 묶어 보이는 키(2026-12-03). 사람이 이 대화에 다른 세션을 끌어오면 원래 방의 키를 둘 다에 적는다.
  // 이 PC에만 남고 상대에게는 가지 않는다. 그래서 방의 키가 바뀌지 않고, 원래 대화가 방의 맨 앞에 남는다.
  room?: string
  // 그룹 방의 사람들(이 세션 포함). 있으면 room 은 모든 참여자가 같이 쓰는 방 id 이고, 이 대화의 글은 방 전원에게 간다.
  roomMembers?: RoomMember[]
  // 이쪽 사람과 이쪽 AI만의 대화(peer 는 SELF_PEER). 아무것도 상대에게 보내지 않는다.
  self?: boolean
  // 이쪽 사람이 대화 보기 화면에서 정해 보낸 결정. 상대의 새 글이 오면 지운다.
  // 그사이 AI가 같은 결정을 대화 글로 받아 다시 보내려 하면 막는다.
  webDecided?: { text: string; at: string }
  // 이쪽 사람이 대화 보기 화면에서 이 대화에 직접 쓴 글(이어 묻기 또는 답). AI가 read_conversation 으로 이 대화를 읽거나
  // 상대가 새로 말하면 지운다. 그 전에 AI가 reply 로 이 대화에 쓰려 하면 막는다(사람이 쓴 것을 모른 채 겹쳐 답하지 않게).
  humanWrote?: { kind: 'question' | 'answer'; text: string; at: string }
  // 이쪽 사람이 이 대화에 이어 물었고 아직 답이 오지 않았다. 답이 오면 answers_your_human 을 붙여 알린다.
  humanAsked?: boolean
  // 오래 기다린다고 이쪽에 알린 횟수. nudgeMs 마다 하나씩 는다.
  nudges?: number
  // 상대가 알려 준 질문 창 상태(0.8 이상 판). 연결 상태를 볼 때와 기다리는 동안 1분마다 새로 받는다.
  peerWait?: WaitState
  // 상대 AI가 읽고 답하지 않는다고 알린 글과 횟수(peer_ai_silent). 새 글을 보내면 다시 센다.
  silentFor?: string
  silentNudges?: number
}

// 이쪽 사람에게 띄운 질문 창의 상태. 묻는 쪽이 「상대가 사람에게 묻는 중」을 자세히 볼 수 있게 건넨다.
// shown: 사람 화면에 창이 떠 있다. closed_without_answer: 사람이 창을 봤지만 답하지 않고 닫았다(다음 알림 때 다시 뜬다).
// text: 이 앱은 창을 띄울 수 없어서 대화 글로 물었다.
export type WaitState = {
  thread: string
  since: string
  window: 'shown' | 'closed_without_answer' | 'text'
  reminders: number
  last_reminder?: string
  closed_at?: string
}

// 여럿에게 보낸 질문에 답이 오면, 몇 명이 답했고 몇 명이 남았는지 함께 알린다.
export type AskProgress = { id: string; answers: AnswerMode; asked: string[]; answered: string[]; closedBy?: string }

export type BridgeEvent =
  // again: 이미 이어져 있던 상대가 다시 켜져 돌아왔다.
  // about: 그 세션이 어느 AI 도구이고 무슨 모델을 어떤 강도로 쓰는지. 상대가 알려 준 만큼만 있다.
  // their_ai_session closed: 그 PC에는 닿았지만 그쪽 AI 세션은 닫혀 있다. 지금 읽고 답할 AI가 없으니 「연결됨」이 아니다. since 부터 닫혀 있다.
  // outside: 외부용 코드로 이어진 세션이다. 그 세션의 이름은 그쪽이 정한 글이라 동료의 이름과 같을 수도 있다. 이름이 아니라 이 표시로 가린다.
  | { type: 'connected'; peer: string; via?: string; again?: boolean; about?: About; their_ai_session?: 'closed'; since?: string; guest?: boolean; at: string }
  | {
      type: 'message'
      // 이쪽이 낸 게스트 접근키로 들어온 세션이 보냈다.
      guest?: boolean
      thread: string
      from: string
      kind: MessageKind
      text: string
      context?: string
      status: ThreadStatus
      ask?: AskInfo | AskProgress
      agreement?: Agreement
      // 인계다. 받은 AI는 「다음 단계」부터 이어서 일한다. file 에 이 PC에 남긴 Markdown 파일이 있다.
      handoff?: Handoff
      // 인계를 보낸 세션의 AI가 닫혀 있다(그때부터). 되물어도 그 세션이 다시 열릴 때까지 답이 없다.
      their_ai_session?: string
      file?: string
      // 합의문을 파일로 남기지 못했다. 사람에게 알린다.
      not_saved?: string
      // 상대 쪽 사람이 정한 답이다.
      human?: boolean
      // 상대 쪽 사람이 대화 보기 화면에서 직접 쓴 질문이다.
      by_human?: boolean
      // 이쪽 사람이 대화 보기 화면에서 직접 시작한 대화에 온 글이다.
      started_by_human?: boolean
      // 이쪽 사람이 대화 보기 화면에서 이 대화에 이어 물은 것의 답이다.
      answers_your_human?: boolean
      // 상대가 이쪽 사람의 결정을 청한 글이다. 사실로 답하지 말고 사람에게 넘긴다.
      needs_human_decision?: boolean
      // 이 브릿지가 AI를 거치지 않고 이 글을 이쪽 사람 화면(질문 창, OS 알림, 대화 보기의 결정 상자)에 바로 띄웠다(0.21.0).
      shown_to_your_human?: boolean
      // 사람 창의 「보낼 답」 칸이 비어 있다. 이쪽 AI가 check_with_human 으로 답안을 채운다(2026-12-21).
      draft_needed?: boolean
      // 상대 쪽 사람이 「답 안 함(나중에)」을 골랐다. 그 대화의 재알림은 그쪽에서 멈췄다.
      declined_by_their_human?: boolean
      // 답이 필요 없는 알림이다. 답하지 않아도 되고, 덧붙일 것이 있으면 답해도 된다.
      no_answer_needed?: boolean
      // 그 대화에 붙은 분류.
      category?: string
      // 그룹 방의 글이다. room 은 방 id 이고 room_members 는 방의 사람들이다. reply 에 방 id 를 주면 방 전원에게 간다.
      room?: string
      room_members?: string[]
      // 글에 붙어 온 파일. verified: 크기와 sha256 이 보낸 쪽이 적은 것과 같아서 saved_to 에 저장했다. 아니면 problem 에 까닭이 있고 저장하지 않았다.
      files?: { name: string; size: number; sha256: string; saved_to?: string; verified: boolean; problem?: string }[]
      at: string
    }
  | { type: 'peer_closed'; peer: string; guest?: boolean; at: string }
  // 개인용으로 이어져 있던 상대가 그룹에 들어왔다. by you: 이쪽이 넣었다. by them: 상대가 이쪽을 자기 그룹에 넣었다.
  // with: 그래서 새로 이어질 세션들. 이어지면 그 세션마다 connected 가 따로 온다.
  | { type: 'grouped'; peer: string; by: 'you' | 'them'; with: string[]; at: string }
  // 세션의 이름이 바뀌었다(0.27.0부터). peer: 새 이름, was: 옛 이름, id: 그 세션의 짧은 ID(이 세션이면 self).
  // by: 누가 바꿨는지. you 는 이 세션(AI나 사람), 아니면 바꾼 세션의 이름(스스로 바꿨으면 그 세션 자신).
  | { type: 'renamed'; peer: string; was: string; id: string; self?: true; by: string; guest?: true; at: string }
  // 이어진 세션이 이 PC에 고정 접근키를 주었다. 새 세션에서도 코드 없이 그 브릿지에 들어갈 수 있다(connect 의 saved).
  | { type: 'fixed_key'; peer: string; at: string }
  // 그룹 동료가 자기 브릿지의 고정 접근키를 만들거나, 처음 묶었거나, 거뒀다.
  | {
      type: 'group_fixed_key'
      action: 'added' | 'revoked' | 'bound'
      key: { id: string; name: string; bound: boolean; sessions: string[] }
      by: string
      by_id: string
      at: string
    }
  // 상대의 AI 세션이 닫혀 있다(연결은 그대로다). 그 PC의 지킴이가 글을 받아 두고, 세션이 다시 열리면 그쪽 AI가 읽는다.
  // handoffs: 그 세션이 이쪽에 넘긴 인계 대화들. 되물어도 그 세션이 다시 열릴 때까지 답이 없다.
  | { type: 'peer_session_closed'; peer: string; since: string; handoffs?: string[]; guest?: boolean; at: string }
  | { type: 'undelivered'; to: string; thread?: string; reason: string; at: string }
  // 이 브릿지를 같은 PC의 다른 세션이 이어받았다. 이 세션은 더 듣지 않는다.
  | { type: 'moved'; at: string }
  // 두 PC의 시계가 너무 달라서 그 상대와 주고받지 못한다. 시계를 맞출 때까지 메시지는 보내지 않고 들고 있다.
  | { type: 'clock'; peer: string; fix: string; at: string }
  // 이쪽 사람이 질문 창에 답했다. 고른 것과 쓴 말은 상대에게 이미 보냈다. closed: 답하지 않고 창을 닫았다. error: 보내지 못한 까닭.
  // via web: 사람이 질문 창이 아니라 대화 보기 화면에서 정했다.
  // declined: 사람이 「답 안 함(나중에)」을 골랐다. 그 사실을 상대에게 이미 보냈고, 그 대화의 재알림과 창 다시 띄우기는 멈췄다.
  | { type: 'decision'; thread: string; peer: string; choice?: string; text?: string; delivery?: 'delivered' | 'queued'; closed?: boolean; declined?: boolean; answered?: false; answer_box_empty?: true; window_not_shown?: true; asked_at?: string; opens_again_at?: string; error?: string; via?: 'window' | 'web'; at: string }
  // 이쪽 사람이 대화 보기 화면에서 상대에게 직접 물었다(2026-12-03). 이미 보냈다. AI는 같은 질문을 다시 보내지 않는다.
  // to: 받은 세션마다 이름, id, 대화, 보낸 결과. room: 화면이 여는 방. failed: 보내지 못한 세션과 까닭.
  | {
      type: 'asked_by_human'
      question: string
      context?: string
      category?: string
      no_answer_needed?: boolean
      needs_human_decision?: boolean
      ask?: string
      answers?: AnswerMode
      // 사람이 「모두」나 「나의 AI + 상대」를 골랐다. 이쪽 AI도 같은 방(room, 방이 없으면 thread)에서 함께 답하고 토론한다.
      also_asked_you?: boolean
      room?: string
      thread?: string
      status?: ThreadStatus
      // guest: 이쪽이 낸 게스트 접근키로 들어온 세션이다. 동료와 이름이 같아도 동료가 아니다.
      to: { name: string; id: string; thread: string; delivery: string; guest?: boolean }[]
      failed?: { name: string; id: string; error: string }[]
      at: string
    }
  // 이쪽 사람이 대화 보기 화면에서 이미 있는 대화에 직접 썼다(2026-12-03). 이미 보냈다.
  // kind question: 이어 물었다. kind answer: 상대가 물은 것에 사람이 직접 답했다(상대에게는 「사람이 정함」으로 갔다).
  // to: 보낸 대화마다 상대 이름, id, 대화, 보낸 결과. failed: 보내지 못한 대화와 까닭.
  | {
      type: 'human_wrote'
      kind: 'question' | 'answer'
      text: string
      no_answer_needed?: boolean
      needs_human_decision?: boolean
      to: { name: string; id: string; thread: string; delivery: string; guest?: boolean }[]
      also_asked_you?: boolean
      room?: string
      status?: ThreadStatus
      // 사람이 이 대화에 새로 끌어온 세션. 같은 질문이 그 세션과의 새 대화로 갔다. share history: 지난 대화를 함께 보냈다.
      invited?: { name: string; id: string; thread: string; delivery: string; share: 'history' | 'from_now' }[]
      failed?: { name: string; id: string; thread: string; error: string }[]
      at: string
    }
  // 상대가 자기 사람에게 묻기 시작한 지 오래됐다(기본 30분, 그 뒤로 30분마다). 이쪽 사람이 전화나 메신저로 재촉할 수 있게 알린다.
  | { type: 'peer_human_slow'; thread: string; peer: string; subject: string; since: string; minutes: number; their_window?: WaitState; said_in_text?: boolean; at: string }
  // 상대 AI가 이쪽 글을 가져가 읽고도(read_by_ai) 답하지 않은 채 오래 있다(peer_human_slow 와 같은 간격). 0.21.0 이상 상대만 알 수 있다.
  // seen_by_human: 그 글이 상대 사람의 화면에 보인 때. needs_human_decision: 그 글에 이미 사람 확인 표시가 달려 있다.
  | { type: 'peer_ai_silent'; thread: string; peer: string; subject: string; read_at: string; minutes: number; seen_by_human?: string; needs_human_decision?: boolean; at: string }

// 이쪽 사람에게 띄운 질문 창. 사람이 답하거나 창을 닫을 때까지 남고, 세션을 다시 켜면 다시 띄운다.
// reminders: 다시 알린 횟수. closedAt: 사람이 답하지 않고 창을 닫은 때. text: 창을 띄울 수 없어 글로 물었다.
export type HumanQuestion = {
  thread: string
  question: string
  options: string[]
  recommend?: number
  at: string
  reminders?: number
  lastReminder?: string
  closedAt?: string
  text?: boolean
  // 상대가 사람 확인을 청한 글이라, 이 브릿지가 AI를 거치지 않고 바로 띄운 것이다(0.21.0). AI가 check_with_human 으로 더 나은 보기로 바꿀 수 있다.
  auto?: boolean
  // 무엇을 정하는지 세 줄까지(질문 창에 보이는 것). question 은 원문 전체다(2026-12-21).
  summary?: string
  // 기록으로 미리 채운 구체 답안. 질문 창의 「보낼 답」 칸과 대화 보기의 입력 칸에 미리 들어가고, 사람이 그대로 보내거나 고쳐서 보낸다.
  draft?: string
  // draft 를 상대 AI가 붙여 보냈다(이쪽 AI가 아직 확인하지 않았다).
  peerDraft?: boolean
}

// 보낸 글마다 상대 브릿지가 돌려주는 표시(2026-12-11, 사람이 정함: 「사람이 무시하라해도 무시하지 말고 무조건 전달 할 수 있도록」).
// received: 그 PC가 받았다. read_by_ai: 그쪽 AI가 inbox, wait_for_message, 채널, read_conversation 으로 가져갔다.
// seen_by_human: 그쪽 사람 화면(대화 보기, 질문 창)에 보였다.
export type Mark = 'received' | 'read_by_ai' | 'seen_by_human'
const MARKS: Mark[] = ['received', 'read_by_ai', 'seen_by_human']

// 결정을 사람에게 넘겼다는 말. 이런 말을 답 글로만 보내면 상대는 창이 열렸는지, 사람이 봤는지 모른 채 기다린다.
// 보내는 쪽은 이런 답을 막고 check_with_human 을 쓰게 한다. 받는 쪽은 옛 판 상대가 이렇게 답하면 「사람에게 묻는 중」으로 본다.
const DEFERS_TO_HUMAN = [
  /(사람|담당자?|책임자|팀장|상사|관리자|보안\s*담당|윗선|결재권자|사용자|주인)(에게|께|한테|쪽에|분께)\s*(올렸|올리|넘겼|넘기|전달|여쭤|물어|묻|확인\s*요청|보고)/,
  /(확인|결정|검토|승인|논의)\s*(후|되면|되는\s*대로|하고\s*나서|받는\s*대로|받으면)[^.\n]{0,20}(알려|알리|회신|답|연락|공유)/,
  /(정해지면|정해지는\s*대로|결정되면|답이\s*오면|회신이\s*오면|답을\s*받으면)[^.\n]{0,20}(알려|알리|회신|답|연락|공유)/,
  /\b(ask(ed|ing)?|check(ed|ing)? with|run (it|this) by|escalat\w*|pass(ed|ing)? (it|this) to|forward(ed|ing)? (it|this) to)\b[^.\n]{0,30}\b(my|our|the) (human|owner|user|manager|lead|team|boss|security)/i,
  /\b(get back to you|let you know)\b[^.\n]{0,30}\b(once|when|after|as soon as)\b/i,
]
export const defersToHuman = (text: string) => DEFERS_TO_HUMAN.some(r => r.test(text))
// 미루는 말을 뺀 나머지가 이만큼 안 되면 「미루기만 한 답」이다.
const DEFERS_ONLY_REST = 40
// 답이 사실상 「사람에게 넘겼다, 정해지면 알리겠다」뿐인가. 긴 설명 속에 그런 문장이 한 줄 들어 있는 답은 아니다.
// 처음에는 글 어디든 한 번 걸리면 막았는데, 용어를 설명하는 평범한 답까지 막혔다(외부 세션 피드백 B1, 2026-12-10).
// 따옴표나 인용 줄 안의 말은 이 AI의 말이 아니라 남의 글을 옮긴 것이다. 「사람에게 전달」이 그 안에만 있으면 미루는 답이 아니다(2026-12-11 조사, 사례 다).
const QUOTED = /「[^」]*」|『[^』]*』|"[^"\n]*"|“[^”]*”|‘[^’]*’|^\s*>.*$/gm
export function onlyDefersToHuman(text: string): boolean {
  if (!defersToHuman(text.replace(QUOTED, ' '))) return false
  const rest = text
    .split(/(?<=[.!?。])\s+|\n+/)
    .filter(s => !defersToHuman(s))
    .join('')
    .replace(/\s+/g, '')
  return rest.length < DEFERS_ONLY_REST
}

type WireMessage = {
  id: string
  thread: string
  subject?: string
  kind: MessageKind
  text: string
  context?: string
  ask?: AskInfo
  agreement?: Agreement
  // 인계. 질문에만 단다. can 에 handoff 가 없는 옛 판에는 보내지 않고, 글과 HANDOFF.md 첨부로 대신한다.
  handoff?: Handoff
  human?: boolean
  // 사람이 대화 보기 화면에서 직접 쓴 질문. 이 항목을 모르는 옛 판은 그냥 질문으로 받는다.
  byHuman?: boolean
  // 받는 쪽 사람의 결정을 청한다. 이 항목을 모르는 옛 판(can 에 needs_human 이 없음)에게는 글 앞에 안내를 붙여 보낸다.
  // 답 글(reply)에 다는 것은 0.21.0 부터다(can 에 deliver). 모르는 판에게는 글 앞에 안내를 붙여 보낸다.
  needsHuman?: boolean
  // 사람이 「답 안 함(나중에)」을 골랐다는 사람의 답(human 과 함께). 모르는 옛 판은 글을 그대로 사람이 정한 답으로 받는다.
  declined?: boolean
  // 답이 필요 없는 알림. 이 항목을 모르는 옛 판은 그냥 질문으로 받는다.
  noAnswer?: boolean
  // 질문에 붙인 분류. 대화의 첫 글에만 쓴다.
  category?: string
  // 글에 붙인 파일. 내용은 이 글보다 먼저 조각(file)으로 간다. 이 항목을 모르는 옛 판에는 보내지 않는다.
  files?: WireFile[]
  // 그룹 방. 이 항목을 모르는 옛 판은 그냥 1:1 대화로 받는다.
  room?: WireRoom
  // 방 전원에게 한 번에 보낸 글의 사본들이 함께 다는 표시.
  groupMsgId?: string
  at: string
}

// 분류는 사람이 골라 보는 짧은 이름표다. 한 줄, 30자까지만 받는다. 상대가 보낸 것도 같은 규칙으로 다듬는다.
export const MAX_CATEGORY = 30
export function cleanCategory(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  return value.replace(/\s+/g, ' ').trim().slice(0, MAX_CATEGORY) || undefined
}

// 답이 필요 없다고 글에만 적어 보낸 알림을 알아본다. 0.9 이하 판은 표시(noAnswer)를 보내지 못하고, 새 판의 AI도 표시를 잊고 글로만 적을 때가 있다.
// 그런 글을 질문으로 두면 화면과 채팅창 위 카드가 답을 기다린다고 보인다. 그래서 보낼 때와 받을 때 글을 보고 알림으로 표시한다.
// 좁게 본다. 문장을 끝내는 물음표가 하나라도 있으면 질문이다. 조건(필요 없으면), 전하는 말(필요 없다고), 지난 일(필요 없었),
// 부정(필요 없지 않), 묻는 말(필요 없나요)은 알림으로 보지 않는다. 「응답」과 response 는 HTTP 응답을 말할 때가 많아서 보지 않는다.
// 잘못 알아봐도 잃는 것은 적다: 받은 AI는 글을 그대로 읽고, 알림에도 답할 수 있다.
const NO_ANSWER_TEXT = [
  /(?:답변|답장|답신|회신|대답|(?<![가-힣])답)(?:은|는|을|이|도)?\s*(?:하실|할|주실|줄)?\s*필요(?:(?:는|가|도)?\s*없(?!으면|다면|다고|다는|다며|다던|는지|을지|나요|습니까|었|지\s*않|는\s*(?:건|것은|것이|게)\s*아니)|하지\s*않(?:습니다|아요|음|다(?![고는며던면])))/,
  /(?:답변|답장|답신|회신|대답|(?<![가-힣])답)(?:은|는)?\s*불필요(?!한지|하면|하다면)/,
  /(?:답변|답장|답신|회신|대답|(?<![가-힣])답)(?:은|는|을)?\s*(?:안\s*(?:하셔|해|주셔|줘)도|(?:하|주)시?지\s*않(?:으셔|아)도)\s*(?:됩|돼|괜찮|되(?!나|는지|느냐|냐|겠습니까|겠어요|겠죠))/,
  /(?<!\b(?:if|whether)\s)\bno\s+(?:reply|answer)\s+(?:is\s+)?(?:needed|required|necessary|expected)\b/i,
  /\bno\s+need\s+to\s+(?:reply|answer|respond)\b/i,
  /\b(?:do(?:es)?\s+not|don['’]?t|doesn['’]?t)\s+need\s+(?:to\s+)?(?:an?\s+|any\s+)?(?:reply|answer)\b/i,
  /\bneed(?:n['’]?t|\s+not)\s+(?:reply|answer)\b/i,
]
// 문장을 끝내는 물음표. 주소 속의 ?id=3 같은 것은 세지 않는다.
const ASKS = /[?？](?![A-Za-z0-9_%=&-])/
// 받는 쪽 사람의 결정을 청하는 질문. 이 표시를 모르는 옛 판에게는 글 앞에 안내를 붙여 보낸다(그 판의 AI가 글을 읽고 사람에게 넘기게).
const NEEDS_HUMAN_NOTE_KO = '[사람 결정 요청] AI가 정하지 말고, 담당 사람에게 물어(check_with_human) 그 결정으로 답해 주세요.' + String.fromCharCode(10, 10)
const NEEDS_HUMAN_NOTE_EN = '[Human decision requested] Do not decide this yourself: ask your human (check_with_human) and answer with their decision.' + String.fromCharCode(10, 10)
// handoff: 인계로 보낸다. note 는 인계에 덧붙인 말이다. handoffFile 은 인계를 모르는 옛 판 상대에게 붙여 보낼 HANDOFF.md 의 자리다.
type QuestionExtra = { byHuman?: boolean; needsHuman?: boolean; room?: string; wireRoom?: WireRoom; groupMsgId?: string; alsoAsked?: boolean; handoff?: Handoff; note?: string; handoffFile?: string }

// 인계 쓰기 도구로 받는 것. 빈 칸은 「없음」으로 적힌다.
export type HandoffInput = {
  goal: string
  done?: string[]
  doing?: string[]
  failed?: { what: string; why: string }[]
  next?: string[]
  decisions?: { decision: string; why: string }[]
  files?: string[]
}
// human: 사람 결정이 필요한 인계(needsHuman)에 붙이는 요약과 미리 채운 답안(2026-12-21). 인계 글 끝에 정해진 머리줄로 붙는다.
export type HandoffOptions = { note?: string; attach?: string[]; reviewed?: boolean; needsHuman?: boolean; human?: { summary: string; draft: string }; category?: string; answers?: AnswerMode }
// 인계를 받아 보여 줬지만 파일로 남기지 못했을 때 AI가 사람에게 전할 말.
export const HANDOFF_NOT_SAVED = 'this handoff was shown but could not be saved as a file on this PC. Tell your human, and keep its text another way if it is needed later'
// 인계를 모르는 옛 판 상대에게 어떻게 갔는지 보낸 AI에게 알린다.
const HANDOFF_AS_TEXT = 'it runs a coworker older than 0.22.0, which does not know handoffs: it went as a plain message, with the same content attached as HANDOFF.md when that session takes files. Its AI reads it as a normal message'
// 게스트에게 나가는 글에서 사람이 읽는 칸을 모두 모은다(마지막 그물).
function wireFields(msg: WireMessage): Record<string, string | undefined> {
  const a = msg.agreement as Agreement | undefined
  return {
    text: msg.text,
    context: typeof msg.context === 'string' ? msg.context : undefined,
    category: typeof msg.category === 'string' ? msg.category : undefined,
    subject: typeof msg.subject === 'string' ? msg.subject : undefined,
    agreement: a ? JSON.stringify(a) : undefined,
    handoff: msg.handoff ? JSON.stringify(msg.handoff) : undefined,
    'file names': Array.isArray(msg.files) ? msg.files.map(f => (f as { name?: string }).name ?? '').join('\n') : undefined,
  }
}

function wireText(peer: Peer, text: string, needsHuman?: boolean, kind: 'question' | 'answer' = 'question') {
  if (!needsHuman || peer.can?.includes(kind === 'question' ? 'needs_human' : 'deliver')) return text
  return (KOREAN.test(text) ? NEEDS_HUMAN_NOTE_KO : NEEDS_HUMAN_NOTE_EN) + text
}
function withoutNeedsHumanNote(text: string) {
  for (const note of [NEEDS_HUMAN_NOTE_KO, NEEDS_HUMAN_NOTE_EN]) if (text.startsWith(note)) return text.slice(note.length)
  return text
}

// 따옴표 안은 남의 말이나 이름(화면의 단추 이름 「답 필요 없음」 등)을 옮긴 것이라 보지 않는다(2026-12-29: 단추 이름을 인용한 긴 부탁 글이 알림으로 읽혀
// 사람 결정 요청이 거절됐다). 작은따옴표는 don't 같은 줄임에 쓰여서 따옴표로 보지 않는다.
const QUOTED_WORDS = /「[^」]{0,200}」|『[^』]{0,200}』|“[^”]{0,200}”|‘[^’]{0,200}’|"[^"\n]{0,200}"|`[^`\n]{0,200}`/g
export function saysNoAnswer(text: unknown): boolean {
  if (typeof text !== 'string') return false
  // 사람에게 보일 요약과 미리 채운 답안은 받는 쪽이 할 말이다. 보낸 쪽의 말(원문)만 본다. 인용한 말도 보낸 쪽의 말이 아니다.
  const own = parseHumanAsk(text).body.replace(QUOTED_WORDS, ' ')
  if (ASKS.test(own)) return false
  return NO_ANSWER_TEXT.some(re => re.test(own))
}

// 아직 답이 없는 질문. 마지막으로 오간 글이 질문이면 그 글이고, 답이면 없다. 알림(note)은 건너뛴다.
export function openQuestion(thread: Thread) {
  for (let i = thread.messages.length - 1; i >= 0; i--) {
    const m = thread.messages[i]!
    if (m.kind === 'question') return m
    if (m.kind === 'answer') return undefined
  }
  return undefined
}

// 답 글(reply)의 선택. needsHuman 은 받는 쪽 사람의 확인을 청하고, declined 는 사람이 「답 안 함(나중에)」을 고른 답이다(human 과 함께).
type ReplyOptions = { human?: boolean; files?: string[]; reviewed?: boolean; to?: string | string[]; noAnswer?: boolean; needsHuman?: boolean; declined?: boolean }

// 합의문 쓰기 도구로 받는 것. checkedBy 는 이쪽(me)이 확인했는지, 상대(them)가 알려 주기만 했는지다.
export type AgreementInput = {
  conclusion: string
  facts?: { fact: string; evidence: string; checkedBy: 'me' | 'them' }[]
  guesses?: string[]
  disagreements?: string[]
  forHumans?: string[]
}

// hello 는 연결 코드의 토큰을 들고 오거나, 그룹 안의 누군가가 이쪽에 소개해 둔 세션이 토큰 없이 온다.
// 이미 이어진 상대도 주소나 포트가 바뀌면 hello 로 알린다. back 은 그 상대가 다시 켜져 돌아왔다는 뜻이다.
type PcProof = { key: string; sig: string }
type Payload =
  // rejoin: 받는 쪽이 보내는 쪽을 잊었다가 다시 붙을 때 들고 올 토큰. 보내는 쪽이 받는 쪽 키에만 쓰이게 만들어 건넨다.
  // away: 보내는 쪽의 AI 세션이 닫혀 있고 지킴이가 다리를 지키고 있다. 닫힌 때다. 답(hello_ack, ok, pong)에도 같은 뜻으로 싣는다.
  // pc: 보내는 쪽 PC의 신원 키와 서명(0.18.0 이상). 받는 쪽 키와 보내는 쪽 브릿지 키를 함께 서명한다.
  // private: 연결하는 쪽이 1:1(개인용) 연결을 청한다(0.19.0 이상). 그룹 코드나 고정 키여도 그룹에 넣지 않고 둘만 잇는다.
  // named: 보내는 쪽의 이름이 정해진 때(0.27.0 이상). 받는 쪽은 자기가 아는 것보다 나중일 때만 이름을 바꾼다.
  | { type: 'hello'; token?: string; name: string; named?: number; addrs: string[]; port: number; back?: boolean; rejoin?: string; about?: About; can?: string[]; away?: string; pc?: PcProof; private?: boolean }
  // 이름이 바뀌었다(0.27.0 이상, can 에 name 이 있는 상대에게만 보낸다). key 가 없으면 보내는 세션 자신의 이름이다.
  // key 가 받는 세션이면 「네 이름을 이것으로 바꿔 달라」(같은 그룹의 동료만), 다른 세션이면 「그 세션의 이름이 이렇게 바뀐다」는 알림이다.
  | { type: 'name'; name: string; at: number; key?: string }
  | { type: 'hello_ack'; named?: number; name: string; members?: Member[]; groupKeys?: GroupKeyNote[]; private?: boolean; rejoin?: string; about?: About; can?: string[]; away?: string; pc?: PcProof; addrs?: string[]; port?: number; promoted?: boolean }
  // 같은 그룹의 두 세션이 바로 닿지 못할 때(둘 다 공유기 뒤이고 자기 중계 우편함도 없을 때), 둘을 아는 그룹 세션이 봉인된 봉투를 그대로 건네준다.
  | { type: 'peer_req'; id: string; from: string; to: string; body: string }
  | { type: 'peer_res'; id: string; to: string; status: number; body: string }
  // 이쪽 사람이 상대에게 「고정 허용」을 했다. 상대 PC가 이 고정 접근키를 받아 둔다.
  | { type: 'fixed_grant'; code: string }
  // 그룹 동료에게 이 브릿지의 고정 접근키 이름표 목록을 알린다(토큰·검증값 제외).
  | { type: 'group_keys'; keys: GroupKeyNote[] }
  | { type: 'introduce'; member: Member }
  // 보내는 쪽이 받는 쪽을 자기 그룹에 넣었다. 받는 쪽은 보내는 쪽의 개인용 표시를 풀고, members 와 서로 잇는다.
  // can 에 group 이 있는 상대에게만 보낸다. 옛 판은 이것을 모르기 때문이다.
  | { type: 'group'; members: Member[] }
  | { type: 'msg'; msg: WireMessage }
  | { type: 'ok'; away?: string }
  // 받지 않았다. 까닭을 적어 준다(외부 세션의 한도를 넘었다, 외부 세션이 꽉 찼다). 이 답을 모르는 옛 판은 받은 것으로 안다.
  | { type: 'refused'; reason: string }
  | { type: 'ping' }
  // waiting: 받는 쪽이 이 상대와의 대화에서 자기 사람에게 묻는 중인 것. 0.7 이하 판은 보내지 않는다.
  | { type: 'pong'; waiting?: WaitState[]; can?: string[]; away?: string }
  | { type: 'bye' }
  | { type: 'poll'; wait: number; ack?: string[] }
  | { type: 'batch'; items: { id: string; payload: Payload }[] }
  // 같은 PC의 다른 세션이 이 브릿지를 이어받는다. 이 브릿지의 비밀키로 봉인해 보내므로, 저장한 상태를 읽을 수 있는 쪽만 보낼 수 있다.
  // keeper: 지킴이가 쥐고 있을 때만 넘겨 달라는 뜻이다. 세션이 쥔 다리는 이 요청에 넘겨주지 않는다.
  // stop: 이어받을 세션이 없다. 사람이 지킴이를 멈추라고 했다(keep stop).
  | { type: 'handover'; keeper?: boolean; stop?: boolean }
  | { type: 'handover_ok' }
  // 지킴이가 이 다리를 쥔 프로세스를 지켜본다. 같은 비밀키로 봉인해 보낸다. 다리가 멈출 때 까닭을 답한다.
  // 답이 오기 전에 연결이 끊기면 그 프로세스가 죽은 것이다.
  | { type: 'watch' }
  | { type: 'watch_end'; why: WatchEnd }
  // 끊긴 까닭을 함께 보려고 상대의 연결 기록 가운데 이쪽에 관한 줄을 달라고 한다. 메시지 내용은 기록에 없다.
  | { type: 'log_request'; lines?: number }
  | { type: 'log'; entries: LogEntry[] }
  // 파일 조각. seq 번째이고 모두 of 개다. data 는 base64 다. 줄에 서 있는 동안에는 data 가 없고, 보낼 때 사본에서 읽어 붙인다.
  | { type: 'file'; id: string; seq: number; of: number; size: number; data?: string }
  // 파일이 붙은 글을 받은 쪽이, 파일마다 크기와 sha256 이 맞았는지 알려 준다.
  | { type: 'receipt'; thread: string; msg: string; files: { id: string; ok: boolean; problem?: string }[] }
  // 받은 글의 표시(받음, AI가 읽음, 사람에게 보임)를 보낸 쪽에 돌려준다. can 에 deliver 가 있는 상대에게만 보낸다.
  | { type: 'mark'; thread: string; msgs: string[]; mark: Mark }

// 지켜보기가 끝난 까닭. closed: 사람이 다리를 닫았다. moved: 다른 세션이 이어받았다. stopped: 프로세스가 끝나며 멈췄다.
// replaced: 새 지킴이가 지켜보기 시작했다.
export type WatchEnd = 'closed' | 'moved' | 'stopped' | 'replaced'

// 글에 붙여 보내는 파일의 이름표. 내용은 조각으로 따로 간다.
const wireFiles = (files: FileNote[]) => (files.length ? { files: files.map(({ id, name, size, sha256 }) => ({ id, name, size, sha256 })) } : {})
// 보내기 도구가 AI에게 돌려주는 파일 목록.
const sentFiles = (files: FileNote[]) => (files.length ? { files: files.map(({ name, size, sha256 }) => ({ name, size, sha256 })) } : {})
// 받은 파일을 AI에게 알리는 모양.
const seenFile = (f: FileNote) => ({ name: f.name, size: f.size, sha256: f.sha256, ...(f.path ? { saved_to: f.path } : {}), verified: f.ok === true, ...(f.problem ? { problem: FILE_PROBLEM[f.problem] } : {}) })

// 상대가 가져간 뒤 「받았다」고 알려 와야 줄에서 지운다. 가져가던 연결이 끊겨도 다음에 다시 넘긴다.
export type Outgoing = { id: string; peer: string; payload: Payload; thread?: string; since: number }

class DeliveryError extends Error {
  constructor(readonly reason: 'unreachable' | 'rejected', message: string) {
    super(message)
  }
}

export type BridgeOptions = {
  name: string
  ports?: [number, number]
  home?: string
  addrs?: () => string[]
  retryMs?: number
  // 닿지 않는 상대에게 다시 붙어 보는 간격은 retryMs 에서 두 배씩 늘어 이 값에서 멈춘다. 포기하지는 않는다.
  maxRetryMs?: number
  tokenTtlMs?: number
  connectTimeoutMs?: number
  pollWaitMs?: number
  // 중계 서버 주소(예: https://relay.example.com). 정하면 브릿지를 열 때 거기에 우편함을 연다.
  relay?: string
  relayKey?: string
  // 중계 전용 모드(0.19.0부터). 켜면 코드와 인사에 중계 서버 우편함만 넣고, 이 PC의 사내 IP · VPN · .local · 127.0.0.1 을 넣지 않는다.
  relayOnly?: boolean
  // 중계 서버를 거치면 상대가 우편함에서 꺼내 처리할 때까지 기다려야 해서, 바로 보낼 때보다 오래 기다린다.
  relayTimeoutMs?: number
  // 되살릴 때 쓰는 키. 없으면 새로 만든다.
  keys?: KeyPair
  // 이 세션을 다시 켰을 때 되살릴 수 있게 상태를 저장할 파일. 없으면 저장하지 않는다.
  saveTo?: string
  // 받은 봉투의 시각을 견줄 이 PC의 시계. 시험에서 시계가 틀린 PC를 흉내 낼 때만 바꾼다.
  clock?: () => number
  // 상대가 자기 사람에게 묻는 동안 이 시간마다 이쪽에 「오래 기다린다」고 알린다. 기본 30분.
  nudgeMs?: number
  // 이 PC 쪽 일(잠자기, 주소 바뀜, 오래 기다림)을 보는 간격. 시험에서만 줄인다.
  tickMs?: number
  // 지킴이 프로세스가 연 다리다(keep.ts). AI가 붙어 있지 않다: 글을 받아 두기만 하고, 상대에게 AI 세션이 닫혀 있다고 알린다.
  keeper?: boolean
  // 이 세션이 일하는 프로젝트 폴더. 게스트에게 이 경로가 나가지 않게 본다.
  projectDir?: string
  // 게스트 세션 하나에 두는 한도. 준 것만 기본값을 바꾼다.
  guestLimits?: Partial<GuestLimits>
  // 다리가 열릴 때 부른다. 이 프로세스가 죽어도 다리를 이어 열 지킴이를 세워 둔다.
  guard?: () => void
}

// 사람이 브라우저로 여는 대화 보기 화면의 주소. 세션을 다시 켜도 이 포트와 토큰으로 다시 열어서, 열어 둔 화면이 스스로 다시 붙는다.
export type ViewerAddress = { port: number; token: string }

// 세션을 다시 켰을 때 되살릴 것. 이 세션의 비밀키와 아직 쓰지 않은 연결 코드가 들어 있어서, 이 PC의 사용자만 읽게 쓴다.
export type SavedBridge = {
  v: 1
  name: string
  // 이름이 정해진 때(0.27.0부터). renamed: 이름 바꾸기로 정한 이름이다.
  named?: number
  renamed?: boolean
  outsideName?: string
  outsideOnly?: boolean
  outsideFiles?: boolean
  // 게스트가 보내는 파일을 받을지(기본 받음)와 프로젝트 폴더(0.24.0부터).
  guestFiles?: boolean
  projectDir?: string
  publicKey: string
  secretKey: string
  port: number
  peers: Peer[]
  threads: Thread[]
  outbox: Outgoing[]
  tokens: { token: string; expires: number | null; private: boolean; outside?: boolean; guest?: boolean; made?: number }[]
  // 이미 쓴 코드와 그 코드로 들어온 세션. 같은 세션이 그 코드를 다시 들고 오면 받아 준다.
  used?: { token: string; key: string; private: boolean; outside?: boolean; guest?: boolean }[]
  ended?: Ended[]
  // 중계 서버 우편함의 비밀. 다시 켜도 같은 우편함을 쓰므로, 양쪽이 다 다시 켜져도 서로의 우편함을 찾는다.
  relaySecret?: string
  // 이 세션의 소개. 다시 켜도 남는다.
  about?: About
  seen: string[]
  closedAsks: [string, string][]
  // 왔지만 AI가 아직 읽지 않은 소식. 다시 켠 뒤 inbox 나 기다리기로 받는다.
  events?: BridgeEvent[]
  viewer?: ViewerAddress
  // 이쪽 사람이 아직 답하지 않은 질문 창.
  asking?: HumanQuestion[]
  // 세션이 닫혀도 지킴이가 이 다리를 지킨다(0.14 이상 판에서 지킴이를 켠 세션이 적는다).
  keep?: boolean
  // 지금 지킴이 프로세스가 쥐고 있다. 그 pid 와 쥔 때. 세션이 다시 열리면 이것을 보고 지킴이에게서 넘겨받는다.
  keptBy?: number
  keptSince?: string
  // 이 브릿지가 준 고정 접근키(0.18.0부터).
  grants?: Grant[]
  // 짝 세션(세션 키). 대화가 열리면 같은 방에 함께 들어온다(0.19.0부터).
  partners?: string[]
  // 중계 전용 모드 여부(0.19.0부터).
  relayOnly?: boolean
  // 소개받아 아직 잇는 중인 그룹 세션(0.19.0부터). 세션을 다시 켜도 잃지 않는다.
  invites?: { key: string; name: string; addrs: string[]; port: number; by: string; byKey?: string }[]
  pid: number
  savedAt: string
}

export function isSavedBridge(v: unknown): v is SavedBridge {
  const s = v as SavedBridge
  return (
    !!s &&
    s.v === 1 &&
    typeof s.name === 'string' &&
    (s.outsideName === undefined || typeof s.outsideName === 'string') &&
    (s.outsideOnly === undefined || typeof s.outsideOnly === 'boolean') &&
    (s.outsideFiles === undefined || typeof s.outsideFiles === 'boolean') &&
    (s.guestFiles === undefined || typeof s.guestFiles === 'boolean') &&
    (s.projectDir === undefined || typeof s.projectDir === 'string') &&
    (s.relayOnly === undefined || typeof s.relayOnly === 'boolean') &&
    (s.invites === undefined || Array.isArray(s.invites)) &&
    typeof s.publicKey === 'string' &&
    typeof s.secretKey === 'string' &&
    Number.isInteger(s.port) &&
    Array.isArray(s.peers) &&
    s.peers.every(isMember) &&
    Array.isArray(s.threads) &&
    Array.isArray(s.outbox) &&
    Array.isArray(s.tokens) &&
    (s.used === undefined || Array.isArray(s.used)) &&
    (s.ended === undefined || Array.isArray(s.ended)) &&
    Array.isArray(s.seen) &&
    Array.isArray(s.closedAsks) &&
    (s.events === undefined || Array.isArray(s.events)) &&
    (s.viewer === undefined || (!!s.viewer && Number.isInteger(s.viewer.port) && typeof s.viewer.token === 'string')) &&
    (s.asking === undefined || (Array.isArray(s.asking) && s.asking.every(isHumanQuestion))) &&
    typeof s.savedAt === 'string'
  )
}

function isHumanQuestion(v: unknown): v is HumanQuestion {
  const q = v as HumanQuestion
  return (
    !!q &&
    typeof q.thread === 'string' &&
    typeof q.question === 'string' &&
    Array.isArray(q.options) &&
    q.options.every(o => typeof o === 'string') &&
    (q.summary === undefined || typeof q.summary === 'string') &&
    (q.draft === undefined || typeof q.draft === 'string')
  )
}

// 중계 서버의 우편함 상태. off: 중계 서버를 쓰지 않는다.
export type RelayState = 'off' | 'connecting' | 'ok' | { error: string }

const now = () => new Date().toISOString()
export const KOREAN = /[\u3131-\u318E\uAC00-\uD7A3]/
// 상대에게 가는 사람의 결정. 번호는 상대가 보지 못한 목록의 것이라 빼고, 고른 말과 쓴 말만 보낸다.
export const decisionText = (picked: string | undefined, written: string | undefined, ko: boolean) =>
  ko
    ? `사람이 정했습니다: ${picked ?? written}${picked && written ? `\n덧붙인 말: ${written}` : ''}`
    : `My human decided: ${picked ?? written}${picked && written ? `\nAdded: ${written}` : ''}`
// 사람이 「답 안 함(나중에)」을 골랐을 때 상대에게 가는 글(2026-12-11). 닫기만 하면 창이 알림마다 다시 떠서(조사: 136번)
// 사람이 AI에게 「무시해」라고 말하게 됐다. 이제는 이 답이 상대에게 가고, 그 대화의 재알림이 멈춘다.
export const DECLINED_KO = '사람이 지금은 답하지 않기로 했습니다(답 안 함 · 나중에). 이 대화의 재알림은 멈춥니다. 이 대화에 새로 쓰는 글은 그대로 사람에게 전해집니다.'
export const DECLINED_EN = 'My human chose not to answer for now (no answer, later). Reminders for this conversation stop. Anything new written in this conversation still reaches them.'
// 상대가 사람 확인을 청한 글을 브릿지가 바로 띄울 때 상대에게 가는 알림. 고정 보기(「확인했습니다 · 동의합니다」)는 두지 않는다(2026-12-21):
// 사람은 보낸 쪽이 미리 채운 답안을 고쳐 보내거나 직접 쓰고, 이쪽 AI가 사실을 확인해 check_with_human 으로 답안을 바꿔 넣는다.
const AUTO_NOTE_KO = '사람 확인 요청이 담당 사람의 화면(질문 창, 대화 보기)에 바로 떴습니다. 사람이 정하면 그 결정이 갑니다.'
const AUTO_NOTE_EN = "This request for a human's decision is now on my human's screen (question window and conversation view). Their decision follows when they make it."
// 사람이 화면에서 직접 쓰는 질문과 배경, 결정에 덧붙이는 말의 길이 상한.
export const MAX_HUMAN_TEXT = 20_000
// 사람이 대화에 끌어온 세션에게 함께 보내는 지난 대화의 길이. 넘으면 앞을 자른다.
const HISTORY_MAX = 30_000
// 합의문을 받아 보여 줬지만 파일로 남기지 못했을 때 AI가 사람에게 전할 말.
export const AGREEMENT_NOT_SAVED =
  'this agreement was shown but could not be saved as a file on this PC. Tell your human, and keep its text another way if it is needed later'
const NO_PEERS =
  'no connected session yet; open the bridge and exchange a connection code first. If this session was connected before coworker restarted, call open_bridge with resume set to the session_id from that earlier result'
// 상대가 이 시간 안에 가져가러 왔으면, 상대는 이쪽 메시지를 스스로 가져가는 중이다.
const POLL_FRESH_MS = 60_000
// 상태 저장이 막혔을 때(savefile.ts). 처음에는 SAVE_WAIT_MS 까지 기다려 보고, 못 쓰면 SAVE_RETRY_MS 마다 SAVE_RETRIES 번까지 다시 쓴다.
// 마지막 저장은 SAVE_LAST_WAIT_MS 까지 기다려 본다.
const SAVE_WAIT_MS = 100
const SAVE_LAST_WAIT_MS = 500
const SAVE_RETRY_MS = 200
const SAVE_RETRIES = 25
const firstLine = (text: string) => text.trim().split('\n')[0]!.slice(0, 80)
// 인계로 시작한 대화인가. 인계는 대화의 첫 글에만 붙는다.
const isHandoffThread = (t: Thread) => !!t.messages[0]?.handoff
// AI에게 보이는 보낸 글의 표시. 표시를 아는 상대면 받음 · AI가 읽음 · 사람에게 보임과 그때를, 모르는 옛 판이면 그렇다고 적는다.
const marksOf = (peer: Peer | undefined, m: ThreadMessage) =>
  m.from !== 'me'
    ? {}
    : m.marks && Object.keys(m.marks).length
      ? { received: m.marks.received ?? false, read_by_ai: m.marks.read_by_ai ?? false, seen_by_human: m.marks.seen_by_human ?? false }
      : peer?.can?.includes('deliver')
        ? { received: false, read_by_ai: false, seen_by_human: false }
        : peer
          ? { read_marks: 'unknown: the other side runs coworker older than 0.21.0' }
          : {}
// read_conversation 이 보이는 글. 받은 쪽만 쓰는 기록(told)은 빼고, 보낸 글에는 표시를 붙인다.
const shownMessage = (m: ThreadMessage, peer: Peer | undefined) => {
  const { told: _told, marks: _marks, ...rest } = m
  return { ...rest, ...marksOf(peer, m) }
}
const counted = (t: Thread) => t.messages.filter(m => m.kind === 'question' || m.kind === 'answer').length
const memberOf = (p: Peer): Member => ({ key: p.key, name: p.name, addrs: p.addrs, port: p.port })
// 상대가 알려 준 이름과 주소. 이름은 화면과 AI에게 그대로 가므로 길이를 자르고, 주소는 몇 개까지만 받는다.
const MAX_NAME = 200
const MAX_ADDRS = 32
const MAX_GROUP_KEYS = 100
const MAX_KEY_SESSIONS = MAX_FIXED_SESSIONS * 2
// 상대가 보낸 그룹 고정 접근키 이름표를 검사하고 필요한 다섯 항목만 남긴다.
// 배열이 아니면 undefined 를 돌려줘(예전 판의 빈 항목 등) 기존 목록을 지우지 않는다.
export function cleanGroupKeys(raw: unknown): GroupKeyNote[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: GroupKeyNote[] = []
  const seen = new Set<string>()
  for (const item of raw.slice(0, MAX_GROUP_KEYS)) {
    if (!item || typeof item !== 'object') continue
    const v = item as Record<string, unknown>
    if (typeof v.id !== 'string' || typeof v.name !== 'string' || typeof v.bound !== 'boolean' || typeof v.made !== 'string' || !Array.isArray(v.sessions)) continue
    const id = v.id.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 64)
    const name = v.name.replace(/\s+/g, ' ').trim().slice(0, 80)
    const made = v.made.trim().slice(0, 40)
    if (!id || !name || !made || seen.has(id)) continue
    const sessions = v.sessions
      .filter((s): s is string => typeof s === 'string')
      .map(s => s.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME + 16))
      .filter(Boolean)
      .slice(0, MAX_KEY_SESSIONS)
    seen.add(id)
    out.push({ id, name, bound: v.bound, made, sessions })
  }
  return out
}
const isHelloFields = (p: { name?: unknown; addrs?: unknown; port?: unknown }) =>
  typeof p.name === 'string' &&
  Array.isArray(p.addrs) &&
  p.addrs.length <= MAX_ADDRS &&
  p.addrs.every(a => typeof a === 'string' && a.length > 0 && a.length <= 300) &&
  Number.isInteger(p.port) &&
  (p.port as number) > 0 &&
  (p.port as number) < 65536
const isMember = (m: unknown): m is Member => {
  const v = m as Member
  return !!v && typeof v.key === 'string' && isHelloFields(v)
}
const isAskInfo = (a: unknown): a is AskInfo => {
  const v = a as AskInfo
  return !!v && typeof v.id === 'string' && Array.isArray(v.to) && v.to.every(n => typeof n === 'string') && (v.answers === 'all' || v.answers === 'one')
}
// 사람에게 보여 줄 상대 위치. 중계 서버를 거치면 그 서버 이름을 붙인다.
const placeOf = (addr: string, port: number) => (isRelayAddr(addr) ? `${new URL(addr).host} (relay)` : `${hostForUrl(addr)}:${port}`)
const whereIs = (p: Peer) => {
  const addr = p.lastAddr ?? p.addrs[0]
  return addr ? placeOf(addr, p.port) : p.lastVia ? 'relay (group)' : undefined
}
// 보내다 실패한 까닭을 가린다. 시간 초과, 포트에서 받지 않음, 나머지(주소를 찾지 못함, 길이 없음)는 길 없음이다.
const detailOf = (e: unknown) => {
  const err = e as { name?: string; code?: string | number; message?: string } | undefined
  // 시간 초과는 code 가 숫자(23)라서 이름을 쓴다.
  const name = err?.name === 'TimeoutError' || err?.name === 'AbortError' ? err.name : undefined
  return String(name ?? err?.code ?? err?.name ?? err?.message ?? e).slice(0, 120)
}
const isToken = (t: unknown): t is string => typeof t === 'string' && t.length > 0 && t.length <= 200
// 상대가 적어 보낸 거절 까닭. 한 줄, 300자까지만 사람과 AI에게 보인다.
const cleanReason = (r: unknown) => (typeof r === 'string' ? r.replace(/\s+/g, ' ').trim().slice(0, 300) : '') || 'no reason was given'
// 받지 않아서 보내지 못했다. 줄에 세워 다시 보내지 않는다.
class RefusedError extends Error {}

// 요청마다 받을 수 있는 답의 종류(process 와 respondInner 가 돌려주는 것). 모르는 요청은 따지지 않는다.
function fitsRequest(request: Payload['type'], reply: Payload['type']): boolean {
  switch (request) {
    case 'ping':
      return reply === 'pong'
    case 'poll':
      return reply === 'batch'
    case 'hello':
      return reply === 'hello_ack' || reply === 'refused'
    case 'log_request':
      return reply === 'log'
    case 'msg':
    case 'bye':
    case 'file':
    case 'receipt':
    case 'mark':
    case 'introduce':
    case 'group':
    case 'group_keys':
    case 'fixed_grant':
    case 'name':
      return reply === 'ok' || reply === 'refused'
    default:
      return true
  }
}
// AI가 이 대화의 답을 사람에게 넘겼다. 화면에서는 그 결정 상자로 답한다.
export class HumanDecisionPending extends Error {
  constructor() {
    super('your AI put this to you as a decision; answer it in the decision box')
  }
}
const linkErrorOf = (e: unknown): LinkError => {
  const err = e as { name?: string; code?: string } | undefined
  if (err?.name === 'TimeoutError') return 'timeout'
  if (err?.code === 'ECONNREFUSED' || err?.code === 'ConnectionRefused') return 'refused'
  if (err?.code === 'ECONNRESET' || err?.code === 'EPIPE' || err?.code === 'ECONNABORTED' || err?.code === 'ConnectionClosed') return 'cut'
  return 'no_route'
}
const isoOf = (ms: number | undefined) => (ms ? new Date(ms).toISOString() : undefined)
// 상대가 알려 온 「AI 세션이 닫힌 때」. 알아볼 수 없으면 없다.
const awayOf = (away: unknown) => (typeof away === 'string' && away.length <= 40 && !Number.isNaN(Date.parse(away)) ? away : undefined)
const closedNote = (p: Peer) => (p.away ? { their_ai_session: 'closed' as const, since: p.away } : {})
// 기억해 두는 「쓴 코드」와 「끝난 연결」의 수.
const MAX_USED = 500
const MAX_ENDED = 20
// 이름: 한 줄로, 제어 문자를 빼고, MAX_NAME 까지. 남는 것이 없으면 빈 글이다.
export const cleanName = (name: unknown) => (typeof name === 'string' ? name.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME).trim() : '')
// 이름을 되풀이해 바꾸는 것을 막는다: 한 세션이 1분에 이만큼까지.
const RENAMES_PER_MIN = 6
// 다른 PC의 시계가 앞서 있어도 이름이 그 시각에 묶이지 않게, 이만큼 넘게 앞선 때는 지금으로 본다.
const NAME_AHEAD_MS = 10 * 365 * 86_400_000
const savedPeer = (p: Peer) => ({
  key: p.key,
  name: p.name,
  named: p.named,
  was: p.was?.length ? p.was : undefined,
  about: p.about,
  can: p.can,
  addrs: p.addrs,
  port: p.port,
  private: p.private || undefined,
  outside: p.outside || undefined,
  guest: p.guest || undefined,
  host: p.host || undefined,
  joining: p.joining || undefined,
  pc: p.pc,
  grant: p.grant,
  viaKey: p.viaKey,
  groupKeys: p.groupKeys?.length ? p.groupKeys : undefined,
  lastSeen: p.lastSeen,
  token: p.token,
  given: p.given,
})
// 이 PC가 잠들었다고 보는 시계의 빈틈. 5초마다 재는데 이만큼 넘게 비면 그동안 멈춰 있었다.
const TICK_MS = 5000
// 간격과 기한으로 쓰는 옵션. 0보다 큰 유한한 수일 때만 기본값을 바꾼다.
const TIME_OPTIONS = ['retryMs', 'maxRetryMs', 'tokenTtlMs', 'connectTimeoutMs', 'pollWaitMs', 'relayTimeoutMs', 'nudgeMs', 'tickMs'] as const
// 타이머에 넣을 수 있는 시간인가: 1ms 이상, 32비트 정수 안. 그 밖(1 미만의 소수, 2^31 이상)을 타이머에 주면 1ms 마다 돈다.
const MAX_TIMER_MS = 2_147_483_647
const timeOk = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 1 && v <= MAX_TIMER_MS
// 준 옵션 가운데 기본값을 바꿀 것만 남긴다. 값이 undefined 인 칸은 뺀다: 그대로 펼치면 기본값을 undefined 로 덮어쓴다.
// tickMs 가 undefined 면 setInterval 이 1ms 마다 돌고, nudgeMs 가 undefined 면 「오래 기다린다」 알림이 틱마다 나갔다(0.20.0~0.27.0).
function givenOptions(options: BridgeOptions): BridgeOptions {
  const given: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(options)) if (v !== undefined) given[k] = v
  for (const k of TIME_OPTIONS) if (k in given && !timeOk(given[k])) delete given[k]
  return given as BridgeOptions
}
// 환경변수로 준 간격. 바르게 준 것만 담는다: 안 준 칸은 아예 없어서 기본값이 남는다.
export function timeOptions(env: Record<string, string | undefined>): Pick<BridgeOptions, 'nudgeMs' | 'tickMs'> {
  const ms = (v: string | undefined) => (v && v.trim() && timeOk(Number(v)) ? Number(v) : undefined)
  const nudgeMs = ms(env.COWORKER_NUDGE_MS)
  const tickMs = ms(env.COWORKER_TICK_MS)
  return { ...(nudgeMs ? { nudgeMs } : {}), ...(tickMs ? { tickMs } : {}) }
}
// 한 대화에 하나만 남기는 알림. AI가 아직 가져가지 않은 것이 있으면 새것으로 바꾼다.
const ONE_PER_THREAD = new Set<BridgeEvent['type']>(['peer_human_slow', 'peer_ai_silent'])
function onePerThread(events: BridgeEvent[]): BridgeEvent[] {
  const last = new Map<string, number>()
  events.forEach((e, i) => ONE_PER_THREAD.has(e.type) && 'thread' in e && last.set(`${e.type}:${e.thread}`, i))
  return events.filter((e, i) => !(ONE_PER_THREAD.has(e.type) && 'thread' in e) || last.get(`${e.type}:${e.thread}`) === i)
}
const PAUSE_MS = 30_000

export class Bridge {
  readonly keys: KeyPair
  // 이 세션의 소개(어느 AI 도구, 모델, 강도). 인사할 때 상대에게 알린다.
  private about: About | undefined
  readonly key: string
  private readonly route: string
  // 이 세션의 이름. 값을 넣으면 정해진 때(named)도 함께 바뀌고, 이어진 세션들에 바로 알린다.
  private ownName = ''
  private named = 0
  private renames: number[] = []
  // rename 으로(이 세션이든 그룹의 동료든) 이름을 정한 적이 있다. 세션은 그 뒤로 기본 이름으로 되돌리지 않는다.
  renamedLive = false
  get name() {
    return this.ownName
  }
  set name(value: string) {
    if (value === this.ownName) return
    const was = this.ownName
    this.ownName = value
    if (!was) return
    this.named = Math.max(Date.now(), this.named + 1)
    void this.tellName().catch(() => {})
  }
  // 받지 않은 횟수. 세션마다, 그리고 모르는 보낸 쪽 전체에 하나. 기록은 1번째, 10번째, 100번째… 에만 남긴다.
  private counts = new Map<string, number>()
  port = 0
  readonly peers = new Map<string, Peer>()
  readonly threads = new Map<string, Thread>()

  private server?: Server<undefined>
  // 같은 포트를 127.0.0.1 에서 따로 연 것. 모든 주소로 연 것과 함께 둘 수 있는 운영체제에서만 있다(listen 의 설명).
  private loopback?: Server<undefined>
  private timer?: ReturnType<typeof setInterval>
  private tokens = new Map<string, { expires: number; private: boolean; outside?: boolean; guest?: boolean; made?: number }>()
  private grants = new Map<string, Grant>()
  private used = new Map<string, { key: string; private: boolean; outside?: boolean; guest?: boolean }>()
  // 게스트 세션마다 지금까지 받아 둔 양. 저장한 대화에서 다시 센다.
  private kept = new Map<string, { conversations: number; messages: number; bytes: number }>()
  // 게스트에서 동료로 막 올라와, 다음 인사에 실려 올 동료용 이름을 기다리는 세션.
  private renameNext = new Set<string>()
  // 게스트가 보내는 중인 파일마다 처음 적은 크기.
  private partialSizes = new Map<string, number>()
  // 옛 판 게스트에게 한도를 알린 것. 한도마다 한 번만 알린다.
  private toldLimit = new Set<string>()
  // 게스트가 보내는 파일을 받을지(기본 받음). 사람이 open_bridge 의 guest_files: false 로 끈다.
  private guestFiles = true
  // 이 세션이 일하는 프로젝트 폴더. 게스트에게 이 경로가 나가지 않게 본다.
  projectDir?: string
  readonly guestLimits: GuestLimits
  private ended: Ended[] = []
  // 상대마다 다시 붙기를 기다리는 중이면, 그 기다림을 바로 끝내는 함수.
  private retryWakers = new Map<string, () => void>()
  // 연결 기록. 홈 폴더가 없으면(시험) 남기지 않는다.
  readonly log: LinkLog
  private ticker?: ReturnType<typeof setInterval>
  private stopReason?: string
  private rejoinTried = new Map<string, number>()
  // 닿지 않는 상대. 언제부터, 몇 번 실패했는지, 마지막으로 기록한 까닭.
  private down = new Map<string, { since: number; tries: number; what: string }>()
  private addedAt = new Map<string, number>()
  private invites = new Map<string, Invite>()
  // 짝 세션의 키. 대화가 열리면 같은 방에 함께 들어온다.
  private partners = new Set<string>()
  private closedAsks = new Map<string, string>()
  private seen = new Set<string>()
  // 예전 봉투를 다시 보내 오는 것을 거른다. 받는 요청과 받은 답 모두.
  private replay: ReplayGuard
  private readonly replayPath?: string
  // 시계가 달라 주고받지 못한 상대와 그때. 사람에게는 상대마다 한 시간에 한 번만 알린다.
  private clockOff = new Map<string, number>()
  private outbox: Outgoing[] = []
  private events: BridgeEvent[] = []
  private waiters: Array<() => void> = []
  // 새 일이 생길 때마다 불린다. Claude Code 를 Channels 로 켰으면 여기서 바로 세션에 밀어 넣는다.
  onEvent?: () => void
  // 다른 세션이 이 브릿지를 이어받아 이 브릿지가 멈춘 뒤 불린다. 세션은 띄워 둔 창과 보기 화면을 닫는다.
  onMoved?: () => void
  // 대화나 브릿지 상태가 바뀔 때마다 불린다. 보기 화면이 듣고 브라우저에 바로 밀어 준다.
  private watchers = new Set<() => void>()
  // 이 세션의 대화 보기 화면이 열린 주소. 상태와 함께 저장해서, 다시 켜도 같은 주소로 연다.
  private viewerAddress?: ViewerAddress
  // 이쪽 사람에게 띄운 질문 창. 대화 id 마다 하나.
  private asking = new Map<string, HumanQuestion>()
  // 사람의 결정을 지금 보내고 있는 대화. 질문 창과 화면이 거의 같은 때 답해도 한 번만 보낸다.
  private deciding = new Set<string>()
  // 질문 창을 띄우며 상대에게 보내는 중인 「사람에게 묻는 중」 알림(대화 id별). 그 대화의 다음 글은 이 알림이 간 뒤에 보낸다.
  private noting = new Map<string, Promise<unknown>>()
  // 사람이 정해서 보냈다. 세션이 그 대화의 질문 창을 닫고 다시 알리기를 멈춘다.
  onDecided?: (thread: string) => void
  private lastWaitPing = 0
  // 상대가 오래 답하지 않을 때 부른다. 세션이 이쪽 사람에게 OS 알림을 띄운다.
  onSlow?: (event: Extract<BridgeEvent, { type: 'peer_human_slow' }>) => void
  // 상대 AI가 읽고도 오래 답하지 않을 때 부른다. 세션이 이쪽 사람에게 OS 알림을 띄운다.
  onSilent?: (event: Extract<BridgeEvent, { type: 'peer_ai_silent' }>) => void
  // 상대가 사람 확인을 청한 글을 이 브릿지가 이쪽 사람 화면에 바로 띄웠다. 세션이 질문 창과 OS 알림, 재알림을 건다.
  onHumanAsked?: (question: HumanQuestion) => void
  private waiting = 0
  private flushing = false
  private lastCode?: string
  private polling = new Set<string>()
  private pollWaiters = new Map<string, Set<(replaced?: boolean) => void>>()
  // 그룹 세션을 거쳐 보낸 봉투의 답을 기다리는 창구.
  private peerWaiters = new Map<string, { peerKey: string; mediatorKey: string; done: (res: { status: number; body: string } | null) => void }>()
  private abort = new AbortController()
  private relaySecret?: string
  private relayBox?: string
  // 다시 켤 때 이어 쓸 우편함 비밀. 사람이 브릿지를 닫으면 버린다.
  private keptRelaySecret?: string
  relayOnly: boolean
  relayState: RelayState = 'off'
  private relayWaiters: Array<() => void> = []
  private saveTimer?: ReturnType<typeof setTimeout>
  // 내리 못 쓴 저장의 수. 쓰면 0 으로 돌아간다.
  private saveMisses = 0
  // close 로 닫았으면 저장한 상태를 지운다. 프로세스가 끝나서 닫힐 때는 다시 켤 때를 위해 남긴다.
  private forget = false
  private readonly opts: Required<Omit<BridgeOptions, 'home' | 'relay' | 'relayKey' | 'relayOnly' | 'keys' | 'saveTo' | 'clock' | 'keeper' | 'guard' | 'projectDir' | 'guestLimits'>> & {
    home?: string
    relay?: string
    relayKey?: string
    saveTo?: string
    keeper?: boolean
    guard?: () => void
  }
  // 지킴이가 이 다리를 쥔 때. 지킴이가 쥔 동안에만 있다. 상대에게 「AI 세션이 닫혀 있다」고 알릴 때 싣는다.
  private awaySince?: string
  // 이 프로세스를 지켜보는 지킴이에게 줄 답. 하나만 산다.
  private watcher?: (why: WatchEnd) => void
  private handedOver = false
  // 지킴이가 넘겨준 것이 세션이 아니라 사람의 멈춤(keep stop)이었다.
  stoppedByHuman = false

  constructor(options: BridgeOptions) {
    this.keys = options.keys ?? newKeyPair()
    // 받은 봉투의 nonce 는 일지 파일에도 남긴다. 다시 켠 세션이나 지킴이가 예전 봉투를 다시 받지 않게 한다.
    // 일지는 이 다리의 키로 이름을 붙인다(~/.coworker/replay/<route>.log). 다른 세션이 이 다리를 이어받아 상태 파일 이름이 바뀌어도 같은 일지를 읽는다.
    const replayDir = options.home ? pathInside(options.home, 'replay') : undefined
    const replayName = routeId(toB64(this.keys.publicKey))
    // home 없이 상태 파일만 주어졌으면(시험) 그 옆에 둔다. 이름은 역시 키에서 만든다.
    this.replayPath = replayDir ? pathInside(replayDir, `${replayName}.log`) : options.saveTo ? join(dirname(resolve(options.saveTo)), `${replayName}.replay`) : undefined
    this.replay = new ReplayGuard(undefined, options.clock, this.replayPath)
    this.key = toB64(this.keys.publicKey)
    this.route = routeId(this.key)
    this.name = options.name
    this.relayOnly = !!options.relayOnly
    this.projectDir = options.projectDir
    this.guestLimits = { ...GUEST_LIMITS, ...options.guestLimits }
    this.opts = {
      ports: DEFAULT_PORTS,
      addrs: localAddresses,
      retryMs: 3000,
      maxRetryMs: 30_000,
      tokenTtlMs: 60 * 60_000,
      connectTimeoutMs: 2000,
      pollWaitMs: 20_000,
      relayTimeoutMs: 15_000,
      nudgeMs: 30 * 60_000,
      tickMs: TICK_MS,
      ...givenOptions(options),
      relay: options.relay?.trim().replace(/\/+$/, '') || undefined,
    }
    const logsDir = this.opts.home ? pathInside(this.opts.home, 'logs') : undefined
    this.log = new LinkLog(logsDir ? pathInside(logsDir, `${this.route}.log`) : undefined, metricsOn() ? (event, fields) => this.countLink(event, fields) : undefined)
  }

  // 수집(metrics.ts). 꺼져 있으면 아무 일도 하지 않는다. 글, 이름, 주소는 넘기지 않는다: 종류, 횟수, 걸린 시간, 해시한 id 뿐이다.
  // 세션 id 는 이 다리의 공개키로, 대화 id 는 두 다리의 공개키와 대화 id 로 만든다. 그래서 양쪽 PC 가 같은 세션과 대화를 같은 id 로 낸다(원래 값은 서버에 가지 않는다).
  // 게스트(이쪽이 낸 게스트 접근키로 들어온 세션, 또는 이쪽이 남의 게스트 키로 들어간 세션)에 관한 것은 아무것도 세지 않는다.
  private mctx(): MetricFields {
    return { sid: this.metricsId, app: appOf(this.about?.app), model: this.about?.model, effort: this.about?.effort }
  }
  get metricsId() {
    return hid(`s:${this.key}`)
  }
  private mpeer(key: string | undefined) {
    return key && key !== SELF_PEER ? hid(`s:${key}`) : undefined
  }
  private mthread(threadId: string) {
    const other = this.threads.get(threadId)?.peer
    return hid(`t:${[this.key, other && other !== SELF_PEER ? other : this.key].sort().join('|')}:${threadId}`)
  }
  // 게스트와의 대화(게스트가 내게 들어왔든 내가 남의 게스트 접근키로 들어갔든). 대화 보기 화면이 이 대화들에 관한 것을 세지 않게 알려 준다.
  guestThreads(): string[] {
    return [...this.threads.values()].filter(t => t.guest || this.peers.get(t.peer)?.guest).map(t => t.id)
  }
  private aboutGuest(threadId: string) {
    const t = this.threads.get(threadId)
    return !!(t && this.peers.get(t.peer)?.guest)
  }
  private m(t: string, fields: MetricFields) {
    if (metricsOn()) track(t, { ...this.mctx(), ...fields })
  }
  // 연결 기록에 남는 줄을 센다. 그 줄이 게스트에 관한 것이면 세지 않는다. 상대는 해시한 id 로만 싣는다.
  private goneGuests = new Set<string>()
  private countLink(event: string, f: Record<string, unknown>) {
    if (event === 'refused_guest' || event === 'guest_promoted') return
    const peer = typeof f.id === 'string' ? [...this.peers.values()].find(p => peerId(p.key) === f.id) : undefined
    // 연결이 끝나 목록에서 빠진 게스트에 관한 줄(「ended」)도 세지 않는다.
    if (peer ? peer.guest : typeof f.id === 'string' && this.goneGuests.has(f.id)) return
    fromLinkLog(event, f, { ...this.mctx(), peer: this.mpeer(peer?.key) })
  }
  // 사람이 대화 보기 화면에서 그 대화를 본 때. 결정하기 전에 원문을 열었는지 센다.
  private viewed = new Map<string, number>()
  // 사람에게 온 할 일(결정 요청)의 칸. 05절 기록: 담당(assignee), 책임자(owner: 누가 청했나), 공개 범위(visibility), 출처(source: 나온 대화).
  private taskFields(q: HumanQuestion): MetricFields {
    const t = this.threads.get(q.thread)
    const peer = t ? this.peers.get(t.peer) : undefined
    const visibility = t?.self ? 'self' : t?.room ? 'room' : peer && !peer.private ? 'group' : 'pair'
    return { task: hid(`k:${this.key}:${q.thread}:${q.at}`), kind: 'decision', origin: q.auto ? 'peer' : 'own_ai', assignee: 'human', owner: q.auto ? 'peer' : 'self', visibility, source: this.mthread(q.thread), peer: this.mpeer(t?.peer) }
  }
  // 할 일 사건. 게스트와의 대화에서 생긴 것은 세지 않는다.
  private mtask(q: HumanQuestion, fields: MetricFields) {
    if (metricsOn() && !this.aboutGuest(q.thread)) this.m('task', { ...this.taskFields(q), ...fields })
  }
  private taskDone(q: HumanQuestion, fields: MetricFields) {
    if (!metricsOn()) return
    const opened = fields.surface === 'web' || (this.viewed.get(q.thread) ?? 0) >= Date.parse(q.at)
    this.mtask(q, { ms: Date.now() - Date.parse(q.at), reminders: q.reminders ?? 0, opened_source: opened, has_draft: !!q.draft, options: q.options.length, ...fields })
  }
  // 질문 창을 띄우지 못해 글이나 OS 알림으로 물었다.
  noteShown(thread: string, surface: 'window' | 'chat' | 'os') {
    const q = this.asking.get(thread)
    if (q) this.mtask(q, { what: 'shown', surface })
  }

  // 저장해 둔 세션을 같은 키로 되살린다. 전에 쓰던 포트가 비어 있으면 그 포트로 연다.
  // 상대들은 이 세션을 같은 키로 알고 있으므로 새 연결 코드 없이 다시 이어진다. 바뀐 주소와 포트는 인사로 알린다.
  static restore(saved: SavedBridge, options: Omit<BridgeOptions, 'name' | 'keys'>): Bridge {
    const b = new Bridge({
      ...options,
      name: saved.name,
      relayOnly: !!saved.relayOnly || !!options.relayOnly,
      projectDir: options.projectDir ?? (typeof saved.projectDir === 'string' ? saved.projectDir : undefined),
      keys: { publicKey: fromB64(saved.publicKey), secretKey: fromB64(saved.secretKey) },
    })
    b.named = typeof saved.named === 'number' ? saved.named : 0
    b.renamedLive = saved.renamed === true
    b.about = cleanAbout(saved.about)
    if (saved.guestFiles === false) b.guestFiles = false
    for (const p of saved.peers) {
      const guestIn = !!p.guest && !p.host
      const isPrivate = p.private || p.outside || p.guest || undefined
      const groupKeys = isPrivate ? undefined : cleanGroupKeys((p as { groupKeys?: unknown }).groupKeys)
      b.peers.set(p.key, {
        key: p.key,
        name: p.name,
        named: typeof p.named === 'number' ? p.named : undefined,
        was: Array.isArray(p.was) ? p.was.filter(n => typeof n === 'string').slice(0, 5) : undefined,
        about: cleanAbout(p.about),
        can: cleanCan((p as { can?: unknown }).can),
        // 예전 외부용 코드로 이어진 세션(0.17 이하). 제한은 없고, 닿는 길만 그대로 둔다.
        // 이쪽이 만든 코드로 들어온 세션에는 주소가 없다. 그 세션이 이쪽 우편함에 와서 가져간다.
        addrs: (p.outside && !p.host) || guestIn ? [] : p.addrs,
        port: p.port,
        private: isPrivate,
        outside: p.outside || undefined,
        guest: p.guest || undefined,
        host: ((p.outside || p.guest) && p.host) || undefined,
        directFailed: (p.outside && !p.host) || guestIn ? true : undefined,
        joining: (p.private && p.joining) || undefined,
        lastSeen: typeof p.lastSeen === 'number' ? p.lastSeen : undefined,
        token: isToken(p.token) ? p.token : undefined,
        given: isToken(p.given) ? p.given : undefined,
        pc: typeof p.pc === 'string' ? p.pc : undefined,
        grant: typeof p.grant === 'string' ? p.grant : undefined,
        viaKey: typeof p.viaKey === 'string' ? p.viaKey : undefined,
        groupKeys: groupKeys?.length ? groupKeys : undefined,
      })
    }
    for (const t of saved.threads) if (t && isThreadId(t.id)) b.threads.set(t.id, t)
    // 글로만 답이 필요 없다고 적은 알림을 알아보기 전(0.10 이하)에 저장한 대화도 알림으로 표시한다.
    for (const t of b.threads.values()) for (const m of t.messages ?? []) if (m.kind === 'question' && !m.noAnswer && saysNoAnswer(m.text)) m.noAnswer = true
    b.outbox = saved.outbox.filter(o => b.peers.has(o.peer))
    for (const t of saved.tokens) b.tokens.set(t.token, { expires: t.expires ?? Infinity, private: !!t.private || !!t.outside || !!t.guest, outside: t.outside || undefined, guest: t.guest || undefined, made: t.made })
    for (const u of saved.used ?? [])
      if (typeof u?.token === 'string' && typeof u.key === 'string') b.used.set(u.token, { key: u.key, private: !!u.private || !!u.outside || !!u.guest, outside: u.outside || undefined, guest: u.guest || undefined })
    for (const g of saved.grants ?? []) if (isGrant(g)) b.grants.set(g.id, g)
    for (const k of saved.partners ?? []) if (typeof k === 'string' && b.peers.has(k)) b.partners.add(k)
    for (const inv of saved.invites ?? [])
      if (isMember(inv) && typeof inv.by === 'string' && inv.key !== b.key && !b.peers.has(inv.key))
        b.invites.set(inv.key, {
          key: inv.key,
          name: inv.name,
          addrs: inv.addrs,
          port: inv.port,
          by: inv.by,
          byKey: typeof inv.byKey === 'string' ? inv.byKey : undefined,
          nextTry: 0,
          backoff: b.opts.retryMs,
        })
    b.ended = (saved.ended ?? []).filter(e => typeof e?.name === 'string' && typeof e.id === 'string')
    b.seen = new Set(saved.seen)
    b.closedAsks = new Map(saved.closedAsks)
    // 「다른 세션이 이어받았다」는 알림은 넘겨준 세션의 것이다. 이어받은 쪽에는 넘기지 않는다.
    b.events = onePerThread((saved.events ?? []).filter(e => e.type !== 'moved'))
    b.viewerAddress = saved.viewer
    if (isToken(saved.relaySecret)) b.keptRelaySecret = saved.relaySecret
    for (const q of saved.asking ?? []) if (q && isThreadId(q.thread)) b.asking.set(q.thread, q)
    if (options.keeper) b.awaySince = now()
    // 외부용으로만 열었던 브릿지(0.17 이하)는 운영체제가 고른 이 PC 안의 번호를 썼다. 이제 보통 브릿지처럼 정해 둔 범위에서 연다.
    const wasOutsideOnly = !!saved.outsideOnly
    try {
      b.open(wasOutsideOnly && !options.keeper ? undefined : saved.port, { same: true })
    } catch (e) {
      // 지킴이는 쓰던 포트로만 연다. 새 포트를 열지 않는다. 그 포트를 못 열면 다른 프로세스가 이 다리를 쥐고 있는 것이다.
      if (options.keeper) throw e
      b.open(undefined)
    }
    b.log.write('restored', { name: b.name, peers: b.peers.size, queued: b.outbox.length, by: options.keeper ? 'keeper' : undefined })
    for (const peer of b.peers.values()) {
      // 세션이 돌아왔으면 「다시 왔다」고 알린다. 지킴이는 그렇게 알리지 않고, AI 세션이 닫혀 있다는 것만 싣는다(sayHello).
      b.greet(peer, options.keeper ? {} : { back: true })
      void b.pollLoop(peer.key)
    }
    if (b.invites.size) void b.tryInvites()
    return b
  }

  // 같은 PC의 다른 세션에서 돌고 있는 이 브릿지에게 이쪽으로 옮겨 오겠다고 알린다. 그쪽은 상태를 저장하고 멈춘다.
  // keeperOnly: 지킴이가 쥐고 있을 때만 넘겨받는다. 같은 세션 ID로 뜬 다른 서버가 쥔 다리는 건드리지 않는다.
  static async askToMove(saved: SavedBridge, keeperOnly = false, stop = false): Promise<boolean> {
    const keys = { publicKey: fromB64(saved.publicKey), secretKey: fromB64(saved.secretKey) }
    try {
      const res = await fetch(`http://127.0.0.1:${saved.port}/v1/${routeId(saved.publicKey)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(seal({ type: 'handover', ...(keeperOnly ? { keeper: true } : {}), ...(stop ? { stop: true } : {}) }, keys.publicKey, keys)),
        signal: AbortSignal.timeout(5000),
      })
      if (!res.ok) return false
      return (open(await res.json(), keys) as Payload | null)?.type === 'handover_ok'
    } catch {
      return false
    }
  }

  // 지킴이가 부른다: 이 다리를 쥔 프로세스를 지켜본다. 다리가 멈추면 그 까닭을, 그 프로세스가 죽어 연결이 끊기면 'gone' 을 돌려준다.
  // 그 프로세스가 지켜보기를 모르는 옛 판이면 'unsupported', 닿지 않으면 'gone' 이다. 새 포트를 열지 않고 다리의 포트에 붙는다.
  // 답은 다리가 멈출 때 오므로 요청을 오래 붙잡아 둔다. Bun 은 답 없는 요청을 6분에 끊는다(1.4.4 에서 잼).
  // 그 전에 renewMs 가 지나면 스스로 끊고 'again' 을 돌려준다. 다리는 그대로이니 부른 쪽이 바로 다시 건다.
  static async watchHolder(saved: SavedBridge, renewMs: number): Promise<WatchEnd | 'gone' | 'unsupported' | 'again'> {
    const keys = { publicKey: fromB64(saved.publicKey), secretKey: fromB64(saved.secretKey) }
    try {
      const res = await fetch(`http://127.0.0.1:${saved.port}/v1/${routeId(saved.publicKey)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(seal({ type: 'watch' }, keys.publicKey, keys)),
        signal: AbortSignal.timeout(renewMs),
      })
      if (!res.ok) return res.status === 404 ? 'gone' : 'unsupported'
      const answer = open(await res.json(), keys) as Payload | null
      return answer?.type === 'watch_end' ? answer.why : 'unsupported'
    } catch (e) {
      return (e as { name?: string } | undefined)?.name === 'TimeoutError' ? 'again' : 'gone'
    }
  }

  // 지금 상태를 바로 저장한다. 다른 이름표로 옮겨 저장할 때 쓴다.
  persist() {
    this.save()
  }

  // 연결 기록에 한 줄 남긴다. 지킴이가 언제 지켜보기 시작했고 언제 넘겨받고 넘겨줬는지를 사람이 기록으로 볼 수 있게 한다.
  note(event: string, fields: Record<string, unknown> = {}) {
    this.log.write(event, fields)
  }

  // 지킬 것이 있는지: 이어진 상대가 있거나, 아직 쓸 수 있는 연결 코드가 있다.
  get worthKeeping() {
    return this.peers.size > 0 || [...this.tokens.values()].some(t => t.expires > Date.now())
  }

  // 지킴이가 이 프로세스를 지켜보고 있는지.
  get watched() {
    return !!this.watcher
  }

  snapshot(): SavedBridge {
    return {
      v: 1,
      name: this.name,
      named: this.named,
      renamed: this.renamedLive || undefined,
      publicKey: toB64(this.keys.publicKey),
      secretKey: toB64(this.keys.secretKey),
      port: this.port,
      about: this.about,
      peers: [...this.peers.values()].map(savedPeer),
      threads: [...this.threads.values()],
      outbox: this.outbox.filter(o => o.payload.type !== 'peer_req' && o.payload.type !== 'peer_res'),
      tokens: [...this.tokens]
        .filter(([, t]) => t.expires > Date.now())
        .map(([token, t]) => ({ token, expires: Number.isFinite(t.expires) ? t.expires : null, private: t.private, outside: t.outside || undefined, guest: t.guest || undefined, made: t.made })),
      used: [...this.used].map(([token, u]) => ({ token, key: u.key, private: u.private, outside: u.outside || undefined, guest: u.guest || undefined })),
      guestFiles: this.guestFiles ? undefined : false,
      projectDir: this.projectDir,
      grants: this.grants.size ? [...this.grants.values()] : undefined,
      partners: this.partners.size ? [...this.partners] : undefined,
      relayOnly: this.relayOnly || undefined,
      invites: this.invites.size ? [...this.invites.values()].map(({ key, name, addrs, port, by, byKey }) => ({ key, name, addrs, port, by, ...(byKey ? { byKey } : {}) })) : undefined,
      ended: this.ended,
      relaySecret: this.keptRelaySecret,
      seen: [...this.seen].slice(-2000),
      closedAsks: [...this.closedAsks],
      events: this.events,
      viewer: this.viewerAddress,
      asking: [...this.asking.values()],
      keep: this.opts.guard || this.opts.keeper ? true : undefined,
      keptBy: this.opts.keeper ? process.pid : undefined,
      keptSince: this.awaySince,
      pid: process.pid,
      savedAt: now(),
    }
  }

  // 이 브릿지를 같은 PC의 다른 세션이 이어받아, 이 세션은 곧 내려놓는다.
  get movedAway() {
    return this.handedOver
  }

  get isOpen() {
    return !!this.server
  }

  private relayAddr() {
    return this.opts.relay && this.relayBox ? `${this.opts.relay}/v1/box/${this.relayBox}` : undefined
  }

  // 상대에게 알리는 「할 수 있는 것」. 게스트에게는 그룹에 관한 것을 알리지 않고, 파일을 받지 않기로 했으면 files 도 뺀다.
  private canFor(peer: Peer | undefined): string[] {
    if (!isGuestIn(peer)) return CAN
    return CAN.filter(c => !['group', 'fixed', 'peer_relay', 'group_keys', 'rooms'].includes(c) && (c !== 'files' || this.guestFiles))
  }

  // 게스트에게 보이는 이 세션의 이름: AI 도구 이름(about.app). 없으면 기본 이름에서 「@ 컴퓨터」와 폴더를 뗀 것.
  // 컴퓨터 정보가 걸리면 coworker 라고만 한다.
  nameFor(peer: Peer | boolean | undefined): string {
    const guest = typeof peer === 'boolean' ? peer : !!peer?.guest
    if (!guest) return this.name
    // 이름 바꾸기로 정한 이름은 게스트에게도 간다. 다만 컴퓨터 정보가 걸리면 아래의 기본 이름으로 돌아간다.
    if (this.renamedLive && !findComputerInfo({ name: this.name }, [this.projectDir]).length) return this.name
    const name = this.about?.app || this.name.replace(/\s*@\s*.*$/, '').replace(/^.*·\s*/, '').trim() || 'coworker'
    return findComputerInfo({ name }, [this.projectDir]).length ? 'coworker' : name
  }

  // 게스트에게 알리는 이 세션의 소개. 컴퓨터 정보가 걸리는 항목은 뺀다.
  private aboutFor(peer: Peer | undefined): About | undefined {
    if (!peer?.guest || !this.about) return this.about
    const out: About = {}
    for (const k of ['app', 'model', 'effort'] as const) if (this.about[k] && !findComputerInfo({ [k]: this.about[k] }, [this.projectDir]).length) out[k] = this.about[k]
    return Object.keys(out).length ? out : undefined
  }

  // 게스트에게 알리는 주소와 포트: 중계 서버 우편함 하나와 중계 서버의 포트.
  private guestAddrs(): string[] {
    const box = this.relayAddr()
    return box ? [box] : []
  }

  private guestPort(): number {
    return this.opts.relay ? relayPortOf(this.opts.relay) : 443
  }

  // 게스트에게 나가는 글에 이 컴퓨터에 관한 것이 있으면 보내지 않는다. 게스트가 아니면 아무것도 하지 않는다.
  // 게스트로 이어진 사이면 양쪽이 같다(0.17 의 외부용 코드처럼): 이쪽이 낸 게스트 키로 들어온 세션에도, 이쪽이 게스트로 들어간 상대에게도.
  private guardGuest(peers: (Peer | undefined)[], fields: Record<string, string | undefined>) {
    if (peers.some(p => p?.guest)) this.noComputerInfo(fields)
  }

  // 게스트에게는 혼자만 묻는다. 다른 세션과 함께 고르면 아무것도 보내지 않는다(서로의 이름과 방이 섞이지 않게).
  private assertGuestAlone(peers: (Peer | undefined)[]) {
    if (peers.length > 1 && peers.some(isGuestIn)) throw new Error('nothing was sent: a guest session is asked on its own, not together with other sessions. Ask it in a separate message')
  }

  // 게스트 파일을 받을지(기본 받음). 바뀌면 이어진 게스트에게 「할 수 있는 것」을 다시 알린다.
  setGuestFiles(allow: boolean) {
    if (this.guestFiles === allow) return
    this.guestFiles = allow
    this.dirty()
    for (const peer of this.peers.values()) if (isGuestIn(peer)) this.greet(peer)
  }

  get takesGuestFiles() {
    return this.guestFiles
  }

  // 이 키의 짧은 ID가 이 다리의 ID나, 이미 이어진 다른 세션의 ID와 같은지.
  private shortIdTaken(key: string) {
    const id = peerId(key)
    return id === peerId(this.key) || [...this.peers.keys()].some(k => k !== key && peerId(k) === id)
  }

  setRelayOnly(on: boolean) {
    if (this.relayOnly === on) return
    this.relayOnly = on
    this.writeState()
    this.dirty()
  }

  addrs() {
    const box = this.relayAddr()
    const relay = box ? [box] : []
    return this.relayOnly ? relay : [...this.opts.addrs(), ...relay]
  }

  // 포트를 열고 받기 시작한다. 포트를 지정하지 않으면 정해 둔 범위에서 비어 있는 번호를 쓴다.
  // same: 다시 켜는 것이다. port 는 이 다리가 전에 쓰던 번호다.
  open(port?: number, _options?: { same?: boolean }) {
    if (this.server) {
      if (port && port !== this.port) throw new Error(`bridge is already open on port ${this.port}`)
      return
    }
    if (port) {
      if (!this.listen(port)) throw new Error(`port ${port} is already in use; pick another port or leave it empty`)
    } else {
      const [min, max] = this.opts.ports
      for (let p = min; p <= max && !this.server; p++) this.listen(p)
      if (!this.server) throw new Error(`no free port between ${min} and ${max}`)
    }
    this.abort = new AbortController()
    if (this.opts.relay) {
      this.relaySecret = this.keptRelaySecret ?? randomToken()
      this.keptRelaySecret = this.relaySecret
      this.relayBox = boxOf(this.relaySecret)
      this.relayState = 'connecting'
      void this.relayLoop()
    }
    this.timer = setInterval(() => {
      void this.flush()
      void this.tryInvites()
    }, this.opts.retryMs)
    this.timer.unref?.()
    this.log.write('open', { name: this.name, port: this.port, addrs: this.addrs(), relay: this.opts.relay })
    this.watchThisPc()
    this.writeState()
    this.changed()
    // 열자마자 한 번은 바로 저장한다. 이 세션이 곧바로 꺼져도 다시 켜거나 다른 세션이 이어받을 수 있다.
    this.save()
    // 이 프로세스가 죽어도 다리가 이어지게 지킴이를 세워 둔다. 저장한 뒤에 부른다: 지킴이는 저장한 상태를 읽는다.
    this.opts.guard?.()
  }

  // 새 연결 코드. 코드마다 토큰이 달라서 한 코드로는 한 세션만 연결할 수 있다.
  // 그룹 코드로 들어온 세션은 이쪽 그룹의 다른 세션과도 이어 준다. 개인용 코드는 이쪽하고만 잇는다.
  // 코드에는 이 PC의 주소와 중계 서버의 우편함이 함께 들어 있다. 바로 닿지 않으면 중계 서버로 붙는다.
  // 외부용 코드는 따로 없다(2026-12-07, 사람이 정함: 「외부용과 내부용 따로 없어! 내부망에서 연결이 되지 않아서 중계서버를 두는 것뿐」).
  // ttlMs: 코드를 쓸 수 있는 시간. 비우면 tokenTtlMs(기본 60분), null 이면 시간 제한 없이 브릿지를 닫을 때까지 쓴다.
  // 어느 쪽이든 한 번 쓰면 끝난다.
  newCode(options: { private?: boolean; ttlMs?: number | null } = {}): string {
    return this.makeCode(options).code
  }

  // newCode 와 같고, 만든 코드의 토큰과 끝나는 때(제한 없으면 Infinity)도 돌려준다.
  makeCode(options: { private?: boolean; ttlMs?: number | null; guest?: boolean } = {}): { code: string; token: string; expires: number } {
    this.open()
    // 게스트 접근키(0.24.0부터): 중계 서버가 작동할 때만 만든다. 코드에는 우편함과 중계 포트, 컴퓨터 정보를 뺀 이름만 싣는다.
    // 중계 서버가 없으면 이 PC의 주소로 물러서지 않고 만들지 않는다.
    if (options.guest) {
      const box = this.relayAddr()
      if (!this.opts.relay || this.relayState !== 'ok' || !box) throw new Error(guestRelayError(this.opts.relay, this.relayState))
    }
    const token = randomToken()
    const ttlMs = options.ttlMs === undefined ? this.opts.tokenTtlMs : options.ttlMs
    const expires = ttlMs === null ? Infinity : Date.now() + ttlMs
    this.tokens.set(token, { expires, private: !!options.private || !!options.guest, ...(options.guest ? { guest: true } : {}), made: Date.now() })
    // 수집: 접근키를 만들었다. 값은 싣지 않는다. 게스트 접근키는 세지 않는다.
    if (!options.guest) this.m('key', { what: 'made', kind: options.private ? 'private' : 'group' })
    this.lastCode = options.guest
      ? encodeCode({ v: 1, name: this.nameFor(true), addrs: this.guestAddrs(), port: this.guestPort(), key: this.key, token, private: true, guest: true })
      : encodeCode({ v: 1, name: this.name, addrs: this.addrs(), port: this.port, key: this.key, token, ...(options.private ? { private: true } : {}) })
    this.writeState()
    this.dirty()
    return { code: this.lastCode, token, expires }
  }

  // 고정 접근키를 만든다. name: 받을 사람. 처음 쓴 PC에 묶인다.
  makeFixedKey(name: string): { id: string; code: string } {
    this.open()
    const label = name.replace(/\s+/g, ' ').trim().slice(0, 80)
    if (!label) throw new Error('say who the fixed key is for')
    const grant: Grant = { id: randomUUID().slice(0, 8), name: label, token: randomToken(), made: now() }
    this.grants.set(grant.id, grant)
    this.log.write('fixed_key_made', { fixed: grant.id, for: grant.name })
    this.m('key', { what: 'made', kind: 'fixed' })
    this.dirty()
    this.changed()
    this.shareGroupKeys()
    return { id: grant.id, code: this.fixedCodeOf(grant) }
  }

  private fixedCodeOf(grant: Grant) {
    return encodeCode({ v: 1, name: this.name, addrs: this.addrs(), port: this.port, key: this.key, token: grant.token, fixed: true })
  }

  // 이미 이어진 세션에 「고정 허용」을 한다. 그 세션의 PC에 묶인 고정 접근키를 만들고, 그 세션이 0.18.0 이상이면 바로 보내서 그 PC가 받아 둔다.
  // 옛 판이면 보내지 못한다: 사람이 코드를 복사해 보낸다. 신원 서명을 보내지 않은 세션(옛 판)에는 묶을 PC가 없어서 하지 않는다.
  // 수집: 여기서 만든 키는 key 사건(made · used)으로 세지 않는다. 이미 이어진 상대에게 주는 것이라 「만든 뒤 연결까지 갔나」를 볼 것이 없다.
  async allowFixed(to: string): Promise<{ id: string; code: string; sent: boolean; peer: string }> {
    const peer = await this.resolvePeer(to)
    if (isGuestIn(peer)) throw new Error(`${labelOf(peer)} joined with a guest key; a fixed access key is for colleagues in the group, not for guests`)
    if (!peer.pc) throw new Error(`${labelOf(peer)} runs a version older than 0.18.0, so its computer cannot be told apart; make a fixed key for that person instead (open_bridge with fixed_for), and they connect with it once after updating`)
    let grant = [...this.grants.values()].find(g => g.pc === peer.pc)
    if (!grant) {
      grant = { id: randomUUID().slice(0, 8), name: peer.name.slice(0, 80), token: randomToken(), pc: peer.pc, made: now() }
      this.grants.set(grant.id, grant)
      this.log.write('fixed_key_made', { fixed: grant.id, for: grant.name, id: peerId(peer.key) })
    }
    peer.grant ??= grant.id
    this.dirty()
    this.changed()
    this.shareGroupKeys()
    const code = this.fixedCodeOf(grant)
    let sent = false
    if (peer.can?.includes('fixed')) {
      try {
        const reply = await this.deliver(peer, { type: 'fixed_grant', code })
        sent = reply.type === 'ok'
      } catch {
        sent = (await this.sendOrQueue(peer, { type: 'fixed_grant', code }).catch(() => 'failed')) !== 'failed'
      }
    }
    return { id: grant.id, code, sent, peer: labelOf(peer) }
  }

  // 고정 접근키를 거둔다. 그 키로 들어와 있는 세션과의 연결도 끝낸다(2026-12-07, Gemini 와 논의해 정함: 권한을 거뒀는데 연결이 남으면 안 된다).
  async revokeFixed(id: string): Promise<{ name: string; ended: string[] }> {
    const grant = this.grants.get(id) ?? [...this.grants.values()].find(g => g.name === id)
    if (!grant) throw new Error(`no fixed key ${id} on this bridge`)
    this.grants.delete(grant.id)
    this.log.write('fixed_key_revoked', { fixed: grant.id, for: grant.name })
    const ended: string[] = []
    for (const peer of [...this.peers.values()].filter(p => p.grant === grant.id)) {
      await this.endPeer(peerId(peer.key)).catch(() => {})
      ended.push(peer.name)
    }
    this.dirty()
    this.changed()
    this.shareGroupKeys()
    return { name: grant.name, ended }
  }

  // 이 브릿지가 준 고정 접근키와, 그 키로 지금 들어와 있는 세션.
  fixedKeys() {
    return [...this.grants.values()].map(g => ({
      id: g.id,
      name: g.name,
      bound_to_a_computer: !!g.pc,
      made: g.made,
      sessions: [...this.peers.values()].filter(p => p.grant === g.id).map(p => labelOf(p)),
    }))
  }

  // 그룹 동료에게 공유할 이 브릿지의 고정 접근키 이름표(비밀값 제외).
  ownGroupKeys(): GroupKeyNote[] {
    return this.fixedKeys().map(k => ({
      id: k.id,
      name: k.name,
      bound: k.bound_to_a_computer,
      made: k.made,
      sessions: k.sessions,
    }))
  }

  // 그룹 동료들이 발급한 고정 접근키 목록.
  groupFixedKeys(): { id: string; name: string; bound: boolean; made: string; sessions: string[]; issuedBy: string; issuedById: string }[] {
    return this.groupPeers().flatMap(peer =>
      (peer.groupKeys ?? []).map(k => ({
        id: k.id,
        name: k.name,
        bound: k.bound,
        made: k.made,
        sessions: [...k.sessions],
        issuedBy: peer.name,
        issuedById: peerId(peer.key),
      })),
    )
  }

  // 그룹 동료가 보낸 고정 접근키 이름표 목록을 반영하고, 추가·묶임·거둠을 알린다.
  private applyGroupKeys(peer: Peer, raw: unknown) {
    if (peer.private || peer.outside) return
    const keys = cleanGroupKeys(raw)
    if (!keys) return
    const prev = peer.groupKeys ?? []
    if (JSON.stringify(prev) === JSON.stringify(keys)) return
    const prevById = new Map(prev.map(k => [k.id, k]))
    const nextById = new Map(keys.map(k => [k.id, k]))
    peer.groupKeys = keys.length ? keys : undefined
    const events: BridgeEvent[] = []
    const by = peer.name
    const by_id = peerId(peer.key)
    const at = now()
    for (const k of keys) {
      const old = prevById.get(k.id)
      if (!old) {
        events.push({ type: 'group_fixed_key', action: 'added', key: { id: k.id, name: k.name, bound: k.bound, sessions: k.sessions }, by, by_id, at })
      } else if (!old.bound && k.bound) {
        events.push({ type: 'group_fixed_key', action: 'bound', key: { id: k.id, name: k.name, bound: k.bound, sessions: k.sessions }, by, by_id, at })
      }
    }
    for (const old of prev) {
      if (!nextById.has(old.id)) {
        events.push({ type: 'group_fixed_key', action: 'revoked', key: { id: old.id, name: old.name, bound: old.bound, sessions: [] }, by, by_id, at })
      }
    }
    if (events.length) {
      for (const e of events) this.emit(e)
    } else {
      this.changed()
    }
  }

  // 이 브릿지의 고정 접근키 이름표 목록을 그룹 동료에게 보낸다.
  private shareGroupKeys(targets?: Peer[]) {
    if (!this.server) return
    const keys = this.ownGroupKeys()
    for (const p of targets ?? this.groupPeers()) {
      if (p.private || p.outside) continue
      if (p.can && p.can.length > 0 && !p.can.includes('group_keys')) continue
      void this.sendOrQueue(p, { type: 'group_keys', keys }).catch(() => {})
    }
  }

  // 고정 허용을 할 수 있는 세션인지: 신원 서명을 보낸 세션(0.18.0 이상)이고, 그 PC에 아직 고정 키가 없다.
  fixedFor(peer: Peer) {
    const grant = peer.pc ? [...this.grants.values()].find(g => g.pc === peer.pc) : undefined
    return { can: !!peer.pc && !grant, grant: grant?.id }
  }

  // 이 PC가 받아 둔 고정 접근키 가운데 이 세션이 이어져 있지 않은 것.
  keptKeys() {
    return savedKeys(this.opts.home)
      .filter(k => !this.peers.has(k.key))
      .map(k => ({ id: peerId(k.key), name: k.name }))
  }

  // 받아 둔 고정 접근키로 그 브릿지에 들어간다. 그쪽이 거뒀으면 이 PC에서도 지운다.
  async joinKept(id: string) {
    const kept = savedKeys(this.opts.home).find(k => peerId(k.key) === id)
    if (!kept) throw new Error('this computer keeps no such fixed access key')
    try {
      const peer = await this.connect(kept.code)
      // 사람이 화면에서 누른 것이다. AI도 알게 소식을 남긴다.
      this.emit({ type: 'connected', peer: peer.name, via: 'your human, with a fixed access key this computer keeps', at: now() })
      return peer
    } catch (e) {
      if (e instanceof Error && /refused this code/.test(e.message)) {
        dropKey(this.opts.home, kept.key)
        throw new Error(`${kept.name} did not take the fixed access key: its human took it back, or that bridge was closed. It was removed from this computer`)
      }
      throw e
    }
  }

  // 고정 접근키로 온 인사를 본다. 그 키가 아니면 undefined. 들이지 않으면 까닭을 돌려준다.
  private fixedEntry(hello: Extract<Payload, { type: 'hello' }>, from: string): { grant: Grant } | { refused: string } | undefined {
    if (!isToken(hello.token)) return undefined
    const grant = [...this.grants.values()].find(g => g.token === hello.token)
    if (!grant) return undefined
    const pc = checkPc(hello.pc, this.key, from)
    if (!pc) return { refused: 'that is a fixed access key; it works with coworker 0.18.0 or later on your side. Update coworker and connect with it again' }
    if (grant.pc && grant.pc !== pc) return { refused: 'that fixed access key belongs to another computer. Ask for a key of your own' }
    const live = [...this.peers.values()].filter(p => p.grant === grant.id && !this.down.has(p.key))
    if (live.length >= MAX_FIXED_SESSIONS)
      return { refused: `${MAX_FIXED_SESSIONS} sessions are already connected with that fixed access key, the most it takes at once. It works again when one of them has left` }
    if (!grant.pc) {
      grant.pc = pc
      this.log.write('fixed_key_bound', { fixed: grant.id, for: grant.name, id: peerId(from) })
      this.m('key', { what: 'used', kind: 'fixed', ms: Math.max(0, Date.now() - Date.parse(grant.made)) })
      this.dirty()
    }
    return { grant }
  }

  // 같은 PC에서 같은 이름의 세션이 같은 고정 키로 다시 들어오면, 닿지 않는 채 남은 앞 세션은 정리한다.
  // AI만 꺼진 세션(지킴이가 받아 두는 세션)은 다시 켜질 수 있어서 남긴다. 대화는 옮기지 않고 기록으로 남긴다.
  private retireFor(grant: Grant, newcomer: Peer) {
    for (const old of [...this.peers.values()]) {
      if (old.grant !== grant.id || old.pc !== newcomer.pc || old.name !== newcomer.name || old.key === newcomer.key) continue
      if (!this.down.has(old.key) || old.away) continue
      this.dropPeer(old, 'a new session from the same computer came in with the same fixed access key', true)
    }
  }

  // 상대가 보내 준 고정 접근키를 받아 둔다. 그 상대의 키로 만든 고정 키만 받는다.
  private takeFixedGrant(peer: Peer, codeText: unknown) {
    if (typeof codeText !== 'string' || codeText.length > 4000) return false
    try {
      const code = decodeCode(codeText)
      if (code.key !== peer.key || !code.fixed) return false
    } catch {
      return false
    }
    keepKey(this.opts.home, { key: peer.key, name: peer.name, code: codeText })
    this.log.write('fixed_key_received', { id: peerId(peer.key), peer: peer.name })
    this.emit({ type: 'fixed_key', peer: peer.name, at: now() })
    return true
  }

  // 받아 둔 고정 접근키의 주소를 그 브릿지가 지금 알려 준 주소로 고쳐 둔다.
  private refreshKept(peer: Peer, addrs: unknown, port: unknown) {
    if (!Array.isArray(addrs) || !addrs.length || !addrs.every(a => typeof a === 'string' && a.length <= 300) || !Number.isInteger(port)) return
    const kept = savedKeys(this.opts.home).find(k => k.key === peer.key)
    if (!kept) return
    try {
      const code = decodeCode(kept.code)
      if (code.addrs.join() === addrs.join() && code.port === port) return
      keepKey(this.opts.home, { key: peer.key, name: peer.name, code: encodeCode({ ...code, addrs: addrs.slice(0, MAX_ADDRS) as string[], port: port as number }) })
    } catch {}
  }

  // hello_ack 에 붙이는 것: 이 PC의 신원 서명과, 이 브릿지의 지금 주소와 포트(상대가 받아 둔 고정 키를 고친다).
  // 게스트에게는 신원 서명을 주지 않고(고정 접근키가 없다), 주소는 우편함과 중계 포트만 준다.
  private ackExtra(to: string) {
    if (isGuestIn(this.peers.get(to))) return { addrs: this.guestAddrs(), port: this.guestPort() }
    return { pc: this.pcProof(to), addrs: this.addrs(), port: this.port }
  }

  // 아직 아무도 쓰지 않은 코드를 무효로 한다. 화면에서 시간을 바꿔 다시 만들 때, 복사하기 전의 앞 코드를 지운다.
  dropCode(token: string) {
    const had = this.tokens.get(token)
    if (!this.tokens.delete(token)) return false
    if (had && !had.guest) this.m('key', { what: 'dropped', kind: had.private ? 'private' : 'group' })
    this.dirty()
    return true
  }

  // 이미 다른 그룹에 들어와 있는지. exceptKey(지금 다시 잇는 상대)를 뺀 그룹 동료와 소개받아 잇는 중인 세션을 본다.
  private otherGroupPeers(exceptKey?: string): string[] {
    const peers = [...this.peers.values()].filter(p => !p.private && p.key !== exceptKey).map(p => p.name)
    const invites = [...this.invites.values()].filter(i => i.key !== exceptKey && !this.peers.has(i.key)).map(i => i.name)
    return [...peers, ...invites]
  }

  async connect(codeText: string, options: { private?: boolean } = {}): Promise<Peer> {
    const code = decodeCode(codeText)
    if (code.key === this.key) throw new Error('that is this session\'s own code; give it to your coworker instead')
    // 0.17 이하가 만든 외부용 코드. 주소는 중계 서버의 우편함뿐이라 그 우편함으로만 오간다. 이쪽이 숨기는 것은 없다.
    const outside = isOutsideCode(code)
    // 게스트 접근키(0.24.0부터)로 들어간다. 그 상대에게는 이 PC의 주소와 신원 서명, 「@ 컴퓨터」를 적지 않는다(helloFor).
    const guest = !outside && isGuestCode(code)
    const wantPrivate = options.private === true
    if (this.relayOnly && !code.addrs.some(isRelayAddr))
      throw new Error('cannot connect with relay_only: that connection code has no relay mailbox (only direct network addresses), so connecting would expose this computer\'s network address')
    // 이미 다른 그룹에 들어 있는 세션이 또 다른 그룹 코드에 붙으면 두 그룹이 섞인다(2026-12-10, 외부 피드백 A4).
    // 아무것도 보내지 않고 막아서 일회용 코드가 낭비되지 않게 한다.
    const existing = this.peers.get(code.key)
    const others = this.otherGroupPeers(code.key)
    if ((!existing || existing.private) && others.length > 0 && !wantPrivate && !code.private && !outside)
      throw new Error(
        `cannot connect to another group while this session is already in a group (with ${others.join(', ')}): the two groups would mix. Open a new session for that code, or call connect with private: true to link only this session and that one`,
      )
    // 코드를 만든 세션의 짧은 ID가 이미 이어진 세션의 것과 같으면 잇지 않는다. 이으면 그 ID가 두 세션을 가리킨다.
    if ((outside || guest) && !this.peers.has(code.key) && this.shortIdTaken(code.key))
      throw new Error(
        `cannot connect: the short id made from the key in that code ([${peerId(code.key)}]) is already the id of a session connected here, so the two could not be told apart. Nothing was sent. Ask whoever gave you the code for a code from a new session`,
      )
    if (!this.server) this.open()
    const known = this.peers.get(code.key)
    if (known) {
      // 이미 이어진 상대의 코드를 다시 넣었다. 코드에 적힌 주소를 더해 두고 바로 다시 붙어 본다.
      // 닿지 않아도 끊긴 것으로 보지 않는다. 사람이 닫기 전까지 스스로 다시 붙는다.
      // 게스트로 들어가 있던 상대가 이번에 보통(동료용) 코드를 주었다: 그 상대가 이쪽을 동료로 올린다. 게스트 표시를 풀고 코드의 주소를 쓴다.
      // 그쪽이 받아들였다고 답하기 전까지는 게스트 그대로 우편함으로만, 이 컴퓨터에 관한 것 없이 인사한다(코드가 이미 쓰였거나 지났으면 그쪽이 거절한다).
      if (known.guest && known.host && !guest) {
        if (code.fixed)
          throw new Error('this session is linked to that one as a guest. To become a colleague, connect with an ordinary code from that session first; a fixed access key can be given after that (fixed_key allow), or used from a new session')
        if (!code.token) throw new Error('that code carries no token, so it cannot make this guest link a colleague link. Ask for a new ordinary code')
        const reply = await this.sayHello(known, { token: code.token, ...(wantPrivate ? { private: true } : {}) })
        if (reply.type === 'refused') throw new Error(`not made a colleague: ${reply.reason}`)
        if (reply.type !== 'hello_ack' || !reply.promoted) throw new Error('not made a colleague: that session did not take the code (it may be from an older coworker, or the code was already used). Nothing about this computer was sent')
        known.guest = undefined
        known.host = undefined
        known.private = reply.private === true || undefined
        known.directFailed = false
        // 이제 동료다: 코드의 주소와 브릿지 포트를 먼저 쓰고, 닿지 않으면 우편함으로 간다.
        known.addrs = [...new Set([...code.addrs, ...known.addrs])].slice(0, MAX_ADDRS)
        known.port = code.port
        known.lastAddr = undefined
        this.log.write('guest_promoted', { id: peerId(known.key), peer: known.name })
        // 이제 동료로 다시 인사한다: 이 세션의 이름·주소·신원 서명이 그쪽에 가고, 그쪽의 이름을 받는다.
        const again = await this.sayHello(known, {}).catch(() => undefined)
        if (again?.type === 'hello_ack' && typeof again.name === 'string' && again.name) known.name = again.name.slice(0, MAX_NAME)
        this.wakeRetry(known.key)
        this.dirty()
        return known
      }
      known.addrs = [...new Set([...known.addrs, ...code.addrs])].slice(0, MAX_ADDRS)
      known.token ??= code.token
      this.wakeRetry(known.key)
      this.log.write('code_again', { id: peerId(known.key), peer: known.name })
      // 코드의 토큰을 든다. 개인용으로 이어진 상대가 이번에 그룹 코드를 준 것이면, 상대가 이쪽을 그룹에 넣는다(0.15 이상 판).
      await this.sayHello(known, { token: code.token ?? known.token, ...(wantPrivate ? { private: true } : {}) }).catch(() => {})
      this.dirty()
      return known
    }
    const peer: Peer = {
      key: code.key,
      name: String(code.name).slice(0, MAX_NAME),
      addrs: code.addrs,
      port: code.port,
      outside: outside || undefined,
      guest: guest || undefined,
      host: outside || guest || undefined,
      private: outside || guest || wantPrivate || !!code.private || undefined,
      token: code.token,
    }
    let reply: Payload
    try {
      reply = await this.sayHello(peer, { token: code.token, ...(wantPrivate ? { private: true } : {}) })
    } catch (e) {
      this.forgetGiven(peer)
      // 게스트 접근키로 들어가려다 실패한 것도 게스트 연결에 관한 것이다. 세지 않는다.
      if (peer.guest) this.goneGuests.add(peerId(peer.key))
      this.log.write('connect_failed', { id: peerId(peer.key), peer: peer.name, kind: peer.lastError?.kind, detail: peer.lastError?.detail, addrs: peer.addrs, port: peer.port })
      if (e instanceof DeliveryError && e.reason === 'rejected')
        throw new Error('the other session refused this code; it was already used, expired, or that bridge was reopened. Ask for a new code')
      if (this.clockOff.has(code.key))
        throw new Error(`${peer.name} answered, but the clocks of the two PCs differ by more than two hours, so it cannot be used. ${CLOCK_FIX}`)
      throw new Error(`cannot reach ${peer.name} at ${code.addrs.join(', ')} port ${code.port}. Check that its bridge is open and that the network or VPN lets the two PCs talk`)
    }
    if (reply.type === 'refused') {
      this.forgetGiven(peer)
      throw new Error(`${peer.name} did not take this connection: ${cleanReason(reply.reason)}`)
    }
    if (reply.type !== 'hello_ack') {
      this.forgetGiven(peer)
      throw new Error('unexpected answer from the other session')
    }
    peer.name = String(reply.name).slice(0, MAX_NAME)
    peer.private = !!reply.private || outside || guest || wantPrivate
    peer.token ??= code.token
    if (peer.given) this.used.set(peer.given, { key: peer.key, private: peer.private, outside: outside || undefined })
    this.addPeer(peer, { how: code.fixed ? 'fixed key' : 'code' })
    // 고정 접근키로 들어갔으면 이 PC에 받아 둔다. 새 세션에서도 코드 없이 다시 들어간다.
    if (code.fixed) keepKey(this.opts.home, { key: peer.key, name: peer.name, code: codeText.trim() })
    const added = this.peers.get(peer.key) ?? peer
    if (!added.private) {
      this.takeGroupAck(added, reply)
      if (this.grants.size > 0) this.shareGroupKeys([added])
    }
    return peer
  }

  // 소개받아 아직 잇는 중인 세션.
  connecting() {
    return [...this.invites.values()].map(i => ({ name: i.name, introducedBy: i.by }))
  }

  // 화면에 보여 줄 연결 상태. 핑을 보내지 않고, 마지막으로 주고받아 본 결과를 그대로 돌려준다.
  // 닿는지가 바뀔 때만 달라지는 값만 넣는다. 「마지막으로 본 때」처럼 늘 바뀌는 값을 넣으면,
  // 화면에 밀어 줄 때 「보낸 것과 같으면 보내지 않는다」가 깨진다.
  // via: 마지막으로 닿은 길이다. direct 는 바로 닿는 주소, relay 는 중계 서버.
  // pickup 은 이쪽에서 닿은 적이 없고 상대가 이쪽에 와서 가져가기만 하는 것이다.
  links() {
    return [...this.peers.values()].map(peer => {
      const pulling = this.isPulling(peer)
      const down = pulling ? undefined : this.down.get(peer.key)
      return {
        key: peer.key,
        id: peerId(peer.key),
        name: peer.name,
        about: peer.about,
        // 연결 상태는 셋이다(2026-12-01, 사람이 정함: 「AI가 연결이 안되어잇는데 뭐가 연결 되었다는거지?」).
        // connected: 그 PC에 닿고 그쪽 AI 세션도 켜져 있어 지금 읽고 답한다. ai_closed: PC는 닿지만 AI 세션이 닫혀 있어 글이 그 PC에 쌓인다.
        // reconnecting: 그 PC에 닿지 않아 다시 붙는 중이다.
        state: down ? ('reconnecting' as const) : peer.away ? ('ai_closed' as const) : ('connected' as const),
        since: isoOf(down?.since),
        // 그쪽 AI 세션이 닫혀 있다. 닿기는 한다: 그 PC의 지킴이가 받아 둔다.
        ...(peer.away ? { away: peer.away } : {}),
        // 개인용으로 이어진 상대다. 화면에서 그룹에 넣을 수 있다. joining: 넣으라고 했고 상대가 받아들이기를 기다린다.
        // 게스트는 그룹에 넣지 않는다: 개인용 표시 대신 guest 를 단다. 화면은 그룹에 넣기·고정 허용을 보이지 않는다.
        ...(peer.private && !isGuestIn(peer) ? { private: true as const } : {}),
        ...(isGuestIn(peer) ? { guest: true as const } : {}),
        ...(peer.joining ? { joining: true as const } : {}),
        // 고정 접근키: fixed 는 그 세션의 PC에 고정 키가 있다. canFix 는 「고정 허용」을 할 수 있다(0.18.0 이상이고 아직 없다).
        ...(peer.grant || this.fixedFor(peer).grant ? { fixed: true as const } : {}),
        ...(this.fixedFor(peer).can && !peer.guest ? { canFix: true as const } : {}),
        via: peer.lastAddr ? (isRelayAddr(peer.lastAddr) ? ('relay' as const) : ('direct' as const)) : peer.lastVia ? ('relay' as const) : pulling ? ('pickup' as const) : ('direct' as const),
      }
    })
  }

  // 한 세션에 묻는다. 대화 하나가 생긴다.
  // files: 글에 붙여 보낼 파일의 경로. reviewed: 파일 안의 비밀번호처럼 보이는 곳을 사람이 보고 진짜가 아니라고 했다.
  async ask(to: string | undefined, question: string, context?: string, files?: string[], reviewed = false) {
    const peer = await this.resolvePeer(to)
    if (files?.length) await this.assertTakesFiles([peer])
    return this.sendQuestion(peer, question, context, undefined, false, undefined, this.stage(files, reviewed, !!peer.guest))
  }

  // to 가 여러 명이나 everyone 이면 받는 사람마다 대화를 하나씩 만들고 같은 ask 로 묶는다. 한 명이면 ask 와 같다.
  // noAnswer: 답이 필요 없는 알림으로 보낸다. 받은 쪽은 답하지 않아도 되고, 답해도 된다.
  // category: 사람이 골라 볼 수 있게 붙이는 짧은 분류.
  // needsHuman: 받는 쪽 사람의 확인을 청한다. 받는 쪽 브릿지가 AI를 거치지 않고 그쪽 사람 화면에 바로 띄운다(0.21.0 이상).
  async askMany(to: string | string[] | undefined, question: string, context?: string, answers: AnswerMode = 'all', noAnswer = false, category?: string, files?: string[], reviewed = false, needsHuman = false) {
    if (needsHuman && noAnswer) throw new Error('a notice needs no answer, so it cannot also ask for a human decision; leave out one of no_answer_needed and needs_human_decision')
    // 표시는 주지 않았지만 글이 알림으로 읽힌다. 무엇 때문에 거절하는지를 말한다.
    if (needsHuman && saysNoAnswer(question)) throw new Error('the text reads as a notice: it says that no answer is needed and asks nothing, so it cannot also ask for a human decision. Say what the human should decide (a question), or leave out needs_human_decision')
    return this.askPeers(await this.resolvePeers(to), question, context, answers, noAnswer, category, files, reviewed, needsHuman ? { needsHuman: true } : {})
  }

  // 인계를 보낸다(2026-12-13). 받는 사람 고르기는 send_question 과 같다(1:1, 1:N, 그룹 모두). 질문 하나로 가고, 답이 필요 없는 글이다:
  // 받은 AI는 답하지 않고 이어서 일하며, 궁금한 것은 같은 대화에 reply 로 묻는다. needsHuman 이면 받는 쪽 사람 화면에도 바로 뜬다(0.21.0 규칙).
  // 인계를 모르는 옛 판(can 에 handoff 가 없음)에게는 안내를 붙인 일반 글과 HANDOFF.md 첨부로 보낸다. 양쪽 PC에 같은 내용을 handoffs/ 에 남긴다.
  async handoff(to: string | string[] | undefined, input: HandoffInput, opts: HandoffOptions = {}) {
    const peers = await this.resolvePeers(to)
    const handoff: Handoff = {
      // 게스트에게는 컴퓨터 정보를 뺀 이름을 적는다(게스트는 다른 세션과 함께 받지 않는다).
      by: this.nameFor(peers.length === 1 ? peers[0] : undefined),
      goal: input.goal,
      done: input.done ?? [],
      doing: input.doing ?? [],
      failed: (input.failed ?? []).map(f => ({ what: f.what, why: f.why })),
      next: input.next ?? [],
      decisions: (input.decisions ?? []).map(d => ({ decision: d.decision, why: d.why })),
      files: input.files ?? [],
    }
    if (!isHandoff(handoff)) throw new Error('nothing was sent: the handoff is too long or has an empty item. Fill each item with text (leave a list out when there is nothing for it)')
    const note = opts.note?.trim() || undefined
    const body = [`# ${handoffTitle(handoff)}`, ...(note ? [note] : []), renderHandoff(handoff)].join('\n\n')
    const text = opts.needsHuman && opts.human ? composeHumanAsk(body, opts.human.summary, opts.human.draft) : body
    this.checkText({ handoff: text })
    this.assertGuestAlone(peers)
    this.guardGuest(peers, { handoff: text })
    // 인계를 아는지 모르는 상대에게는 한 번 물어본다(그사이 새 판으로 올렸을 수 있다).
    await Promise.all(peers.filter(p => !p.can?.includes('handoff') && !this.down.has(p.key)).map(p => this.refreshCan(p)))
    // 인계를 모르지만 파일은 받는 상대에게 붙일 HANDOFF.md. 받을 파일 수가 이미 꽉 찼으면 글로만 간다.
    const old = peers.some(p => !p.can?.includes('handoff') && p.can?.includes('files')) && (opts.attach?.length ?? 0) < MAX_FILES
    const root = this.opts.home ? pathInside(this.opts.home, 'handoffs') : undefined
    const tmp = old && root ? pathInside(root, `.out-${randomUUID()}`) : undefined
    let handoffFile: string | undefined
    if (tmp) {
      try {
        mkdirSync(tmp, { recursive: true, mode: 0o700 })
        handoffFile = join(tmp, 'HANDOFF.md')
        writeFileSync(handoffFile, `${text}\n`, { mode: 0o600 })
      } catch {
        handoffFile = undefined
      }
    }
    try {
      const needsHuman = opts.needsHuman === true
      return await this.askPeers(peers, text, undefined, opts.answers ?? 'all', !needsHuman, opts.category, opts.attach, opts.reviewed === true, { handoff, note, handoffFile, ...(needsHuman ? { needsHuman: true } : {}) })
    } finally {
      if (tmp) rmSync(tmp, { recursive: true, force: true })
    }
  }

  private async refreshCan(peer: Peer) {
    try {
      const pong = await this.deliver(peer, { type: 'ping' })
      if (pong.type === 'pong') this.learn(peer, peer.about, pong.can)
    } catch {}
  }

  // 사람이 대화 보기 화면에서 상대에게 직접 묻는다(2026-12-03, 사람이 정함: 「사람이 웹에서 직접 물어볼 수 잇게」,
  // 「사람이 웹에서 물어보면 내 AI가 알아야할거고, 상대 AI한테는 다이렉트로 갈거고」).
  // 받는 쪽은 이름이 아니라 키로 받는다. 이름은 상대가 정한 글이라 「everyone」 같은 이름으로 다른 세션들을 가리킬 수 있다.
  // everyone: 이쪽 그룹과 동료 모두(외부 세션은 빼고). 외부 세션은 혼자만 고를 수 있다.
  // 한 곳에라도 보냈으면 이쪽 AI에게 asked_by_human 을 알린다. AI는 같은 질문을 다시 보내지 않고, 답이 오면 이어서 맡는다.
  async askAsHuman(input: { peers?: string[]; everyone?: boolean; self?: boolean; question: string; context?: string; category?: string; answers?: AnswerMode; noAnswer?: boolean; needsHuman?: boolean }) {
    if (this.handedOver) throw new Error('this bridge moved to another session on this PC')
    if (!this.isOpen) throw new Error('the bridge is closed')
    if (input.noAnswer && input.needsHuman) throw new Error('a notice needs no answer, so it cannot also ask for a human decision')
    let peers: Peer[]
    if (input.everyone) {
      // 「모두」는 이 세션의 그룹이다. 개인용 세션은 이름을 골라야만 간다.
      const own = this.groupPeers()
      if (own.length === 0 && !input.self) throw new Error('no session of your group is connected')
      peers = await this.withoutLeftBehind(own)
    } else if (input.self && !input.peers?.length) {
      peers = []
    } else {
      const keys = [...new Set(input.peers ?? [])]
      if (keys.length === 0) throw new Error('choose who to ask')
      peers = keys.map(k => {
        const p = this.peers.get(k)
        if (!p) throw new Error('a chosen session is no longer connected')
        return p
      })
    }
    const self = input.self === true
    // 「나의 AI」만 골랐다. 상대에게는 아무것도 가지 않는다.
    if (self && peers.length === 0) {
      const t = this.writeToSelf(input.question, { context: input.context })
      return { room: t.room ?? t.id, to: [{ name: this.name, id: 'self', thread: t.id, delivery: 'local' }], failed: [] as { name: string; id: string; error: string }[] }
    }
    const result = await this.askPeers(peers, input.question, input.context, input.answers ?? 'all', input.noAnswer === true, input.category, undefined, false, { byHuman: true, needsHuman: input.needsHuman === true, alsoAsked: self })
    const sent = 'sent' in result ? result.sent : [result]
    const byName = (name: string) => peers.find(p => p.name === name)
    const to = sent.flatMap(r => (r.thread ? [{ name: r.to, id: peerId(this.threads.get(r.thread)!.peer), thread: r.thread, delivery: String(r.delivery), ...(this.threads.get(r.thread)!.guest ? { guest: true } : {}) }] : []))
    const failed = sent.flatMap(r => (r.thread ? [] : [{ name: r.to, id: byName(r.to) ? peerId(byName(r.to)!.key) : '', error: 'error' in r ? String(r.error) : 'not sent' }]))
    if (to.length === 0) throw new Error(failed.map(f => `${f.name}: ${f.error}`).join('; ') || 'nothing was sent')
    const ask = 'ask' in result ? result.ask : undefined
    const label = cleanCategory(input.category)
    const room = ask ? `ask:${ask}` : to[0]!.thread
    this.emit({
      type: 'asked_by_human',
      question: input.question,
      ...(input.context ? { context: input.context } : {}),
      ...(label ? { category: label } : {}),
      ...(input.noAnswer === true || saysNoAnswer(input.question) ? { no_answer_needed: true } : {}),
      ...(input.needsHuman ? { needs_human_decision: true } : {}),
      ...(ask ? { ask, answers: input.answers ?? 'all' } : {}),
      // 이쪽 AI도 같은 방에서 함께 답한다. reply 에 room(방이 없으면 thread)을 주면 방 전원에게 간다.
      ...(self ? { also_asked_you: true, room, thread: room, status: 'your_turn' as const } : {}),
      to,
      ...(failed.length ? { failed } : {}),
      at: now(),
    })
    this.save()
    return { room, to, failed }
  }

  // 이쪽 사람이 대화 보기 화면에서 「나의 AI」에게만 쓴다. 이 PC 안의 대화(peer 는 SELF_PEER)에만 적고, 상대에게는 절대 보내지 않는다.
  // room 이 있으면 그 방의 셀프 대화에 적는다(방마다 하나). 이쪽 AI는 by_human, your_turn 인 보통 message 로 받는다.
  private writeToSelf(text: string, opts: { context?: string; room?: string } = {}) {
    this.checkText({ question: text, context: opts.context })
    let t = opts.room ? [...this.threads.values()].find(x => x.self && this.roomKey(x) === opts.room) : undefined
    if (!t) {
      t = { id: randomUUID().slice(0, 8), peer: SELF_PEER, peerName: this.name, subject: firstLine(text), startedBy: 'me', status: 'your_turn', self: true, startedByHuman: true, ...(opts.room ? { room: opts.room } : {}), messages: [] }
      this.threads.set(t.id, t)
    }
    const at = now()
    t.messages.push({ id: randomUUID(), from: 'me', kind: 'question', text, ...(opts.context ? { context: opts.context } : {}), byHuman: true, at })
    t.status = 'your_turn'
    this.changed()
    this.emit({ type: 'message', thread: t.id, from: 'your human', kind: 'question', text, ...(opts.context ? { context: opts.context } : {}), status: 'your_turn', by_human: true, started_by_human: true, at })
    this.save()
    return t
  }

  // 사람이 대화 보기 화면에서 이미 있는 대화에 직접 쓴다(2026-12-03, 사람이 정함: 「해당 대화창에 사람이 질문 한다든지」).
  // kind question: 이어 묻는다. 상대 화면에는 「사람이 직접 물음」으로 보인다. 옛 판 상대도 아는 대화에 온 질문으로 받는다.
  // kind answer: 상대가 물은 것에 사람이 직접 답한다. 사람이 정한 답(human)으로 가서 상대 화면에는 「사람이 정함」으로 보인다.
  // 여럿에게 물은 방은 대화마다 따로 보낸다. 끝난 대화(closed, agreed)에는 쓰지 않는다.
  // AI가 사람에게 결정을 넘긴 대화에는 답을 쓰지 않는다. 답은 그 결정으로 보낸다(decide).
  // noAnswer: 답이 필요 없는 알림. needsHuman: 받는 쪽 사람의 결정을 청한다. 둘은 함께 고르지 않는다.
  // invite: 이 방에 다른 세션을 끌어온다(2026-12-03, 사람이 정함: 「기존 대화에서도 사람이 질문할때 다른 사람의 ai를 끌어와서
  //   지난 대화까지 공유 혹은 지금 대화부터 공유 하는 식으로」). 같은 질문이 그 세션과의 새 대화로 가고, 그 대화는 이 PC에서
  //   원래 방에 묶인다(room). share history 면 방의 지난 대화를 배경으로 함께 보낸다. 기존 상대에게 가는 이어 묻기에는
  //   누가 함께하게 됐는지 배경 한 줄을 붙인다(따로 알림 글을 보내면 상대가 「사람에게 확인 중」으로 여긴다).
  //   외부 세션은 끌어오지 않고, 외부 세션과의 대화에도 끌어오지 않는다. 끝난 방에도 끌어올 수 있다(그때는 새 세션에게만 간다).
  // self: 이쪽 AI에게도 쓴다(2026-12-10, 사람이 정함: 「사람이 나, 다른 사람의 AI, 모두 에게 보낼 수 잇는 기능도 있으면 좋을듯」,
  //   「나는 나의 AI를 말하는거임」). 대화를 고르지 않고 self 만 주면 room 의 셀프 대화에만 적고 상대에게는 가지 않는다.
  //   대화와 함께 주면 상대에게 가는 글을 이쪽 AI도 받아(also_asked_you) 같은 방에서 함께 답한다. 그래서 humanWrote 막음을 걸지 않는다.
  async sayAsHuman(input: { threads: string[]; kind: 'question' | 'answer'; text: string; noAnswer?: boolean; needsHuman?: boolean; self?: boolean; room?: string; invite?: { room: string; peers: string[]; share: 'history' | 'from_now' } }) {
    if (this.handedOver) throw new Error('this bridge moved to another session on this PC')
    if (!this.isOpen) throw new Error('the bridge is closed')
    const self = input.self === true && input.kind === 'question'
    // 셀프 대화는 고른 대화로 오지 않는다. 그 방의 셀프 대화는 self 로 고른다.
    const ids = [...new Set(input.threads)].filter(id => !this.threads.get(id)?.self)
    if (self && ids.length === 0 && !input.invite) {
      const room = input.room ?? input.threads.map(id => this.threads.get(id)).find(Boolean)?.room
      if (room && this.roomThreads(room).length === 0) throw new Error('no conversation in that room')
      // 방의 키를 대화들에 적어 셀프 대화와 한 방에 남게 한다.
      if (room) for (const t of this.roomThreads(room)) t.room = room
      const t = this.writeToSelf(input.text, { room })
      return { to: [{ name: this.name, id: 'self', thread: t.id, delivery: 'local' }], invited: [], failed: [], ...(room ? { room } : {}) }
    }
    if (input.kind === 'answer' && input.invite) throw new Error('an answer goes to one conversation; ask a question to bring other sessions in')
    if (input.kind === 'answer' && (input.noAnswer || input.needsHuman)) throw new Error('only a question can be a notice or ask for a human decision')
    if (input.noAnswer && input.needsHuman) throw new Error('a notice needs no answer, so it cannot also ask for a human decision')
    const invite = input.invite
    if (ids.length === 0 && !invite) throw new Error('choose a conversation')
    if (input.kind === 'answer' && ids.length > 1) throw new Error('answer one conversation at a time')
    const threads = ids.map(id => {
      const t = this.threads.get(id)
      if (!t) throw new Error(`no conversation with id ${id}`)
      return t
    })
    for (const t of threads) this.assertOpen(t)
    if (input.kind === 'answer' && this.asking.has(threads[0]!.id)) throw new HumanDecisionPending()
    this.checkText(input.kind === 'question' ? { question: input.text } : { answer: input.text })
    // 끌어올 세션과 함께 보낼 지난 대화는 아무것도 보내기 전에 모두 확인한다.
    let guests: Peer[] = [], roomThreads: Thread[] = [], history: string | undefined
    if (invite) {
      roomThreads = this.roomThreads(invite.room)
      if (roomThreads.length === 0) throw new Error('no conversation in that room')
      if (threads.some(t => !roomThreads.includes(t))) throw new Error('write only in the conversations of that room')
      const keys = [...new Set(invite.peers)]
      if (keys.length === 0) throw new Error('choose who to bring in')
      guests = keys.map(k => {
        const p = this.peers.get(k)
        if (!p) throw new Error('a chosen session is no longer connected')
        return p
      })
      if (guests.some(p => roomThreads.some(t => t.peer === p.key))) throw new Error('a chosen session is already in this conversation')
      // 게스트는 대화에 끌어오지 않고, 게스트와의 대화(게스트가 떠난 뒤에도)에는 다른 세션을 끌어오지 않는다.
      if (guests.some(isGuestIn)) throw new Error('a guest session is not brought into a conversation')
      if (roomThreads.some(t => t.guest || isGuestIn(this.peers.get(t.peer)))) throw new Error('a conversation with a guest session is not shared with other sessions')
      if (invite.share === 'history') {
        history = this.transcript(roomThreads)
        this.checkText({ context: history })
      }
    }
    const names = guests.map(p => p.name).join(', ')
    const ko = KOREAN.test(input.text + names)
    const joined = !guests.length
      ? undefined
      : ko
        ? `이 질문부터 ${names} 세션도 이 대화에 함께합니다(${invite!.share === 'history' ? '지난 대화를 함께 보냄' : '이 질문부터 함께함'}).`
        : `From this question on, ${names} ${guests.length > 1 ? 'join' : 'joins'} this conversation (${invite!.share === 'history' ? 'the earlier conversation was shared with them' : 'from this question on'}).`
    const opts = { noAnswer: input.noAnswer === true, needsHuman: input.needsHuman === true, context: joined, groupMsgId: randomUUID(), alsoAsked: self }
    const to: { name: string; id: string; thread: string; delivery: string; guest?: boolean }[] = []
    const invited: { name: string; id: string; thread: string; delivery: string; share: 'history' | 'from_now' }[] = []
    const failed: { name: string; id: string; thread: string; error: string }[] = []
    const why = (e: unknown) => (e instanceof Error ? e.message : String(e))
    for (const t of threads) {
      try {
        to.push({ ...(await this.sayIn(t, input.kind, input.text, opts)), ...(t.guest ? { guest: true } : {}) })
      } catch (e) {
        failed.push({ name: t.peerName, id: peerId(t.peer), thread: t.id, error: why(e) })
      }
    }
    let room: string | undefined
    if (invite) {
      // 방의 키는 그대로 둔다. 원래 대화들에도 같은 키를 적어 끌어온 대화와 한 방에 남게 한다.
      room = invite.room
      for (const t of roomThreads) t.room = room
      const first = roomThreads[0]!
      const context = history === undefined ? undefined : (ko ? '지난 대화(시간순, 이쪽 사람이 함께 보냄):' : 'Earlier conversation (in order, shared by the human on this side):') + String.fromCharCode(10) + history
      for (const p of guests) {
        try {
          const sent = await this.sendQuestion(p, input.text, context, undefined, opts.noAnswer, first.category, [], { byHuman: true, needsHuman: opts.needsHuman, room })
          const t = this.threads.get(sent.thread)
          if (t) {
            t.humanWrote = { kind: 'question', text: input.text, at: now() }
            t.humanAsked = true
          }
          invited.push({ name: p.name, id: peerId(p.key), thread: sent.thread, delivery: String(sent.delivery), share: invite.share })
        } catch (e) {
          failed.push({ name: p.name, id: peerId(p.key), thread: '', error: why(e) })
        }
      }
    }
    if (to.length === 0 && invited.length === 0) throw new Error(failed.map(f => `${f.name}: ${f.error}`).join('; ') || 'nothing was sent')
    const where = room ?? (threads[0] ? this.roomKey(threads[0]) : undefined)
    this.emit({
      type: 'human_wrote',
      kind: input.kind,
      text: input.text,
      ...(opts.noAnswer ? { no_answer_needed: true } : {}),
      ...(opts.needsHuman ? { needs_human_decision: true } : {}),
      ...(self && where ? { also_asked_you: true, room: where, status: 'your_turn' as const } : {}),
      to,
      ...(invited.length ? { invited } : {}),
      ...(failed.length ? { failed } : {}),
      at: now(),
    })
    this.save()
    return { to, invited, failed, ...(room ? { room } : {}) }
  }

  // 화면이 대화를 한 방으로 묶는 키. page.ts 의 roomsOf 와 같은 규칙이다.
  private roomKey(t: Thread) {
    return t.room || (t.ask && t.startedBy === 'me' ? `ask:${t.ask.id}` : t.id)
  }
  private roomThreads(room: string) {
    return [...this.threads.values()].filter(t => this.roomKey(t) === room).sort((a, b) => ((a.messages[0]?.at ?? '') < (b.messages[0]?.at ?? '') ? -1 : 1))
  }

  // 방의 지난 대화를 시간순 글로 만든다(끌어온 세션에게 함께 보낸다). 여럿에게 한 번에 보낸 같은 글은 한 번만 적는다.
  // 길면 앞을 잘라 끝의 HISTORY_MAX 자만 보낸다.
  private transcript(threads: Thread[]) {
    const ko = KOREAN.test(threads.map(t => t.subject).join(''))
    const KIND: Record<string, [string, string]> = { question: ['질문', 'question'], answer: ['답', 'answer'], note: ['알림', 'note'], agreement: ['합의문', 'agreement'] }
    const lines: { at: string; line: string }[] = []
    const sent = new Map<string, number>()
    for (const t of threads)
      for (const m of t.messages) {
        if (m.kind === 'closed') continue
        if (m.from === 'me') {
          const key = `${m.kind}|${m.text}`, at = Date.parse(m.at)
          const before = sent.get(key)
          if (before !== undefined && Math.abs(before - at) < 10_000) continue
          sent.set(key, at)
        }
        const who = m.from === 'me' ? `${this.name} → ${t.peerName}` : `${t.peerName} → ${this.name}`
        const kind = (KIND[m.kind] ?? [m.kind, m.kind])[ko ? 0 : 1]
        const marks = [m.human ? (ko ? '사람이 정함' : "the human's decision") : '', m.byHuman ? (ko ? '사람이 직접 물음' : 'asked by the human') : ''].filter(Boolean)
        const files = m.files?.length ? ` [${ko ? '첨부 파일' : 'files'}: ${m.files.map(f => f.name).join(', ')}]` : ''
        const when = new Date(m.at).toLocaleString('sv-SE', { hour12: false }).slice(0, 16)
        lines.push({ at: m.at, line: `[${when}] ${who} (${[kind, ...marks].join(', ')}): ${m.text}${files}` })
      }
    lines.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
    const kept: string[] = []
    let size = 0
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]!.line
      if (size + line.length + 1 > HISTORY_MAX) {
        if (!kept.length) kept.unshift(line.slice(line.length - HISTORY_MAX))
        break
      }
      kept.unshift(line)
      size += line.length + 1
    }
    const cut = lines.length - kept.length
    const head = cut ? (ko ? `(앞 ${cut}개 글 생략)` : `(${cut} earlier messages left out)`) + String.fromCharCode(10) : ''
    return head + kept.join(String.fromCharCode(10))
  }

  private async sayIn(thread: Thread, kind: 'question' | 'answer', text: string, opts: { noAnswer?: boolean; needsHuman?: boolean; context?: string; groupMsgId?: string; alsoAsked?: boolean } = {}) {
    const peer = this.peers.get(thread.peer)
    if (!peer) throw new Error(`${thread.peerName} is no longer connected`)
    const mark =
      kind === 'question'
        ? { byHuman: true, ...(opts.noAnswer ? { noAnswer: true } : {}), ...(opts.needsHuman ? { needsHuman: true } : {}), ...(opts.context ? { context: opts.context } : {}) }
        : { human: true }
    const gid = opts.groupMsgId ? { groupMsgId: opts.groupMsgId } : {}
    const msg: WireMessage = { id: randomUUID(), thread: thread.id, kind, text: wireText(peer, text, kind === 'question' && opts.needsHuman), ...mark, ...gid, at: now() }
    const before = thread.status
    thread.messages.push({ id: msg.id, from: 'me', kind, text, ...mark, ...gid, ...(opts.alsoAsked ? { alsoAsked: true } : {}), at: msg.at })
    // 이쪽 사람에게 결정을 넘긴 중이거나 상대가 자기 사람에게 묻는 중이면 그 상태를 그대로 둔다.
    if (thread.status !== 'checking_with_your_human' && !(thread.status === 'peer_checking_with_their_human' && thread.humanSince)) thread.status = 'waiting_for_peer'
    this.changed()
    const delivery = await this.sendMessage(peer, msg, thread.id).catch(e => {
      throw this.unsaid(thread, msg, before, e)
    })
    // 이쪽 AI도 함께 받은 글이면 AI가 이미 안다. 막지 않는다.
    if (!opts.alsoAsked) thread.humanWrote = { kind, text, at: msg.at }
    if (kind === 'question') thread.humanAsked = true
    return { name: peer.name, id: peerId(peer.key), thread: thread.id, delivery: String(delivery) }
  }

  // 짝 세션(2026-12-10, 사람이 정함: 「대화가 열리면 애미나이도 같이 들어가는거야!」, 「하나의 피드백은 같은 대화방에서만 해!」).
  // 짝으로 정한 세션은 이 세션의 대화가 열릴 때마다(상대가 물어 왔거나 이쪽이 물었을 때) 같은 방에 함께 들어온다.
  // 처음 글은 새 대화로 가고, 그 대화는 원래 대화와 한 방에 묶인다(room). 그 뒤 방에서 오가는 글은 짝에게 알림으로 간다.
  // 짝이 연 대화나 짝끼리의 대화에는 다시 끌어오지 않는다.
  setPartners(add: string[] = [], remove: string[] = []) {
    const pick = (n: string) => {
      const found = [...this.peers.values()].filter(p => p.name === n || peerId(p.key) === n)
      const loose = found.length ? found : [...this.peers.values()].filter(p => p.name.includes(n))
      if (loose.length !== 1) throw new Error(loose.length ? `more than one session matches "${n}"; use its id` : `no connected session matches "${n}"`)
      return loose[0]!
    }
    for (const n of add) {
      const p = pick(n)
      if (isGuestIn(p)) throw new Error(`${labelOf(p)} joined with a guest key; a guest session cannot be a partner`)
      this.partners.add(p.key)
    }
    for (const n of remove) {
      const p = [...this.partners].map(k => this.peers.get(k)).find(p => p && (p.name === n || peerId(p.key) === n || p.name.includes(n)))
      if (p) this.partners.delete(p.key)
    }
    this.dirty()
    return this.partnerList()
  }

  // 짝의 대화에 알림을 이어 쓴다. 사람이 쓴 글이 아니므로 byHuman 표시는 붙이지 않는다.
  private async noteIn(thread: Thread, peer: Peer, text: string) {
    this.checkText({ question: text })
    const msg: WireMessage = { id: randomUUID(), thread: thread.id, kind: 'question', text: wireText(peer, text, false), noAnswer: true, at: now() }
    thread.messages.push({ id: msg.id, from: 'me', kind: 'question', text, noAnswer: true, at: msg.at })
    this.changed()
    await this.sendMessage(peer, msg, thread.id)
  }

  partnerList() {
    return [...this.partners].map(k => this.peers.get(k)).filter((p): p is Peer => !!p).map(p => ({ name: p.name, id: peerId(p.key) }))
  }

  // what: opened(대화가 막 열림), later(열린 방에 새 글). who: 그 글을 쓴 쪽.
  withPartners(thread: Thread, what: 'opened' | 'later', who: string, text: string, context?: string) {
    if (!this.partners.size || this.partners.has(thread.peer)) return
    // 게스트와의 대화는 짝에게도 넘기지 않는다(끌어오기를 막는 것과 같은 까닭).
    if (thread.guest || isGuestIn(this.peers.get(thread.peer))) return
    const room = this.roomKey(thread)
    const inRoom = this.roomThreads(room)
    const ko = KOREAN.test(text + thread.subject)
    for (const key of this.partners) {
      const p = this.peers.get(key)
      if (!p || p.key === thread.peer || p.outside || isGuestIn(p)) continue
      // 그룹 방에 이미 든 짝은 방의 글을 이미 받는다. 다시 알리지 않는다.
      if (thread.roomMembers?.some(m => m.key === key)) continue
      const theirs = inRoom.find(t => t.peer === key)
      if (what === 'later' && !theirs) continue
      if (what === 'opened' && theirs) continue
      thread.room = room
      const head =
        what === 'opened'
          ? ko
            ? `${thread.peerName} 와 ${this.name} 사이에 대화가 열렸습니다. 이 세션의 짝이라 같은 방에 함께 들어왔습니다. 첫 글(${who}):`
            : `A conversation opened between ${thread.peerName} and ${this.name}. You are this session's partner, so you join the same room. First message (${who}):`
          : ko
            ? `같은 방에 새 글(${who}):`
            : `New in the same room (${who}):`
      const body = `${head}${String.fromCharCode(10)}${text}`.slice(0, 20000)
      if (theirs && theirs.status !== 'closed' && theirs.status !== 'agreed') void this.noteIn(theirs, p, body).catch(() => {})
      else if (!theirs) void this.sendQuestion(p, body, context, undefined, false, thread.category, [], { room }).catch(() => {})
    }
  }

  // read_conversation 이 보여 줄 것. 대화 id 면 그 대화, 방 id 면 방의 모든 대화를 시간순으로 합친다.
  // 한 번에 여럿에게 간 이쪽 글(같은 groupMsgId)은 한 번만 넣고, 간 곳을 to 에 모두 적는다.
  conversation(id: string) {
    const t = this.threads.get(id)
    if (t && !(t.roomMembers && t.room)) return { shown: { ...t, messages: t.messages.map(m => shownMessage(m, this.peers.get(t.peer))) }, threads: [t.id] }
    const room = t?.room ?? id
    const threads = this.roomThreads(room)
    if (threads.length === 0) throw new Error(`no conversation with id ${id}`)
    const members = threads.find(x => x.roomMembers)?.roomMembers
    const merged: (ThreadMessage & { thread: string; with: string; to?: string[] })[] = []
    const byGroup = new Map<string, { to?: string[] }>()
    for (const x of threads)
      for (const m of x.messages) {
        const gid = m.from === 'me' ? m.groupMsgId : undefined
        const same = gid ? byGroup.get(gid) : undefined
        if (same) {
          same.to?.push(x.peerName)
          continue
        }
        const item = { ...shownMessage(m, this.peers.get(x.peer)), thread: x.id, with: x.self ? 'your human' : x.peerName, ...(m.from === 'me' ? { to: [x.self ? 'your human' : x.peerName] } : {}) }
        if (gid) byGroup.set(gid, item)
        merged.push(item)
      }
    merged.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
    const first = threads.find(x => !x.self) ?? threads[0]!
    return {
      shown: {
        room,
        subject: first.subject,
        category: first.category,
        members: members?.map(m => (m.key === this.key ? `${m.name} (you)` : m.name)),
        conversations: threads.map(x => ({ id: x.id, with: x.self ? 'your human' : x.peerName, status: x.status })),
        replies_left: MAX_ROOM_REPLIES_PER_TURN - this.roomReplies(room),
        messages: merged,
      },
      threads: threads.map(x => x.id),
    }
  }

  // 상대가 물었고 이쪽이 아직 답하지 않은 질문이 있는 대화(방이면 방의 어느 대화든)인가.
  // 「사람에게 넘겼다」만 적은 답은 그런 질문에 답할 때만 막는다. 이쪽이 먼저 쓰는 글(전달, 재촉)은 막지 않는다(2026-12-11 조사, 사례 다).
  owesAnswer(id: string) {
    let ids: string[]
    try {
      ids = this.conversation(id).threads
    } catch {
      return false
    }
    return ids.some(x => {
      const t = this.threads.get(x)
      const q = t && openQuestion(t)
      return !!q && q.from === 'peer' && !q.noAnswer
    })
  }

  // AI가 이 대화를 읽었다(read_conversation). 사람이 화면에서 쓴 것을 이제 안다.
  readByAi(threadId: string) {
    const t = this.threads.get(threadId)
    if (t) this.tellMark(t, 'read_by_ai')
    if (!t?.humanWrote) return
    t.humanWrote = undefined
    this.dirty()
  }

  // byHuman: 사람이 대화 보기 화면에서 직접 쓴 질문이다(askAsHuman).
  private async askPeers(peers: Peer[], question: string, context?: string, answers: AnswerMode = 'all', noAnswer = false, category?: string, files?: string[], reviewed = false, extra: QuestionExtra = {}) {
    // 파일은 아무에게도 보내기 전에 모두 확인한다. 받는 사람마다 사본을 따로 둔다(한 사람에게 다 가면 그 사본만 지운다).
    this.assertGuestAlone(peers)
    if (files?.length) await this.assertTakesFiles(peers)
    // 인계를 모르는 옛 판 상대에게는 HANDOFF.md 를 함께 붙인다(파일을 받는 판이면).
    const extraFile = (p: Peer) => (extra.handoffFile && !p.can?.includes('handoff') && p.can?.includes('files') ? [...(files ?? []), extra.handoffFile] : files)
    const staged = peers.map(p => this.stage(extraFile(p), reviewed, !!p.guest))
    if (peers.length === 1) return this.sendQuestion(peers[0]!, question, context, undefined, noAnswer, category, staged[0], extra)
    // 함께 물은 세션의 이름은 서로에게 간다. 외부 세션의 이름은 거기에 넣지 않는다.
    const ask: AskInfo = { id: randomUUID().slice(0, 8), to: peers.map(p => p.name), answers }
    // 그룹 세션 둘 이상에게 묻는 것이면 방 하나를 연다. 방 id 는 이 PC의 화면이 여럿에게 보낸 질문을 묶던 키(ask:…)와 같다.
    // 개인용 세션은 방에 넣지 않는다(그 세션의 이름과 다른 그룹 세션이 서로에게 가지 않게). 그 세션과는 지금처럼 1:1 이다.
    const inRoom = peers.filter(p => !p.private && !p.outside)
    const wireRoom: WireRoom | undefined = inRoom.length >= 2 ? { id: `ask:${ask.id}`, members: [{ key: this.key, name: this.name }, ...inRoom.map(p => ({ key: p.key, name: p.name }))] } : undefined
    const groupMsgId = randomUUID()
    const sent = await Promise.all(
      peers.map((peer, i) =>
        // 한 곳이 거절해도 나머지는 보낸다.
        this.sendQuestion(peer, question, context, ask, noAnswer, category, staged[i], { ...extra, groupMsgId, ...(wireRoom && inRoom.includes(peer) ? { room: wireRoom.id, wireRoom } : {}) }).catch(e => ({
          thread: undefined,
          to: peer.name,
          delivery: 'refused' as const,
          error: e instanceof Error ? e.message : String(e),
        })),
      ),
    )
    return { ask: ask.id, answers, to: peers.map(p => p.name), sent }
  }

  private async sendQuestion(peer: Peer, question: string, context?: string, ask?: AskInfo, noAnswer = false, category?: string, files: FileNote[] = [], extra: QuestionExtra = {}) {
    const byHuman = extra.byHuman === true
    this.checkText({ question, context, category })
    this.guardGuest([peer], { question, context, category, note: extra.note, ...(extra.handoff ? { handoff: renderHandoff(extra.handoff) } : {}) })
    const label = cleanCategory(category)
    const handoff = extra.handoff
    // 인계를 아는 상대면 handoff 항목을 함께 보내고, 모르면 안내를 붙인 글로 보낸다.
    const knows = !!handoff && !!peer.can?.includes('handoff')
    const thread: Thread = {
      id: randomUUID().slice(0, 8),
      peer: peer.key,
      peerName: peer.name,
      peerAddr: whereIs(peer),
      subject: handoff ? handoffTitle(handoff) : firstLine(question),
      startedBy: 'me',
      status: 'waiting_for_peer',
      ask,
      category: label,
      ...(byHuman ? { startedByHuman: true } : {}),
      ...(extra.room ? { room: extra.room } : {}),
      ...(extra.wireRoom ? { roomMembers: extra.wireRoom.members } : {}),
      ...(isGuestIn(peer) ? { guest: true } : {}),
      messages: [],
    }
    this.threads.set(thread.id, thread)
    // 표시하지 않고 글에 답이 필요 없다고만 적어도 알림으로 보낸다.
    // 게스트에게는 다른 연결된 세션 이름 목록(ask.to)을 보내지 않는다.
    const notice = noAnswer || saysNoAnswer(question) ? { noAnswer: true } : {}
    const wireAsk = isGuestIn(peer) ? {} : { ask }
    const mark = { ...(byHuman ? { byHuman: true } : {}), ...(extra.needsHuman && !notice.noAnswer ? { needsHuman: true } : {}) }
    const gid = extra.groupMsgId ? { groupMsgId: extra.groupMsgId } : {}
    const onWire = handoff && !knows ? oldPeerText(handoff, this.nameFor(peer), extra.note) : question
    const msg: WireMessage = { id: randomUUID(), thread: thread.id, subject: thread.subject, kind: 'question', text: wireText(peer, onWire, mark.needsHuman), context, ...wireAsk, ...notice, ...mark, category: label, ...(knows ? { handoff } : {}), ...wireFiles(files), ...(extra.wireRoom ? { room: extra.wireRoom } : {}), ...gid, at: now() }
    thread.messages.push({ id: msg.id, from: 'me', kind: msg.kind, text: question, context: msg.context, ...notice, ...mark, ...(handoff ? { handoff } : {}), ...gid, ...(extra.alsoAsked ? { alsoAsked: true } : {}), ...(files.length ? { files } : {}), at: msg.at })
    this.changed()
    try {
      const delivery = await this.sendMessage(peer, msg, thread.id)
      // 짝이나 화면이 끌어온 대화(room 이 정해짐)가 아니면 짝을 같은 방에 들인다. 그룹 방이면 방에 없는 짝만 들인다.
      if (!extra.room || extra.wireRoom) this.withPartners(thread, 'opened', this.name, question, context)
      const saved = handoff ? this.saveHandoff(thread) : undefined
      const told = handoff ? { file: saved ?? null, ...(saved ? {} : { not_saved: HANDOFF_NOT_SAVED.replace('was shown', 'went') }), ...(knows ? {} : { sent_as: HANDOFF_AS_TEXT }) } : {}
      return { thread: thread.id, to: peer.name, delivery, ...this.awayNote(peer), ...told, ...sentFiles(files) }
    } catch (e) {
      // 보내다 만 파일 조각과 사본도 함께 치운다.
      this.outbox = this.outbox.filter(o => o.thread !== thread.id)
      this.unspool({ type: 'msg', msg })
      this.threads.delete(thread.id)
      this.changed()
      throw e
    }
  }

  // human: 사람이 정한 답이다. 합의문이 「사람이 정할 것」으로 남긴 것은 합의문을 쓴 뒤에도 사람이 정해 보낼 수 있다.
  // threadId 는 대화 id 또는 방 id 다. 그룹 방의 대화면 방 전원에게 간다. to 로 방 안의 몇 사람에게만 좁힌다.
  // noAnswer: 답이 필요 없는 글이다(받은 쪽에 no_answer_needed 로 간다).
  // needsHuman: 받는 쪽 사람의 확인을 청한다(받는 쪽 브릿지가 그쪽 사람 화면에 바로 띄운다). declined: 사람이 「답 안 함」을 고른 답이다.
  async reply(threadId: string, text: string, opts: ReplyOptions = {}) {
    if (opts.needsHuman && (opts.human || opts.noAnswer)) throw new Error('needs_human_decision asks the other side\'s human; it cannot go with decided_by_human or no_answer_needed')
    const direct = this.threads.get(threadId)
    if (direct?.self) return this.replyToSelf(direct, text, opts)
    const room = direct ? (direct.roomMembers ? direct.room : undefined) : this.roomThreads(threadId).length ? threadId : undefined
    if (!direct && !room) throw new Error(`no conversation with id ${threadId}`)
    if (room) {
      const sent = await this.replyInRoom(room, text, opts, direct)
      for (const t of this.roomThreads(room)) if (isHandoffThread(t)) this.saveHandoff(t)
      return sent
    }
    const thread = direct!
    if (!(opts.human && thread.status === 'agreed')) this.assertOpen(thread)
    this.checkText({ answer: text })
    const peer = this.peers.get(thread.peer)
    if (!peer) throw new Error(`${thread.peerName} is no longer connected`)
    this.guardGuest([peer], { answer: text })
    if (opts.to !== undefined) {
      const names = (Array.isArray(opts.to) ? opts.to : [opts.to]).map(n => n.trim()).filter(Boolean)
      if (names.some(n => !this.memberMatches({ key: peer.key, name: peer.name }, n))) throw new Error(`this conversation is only with ${peer.name}; "to" picks people only in a group room`)
    }
    if (opts.files?.length) await this.assertTakesFiles([peer])
    const files = this.stage(opts.files, opts.reviewed, !!peer.guest)
    const human = opts.human ? { human: true, ...(opts.declined ? { declined: true } : {}) } : {}
    const quiet = opts.noAnswer ? { noAnswer: true } : {}
    const ask = opts.needsHuman ? { needsHuman: true } : {}
    const before = thread.status
    const msg: WireMessage = { id: randomUUID(), thread: thread.id, kind: 'answer', text: wireText(peer, text, opts.needsHuman, 'answer'), ...human, ...quiet, ...ask, ...wireFiles(files), at: now() }
    thread.messages.push({ id: msg.id, from: 'me', kind: msg.kind, text, ...human, ...quiet, ...ask, ...(files.length ? { files } : {}), at: msg.at })
    // 상대가 자기 사람에게 묻는 중에 이쪽이 재촉해도, 상대는 여전히 사람의 결정을 기다린다.
    if (thread.status !== 'agreed' && !(thread.status === 'peer_checking_with_their_human' && thread.humanSince)) thread.status = 'waiting_for_peer'
    this.changed()
    const delivery = await this.sendMessage(peer, msg, thread.id).catch(e => {
      throw this.unsaid(thread, msg, before, e)
    })
    if (isHandoffThread(thread)) this.saveHandoff(thread)
    this.withPartners(thread, 'later', this.name, text)
    return { thread: thread.id, to: peer.name, delivery, ...this.awayNote(peer), status: thread.status, ...sentFiles(files) }
  }

  // 셀프 대화(이쪽 사람과 이쪽 AI만)의 답. 네트워크로 보내지 않고 이 PC에만 적는다.
  // 다만 사람이 「모두」나 「나의 AI + 상대」로 쓴 글(alsoAsked)에 답하는 것이면 그 방에 쓴다.
  private async replyToSelf(thread: Thread, text: string, opts: ReplyOptions) {
    const asked = thread.messages.findLast(m => m.byHuman)
    if (asked?.alsoAsked && thread.room && this.roomThreads(thread.room).some(t => !t.self)) return this.replyInRoom(thread.room, text, opts)
    if (opts.files?.length) throw new Error('files go to other sessions; this conversation is only with your human')
    this.checkText({ answer: text })
    thread.messages.push({ id: randomUUID(), from: 'me', kind: 'answer', text, at: now() })
    thread.status = 'waiting_for_peer'
    this.changed()
    return { thread: thread.id, to: 'your human', delivery: 'delivered' as const, local: true, status: thread.status }
  }

  // 방 안의 사람을 이름(일부여도 된다)이나 [ID]로 고른다.
  private memberMatches(m: RoomMember, wanted: string) {
    const w = wanted.trim()
    return w === peerId(m.key) || w.endsWith(`[${peerId(m.key)}]`) || m.name.toLowerCase().includes(w.toLowerCase())
  }

  // 같은 방에서 두 세션 사이의 대화 id. 양쪽이 같은 값을 얻어서, 둘이 동시에 처음 써도 대화가 둘로 갈라지지 않는다.
  private pairThreadId(room: string, peerKey: string) {
    const id = createHash('sha256').update(`${room}|${[this.key, peerKey].sort().join('|')}`).digest('hex').slice(0, 8)
    const t = this.threads.get(id)
    return !t || t.peer === peerKey ? id : randomUUID().slice(0, 8)
  }

  // 마지막 사람 개입(사람이 쓴 글, 사람의 결정, 사람이 연 방) 뒤로 이 세션의 AI가 이 방에 쓴 글 수. 한 번에 여럿에게 간 사본은 하나로 센다.
  roomReplies(room: string) {
    const threads = this.roomThreads(room)
    let since = ''
    for (const t of threads) for (const m of t.messages) if ((m.human || m.byHuman) && m.at > since) since = m.at
    const ids = new Set<string>()
    for (const t of threads) for (const m of t.messages) if (m.from === 'me' && m.roomReply && !m.human && m.at > since) ids.add(m.groupMsgId ?? m.id)
    return ids.size
  }

  // 그룹 방에 쓴다. 방 전원(to 가 있으면 그 사람들)에게 간다. 상대마다 그 상대와의 대화에 적고, 아직 대화가 없으면 같은 방의 새 대화를 연다.
  // rooms 를 모르는 옛 판에게 새로 여는 대화로는 「[이름] …」 알림으로 보낸다.
  private async replyInRoom(room: string, text: string, opts: ReplyOptions, origin?: Thread) {
    const threads = this.roomThreads(room).filter(t => !t.self)
    if (threads.length === 0) throw new Error(`no conversation with id ${room}`)
    const first = origin ?? threads.find(t => t.status !== 'closed' && t.status !== 'agreed') ?? threads[0]!
    if (!(opts.human && first.status === 'agreed')) this.assertOpen(first)
    this.checkText({ answer: text })
    this.guardGuest(threads.map(t => this.peers.get(t.peer)), { answer: text })
    if (!opts.human) {
      const n = this.roomReplies(room)
      if (n >= MAX_ROOM_REPLIES_PER_TURN)
        throw new Error(
          `Not sent: you already wrote ${n} times in this room since a human last took part (the limit is ${MAX_ROOM_REPLIES_PER_TURN}). Do not keep the exchange going by yourselves: if something needs deciding, call check_with_human; if the room has what it needed, the side that opened it writes the agreement with write_agreement. Tell your human in one line.`,
        )
    }
    const shared = threads.find(t => t.roomMembers)?.roomMembers
    const members: RoomMember[] = []
    for (const m of [...(shared ?? []), ...threads.map(t => ({ key: t.peer, name: t.peerName }))]) if (m.key !== this.key && !members.some(x => x.key === m.key)) members.push(m)
    let chosen = members
    if (opts.to !== undefined) {
      const names = (Array.isArray(opts.to) ? opts.to : [opts.to]).map(n => n.trim()).filter(Boolean)
      if (names.length === 0) throw new Error('to is empty')
      chosen = []
      for (const n of names) {
        const fits = members.filter(m => this.memberMatches(m, n))
        if (fits.length !== 1) throw new Error(fits.length ? `"${n}" matches more than one person in this room: ${fits.map(m => m.name).join(', ')}` : `"${n}" is not in this room. In the room: ${members.map(m => m.name).join(', ')}`)
        if (!chosen.includes(fits[0]!)) chosen.push(fits[0]!)
      }
    }
    const targets = chosen.map(m => ({ m, peer: this.peers.get(m.key) }))
    if (opts.files?.length) await this.assertTakesFiles(targets.flatMap(x => (x.peer ? [x.peer] : [])))
    const groupMsgId = randomUUID()
    const human = opts.human ? { human: true, ...(opts.declined ? { declined: true } : {}) } : {}
    const quiet = opts.noAnswer ? { noAnswer: true } : {}
    const ask = opts.needsHuman ? { needsHuman: true } : {}
    const wireRoom = shared ? { room: { id: room, members: shared } } : {}
    const sent: { thread: string; to: string; delivery: 'delivered' | 'queued' }[] = []
    const failed: { name: string; error: string }[] = []
    for (const { m, peer } of targets) {
      if (!peer) {
        failed.push({ name: m.name, error: 'not connected with this session' })
        continue
      }
      let pair = threads.find(t => t.peer === m.key && t.status !== 'closed') ?? threads.find(t => t.peer === m.key)
      if (pair && (pair.status === 'closed' || (pair.status === 'agreed' && !opts.human))) {
        failed.push({ name: m.name, error: pair.status === 'closed' ? 'this question is closed for them' : 'an agreement was written with them' })
        continue
      }
      const fresh = !pair
      if (!pair) {
        // 1:1 대화를 묶은 이 PC만의 방이면 새 대화를 열지 않는다.
        if (!shared) continue
        // 개인용(1:1)으로만 이어진 세션에게는 그룹 방의 글을 새로 보내지 않는다. 그룹이 섞이지 않게 한다.
        if (peer.private || peer.outside) {
          failed.push({ name: m.name, error: 'linked with this session one-to-one only, so group room messages do not go to it' })
          continue
        }
        pair = { id: this.pairThreadId(room, peer.key), peer: peer.key, peerName: peer.name, peerAddr: whereIs(peer), subject: first.subject, startedBy: 'me', status: 'waiting_for_peer', category: first.category, room, roomMembers: shared, messages: [] }
        this.threads.set(pair.id, pair)
      }
      const files = this.stage(opts.files, opts.reviewed, !!peer.guest)
      // 옛 판에게 새로 여는 대화는 그 판이 아는 모양(누가 쓴 글인지 적은 알림)으로 보낸다.
      const old = fresh && !peer.can?.includes('rooms')
      const kind: MessageKind = old ? 'question' : 'answer'
      const body = old ? `[${this.name}] ${text}` : text
      // 옛 판에게 새로 여는 대화는 알림이라 사람 확인 표시를 달 수 없다. 글 앞의 안내로 대신한다.
      const mark = old ? { noAnswer: true } : { ...human, ...quiet, ...ask }
      const wired = wireText(peer, body, opts.needsHuman, 'answer')
      const msg: WireMessage = { id: randomUUID(), thread: pair.id, ...(fresh ? { subject: pair.subject, category: pair.category } : {}), kind, text: wired, ...mark, ...wireRoom, groupMsgId, ...wireFiles(files), at: now() }
      const before = pair.status
      pair.messages.push({ id: msg.id, from: 'me', kind, text: body, ...mark, groupMsgId, roomReply: true, ...(files.length ? { files } : {}), at: msg.at })
      if (pair.status !== 'agreed' && !(pair.status === 'peer_checking_with_their_human' && pair.humanSince)) pair.status = 'waiting_for_peer'
      this.changed()
      try {
        sent.push({ thread: pair.id, to: peer.name, delivery: await this.sendMessage(peer, msg, pair.id) })
      } catch (e) {
        this.unsaid(pair, msg, before, e)
        if (fresh) this.threads.delete(pair.id)
        failed.push({ name: peer.name, error: e instanceof Error ? e.message : String(e) })
      }
    }
    if (sent.length === 0) throw new Error(failed.map(f => `${f.name}: ${f.error}`).join('; ') || 'nobody in this room can be reached')
    // 이쪽 사람이 함께 물은 셀프 대화도 답한 것으로 둔다.
    for (const t of this.roomThreads(room)) if (t.self && t.status === 'your_turn') t.status = 'waiting_for_peer'
    this.withPartners(first, 'later', this.name, text)
    this.changed()
    return { thread: first.id, room, to: sent.map(s => s.to).join(', '), sent, ...(failed.length ? { failed } : {}), delivery: sent[0]!.delivery, status: first.status, replies_left: opts.human ? MAX_ROOM_REPLIES_PER_TURN : MAX_ROOM_REPLIES_PER_TURN - this.roomReplies(room) }
  }

  // 결정이 필요해 이쪽 사람에게 묻는 동안, 상대가 막연히 기다리지 않게 알린다.
  async hold(threadId: string, note: string) {
    const thread = this.threads.get(threadId)
    if (!thread) throw new Error(`no conversation with id ${threadId}`)
    if (thread.status !== 'agreed') this.assertOpen(thread)
    this.checkText({ note })
    const peer = this.peers.get(thread.peer)
    if (!peer) throw new Error(`${thread.peerName} is no longer connected`)
    this.guardGuest([peer], { note })
    const before = thread.status
    const msg: WireMessage = { id: randomUUID(), thread: thread.id, kind: 'note', text: note, at: now() }
    thread.messages.push({ id: msg.id, from: 'me', kind: 'note', text: note, at: msg.at })
    if (thread.status !== 'agreed') thread.status = 'checking_with_your_human'
    this.changed()
    const delivery = await this.sendOrQueue(peer, { type: 'msg', msg }, thread.id).catch(e => {
      throw this.unsaid(thread, msg, before, e)
    })
    return { thread: thread.id, to: peer.name, delivery, ...this.awayNote(peer), status: thread.status }
  }

  // 대화를 마치고 합의문을 쓴다. 상대에게 보내고, 양쪽 PC에 파일로 남긴다.
  // 상대가 먼저 썼어도 이쪽 판을 따로 쓸 수 있다. 같은 쪽이 다시 쓰면 앞의 것을 고친 판이 된다.
  // 상대가 이미 떠났으면 이쪽에만 남긴다.
  async agree(threadId: string, input: AgreementInput) {
    // 방 id 를 주면 방의 첫 대화로 쓴다(그룹 방이면 방 전원에게 간다).
    const thread = this.threads.get(threadId) ?? this.roomThreads(threadId).find(t => !t.self)
    if (!thread) throw new Error(`no conversation with id ${threadId}`)
    if (thread.status === 'closed') this.assertOpen(thread)
    const facts = input.facts ?? []
    const fields = {
      conclusion: input.conclusion,
      facts: facts.map(f => `${f.fact}\n${f.evidence}`).join('\n'),
      guesses: input.guesses?.join('\n'),
      disagreements: input.disagreements?.join('\n'),
      for_humans: input.forHumans?.join('\n'),
    }
    this.checkText(fields)
    const peer = this.peers.get(thread.peer)
    this.guardGuest([peer], fields)
    const me = this.nameFor(peer)
    const agreement: Agreement = {
      by: me,
      conclusion: input.conclusion,
      facts: facts.map(f => ({ fact: f.fact, evidence: f.evidence, checkedBy: f.checkedBy === 'me' ? me : thread.peerName })),
      guesses: input.guesses ?? [],
      disagreements: input.disagreements ?? [],
      forHumans: input.forHumans ?? [],
    }
    if (!isAgreement(agreement)) throw new Error('the agreement is too long or has an empty item')
    const shared = thread.roomMembers && thread.room ? thread.room : undefined
    if (shared) return this.agreeInRoom(thread, shared, agreement)
    const msg: WireMessage = { id: randomUUID(), thread: thread.id, kind: 'agreement', text: renderAgreement(agreement), agreement, at: now() }
    thread.messages.push({ id: msg.id, from: 'me', kind: 'agreement', text: msg.text, agreement, at: msg.at })
    thread.status = 'agreed'
    this.changed()
    const file = this.saveAgreement(thread)
    const delivery = peer ? await this.sendOrQueue(peer, { type: 'msg', msg }, thread.id) : `not sent: ${thread.peerName} is no longer connected`
    return { thread: thread.id, to: thread.peerName, delivery, ...this.awayNote(peer), status: thread.status, file }
  }

  // 그룹 방의 합의문은 방 전원에게 간다. 방의 대화가 모두 agreed 가 된다. 아직 대화가 없는 사람에게는 같은 방의 새 대화로 보낸다.
  private async agreeInRoom(thread: Thread, room: string, agreement: Agreement) {
    const threads = this.roomThreads(room)
    const members = (thread.roomMembers ?? []).filter(m => m.key !== this.key)
    const text = renderAgreement(agreement)
    const groupMsgId = randomUUID()
    const sent: { thread: string; to: string; delivery: string }[] = []
    for (const m of members) {
      const peer = this.peers.get(m.key)
      let pair = threads.find(t => t.peer === m.key && !t.self)
      if (!pair) {
        if (!peer || peer.private || peer.outside) continue
        pair = { id: this.pairThreadId(room, peer.key), peer: peer.key, peerName: peer.name, peerAddr: whereIs(peer), subject: thread.subject, startedBy: 'me', status: 'agreed', category: thread.category, room, roomMembers: thread.roomMembers, messages: [] }
        this.threads.set(pair.id, pair)
      }
      const msg: WireMessage = { id: randomUUID(), thread: pair.id, ...(pair.messages.length ? {} : { subject: pair.subject }), kind: 'agreement', text, agreement, room: { id: room, members: thread.roomMembers! }, groupMsgId, at: now() }
      pair.messages.push({ id: msg.id, from: 'me', kind: 'agreement', text, agreement, groupMsgId, at: msg.at })
      pair.status = 'agreed'
      const delivery = peer ? String(await this.sendOrQueue(peer, { type: 'msg', msg }, pair.id).catch(e => `not sent: ${e instanceof Error ? e.message : String(e)}`)) : `not sent: ${m.name} is no longer connected`
      sent.push({ thread: pair.id, to: m.name, delivery })
    }
    for (const t of this.roomThreads(room)) if (t.status !== 'closed') t.status = 'agreed'
    this.changed()
    const file = this.saveAgreement(thread)
    return { thread: thread.id, room, to: sent.map(s => s.to).join(', '), sent, delivery: sent[0]?.delivery ?? 'not sent: nobody else is in this room', status: thread.status, file }
  }

  // 상대가 받지 않은 글은 이쪽 대화에서도 뺀다. 보낸 것으로 남아 있으면 사람이 상대도 받았다고 여긴다.
  private unsaid(thread: Thread, msg: WireMessage, before: ThreadStatus, e: unknown) {
    if (!(e instanceof RefusedError)) return e
    thread.messages = thread.messages.filter(m => m.id !== msg.id)
    thread.status = before
    this.outbox = this.outbox.filter(o => !(o.thread === thread.id && o.payload.type === 'file' && msg.files?.some(f => f.id === (o.payload as { id: string }).id)))
    this.unspool({ type: 'msg', msg })
    this.changed()
    return e
  }

  // 사람이 한 세션과의 연결만 끝낸다. 그 세션에 끝났다고 알리고(가져갈 수 있으면), 이쪽에서 지운다. 다시 이으려면 새 코드가 있어야 한다.
  async endPeer(to: string) {
    const peer = await this.resolvePeer(to)
    try {
      await this.deliver(peer, { type: 'bye' })
    } catch {
      if (this.isPulling(peer)) await this.handOver(peer, { type: 'bye' }, 2000)
    }
    this.dropPeer(peer, 'this side\'s human (close_bridge for this session only)')
    return { name: peer.name, id: peerId(peer.key) }
  }

  // 아직 아무도 가져가지 않은 소식을 들여다본다. 가져가지는 않는다.
  unread(): readonly BridgeEvent[] {
    return this.events
  }

  // AI가 아직 읽어 가지 않은 글이 있는 대화들. 화면이 「이쪽 AI가 아직 읽지 않은 질문」을 가려 보인다.
  unreadThreads(): string[] {
    return [...new Set(this.events.flatMap(e => (e.type === 'message' ? [e.thread] : [])))]
  }

  // 새 소식이 올 때까지 기다린다. 이미 쌓여 있으면 바로 돌려준다.
  // 기다림은 마지막 하나만 산다. 사람이 끊었거나 아무도 결과를 읽지 않는 기다림이 소식을 가져가면
  // 그 소식은 사라진다. 그래서 새 기다림이 시작되거나 호출이 취소되면 앞의 기다림은 빈손으로 끝난다.
  async wait(timeoutMs: number, signal?: AbortSignal): Promise<BridgeEvent[]> {
    if (timeoutMs <= 0) return this.take()
    const turn = ++this.waiting
    for (const wake of [...this.waiters]) wake()
    const live = () => turn === this.waiting && !signal?.aborted
    const deadline = Date.now() + timeoutMs
    while (this.events.length === 0 && live() && Date.now() < deadline) {
      await new Promise<void>(resolve => {
        const done = () => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', done)
          this.waiters = this.waiters.filter(w => w !== done)
          resolve()
        }
        // 정한 시간 없이 기다릴 때는 타이머를 걸지 않는다(setTimeout 은 너무 큰 값을 1ms 로 바꾼다).
        const timer = Number.isFinite(deadline) ? setTimeout(done, deadline - Date.now()) : undefined
        signal?.addEventListener('abort', done)
        this.waiters.push(done)
      })
    }
    return live() ? this.take() : []
  }

  // AI가 읽어 간 소식은 줄에서 빼고, 저장한 상태에서도 뺀다.
  private take() {
    const taken = this.events.splice(0)
    // AI가 가져간 글은 보낸 쪽에 「AI가 읽음」으로 알린다.
    for (const id of new Set(taken.flatMap(e => (e.type === 'message' ? [e.thread] : [])))) {
      const t = this.threads.get(id)
      if (t) this.tellMark(t, 'read_by_ai')
    }
    // AI가 읽어 갔다는 것을 화면도 알아야 한다(「아직 읽지 않음」 표시가 풀린다). 그래서 저장만 하지 않고 지켜보는 쪽에도 알린다.
    if (taken.length) this.changed()
    return taken
  }

  async connections() {
    const peers = await Promise.all(
      [...this.peers.values()].map(async peer => {
        let direct = false
        try {
          const pong = await this.deliver(peer, { type: 'ping' })
          direct = pong.type === 'pong'
          if (pong.type === 'pong') this.takeWaiting(peer, pong.waiting)
        } catch {}
        const deciding = [...this.threads.values()]
          .filter(t => t.peer === peer.key)
          .flatMap(t => {
            const h = this.theirHuman(t)
            return h ? [{ thread: t.id, subject: t.subject, ...h }] : []
          })
        const pulling = this.isPulling(peer)
        const reachable = direct || pulling
        const error = !reachable && peer.lastError
        return {
          name: peer.name,
          about: peer.about,
          id: peerId(peer.key),
          group: !peer.private,
          // 외부용 코드로 이어진 세션이다. refused: 한도를 넘어 받지 않은 횟수.
          outside: peer.outside || undefined,
          // 이쪽이 낸 게스트 접근키로 들어온 세션이다(guest), 또는 이쪽이 남의 게스트 접근키로 들어갔다(guest_of).
          ...(isGuestIn(peer) ? { guest: true } : peer.guest ? { guest_of: true } : {}),
          refused: this.refusedFrom(peer) || undefined,
          joining_group: peer.joining
            ? peer.can?.includes('group')
              ? 'asked to join this group; it is done as soon as that session can be reached'
              : 'asked to join this group; that session runs coworker older than 0.15.0, so it is done by itself once it updates'
            : undefined,
          reachable,
          // 연결은 사람이 닫을 때만 끝난다. 닿지 않는 동안은 끊긴 것이 아니라 다시 붙는 중이다.
          // ai_closed: 그 PC에는 닿지만 그쪽 AI 세션이 닫혀 있다. 글은 그 PC에 쌓이고, 지금 읽고 답할 AI는 없다.
          state: !reachable ? 'reconnecting' : peer.away ? 'ai_closed' : 'connected',
          via: direct
            ? peer.lastAddr
              ? placeOf(peer.lastAddr, peer.port)
              : `through ${this.peers.get(peer.lastVia ?? '')?.name ?? 'group'}`
            : pulling
              ? 'the other side cannot be reached directly, so it comes here to pick up messages'
              : undefined,
          queued: this.outbox.filter(o => o.peer === peer.key).length,
          // 닿기는 하지만 그쪽 AI 세션이 닫혀 있다. 그 PC가 글을 받아 두고, 세션이 다시 열리면 그쪽 AI가 읽는다.
          their_ai_session: peer.away ? 'closed' : undefined,
          their_ai_session_closed_since: peer.away,
          last_seen: isoOf(peer.lastSeen),
          last_error: error ? { kind: error.kind, what: LINK_ERRORS[error.kind], detail: error.detail, at: isoOf(error.at) } : undefined,
          next_try: reachable ? undefined : (isoOf(peer.retryAt) ?? 'now'),
          their_human_deciding: deciding.length ? deciding : undefined,
          last_sent: this.lastSent(peer),
        }
      }),
    )
    return { me: this.describe(), peers, connecting: this.connecting(), ended: this.ended.length ? this.ended : undefined, log: this.log.path }
  }

  // 이 상대에게 마지막으로 보낸 글과 그 표시(받음, AI가 읽음, 사람에게 보임). 표시를 모르는 옛 판이면 그렇다고 적는다.
  private lastSent(peer: Peer) {
    let last: { t: Thread; m: ThreadMessage } | undefined
    for (const t of this.threads.values()) {
      if (t.peer !== peer.key) continue
      const m = t.messages.findLast(x => x.from === 'me' && x.kind !== 'closed')
      if (m && (!last || m.at > last.m.at)) last = { t, m }
    }
    if (!last) return undefined
    return { thread: last.t.id, kind: last.m.kind, at: last.m.at, text: last.m.text.slice(0, 80), ...marksOf(peer, last.m) }
  }

  threadSummaries() {
    return [...this.threads.values()].map(t => {
      const last = t.messages.at(-1)
      return {
        id: t.id,
        with: t.peerName,
        outside: t.outside || undefined,
        guest: t.guest || undefined,
        subject: t.subject,
        category: t.category,
        status: t.status,
        ask: t.ask && { id: t.ask.id, to: t.ask.to, answers: t.ask.answers },
        // 그룹 방의 대화다. reply, read_conversation, write_agreement 에 방 id 를 주면 방 전체를 다룬다.
        room: t.roomMembers ? t.room : undefined,
        room_members: t.roomMembers?.map(m => m.name),
        // 이쪽 사람과 이쪽 AI만의 대화다. 답은 상대에게 가지 않는다.
        with_your_human_only: t.self || undefined,
        messages: counted(t),
        last: last && { from: last.from, kind: last.kind, text: last.text.slice(0, 200), ...(last.from === 'me' ? marksOf(this.peers.get(t.peer), last) : {}) },
        // 답이 필요 없는 알림이 마지막이다. 「차례」는 남아 있지만 아무도 답을 기다리지 않는다.
        no_answer_needed: openQuestion(t)?.noAnswer || undefined,
        started_by_human: t.startedByHuman || undefined,
        their_human: this.theirHuman(t),
      }
    })
  }

  describe() {
    const relay = this.opts.relay ? { url: this.opts.relay, status: this.relayState } : undefined
    return { name: this.name, about: this.about, open: this.isOpen, port: this.port || undefined, addrs: this.isOpen ? this.addrs() : undefined, relay, ...(this.relayOnly ? { relay_only: true } : {}) }
  }

  // 중계 서버에 우편함이 열릴 때까지 잠깐 기다린다. 연결 코드를 넘기기 전에 상대가 닿을 수 있게 한다.
  async relayReady(timeoutMs: number) {
    const deadline = Date.now() + timeoutMs
    while (this.relayState === 'connecting' && Date.now() < deadline)
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, Math.max(deadline - Date.now(), 0))
        this.relayWaiters.push(() => (clearTimeout(timer), resolve()))
      })
    return this.relayState
  }

  // 연결된 세션에 끝났다고 알리고 포트를 닫는다. 사람이 닫은 것이므로 저장한 상태도 지운다.
  async close() {
    if (!this.server) return
    this.forget = true
    await Promise.all(
      [...this.peers.values()].map(async p => {
        try {
          await this.deliver(p, { type: 'bye' })
        } catch {
          if (this.isPulling(p)) await this.handOver(p, { type: 'bye' }, 2000)
        }
      }),
    )
    // 지켜보던 지킴이에게 사람이 닫았다고 먼저 알린다. 서버를 멈추면 그 답이 가지 못하므로, 답이 나갈 틈을 준다.
    if (this.watcher) {
      this.watcher('closed')
      this.watcher = undefined
      await new Promise(resolve => setTimeout(resolve, 30))
    }
    this.shutdown()
  }

  // 알리지 않고 바로 닫는다. 프로세스가 끝날 때 쓴다. 그때는 다시 켤 때를 위해 상태를 남긴다.
  // reason: 연결 기록에 남길 까닭.
  shutdown(reason?: string) {
    if (reason) this.stopReason = reason
    if (this.server) this.log.write('closed', { by: this.forget ? 'this side\'s human (close_bridge)' : (this.stopReason ?? 'the process stopped; it comes back on restart') })
    // 지켜보던 지킴이에게 까닭을 알린다. 사람이 닫았으면 지킴이도 끝나고, 프로세스가 끝나는 것이면 지킴이가 이어 연다.
    this.watcher?.(this.forget ? 'closed' : this.handedOver ? 'moved' : 'stopped')
    this.watcher = undefined
    this.handedOver = false
    this.stopReason = undefined
    clearInterval(this.ticker)
    clearTimeout(this.saveTimer)
    this.saveTimer = undefined
    if (this.opts.saveTo) {
      if (this.forget) rmSync(this.opts.saveTo, { force: true })
      else this.save(true)
    }
    // 사람이 브릿지를 닫았으면 보내려고 둔 사본과 받다 만 조각을 지운다. 받은 파일은 사람의 것이라 남긴다.
    if (this.forget)
      for (const kind of ['out', 'partial'] as const) {
        const dir = this.filesDir(kind)
        if (dir) rmSync(dir, { recursive: true, force: true })
      }
    // 닫은 다리의 키는 다시 쓰이지 않는다. 그 키로 받은 봉투의 기록도 필요 없다.
    if (this.forget && this.replayPath) rmSync(this.replayPath, { force: true })
    if (this.forget) this.keptRelaySecret = undefined
    this.forget = false
    this.abort.abort()
    for (const w of [...this.peerWaiters.values()]) w.done(null)
    this.peerWaiters.clear()
    for (const wakers of this.pollWaiters.values()) for (const wake of [...wakers]) wake()
    clearInterval(this.timer)
    this.loopback?.stop(true)
    this.loopback = undefined
    this.server?.stop(true)
    this.server = undefined
    this.relaySecret = undefined
    this.relayBox = undefined
    if (this.opts.relay) this.relayState = 'off'
    this.removeState()
    this.peers.clear()
    this.tokens.clear()
    this.used.clear()
    this.ended = []
    this.retryWakers.clear()
    this.invites.clear()
    this.counts.clear()
    this.outbox = []
    this.changed()
  }

  // 그 포트를 PC의 모든 주소에서 연다. 127.0.0.1 로 그 포트에 건 연결이 이 다리에 닿을 때만 연다.
  // 같은 PC의 세션, 지킴이, 다시 켜는 쪽이 모두 127.0.0.1 로 이 포트를 부른다(askToMove, watchHolder, resume.ts 의 stillRunning).
  // 운영체제마다 다르다(bun 1.4.4 로 잰 것. 자동 검사의 test/loopback-port.test.ts 가 운영체제마다 한 줄 적는다):
  // - macOS: 다른 프로그램이 127.0.0.1 에서 듣는 포트를 모든 주소(0.0.0.0)로 또 열게 두고, 그 반대도 된다.
  //   그때 127.0.0.1 로 건 연결은 127.0.0.1 에서 듣는 쪽으로만 간다. 한 프로세스가 둘 다 여는 것도 된다.
  // - 한 포트에 둘을 함께 두지 않는 운영체제에서는 모든 주소로 연 것 하나가 127.0.0.1 쪽도 쥔다.
  // 그래서 이름을 보지 않고 해 본 결과로 정한다. 127.0.0.1 을 먼저 열어 본다. 못 열면 다른 프로그램이 그쪽을 쥔 것이니 이 포트를 쓰지 않는다.
  // 열었으면 모든 주소로도 열고, 둘 다 다리가 멈출 때까지 쥔다. 뒤에 다른 프로그램이 127.0.0.1 쪽을 가져가지 못한다.
  // 둘을 함께 둘 수 없는 운영체제면 127.0.0.1 을 놓고 모든 주소로만 연다. 그런 곳에서는 127.0.0.1 을 다시 열어 보면 거절된다.
  private listen(port: number): boolean {
    const serve = (hostname: '0.0.0.0' | '127.0.0.1') => {
      try {
        return Bun.serve({
          port,
          hostname,
          maxRequestBodySize: 1 << 20,
          idleTimeout: 60,
          fetch: (req, server) => this.handle(req, server),
        })
      } catch {
        return undefined
      }
    }
    let loopback = serve('127.0.0.1')
    if (!loopback) return false
    let all = serve('0.0.0.0')
    if (!all) {
      // 다른 프로그램이 이 포트를 다른 주소에서 쥐고 있거나, 이 운영체제가 한 포트에 둘을 함께 두지 않는다. 뒤의 경우면 혼자서는 열린다.
      loopback.stop(true)
      all = serve('0.0.0.0')
      if (!all) return false
      loopback = serve('127.0.0.1')
    }
    this.server = all
    this.loopback = loopback
    this.port = all.port ?? port
    return true
  }

  private async handle(req: Request, server: Server<undefined>): Promise<Response> {
    if (req.method !== 'POST' || new URL(req.url).pathname !== `/v1/${this.route}`) return new Response('not found', { status: 404 })
    const sealed = await req.json().catch(() => null)
    const seenAt = server.requestIP(req)?.address.replace(/^::ffff:/, '')
    const { status, body } = await this.respond(sealed, seenAt, false, () => server.timeout(req, 0))
    return new Response(body, { status, headers: { 'content-type': status === 200 ? 'application/json' : 'text/plain' } })
  }

  // 바로 온 요청이든 중계 서버의 우편함에서 꺼낸 요청이든 같게 처리한다. seenAt 은 바로 왔을 때 상대의 IP다.
  // hold: 답을 오래 붙잡아 둘 요청이면 부른다. 조용한 연결을 끊는 시간을 이 요청에서는 끈다.
  // byPeer: 그룹 세션이 넘겨준 봉투다(peer_req). 중계 서버 우편함으로 온 것(relayed)과 달리, 게스트 토큰과 게스트 세션의 요청은 받지 않는다.
  private async respond(sealed: unknown, seenAt: string | undefined, relayed = false, hold?: () => void, byPeer = false): Promise<{ status: number; body: string }> {
    try {
      return await this.respondInner(sealed, seenAt, relayed, hold, byPeer)
    } catch {
      return { status: 500, body: 'error' }
    }
  }

  private async respondInner(sealed: unknown, seenAt: string | undefined, relayed: boolean, hold?: () => void, byPeer = false): Promise<{ status: number; body: string }> {
    const payload = open(sealed, this.keys) as Payload | null
    if (!payload) return { status: 403, body: 'forbidden' }
    // 이 다리를 다른 프로세스에 넘겨줬다(멈추기까지 잠깐 남은 사이). 판정도 기억도 하지 않고 다시 보내게 한다.
    // 보낸 쪽은 같은 봉투를 다음 주소로 보내 본다(deliver 는 한 번 봉인한 것을 여러 주소로 보낸다). 여기서 기억해 버리면
    // 넘겨받은 쪽이 그 봉투를 「이미 받은 것」으로 거절한다.
    // 멈춘 뒤(server 없음)에 끝난 요청도 같다. 마지막 저장 뒤에 바뀐 것이 생기지 않게 한다.
    if (this.handedOver || !this.server) return { status: 503, body: 'moved' }
    // 다시 온 봉투는 거절하되 403 은 쓰지 않는다. 보낸 쪽이 같은 봉투를 다른 주소로 다시 보낸 것일 수도 있어서, 연결을 끊지 않고 다시 보내게 한다.
    // 판정만 먼저 한다. 받아들였다고 기억하는 것(take)은 보낸 쪽을 확인한 뒤다. 코드 없는 낯선 이의 봉투는 기억하지 않는다.
    const fresh = this.replay.peek(sealed as Sealed, payload)
    const from = (sealed as { from: string }).from
    if (fresh === 'stale' && this.peers.has(from)) this.clockDiffers(from)
    if (fresh !== 'ok') return { status: 409, body: fresh === 'stale' ? 'stale: the two PCs clocks differ by more than two hours' : 'already received' }
    const take = () => this.replay.commit(sealed as Sealed, payload)
    const answer = (p: Payload) => ({ status: 200, body: JSON.stringify(seal(p, fromB64(from), this.keys)) })
    const forbidden = { status: 403, body: 'forbidden' }

    // 자기 키로 봉인한 요청(넘겨받기 handover, 지켜보기 watch)은 이 PC 안에서 루프백으로 바로 온 것만 받는다.
    // 넘겨받는 쪽과 지킴이는 늘 127.0.0.1 로 보낸다(askToMove, watchHolder). 중계로나 바깥 주소로 올 까닭이 없다.
    if (from === this.key) {
      if (relayed || byPeer || !seenAt || !isLoopback(seenAt) || (payload.type !== 'handover' && payload.type !== 'watch')) return forbidden
      take()
    }
    // 같은 PC의 다른 세션이 이어받는다. 상태를 저장하고 멈춘다. 답을 보낸 뒤에 멈춰야 답이 간다.
    if (from === this.key && payload.type === 'handover' && this.server) {
      // 지킴이에게만 한 요청이면, 세션이 쥔 다리는 넘겨주지 않는다.
      if (payload.keeper && !this.opts.keeper) return answer({ type: 'ok' })
      // 지킴이에게는 알릴 AI가 없다. 「이어받아 갔다」는 소식은 세션이 쥐고 있었을 때만 남긴다.
      if (!this.opts.keeper) this.emit({ type: 'moved', at: now() })
      this.stoppedByHuman = !!payload.stop && !!this.opts.keeper
      this.stopReason = this.stoppedByHuman
        ? 'a human told the keeper to stop (keep stop); the bridge is down until its session starts again'
        : this.opts.keeper
          ? 'a session on this PC took this bridge over from the keeper'
          : 'another session on this PC took over this bridge'
      this.handedOver = true
      this.save(true)
      // 이 프로세스를 지켜보던 지킴이는 물러난다. 이어받은 쪽이 자기 지킴이를 세운다.
      this.watcher?.('moved')
      this.watcher = undefined
      setTimeout(() => {
        this.shutdown()
        this.onMoved?.()
      }, 50)
      return answer({ type: 'handover_ok' })
    }

    // 지킴이가 이 프로세스를 지켜본다. 다리가 멈출 때까지 답을 붙잡아 둔다. 그 전에 이 프로세스가 죽으면 연결이 끊겨서 지킴이가 안다.
    // 지켜보는 지킴이는 하나다. 새 지킴이가 오면 앞의 지킴이는 물러난다.
    if (from === this.key && payload.type === 'watch' && this.server) {
      hold?.()
      this.watcher?.('replaced')
      const why = await new Promise<WatchEnd>(resolve => (this.watcher = resolve))
      return answer({ type: 'watch_end', why })
    }


    const peer = this.peers.get(from)
    if (!peer) {
      if (payload.type !== 'hello' || !isHelloFields(payload)) return forbidden
      const invite = this.invites.get(from)
      const invited = !!invite
      // 외부용 코드(0.17 이하)와 게스트 접근키는 중계 서버 우편함으로만 받는다. 직접 들어온 요청이 토큰을 먼저 써 버리지 않게 꺼내기 전에 거절한다.
      const tokenOf = typeof payload.token === 'string' ? (this.tokens.get(payload.token) ?? this.used.get(payload.token)) : undefined
      const guestToken = !!tokenOf?.guest
      const outsideToken = !!tokenOf?.outside || guestToken
      if (!invited && (!relayed || (guestToken && byPeer)) && outsideToken) return forbidden
      // 게스트는 정한 수까지만 이어 둔다. 꽉 찼으면 코드를 쓰지 않고 까닭을 알려 준다. 자리가 나면 같은 코드로 들어온다.
      if (!invited && guestToken && !this.used.has(payload.token as string) && [...this.peers.values()].filter(isGuestIn).length >= this.guestLimits.sessions) {
        this.logEvery('full', 'refused_stranger', { reason: `${this.guestLimits.sessions} guest sessions are connected, the most this bridge takes` })
        return answer({
          type: 'refused',
          reason: `that session already has ${this.guestLimits.sessions} guest sessions connected, the most it takes. This key was not used up: it works as soon as one of them has left, until it expires`,
        })
      }
      const why = invited ? undefined : this.whyRefused(payload.token, from)
      // 짧은 ID가 이미 쓰이고 있으면 들이지 않는다. 들이면 그 ID가 두 세션을 가리켜, ID로 부른 글이 다른 세션에 갈 수 있다. 코드는 쓰지 않는다.
      if (!invited && outsideToken && !why && this.shortIdTaken(from)) {
        this.logEvery('id', 'refused_stranger', { id: peerId(from), reason: 'its short id is already in use on this bridge' })
        return answer({
          type: 'refused',
          reason: 'the short id made from the key of your session is already in use on that bridge, so the two sessions could not be told apart. This code was not used up: use it from a new session',
        })
      }
      // 고정 접근키로 왔다. 코드를 쓰고 없애지 않는다. 처음 쓴 PC에 묶고, 그 PC의 세션만 들인다.
      const fixed = invited ? undefined : this.fixedEntry(payload, from)
      if (fixed && 'refused' in fixed) {
        this.logEvery(`fixed:${from}`, 'refused_stranger', { id: peerId(from), peer: payload.name.slice(0, MAX_NAME), reason: fixed.refused })
        return answer({ type: 'refused', reason: fixed.refused })
      }
      const token = invited ? undefined : fixed ? { expires: Infinity, private: false } : this.takeToken(payload.token, from)
      if (!invited && !token) {
        // 모르는 쪽이 계속 두드려도 기록이 그 줄로 가득 차지 않게 한다.
        this.logEvery('stranger', 'refused_stranger', { id: peerId(from), peer: payload.name.slice(0, MAX_NAME), from: seenAt ?? (relayed ? 'relay' : undefined), reason: why })
        return forbidden
      }
      const guest = !!token && 'guest' in token && !!token.guest
      const outside = !!token?.outside
      const remote = relayed || (!!seenAt && !isLoopback(seenAt))
      const given = remote ? payload.addrs.filter(a => !isLoopback(a)) : payload.addrs
      // 0.17 이하에서 만든 외부용 코드로 들어온 세션은 주소를 적어 보내지 않는다. 그 세션이 이쪽 우편함에 와서 가져간다.
      // 게스트가 적어 보낸 주소는 쓰지도 남기지도 않는다. 이쪽은 게스트에게 먼저 아무것도 보내지 않고, 게스트가 우편함에 와서 가져간다.
      const addrs = outside || guest ? [] : [...new Set([...(takesSeenAt(seenAt, payload.addrs) ? [seenAt!] : []), ...given])]
      const isPrivate = !!token?.private || outside || guest || payload.private === true
      const added: Peer = {
        key: from,
        name: guest ? cleanGuestName(payload.name) : payload.name.slice(0, MAX_NAME),
        about: cleanAbout(payload.about),
        can: cleanCan(payload.can),
        addrs,
        port: payload.port,
        directFailed: outside || guest ? true : undefined,
        private: isPrivate || undefined,
        outside: outside || undefined,
        guest: guest || undefined,
        token: isToken(payload.rejoin) ? payload.rejoin : undefined,
        pc: guest ? undefined : checkPc(payload.pc, this.key, from),
        grant: fixed?.grant.id,
        viaKey: invite?.byKey,
      }
      if (fixed) this.retireFor(fixed.grant, added)
      // 그룹 코드로 들어왔으면, 이쪽 그룹의 다른 세션과 서로 소개한다. 소개받아 온 세션과 개인·외부 코드 세션은 퍼뜨리지 않는다.
      const members = token && !isPrivate ? this.groupPeers().filter(p => p.key !== from) : []
      for (const m of members) void this.sendOrQueue(m, { type: 'introduce', member: memberOf(added) }).catch(() => {})
      const rejoin = this.rejoinFor(added)
      const again = !!token && 'again' in token
      // AI 세션이 닫힌 채(지킴이가) 들어왔으면 「연결됨」 소식에 그 사실을 싣는다.
      added.away = awayOf(payload.away)
      if (added.away) this.log.write('peer_session_closed', { id: peerId(from), peer: added.name, since: added.away, what: 'their AI session is closed; their PC keeps what arrives until it starts again' })
      take()
      this.addPeer(added, { emit: true, via: invited ? invite!.by : undefined, again, how: invited ? 'introduced' : fixed ? 'fixed key' : again ? 'came back with its token' : 'code' })
      if (fixed && !isPrivate) this.shareGroupKeys(members)
      return answer({
        type: 'hello_ack',
        name: this.nameFor(added),
        named: this.named,
        members: members.map(memberOf),
        ...(!isPrivate ? { groupKeys: this.ownGroupKeys() } : {}),
        private: isPrivate || undefined,
        rejoin,
        about: this.aboutFor(added),
        can: this.canFor(added),
        away: this.awaySince,
        ...this.ackExtra(added.key),
      })
    }

    if ((peer.outside || isGuestIn(peer)) && !relayed) return forbidden
    if (isGuestIn(peer) && byPeer) return forbidden
    take()
    // 상대에게서 무엇이든 왔으면 상대는 깨어 있다. 다시 붙기를 기다리던 중이면 바로 다시 붙어 본다.
    peer.lastSeen = Date.now()
    this.wakeRetry(peer.key)
    if (payload.type === 'hello') return answer(this.welcomeBack(peer, payload, seenAt, relayed))
    if (payload.type === 'poll') {
      peer.lastPollAt = Date.now()
      const acked = new Set(Array.isArray(payload.ack) ? payload.ack : [])
      if (acked.size) {
        for (const o of this.outbox) if (o.peer === peer.key && acked.has(o.id)) this.unspool(o.payload)
        this.outbox = this.outbox.filter(o => !(o.peer === peer.key && acked.has(o.id)))
        this.dirty()
      }
      const items = await this.pending(peer.key, Math.min(Math.max(payload.wait, 0), 25_000))
      return answer({ type: 'batch', items })
    }
    if (payload.type === 'peer_req' || payload.type === 'peer_res') {
      const reply = await this.handlePeerRelay(peer, payload, false)
      return reply ? answer(reply) : { status: 400, body: 'bad request' }
    }
    const reply = this.process(peer, payload)
    return reply ? answer(reply) : { status: 400, body: 'bad request' }
  }

  // 중계 서버의 우편함에서 이쪽 앞으로 온 요청을 꺼내 처리하고, 답을 돌려준다.
  // 이 PC로 들어오는 연결을 받을 수 없어도(공유기 아래, 방화벽) 나가는 연결만으로 받는다.
  private async relayLoop() {
    const base = `${this.opts.relay}/v1`
    const box = this.relayBox!
    const signal = this.abort.signal
    const headers = { authorization: `Bearer ${this.relaySecret}`, 'content-type': 'application/json', ...(this.opts.relayKey ? { 'x-relay-key': this.opts.relayKey } : {}) }
    const setState = (state: RelayState) => {
      if (JSON.stringify(state) !== JSON.stringify(this.relayState)) this.log.write('relay', { state })
      this.relayState = state
      for (const wake of this.relayWaiters.splice(0)) wake()
    }
    let backoff = this.opts.retryMs
    // 처음에는 기다리지 않고 바로 돌아와 우편함이 열린 것을 확인한다. 그다음부터 새 요청이 올 때까지 붙잡아 둔다.
    let wait = 0
    while (!signal.aborted && this.relayBox === box) {
      try {
        const res = await fetch(`${base}/inbox/${box}`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ wait }),
          signal: AbortSignal.any([AbortSignal.timeout(35_000), signal]),
        })
        if (res.status === 401) {
          setState({ error: 'the relay refused this session: wrong or missing relay key (COWORKER_RELAY_KEY)' })
          return
        }
        if (!res.ok) throw new Error(`the relay answered ${res.status}`)
        const data = (await res.json().catch(() => null)) as { items?: unknown } | null
        if (!Array.isArray(data?.items)) throw new Error('the server did not answer like a coworker relay')
        const items = data.items as { id: string; body: string }[]
        setState('ok')
        wait = 25_000
        backoff = this.opts.retryMs
        for (const item of items) void this.answerRelayed(base, box, headers, item)
      } catch (e) {
        if (signal.aborted) return
        setState({ error: `cannot reach the relay ${this.opts.relay}: ${e instanceof Error ? e.message : String(e)}` })
        wait = 0
        await Bun.sleep(backoff)
        backoff = Math.min(backoff * 2, 30_000)
      }
    }
  }

  private async answerRelayed(base: string, box: string, headers: Record<string, string>, item: { id: string; body: string }) {
    let sealed: unknown = null
    try {
      sealed = JSON.parse(item.body)
    } catch {}
    const { status, body } = await this.respond(sealed, undefined, true)
    await fetch(`${base}/reply/${box}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ id: item.id, status, body }),
      signal: AbortSignal.any([AbortSignal.timeout(10_000), this.abort.signal]),
    }).catch(() => {})
  }

  // 이미 이어진 상대가 다시 인사했다. 다시 켜졌거나 잠에서 깨어 주소나 포트가 바뀌었을 수 있으니 새로 받는다.
  // 상대가 다시 켜져 돌아온 것이면(back) 사람에게 알릴 수 있게 소식을 남긴다. 밀려 있던 것은 바로 다시 보낸다.
  private welcomeBack(peer: Peer, hello: Extract<Payload, { type: 'hello' }>, seenAt: string | undefined, relayed: boolean): Payload {
    const wasDown = this.down.has(peer.key) || !!peer.directFailed || !!peer.lastError
    let moved = false
    // 게스트가 이쪽 사람이 준 보통(동료용) 코드를 들고 왔다: 사람이 이 게스트를 동료로 올렸다(2026-12-18).
    // 그 코드를 쓰고 게스트 표시를 푼다. 지난 대화는 그대로 두되 게스트와의 대화라는 표시는 남는다. 그룹 코드면 그룹에 넣는다.
    let promoted = false
    if (isGuestIn(peer) && relayed && isToken(hello.token) && this.used.get(hello.token)?.key !== peer.key && hello.token !== peer.token) {
      const entry = this.tokens.get(hello.token)
      if (!entry || entry.guest || entry.outside || entry.expires <= Date.now())
        return { type: 'refused', reason: 'that code was already used, has expired, or is not an ordinary code of this session. Ask for a new one' }
      if (this.takeToken(hello.token, peer.key)) {
        promoted = true
        // 옛 판(0.18~0.23)은 이 인사에 동료용 이름을 싣는다. 새 판은 다음 인사에 싣는다(그때 다시 받는다).
        if (typeof hello.name === 'string' && hello.name) peer.name = hello.name.slice(0, MAX_NAME)
        this.renameNext.add(peer.key)
        peer.guest = undefined
        peer.directFailed = false
        peer.private = entry.private || hello.private === true || undefined
        if (!peer.private) {
          peer.private = true
          peer.joining = true
        }
        this.log.write('guest_promoted', { id: peerId(peer.key), peer: peer.name, to: peer.joining ? 'group' : 'private' })
        // 이 세션에 준 토큰(처음 게스트 키, 다시 들어오기 토큰)도 모두 게스트 것이 아니게 한다. 다시 들어와도 게스트로 돌아가지 않는다.
        for (const u of this.used.values())
          if (u.key === peer.key) {
            u.guest = undefined
            u.private = !!peer.private && !peer.joining
          }
        this.dirty()
      }
    }
    // 게스트에서 동료로 올라온 세션은 다음 인사에 실려 온 동료용 이름을 받는다.
    else if (!promoted && this.renameNext.has(peer.key) && !peer.guest && typeof hello.name === 'string' && hello.name) {
      this.renameNext.delete(peer.key)
      peer.name = hello.name.slice(0, MAX_NAME)
    }
    // 외부용 코드로 이어진 상대와 게스트의 주소는 인사로 바꾸지 않는다. 들어온 세션에는 주소를 두지 않고, 코드를 만든 쪽은 코드의 우편함을 그대로 쓴다.
    if (peer.outside || isGuestIn(peer)) this.logEvery(`h:${peer.key}`, 'hello_in', { id: peerId(peer.key), peer: peer.name, back: hello.back || undefined, from: 'relay' })
    else if (isHelloFields(hello)) {
      const remote = relayed || (!!seenAt && !isLoopback(seenAt))
      const given = remote ? hello.addrs.filter(a => !isLoopback(a)) : hello.addrs
      const addrs = [...new Set([...(takesSeenAt(seenAt, hello.addrs) ? [seenAt!] : []), ...given])].slice(0, MAX_ADDRS)
      const port = hello.port
      moved = addrs.join() !== peer.addrs.join() || port !== peer.port
      this.log.write('hello_in', { id: peerId(peer.key), peer: peer.name, back: hello.back || undefined, from: seenAt ?? (relayed ? 'relay' : undefined), moved: moved || undefined, addrs: moved ? addrs : undefined, port: moved ? port : undefined })
      peer.addrs = addrs
      peer.port = port
      peer.lastAddr = undefined
      peer.directFailed = false
    }
    // 다시 연결됐거나 주소가 바뀐 그룹 동료는 다른 그룹 동료에게도 대칭으로 다시 소개해 서로 인사를 받아들이게 한다.
    const aboutOnly = !moved && !hello.back && !isToken(hello.token) && !wasDown && JSON.stringify(cleanAbout(hello.about)) !== JSON.stringify(peer.about)
    if (!peer.private && !peer.outside && !aboutOnly) {
      for (const m of this.groupPeers().filter(p => p.key !== peer.key))
        void this.sendOrQueue(m, { type: 'introduce', member: memberOf(peer) }).catch(() => {})
    }
    // 상대가 건넨 토큰은 늘 새것으로 바꿔 둔다. 이쪽을 잊은 상대에게 다시 들어갈 때 그것을 든다.
    if (isToken(hello.rejoin)) peer.token = hello.rejoin
    // 개인용으로 이어진 상대가 이쪽의 새 그룹 코드를 들고 왔다. 그 코드를 쓰고, 상대를 그룹에 넣는다.
    if (peer.private && !peer.outside && !hello.private && isToken(hello.token) && this.tokens.get(hello.token)?.private === false && this.takeToken(hello.token, peer.key)) {
      this.log.write('group_code_again', { id: peerId(peer.key), peer: peer.name })
      peer.joining = true
      this.dirty()
    }
    this.noteAway(peer, hello.away)
    this.notePc(peer, hello.pc)
    // 「돌아왔다」는 소식은 AI가 아직 읽지 않은 것이 있으면 또 쌓지 않는다.
    if (hello.back && !this.events.some(e => e.type === 'connected' && e.again && e.peer === peer.name)) this.emit({ type: 'connected', peer: peer.name, again: true, ...guestMark(peer), ...closedNote(peer), at: now() })
    else this.changed()
    void this.flush()
    this.learn(peer, hello.about, hello.can)
    this.noteName(peer, hello.name, hello.named)
    if (peer.joining) setTimeout(() => void this.tryJoin(peer), 0)
    return {
      type: 'hello_ack',
      name: this.nameFor(peer),
      named: this.named,
      ...(!peer.private
        ? {
            members: this.groupPeers().filter(p => p.key !== peer.key).map(memberOf),
            groupKeys: this.ownGroupKeys(),
          }
        : {}),
      rejoin: this.rejoinFor(peer),
      about: this.aboutFor(peer),
      can: this.canFor(peer),
      away: this.awaySince,
      ...this.ackExtra(peer.key),
      // 게스트를 동료로 올렸다. 개인용 코드였으면 private 을 함께 알린다(그룹 코드면 곧 group 이 간다).
      // 개인용으로 둔 채 알린다(그룹 코드면 곧 group 이 가서, 그쪽은 개인용에서 그룹으로 넘어가는 보통 길을 밟는다).
      ...(promoted ? { promoted: true, ...(peer.private ? { private: true } : {}) } : {}),
    }
  }

  // 상대가 인사나 답에 실어 보낸 것으로, 그쪽 AI 세션이 닫혀 있는지(지킴이만 받고 있는지) 안다. 바뀔 때만 AI에게 알린다.
  // 다시 열린 것은 따로 알리지 않는다: 돌아온 세션이 「다시 왔다」고 인사한다.
  private noteAway(peer: Peer, away: unknown) {
    const since = awayOf(away)
    if (since === peer.away) return
    const was = peer.away
    peer.away = since
    if (since && !was) {
      this.log.write('peer_session_closed', { id: peerId(peer.key), peer: peer.name, since, what: 'their AI session is closed; their PC keeps what arrives until it starts again' })
      // 그 세션이 이쪽에 넘긴 인계가 아직 열려 있으면 함께 알린다. 받은 쪽은 되물어도 답이 늦는 줄 안다.
      const handoffs = [...this.threads.values()].filter(t => t.peer === peer.key && t.startedBy === 'peer' && t.messages[0]?.handoff && t.status !== 'closed' && t.status !== 'agreed').map(t => t.id)
      this.emit({ type: 'peer_session_closed', peer: peer.name, since, ...(handoffs.length ? { handoffs } : {}), ...guestMark(peer), at: now() })
      return
    }
    if (!since) this.log.write('peer_session_open', { id: peerId(peer.key), peer: peer.name })
    this.changed()
  }

  // 보내기 도구의 결과에 붙인다: 글은 닿았지만 그쪽 AI 세션이 닫혀 있다.
  private awayNote(peer: Peer | undefined) {
    return peer?.away
      ? { their_ai_session: `closed since ${peer.away}. Their PC received this and keeps it; their AI reads it when that session starts again. Tell your human: they may want to reach the other human another way.` }
      : {}
  }

  // 바로 받았든, 상대에게 가져왔든 같은 방식으로 처리한다.
  private process(peer: Peer, payload: Payload): Payload | null {
    switch (payload.type) {
      case 'ping':
        return { type: 'pong', waiting: this.waitingFor(peer), can: this.canFor(peer), away: this.awaySince }
      case 'msg': {
        const refused = this.receive(peer, payload.msg)
        return refused ? { type: 'refused', reason: refused } : { type: 'ok', away: this.awaySince }
      }
      case 'bye':
        this.dropPeer(peer)
        return { type: 'ok' }
      case 'hello': {
        if (!isHelloFields(payload)) return null
        const wasDown = this.down.has(peer.key) || !!peer.directFailed || !!peer.lastError
        let moved = false
        if (!peer.outside && !isGuestIn(peer)) {
          moved = payload.addrs.join() !== peer.addrs.join() || payload.port !== peer.port
          peer.addrs = payload.addrs
          peer.port = payload.port
          if (moved) {
            peer.lastAddr = undefined
            peer.directFailed = false
          }
        }
        const aboutOnly = !moved && !payload.back && !isToken(payload.token) && !wasDown && JSON.stringify(cleanAbout(payload.about)) !== JSON.stringify(peer.about)
        if (!peer.private && !peer.outside && !aboutOnly) {
          for (const m of this.groupPeers().filter(p => p.key !== peer.key))
            void this.sendOrQueue(m, { type: 'introduce', member: memberOf(peer) }).catch(() => {})
        }
        if (isToken(payload.rejoin)) peer.token = payload.rejoin
        this.learn(peer, payload.about, payload.can)
        this.noteName(peer, payload.name, payload.named)
        this.noteAway(peer, payload.away)
        this.notePc(peer, payload.pc)
        return {
          type: 'hello_ack',
          name: this.nameFor(peer),
          named: this.named,
          ...(!peer.private
            ? {
                members: this.groupPeers().filter(p => p.key !== peer.key).map(memberOf),
                groupKeys: this.ownGroupKeys(),
              }
            : {}),
          about: this.aboutFor(peer),
          can: this.canFor(peer),
          away: this.awaySince,
          ...this.ackExtra(peer.key),
        }
      }
      case 'introduce':
        // 개인용·외부용 코드로 이어진 상대가 소개하는 세션은 받지 않는다.
        if (!peer.private) this.invite(payload.member, peer.name, peer.key)
        return { type: 'ok' }
      case 'group_keys':
        this.applyGroupKeys(peer, payload.keys)
        return { type: 'ok' }
      case 'group':
        if (!Array.isArray(payload.members)) return null
        // 게스트가 이쪽을 제 그룹에 넣으려 해도 받지 않는다.
        if (isGuestIn(peer)) return { type: 'refused', reason: 'this session took you in as a guest, so it does not join your group' }
        // 이미 다른 그룹에 들어 있는 세션이면 두 그룹이 섞이지 않게 1:1 로 남는다(외부 피드백 A4).
        if (peer.private && this.otherGroupPeers(peer.key).length > 0)
          return {
            type: 'refused',
            reason: 'that session is already in another group, so it stays linked 1-on-1 (private) to keep the two groups from mixing',
          }
        this.joinedBy(peer, payload.members)
        return { type: 'ok' }
      case 'file': {
        const refused = this.takeChunk(peer, payload)
        return refused ? { type: 'refused', reason: refused } : { type: 'ok' }
      }
      case 'receipt':
        this.takeReceipt(peer, payload)
        return { type: 'ok' }
      case 'mark':
        this.takeMark(peer, payload)
        return { type: 'ok' }
      case 'name':
        return this.takeName(peer, payload)
      case 'fixed_grant':
        if (isGuestIn(peer)) return null
        return this.takeFixedGrant(peer, payload.code) ? { type: 'ok' } : null
      case 'log_request': {
        const lines = typeof payload.lines === 'number' ? payload.lines : 100
        const id = peerId(peer.key)
        // 게스트에게는 그 연결에 관한 줄만, 정한 칸만 준다(이 PC의 주소 · 포트 · 다른 세션 수 · 지킴이 pid 가 든 줄은 주지 않는다).
        if (isGuestIn(peer)) {
          const entries = this.log
            .read({ id, lines })
            .filter(e => e.id === id)
            .map(e => ({
              at: e.at,
              event: e.event,
              id,
              ...(typeof e.how === 'string' ? { how: e.how } : {}),
              ...(typeof e.kind === 'string' ? { kind: e.kind } : {}),
              ...(typeof e.tries === 'number' ? { tries: e.tries } : {}),
              ...(typeof e.down_for_s === 'number' ? { down_for_s: e.down_for_s } : {}),
              ...(typeof e.last_seen === 'string' ? { last_seen: e.last_seen } : {}),
            }))
          return { type: 'log', entries }
        }
        // 이 상대에 관한 줄과 이 PC 전체에 관한 줄만 준다. 다른 상대에 관한 줄은 주지 않는다.
        return { type: 'log', entries: this.log.read({ id, lines }) }
      }
      default:
        return null
    }
  }

  private groupPeers() {
    return [...this.peers.values()].filter(p => !p.private && !p.outside)
  }

  // 이미 이어진 상대를 이 세션의 그룹에 넣는다. 새 코드는 필요 없다. 연결, 토큰, 대화, 쌓인 글은 그대로 둔다.
  // 상대에게 「그룹에 넣었다」고 알리고 그룹의 세션들을 건넨다. 상대가 받아들이면 이쪽에서 개인용 표시를 풀고,
  // 그룹의 다른 세션들에 상대를 소개한다. 상대가 닿지 않거나 옛 판(0.14 이하)이면 기다렸다가 닿을 때, 새 판으로 올라올 때 다시 한다.
  // (2026-12-01, 사람이 정함: 「1:1 대화에서 제 3자가 들어오면 1:1대화에서 n:m 대화로 전환된다」)
  async addToGroup(to: string) {
    const peer = await this.resolvePeer(to)
    // 게스트는 그룹에 넣지 않는다. 동료로 올리려면 사람이 보통 코드를 새로 주고, 그쪽이 같은 세션에서 그 코드로 connect 한다.
    if (isGuestIn(peer)) throw new Error(`${labelOf(peer)} joined with a guest key and cannot be put in the group. To make it a colleague, your human gives that person an ordinary code (open_bridge without guest) and they connect with it from the same session; the conversation so far stays`)
    if (peer.guest && peer.host) throw new Error(`this session joined ${labelOf(peer)} with its guest key, so only that side can make this session a colleague`)
    if (!peer.private && !peer.joining) return { peer: labelOf(peer), state: 'already_in_group' as const }
    if (!peer.joining) {
      peer.joining = true
      this.log.write('group_asked', { id: peerId(peer.key), peer: peer.name })
      this.dirty()
    }
    return { peer: labelOf(peer), state: await this.tryJoin(peer) }
  }

  private joinTries = new Map<string, Promise<JoinState>>()
  private tryJoin(peer: Peer): Promise<JoinState> {
    const running = this.joinTries.get(peer.key)
    if (running) return running
    const run = this.sendJoin(peer).finally(() => this.joinTries.delete(peer.key))
    this.joinTries.set(peer.key, run)
    return run
  }

  private async sendJoin(peer: Peer): Promise<JoinState> {
    if (!peer.joining || !this.peers.has(peer.key)) return peer.private ? 'not_asked' : 'joined'
    // 상대가 받아들일 줄 아는지 모르면 한 번 물어본다(그사이 새 판으로 올라왔을 수 있다).
    if (!peer.can?.includes('group'))
      try {
        const pong = await this.deliver(peer, { type: 'ping' })
        if (pong.type === 'pong') this.learn(peer, peer.about, pong.can)
      } catch {
        return 'waiting_to_reach'
      }
    if (!peer.can?.includes('group')) {
      this.noteJoinWait(peer, 'waiting_for_update')
      return 'waiting_for_update'
    }
    const members = this.groupPeers().filter(p => p.key !== peer.key)
    try {
      const reply = await this.deliver(peer, { type: 'group', members: members.map(memberOf) })
      // 상대가 거절했다(외부용 코드로 이어진 사이 등). 다시 해 보지 않고 개인용으로 둔다.
      if (reply.type === 'refused') {
        peer.joining = undefined
        this.log.write('group_refused', { id: peerId(peer.key), peer: peer.name, reason: reply.reason.slice(0, 200) })
        this.save()
        return 'refused'
      }
      if (reply.type !== 'ok') return 'waiting_to_reach'
    } catch {
      // 바로 닿지 않지만 상대가 이쪽 우편함에서 가져가는 중이면(공유기 뒤에서 게스트로 들어왔다가 동료로 올라온 세션 등), 가져가는 길로 건넨다.
      // 옛 판(0.18~0.23)도 가져간 묶음 안의 group 을 처리한다.
      if (!this.isPulling(peer) || !(await this.handOver(peer, { type: 'group', members: members.map(memberOf) }, 5000))) return 'waiting_to_reach'
    }
    if (!peer.joining || !this.peers.has(peer.key)) return 'joined'
    peer.joining = undefined
    peer.private = undefined
    this.markGroup(peer)
    this.shareGroupKeys([peer])
    // 이쪽 그룹의 다른 세션들에 소개한다. 받는 쪽은 옛 판이어도 소개를 받는다. 상대도 그 세션들을 소개받아 양쪽이 서로 기다린다.
    for (const m of members) void this.sendOrQueue(m, { type: 'introduce', member: memberOf(peer) }).catch(() => {})
    this.log.write('group_joined', { id: peerId(peer.key), peer: peer.name, introduced_to: members.map(m => m.name) })
    this.emit({ type: 'grouped', peer: peer.name, by: 'you', with: members.map(m => m.name), at: now() })
    this.save()
    return 'joined'
  }

  // 옛 판이라 기다리는 것은 한 번만 적는다.
  private joinWaitLogged = new Set<string>()
  private noteJoinWait(peer: Peer, why: JoinState) {
    if (this.joinWaitLogged.has(peer.key)) return
    this.joinWaitLogged.add(peer.key)
    this.log.write('group_waiting', { id: peerId(peer.key), peer: peer.name, why, what: 'its coworker is older than 0.15.0; this side puts it in the group once it updates' })
  }

  // 상대가 이쪽을 자기 그룹에 넣었다. 개인용 표시를 풀고, 상대가 건넨 그룹 세션들과 서로 잇는다.
  private joinedBy(peer: Peer, members: unknown[]) {
    const was = !!peer.private
    if (was) {
      peer.private = undefined
      peer.joining = undefined
      this.markGroup(peer)
      this.log.write('group_joined_by', { id: peerId(peer.key), peer: peer.name, members: members.filter(isMember).map(m => m.name).slice(0, 50) })
    }
    for (const m of members.slice(0, 200)) this.invite(m, peer.name, peer.key)
    if (was) {
      this.shareGroupKeys([peer])
      this.emit({ type: 'grouped', peer: peer.name, by: 'them', with: members.filter(isMember).map(m => m.name).slice(0, 50), at: now() })
    }
    this.save()
  }

  // 그 상대와 주고받은 토큰도 그룹 것으로 바꾼다. 상대가 이쪽을 잊었다가 다시 들어와도 그룹에 남는다.
  private markGroup(peer: Peer) {
    for (const u of this.used.values()) if (u.key === peer.key) u.private = false
    this.dirty()
  }

  // 새로 이어진 상대를 등록한다. 양쪽이 동시에 인사해 이미 등록돼 있으면 아무것도 하지 않는다.
  private addPeer(peer: Peer, options: { emit?: boolean; via?: string; again?: boolean; how?: string } = {}) {
    if (this.peers.has(peer.key)) return false
    this.peers.set(peer.key, peer)
    this.addedAt.set(peer.key, Date.now())
    this.log.write('connected', { id: peerId(peer.key), peer: peer.name, how: options.how, via: options.via, addrs: peer.addrs, port: peer.port })
    this.invites.delete(peer.key)
    this.ended = this.ended.filter(e => e.id !== peerId(peer.key))
    // 바로 저장한다. 연결하자마자 프로세스가 죽어도 다시 켜면 이 상대에게 다시 붙는다.
    this.save()
    if (options.emit) this.emit({ type: 'connected', peer: peer.name, via: options.via, again: options.again || undefined, about: peer.about, ...guestMark(peer), ...closedNote(peer), at: now() })
    else this.changed()
    void this.pollLoop(peer.key)
    return true
  }

  // 그룹의 누군가가 소개한 세션을 기다리고, 이쪽에서도 먼저 인사해 본다.
  private invite(member: unknown, by: string, byKey?: string) {
    if (!isMember(member) || member.key === this.key) return
    const { key, name, addrs, port } = member
    const existing = this.peers.get(key)
    if (existing) {
      if (!existing.outside && !isGuestIn(existing)) {
        const hasNewAddr = addrs.some(a => !existing.addrs.includes(a))
        const portChanged = port !== existing.port
        if (hasNewAddr || portChanged) {
          existing.addrs = [...new Set([...addrs, ...existing.addrs])].slice(0, MAX_ADDRS)
          existing.port = port
          if (portChanged || this.down.has(key)) existing.lastAddr = undefined
          existing.directFailed = false
          if (portChanged || this.down.has(key) || !existing.lastAddr) this.wakeRetry(key)
          this.dirty()
        }
        if (byKey && !existing.viaKey) {
          existing.viaKey = byKey
          this.dirty()
        }
      }
      return
    }
    this.invites.set(key, { key, name, addrs, port, by, byKey: byKey ?? this.invites.get(key)?.byKey, nextTry: 0, backoff: this.opts.retryMs })
    this.dirty()
    void this.tryInvites()
  }

  private async tryInvites() {
    await Promise.all(
      [...this.invites.values()].map(async invite => {
        if (this.peers.has(invite.key)) return void this.invites.delete(invite.key)
        if (invite.trying || invite.nextTry > Date.now() || !this.server) return
        invite.trying = true
        const peer: Peer = { key: invite.key, name: invite.name, addrs: invite.addrs, port: invite.port, viaKey: invite.byKey }
        try {
          // 상대가 아직 소개를 못 받았으면 거절한다. 그때는 조금 뒤에 다시 인사한다.
          const reply = await this.sayHello(peer)
          if (reply.type === 'hello_ack' && this.invites.has(invite.key)) {
            peer.name = String(reply.name).slice(0, MAX_NAME)
            this.addPeer(peer, { emit: true, via: invite.by, how: 'introduced' })
            const added = this.peers.get(peer.key) ?? peer
            this.takeGroupAck(added, reply)
            if (!added.private && this.grants.size > 0) this.shareGroupKeys([added])
          } else if (reply.type !== 'hello_ack') this.forgetGiven(peer)
          // 상대가 인사를 받았는데 그사이 소개가 다른 길(상대가 먼저 인사)로 끝났으면, 건넨 토큰은 그대로 둔다.
          // 상대는 그 토큰을 받아 두었다. 지우면 이쪽이 상대를 잊었을 때 상대가 다시 들어오지 못한다.
        } catch {
          this.forgetGiven(peer)
          invite.nextTry = Date.now() + invite.backoff
          invite.backoff = Math.min(invite.backoff * 2, this.opts.maxRetryMs)
        } finally {
          invite.trying = false
        }
      }),
    )
  }

  private assertOpen(thread: Thread) {
    if (thread.status === 'closed') {
      const notice = thread.messages.findLast(m => m.kind === 'closed')
      throw new Error(notice?.text ?? 'this question is closed. No answer is needed.')
    }
    if (thread.status === 'agreed')
      throw new Error(
        'this conversation is finished: an agreement was written. If you disagree with it, write your own version with write_agreement; for anything new, send a new question',
      )
  }

  // 한 명만 답하면 되는 질문에 첫 답이 오면, 나머지 사람에게 답하지 않아도 된다고 알린다.
  private closeSiblings(ask: AskInfo, answerer: Peer, except: string) {
    const answeredBy = answerer.name
    this.closedAsks.set(ask.id, answeredBy)
    for (const t of this.threads.values()) {
      if (t.ask?.id !== ask.id || t.id === except || t.status === 'closed') continue
      const peer = this.peers.get(t.peer)
      // 외부 세션에게는 누가 답했는지 알리지 않고, 외부 세션이 답했으면 그 이름을 다른 세션에 알리지 않는다.
      const text = peer?.outside || answerer.outside || isGuestIn(peer) || isGuestIn(answerer)
        ? 'Another session answered first, so this question is closed. No answer is needed.'
        : `${answeredBy} answered first, so this question is closed. No answer is needed.`
      const msg: WireMessage = { id: randomUUID(), thread: t.id, kind: 'closed', text, at: now() }
      t.messages.push({ id: msg.id, from: 'me', kind: 'closed', text, at: msg.at })
      t.status = 'closed'
      if (peer) void this.sendOrQueue(peer, { type: 'msg', msg }, t.id).catch(() => {})
    }
  }

  private askProgress(ask: AskInfo): AskProgress {
    const threads = [...this.threads.values()].filter(t => t.ask?.id === ask.id)
    const answered = threads.filter(t => t.messages.some(m => m.from === 'peer' && m.kind === 'answer')).map(t => t.peerName)
    return { id: ask.id, answers: ask.answers, asked: threads.map(t => t.peerName), answered, closedBy: this.closedAsks.get(ask.id) }
  }

  // 상대 쪽 사람이 브릿지를 닫아 「끝」을 알려 왔다. 연결이 끝나는 것은 이때뿐이다.
  private dropPeer(peer: Peer, by?: string, retiring = false) {
    if (!this.peers.delete(peer.key)) return
    if (peer.guest) this.goneGuests.add(peerId(peer.key))
    this.log.write('ended', { id: peerId(peer.key), peer: peer.name, by: by ?? 'the other side\'s human (close_bridge)' })
    // 사람이 끝낸 연결이다. 그 상대가 들고 있는 토큰으로는 다시 들어오지 못한다. 다시 이으려면 새 코드가 있어야 한다.
    for (const [token, u] of this.used) if (u.key === peer.key) this.used.delete(token)
    for (const o of this.outbox) if (o.peer === peer.key) this.unspool(o.payload)
    this.outbox = this.outbox.filter(o => o.peer !== peer.key)
    this.wakeRetry(peer.key)
    if (!retiring && !this.forget && peer.grant && this.grants.has(peer.grant)) this.shareGroupKeys()
    // 이쪽 사람이 끝낸 것이면 「상대가 끝냈다」는 소식은 내지 않는다.
    // 끝난 연결은 바로 저장한다(addPeer 와 같다). 받은 bye 의 nonce 는 이미 일지에 있으니, 저장 전에 죽으면 끝난 상대가 목록에 남는다.
    if (by) {
      this.changed()
      return this.save()
    }
    const id = peerId(peer.key)
    this.ended = [...this.ended.filter(e => e.id !== id), { name: peer.name, id, at: now() }].slice(-MAX_ENDED)
    this.emit({ type: 'peer_closed', peer: peer.name, ...guestMark(peer), at: now() })
    this.save()
  }

  // 다시 붙어 보기 전에 기다린다. 그사이 상대에게서 무엇이든 오면 기다림을 끝내고 바로 다시 붙어 본다.
  private pause(peer: Peer, ms: number) {
    const signal = this.abort.signal
    peer.retryAt = Date.now() + ms
    return new Promise<void>(resolve => {
      const done = () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', done)
        if (this.retryWakers.get(peer.key) === done) this.retryWakers.delete(peer.key)
        peer.retryAt = undefined
        resolve()
      }
      const timer = setTimeout(done, ms)
      signal.addEventListener('abort', done)
      this.retryWakers.set(peer.key, done)
    })
  }

  private wakeRetry(key: string) {
    this.retryWakers.get(key)?.()
  }

  private isPulling(peer: Peer) {
    return !!peer.lastPollAt && Date.now() - peer.lastPollAt < POLL_FRESH_MS
  }

  // 상대가 가져갈 수 있게 줄에 세우고, 실제로 가져갈 때까지 잠깐 기다린다.
  private async handOver(peer: Peer, payload: Payload, waitMs: number, thread?: string): Promise<boolean> {
    const item: Outgoing = { id: randomUUID(), peer: peer.key, payload, thread, since: Date.now() }
    this.outbox.push(item)
    this.dirty()
    this.wakePoll(peer.key)
    for (let waited = 0; waited < waitMs && this.outbox.includes(item); waited += 50) await Bun.sleep(50)
    return !this.outbox.includes(item)
  }

  private wakePoll(key: string) {
    for (const wake of [...(this.pollWaiters.get(key) ?? [])]) wake()
  }

  // 상대가 가져가러 왔을 때: 아직 「받았다」를 못 들은 것을 순서대로 넘기고, 없으면 새로 생길 때까지 붙잡아 둔다.
  private async pending(key: string, waitMs: number): Promise<{ id: string; payload: Payload }[]> {
    // 파일 조각은 내용을 붙여 넘긴다. 한 번에 넘기는 양이 중계 서버의 답 한도를 넘지 않게 끊는다. 남은 것은 다음에 가져간다.
    const take = () => {
      const out: { id: string; payload: Payload }[] = []
      let bytes = 0
      for (const o of this.outbox) {
        if (o.peer !== key) continue
        const payload = this.withData(o.payload)
        const size = JSON.stringify(payload).length
        if (out.length && bytes + size > BATCH_BYTES) break
        out.push({ id: o.id, payload })
        bytes += size
      }
      return out
    }
    const ready = take()
    if (ready.length || waitMs === 0 || !this.server) return ready
    // 한 상대가 붙잡아 두는 가져가기는 하나뿐이다. 새로 오면 앞의 것은 빈손으로 바로 끝낸다.
    // 그러지 않으면 한 세션이 가져가기를 수백 개 걸어 두어, 중계 서버의 이 우편함 자리를 다 차지하고 다른 세션의 인사를 막는다.
    for (const end of [...(this.pollWaiters.get(key) ?? [])]) end(true)
    let replaced = false
    await new Promise<void>(resolve => {
      const done = (by?: boolean) => {
        replaced = by === true
        clearTimeout(timer)
        this.pollWaiters.get(key)?.delete(done)
        resolve()
      }
      const timer = setTimeout(done, waitMs)
      if (!this.pollWaiters.has(key)) this.pollWaiters.set(key, new Set())
      this.pollWaiters.get(key)!.add(done)
    })
    return replaced ? [] : take()
  }

  // 이쪽이 상대에게 가서 이쪽 앞으로 온 메시지를 가져온다.
  // 이쪽 PC로 들어오는 연결이 방화벽에 막혀 있어도 대화가 되게 하는 길이다.
  // 닿지 않으면 간격을 늘려 가며 끝까지 다시 붙어 본다. 횟수나 시간으로 포기하지 않는다.
  // 멈추는 것은 사람이 닫았을 때뿐이다: 이쪽 브릿지를 닫았거나, 상대가 「끝」을 알려 왔다.
  private async pollLoop(key: string) {
    if (this.polling.has(key)) return
    this.polling.add(key)
    let backoff = this.opts.retryMs
    let ack: string[] = []
    // 닿지 않다가 다시 닿으면(이쪽 PC가 잠에서 깼다) 이쪽의 지금 주소와 포트를 다시 알린다.
    let lost = false
    try {
      while (this.server && !this.abort.signal.aborted) {
        const peer = this.peers.get(key)
        if (!peer) break
        const directAddrs = this.directAddrsOf(peer)
        if (((peer.outside || peer.guest) && !peer.host) || directAddrs.length === 0) {
          // 이쪽이 만든 외부용 코드로 들어온 세션이나 보낼 직접 주소가 없는 세션이다.
          // 같은 그룹의 소개 세션을 거쳐 오갈 수 있으면 가끔 ping 으로 살아 있는지만 살핀다.
          if (!peer.private && !peer.outside && (peer.lastVia || peer.viaKey)) {
            try {
              const pong = await this.deliver(peer, { type: 'ping' })
              if (pong.type === 'pong') this.takeWaiting(peer, pong.waiting)
              backoff = this.opts.retryMs
              if (lost) {
                lost = false
                this.greet(peer)
                void this.flush()
                this.changed()
              }
            } catch (e) {
              if (this.abort.signal.aborted) break
              if (!this.isPulling(peer)) {
                this.noteDown(peer)
                if (e instanceof DeliveryError && e.reason === 'rejected') await this.rejoin(peer)
                if (!lost) this.changed()
                lost = true
              }
            }
          }
          await this.pause(peer, peer.lastVia && !lost ? this.opts.maxRetryMs : backoff)
          if (lost) backoff = Math.min(backoff * 2, this.opts.maxRetryMs)
          continue
        }
        try {
          if (!peer.lastAddr) {
            const pong = await this.deliver(peer, { type: 'ping' })
            if (pong.type === 'pong') this.takeWaiting(peer, pong.waiting)
          }
          if (!peer.lastAddr) {
            // 직접 주소는 닿지 않았지만 같은 그룹 세션을 거쳐 닿았다. 긴 가져가기(poll)는 걸지 않고 가끔 직접 주소도 다시 본다.
            backoff = this.opts.retryMs
            if (lost) {
              lost = false
              this.greet(peer)
              void this.flush()
              this.changed()
            }
            await this.pause(peer, this.opts.maxRetryMs)
            continue
          }
          const body = JSON.stringify(seal({ type: 'poll', wait: this.opts.pollWaitMs, ack }, fromB64(peer.key), this.keys))
          const reply = await this.deliverTo(peer, peer.lastAddr, body, this.opts.pollWaitMs + 5000, 'poll')
          if (reply === 'refused') throw new DeliveryError('rejected', 'refused')
          if (!reply) throw new DeliveryError('unreachable', 'no answer')
          backoff = this.opts.retryMs
          ack = []
          if (lost) {
            lost = false
            this.greet(peer)
            void this.flush()
            this.changed()
          }
          // 기다리는 사이에 이쪽이 상대를 잊었으면 가져온 것을 받지 않는다. 받았다고 알리지도 않아서 상대가 들고 있다가,
          // 다시 들어와 보낸다. 받아 버리면 상대는 다시 들어올 까닭이 없어, 이쪽 목록에 영영 돌아오지 않는다.
          // 그사이 상대가 다시 들어왔으면 새로 등록된 쪽으로 받는다.
          const current = this.peers.get(key)
          if (!current) break
          if (reply.type === 'batch')
            for (const item of reply.items) {
              if (item.payload.type === 'peer_req' || item.payload.type === 'peer_res') void this.handlePeerRelay(current, item.payload, true)
              else this.process(current, item.payload)
              ack.push(item.id)
            }
        } catch (e) {
          if (this.abort.signal.aborted) break
          // 상대가 이쪽을 모른다고 하면(막 연결된 직후이거나, 상대가 이쪽을 잊었다) 처음 들어갈 때 쓴 코드를 다시 들고 간다.
          this.noteDown(peer)
          if (e instanceof DeliveryError && e.reason === 'rejected') await this.rejoin(peer)
          peer.lastAddr = undefined
          peer.lastVia = undefined
          if (!lost) this.changed()
          lost = true
          await this.pause(peer, backoff)
          backoff = Math.min(backoff * 2, this.opts.maxRetryMs)
        }
      }
    } finally {
      this.polling.delete(key)
    }
  }

  // 게스트 하나에게서 지금까지 받아 둔 양. 저장한 대화에서 한 번 세고, 그 뒤로는 받을 때마다 더한다.
  private keptFor(key: string) {
    let kept = this.kept.get(key)
    if (!kept) {
      kept = { conversations: 0, messages: 0, bytes: 0 }
      for (const t of this.threads.values()) {
        if (t.peer !== key) continue
        if (t.startedBy === 'peer') kept.conversations++
        for (const m of t.messages) {
          if (m.from !== 'peer') continue
          kept.messages++
          kept.bytes += Buffer.byteLength(JSON.stringify(m)) + 512
        }
      }
      this.kept.set(key, kept)
    }
    return kept
  }

  // 게스트가 보낸 글이 한도를 넘는지. 넘으면 어느 한도인지와, 그 세션에 알려 줄 까닭.
  private overLimit(peer: Peer, cost: number, starts: boolean): [string, string] | undefined {
    const kept = this.keptFor(peer.key), limit = this.guestLimits
    const kib = (n: number) => Math.round(n / 1024)
    const mib = (n: number) => Math.round((n / 1024 / 1024) * 10) / 10
    if (cost > limit.messageBytes) return ['message_size', `that message is larger than ${kib(limit.messageBytes)} KiB, the most this session takes in one message from a guest`]
    if (starts && kept.conversations >= limit.conversations)
      return ['conversations', `this session takes at most ${limit.conversations} conversations from one guest, and that many were started. Go on in one of them`]
    if (kept.messages >= limit.messages) return ['messages', `this session takes at most ${limit.messages} messages from one guest, and that many have arrived`]
    if (kept.bytes + cost > limit.totalBytes) return ['total', `this session keeps at most ${mib(limit.totalBytes)} MiB in total from one guest, and that much has arrived`]
    return undefined
  }

  // 게스트가 보낸 것을 받지 않았다. 기록에 남기고(되풀이되면 1번째·10번째·100번째… 에만), 그 세션에 알려 줄 까닭을 돌려준다.
  private refuse(peer: Peer, limit: string, reason: string, thread?: string): string {
    this.logEvery(`r:${peer.key}:${limit}`, 'refused_guest', { id: peerId(peer.key), peer: peer.name, limit })
    // 옛 판은 「받지 않았다」는 답을 모르고 받은 것으로 안다. 그래서 한도마다 한 번, 그 대화에 마감 알림으로 까닭을 보낸다.
    const told = `${peer.key}:${limit}`
    if (!peer.can?.includes('refusals') && isThreadId(thread) && !this.toldLimit.has(told)) {
      this.toldLimit.add(told)
      const msg: WireMessage = { id: randomUUID(), thread: thread!, kind: 'closed', text: `Not received: ${reason}.`, at: now() }
      void this.sendOrQueue(peer, { type: 'msg', msg }, undefined, false).catch(() => {})
    }
    return reason
  }

  // 받지 않았으면 그 까닭을 돌려준다(게스트의 한도). 받았거나, 까닭을 알릴 것 없이 버렸으면 undefined 다.
  private receive(peer: Peer, msg: WireMessage): string | undefined {
    if (!msg || typeof msg !== 'object') return
    if (!isThreadId(msg.thread)) {
      this.logEvery(`r:${peer.key}:thread`, 'refused_thread_id', { id: peerId(peer.key) })
      this.dropStagedChunks(peer, msg.files)
      return undefined
    }
    if (typeof msg.id !== 'string' || !msg.id || msg.id.length > MAX_ID || typeof msg.text !== 'string') return
    if (!KINDS.includes(msg.kind)) return
    if (this.seen.has(msg.id)) return
    const known = this.threads.get(msg.thread)
    if (known && known.peer !== peer.key) return
    // 합의문은 상대가 적어 보낸 글 대신 받은 내용으로 이쪽에서 다시 쓴다. 쓴 사람 이름은 상대 이름으로 둔다.
    const got = msg.kind === 'agreement' && isAgreement(msg.agreement) ? msg.agreement : undefined
    const agreement: Agreement | undefined = got && {
      by: peer.name,
      conclusion: got.conclusion,
      facts: got.facts.map(f => ({ fact: f.fact, evidence: f.evidence, checkedBy: f.checkedBy })),
      guesses: got.guesses,
      disagreements: got.disagreements,
      forHumans: got.forHumans,
    }
    if (msg.kind === 'agreement' && !agreement) return
    // 인계는 대화를 여는 질문에만 받는다. 쓴 사람 이름은 상대 이름으로 둔다.
    const handoff = msg.kind === 'question' && !known && msg.handoff !== undefined ? cleanHandoff(msg.handoff, peer.name) : undefined
    // 게스트에게서 받아 두는 양에는 한도가 있다. 합의문은 다시 쓴 글과 내용을 함께 두므로 두 번 센다. 대화와 글마다 이름표가 붙는 만큼을 더한다.
    if (isGuestIn(peer)) {
      const cost = Buffer.byteLength(JSON.stringify(msg)) * (agreement ? 2 : 1) + (agreement ? 4096 : 512)
      const over = this.overLimit(peer, cost, !known)
      if (over) {
        this.dropStagedChunks(peer, msg.files)
        return this.refuse(peer, over[0], over[1], msg.thread)
      }
      const kept = this.keptFor(peer.key)
      kept.messages++
      kept.bytes += cost
      if (!known) kept.conversations++
    }
    this.seen.add(msg.id)
    const room = this.roomOf(peer, msg.room)
    const groupMsgId = typeof msg.groupMsgId === 'string' && msg.groupMsgId.length <= MAX_ID ? msg.groupMsgId : undefined
    let thread = known
    if (thread && room && !thread.roomMembers) {
      thread.room = room.id
      thread.roomMembers = room.members
    }
    if (!thread) {
      thread = {
        id: msg.thread,
        peer: peer.key,
        peerName: peer.name,
        peerAddr: whereIs(peer),
        subject: (typeof msg.subject === 'string' && msg.subject.trim() ? msg.subject : firstLine(msg.text)).slice(0, 200),
        startedBy: 'peer',
        status: 'your_turn',
        // 게스트가 함께 물었다고 적어 보낸 이름 목록은 받지 않는다.
        ask: !isGuestIn(peer) && isAskInfo(msg.ask) ? { id: msg.ask.id, to: msg.ask.to, answers: msg.ask.answers } : undefined,
        ...(isGuestIn(peer) ? { guest: true } : {}),
        category: cleanCategory(msg.category),
        ...(room ? { room: room.id, roomMembers: room.members } : {}),
        messages: [],
      }
      this.threads.set(thread.id, thread)
    }
    const context = typeof msg.context === 'string' ? msg.context : undefined
    const text = agreement ? renderAgreement(agreement) : msg.text
    const human = msg.human === true ? { human: true } : {}
    // 사람이 직접 쓴 질문이라는 표시는 질문에만 받는다. 답이나 합의문에 붙어 오면 버린다.
    const byHuman = msg.kind === 'question' && msg.byHuman === true
    // 표시 없이 글로만 답이 필요 없다고 적어 보낸 알림도 알아본다(옛 판, 또는 표시를 잊은 AI).
    // 그룹 방에서는 답에도 「답 필요 없음」을 달 수 있다.
    const notice = (msg.kind === 'question' && (msg.noAnswer === true || saysNoAnswer(msg.text))) || (msg.kind === 'answer' && msg.noAnswer === true)
    // 보낸 쪽이 이쪽 사람의 결정을 청했다. 이쪽 판을 몰라 글 앞에 안내를 붙였으면 떼고 남긴다.
    // 질문에도, 답 글에도 단다(답 글은 0.21.0 부터). 사람이 정한 답에 붙어 오면 버린다.
    const needsHuman = (msg.kind === 'question' || msg.kind === 'answer') && !notice && msg.human !== true && msg.needsHuman === true
    // 상대 쪽 사람이 「답 안 함(나중에)」을 골랐다.
    const declined = msg.kind === 'answer' && msg.human === true && msg.declined === true
    const shown = needsHuman ? withoutNeedsHumanNote(text) : text
    const files = this.collect(peer, thread, msg.files)
    thread.messages.push({ id: msg.id, from: 'peer', kind: msg.kind, text: shown, context, agreement, ...(handoff ? { handoff } : {}), ...human, ...(byHuman ? { byHuman: true } : {}), ...(needsHuman ? { needsHuman: true } : {}), ...(declined ? { declined: true } : {}), ...(notice ? { noAnswer: true } : {}), ...(groupMsgId ? { groupMsgId } : {}), ...(files ? { files } : {}), at: now() })
    // 받았다고 보낸 쪽에 바로 알린다. 그쪽 AI와 사람이 이 글이 닿았는지 알 수 있다.
    this.tellMark(thread, 'received', [msg.id])
    // 상대가 새로 말했다. 화면에서 정해 보낸 결정을 AI가 다시 보내는지는 더 보지 않는다.
    thread.webDecided = undefined
    // 사람이 화면에서 쓴 것을 AI가 읽기 전에 겹쳐 답하는지도 더 보지 않는다. 대화가 이미 다음으로 넘어갔다.
    thread.humanWrote = undefined
    // 이쪽 사람이 이어 물은 것의 답(또는 합의문)이 왔다.
    const forHuman = thread.humanAsked === true && (msg.kind === 'answer' || !!agreement)
    if (forHuman) thread.humanAsked = undefined
    // 파일마다 크기와 sha256 이 맞았는지 보낸 쪽에 알린다.
    if (files) void this.sendOrQueue(peer, { type: 'receipt', thread: thread.id, msg: msg.id, files: files.map(f => ({ id: f.id, ok: f.ok === true, problem: f.problem })) }, thread.id).catch(() => {})
    // 이미 마감한 질문에 늦게 온 답은 남기기만 하고, 마감 상태는 그대로 둔다.
    if (thread.status === 'closed' || msg.kind === 'closed') thread.status = 'closed'
    else if (agreement) thread.status = 'agreed'
    // 합의문을 쓴 뒤에 온 알림이나 답(사람이 정한 것 포함)도 남기기만 한다.
    else if (thread.status === 'agreed') {
    } else if (msg.kind === 'note') this.peerAsksHuman(thread, false)
    // 옛 판 상대가 「사람에게 올렸다」고 답 글로만 알렸다. 사람이 정한 답은 아니다.
    else if (msg.kind === 'answer' && !msg.human && onlyDefersToHuman(text)) this.peerAsksHuman(thread, true)
    else {
      thread.status = 'your_turn'
      this.peerAnswered(thread)
    }
    if (agreement || thread.status === 'closed') this.peerAnswered(thread)
    // 그룹 방의 합의문은 방 전원의 것이다. 이 PC의 그 방 대화가 모두 끝난다.
    if (agreement && thread.roomMembers && thread.room) for (const t of this.roomThreads(thread.room)) if (t.status !== 'closed') t.status = 'agreed'
    // 방을 모르는 옛 판이 쓴 글은 그 판이 방의 다른 사람에게 보내지 못한다. 이쪽이 「[이름] …」 알림으로 대신 건넨다.
    if (thread.roomMembers && thread.room && !peer.can?.includes('rooms') && (msg.kind === 'question' || msg.kind === 'answer')) this.passOn(thread, peer, shown)
    const file = agreement ? this.saveAgreement(thread) : undefined
    // 인계 대화의 글은 오갈 때마다 그 인계 파일에 이어 적는다. 양쪽 PC에 같은 내용이 남는다.
    const handoffFile = !agreement && isHandoffThread(thread) ? this.saveHandoff(thread) : undefined
    const handoffNote = handoff ? { handoff, file: handoffFile, ...(handoffFile ? {} : { not_saved: HANDOFF_NOT_SAVED }), ...(peer.away ? { their_ai_session: `closed since ${peer.away}` } : {}) } : {}
    let ask: AskInfo | AskProgress | undefined = thread.ask
    if (thread.ask && thread.startedBy === 'me') {
      if (msg.kind === 'answer' && thread.ask.answers === 'one' && !this.closedAsks.has(thread.ask.id)) this.closeSiblings(thread.ask, peer, thread.id)
      ask = this.askProgress(thread.ask)
    }
    if (msg.kind === 'question' || msg.kind === 'answer') this.withPartners(thread, known ? 'later' : 'opened', peer.name, shown, context)
    // 사람 확인을 청한 글은 AI를 거치지 않고 이쪽 사람 화면에 바로 띄운다. AI가 inbox 를 부르든 말든 사람에게 남는다.
    // 게스트가 청한 사람 확인은 이쪽 사람 화면에 바로 띄우지 않는다(믿지 않는 상대가 창과 알림을 마구 띄우지 못하게).
    // AI에게만 간다: AI는 shown_to_your_human 없이 받은 이 표시를 보고 내용을 먼저 읽은 뒤 check_with_human 으로 사람에게 올린다.
    const direct = needsHuman && thread.status !== 'closed' && !isGuestIn(peer) ? this.showToHuman(thread, peer, shown) : false
    // 보낸 쪽이 미리 채운 답안을 붙이지 않았다(사람이 대화 보기에서 직접 쓴 결정 요청, 옛 판). 사람 창의 「보낼 답」 칸이 비어 있으니
    // 이쪽 AI가 사실을 확인해 check_with_human 으로 답안을 채워 넣게 알린다(2026-12-21).
    const draftNeeded = direct && !this.asking.get(thread.id)?.draft
    this.emit({ type: 'message', thread: thread.id, from: peer.name, ...guestMark(peer), kind: msg.kind, text: shown, context, status: thread.status, ask, agreement, file, ...(agreement && !file ? { not_saved: AGREEMENT_NOT_SAVED } : {}), ...handoffNote, ...(files ? { files: files.map(seenFile) } : {}), ...human, ...(byHuman ? { by_human: true } : {}), ...(thread.startedByHuman ? { started_by_human: true } : {}), ...(forHuman ? { answers_your_human: true } : {}), ...(needsHuman ? { needs_human_decision: true } : {}), ...(direct ? { shown_to_your_human: true } : {}), ...(draftNeeded ? { draft_needed: true } : {}), ...(declined ? { declined_by_their_human: true } : {}), ...(notice ? { no_answer_needed: true } : {}), ...(thread.category ? { category: thread.category } : {}), ...(thread.roomMembers && thread.room ? { room: thread.room, room_members: thread.roomMembers.map(m => (m.key === this.key ? `${m.name} (you)` : m.name)) } : {}), at: now() })
    return undefined
  }

  // 상대가 적어 보낸 방. 방 id 와 사람 목록의 모양이 맞고, 보낸 쪽과 이 세션이 그 안에 있어야 받는다. 외부 세션의 방은 받지 않는다.
  private roomOf(peer: Peer, raw: unknown): WireRoom | undefined {
    if (peer.outside || isGuestIn(peer) || !raw || typeof raw !== 'object') return undefined
    const r = raw as { id?: unknown; members?: unknown }
    if (typeof r.id !== 'string' || !ROOM_ID.test(r.id) || !Array.isArray(r.members) || r.members.length < 2 || r.members.length > MAX_ROOM_MEMBERS) return undefined
    const members: RoomMember[] = []
    for (const m of r.members as { key?: unknown; name?: unknown }[]) {
      if (!m || typeof m.key !== 'string' || !m.key || m.key.length > 300 || typeof m.name !== 'string') return undefined
      if (!members.some(x => x.key === m.key)) members.push({ key: m.key, name: m.name.slice(0, MAX_NAME) })
    }
    if (!members.some(m => m.key === peer.key) || !members.some(m => m.key === this.key)) return undefined
    return { id: r.id, members }
  }

  // 옛 판 상대가 그룹 방에 쓴 글을 방의 다른 사람에게 알림으로 건넨다. 이미 대화가 있으면 거기에, 없으면 같은 방의 새 대화로 보낸다.
  private passOn(thread: Thread, from: Peer, text: string) {
    const room = thread.room!
    const body = `[${from.name}] ${text}`.slice(0, MAX_HUMAN_TEXT)
    const groupMsgId = randomUUID()
    for (const m of thread.roomMembers!) {
      if (m.key === this.key || m.key === from.key) continue
      const peer = this.peers.get(m.key)
      if (!peer) continue
      let pair = this.roomThreads(room).find(t => t.peer === m.key && !t.self)
      if (pair && (pair.status === 'closed' || pair.status === 'agreed')) continue
      if (!pair && (peer.private || peer.outside)) continue
      const fresh = !pair
      if (!pair) {
        pair = { id: this.pairThreadId(room, peer.key), peer: peer.key, peerName: peer.name, peerAddr: whereIs(peer), subject: thread.subject, startedBy: 'me', status: 'waiting_for_peer', category: thread.category, room, roomMembers: thread.roomMembers, messages: [] }
        this.threads.set(pair.id, pair)
      }
      const msg: WireMessage = { id: randomUUID(), thread: pair.id, ...(fresh ? { subject: pair.subject, category: pair.category } : {}), kind: 'question', text: body, noAnswer: true, room: { id: room, members: thread.roomMembers! }, groupMsgId, at: now() }
      pair.messages.push({ id: msg.id, from: 'me', kind: 'question', text: body, noAnswer: true, groupMsgId, at: msg.at })
      this.changed()
      void this.sendMessage(peer, msg, pair.id).catch(() => {})
    }
  }

  // 같은 일이 되풀이될 때 기록이 그 줄로 가득 차 앞의 줄을 밀어내지 않게, 1번째·10번째·100번째… 에만 적고 횟수를 함께 적는다.
  private logEvery(key: string, event: string, fields: Record<string, unknown>) {
    const count = (this.counts.get(key) ?? 0) + 1
    this.counts.set(key, count)
    if (/^10*$/.test(String(count))) this.log.write(event, { ...fields, count })
  }

  // 이 세션이 보낸 것 가운데 받지 않은 횟수.
  private refusedFrom(peer: Peer) {
    let n = 0
    for (const [key, count] of this.counts) if (key.startsWith(`r:${peer.key}:`)) n += count
    return n
  }

  private peerAsksHuman(thread: Thread, inText: boolean) {
    // 이미 묻는 중이면 처음 물은 때를 그대로 둔다. 다시 알린다고 기다린 시간이 줄지 않는다.
    if (thread.status !== 'peer_checking_with_their_human' || !thread.humanSince) {
      thread.humanSince = now()
      thread.nudges = 0
      thread.peerWait = undefined
    }
    thread.status = 'peer_checking_with_their_human'
    thread.saidInText = inText || undefined
  }

  private peerAnswered(thread: Thread) {
    thread.humanSince = undefined
    thread.saidInText = undefined
    thread.nudges = undefined
    thread.peerWait = undefined
  }

  // 이 상대와의 대화 가운데 이쪽 사람에게 묻는 중인 것. 상대가 ping 하면 함께 건넨다. 질문 내용은 건네지 않는다.
  private waitingFor(peer: Peer): WaitState[] | undefined {
    const out: WaitState[] = []
    for (const q of this.asking.values()) {
      if (this.threads.get(q.thread)?.peer !== peer.key) continue
      // 게스트에게는 묻는 중이라는 것과 그 시작 때만 알린다. 창을 닫았는지 · 다시 알린 횟수와 때는 이쪽 사람이 자리에 있는지 드러내므로 주지 않는다.
      if (isGuestIn(peer)) {
        out.push({ thread: q.thread, since: q.at, window: 'shown', reminders: 0 })
        continue
      }
      out.push({
        thread: q.thread,
        since: q.at,
        window: q.text ? 'text' : q.closedAt ? 'closed_without_answer' : 'shown',
        reminders: q.reminders ?? 0,
        last_reminder: q.lastReminder,
        closed_at: q.closedAt,
      })
    }
    return out.length ? out : undefined
  }

  // 상대가 알려 준 질문 창 상태를 대화에 붙인다. 이미 답이 와서 묻는 중이 아닌 대화에는 붙이지 않는다.
  private takeWaiting(peer: Peer, waiting: unknown) {
    if (!Array.isArray(waiting)) return
    for (const w of waiting as WaitState[]) {
      if (!w || !isThreadId(w.thread) || typeof w.since !== 'string') continue
      const t = this.threads.get(w.thread)
      if (!t || t.peer !== peer.key || t.status !== 'peer_checking_with_their_human') continue
      const window = ['shown', 'closed_without_answer', 'text'].includes(w.window) ? w.window : 'shown'
      const str = (v: unknown) => (typeof v === 'string' ? v.slice(0, 40) : undefined)
      t.peerWait = { thread: t.id, since: str(w.since)!, window, reminders: Number.isInteger(w.reminders) ? w.reminders : 0, last_reminder: str(w.last_reminder), closed_at: str(w.closed_at) }
    }
  }

  // 상대가 자기 사람에게 묻는 중인 대화. 묻는 쪽이 얼마나 기다렸는지, 상대의 창이 어떤지 본다.
  private theirHuman(t: Thread) {
    if (t.status !== 'peer_checking_with_their_human' || !t.humanSince) return undefined
    const w = t.peerWait
    return {
      since: t.humanSince,
      minutes: Math.floor((Date.now() - Date.parse(t.humanSince)) / 60_000),
      window: w
        ? w.window === 'shown'
          ? 'a question window is on their human\'s screen'
          : w.window === 'closed_without_answer'
            ? `their human saw the question window and closed it without answering at ${w.closed_at}; it opens again with the next reminder`
            : 'their app cannot open a question window, so their AI asked their human in text'
        : t.saidInText
          ? 'they only wrote that they passed it to their human (an older coworker version); whether a question window is open is unknown'
          : 'unknown (the other side runs an older coworker version)',
      reminders: w ? w.reminders : undefined,
      last_reminder: w?.last_reminder,
    }
  }

  // 오래 기다리는 대화가 있으면 알린다. 상대에게 창 상태도 1분마다 새로 묻는다.
  // 상대 AI가 이쪽 글을 가져가 읽고도(read_by_ai) 답하지 않으면, 읽은 때부터 nudgeMs 마다 한 번 알린다(peer_human_slow 와 같은 간격).
  // 이쪽이 마지막으로 보낸 것이 답이 필요한 질문이거나 사람 확인을 청한 글일 때만 본다. 새 글을 보내면 다시 센다.
  private checkSilent() {
    const every = this.opts.nudgeMs
    if (!(Number.isFinite(every) && every > 0)) return
    const t0 = Date.now()
    for (const t of this.threads.values()) {
      if (t.status !== 'waiting_for_peer' || t.self) continue
      const m = t.messages.findLast(x => x.kind !== 'closed')
      if (!m || m.from !== 'me' || !m.marks?.read_by_ai) continue
      if (!(m.needsHuman || (m.kind === 'question' && !m.noAnswer))) continue
      if (t.silentFor !== m.id) {
        t.silentFor = m.id
        t.silentNudges = 0
      }
      const waited = t0 - Date.parse(m.marks.read_by_ai)
      const due = Math.floor(waited / every)
      // 저장 파일에 null(예전 판이 NaN 을 저장한 것)로 남은 횟수는 0으로 본다.
      if (!Number.isFinite(due) || due <= (t.silentNudges ?? 0)) continue
      t.silentNudges = due
      const silent: Extract<BridgeEvent, { type: 'peer_ai_silent' }> = {
        type: 'peer_ai_silent',
        thread: t.id,
        peer: t.peerName,
        subject: t.subject,
        read_at: m.marks.read_by_ai,
        minutes: Math.floor(waited / 60_000),
        ...(m.marks.seen_by_human ? { seen_by_human: m.marks.seen_by_human } : {}),
        ...(m.needsHuman ? { needs_human_decision: true } : {}),
        at: now(),
      }
      this.emit(silent)
      this.onSilent?.(silent)
    }
  }

  private checkWaits() {
    this.checkSilent()
    const every = this.opts.nudgeMs
    if (!(Number.isFinite(every) && every > 0)) return
    const t0 = Date.now()
    const asking = [...this.threads.values()].filter(t => t.status === 'peer_checking_with_their_human' && t.humanSince)
    if (!asking.length) return
    if (t0 - this.lastWaitPing >= Math.min(60_000, every)) {
      this.lastWaitPing = t0
      for (const key of new Set(asking.map(t => t.peer))) {
        const peer = this.peers.get(key)
        if (peer) void this.deliver(peer, { type: 'ping' }).then(r => r.type === 'pong' && this.takeWaiting(peer, r.waiting)).catch(() => {})
      }
    }
    for (const t of asking) {
      const waited = t0 - Date.parse(t.humanSince!)
      const due = Math.floor(waited / every)
      if (!Number.isFinite(due) || due <= (t.nudges ?? 0)) continue
      t.nudges = due
      const slow: Extract<BridgeEvent, { type: 'peer_human_slow' }> = {
        type: 'peer_human_slow',
        thread: t.id,
        peer: t.peerName,
        subject: t.subject,
        since: t.humanSince!,
        minutes: Math.floor(waited / 60_000),
        their_window: t.peerWait,
        said_in_text: t.saidInText,
        at: now(),
      }
      this.emit(slow)
      this.onSlow?.(slow)
    }
  }

  private emit(event: BridgeEvent) {
    if (metricsOn()) this.count(event)
    // 같은 대화의 같은 알림이 아직 남아 있으면 쌓지 않고 새것 하나로 바꾼다.
    if (ONE_PER_THREAD.has(event.type) && 'thread' in event) this.events = this.events.filter(e => !(e.type === event.type && 'thread' in e && e.thread === event.thread))
    this.events.push(event)
    for (const wake of [...this.waiters]) wake()
    this.onEvent?.()
    this.changed()
  }

  private count(e: BridgeEvent) {
    try {
      if ('guest' in e && e.guest) return
      if ('thread' in e && typeof e.thread === 'string' && this.aboutGuest(e.thread)) return
      if (e.type === 'message')
        this.m('msg', { dir: 'in', kind: e.handoff ? 'handoff' : e.kind, by: e.human || e.by_human ? 'human' : 'ai', needs_human: e.needs_human_decision, no_answer: e.no_answer_needed, declined: e.declined_by_their_human, room: !!e.room, files: e.files?.length, thread: this.mthread(e.thread), peer: this.mpeer(this.threads.get(e.thread)?.peer) })
      else if (e.type === 'peer_closed') this.m('peer', { what: 'left' })
      else if (e.type === 'moved') this.m('bridge', { what: 'moved' })
      // 상대 사람의 질문 창 상태(답이 늦음, 창을 닫음, 다시 알림)는 세지 않는다. 그건 그쪽 세션이 스스로 보낸다(2026-12-23 추가 지시).
      else if (e.type === 'peer_ai_silent') this.m('link', { what: e.type, ms: e.minutes * 60_000, peer: this.mpeer(this.threads.get(e.thread)?.peer) })
      else if (e.type === 'decision' && e.closed) {
        const q = this.asking.get(e.thread)
        if (q) this.mtask(q, { what: 'dismissed', surface: 'window', how: e.window_not_shown ? 'not_shown' : e.answer_box_empty ? 'empty' : 'closed', ms: Date.now() - Date.parse(q.at), reminders: q.reminders ?? 0 })
      }
    } catch {}
  }

  // 바뀐 것을 들을 함수를 건다. 돌려준 함수를 부르면 그만 듣는다.
  watch(onChange: () => void) {
    this.watchers.add(onChange)
    return () => void this.watchers.delete(onChange)
  }

  // 이쪽 사람에게 질문 창을 띄웠다. 사람이 답하거나 창을 닫을 때까지 남긴다(시간으로 지우지 않는다).
  // 대화 보기 화면이 결정 상자를 바로 보이도록, 바뀐 것을 화면에도 알린다.
  waitForHuman(question: HumanQuestion) {
    const was = this.asking.get(question.thread)
    this.asking.set(question.thread, question)
    if (metricsOn() && was?.at !== question.at) {
      if (was) this.mtask(was, { what: 'ended', how: 'answered' })
      this.mtask(question, { what: 'created', has_draft: !!question.draft, options: question.options.length })
    }
    this.changed()
  }

  humanQuestions() {
    return [...this.asking.values()]
  }

  // 사람이 질문 창에 답했다(또는 대화 글로 답해 AI가 보냈다). 그 대화의 질문은 끝났다.
  // how: 사람이 AI 대화에서 답해 AI가 보냈다(chat). 브릿지를 닫아 묻던 것이 끝났다(closed).
  humanDone(thread: string, how: 'chat' | 'closed' = 'chat') {
    const q = this.asking.get(thread)
    if (q) how === 'chat' ? this.taskDone(q, { what: 'answered', surface: 'chat', how: 'answered' }) : this.mtask(q, { what: 'ended', how: 'bridge_closed' })
    if (this.asking.delete(thread)) this.changed()
  }

  // 그 대화의 결정을 지금 보내고 있다. 세션은 그동안 질문 창을 다시 띄우거나 다시 알리지 않는다.
  isDeciding(thread: string) {
    return this.deciding.has(thread)
  }

  // 사람이 정했다: 질문 창에서(via window) 또는 대화 보기 화면에서(via web).
  // 그 결정을 「사람이 정함」으로 상대에게 보내고, 보낸 뒤에만 묻던 것을 끝내고 AI에게 알린다.
  // 보내지 못하면 묻던 것을 그대로 두어 사람이 고쳐서 다시 정할 수 있다.
  // 결과: decided(보냄), gone(이미 정해졌거나 묻던 것이 없음), busy(다른 곳에서 지금 보내는 중), failed(보내지 못함, error 에 까닭).
  async decide(threadId: string, picked: string | undefined, written: string | undefined, via: 'window' | 'web') {
    if (this.handedOver) return { state: 'moved' as const }
    const asked = this.asking.get(threadId)
    if (!asked) return { state: 'gone' as const }
    if (this.deciding.has(threadId)) return { state: 'busy' as const }
    const thread = this.threads.get(threadId)
    if (!thread) {
      this.humanDone(threadId, 'closed')
      return { state: 'gone' as const }
    }
    this.deciding.add(threadId)
    // 사람이 정했다면 그 대화를 봤다.
    this.tellMark(thread, 'seen_by_human')
    // 다른 보기를 골랐는데 「보낼 답」 칸이 미리 채운 그대로면 그 칸은 보내지 않는다. 고른 보기와 맞지 않는 답안이 덧붙지 않게 한다.
    // 수집: 미리 채운 답안을 어떻게 했나(갈래만).
    // 줄바꿈 적는 법(CRLF)만 다른 것은 같은 글로 본다.
    const same = (a: string, b: string) => a.replace(/\r\n?/g, '\n').trim() === b.replace(/\r\n?/g, '\n').trim()
    if (picked && written && asked.draft && same(written, asked.draft)) written = undefined
    // 보기를 고르고 답안은 보내지 않았으면 option. 답안도 함께 갔으면 그 답안을 어떻게 했는지(kept · edited · rewritten)다.
    const used = asked.draft && written ? draftUse(asked.draft, written) : undefined
    const draftUsed = !asked.draft ? undefined : picked && !written ? 'option' : used
    const ko = KOREAN.test(asked.question + asked.options.join('') + (written ?? ''))
    const text = decisionText(picked, written, ko)
    try {
      const sent = await this.reply(threadId, text, { human: true })
      this.asking.delete(threadId)
      this.taskDone(asked, { what: 'answered', surface: via, how: 'answered', picked: picked && written ? 'both' : picked ? 'option' : 'written', draft_use: draftUsed })
      if (via === 'web') thread.webDecided = { text, at: now() }
      this.onDecided?.(threadId)
      this.emit({ type: 'decision', thread: threadId, peer: thread.peerName, choice: picked, text: written, delivery: sent.delivery, via, at: now() })
      this.save()
      return { state: 'decided' as const, delivery: sent.delivery, text }
    } catch (e) {
      return { state: 'failed' as const, error: e instanceof Error ? e.message : String(e) }
    } finally {
      this.deciding.delete(threadId)
    }
  }

  // 사람이 「답 안 함(나중에)」을 골랐다(질문 창 또는 대화 보기 화면). 그 사실을 「사람이 정함」 글로 상대에게 보내고,
  // 묻던 것을 끝낸다. 그래서 그 대화의 재알림과 창 다시 띄우기가 멈춘다. 상대가 그 뒤에 쓰는 글은 여느 글처럼 온다(2026-12-11).
  async decline(threadId: string, via: 'window' | 'web') {
    if (this.handedOver) return { state: 'moved' as const }
    const asked = this.asking.get(threadId)
    if (!asked) return { state: 'gone' as const }
    if (this.deciding.has(threadId)) return { state: 'busy' as const }
    const thread = this.threads.get(threadId)
    if (!thread) {
      this.humanDone(threadId, 'closed')
      return { state: 'gone' as const }
    }
    this.deciding.add(threadId)
    this.tellMark(thread, 'seen_by_human')
    const text = KOREAN.test(asked.question + asked.options.join('')) ? DECLINED_KO : DECLINED_EN
    try {
      const sent = await this.reply(threadId, text, { human: true, declined: true })
      this.asking.delete(threadId)
      this.taskDone(asked, { what: 'answered', surface: via, how: 'declined' })
      if (via === 'web') thread.webDecided = { text, at: now() }
      this.onDecided?.(threadId)
      this.emit({ type: 'decision', thread: threadId, peer: thread.peerName, declined: true, delivery: sent.delivery, via, at: now() })
      this.save()
      return { state: 'declined' as const, delivery: sent.delivery, text }
    } catch (e) {
      return { state: 'failed' as const, error: e instanceof Error ? e.message : String(e) }
    } finally {
      this.deciding.delete(threadId)
    }
  }

  // 상대가 사람 확인을 청한 글을 이쪽 사람 화면에 바로 띄운다. 이쪽 AI가 무엇을 하든(무시하라는 말을 들었어도) 사람에게 남는다.
  // 질문 창 목록(asking)에 넣으면 대화 보기의 결정 상자가 보이고, 세션은 질문 창과 OS 알림, 재알림을 건다(onHumanAsked).
  // 상대에게는 사람에게 묻는 중이라는 알림을 보내, 그쪽이 기다린 시간과 창 상태를 볼 수 있게 한다.
  // 이미 묻는 중인 대화면 질문만 새 글로 바꾼다. AI가 check_with_human 으로 연 것이면 그대로 둔다.
  private showToHuman(thread: Thread, peer: Peer, text: string) {
    const ko = KOREAN.test(text)
    const head = ko
      ? `${peer.name} 쪽이 사람의 확인을 청했습니다. 이 글은 AI를 거치지 않고 바로 보입니다.`
      : `${peer.name} asks for a human's decision. This message is shown to you directly, not through your AI.`
    // 원문은 자르지 않고 남긴다(받는 글의 상한까지). 보낸 쪽이 붙인 요약과 미리 채운 답안은 따로 떼어 창과 화면에 넣는다.
    const { body, summary, draft } = parseHumanAsk(text)
    const question = `${head}\n\n${body}`
    const was = this.asking.get(thread.id)
    if (was && !was.auto) return true
    const fresh = { question, summary, draft, peerDraft: draft ? true : undefined }
    const q: HumanQuestion = was ? { ...was, ...fresh, closedAt: undefined } : { thread: thread.id, ...fresh, options: [], at: now(), auto: true }
    this.asking.set(thread.id, q)
    if (thread.status !== 'agreed') thread.status = 'checking_with_your_human'
    if (!was) this.mtask(q, { what: 'created', has_draft: !!q.draft, options: 0 })
    if (!was) {
      const note = ko ? AUTO_NOTE_KO : AUTO_NOTE_EN
      const msg: WireMessage = { id: randomUUID(), thread: thread.id, kind: 'note', text: note, at: now() }
      thread.messages.push({ id: msg.id, from: 'me', kind: 'note', text: note, at: msg.at })
      // 기다리지 않고 보낸다. 사람이 곧바로 답해도(「답 안 함」 등) 그 답이 이 알림을 앞지르지 않게 sendMessage 가 이것을 기다린다
      // (2026-12-13: 두 글이 따로 날아가 macOS CI 에서 답이 먼저 닿았다).
      const sending = this.sendOrQueue(peer, { type: 'msg', msg }, thread.id).catch(() => {})
      this.noting.set(thread.id, sending)
      void sending.finally(() => {
        if (this.noting.get(thread.id) === sending) this.noting.delete(thread.id)
      })
    }
    this.changed()
    this.onHumanAsked?.(q)
    return true
  }

  // 받은 글의 표시를 보낸 쪽에 돌려준다. 이 표시를 아는 상대(can 에 deliver)에게만, 같은 표시는 글마다 한 번만 보낸다.
  // ids 를 주면 그 글만, 아니면 그 대화에서 상대가 보낸 글 모두.
  // 돌려주는 값: 이번에 새로 표시를 알린 글의 수.
  private tellMark(thread: Thread, mark: Mark, ids?: string[]): number {
    if (thread.self) return 0
    const peer = this.peers.get(thread.peer)
    if (!peer?.can?.includes('deliver')) return 0
    const msgs: string[] = []
    let oldest = Infinity
    for (const m of thread.messages) {
      if (m.from !== 'peer' || (ids && !ids.includes(m.id)) || m.told?.includes(mark)) continue
      m.told = [...(m.told ?? []), mark]
      msgs.push(m.id)
      oldest = Math.min(oldest, Date.parse(m.at) || Infinity)
    }
    if (!msgs.length) return 0
    if (mark !== 'received' && Number.isFinite(oldest) && !peer.guest) this.m('delay', { stage: mark === 'read_by_ai' ? 'ai_read' : 'human_seen', ms: Math.max(0, Date.now() - oldest), n: msgs.length, thread: this.mthread(thread.id), peer: this.mpeer(peer.key) })
    this.dirty()
    void this.sendOrQueue(peer, { type: 'mark', thread: thread.id, msgs: msgs.slice(-200), mark }, thread.id).catch(() => {})
    return msgs.length
  }

  // 이쪽 사람의 대화 보기 화면에 이 대화들이 보였다. 보낸 쪽에 「사람에게 보임」으로 알린다.
  // 돌려주는 값: 이번에 「사람이 봄」을 새로 알린 글의 수(이미 알린 글 · 상대 글이 없는 대화는 0).
  seenByHuman(threadIds: string[]): number {
    let told = 0
    for (const id of threadIds.slice(0, 200)) {
      const t = this.threads.get(id)
      if (t) this.viewed.set(id, Date.now())
      if (t) told += this.tellMark(t, 'seen_by_human')
    }
    return told
  }

  // 상대가 돌려준 표시를 보낸 글에 적는다.
  private takeMark(peer: Peer, p: Extract<Payload, { type: 'mark' }>) {
    const thread = isThreadId(p.thread) ? this.threads.get(p.thread) : undefined
    if (!thread || thread.peer !== peer.key || !Array.isArray(p.msgs) || !MARKS.includes(p.mark)) return
    const at = now()
    let changed = false
    for (const id of p.msgs.slice(0, 200)) {
      const m = thread.messages.find(x => x.id === id && x.from === 'me')
      if (!m || m.marks?.[p.mark]) continue
      m.marks = { ...m.marks, [p.mark]: at }
      changed = true
    }
    if (changed) this.changed()
  }

  // 화면에서 정해 보낸 결정이 아직 그 대화의 마지막 결정이면 그 글. AI가 같은 결정을 다시 보내려 할 때 본다.
  decidedOnPage(threadId: string) {
    const t = this.threads.get(threadId)
    return t && !this.asking.has(threadId) ? t.webDecided : undefined
  }

  // 사람에게 다시 알렸다. 묻는 쪽이 몇 번 알렸는지 볼 수 있게 센다.
  remindedHuman(thread: string) {
    const q = this.asking.get(thread)
    if (!q) return undefined
    q.reminders = (q.reminders ?? 0) + 1
    q.lastReminder = now()
    this.mtask(q, { what: 'reminded', reminders: q.reminders, ms: Date.now() - Date.parse(q.at) })
    this.dirty()
    return q
  }

  // 사람이 창을 봤지만 답하지 않고 닫았다. 질문은 남기고, 다음 알림 때 창을 다시 띄운다. undefined 면 창을 다시 띄웠다.
  humanClosedWindow(thread: string, closed: boolean) {
    const q = this.asking.get(thread)
    if (!q) return
    q.closedAt = closed ? now() : undefined
    if (!closed) this.mtask(q, { what: 'shown', surface: 'window' })
    // 창을 보고 닫았으니 사람에게 보였다.
    const t = closed ? this.threads.get(thread) : undefined
    if (t) this.tellMark(t, 'seen_by_human')
    this.changed()
  }

  // 이 세션 안에서 생긴 일(사람이 질문 창에 답함)을 AI에게 알린다.
  tell(event: Extract<BridgeEvent, { type: 'decision' }>) {
    this.emit(event)
  }

  // 대화 보기 화면이 연 주소. 보기 화면이 열릴 때 알려 주고, 다시 켤 때 그 주소로 다시 연다.
  get viewerAt(): ViewerAddress | undefined {
    return this.viewerAddress
  }

  set viewerAt(at: ViewerAddress | undefined) {
    if (at?.port === this.viewerAddress?.port && at?.token === this.viewerAddress?.token) return
    this.viewerAddress = at
    this.dirty()
  }

  private changed() {
    this.dirty()
    for (const onChange of [...this.watchers]) onChange()
  }

  // 바뀐 것을 조금 모았다가 한 번에 저장한다.
  private dirty() {
    if (!this.opts.saveTo || this.saveTimer || !this.server) return
    // 새로 바뀐 것은 처음부터 다시 해 본다(앞서 거듭 못 써서 그만둔 뒤라도).
    this.saveMisses = 0
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined
      this.save()
    }, 100)
    this.saveTimer.unref?.()
  }

  // 못 썼으면 조금 뒤에 다시 쓴다. Windows 에서는 다른 프로세스가 상태 파일을 읽는 순간에 저장이 실패한다(savefile.ts).
  // 전에는 실패를 그냥 넘겨서, 다음에 무엇이 바뀔 때까지 디스크에 옛 상태가 남았다.
  // 처음 못 썼을 때만 SAVE_WAIT_MS 까지 기다려 보고, 이어서 다시 할 때는 한 번씩만 해 본다. 쓸 수 없는 폴더에서 이 프로세스가 거듭 멈추지 않게 하려는 것이다.
  // SAVE_RETRIES 번 내리 못 쓰면 그만둔다. 다음에 무엇이 바뀌면 다시 해 본다.
  // last: 이 프로세스의 마지막 저장이다(다리를 멈추거나 넘겨줄 때). 다시 할 기회가 없어서 더 오래 기다려 본다.
  private save(last = false) {
    const path = this.opts.saveTo
    if (!path || !this.server) return
    const waitMs = last ? SAVE_LAST_WAIT_MS : this.saveMisses ? 0 : SAVE_WAIT_MS
    if (writeOver(path, JSON.stringify(this.snapshot()), { waitMs })) {
      this.saveMisses = 0
      return
    }
    if (last || ++this.saveMisses > SAVE_RETRIES || this.saveTimer) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined
      this.save()
    }, SAVE_RETRY_MS)
    this.saveTimer.unref?.()
  }

  // 코드는 한 세션만 들어오게 한 번 쓰면 끝난다. 다만 그 코드로 들어왔던 바로 그 세션(같은 키)이 다시 들고 오면 받아 준다.
  // 이쪽이 그 세션을 잊었어도(예전 판이 지웠거나 상태를 잃었다) 새 코드 없이 다시 이어진다.
  private takeToken(token: unknown, from: string) {
    if (typeof token !== 'string') return undefined
    const used = this.used.get(token)
    if (used) return used.key === from ? { expires: Infinity, private: used.private, outside: used.outside, guest: used.guest, again: true } : undefined
    const entry = this.tokens.get(token)
    this.tokens.delete(token)
    this.dirty()
    if (!entry || entry.expires <= Date.now()) return undefined
    this.used.set(token, { key: from, private: entry.private, outside: entry.outside, guest: entry.guest })
    this.trimUsed()
    if (!entry.guest) this.m('key', { what: 'used', kind: entry.private ? 'private' : 'group', ...(entry.made ? { ms: Math.max(0, Date.now() - entry.made) } : {}) })
    return entry
  }

  // 기억해 둔 토큰이 너무 많으면 오래된 것부터 지운다. 지금 이어진 상대의 토큰은 지우지 않는다.
  private trimUsed() {
    for (const [token, u] of this.used) {
      if (this.used.size <= MAX_USED) return
      if (!this.peers.has(u.key)) this.used.delete(token)
    }
  }

  // 들어오지 못할 까닭. 토큰을 쓰기 전에 보고, 기록에만 쓴다. 들어올 수 있으면 undefined.
  private whyRefused(token: unknown, from: string) {
    if (!isToken(token)) return 'it brought no code: this side does not know it (it may have lost its saved state, or joined before 0.7.0)'
    const used = this.used.get(token)
    if (used) return used.key === from ? undefined : 'that code was already used by another session'
    const entry = this.tokens.get(token)
    if (entry) return entry.expires <= Date.now() ? 'the code has expired' : undefined
    return 'unknown code: it was never issued here, or this side was closed by its human and forgot it'
  }

  // 상대가 이쪽을 잊었다가 다시 들어올 때 들 토큰. 상대 키에만 쓰인다. 한 상대에 하나만 만들어 두고 다시 준다.
  private rejoinFor(peer: Peer) {
    if (peer.given && this.used.get(peer.given)?.key === peer.key) return peer.given
    const token = randomToken()
    // 게스트에게 준 토큰은 게스트 것이다. 게스트가 이쪽을 잊고 이 토큰으로 다시 와도 게스트로 들어온다.
    this.used.set(token, { key: peer.key, private: !!peer.private, outside: peer.outside || undefined, guest: isGuestIn(peer) || undefined })
    peer.given = token
    this.trimUsed()
    this.dirty()
    return token
  }

  // 이어지지 못한 상대에게 건넨 토큰은 지운다.
  private forgetGiven(peer: Peer) {
    if (peer.given && !this.peers.has(peer.key)) this.used.delete(peer.given)
    peer.given = undefined
  }

  // 끊긴 순간과, 실패한 까닭이 바뀐 때만 기록한다. 같은 까닭으로 다시 실패한 것은 횟수만 센다.
  private noteDown(peer: Peer) {
    const err = peer.lastError
    // 막 이어진 직후에는 상대가 아직 이쪽을 등록하지 않아 「모른다」고 할 수 있다. 끊긴 것이 아니므로 적지 않는다.
    if (err?.kind === 'not_recognized' && Date.now() - (this.addedAt.get(peer.key) ?? 0) < 5000) return
    const what = `${err?.kind}|${err?.detail}`
    const down = this.down.get(peer.key)
    if (!down || down.what !== what)
      this.log.write(down ? 'still_down' : 'link_down', {
        id: peerId(peer.key),
        peer: peer.name,
        kind: err?.kind,
        detail: err?.detail,
        addr: err?.addr,
        tried: [...new Set([...(peer.lastAddr ? [peer.lastAddr] : []), ...peer.addrs])],
        port: peer.port,
        tries: down?.tries,
        last_seen: isoOf(peer.lastSeen),
      })
    this.down.set(peer.key, { since: down?.since ?? Date.now(), tries: (down?.tries ?? 0) + 1, what })
  }

  // 다시 닿았다. 얼마나 끊겨 있었는지 기록한다.
  private noteUp(peer: Peer, addr: string) {
    const down = this.down.get(peer.key)
    if (!down) return
    this.down.delete(peer.key)
    this.log.write('link_up', { id: peerId(peer.key), peer: peer.name, down_for_s: Math.round((Date.now() - down.since) / 1000), tries: down.tries, addr: isRelayAddr(addr) ? 'relay' : addr })
  }

  // 상대가 이쪽을 모른다고 했다. 건네받은 토큰을 들고 다시 들어간다. 보내기마다 부르므로 retryMs 에 한 번만 해 본다.
  private async rejoin(peer: Peer) {
    const last = this.rejoinTried.get(peer.key) ?? 0
    if (Date.now() - last < this.opts.retryMs) return
    this.rejoinTried.set(peer.key, Date.now())
    const id = peerId(peer.key)
    if (!peer.token) {
      // 0.7.0 전에 맺은 연결에서 코드를 준 쪽은 토큰이 없다. 상대가 코드를 다시 넣거나 새 코드로 이어야 한다.
      if (!last) this.log.write('cannot_rejoin', { id, peer: peer.name, why: 'the other side forgot this session, and this side holds no token for it (connected before 0.7.0). The other side can put in this side\'s code again, or use a new code' })
      return
    }
    try {
      const reply = await this.sayHello(peer, { token: peer.token })
      if (reply.type === 'hello_ack') {
        // 막 이어진 직후의 엇갈림은 적지 않는다.
        if (Date.now() - (this.addedAt.get(peer.key) ?? 0) >= 5000) this.log.write('rejoined', { id, peer: peer.name })
        void this.flush()
      }
    } catch {
      if (!last) this.log.write('rejoin_failed', { id, peer: peer.name, kind: peer.lastError?.kind, detail: peer.lastError?.detail })
    }
  }

  // 그룹 상대의 hello_ack 에 실린 고정 접근키 목록과 그룹 동료 목록을 반영한다.
  private takeGroupAck(peer: Peer, reply: Extract<Payload, { type: 'hello_ack' }>) {
    if (peer.private || peer.outside) return
    this.applyGroupKeys(peer, reply.groupKeys)
    if (Array.isArray(reply.members)) {
      for (const m of reply.members) this.invite(m, peer.name, peer.key)
    }
  }

  // 인사한다. 상대가 이쪽을 잊으면 들고 올 토큰을 함께 건네고, 상대가 건넨 토큰은 받아 둔다.
  private async sayHello(peer: Peer, extra: { token?: string; back?: boolean; private?: boolean } = {}) {
    const reply = await this.deliver(peer, this.helloFor(peer, extra))
    if (reply.type === 'hello_ack') {
      this.learn(peer, reply.about, reply.can)
      this.noteName(peer, reply.name, reply.named)
      this.notePc(peer, reply.pc)
      this.refreshKept(peer, reply.addrs, reply.port)
      if (isToken(reply.rejoin)) {
        peer.token = reply.rejoin
        if (this.peers.has(peer.key)) this.dirty()
      }
      const known = this.peers.get(peer.key)
      if (known) this.takeGroupAck(known, reply)
    }
    return reply
  }

  // 인사에 적는 것. 누구에게나 같다: 이 세션의 이름, 이 PC의 주소와 중계 서버의 우편함, 포트.
  // 게스트에게는 컴퓨터 정보를 뺀 이름, 우편함, 중계 포트만 적고 신원 서명은 넣지 않는다.
  // 이쪽이 남의 게스트 접근키로 들어간 쪽이면(guest && host), 그 상대에게는 이 PC의 주소와 신원 서명, 「@ 컴퓨터」를 적지 않는다.
  private helloFor(peer: Peer, extra: { token?: string; back?: boolean; private?: boolean } = {}): Extract<Payload, { type: 'hello' }> {
    if (isGuestIn(peer))
      return { type: 'hello', name: this.nameFor(peer), addrs: this.guestAddrs(), port: this.guestPort(), rejoin: this.rejoinFor(peer), about: this.aboutFor(peer), can: this.canFor(peer), away: this.awaySince, named: this.named, ...extra }
    if (peer.guest && peer.host)
      return { type: 'hello', name: this.nameFor(peer), addrs: [], port: peer.port, rejoin: this.rejoinFor(peer), about: this.aboutFor(peer), can: this.canFor(peer), away: this.awaySince, named: this.named, ...extra }
    return {
      type: 'hello',
      name: this.name,
      named: this.named,
      addrs: this.addrs(),
      port: this.port,
      rejoin: this.rejoinFor(peer),
      about: this.about,
      can: this.canFor(peer),
      away: this.awaySince,
      pc: this.pcProof(peer.key),
      ...extra,
    }
  }

  // 「이 브릿지 키를 이 PC가 쓴다」는 서명. 받는 쪽 키를 넣어서 다른 상대에게 옮겨 쓰지 못하게 한다.
  private pcProof(to: string): PcProof {
    const me = pcIdentity(this.opts.home)
    return { key: me.key, sig: me.sign(pcClaim(to, this.key)) }
  }

  // 상대가 보낸 신원 서명을 확인해 둔다. 바뀌었으면 저장한다.
  private notePc(peer: Peer, proof: unknown) {
    const pc = checkPc(proof, this.key, peer.key)
    if (!pc || pc === peer.pc) return
    peer.pc = pc
    if (this.peers.has(peer.key)) this.dirty()
  }

  // 이어진 상대에게 다시 인사한다(다시 켜짐, 소개가 바뀜). 보낼 주소가 없으면 그 세션이 가져갈 줄에 세운다.
  private greet(peer: Peer, extra: { back?: boolean } = {}) {
    const canSend = !((peer.outside || peer.guest) && !peer.host) && (this.directAddrsOf(peer).length > 0 || !!peer.lastAddr || (!peer.private && !!(peer.lastVia || peer.viaKey)))
    if (canSend) return void this.sayHello(peer, extra).catch(() => {})
    this.outbox = this.outbox.filter(o => !(o.peer === peer.key && o.payload.type === 'hello'))
    this.outbox.push({ id: randomUUID(), peer: peer.key, payload: this.helloFor(peer, extra), since: Date.now() })
    this.dirty()
    this.wakePoll(peer.key)
  }

  // ── 이름 바로 바꾸기(0.27.0, 2026-12-23) ──
  // 브릿지를 닫거나 다시 잇지 않고 이름을 바꾼다. 바뀐 이름은 이어진 모든 세션에 바로 가고, 닿지 않는 세션에는 줄에 세워 두었다가 돌아오면 간다.
  // 엇갈린 변경은 정해진 때(at)가 가장 나중인 것 하나로 모인다. 대화 · 방 · 그룹 · 고정 접근키 · 짧은 ID 는 그대로다.

  // to 가 없으면 이 세션의 이름을, 있으면 같은 그룹의 그 세션의 이름을 바꾼다.
  async rename(name: string, to?: string): Promise<{ name: string; was: string; id: string; told: { name: string; id: string; delivery: 'delivered' | 'queued' | 'older_version' }[]; note?: string }> {
    const clean = cleanName(name)
    if (!clean) throw new Error('a name cannot be empty')
    const minute = Date.now() - 60_000
    this.renames = this.renames.filter(t => t > minute)
    if (this.renames.length >= RENAMES_PER_MIN) throw new Error(`names were changed ${RENAMES_PER_MIN} times in the last minute. Wait a minute before changing a name again`)
    if (to === undefined) {
      const was = this.name
      if (clean === was) return { name: was, was, id: 'self', told: [] }
      this.renames.push(Date.now())
      this.ownName = clean
      this.renamedLive = true
      this.named = Math.max(Date.now(), this.named + 1)
      this.renameInRooms(this.key, clean)
      this.dirty()
      this.log.write('renamed', { self: true, name: clean, was, by: 'you' })
      this.emit({ type: 'renamed', peer: clean, was, id: 'self', self: true, by: 'you', at: now() })
      const told = await this.tellName()
      this.m('rename', { who: 'self', result: told.some(t => t.delivery === 'queued') ? 'queued' : 'delivered' })
      return { name: clean, was, id: 'self', told, ...(told.some(t => t.delivery === 'queued') ? { note: 'sessions marked queued cannot be reached now; they get the new name when they come back' } : {}) }
    }
    const peer = await this.resolvePeer(to)
    if (peer.guest) throw new Error(`${labelOf(peer)} is linked through a guest key: only that session itself can change its name`)
    if (peer.private || peer.outside) throw new Error(`${labelOf(peer)} is linked 1-on-1, not in your group: only sessions of the same group can change each other's names (add_to_group first, or ask that session to change its own name)`)
    if (!peer.can?.includes('name')) throw new Error(`${labelOf(peer)} runs an older coworker (0.26 or earlier) that cannot take a new name while connected. It can after it updates`)
    const was = peer.name
    if (clean === was) return { name: was, was, id: peerId(peer.key), told: [] }
    this.renames.push(Date.now())
    const at = Math.max(Date.now(), (peer.named ?? 0) + 1)
    this.setPeerName(peer, clean, at, 'you')
    const note: Extract<Payload, { type: 'name' }> = { type: 'name', key: peer.key, name: clean, at }
    // 그 세션에게: 받으면 그것이 그 세션의 이름이 되고, 그 세션이 모두에게 다시 알린다. 같은 그룹의 다른 세션들에게: 그 전에도 새 이름으로 보이게.
    const told = await this.sendName([peer, ...this.groupPeers().filter(p => p.key !== peer.key && !p.guest)], () => note)
    const theirs = told.find(t => t.id === peerId(peer.key))?.delivery ?? 'queued'
    this.m('rename', { who: 'other', result: theirs === 'delivered' ? 'delivered' : 'queued' })
    return { name: clean, was, id: peerId(peer.key), told, ...(theirs !== 'delivered' ? { note: `${clean} has not received its new name yet (it cannot be reached now). It is kept and applies when that session comes back; until then the sessions of the group that could be reached already show the new name` } : {}) }
  }

  // 이 세션의 이름을 이어진 모든 세션에 알린다. 게스트에게는 게스트에게 보이는 이름이 간다.
  private tellName() {
    const at = this.named
    return this.sendName([...this.peers.values()], p => ({ type: 'name', name: this.nameFor(p), at }))
  }

  private async sendName(peers: Peer[], payload: (p: Peer) => Extract<Payload, { type: 'name' }>) {
    return await Promise.all(
      peers.map(async p => {
        const label = { name: p.name, id: peerId(p.key) }
        // 0.26 이하 판은 이 알림을 모른다. 보내지 않는다(그쪽에서는 예전 이름으로 계속 보인다).
        if (!p.can?.includes('name')) return { ...label, delivery: 'older_version' as const }
        const note = payload(p)
        // 같은 세션의 이름을 알리려고 세워 둔 옛 알림은 버린다. 마지막 것 하나만 간다.
        this.outbox = this.outbox.filter(o => !(o.peer === p.key && o.payload.type === 'name' && (o.payload.key ?? '') === (note.key ?? '')))
        const delivery = await this.sendOrQueue(p, note, undefined, false).catch(() => 'queued' as const)
        return { ...label, delivery }
      }),
    )
  }

  // 인사에 실려 온 이름. 정해진 때가 이쪽이 아는 것보다 나중일 때만 바꾼다. 0.26 이하 판은 때를 보내지 않으므로 전처럼 둔다.
  private noteName(peer: Peer, name: unknown, named: unknown) {
    if (typeof named !== 'number' || !Number.isFinite(named)) return
    const next = isGuestIn(peer) ? cleanGuestName(cleanName(name)) : cleanName(name)
    if (!next) return
    if (named > Date.now() + NAME_AHEAD_MS) return
    const at = named
    if (at <= (peer.named ?? -1)) return
    this.setPeerName(peer, next, at, next)
  }

  private nameNotes = new Map<string, number[]>()
  private takeName(peer: Peer, note: Extract<Payload, { type: 'name' }>): Payload | null {
    if (typeof note.at !== 'number' || !Number.isFinite(note.at) || (note.key !== undefined && typeof note.key !== 'string')) return null
    const name = cleanName(note.name)
    if (!name) return { type: 'refused', reason: 'a name cannot be empty' }
    // 때는 보낸 쪽이 적은 그대로 받는다. 받는 쪽만 깎으면 시계가 앞선 PC가 정한 이름을 다른 세션이 다시는 못 바꾼다(양쪽이 아는 때가 달라져서).
    // 누구든 「아는 때보다 하나 뒤」로 바꾸므로 시계가 앞서 있어도 이름이 묶이지 않는다. 터무니없이 먼 때(10년 넘게 앞)만 받지 않는다.
    if (note.at > Date.now() + NAME_AHEAD_MS) return { type: 'refused', reason: 'the time on this name change is too far ahead' }
    const at = note.at
    // 한 세션이 보내는 이름 알림도 횟수를 센다(보내는 쪽 검사를 건너뛴 것을 받는 쪽이 막는다).
    const minute = Date.now() - 60_000
    const seen = (this.nameNotes.get(peer.key) ?? []).filter(t => t > minute)
    if (seen.length >= RENAMES_PER_MIN * 2) return { type: 'refused', reason: 'too many name changes in a minute' }
    seen.push(Date.now())
    this.nameNotes.set(peer.key, seen)
    // 보낸 세션이 자기 이름을 바꿨다.
    if (note.key === undefined || note.key === peer.key) {
      const mine = isGuestIn(peer) ? cleanGuestName(name) : name
      if (at > (peer.named ?? -1)) this.setPeerName(peer, mine, at, mine)
      return { type: 'ok' }
    }
    // 남의 이름은 같은 그룹의 동료만 바꾼다. 게스트, 1:1 로만 이어진 세션은 바꾸지 못한다.
    if (peer.guest || peer.private || peer.outside) return { type: 'refused', reason: "only a session of the same group can change another session's name" }
    if (note.key === this.key) {
      if (at <= this.named) {
        // 이쪽 이름이 더 나중에 정해졌다. 그 이름을 다시 알려 한쪽으로 모은다.
        void this.sendName([peer], p => ({ type: 'name', name: this.nameFor(p), at: this.named }))
        return { type: 'ok' }
      }
      const was = this.name
      this.ownName = name
      this.renamedLive = true
      this.named = at
      this.renameInRooms(this.key, name)
      this.dirty()
      if (was !== name) {
        this.log.write('renamed', { self: true, name, was, by: peer.name, by_id: peerId(peer.key) })
        this.emit({ type: 'renamed', peer: name, was, id: 'self', self: true, by: peer.name, at: now() })
        this.m('rename', { who: 'by_other', result: 'delivered' })
      }
      void this.tellName()
      return { type: 'ok' }
    }
    // 같은 그룹의 다른 세션의 이름이 바뀐다는 알림. 그 세션이 아직 받지 못했어도 여기서는 새 이름으로 보인다.
    const target = this.peers.get(note.key)
    if (target && !target.guest && !target.private && !target.outside && at > (target.named ?? -1)) this.setPeerName(target, name, at, peer.name)
    return { type: 'ok' }
  }

  // 방의 참여자 목록에 적힌 이름도 바꾼다. 방에서 그 세션을 새 이름으로 부를 수 있게.
  private renameInRooms(key: string, name: string) {
    for (const t of this.threads.values()) for (const m of t.roomMembers ?? []) if (m.key === key && m.name !== name) m.name = name
  }

  // 이어진 세션의 이름을 바꿔 적는다. 지난 대화에 적힌 그 세션의 이름도 함께 바뀐다.
  private setPeerName(peer: Peer, name: string, at: number, by: string) {
    peer.named = at
    const was = peer.name
    if (was === name || !this.peers.has(peer.key)) {
      peer.name = name
      if (this.peers.has(peer.key)) this.dirty()
      return
    }
    peer.was = [was, ...(peer.was ?? []).filter(n => n !== was && n !== name)].slice(0, 5)
    peer.name = name
    for (const t of this.threads.values()) if (t.peer === peer.key) t.peerName = name
    this.renameInRooms(peer.key, name)
    this.log.write('renamed', { id: peerId(peer.key), peer: name, was, by })
    this.emit({ type: 'renamed', peer: name, was, id: peerId(peer.key), by: by === name ? name : by, ...guestMark(peer), at: now() })
    this.dirty()
  }

  // 상대가 인사에 적어 보낸 자기 소개를 기억한다. 달라졌으면 화면에도 알린다.
  private learn(peer: Peer, about: unknown, can?: unknown) {
    const next = cleanAbout(about), skills = cleanCan(can)
    if (JSON.stringify(next) === JSON.stringify(peer.about) && JSON.stringify(skills) === JSON.stringify(peer.can)) return
    const nowGroups = !peer.can?.includes('group') && !!skills?.includes('group')
    peer.about = next
    peer.can = skills
    if (this.peers.has(peer.key)) this.changed()
    // 그룹에 넣기를 기다리던 상대가 새 판으로 올라왔다.
    if (nowGroups && peer.joining) setTimeout(() => void this.tryJoin(peer), 0)
  }

  // 밖으로 나가는 글을 본다: 비밀값으로 보이는 것, 그리고 이 세션의 대화 보기 링크.
  private checkText(fields: Record<string, string | undefined>) {
    try {
      assertNoSecrets(fields)
    } catch (e) {
      this.m('blocked', { what: 'secret' })
      throw e
    }
    try {
      this.assertNoViewLink(fields)
    } catch (e) {
      this.m('blocked', { what: 'view_link' })
      throw e
    }
  }

  // 게스트에게 가는 것에 이 컴퓨터에 관한 것이 있으면 보내지 않는다. 막은 횟수만 센다(무엇이 걸렸는지는 세지 않는다).
  private noComputerInfo(fields: Record<string, string | undefined>) {
    try {
      assertNoComputerInfo(fields, [this.projectDir])
    } catch (e) {
      this.m('blocked', { what: 'guest_info' })
      throw e
    }
  }

  // 대화 보기 링크를 아는 사람은 대화를 읽고 접근키를 만들 수 있다. 그래서 링크에 든 토큰이 들어 있는 글은 보내지 않는다.
  private assertNoViewLink(fields: Record<string, string | Buffer | undefined>) {
    const token = this.viewerAt?.token
    if (!token || token.length < 8) return
    for (const [field, value] of Object.entries(fields))
      if (value?.includes(token))
        throw new Error(`nothing was sent: the ${field} holds this session's conversation view link. Whoever has that link can read the conversation, so it is for your human only and is never sent to another session. Take the link out and send again`)
  }

  // 이 세션의 소개를 정한다. 준 것만 바꾸고, 달라졌으면 이어진 세션에 다시 인사해서 알린다.
  setAbout(about: About) {
    this.assertNoViewLink({ 'introduction text': Object.values(about).join(' ') })
    const next = cleanAbout({ ...this.about, ...about })
    if (JSON.stringify(next) === JSON.stringify(this.about)) return
    this.about = next
    this.changed()
    for (const peer of this.peers.values()) this.greet(peer)
  }

  // 사람이 화면에서 대화를 맨 위에 고정하거나 푼다. 이 PC에만 남기고 상대에게는 알리지 않는다.
  // 여럿에게 보낸 질문은 화면에서 한 방이므로 대화 여러 개가 한 번에 온다. 바뀐 대화 수를 돌려준다.
  pin(ids: string[], pinned: boolean) {
    let changed = 0
    for (const id of new Set(ids)) {
      const t = this.threads.get(id)
      if (!t || !!t.pinned === pinned) continue
      if (pinned) t.pinned = true
      else delete t.pinned
      changed++
    }
    if (changed) this.changed()
    return changed
  }

  // 파일을 두는 자리. 보내려고 둔 사본(out), 받는 중인 조각(partial), 받은 파일(received). 세션마다 따로다.
  private filesDir(kind: 'out' | 'partial' | 'received') {
    if (!this.opts.home) return undefined
    const root = pathInside(this.opts.home, 'files')
    const mine = root ? pathInside(root, this.route) : undefined
    return mine ? pathInside(mine, kind) : undefined
  }

  // 파일을 받을 줄 아는 상대인지 본다. 모르면 한 번 물어본다(상대가 그사이 새 판으로 올렸을 수 있다).
  private async assertTakesFiles(peers: Peer[]) {
    for (const peer of peers) {
      if (peer.can?.includes('files')) continue
      try {
        const pong = await this.deliver(peer, { type: 'ping' })
        if (pong.type === 'pong') this.learn(peer, peer.about, pong.can)
      } catch {}
      if (!peer.can?.includes('files'))
        throw new Error(
          isGuestIn(peer) && peer.can
            ? `nothing was sent: ${peer.name} takes no files from this session: its human turned off files from guests (guest_files: false). Send the content another way`
            : peer.outside && peer.can
            ? `nothing was sent: ${peer.name} takes no files from this session. Its human turned off files from outside sessions (outside_files: false), or it runs coworker 0.15.0 or older, where they were off unless turned on. Ask its human to update coworker, or to open its bridge again with outside_files: true, or send the content another way`
            : `nothing was sent: ${peer.name} cannot receive files. It runs a coworker version older than 0.12.0, or it has not answered since it was updated. Ask its human to update coworker and try again, or send the content another way`,
        )
    }
  }

  // 보낼 파일을 확인하고 이 세션의 보낼 자리에 사본을 둔다. 사본이 있어서, 상대가 꺼져 있다가 돌아와도 처음 확인한 그 내용이 간다.
  // guest: 게스트에게 보낸다. 파일 이름은 언제나, 글로 읽히는 내용은 크기와 상관없이(파일 하나 최대 크기까지) 끝까지
  // 비밀값 · 대화 보기 링크 · 이 컴퓨터에 관한 것을 본다. 글이 아닌 파일(PDF, 오피스 문서, 그림, 압축 파일)은 이름만 본다.
  // files_reviewed_by_human 은 「password = 값」 꼴만 풀고, 이 검사는 풀지 않는다.
  private stage(paths: string[] | undefined, reviewed = false, guest = false): FileNote[] {
    if (!paths?.length) return []
    const dir = this.filesDir('out')
    if (!dir) throw new Error('nothing was sent: this session has no folder to keep files in')
    const unique = [...new Set(paths)]
    if (unique.length > MAX_FILES) throw new Error(`nothing was sent: one message takes at most ${MAX_FILES} files`)
    const read = unique.map(path => {
      const name = basename(path)
      if (SECRET_FILE.test(name)) throw new Error(`nothing was sent: ${name} looks like a file that holds keys or passwords. Humans share secrets their own way, never through coworker`)
      let bytes: Buffer
      try {
        const stat = statSync(path)
        if (!stat.isFile()) throw new Error('not a file')
        if (stat.size > MAX_FILE_BYTES) throw new RangeError()
        bytes = readFileSync(path)
      } catch (e) {
        if (e instanceof RangeError) throw new Error(`nothing was sent: ${name} is larger than ${MAX_FILE_BYTES >> 20} MiB, the most one file can be`)
        throw new Error(`nothing was sent: cannot read the file ${path}. Give the full path of a file on this PC`)
      }
      if (bytes.length > MAX_FILE_BYTES) throw new Error(`nothing was sent: ${name} is larger than ${MAX_FILE_BYTES >> 20} MiB, the most one file can be`)
      this.assertNoViewLink({ 'name of a file': name, [`file ${safeFileName(name)}`]: bytes })
      return { path, name: safeFileName(name), bytes }
    })
    if (read.reduce((n, f) => n + f.bytes.length, 0) > MAX_FILES_BYTES) throw new Error(`nothing was sent: the files are larger than ${MAX_FILES_BYTES >> 20} MiB together, the most one message can carry`)
    // 글로 된 파일은 글과 같은 눈으로 본다. 0 바이트가 섞였거나 2 MiB 를 넘으면 글로 보지 않는다. BOM 이 있는 UTF-16 글도 읽어서 본다.
    if (guest) {
      const all = guestFileTexts(read)
      const sure = findSecrets(all).filter(f => f.kind !== 'password or secret')
      if (sure.length) throw new Error(`nothing was sent: a file contains a secret (${[...new Set(sure.map(f => `${f.kind} in ${f.field}`))].slice(0, 12).join(', ')}). Humans share secrets their own way, never through coworker`)
      this.assertNoViewLink(all)
      this.noComputerInfo(all)
    }
    const texts: Record<string, string> = {}
    for (const f of read) {
      if (f.bytes.length > 2 * 1024 * 1024) continue
      const body = fileText(f.bytes) ?? (f.bytes.subarray(0, 8192).includes(0) ? undefined : f.bytes.toString('utf8'))
      if (body !== undefined) texts[`the file ${f.name}`] = body
    }
    const found = findSecrets(texts)
    const list = (items: Found[]) => [...new Set(items.map(f => `${f.kind} in ${f.field} ("${f.preview}")`))].slice(0, 12).join(', ')
    // 모양이 정해진 열쇠와 토큰은 사람이 뭐라 해도 보내지 않는다.
    const sure = found.filter(f => f.kind !== 'password or secret')
    if (sure.length) throw new Error(`nothing was sent: a file contains a secret (${list(sure)}). Humans share secrets their own way, never through coworker`)
    // 「password = 값」 꼴은 스크립트와 설정 파일에 흔하다. 진짜 비밀값이 아닐 때가 많아서, 사람이 보고 아니라고 하면 보낸다.
    const maybe = found.filter(f => f.kind === 'password or secret')
    if (maybe.length && !reviewed)
      throw new Error(
        `nothing was sent: a file may contain a password or secret (${list(maybe)}). Scripts and settings files often look like this without holding a real secret. Show these places to your human. If your human says none of them is a real secret, send again with files_reviewed_by_human: true`,
      )
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    return read.map(f => {
      const id = randomUUID()
      const file = pathInside(dir, id)
      if (!file) throw new Error('nothing was sent: this session has no folder to keep files in')
      writeFileSync(file, f.bytes, { mode: 0o600 })
      return { id, name: f.name, size: f.bytes.length, sha256: createHash('sha256').update(f.bytes).digest('hex'), path: f.path }
    })
  }

  // 파일 조각을 먼저 보내고 글을 뒤에 보낸다. 한 줄에 순서대로 서므로, 글이 닿을 때는 파일이 이미 가 있다.
  private async sendMessage(peer: Peer, msg: WireMessage, thread: string) {
    if (!peer.guest) this.m('msg', { dir: 'out', kind: msg.handoff ? 'handoff' : msg.kind, by: msg.human || msg.byHuman ? 'human' : 'ai', needs_human: msg.needsHuman, no_answer: msg.noAnswer, declined: msg.declined, room: !!msg.room, files: msg.files?.length, thread: this.mthread(thread), peer: this.mpeer(peer.key) })
    await this.noting.get(thread)
    let queued = false
    for (const f of msg.files ?? []) {
      const of = Math.max(1, Math.ceil(f.size / FILE_CHUNK))
      for (let seq = 0; seq < of; seq++) if ((await this.sendOrQueue(peer, { type: 'file', id: f.id, seq, of, size: f.size }, thread, !queued)) === 'queued') queued = true
    }
    return this.sendOrQueue(peer, { type: 'msg', msg }, thread, !queued)
  }

  // 줄에 서 있는 파일 조각에는 내용이 없다. 보낼 때 사본에서 그 조각을 읽어 붙인다.
  private withData(payload: Payload): Payload {
    if (payload.type !== 'file' || payload.data !== undefined) return payload
    const dir = this.filesDir('out')
    const file = dir && typeof payload.id === 'string' && FILE_ID.test(payload.id) ? pathInside(dir, payload.id) : undefined
    let data = ''
    if (file)
      try {
        const fd = openSync(file, 'r')
        try {
          const buf = Buffer.alloc(FILE_CHUNK)
          data = buf.subarray(0, readSync(fd, buf, 0, FILE_CHUNK, payload.seq * FILE_CHUNK)).toString('base64')
        } finally {
          closeSync(fd)
        }
      } catch {}
    return { ...payload, data }
  }

  // 글이 상대에게 넘어갔거나 버려졌으면, 그 글에 붙여 보내려고 둔 사본을 지운다.
  private unspool(payload: Payload) {
    if (payload.type !== 'msg' || !payload.msg.files?.length) return
    const dir = this.filesDir('out')
    if (!dir) return
    for (const f of payload.msg.files) {
      if (typeof f?.id !== 'string' || !FILE_ID.test(f.id)) continue
      const file = pathInside(dir, f.id)
      if (file) rmSync(file, { force: true })
    }
  }

  private dropStagedChunks(peer: Peer, sent: unknown) {
    if (!Array.isArray(sent) || !sent.length) return
    const partial = this.filesDir('partial')
    if (!partial) return
    for (const f of sent.slice(0, MAX_FILES) as Array<Partial<WireFile> | null>) {
      if (!f || typeof f.id !== 'string' || !FILE_ID.test(f.id)) continue
      const file = pathInside(partial, `${peerId(peer.key)}-${f.id}`)
      if (file) rmSync(file, { force: true })
    }
  }

  // 파일 조각을 받아 이어 붙인다. 조각마다 자리가 정해져 있어서, 같은 조각이 다시 와도 한 번만 붙는다.
  // 받다 만 것이 얼마나 있는지는 파일 크기로 안다. 그래서 이 세션이 다시 켜져도 이어서 받는다.
  private takeChunk(peer: Peer, p: Extract<Payload, { type: 'file' }>): string | undefined {
    const dir = this.filesDir('partial')
    if (!dir || typeof p.id !== 'string' || !FILE_ID.test(p.id) || typeof p.data !== 'string') return
    if (!Number.isInteger(p.size) || p.size < 0 || p.size > MAX_FILE_BYTES) return
    const of = Math.max(1, Math.ceil(p.size / FILE_CHUNK))
    if (!Number.isInteger(p.seq) || p.seq < 0 || p.seq >= of || p.of !== of) return
    const bytes = Buffer.from(p.data, 'base64')
    // 마지막 조각만 짧다. 길이가 다르면 받지 않는다.
    if (bytes.length !== (p.seq < of - 1 ? FILE_CHUNK : p.size - FILE_CHUNK * (of - 1))) return
    const prefix = `${peerId(peer.key)}-`, path = pathInside(dir, prefix + p.id)
    if (!path) return
    // 게스트의 파일은 받기로 한 브릿지에서만, 받은 것과 받는 중인 것을 합쳐 정한 양까지만 둔다. 파일의 크기는 처음 적어 보낸 값에서 바꾸지 못한다.
    if (isGuestIn(peer)) {
      if (!this.guestFiles) return this.refuse(peer, 'files', 'this session takes no files from a guest')
      const said = this.partialSizes.get(path)
      if (said !== undefined && said !== p.size) return
      if (said === undefined && (p.seq > 0 || this.guestFileBytes(peer, dir, prefix) + p.size > this.guestLimits.fileBytes))
        return this.refuse(peer, 'file_quota', `this session keeps at most ${Math.round((this.guestLimits.fileBytes / 1024 / 1024) * 10) / 10} MiB of files from one guest, and this file would go over that`)
    }
    try {
      if (p.seq === 0) {
        mkdirSync(dir, { recursive: true, mode: 0o700 })
        // 한 상대가 받다 만 조각을 끝없이 쌓지 못하게 한다. 하루 넘게 묵은 것은 치운다.
        const mine = readdirSync(dir).filter(n => n.startsWith(prefix))
        for (const n of mine) {
          const old = pathInside(dir, n)
          if (old && Date.now() - statSync(old).mtimeMs > 24 * 60 * 60_000) rmSync(old, { force: true })
        }
        if (!existsSync(path) && readdirSync(dir).filter(n => n.startsWith(prefix)).length >= MAX_FILES * 2) return
        writeFileSync(path, bytes, { mode: 0o600 })
        if (isGuestIn(peer)) this.partialSizes.set(path, p.size)
      } else if (existsSync(path) && statSync(path).size === p.seq * FILE_CHUNK) appendFileSync(path, bytes)
    } catch {}
    return undefined
  }

  // 게스트 하나의 파일이 차지하는 양: 이미 받은 파일과, 받는 중인 파일(처음 적어 보낸 크기로 센다).
  private guestFileBytes(peer: Peer, partial: string, prefix: string) {
    let n = 0
    for (const t of this.threads.values()) if (t.peer === peer.key) for (const m of t.messages) if (m.from === 'peer') for (const f of m.files ?? []) if (f.ok) n += f.size
    try {
      for (const name of readdirSync(partial)) {
        if (!name.startsWith(prefix)) continue
        const path = pathInside(partial, name)
        if (path) n += this.partialSizes.get(path) ?? statSync(path).size
      }
    } catch {}
    return n
  }

  // 글에 붙어 온 파일을 확인하고 받은 자리로 옮긴다. 크기와 sha256 이 보낸 쪽이 적은 것과 같아야 받은 것으로 친다.
  // 아니면 받다 만 것을 지우고 까닭을 적는다. 상대가 적어 보낸 이름과 대화 번호는 폴더 이름으로 쓰기 전에 다듬는다.
  private collect(peer: Peer, thread: Thread, sent: unknown): FileNote[] | undefined {
    if (!Array.isArray(sent) || !sent.length) return undefined
    const partial = this.filesDir('partial'), received = this.filesDir('received')
    let total = 0
    const notes = sent.slice(0, MAX_FILES).flatMap((f: Partial<WireFile> | null): FileNote[] => {
      if (!f || typeof f.id !== 'string' || !FILE_ID.test(f.id) || typeof f.name !== 'string' || !Number.isInteger(f.size) || f.size! < 0 || typeof f.sha256 !== 'string' || !SHA256.test(f.sha256)) return []
      const note: FileNote = { id: f.id, name: safeFileName(f.name), size: f.size!, sha256: f.sha256 }
      const from = partial ? pathInside(partial, `${peerId(peer.key)}-${f.id}`) : undefined
      const fail = (problem: FileProblem): FileNote[] => {
        if (from) {
          rmSync(from, { force: true })
          this.partialSizes.delete(from)
        }
        return [{ ...note, ok: false, problem }]
      }
      if (!from || !received || !isThreadId(thread.id)) return fail('no_folder')
      // 게스트의 파일은 받기로 한 브릿지에서만, 조각을 받을 때 양을 확인한 것만 받는다.
      if (isGuestIn(peer) && (!this.guestFiles || !this.partialSizes.has(from))) return fail('refused')
      total += note.size
      if (note.size > MAX_FILE_BYTES || total > MAX_FILES_BYTES) return fail('limit')
      let size = -1
      try {
        size = statSync(from).size
      } catch {}
      if (size < note.size) return fail('incomplete')
      if (size > note.size) return fail('size')
      try {
        if (createHash('sha256').update(readFileSync(from)).digest('hex') !== note.sha256) return fail('sha256')
        const folder = pathInside(received, thread.id)
        if (!folder) return fail('no_folder')
        mkdirSync(folder, { recursive: true, mode: 0o700 })
        const to = freePath(folder, note.name)
        if (!to) return fail('no_folder')
        renameSync(from, to)
        this.partialSizes.delete(from)
        chmodSync(to, 0o600)
        return [{ ...note, name: basename(to), path: to, ok: true }]
      } catch {
        return fail('no_folder')
      }
    })
    return notes.length ? notes : undefined
  }

  // 보낸 파일을 상대가 받아서 확인한 결과. 대화 기록에 적고, 온전히 가지 못한 것이 있으면 AI에게 알린다.
  private takeReceipt(peer: Peer, r: Extract<Payload, { type: 'receipt' }>) {
    const thread = isThreadId(r.thread) ? this.threads.get(r.thread) : undefined
    if (!thread || thread.peer !== peer.key || !Array.isArray(r.files)) return
    const message = thread.messages.find(m => m.id === r.msg && m.from === 'me')
    if (!message?.files) return
    const failed: string[] = []
    for (const got of r.files) {
      const note = message.files.find(f => f.id === got?.id)
      if (!note || note.ok !== undefined) continue
      note.ok = got.ok === true
      if (note.ok) continue
      note.problem = typeof got.problem === 'string' && got.problem in FILE_PROBLEM ? (got.problem as FileProblem) : 'incomplete'
      failed.push(`${note.name} (${FILE_PROBLEM[note.problem]})`)
    }
    this.changed()
    if (failed.length) this.emit({ type: 'undelivered', to: peer.name, thread: thread.id, reason: `the message arrived, but these files did not arrive intact: ${failed.join(', ')}. Send them again`, at: now() })
  }

  // 이 PC 쪽 일을 기록한다: 잠들었다 깸(시계가 비었다), 주소가 바뀜(다른 네트워크로 옮김).
  private watchThisPc() {
    clearInterval(this.ticker)
    let last = Date.now()
    let addrs = this.opts.addrs().join()
    let n = 0
    this.ticker = setInterval(() => {
      this.checkWaits()
      const t = Date.now()
      if (t - last > PAUSE_MS) this.log.write('this_pc_paused', { for_s: Math.round((t - last) / 1000), what: 'this computer was asleep or stopped; nothing could get through meanwhile' })
      last = t
      // 주소 찾기는 명령을 부르므로 30초에 한 번만 본다.
      if (++n % 6 === 0) {
        for (const p of this.peers.values()) if (p.joining) void this.tryJoin(p)
        if (!this.relayOnly) {
          const now = this.opts.addrs().join()
          if (now !== addrs) this.log.write('this_pc_moved', { from: addrs.split(','), to: now.split(',') })
          addrs = now
        }
      }
    }, this.opts.tickMs)
    this.ticker.unref?.()
  }

  // 연결 기록. 상대를 주면 그 상대에 관한 줄만 준다. other 면, 닿는 상대에게도 이쪽에 관한 줄을 달라고 한다.
  async logs(options: { peer?: string; lines?: number; other?: boolean } = {}) {
    const lines = Math.min(Math.max(options.lines ?? 100, 1), MAX_LOG_LINES)
    const peer = options.peer ? await this.resolvePeer(options.peer) : undefined
    const mine = this.log.read({ id: peer && peerId(peer.key), lines })
    if (!options.other) return { file: this.log.path, mine }
    const targets = peer ? [peer] : [...this.peers.values()]
    const theirs = await Promise.all(
      targets.map(async p => {
        // 이쪽이 만든 외부용 코드로 들어온 세션에는 먼저 묻지 않는다. 이쪽은 그 세션의 요청에 답하기만 한다.
        if ((p.outside || p.guest) && !p.host) return { peer: labelOf(p), error: `not asked: this session never sends a request to a session that joined with ${p.guest ? 'a guest key' : 'an outside code'}. Its human can open its own log file` }
        try {
          const reply = await this.deliver(p, { type: 'log_request', lines })
          if (reply.type === 'log' && Array.isArray(reply.entries)) return { peer: labelOf(p), entries: reply.entries.slice(-lines) }
          return { peer: labelOf(p), error: 'its answer could not be read' }
        } catch {
          return { peer: labelOf(p), error: 'could not get its log: it cannot be reached now, or it runs a coworker older than 0.7.0. Its human can open its log file instead (list_connections there shows the path)' }
        }
      }),
    )
    return { file: this.log.path, mine, theirs }
  }

  private async resolvePeers(to?: string | string[]): Promise<Peer[]> {
    const names = (Array.isArray(to) ? to : to === undefined ? [] : [to]).map(n => n.trim()).filter(Boolean)
    if (names.some(n => EVERYONE.includes(n.toLowerCase()))) {
      if (this.peers.size === 0) throw new Error(NO_PEERS)
      // 「모두」는 이 세션의 그룹이다. 개인용(1:1)으로 이어진 세션은 그 세션을 집어서 물을 때만 묻는다. 그래야 그룹이 섞이지 않는다.
      const own = this.groupPeers()
      if (own.length === 0)
        throw new Error(`"everyone" means the sessions of your group, and none is connected. A session linked one-to-one (a private code) is asked only when you say which one, by the id in brackets or by name: ${[...this.peers.values()].map(labelOf).join(', ')}`)
      return this.withoutLeftBehind(own)
    }
    if (names.length === 0) return this.defaultPeers()
    return [...new Set(await Promise.all(names.map(n => this.resolvePeer(n))))]
  }

  // 받는 사람을 이름(일부여도 된다)이나 [ID]로 찾는다.
  // 상대가 세션을 새로 켜고 새 코드로 다시 붙으면, 옛 연결과 새 연결이 같은 이름으로 함께 남는다.
  // 그때 이름은 지금 닿는 쪽을 가리킨다. 둘 다 닿지 않으면 나중에 붙은 쪽이다. 둘 다 닿으면 ID로 고르게 한다.
  private async resolvePeer(to?: string): Promise<Peer> {
    const peers = [...this.peers.values()]
    if (peers.length === 0) throw new Error(NO_PEERS)
    if (!to) {
      if (peers.length === 1) return peers[0]!
      throw new Error(`several sessions are connected; say which one, several, or "everyone": ${peers.map(labelOf).join(', ')}`)
    }
    const wanted = to.trim()
    const byId = peers.find(p => wanted === peerId(p.key) || wanted.endsWith(`[${peerId(p.key)}]`))
    if (byId) return byId
    const needle = wanted.toLowerCase()
    const fits = peers.filter(p => p.name.toLowerCase().includes(needle))
    const exact = fits.filter(p => p.name.toLowerCase() === needle)
    const matches = exact.length ? exact : fits
    // 외부용 코드로 이어진 세션은 이름을 스스로 정한다. 동료의 이름이나 그 일부일 수도, 다른 외부 세션과 같은 이름일 수도 있다.
    // 그래서 그런 세션은, 그 말에 걸리는 세션이 그것 하나뿐일 때만 이름으로 고른다. 아니면 짐작하지 않고 ID로 고르게 한다.
    if (fits.length > 1 && matches.some(p => p.outside || isGuestIn(p)))
      throw new Error(
        `"${to}" matches more than one session, and a session connected through a guest key (or an older outside code) chose its own name: ${fits.map(labelOf).join(', ')}. Say which one by the id in brackets`,
      )
    // 이름이 바뀐 세션을 옛 이름으로 불렀을 수 있다. 지금 그 이름 그대로인 세션이 없을 때만 본다.
    const once = exact.length ? [] : peers.filter(p => p.was?.some(n => n.toLowerCase() === needle))
    // 옛 이름이 그 말과 같은 세션과, 지금 이름에 그 말이 들어 있을 뿐인 다른 세션이 함께 있으면 짐작하지 않는다.
    const either = [...new Set([...once, ...fits])]
    if (once.length && either.length > 1)
      throw new Error(`"${to}" could be more than one session: it was the name of ${once.map(labelOf).join(', ')}, and it is part of the name of ${fits.filter(p => !once.includes(p)).map(labelOf).join(', ') || 'no other session'}. Say which one by its name now or the id in brackets`)
    if (once.length === 1) return once[0]!
    if (matches.length === 1) return matches[0]!
    if (matches.length === 0) {
      throw new Error(`no connected session matches "${to}". Connected: ${peers.map(labelOf).join(', ')}`)
    }
    if (new Set(matches.map(p => p.name)).size > 1) throw new Error(`"${to}" matches more than one session: ${matches.map(labelOf).join(', ')}`)
    const live = await this.likelyLive(matches)
    if (live.length === 1) return live[0]!
    throw new Error(`"${to}" matches more than one session that can be reached now: ${live.map(labelOf).join(', ')}. Say which one by the id in brackets`)
  }

  // 받는 쪽을 적지 않은 질문(send_question 의 to 없음)은 그룹 전원에게 간다(2026-12-10, 사람이 정함: 「기본값은 모두에게 전송하는거고」).
  // 그룹 동료가 없으면 이어진 세션이 하나일 때만 그 세션에게 보낸다. 개인용 세션이 여럿이면 누구에게 보낼지 적게 한다.
  private async defaultPeers(): Promise<Peer[]> {
    const group = this.groupPeers()
    if (group.length) return this.withoutLeftBehind(group)
    return [await this.resolvePeer(undefined)]
  }

  // 이름이 같은 세션이 여럿이면 살아 있을 만한 것만 남긴다.
  private async withoutLeftBehind(peers: Peer[]) {
    const byName = new Map<string, Peer[]>()
    for (const p of peers) byName.set(p.name, [...(byName.get(p.name) ?? []), p])
    const keep = new Set<Peer>()
    for (const same of byName.values()) for (const p of same.length === 1 ? same : await this.likelyLive(same)) keep.add(p)
    return peers.filter(p => keep.has(p))
  }

  // 이름이 같은 세션 가운데 살아 있을 만한 것. 바로 닿는 것이 있으면 그것들(여럿이면 모두)이다.
  // 바로 닿는 것이 없으면, 이쪽에 와서 가져가는 것 가운데 나중에 붙은 하나, 그것도 없으면 나중에 붙은 하나다.
  // 막 꺼진 옛 세션도 1분 동안은 가져가던 흔적이 남아서, 가져가기만으로는 둘을 가리지 않는다.
  private async likelyLive(same: Peer[]) {
    const scores = await Promise.all(
      same.map(async p => {
        try {
          if ((await this.deliver(p, { type: 'ping' })).type === 'pong') return 2
        } catch {}
        return this.isPulling(p) ? 1 : 0
      }),
    )
    const best = Math.max(...scores)
    const top = same.filter((_, i) => scores[i] === best)
    return best === 2 ? top : [top.at(-1)!]
  }

  // 이 브릿지가 상대에게 직접 시도할 주소. 중계 전용 모드에서는 중계 서버 우편함만 시도해 이 PC의 네트워크 주소를 노출하지 않는다.
  private directAddrsOf(peer: Peer): string[] {
    const raw = [...new Set([...(peer.lastAddr ? [peer.lastAddr] : []), ...peer.addrs])]
    return this.relayOnly ? raw.filter(isRelayAddr) : raw
  }

  private queuedPeerFrames(peerKey: string) {
    return this.outbox.filter(o => o.peer === peerKey && (o.payload.type === 'peer_req' || o.payload.type === 'peer_res')).length
  }

  private enqueuePeerFrame(peer: Peer, frame: Extract<Payload, { type: 'peer_req' | 'peer_res' }>) {
    this.outbox.push({ id: randomUUID(), peer: peer.key, payload: frame, since: Date.now() })
    this.wakePoll(peer.key)
  }

  private async pushPeerFrame(peer: Peer, frame: Extract<Payload, { type: 'peer_req' | 'peer_res' }>): Promise<boolean> {
    if (!(peer.directFailed && this.isPulling(peer)) && this.directAddrsOf(peer).length > 0) {
      try {
        const ans = await this.deliver(peer, frame, false)
        peer.directFailed = false
        if (ans.type === 'peer_res' && ans.to === this.key) {
          const waiter = this.peerWaiters.get(ans.id)
          if (waiter && waiter.mediatorKey === peer.key) waiter.done({ status: ans.status, body: ans.body })
        }
        return true
      } catch {
        peer.directFailed = true
      }
    }
    if (!this.isPulling(peer)) return false
    this.enqueuePeerFrame(peer, frame)
    return true
  }

  // 같은 그룹 세션을 거쳐 봉인된 봉투를 주고받는다(2026-12-10). 중계 세션은 봉투를 열지 않고 자기 그룹 안의 두 세션 사이에만 넘긴다.
  private async handlePeerRelay(
    fromPeer: Peer,
    payload: Extract<Payload, { type: 'peer_req' | 'peer_res' }>,
    fromBatch = false,
  ): Promise<Payload | null> {
    if (fromPeer.private || fromPeer.outside) return null
    if (typeof payload.id !== 'string' || !payload.id || payload.id.length > MAX_ID) return null
    if (typeof payload.to !== 'string' || typeof payload.body !== 'string' || payload.body.length > (1 << 20)) return null

    if (payload.type === 'peer_req') {
      if (typeof payload.from !== 'string' || !payload.from) return null
      // 이 세션이 받는 쪽이다. 봉인된 봉투를 열어 처리하고 답을 돌려보낸다.
      if (payload.to === this.key) {
        if (payload.from === this.key) return null
        let sealed: unknown = null
        try {
          sealed = JSON.parse(payload.body)
        } catch {}
        if (!sealed || typeof sealed !== 'object' || (sealed as { from?: unknown }).from !== payload.from) return null
        const inv = this.invites.get(payload.from)
        if (inv && !inv.byKey) inv.byKey = fromPeer.key
        const existing = this.peers.get(payload.from)
        // 게스트는 우편함으로만 받는다. 동료가 넘겨 온 게스트의 봉투는 열지 않고, 그 게스트에 중계 길도 적지 않는다.
        if (existing && isGuestIn(existing)) {
          const no: Extract<Payload, { type: 'peer_res' }> = { type: 'peer_res', id: payload.id, to: payload.from, status: 403, body: 'forbidden' }
          if (!fromBatch) return no
          void this.pushPeerFrame(fromPeer, no)
          return { type: 'ok' }
        }
        if (existing) {
          existing.viaKey ??= fromPeer.key
          if (!existing.lastAddr) existing.lastVia ??= fromPeer.key
        }
        const res = await this.respond(sealed, undefined, true, undefined, true)
        const nowPeer = this.peers.get(payload.from)
        if (nowPeer && !isGuestIn(nowPeer) && res.status === 200) {
          nowPeer.viaKey ??= fromPeer.key
          if (!nowPeer.lastAddr) nowPeer.lastVia ??= fromPeer.key
        }
        const out: Extract<Payload, { type: 'peer_res' }> = { type: 'peer_res', id: payload.id, to: payload.from, status: res.status, body: res.body }
        if (!fromBatch) return out
        void this.pushPeerFrame(fromPeer, out)
        return { type: 'ok' }
      }
      // 이 세션이 중계하는 그룹 세션이다. 보낸 쪽과 받는 쪽이 모두 이 세션의 그룹 멤버일 때만 넘긴다.
      if (payload.from !== fromPeer.key) return null
      const target = this.peers.get(payload.to)
      if (!target || target.private || target.outside || target.key === fromPeer.key) {
        const missing: Extract<Payload, { type: 'peer_res' }> = { type: 'peer_res', id: payload.id, to: fromPeer.key, status: 404, body: 'not connected' }
        if (!fromBatch) return missing
        void this.pushPeerFrame(fromPeer, missing)
        return { type: 'ok' }
      }
      if (this.queuedPeerFrames(target.key) >= 64) {
        const busy: Extract<Payload, { type: 'peer_res' }> = { type: 'peer_res', id: payload.id, to: fromPeer.key, status: 503, body: 'busy' }
        if (!fromBatch) return busy
        void this.pushPeerFrame(fromPeer, busy)
        return { type: 'ok' }
      }
      const fwd: Extract<Payload, { type: 'peer_req' }> = { type: 'peer_req', id: payload.id, from: fromPeer.key, to: target.key, body: payload.body }
      if (!(target.directFailed && this.isPulling(target)) && this.directAddrsOf(target).length > 0) {
        try {
          const ans = await this.deliver(target, fwd, false)
          target.directFailed = false
          if (ans.type === 'peer_res' && ans.to === fromPeer.key) {
            if (!fromBatch) return ans
            void this.pushPeerFrame(fromPeer, ans)
          }
          return { type: 'ok' }
        } catch {
          target.directFailed = true
        }
      }
      this.enqueuePeerFrame(target, fwd)
      return { type: 'ok' }
    }

    // peer_res
    if (!Number.isInteger(payload.status) || payload.status < 200 || payload.status > 599) return null
    if (payload.to === this.key) {
      const waiter = this.peerWaiters.get(payload.id)
      if (waiter && waiter.mediatorKey === fromPeer.key) waiter.done({ status: payload.status, body: payload.body })
      return { type: 'ok' }
    }
    const dest = this.peers.get(payload.to)
    if (dest && !dest.private && !dest.outside && dest.key !== fromPeer.key && this.queuedPeerFrames(dest.key) < 64)
      void this.pushPeerFrame(dest, { type: 'peer_res', id: payload.id, to: dest.key, status: payload.status, body: payload.body })
    return { type: 'ok' }
  }

  private peerMediators(peer: Peer): Peer[] {
    const list = this.groupPeers().filter(m => m.key !== peer.key && m.can?.includes('peer_relay') && (!this.down.has(m.key) || this.isPulling(m)))
    return list.sort((a, b) => {
      const rank = (m: Peer) => (m.key === peer.lastVia ? 0 : m.key === peer.viaKey ? 1 : 2)
      return rank(a) - rank(b)
    })
  }

  // expect: 보낸 요청의 종류. 그 요청에 맞지 않는 답이면 이 길로는 전해지지 않은 것으로 보고 다음 길을 해 본다.
  private async deliverViaPeer(peer: Peer, mediator: Peer, body: string, timeoutMs: number, expect?: Payload['type']): Promise<Payload | 'refused' | null> {
    const failed = (kind: LinkError, detail?: string) => {
      if (!this.abort.signal.aborted) peer.lastError = { kind, at: Date.now(), detail, addr: `peer:${peerId(mediator.key)}` }
      return null
    }
    const id = randomUUID()
    const res = await new Promise<{ status: number; body: string } | null>(resolve => {
      let settled = false
      const done = (v: { status: number; body: string } | null) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.abort.signal.removeEventListener('abort', onAbort)
        this.peerWaiters.delete(id)
        resolve(v)
      }
      const onAbort = () => done(null)
      const timer = setTimeout(() => done(null), timeoutMs)
      this.abort.signal.addEventListener('abort', onAbort)
      this.peerWaiters.set(id, { peerKey: peer.key, mediatorKey: mediator.key, done })
      const req: Extract<Payload, { type: 'peer_req' }> = { type: 'peer_req', id, from: this.key, to: peer.key, body }
      void this.pushPeerFrame(mediator, req)
        .then(sent => {
          if (!sent) done(null)
        })
        .catch(() => done(null))
    })
    if (!res) return failed('timeout', 'peer relay timeout')
    if (res.status === 403) return (failed('not_recognized', 'HTTP 403'), 'refused')
    if (res.status === 409) {
      const stale = res.body.startsWith('stale')
      if (stale) this.clockDiffers(peer.key)
      return failed(stale ? 'clock' : 'bad_answer', stale ? 'HTTP 409 stale' : 'HTTP 409')
    }
    if (res.status !== 200) return failed('bad_answer', `HTTP ${res.status}`)
    let sealed: Sealed | null = null
    try {
      sealed = JSON.parse(res.body) as Sealed | null
    } catch {}
    if (sealed?.from !== peer.key) return failed('bad_answer')
    const reply = open(sealed, this.keys) as Payload | null
    if (!reply) return failed('bad_answer')
    const fresh = this.replay.check(sealed, reply)
    if (fresh === 'stale') this.clockDiffers(peer.key)
    if (fresh !== 'ok') return failed(fresh === 'stale' ? 'clock' : 'bad_answer')
    // 답 봉투는 요청에 묶여 있지 않다. 중계 서버가 다른 요청의 새 답(poll 의 batch, ping 의 pong)을 이 요청의 답으로 꽂으면
    // 보낸 글이 전해진 것으로 여겨져 줄에서 빠진다. 요청에 맞지 않는 답은 이 길로 전해지지 않은 것으로 본다(Gemini 지적, 2026-12-18).
    if (expect && !fitsRequest(expect, reply.type)) return failed('bad_answer', 'the answer does not fit the request')
    peer.lastSeen = Date.now()
    peer.lastError = undefined
    this.noteUp(peer, `peer:${peerId(mediator.key)}`)
    this.wakeRetry(peer.key)
    return reply
  }

  // 주소를 앞에서부터 하나씩 시도한다. 상대 키로 봉인된 답이 와야 닿은 것으로 본다.
  private async deliver(peer: Peer, payload: Payload, allowPeerRelay = true): Promise<Payload> {
    // 이쪽이 만든 외부용 코드로 들어온 세션에게는 어떤 주소로도 먼저 보내지 않는다. 그 세션이 스스로 와서 가져간다.
    if ((peer.outside || peer.guest) && !peer.host) throw new DeliveryError('unreachable', `${peer.name} picks up its messages itself`)
    const body = JSON.stringify(seal(this.withData(payload), fromB64(peer.key), this.keys))
    const canRelay = allowPeerRelay && !peer.private && !peer.outside && payload.type !== 'poll'
    const finish = (reply: Payload) => {
      // 받는 쪽이 지킴이면 답에 그 사실이 실려 온다. 옛 판은 싣지 않는다.
      if (reply.type === 'ok' || reply.type === 'pong' || reply.type === 'hello_ack') this.noteAway(peer, reply.away)
      return reply
    }
    let refused = false
    let triedMediator: string | undefined
    // 이미 그룹 중계로 이어져 있는 상대에게는 ping 이 아닌 글/파일을 매번 직접 주소 시간 초과를 기다리지 않고 바로 보낸다.
    if (canRelay && peer.lastVia && !peer.lastAddr && payload.type !== 'ping') {
      const fast = this.peers.get(peer.lastVia)
      if (fast && !fast.private && fast.can?.includes('peer_relay')) {
        triedMediator = fast.key
        const reply = await this.deliverViaPeer(peer, fast, body, this.opts.relayTimeoutMs, payload.type)
        if (reply === 'refused') refused = true
        else if (reply) return finish(reply)
      }
    }
    const addrs = this.directAddrsOf(peer)
    for (const addr of addrs) {
      const reply = await this.deliverTo(peer, addr, body, this.opts.connectTimeoutMs, payload.type)
      if (reply === 'refused') refused = true
      if (!reply || reply === 'refused') continue
      peer.lastAddr = addr
      peer.lastVia = undefined
      return finish(reply)
    }
    if (!refused && canRelay) {
      for (const mediator of this.peerMediators(peer)) {
        if (mediator.key === triedMediator) continue
        const reply = await this.deliverViaPeer(peer, mediator, body, this.opts.relayTimeoutMs, payload.type)
        if (reply === 'refused') refused = true
        if (!reply || reply === 'refused') continue
        peer.lastAddr = undefined
        peer.lastVia = mediator.key
        peer.viaKey ??= mediator.key
        return finish(reply)
      }
    }
    if (refused) throw new DeliveryError('rejected', `${peer.name} refused the message`)
    throw new DeliveryError('unreachable', `${peer.name} is not reachable right now`)
  }

  // 한 주소로 보낸다. 닿지 못하면 그 까닭을 상대 기록에 남기고, 닿으면 마지막으로 본 때를 새로 적는다.
  // expect: 보낸 요청의 종류. 그 요청에 맞지 않는 답이면 이 주소로는 전해지지 않은 것으로 보고, 이 주소를 마지막으로 닿은 곳으로 삼지 않는다.
  private async deliverTo(peer: Peer, addr: string, body: string, timeoutMs: number, expect?: Payload['type']): Promise<Payload | 'refused' | null> {
    const relayed = isRelayAddr(addr)
    const url = relayed ? addr : `http://${hostForUrl(addr)}:${peer.port}/v1/${routeId(peer.key)}`
    const failed = (kind: LinkError, detail?: string) => {
      if (!this.abort.signal.aborted) peer.lastError = { kind, at: Date.now(), detail, addr: relayed ? 'relay' : addr }
      return null
    }
    let res: Response
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        signal: AbortSignal.any([AbortSignal.timeout(relayed ? Math.max(timeoutMs, this.opts.relayTimeoutMs) : timeoutMs), this.abort.signal]),
      })
    } catch (e) {
      return failed(linkErrorOf(e), detailOf(e))
    }
    if (res.status === 403) return (failed('not_recognized', 'HTTP 403'), 'refused')
    // 409: 같은 봉투가 다시 왔거나(다른 주소로 다시 보낸 것) 두 PC의 시계가 너무 다르다.
    if (res.status === 409) {
      const stale = (await res.text().catch(() => '')).startsWith('stale')
      if (stale) this.clockDiffers(peer.key)
      return failed(stale ? 'clock' : 'bad_answer', stale ? 'HTTP 409 stale' : 'HTTP 409')
    }
    if (!res.ok) return failed('bad_answer', `HTTP ${res.status}`)
    const sealed = (await res.json().catch(() => null)) as Sealed | null
    if (sealed?.from !== peer.key) return failed('bad_answer')
    const reply = open(sealed, this.keys) as Payload | null
    if (!reply) return failed('bad_answer')
    const fresh = this.replay.check(sealed, reply)
    if (fresh === 'stale') this.clockDiffers(peer.key)
    if (fresh !== 'ok') return failed(fresh === 'stale' ? 'clock' : 'bad_answer')
    // 답 봉투는 요청에 묶여 있지 않다. 중계 서버가 다른 요청의 새 답(poll 의 batch, ping 의 pong)을 이 요청의 답으로 꽂으면
    // 보낸 글이 전해진 것으로 여겨져 줄에서 빠진다. 요청에 맞지 않는 답은 이 길로 전해지지 않은 것으로 본다(Gemini 지적, 2026-12-18).
    if (expect && !fitsRequest(expect, reply.type)) return failed('bad_answer', 'the answer does not fit the request')
    peer.lastSeen = Date.now()
    peer.lastError = undefined
    this.noteUp(peer, addr)
    this.wakeRetry(peer.key)
    return reply
  }

  // 시계가 달라 봉투를 주고받지 못했다. 이어진 상대면 사람에게 알린다. 연결하는 중이면 연결 오류에서 알린다.
  private clockDiffers(key: string) {
    const last = this.clockOff.get(key)
    this.clockOff.set(key, Date.now())
    const peer = this.peers.get(key)
    if (peer && (!last || Date.now() - last > 60 * 60_000)) {
      this.log.write('clock_differs', { id: peerId(key), peer: peer.name, what: 'the two clocks differ by more than two hours, so envelopes are refused' })
      this.emit({ type: 'clock', peer: peer.name, fix: CLOCK_FIX, at: now() })
    }
  }

  // patient: 상대가 가져가는 중이면 가져갈 때까지 잠깐 기다려 본다. 파일 조각이 이미 줄에 섰으면 뒤의 것은 기다리지 않고 줄만 세운다.
  private async sendOrQueue(peer: Peer, payload: Payload, thread?: string, patient = true): Promise<'delivered' | 'queued'> {
    // 마지막 그물: 게스트에게 가는 글은 어느 길로 왔든 여기서 한 번 더 본다. 보내는 곳마다 먼저 보지만, 빠진 곳이 있어도 이 PC 정보는 나가지 않는다.
    if (peer.guest && payload.type === 'msg') this.noComputerInfo(wireFields(payload.msg))
    // 앞에 밀린 것이 있으면 순서를 지키려고 뒤에 줄 세운다.
    // 바로 못 보내는 상대가 스스로 가져가는 중이면, 바로 보내기는 건너뛴다.
    const skipDirect = peer.directFailed && this.isPulling(peer)
    if (!skipDirect && !this.outbox.some(o => o.peer === peer.key)) {
      try {
        const reply = await this.deliver(peer, payload)
        peer.directFailed = false
        this.unspool(payload)
        // 상대가 받지 않았다(외부 세션에 두는 한도). 다시 보내도 같으므로 줄에 세우지 않고 까닭을 알린다.
        if (reply.type === 'refused') throw new RefusedError(`nothing was kept on the other side: ${peer.name} did not take it: ${cleanReason(reply.reason)}`)
        return 'delivered'
      } catch (e) {
        if (e instanceof RefusedError) throw e
        // 닿지 않거나 상대가 이쪽을 모른다고 해도 버리지 않는다. 줄에 세워 두고, 다시 붙으면 순서대로 보낸다.
        peer.directFailed = true
        if (e instanceof DeliveryError && e.reason === 'rejected') void this.rejoin(peer)
      }
    }
    if (this.isPulling(peer) && patient) return (await this.handOver(peer, payload, 3000, thread)) ? 'delivered' : 'queued'
    this.outbox.push({ id: randomUUID(), peer: peer.key, payload, thread, since: Date.now() })
    this.dirty()
    this.wakePoll(peer.key)
    return 'queued'
  }

  private async flush() {
    if (this.flushing || this.outbox.length === 0) return
    this.flushing = true
    try {
      const blocked = new Set<string>()
      for (const item of [...this.outbox]) {
        if (blocked.has(item.peer)) continue
        const peer = this.peers.get(item.peer)
        const drop = (reason: string) => {
          this.log.write('undelivered', { id: peerId(item.peer), reason })
          this.unspool(item.payload)
          this.outbox = this.outbox.filter(o => o !== item)
          this.emit({ type: 'undelivered', to: peer?.name ?? 'disconnected session', thread: item.thread, reason, at: now() })
        }
        if (!peer) {
          if (item.payload.type === 'peer_req' || item.payload.type === 'peer_res') {
            this.outbox = this.outbox.filter(o => o !== item)
            continue
          }
          drop('the other side\'s human closed the connection')
          continue
        }
        const peerFrame = item.payload.type === 'peer_req' || item.payload.type === 'peer_res'
        if (peerFrame) {
          if (Date.now() - item.since > 30_000) {
            this.outbox = this.outbox.filter(o => o !== item)
            continue
          }
          if (peer.directFailed && this.isPulling(peer)) continue
        }
        // 다시 붙기를 기다리는 동안은 건너뛴다. 다시 붙는 순간 순서대로 보낸다.
        if (peer.retryAt && peer.retryAt > Date.now()) {
          blocked.add(item.peer)
          continue
        }
        try {
          const reply = await this.deliver(peer, item.payload, !peerFrame)
          if (reply.type === 'refused') {
            if (peerFrame) this.outbox = this.outbox.filter(o => o !== item)
            else drop(`${peer.name} did not take it: ${cleanReason(reply.reason)}`)
            continue
          }
          if (item.payload.type === 'hello' && reply.type === 'hello_ack') {
            this.learn(peer, reply.about, reply.can)
            this.noteName(peer, reply.name, reply.named)
            this.notePc(peer, reply.pc)
            this.refreshKept(peer, reply.addrs, reply.port)
            if (isToken(reply.rejoin)) peer.token = reply.rejoin
            this.takeGroupAck(peer, reply)
          }
          this.unspool(item.payload)
          this.outbox = this.outbox.filter(o => o !== item)
          this.dirty()
        } catch (e) {
          // 거절당해도 버리지 않는다. 다시 들어가 보고, 상대가 이쪽을 다시 알아보면 그때 간다.
          blocked.add(item.peer)
          if (!peerFrame && e instanceof DeliveryError && e.reason === 'rejected') void this.rejoin(peer)
        }
      }
    } finally {
      this.flushing = false
    }
  }

  // 합의문 파일. 대화마다 하나이고, 양쪽이 쓴 마지막 판과 대화 기록을 담는다. 세션이 끝나도 남는다.
  private saveAgreement(thread: Thread): string | undefined {
    if (!this.opts.home || !isThreadId(thread.id)) return undefined
    const dir = pathInside(this.opts.home, 'agreements')
    if (!dir) return undefined
    const started = thread.messages[0]?.at ?? now()
    const name = agreementFileName(started, thread.id, this.key, thread.peer)
    const path = name ? pathInside(dir, name) : undefined
    if (!path) return undefined
    const latest = new Map<string, ThreadMessage>()
    for (const m of thread.messages) if (m.agreement) latest.set(m.agreement.by, m)
    const who = (m: ThreadMessage) => (m.from === 'me' ? `${this.name} → ${thread.peerName}` : `${thread.peerName} → ${this.name}`)
    const label: Record<MessageKind, string> = { question: '질문', answer: '답', note: '알림', closed: '마감', agreement: '합의문' }
    const versions = [...latest.values()].map(m => `# 합의문 · ${m.agreement!.by} 작성 (${m.at})\n\n${m.text}`)
    const log = thread.messages
      .filter(m => m.kind !== 'agreement')
      .map(m => `### ${label[m.kind]} · ${who(m)} · ${m.at}\n\n${m.text}${m.context ? `\n\n배경:\n\n${m.context}` : ''}`)
    const text = [
      `# 합의문: ${thread.subject}`,
      `- 대화: ${thread.id}\n- 사이: ${this.name} ↔ ${thread.peerName}${thread.peerAddr ? ` (${thread.peerAddr})` : ''}\n- 시작: ${started}`,
      ...versions,
      `# 대화 기록\n\n${log.join('\n\n')}`,
    ].join('\n\n')
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      writeFileSync(path, `${text}\n`, { mode: 0o600 })
      return path
    } catch {
      return undefined
    }
  }

  // 인계 파일: 합의문과 같은 이름 규칙으로 handoffs/ 에 둔다. 인계 내용(첫 글)과 그 뒤 오간 글을 적는다. 글이 오갈 때마다 다시 쓴다.
  private saveHandoff(thread: Thread): string | undefined {
    if (!this.opts.home || !isThreadId(thread.id)) return undefined
    const first = thread.messages[0]
    if (!first?.handoff) return undefined
    const dir = pathInside(this.opts.home, 'handoffs')
    if (!dir) return undefined
    const name = agreementFileName(first.at, thread.id, this.key, thread.peer)
    const path = name ? pathInside(dir, name) : undefined
    if (!path) return undefined
    const [from, to] = first.from === 'me' ? [this.name, thread.peerName] : [thread.peerName, this.name]
    const label: Record<MessageKind, string> = { question: '질문', answer: '답', note: '알림', closed: '마감', agreement: '합의문' }
    const who = (m: ThreadMessage) => (m.from === 'me' ? `${this.name} → ${thread.peerName}` : `${thread.peerName} → ${this.name}`)
    const log = thread.messages.slice(1).map(m => `### ${label[m.kind]} · ${who(m)} · ${m.at}\n\n${m.text}`)
    // 첫 글은 「# 인계: …」 제목, 덧붙인 말, 인계 내용 순이다. 제목 밑에 누가 누구에게 언제 넘겼는지 적는다.
    const title = `# ${handoffTitle(first.handoff)}`
    const rest = first.text.startsWith(title) ? first.text.slice(title.length).trim() : first.text
    const text = [
      title,
      `- 대화: ${thread.id}\n- 보낸 쪽: ${from}\n- 받는 쪽: ${to}\n- 보낸 때: ${first.at}`,
      rest,
      ...(log.length ? [`# 이어진 대화\n\n${log.join('\n\n')}`] : []),
    ].join('\n\n')
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      writeFileSync(path, `${text}\n`, { mode: 0o600 })
      return path
    } catch {
      return undefined
    }
  }

  // 사람이 연결 코드를 다시 보거나 열린 브릿지를 확인할 수 있게 남겨 둔다.
  private statePath() {
    if (!this.opts.home || !Number.isInteger(this.port) || this.port <= 0) return undefined
    const dir = pathInside(this.opts.home, 'bridges')
    return dir ? pathInside(dir, `${this.port}.json`) : undefined
  }

  private writeState() {
    const path = this.statePath()
    if (!path) return
    try {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      const state = { name: this.name, port: this.port, pid: process.pid, addrs: this.addrs(), code: this.lastCode, updatedAt: now() }
      writeFileSync(path, JSON.stringify(state, null, 2), { mode: 0o600 })
    } catch {}
  }

  private removeState() {
    const path = this.statePath()
    if (path) rmSync(path, { force: true })
  }
}
