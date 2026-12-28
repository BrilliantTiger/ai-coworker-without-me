// 수집하는 사건의 종류와 칸. 클라이언트(src/metrics.ts)와 수집 서버(metrics/server.ts)가 이 파일 하나를 같이 쓴다.
// 여기에 없는 종류는 보내지 않고, 서버는 여기에 없는 종류와 칸을 버린다.
// 칸에는 내용이 없다: 종류, 시각, 걸린 시간, 개수, 그 PC 에서만 아는 값으로 해시한 id, coworker 판, OS 종류, 런타임 판, AI 도구 종류뿐이다.
// 글이 실리는 칸은 둘이다. report.text(사람이 대화 보기 화면에서 팀에 보내려고 쓴 신고)와 error.msg · error.stack(가리기와 검사를 통과한 것만).

export type Spec =
  | { k: 'enum'; of: readonly string[] }
  | { k: 'int'; max: number }
  | { k: 'bool' }
  // 해시한 id. 글자와 숫자뿐이다.
  | { k: 'id' }
  // 코드에 적힌 이름(도구 이름, 모듈·함수 이름, 오류 이름과 코드). 글자 · 숫자 · _ . : - 뿐이다.
  | { k: 'name'; max: number }
  | { k: 'text'; max: number }
  // 언어 설정. 언어-지역까지만이다(ko, ko-KR, en-US).
  | { k: 'lang' }
  | { k: 'model' }

const en = (...of: string[]): Spec => ({ k: 'enum', of })
const int = (max = 2_000_000_000): Spec => ({ k: 'int', max })
const bool: Spec = { k: 'bool' }
const id: Spec = { k: 'id' }
const name = (max = 64): Spec => ({ k: 'name', max })

export const APPS = ['Claude Code', 'Codex', 'Antigravity', 'Gemini CLI', 'other'] as const
export const REPORT_KINDS = ['discomfort', 'bug', 'idea'] as const
export const MAX_REPORT = 2000
export const MAX_ERROR_MSG = 200
export const MAX_STACK = 1500
// 대화 보기 화면의 기능 이름. 화면(src/page.ts, src/page-report.ts)이 요소에 다는 이름표가 이것이고, viewer.use 사건의 feature 칸에는 이 가운데 하나만 실린다.
// 자리와 화면의 이름은 metrics/features.ts 에 있다(대시보드가 쓴다).
export const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'auto', 'default'] as const
export const VIEWER_FEATURES = [
  'key_issue', 'live', 'rename', 'motion', 'follow',
  'humans_waiting', 'link_state', 'port', 'counts', 'more',
  'link_detail', 'fixed_key', 'link_map',
  'conv_list', 'new_conv', 'filter',
  'decide', 'conv_body', 'pin', 'toast',
  'reply', 'to', 'need_human', 'no_answer', 'add_person', 'context', 'answer_mode', 'new_with_peer',
  'report',
] as const

// 모든 사건에 붙는 칸.
export const COMMON: Record<string, Spec> = {
  at: { k: 'text', max: 30 },
  v: { k: 'name', max: 20 },
  os: en('darwin', 'win32', 'linux', 'other'),
  rt: { k: 'name', max: 20 },
  app: en(...APPS),
  // 어떻게 띄운 coworker 인지: 플러그인, 저장소에서 직접, 앱(serve), 지킴이.
  mode: en('plugin', 'direct', 'app', 'keeper'),
  sid: id,
  // 이 컴퓨터의 무작위 설치 id. 이름 · 계정 · 컴퓨터 이름 · 신원 키와 이어지지 않는다.
  iid: id,
  // 이 PC 의 언어 설정(OS · 환경). 글 내용으로 알아낸 것이 아니다.
  lang: { k: 'lang' },
  // 그 세션의 AI 모델과 effort. coworker 가 이미 아는 값(연결한 세션에 보이는 것)을 코드 이름 꼴로 다듬은 것이다. 모르면 없다.
  model: { k: 'model' },
  effort: en(...EFFORTS),
  // 같은 사건을 묶어 보낸 횟수.
  n: int(1_000_000),
  // 시험으로 넣은 것. 끝나면 지운다.
  test: bool,
}

const ERROR_KINDS = ['no_route', 'refused', 'cut', 'timeout', 'not_recognized', 'bad_answer', 'clock', 'other'] as const

