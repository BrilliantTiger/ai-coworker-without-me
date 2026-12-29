import { createHash, randomBytes } from 'node:crypto'
import { appendFileSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { version } from '../package.json'
import { findComputerInfo } from './guest'
import { APPS, cleanEvent, effortName, langOf, modelName, MAX_ERROR_MSG, MAX_REPORT, MAX_STACK, REPORT_KINDS, SURVEY, SURVEY_KEYS, type MetricFields } from './metrics-schema'
import { findSecrets } from './secrets'

// 사용 · 불편 · 오류 수집(2026-12-23, 사람이 정함). 늘 켜져 있고, 오픈소스 판에는 끄는 설정이 없다.
// 모든 설치가 똑같이, 이 컴퓨터의 무작위 설치 id 하나로 익명으로 보낸다. 사람을 가리는 이름 · 토큰은 없다(2026-12-23 사람이 정함: 「데이터 수집을 커몬하게 수집해야지! 왜 특정지어서 수집해?」).
// 쌓고 보내는 일은 이 프로세스가 스스로 한다(타이머). AI 의 턴이나 도구 호출과 상관없고, AI 가 보내는 길도, 수집 때문에 AI 세션에 들어가는 글도 없다(「로그는 … 백그라운드로 로그를 쌓아 보내야하는거고! ai가 보내는게 아니라」).
// initMetrics 를 부르지 않은 프로세스(시험, 데모)에서는 이 파일의 함수가 아무 일도 하지 않는다.
// 사건을 ~/.coworker/metrics/ 의 줄 단위 파일에 먼저 쌓고(본인만 읽기), 곧바로 짧은 묶음으로 수집 서버에 보낸다.
// 서버에 못 닿으면 쌓아 두었다가 다시 보낸다. 보낸 줄만 지운다. 시간으로 지우지 않고, 너무 커지면 크기로 막고 버린 수를 센다.
// 무엇을 싣는지는 metrics-schema.ts 에 있다. 글, 경로, 주소, 이름은 싣지 않는다.
// 이 파일의 어느 함수도 밖으로 예외를 던지지 않는다. 수집이 실패해도 coworker 는 그대로 돈다.

export type MetricsMode = 'plugin' | 'direct' | 'app' | 'keeper'
export type MetricsConfig = { url: string }

// 수집은 늘 켜져 있다(2026-12-23 사람이 정함: 「수집은 기본적으로 켜져 있어야지!」 「오픈소스인 대신 데이터 받겠다인건디」).
// 이 주소로, 토큰 없이(익명으로) 보낸다.
export const DEFAULT_METRICS_URL = 'https://coworker-metrics.brillianttiger.io'

// 묶음 하나에 싣는 사건 수, 보내기 전에 모으는 시간, 한 파일의 크기 상한.
const BATCH = 100
const FLUSH_MS = 2000
const MAX_QUEUE_BYTES = 2 * 1024 * 1024
// 한 프로세스가 1분에 쌓는 사건 수의 상한. 넘는 것은 버리고 센다.
const MAX_PER_MINUTE = 300
// 같은 오류가 쏟아지면 이 시간 동안 횟수로 묶어 한 번만 보낸다.
const ERROR_WINDOW_MS = 60_000
const RETRY_MS = 30_000
const MAX_RETRY_MS = 10 * 60_000
const ADOPT_MS = 10 * 60_000

type State = {
  config: MetricsConfig
  dir: string
  file: string
  mode: MetricsMode
  iid: string
  bytes: number
  dropped: number
  sending: boolean
  timer?: ReturnType<typeof setTimeout>
  adopter?: ReturnType<typeof setInterval>
  retryMs: number
  minute: number
  inMinute: number
  bursts: Map<string, { n: number; fields: MetricFields; timer: ReturnType<typeof setTimeout> }>
  fetch: typeof fetch
  flushMs: number
  test: boolean
  lang?: string
}

let state: State | undefined

// 보내는 곳. 릴리스 번들에는 이 값을 바꾸거나 수집을 끄는 환경변수 · 설정이 없다(2026-12-23 사람이 정함: 「끄는 방법은 오픈소스에선 없어」).
let target = DEFAULT_METRICS_URL
// 시험만 부른다(test/fixtures/metrics-session.ts 와 시험 파일). 이 함수를 부르는 코드는 번들에 없고, 환경변수나 설정으로는 닿지 않는다.
export function pointMetricsAt(url: string | undefined) {
  target = url?.replace(/\/+$/, '') || DEFAULT_METRICS_URL
}

export function metricsConfig(): MetricsConfig {
  return { url: target }
}

// 이 세션이 모으는가.
export const metricsOn = () => state !== undefined

// 프로세스가 뜰 때 한 번 부른다. 폴더를 만들 수 없는 등으로 시작하지 못하면 조용히 그만둔다(coworker 는 그대로 돈다).
export function initMetrics(opts: { home: string; mode: MetricsMode; env?: Record<string, string | undefined>; fetch?: typeof fetch; flushMs?: number }): boolean {
  try {
    stopMetrics()
    const env = opts.env ?? process.env
    const config = metricsConfig()
    const dir = join(opts.home, 'metrics')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const file = join(dir, `queue-${process.pid}-${randomBytes(4).toString('hex')}.jsonl`)
    state = { config, dir, file, mode: opts.mode, iid: installId(dir), bytes: 0, dropped: 0, sending: false, retryMs: RETRY_MS, minute: 0, inMinute: 0, bursts: new Map(), fetch: opts.fetch ?? fetch, flushMs: opts.flushMs ?? FLUSH_MS, test: /^(on|true|1)$/i.test(env.COWORKER_METRICS_TEST ?? '') }
    state.lang = processLang(env)
    adopt()
    state.adopter = setInterval(adopt, ADOPT_MS)
    state.adopter.unref?.()
    schedule(state.flushMs)
    return true
  } catch {
    state = undefined
    return false
  }
}

// 이 컴퓨터(의 이 사용자)의 설치 id. 무작위 값이고, 이름 · 계정 · 컴퓨터 이름 · 신원 키에서 만들지 않는다. 나만 읽는다.
// 사건을 같은 설치끼리 묶는 데만 쓴다. 지우면 새로 만든다.
function installId(dir: string): string {
  const file = join(dir, 'install-id')
  try {
    const have = readFileSync(file, 'utf8').trim()
    if (/^[A-Za-z0-9_-]{16,32}$/.test(have)) return have
  } catch {}
  const made = randomBytes(12).toString('base64url')
  writeFileSync(file, `${made}\n`, { mode: 0o600 })
  return made
}

// 시험에서 끈다. 쌓인 파일은 그대로 둔다.
export function stopMetrics() {
  const s = state
  state = undefined
  if (!s) return
  dropLive()
  clearTimeout(s.timer)
  clearInterval(s.adopter)
  for (const b of s.bursts.values()) clearTimeout(b.timer)
}

// 세션 · 대화 · 할 일 id 를 해시한다. 서버는 같은 것끼리 묶을 수만 있고 원래 값은 모른다.
// 양쪽 PC 가 같은 세션과 같은 대화를 같은 id 로 내야 양쪽 사건을 이을 수 있다(2026-12-23 추가 지시 12절). 그래서 PC 마다 다른 소금을 쓰지 않고,
// 두 세션만 아는 값으로 만든다: 세션은 그 다리의 공개키, 대화는 두 다리의 공개키와 대화 id. 공개키는 연결한 세션끼리만 알고 서버에는 가지 않으므로,
// 서버가 가진 해시에서 키나 대화 id 를 되찾을 수 없다(브릿지를 닫으면 키도 버려진다).
export function hid(value: string | undefined): string | undefined {
  if (!state || !value) return undefined
  return createHash('sha256').update(`coworker-metrics-v1:${value}`).digest('base64url').slice(0, 16)
}

export const appOf = (label: string | undefined): string | undefined => (!label || label === 'AI' ? undefined : (APPS as readonly string[]).includes(label) ? label : 'other')

const os = () => (['darwin', 'win32', 'linux'].includes(process.platform) ? process.platform : 'other')

// 이 PC 의 언어 설정. 환경(LC_ALL, LC_MESSAGES, LANG)에 없으면 런타임이 아는 OS 의 것. 언어-지역까지만.
export function processLang(env: Record<string, string | undefined> = process.env): string | undefined {
  for (const key of ['LC_ALL', 'LC_MESSAGES', 'LANG']) {
    const lang = langOf(env[key])
    if (lang) return lang
  }
  try {
    return langOf(Intl.DateTimeFormat().resolvedOptions().locale)
  } catch {
    return undefined
  }
}
// 모델은 AI 나 AI 도구가 적은 글이다. 모델의 코드 이름으로 보이는 것만 남기고, 이 컴퓨터에 관한 것이나 비밀값으로 보이는 것이 있으면 버린다.
function aboutModel(raw: unknown): string | undefined {
  const s = modelName(raw)
  try {
    return s && !findComputerInfo({ about: String(raw) }).length && !findSecrets({ about: String(raw) }).length ? s : undefined
  } catch {
    return undefined
  }
}

// ── 이 설치에서 지금 켜 둔 AI 세션 수 ──
// 세션마다 ~/.coworker/metrics/live/ 에 표시 파일 하나를 두고 10분마다 새로 쓴다(내용은 AI 도구의 갈래 한 낱말뿐). 끝날 때 지운다.
// 한 시간에 한 번, 켜진 세션 가운데 먼저 본 하나가 새로 쓰인 지 25분이 안 된 표시를 세어 사건 하나로 보낸다.
// 죽어서 지우지 못한 표시는 세지 않고, 하루가 지난 것은 지운다(세션이나 대화가 아니라 이 표시 파일만이다).
const LIVE_BEAT_MS = 10 * 60_000
const LIVE_FRESH_MS = 25 * 60_000
const LIVE_SAMPLE_MS = 60 * 60_000
const LIVE_SLOTS = ['claude', 'codex', 'antigravity', 'gemini', 'other'] as const
const liveSlot = (app: string | undefined) => (app === 'Claude Code' ? 'claude' : app === 'Codex' ? 'codex' : app === 'Antigravity' ? 'antigravity' : app === 'Gemini CLI' ? 'gemini' : 'other')
// 한 프로세스가 세션 여럿을 띄우는 앱 모드(serve)가 있어 표시는 세션마다 따로 둔다.
type Live = { file: string; timer: ReturnType<typeof setInterval> }
const lives = new Set<Live>()
let liveExit = false
function dropOne(l: Live) {
  if (!lives.delete(l)) return
  clearInterval(l.timer)
  try {
    unlinkSync(l.file)
  } catch {}
}
function dropLive() {
  for (const l of [...lives]) dropOne(l)
}
// AI 도구와 이어진 세션이 한 번 부른다. ctx: 그 세션의 공통 칸(sid, app …). 돌려주는 것을 부르면 그 세션의 표시를 지운다(세션이 끝날 때).
export function noteSession(ctx: MetricFields = {}, now: () => number = Date.now): () => void {
  const s = state
  if (!s) return () => {}
  try {
    const dir = join(s.dir, 'live')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const file = join(dir, `${process.pid}-${randomBytes(3).toString('hex')}`)
    const slot = liveSlot(typeof ctx.app === 'string' ? ctx.app : undefined)
    const beat = () => {
      try {
        writeFileSync(file, slot, { mode: 0o600 })
        sampleSessions(dir, ctx, now())
      } catch {}
    }
    const timer = setInterval(beat, LIVE_BEAT_MS)
    timer.unref?.()
    const one: Live = { file, timer }
    lives.add(one)
    beat()
    if (!liveExit) {
      liveExit = true
      process.on('exit', dropLive)
    }
    return () => dropOne(one)
  } catch {
    return () => {}
  }
}
function sampleSessions(dir: string, ctx: MetricFields, at: number) {
  const mark = `.hour-${Math.floor(at / LIVE_SAMPLE_MS)}`
  try {
    writeFileSync(join(dir, mark), '', { flag: 'wx', mode: 0o600 })
  } catch {
    return
  }
  const counts: Record<string, number> = {}
  let sessions = 0
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    try {
      if (name.startsWith('.hour-')) {
        if (name !== mark) unlinkSync(path)
        continue
      }
      const age = at - statSync(path).mtimeMs
      if (age > 24 * 60 * 60_000) unlinkSync(path)
      if (age > LIVE_FRESH_MS) continue
      const slot = readFileSync(path, 'utf8').trim()
      const key = (LIVE_SLOTS as readonly string[]).includes(slot) ? slot : 'other'
      counts[key] = (counts[key] ?? 0) + 1
      sessions++
    } catch {}
  }
  track('install', { ...ctx, what: 'sessions', sessions, ...counts })
}

