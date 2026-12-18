import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import nacl from 'tweetnacl'
import { writeOver } from './savefile'

export type KeyPair = { publicKey: Uint8Array; secretKey: Uint8Array }

// 보낸 쪽 공개키, 일회용 nonce, 암호문. 셋 다 base64.
export type Sealed = { from: string; nonce: string; box: string }

export const newKeyPair = (): KeyPair => nacl.box.keyPair()

export const toB64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
export const fromB64 = (text: string) => new Uint8Array(Buffer.from(text, 'base64'))

export const randomToken = () => Buffer.from(nacl.randomBytes(16)).toString('base64url')

// 봉인할 때 보낸 시각(t)을 안에 넣는다. 받는 쪽은 이것과 nonce 로 같은 봉투가 다시 오는 것을 막는다.
export function seal(payload: unknown, to: Uint8Array, me: KeyPair): Sealed {
  const nonce = nacl.randomBytes(nacl.box.nonceLength)
  const stamped = payload && typeof payload === 'object' && !Array.isArray(payload) ? { ...payload, t: Date.now() } : payload
  const message = new TextEncoder().encode(JSON.stringify(stamped))
  return {
    from: toB64(me.publicKey),
    nonce: toB64(nonce),
    box: toB64(nacl.box(message, nonce, to, me.secretKey)),
  }
}

// 열리지 않으면(키가 다르거나 내용이 바뀌었으면) null.
export function open(sealed: unknown, me: KeyPair): unknown | null {
  if (!isSealed(sealed)) return null
  try {
    const from = fromB64(sealed.from)
    const nonce = fromB64(sealed.nonce)
    if (from.length !== nacl.box.publicKeyLength || nonce.length !== nacl.box.nonceLength) return null
    // base64 는 같은 바이트를 여러 글자로 적을 수 있다(뒤에 = 나 글자를 덧붙이기, 공백). 글자가 다르면 nonce 기억(ReplayGuard)을
    // 지나 같은 봉투를 다시 받게 된다(Gemini 가 재현, 2026-12-18). 모든 판의 seal 이 쓰는 표준 꼴만 받는다.
    if (toB64(from) !== sealed.from || toB64(nonce) !== sealed.nonce) return null
    const opened = nacl.box.open(fromB64(sealed.box), nonce, from, me.secretKey)
    return opened ? JSON.parse(new TextDecoder().decode(opened)) : null
  } catch {
    return null
  }
}

export function isSealed(value: unknown): value is Sealed {
  const v = value as Sealed
  return !!v && typeof v.from === 'string' && typeof v.nonce === 'string' && typeof v.box === 'string'
}

// 다시 보낸 봉투 막기. 같은 네트워크에서 엿보던 사람이나 중계 서버가 예전 봉투를 그대로 다시 보내면,
// 열리기는 하지만 이미 받은 것이므로 거절한다(예: 예전의 「연결 끊음」을 다시 보내 연결을 끊는 것).
// 받은 nonce 를 기억하고, MAX_AGE 보다 오래됐거나 너무 앞선 시각(t)의 봉투는 받지 않는다.
// t 가 없는 봉투는 예전 판(0.5.0 이전)이 보낸 것이다. 시각으로는 거르지 않고 nonce 로만 거른다.
//
// 기억은 일지 파일(path)에도 남긴다(2026-12-18). 메모리에만 두면 세션이 다시 켜지거나 지킴이가 다리를 넘겨받은 뒤
// 2시간 안에 예전 봉투를 다시 보내면 받아들였다: 예전 bye 로 연결이 끊기고, 예전 hello 로 가짜 「다시 연결됨」과 주소 바뀜이 생겼다.
// 받아들이기로 한 봉투는 처리하기 전에 일지에 한 줄 붙인다. 새 프로세스(다시 켠 세션, 지킴이)는 이 일지를 읽고 시작한다.
// 한 줄은 「이 nonce 를 언제까지 기억하는지(ms)」와 nonce 다. 그때가 지나면 시각 검사가 어차피 거절하므로 기억할 까닭이 없다.
// 그래서 버리는 것은 그 시각이 지난 줄뿐이다(사람의 대화·연결과는 관계없다).
export const REPLAY_MAX_AGE_MS = 2 * 60 * 60_000
// 일지에 둘 수 있는 nonce 의 수. 넘치면 가장 많이 쌓인 보낸 쪽의 가장 먼저 잊어도 되는 것부터 버리고,
// 그 보낸 쪽의 floor 에 버린 것 가운데 가장 늦은 기한을 남긴다. 그 보낸 쪽이 보낸 봉투 가운데 시각(t)으로 보아 floor 안에 드는 것은 다시 온 것으로 본다.
// 보낸 쪽마다 따로 두는 까닭: 한 상대(예: 게스트)가 앞선 시각을 찍은 봉투를 쏟아 넣어도 다른 상대의 봉투는 막히지 않게 한다.
// 2시간에 6만여 봉투는 보통 쓰임으로는 닿지 않는다. 한 줄이 60바이트 남짓이라 일지는 4MB 를 넘지 않는다.
export const REPLAY_CAP = 65_536
// 일지를 다시 쓰는(압축) 때: 마지막으로 다시 쓴 때보다 줄이 두 배가 되고, 이만큼 넘었을 때.
const REPLAY_COMPACT_LINES = 4096