export const EVENTS: Record<string, Record<string, Spec>> = {
  // 세션이 AI 도구와 이어졌다. listen: 상대의 글을 어떻게 받는지(채널, 백그라운드 듣기 명령, 기다리기 도구).
  session: { what: en('started'), listen: en('channel', 'background', 'wait'), restored: bool },
  bridge: { what: en('opened', 'closed', 'restored', 'moved'), by: en('human', 'process', 'keeper'), peers: int(10_000) },
  // peer: 상대 세션의 해시한 id(이름은 싣지 않는다). 게스트에 관한 것은 어느 사건으로도 보내지 않는다.
  peer: { what: en('connected', 'ended', 'left', 'session_closed', 'session_open', 'grouped'), how: en('direct', 'relay', 'peer', 'other'), peer: id },
  // 오간 글. by: AI가 썼는지 사람이 정했는지(문제 5). 글은 싣지 않는다.
  msg: {
    dir: en('out', 'in'),
    kind: en('question', 'answer', 'note', 'agreement', 'closed', 'handoff'),
    by: en('ai', 'human'),
    needs_human: bool,
    no_answer: bool,
    declined: bool,
    room: bool,
    files: int(1000),
    thread: id,
    peer: id,
  },
  // 받은 글이 AI에게 읽히고(ai_read) 사람 화면에 보이기(human_seen)까지 걸린 시간.
  delay: { stage: en('ai_read', 'human_seen'), ms: int(), thread: id, peer: id },
  // 사람에게 온 할 일. kind: 결정(질문 창) / 확인만(봤음 표시) / 직접 할 일(아직 기능 없음).
  // 05절 기록 네 칸: assignee(담당), owner(책임자: 누가 청했나), visibility(공개 범위), source(나온 대화).
  // edited(종류 · 차례를 사람이 고침)는 그런 기능이 없어 아직 어디서도 보내지 않는다. 자리만 둔다.
  task: {
    what: en('created', 'shown', 'answered', 'dismissed', 'reminded', 'edited', 'ended'),
    task: id,
    kind: en('decision', 'confirm', 'todo'),
    origin: en('peer', 'own_ai'),
    surface: en('window', 'web', 'chat', 'os'),
    how: en('answered', 'declined', 'closed', 'empty', 'not_shown', 'bridge_closed'),
    picked: en('option', 'written', 'both'),
    ms: int(),
    reminders: int(100_000),
    opened_source: bool,
    has_draft: bool,
    options: int(100),
    assignee: en('human'),
    owner: en('self', 'peer'),
    visibility: en('pair', 'group', 'room', 'self'),
    source: id,
    peer: id,
  },
  // 대화 보기 화면. first_action: 화면을 열고 첫 행동까지 걸린 시간(PRD 07절 ②의 근사치). error: 화면이 받은 오류 응답.
  // opened 의 ui_lang: 화면을 연 브라우저의 언어 설정(첫째 것, 언어-지역까지).
  // use: 화면의 기능을 사람이 쓴 횟수(n). feature 는 정해진 이름 가운데 하나다. 무엇을 눌렀는지의 글 · 이름 · 대화는 싣지 않는다.
  viewer: { what: en('opened', 'first_action', 'error', 'script_error', 'use'), feature: en(...VIEWER_FEATURES), ui_lang: { k: 'lang' }, action: en('decide', 'seen', 'say', 'ask', 'code', 'pin', 'group', 'fixed', 'report', 'other'), ms: int(), status: int(999), name: name(40), line: int(1_000_000) },
  // 연결. 주소와 이름은 싣지 않는다. why: 연결을 거절한 까닭의 종류.
  link: {
    what: en('down', 'still_down', 'up', 'connect_failed', 'rejoin_failed', 'cannot_rejoin', 'rejoined', 'relay_error', 'relay_ok', 'pc_paused', 'pc_moved', 'clock_differs', 'undelivered', 'refused_in', 'refused_out', 'peer_ai_silent'),
    kind: en(...ERROR_KINDS),
    why: en('expired_code', 'used_code', 'unknown_code', 'no_code', 'other_group', 'other_pc', 'fixed_key', 'full', 'bad_code', 'other'),
    via: en('direct', 'relay'),
    ms: int(),
    tries: int(1_000_000),
    peer: id,
  },
  // 보내기가 막혔다. 무엇이 걸렸는지는 싣지 않는다.
  blocked: { what: en('secret', 'guest_info', 'view_link') },
  // 도구 호출이 오류로 끝났다(error). 같은 도구를 곧바로 다시 불렀다(retry).
  tool: { what: en('error', 'retry'), tool: name(40), kind: en('blocked', 'not_sent', 'bad_input', 'not_open', 'no_peer', 'internal', 'other'), ms: int() },
  // 채널 없이 켜져 듣기 명령으로 받는다(no_channel), 채널 켜는 법 안내가 떴다(hint), 듣기 명령이 시간 상한에 끊겼다(cut).
  listen: { what: en('no_channel', 'hint', 'cut') },
  update: { what: en('installed', 'rejected', 'install_failed'), reason: name(40) },
  keeper: { what: en('waiting', 'took_over', 'handed_over', 'stopped') },
  restore: { what: en('failed') },
  // 수집 자체: 보내지 못해 버린 사건 수.
  // 이름 바로 바꾸기. 이름 글자는 보내지 않는다.
  rename: { who: en('self', 'other', 'by_other'), result: en('delivered', 'queued') },
  spool: { what: en('dropped') },
  // 버그 · 오류. msg 는 가리기와 검사를 통과한 것만 있다. fp: 같은 오류를 묶는 지문.
  error: { name: name(60), code: name(40), where: name(60), stack: { k: 'text', max: MAX_STACK }, msg: { k: 'text', max: MAX_ERROR_MSG }, fp: id, fatal: bool },
  // 직접 남긴 신고. 쓰는 쪽이 팀에 보내려고 쓴 글이다.
  report: { kind: en(...REPORT_KINDS), text: { k: 'text', max: MAX_REPORT }, screen: name(40), via: en('viewer', 'ai') },
}