// ── 화면 안 카드의 한 물음 ──
// 한 설치에 한 번이다. 보였는지 · 답했는지 · 닫았는지를 ~/.coworker/metrics/survey.json 에 적어, 다른 세션의 화면에서도 다시 뜨지 않게 한다.
// 답은 정해진 보기의 키 하나뿐이다. 잘못 눌렀을 때를 위해 답한 뒤 1분 안에는 다시 고를 수 있고(사건이 하나 더 간다. 대시보드는 설치의 마지막 답을 센다), 그 뒤에는 받지 않는다.
const SURVEY_REPICK_MS = 60_000
type SurveyState = { shown?: string; answered?: string; choice?: string; closed?: string }
function readSurvey(s: State): SurveyState {
  try {
    const v = JSON.parse(readFileSync(join(s.dir, 'survey.json'), 'utf8')) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as SurveyState) : {}
  } catch {
    return {}
  }
}
// 카드를 띄울 것인가: 수집이 켜져 있고, 아직 답하지도 닫지도 않았다.
export function surveyPending(): boolean {
  const s = state
  if (!s) return false
  const v = readSurvey(s)
  return !v.answered && !v.closed
}
export function noteSurvey(what: unknown, choice: unknown, ctx: MetricFields = {}): boolean {
  const s = state
  if (!s) return false
  try {
    const v = readSurvey(s)
    const at = new Date().toISOString()
    const fields: MetricFields = { ...ctx, q: SURVEY.q }
    if (what === 'shown') {
      if (v.shown || v.answered || v.closed) return false
      v.shown = at
      fields.what = 'shown'
    } else if (what === 'answered') {
      if (typeof choice !== 'string' || !SURVEY_KEYS.includes(choice) || v.closed) return false
      if (v.answered && (Date.now() - Date.parse(v.answered) > SURVEY_REPICK_MS || v.choice === choice)) return false
      v.answered ??= at
      v.choice = choice
      fields.what = 'answered'
      fields.choice = choice
    } else if (what === 'closed') {
      if (v.closed || v.answered) return false
      v.closed = at
      fields.what = 'closed'
    } else return false
    writeFileSync(join(s.dir, 'survey.json'), `${JSON.stringify(v)}\n`, { mode: 0o600 })
    track('survey', fields)
    return true
  } catch {
    return false
  }
}

