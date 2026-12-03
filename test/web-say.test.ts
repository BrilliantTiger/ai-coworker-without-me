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
