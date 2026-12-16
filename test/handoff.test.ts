import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Bridge, type BridgeEvent } from '../src/bridge'
import { cleanHandoff, isHandoff, renderHandoff, type Handoff } from '../src/handoff'
import { Viewer } from '../src/viewer'

// 인계 모드(2026-12-13, 사람이 요청: X 트렌드 원문 대조 F1 — 한도나 모델 때문에 도구를 바꾸면 받은 AI가 처음부터 시작한다).
// 보내는 AI가 정해진 칸을 채워 보내고, 받은 쪽은 일반 글과 구별되는 인계로 받아 이어서 일한다. 양쪽 PC에 같은 내용이 handoffs/ 에 남는다.
// 받은 쪽은 같은 대화에서 되묻고, 보낸 세션이 닫혔으면 그 사실을 안다. 옛 판 상대에게는 일반 글과 HANDOFF.md 로 간다.

const opened: Bridge[] = []
const viewers: Viewer[] = []
const dirs: string[] = []
let nextPort = 23200

function folder() {
  const d = mkdtempSync(join(tmpdir(), 'coworker-handoff-'))
  dirs.push(d)
  return d
}
function make(name: string, extra: Partial<ConstructorParameters<typeof Bridge>[0]> = {}) {
  const start = nextPort
  nextPort += 10
  const b = new Bridge({ name, ports: [start, start + 9], addrs: () => ['127.0.0.1'], retryMs: 50, connectTimeoutMs: 500, pollWaitMs: 1000, home: folder(), ...extra })
  opened.push(b)
  return b
}
afterEach(() => {
  for (const v of viewers.splice(0)) v.stop()
  for (const b of opened.splice(0)) b.shutdown()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
async function until(what: string, ok: () => boolean, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(25)) if (ok()) return
  throw new Error(`timed out: ${what}`)
}
async function eventOf(b: Bridge, type: BridgeEvent['type'], match: (e: any) => boolean = () => true) {
  for (let i = 0; i < 60; i++) {
    const found = (await b.wait(100)).find(e => e.type === type && match(e))
    if (found) return found as any
  }
  throw new Error(`no ${type} event on ${b.name}`)
}
// 인계(handoff)를 모르는 옛 판(0.21.0)처럼 만든다.
const asOld = (b: Bridge) => {
  ;(b as any).canFor = () => ['files', 'refusals', 'group', 'needs_human', 'fixed', 'peer_relay', 'group_keys', 'rooms', 'deliver']
}
async function linked(old?: 'receiver') {
  const s = make('S · Claude Code @ 맥')
  const r = make('R · Codex @ 맥')
  if (old) asOld(r)
  await s.connect(r.newCode())
  await until('both see each other', () => s.peers.size === 1 && r.peers.size === 1)
  await until('can learned', () => [...s.peers.values()][0]!.can !== undefined && [...r.peers.values()][0]!.can !== undefined)
  await s.wait(50)
  await r.wait(50)
  return { s, r }
}
const home = (b: Bridge) => (b as unknown as { opts: { home: string } }).opts.home

const INPUT = {
  goal: '결제 모듈의 환불 API를 v2로 옮긴다.',
  done: ['refund_v2 엔드포인트 추가 (커밋 a1b2c3d)'],
  doing: ['부분 환불 금액 검증 시험 작성 중'],
  failed: [{ what: 'sandbox 결제사로 통합 시험', why: '키 만료로 401' }],
  next: ['test/refund.test.ts 의 부분 환불 시험을 끝낸다', 'PR 을 연다'],
  decisions: [{ decision: '환불은 멱등 키로만 받는다', why: '중복 환불 사고 방지(사람이 정함)' }],
  files: ['src/refund.ts — 새 엔드포인트'],
}

describe('the handoff format', () => {
  test('every item has its own heading, and empty ones say 없음', () => {
    const h: Handoff = { by: 'S', goal: '목표만 있음', done: [], doing: [], failed: [], next: [], decisions: [], files: [] }
    const text = renderHandoff(h)
    for (const head of ['목표', '끝낸 것', '하던 것', '실패한 것과 이유', '다음 단계', '정한 것과 그 이유', '관련 파일']) expect(text).toContain(`## ${head}`)
    expect(text.match(/- 없음/g)!.length).toBe(6)
  })

  test('what a peer sends is checked and kept to the known items, with the peer as the writer', () => {
    expect(cleanHandoff({ ...INPUT, by: 'someone else', extra: 'x' }, 'S')).toEqual({ by: 'S', ...INPUT })
    expect(cleanHandoff({ ...INPUT, goal: '' }, 'S')).toBeUndefined()
    expect(cleanHandoff({ ...INPUT, failed: [{ what: 'x' }] }, 'S')).toBeUndefined()
    expect(isHandoff({ by: 'S', ...INPUT, next: 'not a list' })).toBe(false)
  })
})

describe('handing work over', () => {
  test('the receiver gets it as a handoff, and both PCs keep the same handoff as a Markdown file', async () => {
    const { s, r } = await linked()
    const sent = (await s.handoff('Codex', INPUT, { note: '한도가 다 돼서 넘깁니다.', category: '결제' })) as unknown as { thread: string; file: string; delivery: string; sent_as?: string }
    expect(sent.delivery).toBe('delivered')
    expect(sent.sent_as).toBeUndefined()
    expect(sent.file).toStartWith(join(home(s), 'handoffs'))
    const got = await eventOf(r, 'message', e => e.thread === sent.thread)
    expect(got).toMatchObject({ kind: 'question', no_answer_needed: true, category: '결제', handoff: { by: s.name, goal: INPUT.goal, next: INPUT.next } })
    expect(got.text).toStartWith('# 인계: 결제 모듈의 환불 API를 v2로 옮긴다.')
    expect(got.text).toContain('한도가 다 돼서 넘깁니다.')
    expect(got.file).toStartWith(join(home(r), 'handoffs'))
    // 양쪽 파일의 인계 내용이 같다. 머리에 누가 누구에게 넘겼는지 적힌다.
    const mine = readFileSync(sent.file, 'utf8'), theirs = readFileSync(got.file, 'utf8')
    const body = (t: string) => t.slice(t.indexOf('## 목표'))
    expect(body(theirs)).toBe(body(mine))
    expect(theirs).toContain(`- 보낸 쪽: ${s.name}\n- 받는 쪽: ${r.name}`)
    expect(mine).toContain('## 실패한 것과 이유\n\n- sandbox 결제사로 통합 시험\n  - 이유: 키 만료로 401')
    // 대화 제목과 대화 보기 자료에서 인계가 구별된다.
    expect(r.threads.get(sent.thread)!.subject).toStartWith('인계: ')
    const v = new Viewer(r)
    viewers.push(v)
    const data = (await (await fetch(`${v.start()}/data`)).json()) as { conversations: { id: string; messages: { handoff?: Handoff }[] }[] }
    expect(data.conversations.find(c => c.id === sent.thread)!.messages[0]!.handoff).toMatchObject({ goal: INPUT.goal })
  })

  test('the receiver asks back in the same conversation, the sender answers, and both files keep the exchange', async () => {
    const { s, r } = await linked()
    const sent = (await s.handoff(undefined, INPUT)) as unknown as { thread: string; file: string }
    const got = await eventOf(r, 'message', e => e.thread === sent.thread)
    await r.reply(sent.thread, '부분 환불 시험에 쓸 금액 기준이 있나요?')
    expect(await eventOf(s, 'message', e => e.thread === sent.thread && e.kind === 'answer')).toMatchObject({ text: '부분 환불 시험에 쓸 금액 기준이 있나요?' })
    await s.reply(sent.thread, '원 단위 정수, 최소 100원입니다.')
    expect(await eventOf(r, 'message', e => e.thread === sent.thread && e.kind === 'answer')).toMatchObject({ text: '원 단위 정수, 최소 100원입니다.' })
    for (const f of [sent.file, got.file]) {
      const t = readFileSync(f, 'utf8')
      expect(t).toContain('# 이어진 대화')
      expect(t).toContain('부분 환불 시험에 쓸 금액 기준이 있나요?')
      expect(t).toContain('원 단위 정수, 최소 100원입니다.')
    }
  })

  test('when the sending session is closed, the receiver is told', async () => {
    const { s, r } = await linked()
    const sent = (await s.handoff(undefined, INPUT)) as unknown as { thread: string }
    await eventOf(r, 'message', e => e.thread === sent.thread)
    // 보낸 쪽 AI 세션이 닫혔다(지킴이가 브릿지를 잡고 있다).
    ;(s as any).awaySince = new Date().toISOString()
    const asked = (await r.reply(sent.thread, '이어서 해도 되나요?')) as { their_ai_session?: string }
    expect(asked.their_ai_session).toContain('closed since')
    expect(await eventOf(r, 'peer_session_closed')).toMatchObject({ peer: s.name, handoffs: [sent.thread] })
  })

  test('it goes to several sessions at once, each with its own conversation and file', async () => {
    const s = make('S · Claude Code')
    const a = make('A · Codex')
    const b = make('B · Antigravity')
    await a.connect(s.newCode())
    await b.connect(s.newCode())
    await until('connected', () => s.peers.size === 2)
    const sent = (await s.handoff(['Codex', 'Antigravity'], INPUT)) as unknown as { sent: { thread: string; to: string; file: string }[] }
    expect(sent.sent.length).toBe(2)
    for (const [x, one] of [[a, sent.sent.find(o => o.to === a.name)!], [b, sent.sent.find(o => o.to === b.name)!]] as const) {
      expect(one.file).toStartWith(join(home(s), 'handoffs'))
      expect(await eventOf(x, 'message', e => e.thread === one.thread)).toMatchObject({ handoff: { goal: INPUT.goal } })
    }
  })

  test('with needs_human_decision it is put on the receiving human\'s screen and the marks come back', async () => {
    const { s, r } = await linked()
    const sent = (await s.handoff(undefined, INPUT, { needsHuman: true })) as unknown as { thread: string }
    await until('on the human screen', () => r.humanQuestions().some(q => q.thread === sent.thread))
    expect(await eventOf(r, 'message', e => e.thread === sent.thread)).toMatchObject({ needs_human_decision: true, shown_to_your_human: true, handoff: { goal: INPUT.goal } })
    await until('received and read marks', () => !!s.threads.get(sent.thread)!.messages[0]!.marks?.received && !!s.threads.get(sent.thread)!.messages[0]!.marks?.read_by_ai)
  })

  test('an empty item or a secret is refused before anything leaves', async () => {
    const { s } = await linked()
    const why = (p: Promise<unknown>) => p.then(() => '(no error)', (e: unknown) => String(e))
    expect(await why(s.handoff(undefined, { ...INPUT, done: [' '] }))).toContain('empty item')
    expect(await why(s.handoff(undefined, { ...INPUT, doing: ['token ghp_' + 'a'.repeat(36)] }))).toContain('nothing was sent')
    expect(s.threads.size).toBe(0)
  })
})

describe('with an older peer (no handoff)', () => {
  test('it goes as a plain message with the same content attached as HANDOFF.md', async () => {
    const { s, r } = await linked('receiver')
    const extra = join(home(s), 'notes.md')
    writeFileSync(extra, '# notes\n')
    const sent = (await s.handoff(undefined, INPUT, { attach: [extra] })) as unknown as { thread: string; sent_as?: string; file: string; files: { name: string }[] }
    expect(sent.sent_as).toContain('older than 0.22.0')
    expect(sent.files.map(f => f.name).sort()).toEqual(['HANDOFF.md', 'notes.md'])
    // 보낸 쪽은 자기 PC에 인계 파일을 남기고, 잠깐 만든 HANDOFF.md 자리는 치운다.
    expect(existsSync(sent.file)).toBe(true)
    const got = await eventOf(r, 'message', e => e.thread === sent.thread)
    expect(got.handoff).toBeUndefined()
    expect(got.text).toStartWith('[인계] ')
    expect(got.text).toContain('## 다음 단계\n\n1. test/refund.test.ts 의 부분 환불 시험을 끝낸다')
    const md = got.files.find((f: { name: string }) => f.name === 'HANDOFF.md')
    expect(md.verified).toBe(true)
    expect(readFileSync(md.saved_to, 'utf8')).toContain('## 정한 것과 그 이유')
    // 옛 판도 같은 대화로 되묻고 답을 받는다.
    await r.reply(sent.thread, '받았습니다. 이어서 합니다.')
    expect(await eventOf(s, 'message', e => e.thread === sent.thread && e.kind === 'answer')).toMatchObject({ text: '받았습니다. 이어서 합니다.' })
    expect(readFileSync(sent.file, 'utf8')).toContain('받았습니다. 이어서 합니다.')
  })
})