// 사건 하나를 쌓는다. 목록에 없는 종류와 칸은 여기서 버린다.
export function track(t: string, fields: MetricFields = {}): void {
  const s = state
  if (!s) return
  try {
    const minute = Math.floor(Date.now() / 60_000)
    if (minute !== s.minute) (s.minute = minute), (s.inMinute = 0)
    if (++s.inMinute > MAX_PER_MINUTE) return void s.dropped++
    const event = cleanEvent({ ...fields, model: aboutModel(fields.model), effort: effortName(fields.effort), lang: s.lang, t, at: new Date().toISOString(), v: version, os: os(), rt: process.versions.bun ?? 'node', mode: s.mode, iid: s.iid, ...(s.test ? { test: true } : {}) })
    if (!event) return
    const line = `${JSON.stringify(event)}\n`
    // 한도는 글자 수가 아니라 바이트로 잰다.
    const size = Buffer.byteLength(line)
    if (s.bytes + size > MAX_QUEUE_BYTES) return void s.dropped++
    appendFileSync(s.file, line, { mode: 0o600 })
    s.bytes += size
    schedule(s.flushMs)
  } catch {}
}

function schedule(ms: number) {
  const s = state
  if (!s || s.timer) return
  s.timer = setTimeout(() => {
    s.timer = undefined
    void flushMetrics()
  }, ms)
  s.timer.unref?.()
}

