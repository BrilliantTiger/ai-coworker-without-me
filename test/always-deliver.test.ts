import { afterEach, describe, expect, test } from 'bun:test'
import { Bridge, onlyDefersToHuman, DECLINED_KO, type BridgeEvent } from '../src/bridge'
import { Viewer } from '../src/viewer'

// 사람이 「무시해」라고 해도 상대의 글이 사람에게 닿게 한다(2026-12-11, 사람이 정함:
// 「사람이 무시하라해도 무시하지 말고 무조건 전달 할 수 있도록 업데이트 해」).
// 받는 AI가 inbox 를 부르지 않아도 사람 화면에 뜨는지, 글마다 받음 · AI가 읽음 · 사람이 봄이 돌아오는지,
// 읽고 답하지 않으면 보낸 쪽이 아는지, 「답 안 함」이 상대에게 가는지, 옛 판 상대와도 오가는지 본다.

const opened: Bridge[] = []
const viewers: Viewer[] = []
let nextPort = 22600

function make(name: string, extra: Partial<ConstructorParameters<typeof Bridge>[0]> = {}) {
  const start = nextPort
  nextPort += 10
  const b = new Bridge({ name, ports: [start, start + 9], addrs: () => ['127.0.0.1'], retryMs: 50, connectTimeoutMs: 500, ...extra })
  opened.push(b)
  return b
}
function viewerOf(b: Bridge) {
  const v = new Viewer(b)
  viewers.push(v)
  return v.start()
}
afterEach(() => {
  for (const v of viewers.splice(0)) v.stop()
  for (const b of opened.splice(0)) b.shutdown()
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
const post = (url: string, path: string, body: unknown) =>
  fetch(`${url}/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-coworker-viewer': '1' }, body: JSON.stringify(body) })
// 옛 판(0.20.0)처럼 deliver 를 모르는 브릿지로 만든다.
const asOld = (b: Bridge) => {
  ;(b as any).canFor = () => ['files', 'refusals', 'group', 'needs_human', 'fixed', 'peer_relay', 'group_keys', 'rooms']
  // 옛 판은 표시를 보내지 않는다.
  ;(b as any).tellMark = () => {}
}

// S(보내는 쪽)와 R(받는 쪽)이 이어진다. 둘 다 연결 소식을 비운다.
async function linked(extra: Partial<ConstructorParameters<typeof Bridge>[0]> = {}, old?: 'receiver' | 'sender') {
  const s = make('S · 인수인계 보내는 쪽', extra)
  const r = make('R · 받는 쪽', extra)
  if (old === 'receiver') asOld(r)
  if (old === 'sender') asOld(s)
  await s.connect(r.newCode())
  await until('both see each other', () => s.peers.size === 1 && r.peers.size === 1)
  await until('can learned', () => [...s.peers.values()][0]!.can !== undefined && [...r.peers.values()][0]!.can !== undefined)
  await s.wait(50)
  await r.wait(50)
  return { s, r }
}
const lastMine = (b: Bridge, thread: string) => b.threads.get(thread)!.messages.findLast(m => m.from === 'me')!

describe('a message that asks for the human goes to the human, whatever the AI does', () => {
  test('it shows in the question list and the conversation view of the receiver while its AI never called inbox', async () => {
    const { s, r } = await linked()
    const asked = (await s.askMany(undefined, '인수인계서를 받았는지 이상민 선임님이 직접 확인해 주세요.', undefined, 'all', false, '인수인계', undefined, false, true)) as { thread: string }
    const humanAsked: string[] = []
    r.onHumanAsked = q => humanAsked.push(q.thread)
    await until('the receiver put it on the human screen', () => r.humanQuestions().some(q => q.thread === asked.thread))
    const q = r.humanQuestions().find(x => x.thread === asked.thread)!
    // 고정 보기(「확인했습니다 · 동의합니다」)는 없다(2026-12-21). 사람은 답을 쓰거나 고쳐 보낸다.
    expect(q).toMatchObject({ auto: true, options: [] })
    expect(q.question).toContain('인수인계서를 받았는지')
    // 대화 보기 화면이 읽는 자료에도 결정 상자로 뜬다. 받는 쪽 AI는 아직 아무것도 가져가지 않았다.
    const url = viewerOf(r)
    const data = (await (await fetch(`${url}/data`)).json()) as { asking: { thread: string }[]; unread: string[] }
    expect(data.asking.map(x => x.thread)).toContain(asked.thread)
    expect(data.unread).toContain(asked.thread)
    // 보낸 쪽은 상대가 사람에게 묻는 중이라는 것과, 글이 닿았다는 표시를 받는다. AI가 읽었다는 표시는 아직 없다.
    await until('the sender sees the human is asked', () => s.threads.get(asked.thread)!.status === 'peer_checking_with_their_human')
    await until('received mark', () => !!s.threads.get(asked.thread)!.messages[0]!.marks?.received)
    expect(s.threads.get(asked.thread)!.messages[0]!.marks?.read_by_ai).toBeUndefined()
    // 받는 쪽 AI가 나중에 읽으면 사람 화면에 이미 떴다는 것을 안다.
    expect(await eventOf(r, 'message', e => e.thread === asked.thread)).toMatchObject({ needs_human_decision: true, shown_to_your_human: true })
  })

  test('the human decides in the conversation view and the decision goes back to the sender', async () => {
    const { s, r } = await linked()
    const asked = (await s.askMany(undefined, '배포 중단 여부를 사람이 정해 주세요.', undefined, 'all', false, undefined, undefined, false, true)) as { thread: string }
    await until('asked', () => r.humanQuestions().some(q => q.thread === asked.thread))
    const url = viewerOf(r)
    expect((await post(url, 'decide', { thread: asked.thread, text: '오늘 18시에 배포를 멈추고, 내일 10시에 다시 엽니다.' })).status).toBe(200)
    expect(await eventOf(s, 'message', e => e.thread === asked.thread && e.kind === 'answer')).toMatchObject({ human: true, text: '사람이 정했습니다: 오늘 18시에 배포를 멈추고, 내일 10시에 다시 엽니다.' })
    await until('seen mark after deciding', () => !!s.threads.get(asked.thread)!.messages[0]!.marks?.seen_by_human)
  })

  test('a reply can ask for the human too, and the AI answering it does not close it', async () => {
    const { s, r } = await linked()
    const asked = (await s.askMany(undefined, '인수인계 일정 공유드립니다.')) as { thread: string }
    await until('arrived', () => r.threads.has(asked.thread))
    await r.reply(asked.thread, '받았습니다.')
    await until('answer arrived', () => s.threads.get(asked.thread)!.messages.some(m => m.from === 'peer'))
    await s.reply(asked.thread, '첨부한 인수인계서를 사람이 직접 확인해 주세요.', { needsHuman: true })
    await until('asked by reply', () => r.humanQuestions().some(q => q.thread === asked.thread && q.auto))
    // 받는 쪽 AI가 답을 보내도 사람에게 띄운 것은 남는다(세션의 reply 도구는 auto 를 닫지 않는다). 브릿지 쪽도 그대로다.
    await r.reply(asked.thread, '확인 요청을 받았습니다. 선임님 화면에 떴습니다.')
    expect(r.humanQuestions().some(q => q.thread === asked.thread)).toBe(true)
    expect(() => r.reply(asked.thread, 'x', { needsHuman: true, human: true })).toThrow()
  })
})

describe('every message tells the sender how far it got', () => {
  test('received, read by the AI and seen by the human come back by themselves', async () => {
    const { s, r } = await linked()
    const asked = (await s.askMany(undefined, '인수인계 문서 목록을 확인해 주실 수 있나요?')) as { thread: string }
    await until('received', () => !!lastMine(s, asked.thread).marks?.received)
    expect(lastMine(s, asked.thread).marks?.read_by_ai).toBeUndefined()
    // 받는 쪽 AI가 inbox(wait)로 가져간다.
    await eventOf(r, 'message', e => e.thread === asked.thread)
    await until('read_by_ai', () => !!lastMine(s, asked.thread).marks?.read_by_ai)
    // 받는 쪽 사람의 대화 보기 화면에 그 대화가 보인다.
    const url = viewerOf(r)
    expect((await post(url, 'seen', { threads: [asked.thread] })).status).toBe(200)
    await until('seen_by_human', () => !!lastMine(s, asked.thread).marks?.seen_by_human)
    // 보낸 쪽 AI에게 보이는 곳: read_conversation, list_connections, inbox.
    const shown = s.conversation(asked.thread).shown as { messages: Record<string, unknown>[] }
    expect(shown.messages[0]).toMatchObject({ received: expect.any(String), read_by_ai: expect.any(String), seen_by_human: expect.any(String) })
    expect(shown.messages[0]!.told).toBeUndefined()
    const conn = await s.connections()
    expect(conn.peers[0]!.last_sent).toMatchObject({ thread: asked.thread, received: expect.any(String), read_by_ai: expect.any(String), seen_by_human: expect.any(String) })
    expect(s.threadSummaries().find(t => t.id === asked.thread)!.last).toMatchObject({ from: 'me', read_by_ai: expect.any(String) })
    // 같은 표시는 두 번 보내지 않는다.
    expect(r.threads.get(asked.thread)!.messages[0]!.told).toEqual(['received', 'read_by_ai', 'seen_by_human'])
  })

  test('read_conversation by the receiving AI also counts as read', async () => {
    const { s, r } = await linked()
    const asked = (await s.askMany(undefined, '문서 위치를 알려 주실 수 있나요?')) as { thread: string }
    await until('arrived', () => r.threads.has(asked.thread))
    r.readByAi(asked.thread)
    await until('read_by_ai', () => !!lastMine(s, asked.thread).marks?.read_by_ai)
  })
})

describe('the sender learns when the other AI reads and stays silent', () => {
  test('peer_ai_silent comes after the same interval as peer_human_slow, and stops once they answer', async () => {
    const { s, r } = await linked({ nudgeMs: 300, tickMs: 50 })
    const silent: string[] = []
    s.onSilent = e => silent.push(e.thread)
    const asked = (await s.askMany(undefined, '인수인계서 받으셨나요?')) as { thread: string }
    await eventOf(r, 'message', e => e.thread === asked.thread)
    const ev = await eventOf(s, 'peer_ai_silent', e => e.thread === asked.thread)
    expect(ev).toMatchObject({ peer: 'R · 받는 쪽', subject: '인수인계서 받으셨나요?', read_at: expect.any(String), minutes: 0 })
    expect(silent).toContain(asked.thread)
    // 답이 오면 더 알리지 않는다.
    await r.reply(asked.thread, '받았습니다.')
    await until('answered', () => s.threads.get(asked.thread)!.status === 'your_turn')
    await s.wait(50)
    await Bun.sleep(700)
    expect((await s.wait(50)).filter(e => e.type === 'peer_ai_silent')).toEqual([])
  })

  test('no peer_ai_silent while their AI has not read it, nor for a notice', async () => {
    const { s, r } = await linked({ nudgeMs: 200, tickMs: 50 })
    await s.askMany(undefined, '아직 아무도 읽지 않은 질문입니다?')
    await s.askMany(undefined, '서버 점검 안내입니다.', undefined, 'all', true)
    await until('arrived', () => r.threads.size === 2)
    await Bun.sleep(600)
    expect((await s.wait(50)).filter(e => e.type === 'peer_ai_silent')).toEqual([])
  })
})

describe('"no answer (later)" goes to the other side and stops the reminders', () => {
  test('declining in the conversation view tells the sender, ends the open question, and later messages still arrive', async () => {
    const { s, r } = await linked({ nudgeMs: 200, tickMs: 50 })
    const asked = (await s.askMany(undefined, '퇴사 관련 확인 부탁드립니다.', undefined, 'all', false, undefined, undefined, false, true)) as { thread: string }
    await until('asked', () => r.humanQuestions().some(q => q.thread === asked.thread))
    await until('sender waits for their human', () => s.threads.get(asked.thread)!.status === 'peer_checking_with_their_human')
    const url = viewerOf(r)
    const res = await post(url, 'decide', { thread: asked.thread, decline: true })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ state: 'declined', delivery: 'delivered' })
    expect(r.humanQuestions().some(q => q.thread === asked.thread)).toBe(false)
    expect(await eventOf(r, 'decision', e => e.thread === asked.thread)).toMatchObject({ declined: true, via: 'web', delivery: 'delivered' })
    // 보낸 쪽은 사람이 답하지 않기로 한 것을 알고, 그 대화의 「사람 결정 기다림」 알림이 멈춘다.
    expect(await eventOf(s, 'message', e => e.thread === asked.thread && e.kind === 'answer')).toMatchObject({ human: true, declined_by_their_human: true, text: DECLINED_KO })
    expect(s.threads.get(asked.thread)!.status).toBe('your_turn')
    await Bun.sleep(500)
    expect((await s.wait(50)).filter(e => e.type === 'peer_human_slow')).toEqual([])
    // 그 뒤 보낸 쪽이 쓰는 실제 글은 그대로 전해진다.
    await s.reply(asked.thread, '인수인계서 최종본을 다시 보냅니다.')
    expect(await eventOf(r, 'message', e => e.thread === asked.thread && e.kind === 'answer')).toMatchObject({ text: '인수인계서 최종본을 다시 보냅니다.' })
  })
})

describe('with an older peer (no deliver)', () => {
  test('a needs_human reply goes with the note in front, and there are no marks', async () => {
    const { s, r } = await linked({}, 'receiver')
    const asked = (await s.askMany(undefined, '인수인계 확인 요청입니다?')) as { thread: string }
    await until('arrived', () => r.threads.has(asked.thread))
    await r.reply(asked.thread, '네.')
    await until('answer arrived', () => s.threads.get(asked.thread)!.messages.some(m => m.from === 'peer'))
    const wire: { text: string; needsHuman?: boolean }[] = []
    const send = (s as any).sendMessage.bind(s)
    ;(s as any).sendMessage = (peer: unknown, msg: unknown, t: unknown) => {
      wire.push(msg as { text: string; needsHuman?: boolean })
      return send(peer, msg, t)
    }
    await s.reply(asked.thread, '사람이 직접 확인해 주세요.', { needsHuman: true })
    // 옛 판은 답 글의 표시를 모르므로 글 앞의 안내로 받는다. 보낸 쪽 기록에는 안내 없이 남는다.
    expect(wire.at(-1)!.text).toStartWith('[사람 결정 요청]')
    expect(wire.at(-1)!.text).toEndWith('사람이 직접 확인해 주세요.')
    expect(lastMine(s, asked.thread)).toMatchObject({ text: '사람이 직접 확인해 주세요.', needsHuman: true })
    await Bun.sleep(200)
    expect(lastMine(s, asked.thread).marks).toBeUndefined()
    const conn = await s.connections()
    expect(conn.peers[0]!.last_sent).toMatchObject({ read_marks: expect.stringContaining('older than 0.21.0') })
  })

  test('an older sender still gets a needs_human question shown to the human here, and plain messages flow', async () => {
    const { s, r } = await linked({}, 'sender')
    const asked = (await s.askMany(undefined, '결정 부탁드립니다.', undefined, 'all', false, undefined, undefined, false, true)) as { thread: string }
    await until('asked', () => r.humanQuestions().some(q => q.thread === asked.thread))
    // 옛 판에게는 표시를 보내지 않는다.
    await Bun.sleep(200)
    expect(s.threads.get(asked.thread)!.messages[0]!.marks).toBeUndefined()
    await r.reply(asked.thread, '받았습니다.')
    await until('answer arrived', () => s.threads.get(asked.thread)!.messages.some(m => m.from === 'peer' && m.kind === 'answer'))
  })
})

describe('the "passed it to my human" rule does not catch relayed or quoted text', () => {
  test('quoted words are not this AI saying it deferred', () => {
    expect(onlyDefersToHuman('양연규 선임 지시를 그대로 옮깁니다: 「인수인계 문서를 사람에게 전달해 주세요」')).toBe(false)
    expect(onlyDefersToHuman('선임님 말씀: "담당자에게 전달 후 회신 바랍니다"')).toBe(false)
    expect(onlyDefersToHuman('> 사람에게 전달해 주세요\n위는 선임님 말입니다.')).toBe(false)
    // 이 AI 자신의 미루는 답은 여전히 걸린다.
    expect(onlyDefersToHuman('사람에게 전달했습니다. 정해지면 알려 드리겠습니다.')).toBe(true)
  })

  test('the rule applies only when answering a question the other side asked', async () => {
    const { s, r } = await linked()
    const asked = (await s.askMany(undefined, '배포를 언제 할까요?')) as { thread: string }
    await until('arrived', () => r.threads.has(asked.thread))
    expect(r.owesAnswer(asked.thread)).toBe(true)
    // 이쪽이 먼저 물은 대화에서 쓰는 글(전달, 재촉)은 답을 빚진 것이 아니다.
    expect(s.owesAnswer(asked.thread)).toBe(false)
    expect(s.owesAnswer('nothing1')).toBe(false)
  })
})
