import { afterEach, describe, expect, test } from 'bun:test'
import { Bridge, type BridgeEvent, type HumanQuestion } from '../src/bridge'
import { PAGE } from '../src/page'
import { Viewer } from '../src/viewer'

// 대화 보기 화면의 대화창 아래 입력 칸(2026-12-03, 사람이 정함:
// 「해당 대화창에 사람이 질문 한다더지 새로운 질문을 사람이 할때」 · 「인풋창이 없잖아」).
// 사람이 이미 있는 대화에 이어 묻거나(question), 상대가 물은 것에 직접 답한다(answer).

const opened: Bridge[] = []
const viewers: Viewer[] = []
let nextPort = 21000

const options = { addrs: () => ['127.0.0.1'], retryMs: 50, connectTimeoutMs: 500 }
function make(name: string) {
  const start = nextPort
  nextPort += 10
  const b = new Bridge({ name, ports: [start, start + 9], ...options })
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

async function until(what: string, ok: () => boolean, ms = 4000) {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(25)) if (ok()) return
  throw new Error(`timed out: ${what}`)
}
async function eventOf(b: Bridge, type: BridgeEvent['type'], match: (e: any) => boolean = () => true) {
  for (let i = 0; i < 40; i++) {
    const found = (await b.wait(100)).find(e => e.type === type && match(e))
    if (found) return found as any
  }
  throw new Error(`no ${type} event on ${b.name}`)
}
const say = (url: string, body: unknown) =>
  fetch(`${url}/say`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-coworker-viewer': '1' }, body: JSON.stringify(body) })

// A 와 B 가 이어지고 B 가 A 에게 묻는다. 두 쪽 모두 쌓인 소식을 비운다.
async function asked() {
  const a = make('A · 기획')
  const b = make('B · 보안 담당')
  await b.connect(a.newCode())
  await until('A sees B', () => a.peers.size === 1)
  const sent = (await b.askMany(undefined, '배포를 금요일에 해도 될까요?')) as { thread?: string }
  const thread = sent.thread!
  await until('A got the question', () => a.threads.has(thread))
  await a.wait(50)
  await b.wait(50)
  return { a, b, thread, url: viewerOf(a) }
}

describe('the human writes in an existing conversation from the conversation view', () => {
  test('an answer goes as the human\'s own, this AI is told, and its reply is held until it reads the conversation', async () => {
    const { a, b, thread, url } = await asked()
    const res = await say(url, { threads: [thread], kind: 'answer', text: '네, 금요일에 하세요.' })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ to: [{ name: 'B · 보안 담당', thread, delivery: 'delivered' }], failed: [] })
    // 상대는 같은 대화에서 사람이 정한 답으로 받는다(옛 판도 아는 human 표시).
    expect(await eventOf(b, 'message', e => e.thread === thread)).toMatchObject({ kind: 'answer', text: '네, 금요일에 하세요.', human: true })
    // 이쪽 AI는 사람이 썼다는 소식을 받는다.
    expect(await eventOf(a, 'human_wrote')).toMatchObject({ kind: 'answer', text: '네, 금요일에 하세요.', to: [{ thread, delivery: 'delivered' }] })
    // 소식을 가져간 뒤에도(채널은 바로 가져간다) AI가 대화를 읽기 전까지는 표시가 남는다.
    expect(a.threads.get(thread)!.humanWrote).toMatchObject({ kind: 'answer', text: '네, 금요일에 하세요.' })
    a.readByAi(thread)
    expect(a.threads.get(thread)!.humanWrote).toBeUndefined()
  })

  test('a follow-up question goes marked as the human\'s, and its answer reaches this AI marked as the answer to the human', async () => {
    const { a, b, thread, url } = await asked()
    expect((await say(url, { threads: [thread], kind: 'question', text: '보안 점검은 언제 끝나요?' })).status).toBe(200)
    expect(await eventOf(b, 'message', e => e.thread === thread)).toMatchObject({ kind: 'question', text: '보안 점검은 언제 끝나요?', by_human: true })
    expect(a.threads.get(thread)!.status).toBe('waiting_for_peer')
    // 상대가 자기 사람에게 묻는다는 알림에는 표시가 붙지 않고, 답에 붙는다. 한 번만 붙는다.
    await b.hold(thread, '사람에게 묻는 중입니다.')
    expect((await eventOf(a, 'message', e => e.kind === 'note')).answers_your_human).toBeUndefined()
    await b.reply(thread, '목요일에 끝납니다.')
    expect(await eventOf(a, 'message', e => e.kind === 'answer')).toMatchObject({ answers_your_human: true })
    // 상대가 새로 말했으니 사람이 쓴 것을 모른 채 겹쳐 답할 일은 없다.
    expect(a.threads.get(thread)!.humanWrote).toBeUndefined()
    await b.reply(thread, '덧붙이면 오후입니다.')
    expect((await eventOf(a, 'message', e => e.kind === 'answer')).answers_your_human).toBeUndefined()
  })

  test('a finished conversation, a decision put to the human, and an empty text are refused; a refused send can be fixed at once', async () => {
    const { a, b, thread, url } = await asked()
    // AI가 그 대화를 사람에게 결정으로 넘겼으면 답은 결정 상자로 보낸다. 되묻기는 된다.
    await a.hold(thread, '사람에게 묻는 중입니다.')
    const q: HumanQuestion = { thread, question: '배포를 언제 할까요?', options: ['금요일', '월요일'], at: new Date().toISOString() }
    a.waitForHuman(q)
    expect((await say(url, { threads: [thread], kind: 'answer', text: '금요일' })).status).toBe(409)
    expect((await say(url, { threads: [thread], kind: 'question', text: '점검 결과는 언제 나와요?' })).status).toBe(200)
    expect(a.humanQuestions().map(x => x.thread)).toEqual([thread])
    expect(a.threads.get(thread)!.status).toBe('checking_with_your_human')
    await Bun.sleep(1100)
    expect((await say(url, { threads: [thread], kind: 'question', text: '   ' })).status).toBe(400)
    // 보내지 못한 글(비밀값)은 고쳐서 바로 다시 보낼 수 있다(속도 제한에 걸리지 않는다).
    const secret = await say(url, { threads: [thread], kind: 'question', text: 'key AKIAIOSFODNN7EXAMPLE 를 써도 되나요?' })
    expect(secret.status).toBe(400)
    expect(await secret.json()).toMatchObject({ error: 'not_sent' })
    expect((await say(url, { threads: [thread], kind: 'question', text: '키는 따로 드릴게요.' })).status).toBe(200)
    // 합의문을 쓴 대화에는 쓰지 않는다.
    await Bun.sleep(1100)
    a.humanDone(thread)
    await b.agree(thread, { conclusion: '금요일에 배포한다.' })
    await until('agreed', () => a.threads.get(thread)!.status === 'agreed')
    const done = await say(url, { threads: [thread], kind: 'question', text: '하나 더요.' })
    expect(done.status).toBe(409)
    expect(await done.json()).toMatchObject({ error: 'finished', status: 'agreed' })
  })

  test('in a room asked of several, a follow-up goes only to the chosen conversations, each in its own', async () => {
    const a = make('A · 기획')
    const b = make('B · 보안 담당')
    const c = make('C · 데이터')
    await b.connect(a.newCode())
    await c.connect(a.newCode())
    await until('A sees both', () => a.peers.size === 2)
    const sent = (await a.askMany([b.name, c.name], '다음 주 점검 일정 공유 부탁드립니다.')) as { sent: { thread?: string; to: string }[] }
    const toB = sent.sent.find(s => s.to === b.name)!.thread!, toC = sent.sent.find(s => s.to === c.name)!.thread!
    await a.wait(50)
    const url = viewerOf(a)
    expect((await say(url, { threads: [toB, toC], kind: 'question', text: '시작 시각도 알려 주세요.' })).status).toBe(200)
    expect(await eventOf(b, 'message', e => e.thread === toB && e.by_human)).toMatchObject({ text: '시작 시각도 알려 주세요.' })
    expect(await eventOf(c, 'message', e => e.thread === toC && e.by_human)).toMatchObject({ text: '시작 시각도 알려 주세요.' })
    expect((await eventOf(a, 'human_wrote')).to.map((t: { thread: string }) => t.thread).sort()).toEqual([toB, toC].sort())
    // 한 번에 여러 대화에 답하지는 않는다.
    await Bun.sleep(1100)
    expect((await say(url, { threads: [toB, toC], kind: 'answer', text: '네' })).status).toBe(400)
  })
})