// 언어 설정을 언어-지역까지만 남긴다: ko_KR.UTF-8 → ko-KR, zh-Hans-CN → zh-CN, en → en. 그 꼴이 아니면(C, POSIX 등) undefined.
export function langOf(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const parts = raw.trim().split(/[.@;,]/)[0]!.split(/[-_]/)
  const lang = parts[0]!.toLowerCase()
  if (!/^[a-z]{2,3}$/.test(lang)) return undefined
  const region = parts.slice(1).find(p => /^[A-Za-z]{2}$/.test(p))
  return region ? `${lang}-${region.toUpperCase()}` : lang
}
// 모델 · effort 이름을 코드 이름 꼴로 다듬는다: 소문자, 공백은 -, 괄호는 뗀다. 그 꼴이 아니면(다른 글자가 섞인 자유 글) undefined.
export function tidyName(raw: unknown, max: number): string | undefined {
  if (typeof raw !== 'string') return undefined
  const s = raw.trim().toLowerCase().replace(/[\[(]/g, '-').replace(/[\])]/g, '').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')
  return s.length > 0 && s.length <= max && /^[a-z0-9][a-z0-9_.:-]*$/.test(s) ? s : undefined
}

// effort 는 정해진 낱말뿐이다.
export function effortName(raw: unknown): string | undefined {
  const s = tidyName(raw, 20)
  return s && (EFFORTS as readonly string[]).includes(s) ? s : undefined
}
// 모델 이름: 모델의 코드 이름으로 보이는 것만 남긴다. 낱말 넷까지, 글자로 시작, 조각(- 사이)마다 12자까지,
// 점은 숫자 사이에만(판 번호. 주소나 호스트 이름이 아니다), 숫자가 하나는 있거나 모든 조각이 아는 낱말이어야 한다.
const MODEL_WORDS = new Set(['claude', 'opus', 'sonnet', 'haiku', 'fable', 'mythos', 'gpt', 'codex', 'gemini', 'pro', 'flash', 'ultra', 'mini', 'nano', 'max', 'lite', 'preview', 'latest', 'thinking', 'grok', 'llama', 'mistral', 'deepseek', 'qwen'])
export function modelName(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.trim().split(/\s+/).length > 4) return undefined
  const s = tidyName(raw, 40)
  if (!s || !/^[a-z][a-z0-9.-]*$/.test(s) || /(^|[^0-9])\.|\.([^0-9]|$)/.test(s)) return undefined
  const parts = s.split('-')
  if (parts.some(p => p.length > 12)) return undefined
  return /[0-9]/.test(s) || parts.every(p => MODEL_WORDS.has(p)) ? s : undefined
}

export type MetricFields = Record<string, string | number | boolean | undefined>
export type MetricEvent = { t: string } & Record<string, string | number | boolean>

const ID = /^[A-Za-z0-9_-]{1,40}$/
const NAME = /^[A-Za-z0-9_.:<>$-]+$/
const LANG = /^[a-z]{2,3}(?:-[A-Z]{2})?$/
const AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/

function clean(spec: Spec, value: unknown): string | number | boolean | undefined {
  if (spec.k === 'bool') return typeof value === 'boolean' ? value : undefined
  if (spec.k === 'int') return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.min(Math.round(value), spec.max) : undefined
  if (typeof value !== 'string' || !value) return undefined
  if (spec.k === 'enum') return spec.of.includes(value) ? value : undefined
  if (spec.k === 'lang') return LANG.test(value) ? value : undefined
  if (spec.k === 'model') return modelName(value) === value ? value : undefined
  if (spec.k === 'id') return ID.test(value) ? value : undefined
  if (spec.k === 'name') return value.length <= spec.max && NAME.test(value) ? value : undefined
  // 글: 제어 문자를 지우고 길이를 자른다.
  const text = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
  return text ? text.slice(0, spec.max) : undefined
}

// 목록에 있는 종류의, 목록에 있는 칸만 남긴다. 종류가 없으면 undefined. 모양이 틀린 칸은 버린다.
export function cleanEvent(raw: unknown): MetricEvent | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const r = raw as Record<string, unknown>
  const t = r.t
  if (typeof t !== 'string' || !Object.hasOwn(EVENTS, t)) return undefined
  const out: MetricEvent = { t }
  const specs = { ...COMMON, ...EVENTS[t] }
  for (const [key, spec] of Object.entries(specs)) {
    const v = clean(spec, r[key])
    if (v !== undefined) out[key] = v
  }
  if (typeof out.at !== 'string' || !AT.test(out.at)) delete out.at
  return out
}