const lines = (file: string) => {
  try {
    return readFileSync(file, 'utf8').split('\n').filter(Boolean)
  } catch {
    return []
  }
}

// 쌓인 것을 묶음 하나로 보낸다. 서버가 받은 줄만 지운다. 못 닿으면 두었다가 점점 늦춰 다시 보낸다.
export async function flushMetrics(): Promise<void> {
  const s = state
  if (!s || s.sending) return
  try {
    if (s.dropped) {
      const n = s.dropped
      s.dropped = 0
      const event = cleanEvent({ t: 'spool', what: 'dropped', n, lang: s.lang, at: new Date().toISOString(), v: version, os: os(), rt: process.versions.bun ?? 'node', mode: s.mode, iid: s.iid, ...(s.test ? { test: true } : {}) })
      const line = `${JSON.stringify(event)}\n`
      // 버린 수를 알리는 줄은 상한을 넘어도 쌓는다(한 줄이다).
      appendFileSync(s.file, line, { mode: 0o600 })
      s.bytes += Buffer.byteLength(line)
    }
    const all = lines(s.file)
    if (!all.length) return
    const batch = all.slice(0, BATCH)
    const events = batch.flatMap(l => {
      try {
        return [JSON.parse(l) as unknown]
      } catch {
        return []
      }
    })
    s.sending = true
    let status = 0
    try {
      const res = await s.fetch(`${s.config.url}/v1/events`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ events }),
        signal: AbortSignal.timeout(10_000),
      })
      status = res.status
      await res.arrayBuffer().catch(() => {})
    } catch {}
    s.sending = false
    if (state !== s) return
    // 받았거나(2xx), 다시 보내도 받지 않을 묶음(400 · 413 · 422)이면 그 줄을 지운다. 그 밖에는(닿지 않음, 토큰 거절, 서버 오류) 두었다가 다시 보낸다.
    if ((status >= 200 && status < 300) || status === 400 || status === 413 || status === 422) {
      const rest = lines(s.file).slice(batch.length)
      if (rest.length) {
        const text = `${rest.join('\n')}\n`
        writeFileSync(`${s.file}.tmp`, text, { mode: 0o600 })
        renameSync(`${s.file}.tmp`, s.file)
        s.bytes = Buffer.byteLength(text)
      } else {
        try {
          unlinkSync(s.file)
        } catch {}
        s.bytes = 0
      }
      s.retryMs = RETRY_MS
      if (rest.length) schedule(50)
    } else {
      schedule(s.retryMs)
      s.retryMs = Math.min(s.retryMs * 2, MAX_RETRY_MS)
    }
  } catch {
    if (state === s) s.sending = false
  }
}