// t: 보낸 쪽 시계로 찍힌 보낸 시각(없으면 예전 판).
type Remembered = { until: number; from: string; nonce: string; t?: number }
export type Fresh = 'ok' | 'again' | 'stale'

// 기억의 열쇠는 보낸 쪽과 nonce 를 함께 쓴다. 한 보낸 쪽이 다른 보낸 쪽의 nonce 자리를 차지하지 못한다.
const keyOf = (s: Sealed) => `${s.from} ${s.nonce}`
// 일지 한 줄에 들어가는 글자. 공백·줄바꿈이 있으면 한 줄을 둘로 만들 수 있다(open 이 표준 base64 만 받지만 guard 만 쓰는 곳도 막는다).
const plain = (s: string) => s.length > 0 && !/\s/.test(s)

export class ReplayGuard {
  private nonces = new Map<string, Remembered>()
  // 보낸 쪽 → floor. 보낸 쪽 시계의 시각(t)이다. 그 보낸 쪽 봉투 가운데 t 가 이보다 늦지 않은 것은 버린 적이 있을 수 있다.
  // 받는 쪽 시계로 잰 기한과 섞지 않는다: 섞으면 시계가 느린 정상 동료의 새 봉투가 걸린다(Gemini 지적, 2026-12-18).
  private floors = new Map<string, number>()
  private lastSweep = 0
  private lines = 0
  // 마지막으로 다시 쓴 때의 줄 수.
  private base = 0

  // clock 은 시험에서 이 PC의 시계가 틀린 것을 흉내 낼 때 쓴다. path 는 일지 파일이다(없으면 메모리에만 둔다).
  constructor(
    private readonly maxAgeMs = REPLAY_MAX_AGE_MS,
    private readonly clock: () => number = Date.now,
    private readonly path?: string,
    private readonly cap = REPLAY_CAP,
  ) {
    if (path) this.load(path)
  }

  // 판정만 한다. 아무것도 기억하지 않는다. 보낸 쪽이 누구인지 확인한 뒤에 commit 한다.
  // 그래야 코드 없는 낯선 이가 보낸 봉투로 일지가 차거나 floor 가 올라가지 않는다.
  peek(sealed: Sealed, opened: unknown, now = this.clock()): Fresh {
    if (!plain(sealed.from) || !plain(sealed.nonce)) return 'again'
    const t = stampOf(opened)
    if (t === 'bad') return 'stale'
    if (t !== undefined && Math.abs(now - t) > this.maxAgeMs) return 'stale'
    if (now - this.lastSweep > 60_000) {
      for (const [k, r] of this.nonces) if (r.until <= now) this.nonces.delete(k)
      this.lastSweep = now
    }
    if (this.nonces.has(keyOf(sealed))) return 'again'
    // 넘쳐서 버린 nonce 는 floor 로 거른다. 버린 봉투의 t 는 모두 그 보낸 쪽의 floor 이하다.
    const floor = this.floors.get(sealed.from)
    if (t !== undefined && floor !== undefined && t <= floor) return 'again'
    return 'ok'
  }

