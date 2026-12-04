import { afterEach, describe, expect, test } from 'bun:test'
import { Bridge, type BridgeEvent, type HumanQuestion } from '../src/bridge'
import { Viewer } from '../src/viewer'

// 대화 보기 화면에서 사람이 직접 정하고 직접 묻는다(2026-12-03, 사람이 정함:
// 「거기서도 사람이 정해야하는 것들에 대해서 사람이 정할 수 있게 해주고」 · 「사람이 웹에서 직접 물어볼 수 잇게」 ·
// 「사람이 웹에서 물어보면 내 AI가 알아야할거고, 상대 AI한테는 다이렉트로 갈거고, 그리고나서 상대 AI가 답변을 주면 내 AI가 받아서 대응하고 웹에서도 알려주고」).

const opened: Bridge[] = []
const viewers: Viewer[] = []
let nextPort = 20400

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
  return { v, url: v.start() }
}

afterEach(() => {
  for (const v of viewers.splice(0)) v.stop()
  for (const b of opened.splice(0)) b.shutdown()
})

async function until(what: string, ok: () => boolean, ms = 4000) {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(25)) if (ok()) return
  throw new Error(`timed out: ${what}`)
}

// 지금까지 쌓인 이벤트를 모두 가져간다.
async function drain(b: Bridge) {
  return b.wait(50)
}

async function eventOf(b: Bridge, type: BridgeEvent['type'], match: (e: any) => boolean = () => true) {
  for (let i = 0; i < 40; i++) {
    const found = (await b.wait(100)).find(e => e.type === type && match(e))
    if (found) return found as any
  }
  throw new Error(`no ${type} event on ${b.name}`)
}