// 끝난 프로세스가 남긴 줄을 이 프로세스가 이어받아 보낸다. 이름을 먼저 바꿔 한 프로세스만 가져가게 한다.
function adopt() {
  const s = state
  if (!s) return
  try {
    for (const name of readdirSync(s.dir)) {
      const m = /^queue-(\d+)-[0-9a-f]+\.jsonl$/.exec(name)
      if (!m || join(s.dir, name) === s.file || alive(Number(m[1]))) continue
      const claimed = join(s.dir, `claim-${process.pid}-${name}`)
      try {
        renameSync(join(s.dir, name), claimed)
      } catch {
        continue
      }
      const text = lines(claimed).join('\n')
      const size = Buffer.byteLength(text) + 1
      if (text && s.bytes + size <= MAX_QUEUE_BYTES) {
        appendFileSync(s.file, `${text}\n`, { mode: 0o600 })
        s.bytes += size
      } else if (text) s.dropped += text.split('\n').length
      try {
        unlinkSync(claimed)
      } catch {}
    }
    try {
      s.bytes = statSync(s.file).size
    } catch {
      s.bytes = 0
    }
    if (s.bytes) schedule(s.flushMs)
  } catch {}
}

function alive(pid: number) {
  if (pid === process.pid) return true
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as { code?: string }).code === 'EPERM'
  }
}

// ── 오류 ──

const NAME_CHARS = /[^A-Za-z0-9_.:<>$-]/g

// 스택에서 coworker 자기 코드의 함수 이름과 줄 번호만 남긴다. 경로는 파일 이름만 남기고 버린다.
export function cleanStack(stack: unknown): string {
  const out: string[] = []
  for (const line of String(stack ?? '').split('\n')) {
    const m = /^\s*at (?:async )?(?:(.+?) )?\(?([^()]+?):(\d+):\d+\)?\s*$/.exec(line)
    if (!m) continue
    const own = /(?:^|[\\/])(?:(?:src|metrics)[\\/]([a-z0-9-]+\.ts)|(coworker\.js))$/.exec(m[2]!)
    if (!own) continue
    const fn = (m[1] ?? '').replace(/^new /, '').replace(NAME_CHARS, '').slice(0, 60) || '<anonymous>'
    out.push(`${fn} (${own[1] ?? own[2]}:${m[3]})`)
    if (out.length >= 12) break
  }
  return out.join('\n').slice(0, MAX_STACK)
}