  // peek 가 'ok' 라고 한 봉투를 받아들인다. 처리하기 전에 부른다.
  commit(sealed: Sealed, opened: unknown, now = this.clock()) {
    if (!plain(sealed.from) || !plain(sealed.nonce)) return
    const t = stampOf(opened)
    // t 가 없는 예전 판의 봉투는 받은 때부터 두 배 동안 기억한다(전과 같다).
    const until = typeof t === 'number' ? Math.max(t, now) + this.maxAgeMs : now + this.maxAgeMs * 2
    const entry: Remembered = { until, from: sealed.from, nonce: sealed.nonce, ...(typeof t === 'number' ? { t } : {}) }
    this.nonces.set(keyOf(sealed), entry)
    this.remember(entry, now)
  }

  // 보낸 쪽이 이미 확인된 곳(이쪽이 보낸 요청의 답)에서 쓴다.
  check(sealed: Sealed, opened: unknown, now = this.clock()): Fresh {
    const fresh = this.peek(sealed, opened, now)
    if (fresh === 'ok') this.commit(sealed, opened, now)
    return fresh
  }

  private load(path: string) {
    let text = ''
    try {
      text = readFileSync(path, 'utf8')
    } catch {
      return
    }
    const now = this.clock()
    for (const line of text.split('\n')) {
      if (!line) continue
      this.lines++
      const [a, b, c, d] = line.split(' ')
      if (a === '#floor') {
        const f = Number(c)
        if (b && Number.isFinite(f) && f >= now - this.maxAgeMs) this.floors.set(b, Math.max(f, this.floors.get(b) ?? -Infinity))
        continue
      }
      const until = Number(a)
      if (!b || !c || !Number.isFinite(until) || until <= now) continue
      const t = d !== undefined && d !== '-' && Number.isFinite(Number(d)) ? Number(d) : undefined
      const key = `${c} ${b}`
      const had = this.nonces.get(key)
      if (!had || had.until < until) this.nonces.set(key, { until, from: c, nonce: b, ...(t !== undefined ? { t } : {}) })
    }
    this.lastSweep = now
    // 기한이 지난 줄이 많으면 읽은 김에 다시 쓴다.
    if (this.lines >= REPLAY_COMPACT_LINES && this.lines >= this.nonces.size * 2) this.rewrite(now)
    else this.base = this.lines
  }

  // 처리하기 전에 일지에 붙인다. 프로세스가 곧 죽어도 운영체제가 쥔 내용은 파일에 남는다.
  // 쓰지 못하면(디스크 가득 등) 받아들이기는 그대로 한다. 연결을 막는 것보다 그 편이 낫다. 메모리에는 남는다.
  private remember(r: Remembered, now: number) {
    if (this.nonces.size > this.cap) {
      this.shrink(now)
      // 다시 쓰기가 이 nonce 까지 담았으면 끝이다. 못 썼으면(Windows 에서 다른 프로세스가 읽는 순간) 붙이기로 남긴다.
      if (!this.path || this.rewrite(now)) return
      for (const [from, f] of this.floors) this.append(`#floor ${from} ${f}\n`)
      if (this.nonces.get(`${r.from} ${r.nonce}`) === r) this.append(lineOf(r))
      return
    }
    if (!this.path) return
    if (this.lines >= REPLAY_COMPACT_LINES && this.lines >= this.base * 2 && this.rewrite(now)) return
    this.append(lineOf(r))
  }