// 기존 대화에 다른 세션을 끌어온다(2026-12-03, 사람이 정함: 「기존 대화에서도 사람이 질문할때 다른 사람의 ai를 끌어와서
// 지난 대화까지 공유 혹은 지금 대화부터 공유 하는 식으로」). 사람 결정을 청하는 질문(「사람 결정이 필요함으로 보내기」).
describe('the human brings another session into a conversation, and asks for a human decision', () => {
  // B 가 A 에게 묻고, C 는 A 와만 이어져 있다(그룹).
  async function threeOf() {
    const { a, b, thread, url } = await asked()
    const c = make('C · 데이터')
    await c.connect(a.newCode())
    await until('A sees C', () => a.peers.size === 2)
    await until('C sees A', () => c.peers.size >= 1)
    await a.wait(50)
    await c.wait(50)
    const cKey = [...a.peers.values()].find(p => p.name === c.name)!.key
    return { a, b, c, thread, url, cKey }
  }

  test('with the earlier conversation: the same question goes to the new session with the history, the old one is told who joined, and both stay in one room', async () => {
    const { a, b, c, thread, url, cKey } = await threeOf()
    const res = await say(url, { threads: [thread], kind: 'question', text: '데이터팀 의견도 주세요.', invite: { room: thread, peers: [cKey], share: 'history' } })
    expect(res.status).toBe(200)
    const done = (await res.json()) as { to: { thread: string }[]; invited: { name: string; thread: string; share: string }[]; room: string }
    expect(done.room).toBe(thread)
    expect(done.invited).toEqual([expect.objectContaining({ name: 'C · 데이터', share: 'history' })])
    const toC = done.invited[0]!.thread
    // 새 세션은 같은 질문을 지난 대화와 함께 받는다.
    const got = await eventOf(c, 'message', e => e.thread === toC)
    expect(got).toMatchObject({ kind: 'question', text: '데이터팀 의견도 주세요.', by_human: true })
    expect(got.context).toStartWith('지난 대화(')
    expect(got.context).toContain('배포를 금요일에 해도 될까요?')
    // 기존 상대에게는 이어 묻기에 한 줄 안내만 붙는다. 「사람에게 확인 중」으로 바뀌지 않는다.
    const toB = await eventOf(b, 'message', e => e.thread === thread)
    expect(toB.context).toContain('C · 데이터')
    expect(b.threads.get(thread)!.status).not.toBe('peer_checking_with_their_human')
    // 두 대화는 이 PC에서 원래 방의 키로 묶인다. 방의 키는 그대로다.
    expect(a.threads.get(thread)!.room).toBe(thread)
    expect(a.threads.get(toC)!.room).toBe(thread)
    // 이쪽 AI는 누가 새로 들어왔는지 알고, 새 대화에도 막음 표시가 있다.
    expect(await eventOf(a, 'human_wrote')).toMatchObject({ invited: [expect.objectContaining({ thread: toC, share: 'history' })] })
    expect(a.threads.get(toC)!.humanWrote).toBeDefined()
    await c.reply(toC, '데이터팀도 찬성합니다.')
    expect(await eventOf(a, 'message', e => e.thread === toC && e.kind === 'answer')).toMatchObject({ answers_your_human: true })
  })

  test('from now on: nothing earlier goes; a finished conversation can still bring someone in; outside sessions are kept apart', async () => {
    const { a, b, thread, url, cKey } = await threeOf()
    await b.agree(thread, { conclusion: '금요일에 배포한다.' })
    await until('agreed', () => a.threads.get(thread)!.status === 'agreed')
    const res = await say(url, { threads: [], kind: 'question', text: '합의대로 진행해도 데이터팀은 괜찮나요?', invite: { room: thread, peers: [cKey], share: 'from_now' } })
    expect(res.status).toBe(200)
    const done = (await res.json()) as { to: unknown[]; invited: { thread: string }[] }
    expect(done.to).toEqual([])
    expect(a.threads.get(done.invited[0]!.thread)!.messages[0]!.context).toBeUndefined()
    // 외부 세션은 끌어오지 않고, 외부 세션과의 대화에도 끌어오지 않는다.
    await Bun.sleep(1100)
    const c = a.peers.get(cKey)!
    ;(c as { outside?: boolean }).outside = true
    const refused = await say(url, { threads: [], kind: 'question', text: '하나 더요.', invite: { room: thread, peers: [cKey], share: 'history' } })
    expect(refused.status).toBe(400)
    expect(await refused.json()).toMatchObject({ error: 'not_sent' })
  })

  test('a question asking for a human decision is marked for a new peer, and carries a note in its text for an old one', async () => {
    const { a, b, thread, url } = await asked()
    const bKey = a.threads.get(thread)!.peer
    const wire: { text: string; needsHuman?: boolean }[] = []
    const send = (a as unknown as { sendMessage: (...x: unknown[]) => Promise<unknown> }).sendMessage.bind(a)
    ;(a as unknown as { sendMessage: (...x: unknown[]) => Promise<unknown> }).sendMessage = (peer: unknown, msg: unknown, t: unknown) => {
      wire.push(msg as { text: string; needsHuman?: boolean })
      return send(peer, msg, t)
    }
    expect((await say(url, { threads: [thread], kind: 'question', text: '배포 창을 늘려도 될지 정해 주세요.', needs_human_decision: true })).status).toBe(200)
    expect(wire.at(-1)).toMatchObject({ text: '배포 창을 늘려도 될지 정해 주세요.', needsHuman: true })
    expect(await eventOf(b, 'message', e => e.thread === thread)).toMatchObject({ text: '배포 창을 늘려도 될지 정해 주세요.', needs_human_decision: true })
    // 이 표시를 모르는 옛 판에게는 글 앞에 안내를 붙인다. 받는 쪽이 새 판이면 안내를 떼고 남긴다.
    const peer = a.peers.get(bKey)!
    peer.can = (peer.can ?? []).filter(x => x !== 'needs_human')
    await Bun.sleep(1100)
    expect((await say(url, { threads: [thread], kind: 'question', text: '서버 재시작도 정해 주세요.', needs_human_decision: true })).status).toBe(200)
    expect(wire.at(-1)!.text).toStartWith('[사람 결정 요청]')
    expect(wire.at(-1)!.text).toEndWith('서버 재시작도 정해 주세요.')
    expect(await eventOf(b, 'message', e => e.thread === thread && e.text.includes('서버 재시작'))).toMatchObject({ text: '서버 재시작도 정해 주세요.', needs_human_decision: true })
    expect(a.threads.get(thread)!.messages.at(-1)).toMatchObject({ text: '서버 재시작도 정해 주세요.', needsHuman: true })
    // 알림과 함께 고를 수 없다.
    await Bun.sleep(1100)
    expect((await say(url, { threads: [thread], kind: 'question', text: '둘 다', no_answer_needed: true, needs_human_decision: true })).status).toBe(400)
  })
})