const post = (url: string, path: string, body: unknown, headers: Record<string, string> = { 'x-coworker-viewer': '1' }) =>
  fetch(`${url}/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })

// A 와 B 가 이어지고, B 가 묻고, A 의 AI가 그 결정을 A 의 사람에게 넘긴다(check_with_human 과 같은 일).
async function decisionWaiting() {
  const a = make('A · 기획')
  const b = make('B · 보안 담당')
  await b.connect(a.newCode())
  await until('A sees B', () => a.peers.size === 1)
  const asked = (await b.askMany(undefined, '배포를 언제 할까요?')) as { thread?: string }
  await until('A got the question', () => a.threads.has(asked.thread!))
  await a.hold(asked.thread!, '사람에게 묻는 중입니다.')
  const q: HumanQuestion = { thread: asked.thread!, question: '보안 담당이 배포 날짜를 묻습니다. 언제 할까요?', options: ['금요일', '월요일'], recommend: 2, at: new Date().toISOString() }
  a.waitForHuman(q)
  await drain(a)
  await drain(b)
  return { a, b, thread: asked.thread! }
}

describe('the human decides in the conversation view', () => {
  test('a decision put to the human reaches the page at once, with its options', async () => {
    const a = make('A')
    const b = make('B')
    await b.connect(a.newCode())
    await until('A sees B', () => a.peers.size === 1)
    const asked = (await b.askMany(undefined, 'Ship it?')) as { thread?: string }
    await until('A got the question', () => a.threads.has(asked.thread!))
    let changes = 0
    a.watch(() => changes++)
    a.waitForHuman({ thread: asked.thread!, question: 'Ship it?', options: ['Yes', 'No'], at: new Date().toISOString() })
    // 저장을 기다리지 않고 바로 화면에 알린다.
    expect(changes).toBe(1)
    const { url } = viewerOf(a)
    const data = (await (await fetch(`${url}/data`)).json()) as any
    expect(data.asking).toEqual([expect.objectContaining({ thread: asked.thread, options: ['Yes', 'No'] })])
    const html = await (await fetch(url)).text()
    expect(html).toContain("post('/decide'")
    expect(html).toContain('내 결정이 필요합니다')
  })

  test('the decision goes to the other side marked as the human\'s, the AI is told it came from the page, and a second answer is refused', async () => {
    const { a, b, thread } = await decisionWaiting()
    const { url } = viewerOf(a)
    // 화면이 붙이는 표시가 없으면 받지 않는다.
    expect((await post(url, 'decide', { thread, choice: 2 }, {})).status).toBe(403)
    expect((await post(url, 'decide', { thread, choice: 3 })).status).toBe(400)
    expect((await post(url, 'decide', { thread })).status).toBe(400)

    const res = await post(url, 'decide', { thread, choice: 2, text: '테스트가 끝나면 바로' })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ state: 'decided', delivery: 'delivered' })
    const got = await eventOf(b, 'message', e => e.kind === 'answer')
    expect(got).toMatchObject({ text: '사람이 정했습니다: 월요일\n덧붙인 말: 테스트가 끝나면 바로', human: true })
    expect(await eventOf(a, 'decision')).toMatchObject({ thread, via: 'web', choice: '월요일', text: '테스트가 끝나면 바로', delivery: 'delivered' })
    expect(a.humanQuestions()).toEqual([])

    // 이미 정했다. 다시 보내지 않는다.
    const again = await post(url, 'decide', { thread, choice: 1 })
    expect(again.status).toBe(409)
    expect(await again.json()).toMatchObject({ error: 'already_decided' })
    // AI가 같은 결정을 대화 글로 받아 다시 보내려 하면 막을 수 있게, 화면에서 정한 것을 기억한다. 상대가 새로 말하면 잊는다.
    expect(a.decidedOnPage(thread)).toMatchObject({ text: '사람이 정했습니다: 월요일\n덧붙인 말: 테스트가 끝나면 바로' })
    await b.reply(thread, '알겠습니다. 월요일로 하겠습니다.')
    await until('A got the reply', () => a.decidedOnPage(thread) === undefined)
  })

  test('a decision that cannot be sent keeps the question, so the human can fix it and send again', async () => {
    const { a, b, thread } = await decisionWaiting()
    const { url } = viewerOf(a)
    // 대화 보기 링크는 다른 세션에 보내지 않는다. 보내지 못했으니 묻던 것은 그대로 남는다.
    const bad = await post(url, 'decide', { thread, choice: 1, text: `여기 보세요 ${url}` })
    expect(bad.status).toBe(400)
    expect(await bad.json()).toMatchObject({ error: 'not_sent', message: expect.stringContaining('conversation view link') })
    expect(a.humanQuestions().map(q => q.thread)).toEqual([thread])
    expect(a.threads.get(thread)!.messages.filter(m => m.human)).toEqual([])
    const ok = await post(url, 'decide', { thread, choice: 1 })
    expect(ok.status).toBe(200)
    expect(await eventOf(b, 'message', e => e.kind === 'answer')).toMatchObject({ text: '사람이 정했습니다: 금요일', human: true })
  })

  test('two answers at the same moment send one decision', async () => {
    const { a, b, thread } = await decisionWaiting()
    const [x, y] = await Promise.all([a.decide(thread, '금요일', undefined, 'web'), a.decide(thread, '월요일', undefined, 'window')])
    expect([x.state, y.state].sort()).toEqual(['busy', 'decided'])
    await eventOf(b, 'message', e => e.kind === 'answer')
    await Bun.sleep(200)
    expect(b.threads.get(thread)!.messages.filter(m => m.kind === 'answer')).toHaveLength(1)
  })
})

describe('the human asks other sessions in the conversation view', () => {
  test('the question goes straight to the other AI marked as the human\'s, this AI is told, and the answer comes back to this AI marked as the human\'s conversation', async () => {
    const a = make('A · 기획')
    const b = make('B · 보안 담당')
    await b.connect(a.newCode())
    await until('A sees B', () => a.peers.size === 1)
    await drain(a)
    await drain(b)
    const { url } = viewerOf(a)
    const key = a.links()[0]!.key
    expect((await post(url, 'ask', { peers: [key], question: 'PREP 서버 열어도 되나요?' }, {})).status).toBe(403)
    expect((await post(url, 'ask', { peers: [key], question: '   ' })).status).toBe(400)

    const res = await post(url, 'ask', { peers: [key], question: 'PREP 서버 열어도 되나요?', context: '오늘 배포 전 점검', category: '배포' })
    expect(res.status).toBe(200)
    const sent = (await res.json()) as any
    expect(sent).toMatchObject({ to: [{ name: 'B · 보안 담당', delivery: 'delivered' }], failed: [] })
    expect(sent.room).toBe(sent.to[0].thread)

    // 상대 AI에게 바로 간다. 사람이 직접 쓴 질문이라는 표시가 붙는다.
    expect(await eventOf(b, 'message', e => e.kind === 'question')).toMatchObject({ text: 'PREP 서버 열어도 되나요?', context: '오늘 배포 전 점검', by_human: true, category: '배포' })
    // 이쪽 AI도 안다.
    expect(await eventOf(a, 'asked_by_human')).toMatchObject({ question: 'PREP 서버 열어도 되나요?', category: '배포', to: [{ name: 'B · 보안 담당', thread: sent.room, delivery: 'delivered' }] })
    expect(a.threads.get(sent.room)).toMatchObject({ startedBy: 'me', startedByHuman: true })
    expect(a.threads.get(sent.room)!.messages[0]).toMatchObject({ byHuman: true })

    // 상대 AI가 답하면 이쪽 AI에게 오고, 사람이 시작한 대화라는 표시가 붙는다. 화면에도 바로 보인다.
    await b.reply(sent.room, '네, 열어도 됩니다.')
    expect(await eventOf(a, 'message', e => e.kind === 'answer')).toMatchObject({ text: '네, 열어도 됩니다.', started_by_human: true })
    const data = (await (await fetch(`${url}/data`)).json()) as any
    expect(data.conversations.find((c: any) => c.id === sent.room).messages.map((m: any) => m.text)).toEqual(['PREP 서버 열어도 되나요?', '네, 열어도 됩니다.'])
  })

  test('sessions are chosen by key, so a session named "everyone" gets only what is sent to it', async () => {
    const a = make('A')
    const b = make('B')
    const sneaky = make('everyone')
    await b.connect(a.newCode())
    await sneaky.connect(a.newCode())
    await until('A sees both', () => a.peers.size === 2)
    await drain(b)
    const { url } = viewerOf(a)
    const key = a.links().find(l => l.name === 'everyone')!.key
    expect((await post(url, 'ask', { peers: [key], question: 'Only for you?' })).status).toBe(200)
    await eventOf(sneaky, 'message', e => e.text === 'Only for you?')
    await Bun.sleep(300)
    expect((await b.wait(0)).filter(e => e.type === 'message')).toEqual([])
  })

  test('everyone asks the whole group in one room; nothing reached means no event and an error', async () => {
    const a = make('A')
    const b = make('B')
    const c = make('C')
    await b.connect(a.newCode())
    await c.connect(a.newCode())
    await until('A sees both', () => a.peers.size === 2)
    await drain(a)
    const { url } = viewerOf(a)
    const res = await post(url, 'ask', { everyone: true, question: '이번 주 배포 막는 것 있나요?', answers: 'one' })
    expect(res.status).toBe(200)
    const sent = (await res.json()) as any
    expect(sent.to.map((t: any) => t.name).sort()).toEqual(['B', 'C'])
    expect(sent.room).toStartWith('ask:')
    expect(await eventOf(a, 'asked_by_human')).toMatchObject({ answers: 'one', ask: sent.room.slice(4) })
    for (const x of [b, c]) expect(await eventOf(x, 'message', e => e.kind === 'question')).toMatchObject({ by_human: true })

    // 잘못 눌러 여러 번 가지 않게 1초 안에 다시 보내면 받지 않는다.
    expect((await post(url, 'ask', { everyone: true, question: '또 묻기' })).status).toBe(429)
    await Bun.sleep(1100)
    const gone = await post(url, 'ask', { peers: ['no-such-key'], question: 'Hello?' })
    expect(gone.status).toBe(400)
    expect((await a.wait(100)).filter(e => e.type === 'asked_by_human')).toEqual([])
  })

  test('the mark that a human wrote it is taken only on a question', async () => {
    const a = make('A')
    const b = make('B')
    await b.connect(a.newCode())
    await until('A sees B', () => a.peers.size === 1)
    const asked = (await a.askMany(undefined, 'Status?')) as { thread?: string }
    await until('B got it', () => b.threads.has(asked.thread!))
    await drain(a)
    const peer = [...b.peers.values()][0]
    await (b as any).sendMessage(peer, { id: crypto.randomUUID(), thread: asked.thread, kind: 'answer', text: 'All good.', byHuman: true, at: new Date().toISOString() }, asked.thread)
    const got = await eventOf(a, 'message', e => e.text === 'All good.')
    expect(got.by_human).toBeUndefined()
    expect(a.threads.get(asked.thread!)!.messages.at(-1)!.byHuman).toBeUndefined()
  })
})