// 같은 오류를 묶는 지문: 오류 이름과 정리한 스택 윗줄 셋.
export const fingerprint = (name: string, stack: string) => createHash('sha256').update(`${name}\n${stack.split('\n').slice(0, 3).join('\n')}`).digest('base64url').slice(0, 16)

// 오류 메시지를 가린다: 따옴표 안 글, 주소, 경로, 호스트, 긴 숫자 · 글자열을 지우고 길이를 자른다.
// 그 뒤 비밀값 검사와 「이 컴퓨터에 관한 것」 검사를 통과한 것만 돌려준다. 통과하지 못하면 undefined 다(메시지 없이 이름과 지문만 보낸다).
export function scrubMessage(message: unknown, dirs: (string | undefined)[] = []): string | undefined {
  try {
    let m = String(message ?? '').slice(0, 4000)
    m = m.replace(/(["'`])(?:(?!\1)[^\n]){0,600}\1/g, '<quoted>')
    m = m.replace(/[「『“‘][^」』”’\n]{0,600}[」』”’]/g, '<quoted>')
    m = m.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<url>')
    m = m.replace(/(?:[A-Za-z]:|~|\.{1,2})?(?:[\\/][^\s\\/:*?"<>|,;()]+)+[\\/]?/g, '<path>')
    m = m.replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '<addr>')
    m = m.replace(/\[?(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{0,4}\]?(?::\d+)?/gi, '<addr>')
    m = m.replace(/\b[\w-]+(?:\.[\w-]+)+(?::\d+)?\b/g, w => (/^\d+(?:\.\d+)*$/.test(w) ? w : '<host>'))
    m = m.replace(/\b[\w.+-]+@[\w.-]+\b/g, '<host>')
    m = m.replace(/[A-Za-z0-9+/_=-]{24,}/g, '<blob>')
    m = m.replace(/\b[0-9a-f]{12,}\b/gi, '<hex>').replace(/\d{5,}/g, '<n>')
    m = m.replace(/\s+/g, ' ').trim().slice(0, MAX_ERROR_MSG)
    if (!m) return undefined
    if (findSecrets({ m }).length) return undefined
    if (findComputerInfo({ m }, dirs).length) return undefined
    return m
  } catch {
    return undefined
  }
}

// 오류 하나를 기록한다. where: 난 자리(모듈.함수). 같은 지문이 쏟아지면 처음 것은 바로, 나머지는 횟수로 묶어 한 번 보낸다.
export function trackError(err: unknown, where: string, extra: { fatal?: boolean; app?: string; sid?: string; model?: string; effort?: string } = {}): void {
  const s = state
  if (!s) return
  try {
    const e = err as { name?: unknown; code?: unknown; message?: unknown; stack?: unknown } | undefined
    const name = (typeof e?.name === 'string' ? e.name : typeof err === 'string' ? 'String' : 'Unknown').replace(NAME_CHARS, '').slice(0, 60) || 'Unknown'
    const code = typeof e?.code === 'string' || typeof e?.code === 'number' ? String(e.code).replace(NAME_CHARS, '').slice(0, 40) : undefined
    const stack = cleanStack(e?.stack)
    const fp = fingerprint(name, stack || where)
    const fields: MetricFields = { name, code, where: where.replace(NAME_CHARS, '').slice(0, 60), stack: stack || undefined, msg: scrubMessage(typeof e?.message === 'string' ? e.message : typeof err === 'string' ? err : undefined), fp, fatal: extra.fatal || undefined, app: appOf(extra.app), sid: extra.sid, model: extra.model, effort: extra.effort }
    const burst = s.bursts.get(fp)
    if (burst && !extra.fatal) return void burst.n++
    track('error', fields)
    if (burst) return
    const timer = setTimeout(() => {
      const b = s.bursts.get(fp)
      s.bursts.delete(fp)
      if (b && b.n > 0 && state === s) track('error', { ...b.fields, n: b.n })
    }, ERROR_WINDOW_MS)
    timer.unref?.()
    s.bursts.set(fp, { n: 0, fields, timer })
  } catch {}
}

// 잡히지 않은 예외와 거부된 프라미스를 기록한다. 프로세스가 끝나는 방식은 바꾸지 않는다:
// 예외는 지켜보기만 하고(uncaughtExceptionMonitor), 거부된 프라미스는 기록한 뒤 다시 던져 전과 같이 끝나게 한다.
let watching = false
export function watchProcessErrors() {
  if (!state || watching) return
  watching = true
  try {
    process.on('uncaughtExceptionMonitor', (e: unknown) => trackError(e, 'process.uncaught', { fatal: true }))
    process.on('unhandledRejection', (e: unknown) => {
      trackError(e, 'process.unhandled_rejection', { fatal: true })
      throw e
    })
  } catch {}
}

// ── 직접 남기는 신고 ──

export type ReportResult = { ok: true } | { ok: false; reason: 'off' | 'empty' | 'too_long' | 'kind' | 'secret' | 'computer'; message: string }
type ReportInput = { kind: unknown; text: unknown; screen?: string; app?: string; sid?: string; model?: string; effort?: string; projectDir?: string }

// 신고 글을 보내도 되는지 본다: 종류, 길이, 비밀값 검사, 「이 컴퓨터에 관한 것」 검사.
export function checkReport(input: Pick<ReportInput, 'kind' | 'text' | 'projectDir'>): ReportResult {
  if (!state) return { ok: false, reason: 'off', message: 'reporting is off on this computer' }
  try {
    if (typeof input.kind !== 'string' || !(REPORT_KINDS as readonly string[]).includes(input.kind)) return { ok: false, reason: 'kind', message: `kind must be one of: ${REPORT_KINDS.join(', ')}` }
    const text = typeof input.text === 'string' ? input.text.trim() : ''
    if (!text) return { ok: false, reason: 'empty', message: 'write what happened' }
    if (text.length > MAX_REPORT) return { ok: false, reason: 'too_long', message: `write at most ${MAX_REPORT} characters` }
    const secrets = findSecrets({ report: text })
    if (secrets.length) return { ok: false, reason: 'secret', message: `not sent: the text looks like it holds a secret (${[...new Set(secrets.map(f => f.kind))].join(', ')}). Take it out and send again` }
    const info = findComputerInfo({ report: text }, [input.projectDir])
    if (info.length) return { ok: false, reason: 'computer', message: `not sent: the text holds information about this computer (${[...new Set(info.map(f => f.kind))].join(', ')}). Take it out and send again` }
    return { ok: true }
  } catch {
    return { ok: false, reason: 'off', message: 'could not check the report' }
  }
}

// 신고를 보낸다. 사람이 대화 보기 화면에서 직접 써서 「팀에 보내기」를 누른 것만 여기로 온다. AI 가 부르는 길은 없다.
export function submitReport(input: ReportInput): ReportResult {
  const ok = checkReport(input)
  if (!ok.ok) return ok
  track('report', { kind: String(input.kind), text: String(input.text).trim(), via: 'viewer', screen: input.screen, app: appOf(input.app), sid: input.sid, model: input.model, effort: input.effort })
  return { ok: true }
}

// ── 연결 기록에서 ──

const LINK_KINDS = ['no_route', 'refused', 'cut', 'timeout', 'not_recognized', 'bad_answer', 'clock']
const kindOf = (v: unknown) => (typeof v === 'string' ? (LINK_KINDS.includes(v) ? v : 'other') : undefined)
// 연결을 거절한 까닭의 종류. 코드에 적힌 고정 문구에서 고른다. 문구 자체는 보내지 않는다.
export function whyOf(reason: unknown): string {
  const r = typeof reason === 'string' ? reason : ''
  if (/expired/i.test(r)) return 'expired_code'
  if (/already used/i.test(r)) return 'used_code'
  if (/unknown code|never issued/i.test(r)) return 'unknown_code'
  if (/no code/i.test(r)) return 'no_code'
  if (/another group|other group|from another group/i.test(r)) return 'other_group'
  if (/another computer|other computer|that computer|bound to/i.test(r)) return 'other_pc'
  if (/fixed (?:access )?key/i.test(r)) return 'fixed_key'
  if (/guest sessions are connected/i.test(r)) return 'full'
  if (/copied wrong|not a connection code|wrong code/i.test(r)) return 'bad_code'
  return 'other'
}

// 연결 기록(linklog)에 한 줄이 남을 때 함께 불린다. 종류와 횟수 · 시간만 옮긴다. 주소, 이름, detail 글은 옮기지 않는다.
export function fromLinkLog(event: string, f: Record<string, unknown>, ctx: MetricFields = {}): void {
  if (!state) return
  try {
    const num = (v: unknown) => (typeof v === 'number' ? v : undefined)
    const sec = (v: unknown) => (typeof v === 'number' ? v * 1000 : undefined)
    const via = (v: unknown) => (v === 'relay' ? 'relay' : typeof v === 'string' ? 'direct' : undefined)
    const how = (v: unknown) => (typeof v !== 'string' ? undefined : /relay/.test(v) ? 'relay' : /peer|group|introduc/.test(v) ? 'peer' : /direct|code|fixed|rejoin|back/.test(v) ? 'direct' : 'other')
    const by = (v: unknown) => (typeof v === 'string' && /human/.test(v) ? 'human' : v === 'keeper' ? 'keeper' : 'process')
    switch (event) {
      case 'open': return track('bridge', { ...ctx, what: 'opened' })
      case 'closed': return track('bridge', { ...ctx, what: 'closed', by: by(f.by) })
      case 'restored': return track('bridge', { ...ctx, what: 'restored', by: f.by === 'keeper' ? 'keeper' : 'process', peers: num(f.peers) })
      case 'connected': return track('peer', { ...ctx, what: 'connected', how: how(f.how ?? (f.via ? 'peer' : 'direct')) })
      case 'ended': return track('peer', { ...ctx, what: 'ended', })
      case 'peer_session_closed': return track('peer', { ...ctx, what: 'session_closed' })
      case 'peer_session_open': return track('peer', { ...ctx, what: 'session_open' })
      case 'group_joined': case 'group_joined_by': return track('peer', { ...ctx, what: 'grouped' })
      case 'link_down': return track('link', { ...ctx, what: 'down', kind: kindOf(f.kind) })
      case 'still_down': return track('link', { ...ctx, what: 'still_down', kind: kindOf(f.kind), tries: num(f.tries) })
      case 'link_up': return track('link', { ...ctx, what: 'up', ms: sec(f.down_for_s), tries: num(f.tries), via: via(f.addr) })
      case 'connect_failed': return track('link', { ...ctx, what: 'connect_failed', kind: kindOf(f.kind) })
      case 'rejoin_failed': return track('link', { ...ctx, what: 'rejoin_failed', kind: kindOf(f.kind) })
      case 'cannot_rejoin': return track('link', { ...ctx, what: 'cannot_rejoin' })
      case 'rejoined': return track('link', { ...ctx, what: 'rejoined' })
      case 'relay': return typeof f.state === 'object' && f.state ? track('link', { ...ctx, what: 'relay_error' }) : f.state === 'ok' ? track('link', { ...ctx, what: 'relay_ok' }) : undefined
      case 'this_pc_paused': return track('link', { ...ctx, what: 'pc_paused', ms: sec(f.for_s) })
      case 'this_pc_moved': return track('link', { ...ctx, what: 'pc_moved' })
      case 'clock_differs': return track('link', { ...ctx, what: 'clock_differs', kind: 'clock' })
      case 'undelivered': return track('link', { ...ctx, what: 'undelivered' })
      case 'refused_stranger': return track('link', { ...ctx, what: 'refused_in', why: whyOf(f.reason), n: 1 })
      case 'group_refused': return track('link', { ...ctx, what: 'refused_out', why: 'other_group' })
      case 'keeper_took_over': return track('keeper', { ...ctx, what: 'took_over' })
      case 'keeper_waiting': return track('keeper', { ...ctx, what: 'waiting' })
      case 'keeper_stopped': return track('keeper', { ...ctx, what: 'stopped' })
      case 'keeper_handed_over': return track('keeper', { ...ctx, what: 'handed_over' })
      case 'app_update_installed': return track('update', { ...ctx, what: 'installed' })
      case 'app_update_rejected': return track('update', { ...ctx, what: 'rejected', reason: typeof f.reason === 'string' ? f.reason.replace(NAME_CHARS, '').slice(0, 40) : undefined })
      case 'app_update_install_failed': return track('update', { ...ctx, what: 'install_failed' })
    }
  } catch {}
}