test('the page script parses, and keeps the rules of the template it lives in', () => {
  const script = PAGE.slice(PAGE.indexOf('<script>') + 8, PAGE.lastIndexOf('</script>'))
  expect(() => new Function(script)).not.toThrow()
  expect(script).not.toContain('`')
  expect(script).not.toContain(String.fromCharCode(92))
  // 입력 칸, 한글 조합 중 Enter, 손가락으로만 쓰는 기기, 그리고 보내는 길.
  for (const piece of ["el('div', 'compose')", 'e.isComposing || e.keyCode === 229', "matchMedia('(hover: none) and (pointer: coarse)')", "post('/say'", 'viewport-fit=cover'])
    expect(PAGE).toContain(piece)
  // 새 대화는 대화 목록 맨 위 「+ 새 대화」에서 오른쪽 대화 자리에 연다. 모달은 쓰지 않는다(「새 대화는 어케 여는데?!」, 「모달 쓰지말고」).
  expect(PAGE).toContain('id="newconv"')
  expect(PAGE).toContain('id="newwrap"')
  expect(PAGE.indexOf('id="newconv"')).toBeLessThan(PAGE.indexOf('id="rooms"'))
  expect(PAGE).not.toContain('askbox')
  expect(PAGE).not.toContain('showModal()' + String.fromCharCode(10) + '  askq')
  expect(PAGE.match(/<dialog /g) ?? []).toHaveLength(1)
})