  private append(line: string) {
    if (!this.path) return
    try {
      if (!this.lines) mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 })
      appendFileSync(this.path, line, { mode: 0o600 })
      this.lines++
    } catch {}
  }

  // 넘치면 많이 쌓인 보낸 쪽부터, 모든 보낸 쪽이 같은 한도(limit) 아래로 오도록 깎는다(물 채우기). 한 번만 훑는다.
  // 깎을 때는 보낸 시각(t)이 이른 것부터 버리고 그 보낸 쪽의 floor 를 올린다. 적게 쌓인 보낸 쪽은 건드리지 않는다.
  private shrink(now: number) {
    for (const [k, r] of this.nonces) if (r.until <= now) this.nonces.delete(k)
    const target = Math.floor(this.cap * 0.9)
    if (this.nonces.size <= target) return
    const bySender = new Map<string, [string, Remembered][]>()
    for (const e of this.nonces) {
      const list = bySender.get(e[1].from)
      if (list) list.push(e)
      else bySender.set(e[1].from, [e])
    }
    const groups = [...bySender.values()].sort((x, y) => y.length - x.length)
    // 가장 큰 i+1 개를 limit 으로 깎고 나머지는 그대로 둘 때 target 안에 드는 가장 큰 limit 을 찾는다.
    let rest = this.nonces.size
    let limit = 0
    for (let i = 0; i < groups.length; i++) {
      rest -= groups[i]!.length
      const next = groups[i + 1]?.length ?? 0
      if ((i + 1) * next + rest <= target) {
        limit = Math.max(0, Math.floor((target - rest) / (i + 1)))
        break
      }
    }
    for (const list of groups) {
      if (list.length <= limit) break
      let drop = list.length - limit
      const stamped = list.filter(([, r]) => r.t !== undefined).sort((x, y) => x[1].t! - y[1].t!)
      if (stamped.length) {
        // 보낸 시각이 가장 이른 것부터, cutoff 와 같은 시각인 것까지 함께 버린다. floor 이하의 t 는 모두 다시 온 것으로 본다.
        const cutoff = stamped[Math.min(drop, stamped.length) - 1]![1].t!
        const from = stamped[0]![1].from
        for (const [k, r] of stamped) {
          if (r.t! > cutoff) break
          this.nonces.delete(k)
          drop--
        }
        this.floors.set(from, Math.max(this.floors.get(from) ?? -Infinity, cutoff))
      }
      if (drop > 0) {
        // 보낸 시각이 없는 예전 판(0.5.0 이전)의 봉투는 floor 로 막을 수 없다. 기한이 이른 것부터 그냥 버린다.
        const old = list.filter(([, r]) => r.t === undefined).sort((x, y) => x[1].until - y[1].until)
        for (const [k] of old.slice(0, drop)) this.nonces.delete(k)
      }
    }
  }

  // 기한이 지난 줄을 빼고 다시 쓴다. 통째로 바꿔 쓰므로 읽는 쪽은 옛 것이든 새 것이든 온전한 파일을 본다. 썼으면 true.
  // floor 이하의 t 는 지금 시각으로 보아 maxAge 보다 오래되면 어차피 stale 이다. 그때 floor 를 버린다.
  private rewrite(now: number): boolean {
    if (!this.path) return false
    for (const [k, r] of this.nonces) if (r.until <= now) this.nonces.delete(k)
    for (const [from, f] of this.floors) if (f < now - this.maxAgeMs) this.floors.delete(from)
    const rows = [...[...this.floors].map(([from, f]) => `#floor ${from} ${f}\n`), ...[...this.nonces.values()].map(lineOf)]
    // 못 썼으면 줄 수는 그대로 두고 다음에 다시 해 본다.
    if (!writeOver(this.path, rows.join(''), { waitMs: 50 })) {
      this.base = this.lines
      return false
    }
    this.lines = this.base = rows.length
    return true
  }
}

// 일지 한 줄: 기한, nonce, 보낸 쪽, 보낸 시각(없으면 -).
const lineOf = (r: Remembered) => `${r.until} ${r.nonce} ${r.from} ${r.t ?? '-'}\n`

// 봉투 안의 보낸 시각. 없으면 undefined(예전 판), 있는데 유한한 수가 아니면 'bad'(정상 판은 늘 수를 넣는다).
function stampOf(opened: unknown): number | undefined | 'bad' {
  if (!opened || typeof opened !== 'object' || !('t' in opened)) return undefined
  const t = (opened as { t?: unknown }).t
  return typeof t === 'number' && Number.isFinite(t) ? t : 'bad'
}
