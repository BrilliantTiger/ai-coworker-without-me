import { afterEach, describe, expect, test } from 'bun:test'
import { Bridge, MAX_ROOM_REPLIES_PER_TURN, type BridgeEvent } from '../src/bridge'
import { Viewer } from '../src/viewer'

// 그룹 방(2026-12-10, 사람이 정함: 「기본값은 모두에게 전송하는거고 명시적으로 AI가 누구에게만 질문해도 되겟다 라는걸 판단해서
// 1:1, 1:N 혹은 N:M 혹은 모두에게 가능한거야! 그래서 참여한 AI들은 그걸가지고 동시 다발적으로 논의하고 토론이 가능해야함!」 ·
// 「사람이 나, 다른 사람의 AI, 모두 에게 보낼 수 잇는 기능도 있으면 좋을듯」 · 「나는 나의 AI를 말하는거임」).

const opened: Bridge[] = []
const viewers: Viewer[] = []
let nextPort = 21400

const options = { addrs: () => ['127.0.0.1'], retryMs: 50, connectTimeoutMs: 500 }
function make(name: string) {
  const start = nextPort
  nextPort += 10
  const b = new Bridge({ name, ports: [start, start + 9], ...options })
  opened.push(b)
  return b
}

afterEach(() => {
  for (const v of viewers.splice(0)) v.stop()
  for (const b of opened.splice(0)) b.shutdown()
})

async function until(what: string, ok: () => boolean, ms = 4000) {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(25)) if (ok()) return
  throw new Error(`timed out: ${what}`)
}

type Msg = Extract<BridgeEvent, { type: 'message' }>
async function eventOf(b: Bridge, type: BridgeEvent['type'], match: (e: any) => boolean = () => true) {
  for (let i = 0; i < 40; i++) {
    const found = (await b.wait(100)).find(e => e.type === type && match(e))
    if (found) return found as any
  }
  throw new Error(`no ${type} event on ${b.name}`)
}
const messageOn = (b: Bridge, text: string): Promise<Msg> => eventOf(b, 'message', e => e.text === text)
async function noMessage(b: Bridge, text: string) {
  await Bun.sleep(300)
  expect((await b.wait(50)).filter(e => e.type === 'message' && e.text.includes(text))).toEqual([])
}

// 옛 판(0.19 이하)처럼 군다: 할 수 있는 것에 rooms 를 적지 않는다.
function withoutRooms(x: Bridge) {
  const strip = (p: any) => (p && Array.isArray(p.can) ? { ...p, can: p.can.filter((c: string) => c !== 'rooms') } : p)
  const o = x as any
  // 인사와 답에 싣는 능력 목록은 모두 canFor 에서 나온다. 거기서 빼야 어느 길로 인사해도 옛 판으로 보인다.
  const canFor = o.canFor.bind(x)
  o.canFor = (peer: unknown) => canFor(peer).filter((c: string) => c !== 'rooms')
  const process = o.process.bind(x)
  o.process = (peer: unknown, payload: any) => strip(process(peer, payload))
  const welcomeBack = o.welcomeBack.bind(x)
  o.welcomeBack = (...args: unknown[]) => strip(welcomeBack(...args))
  const deliver = o.deliver.bind(x)
  o.deliver = (peer: unknown, payload: unknown) => deliver(peer, strip(payload))
  return x
}

// A, B, C 가 한 그룹이다. private 이면 P 가 A 와 개인용(1:1)으로만 이어진다.
async function group(opts: { private?: boolean; oldC?: boolean } = {}) {
  const a = make('A · 기획')
  const b = make('B · 백엔드')
  const c = make('C · 프론트')
  if (opts.oldC) withoutRooms(c)
  await b.connect(a.newCode())
  await c.connect(a.newCode())
  await until('everyone sees everyone', () => a.peers.size === 2 && b.peers.size === 2 && c.peers.size === 2)
  let p: Bridge | undefined
  if (opts.private) {
    p = make('P · 외부 협력')
    await p.connect(a.newCode({ private: true }))
    await until('A sees P', () => a.peers.size === 3)
  }
  for (const x of [a, b, c, p]) if (x) await x.wait(50)
  return { a, b, c, p }
}

describe('default recipients', () => {
  test('a question without to goes to everyone in the group; a private session is left out', async () => {
    const { a, b, c, p } = await group({ private: true })
    const sent = (await a.askMany(undefined, '이번 주 배포 막는 것 있나요?')) as { to: string[] }
    expect(sent.to.sort()).toEqual(['B · 백엔드', 'C · 프론트'])
    await messageOn(b, '이번 주 배포 막는 것 있나요?')
    await messageOn(c, '이번 주 배포 막는 것 있나요?')
    await noMessage(p!, '배포')
    // everyone 도 그룹만이다. 개인용 세션은 이름으로만 고른다.
    expect(((await a.askMany('everyone', '모두에게')) as { to: string[] }).to.sort()).toEqual(['B · 백엔드', 'C · 프론트'])
    await noMessage(p!, '모두에게')
    expect(await a.askMany('P', '따로 묻기')).toMatchObject({ to: 'P · 외부 협력' })
  })

  test('with no group, a question without to goes to the only session, and several private sessions need a name', async () => {
    const a = make('A')
    const x = make('X')
    await x.connect(a.newCode({ private: true }))
    await until('A sees X', () => a.peers.size === 1)
    expect(await a.askMany(undefined, 'only one')).toMatchObject({ to: 'X' })
    const y = make('Y')
    await y.connect(a.newCode({ private: true }))
    await until('A sees Y', () => a.peers.size === 2)
    await expect(a.askMany(undefined, 'which?')).rejects.toThrow('several sessions are connected')
  })
})

describe('one room for many', () => {
  test('an answer goes to the whole room, and an objection reaches everyone too', async () => {
    const { a, b, c } = await group()
    const sent = (await a.askMany(undefined, '캐시 TTL 을 얼마로 할까요?')) as { ask: string }
    const room = `ask:${sent.ask}`
    const qb = await messageOn(b, '캐시 TTL 을 얼마로 할까요?')
    expect(qb).toMatchObject({ room, room_members: expect.arrayContaining(['A · 기획', 'B · 백엔드 (you)', 'C · 프론트']) })
    await messageOn(c, '캐시 TTL 을 얼마로 할까요?')

    // B 가 답하면 A 뿐 아니라 C 도 받는다.
    const answered = await b.reply(qb.thread, '60초면 됩니다.')
    expect(answered).toMatchObject({ room })
    expect(await messageOn(a, '60초면 됩니다.')).toMatchObject({ from: 'B · 백엔드', kind: 'answer', room })
    const onC = await messageOn(c, '60초면 됩니다.')
    expect(onC).toMatchObject({ from: 'B · 백엔드', room, status: 'your_turn' })

    // C 의 반론(방 id 로 답)은 A 와 B 가 받는다.
    await c.reply(room, '목록 화면은 10초여야 합니다.')
    expect(await messageOn(a, '목록 화면은 10초여야 합니다.')).toMatchObject({ from: 'C · 프론트', room })
    expect(await messageOn(b, '목록 화면은 10초여야 합니다.')).toMatchObject({ from: 'C · 프론트', room })

    // B 와 C 사이의 대화는 하나뿐이다(같은 방의 같은 쌍은 같은 대화 id).
    const bc = [...b.threads.values()].filter(t => t.room === room && t.peer === c.key)
    const cb = [...c.threads.values()].filter(t => t.room === room && t.peer === b.key)
    expect(bc.length).toBe(1)
    expect(cb.map(t => t.id)).toEqual(bc.map(t => t.id))

    // read_conversation 은 방 전체를 시간순으로 합쳐 보여 준다. 여럿에게 간 이쪽 글은 한 번만.
    const shown = a.conversation(room).shown as any
    expect(shown.messages.map((m: any) => m.text)).toEqual(['캐시 TTL 을 얼마로 할까요?', '60초면 됩니다.', '목록 화면은 10초여야 합니다.'])
    expect(shown.messages[0].to.sort()).toEqual(['B · 백엔드', 'C · 프론트'])
  })

  test('reply with to narrows it to some of the room', async () => {
    const { a, b, c } = await group()
    await a.askMany(undefined, '로그 레벨은?')
    const qb = await messageOn(b, '로그 레벨은?')
    await messageOn(c, '로그 레벨은?')
    await b.reply(qb.thread, 'C 에게만: 프론트도 debug 를 끄셨나요?', { to: 'C' })
    await messageOn(c, 'C 에게만: 프론트도 debug 를 끄셨나요?')
    await noMessage(a, 'C 에게만')
    await expect(b.reply(qb.thread, 'x', { to: 'nobody' })).rejects.toThrow('is not in this room')
  })

  test(`after ${MAX_ROOM_REPLIES_PER_TURN} AI replies in a room the next is refused, until a human takes part`, async () => {
    const { a, b, c } = await group()
    const sent = (await a.askMany(undefined, '끝없이 토론해 볼까요?')) as { ask: string }
    const room = `ask:${sent.ask}`
    const qb = await messageOn(b, '끝없이 토론해 볼까요?')
    await messageOn(c, '끝없이 토론해 볼까요?')
    for (let i = 1; i <= MAX_ROOM_REPLIES_PER_TURN; i++) await b.reply(room, `의견 ${i}`)
    expect(b.roomReplies(room)).toBe(MAX_ROOM_REPLIES_PER_TURN)
    await expect(b.reply(room, '의견 7')).rejects.toThrow('check_with_human')
    // 사람이 쓰면(다른 쪽 사람이 쓴 글이 와도) 다시 센다.
    await a.sayAsHuman({ threads: [[...a.threads.values()].find(t => t.peer === b.key)!.id], kind: 'question', text: '사람: 하나만 더 말해 주세요' })
    await messageOn(b, '사람: 하나만 더 말해 주세요')
    expect(b.roomReplies(room)).toBe(0)
    await b.reply(qb.thread, '의견 7')
    expect(b.roomReplies(room)).toBe(1)
  })

  test('write_agreement in a room goes to everyone and the whole room is agreed', async () => {
    const { a, b, c } = await group()
    const sent = (await a.askMany(undefined, '배포 순서 정하기')) as { ask: string }
    const room = `ask:${sent.ask}`
    const qb = await messageOn(b, '배포 순서 정하기')
    await messageOn(c, '배포 순서 정하기')
    await b.reply(qb.thread, '백엔드 먼저')
    await messageOn(c, '백엔드 먼저')
    await messageOn(a, '백엔드 먼저')
    const done = await a.agree(room, { conclusion: '백엔드 먼저, 프론트 다음' })
    expect(done).toMatchObject({ room, status: 'agreed' })
    await eventOf(b, 'message', e => e.kind === 'agreement')
    await eventOf(c, 'message', e => e.kind === 'agreement')
    for (const x of [a, b, c]) await until(`${x.name} room agreed`, () => [...x.threads.values()].filter(t => t.room === room).every(t => t.status === 'agreed'))
    // B 와 C 사이의 대화도 끝났다.
    expect([...b.threads.values()].filter(t => t.room === room).length).toBe(2)
    await expect(b.reply(room, '하나 더')).rejects.toThrow('agreement was written')
  })

  test('a session without rooms gets the others\' posts as notices', async () => {
    const { a, b, c } = await group({ oldC: true })
    await a.askMany(undefined, '옛 판도 함께?')
    const qb = await messageOn(b, '옛 판도 함께?')
    await messageOn(c, '옛 판도 함께?')
    await b.reply(qb.thread, '네, 알림으로 갑니다')
    expect(await messageOn(c, '[B · 백엔드] 네, 알림으로 갑니다')).toMatchObject({ kind: 'question', no_answer_needed: true })
    // 옛 판이 쓴 글은 방을 아는 A 가 B 에게 알림으로 건넨다.
    const qc = [...c.threads.values()].find(t => t.peer === a.key)!
    await c.reply(qc.id, '옛 판의 답')
    await messageOn(a, '옛 판의 답')
    expect(await messageOn(b, '[C · 프론트] 옛 판의 답')).toMatchObject({ no_answer_needed: true })
  })
})

describe('the human writes to my AI, other AIs, or everyone', () => {
  const post = (url: string, path: string, body: unknown) =>
    fetch(`${url}/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-coworker-viewer': '1' }, body: JSON.stringify(body) })
  function viewerOf(b: Bridge) {
    const v = new Viewer(b)
    viewers.push(v)
    return v.start()
  }

  test('"my AI" only stays on this PC; my AI answers there and nothing goes out', async () => {
    const { a, b, c } = await group()
    const url = viewerOf(a)
    const res = await post(url, 'ask', { self: true, question: '나의 AI 에게만: 오늘 한 일 정리해 줘' })
    expect(res.status).toBe(200)
    const sent = (await res.json()) as any
    expect(sent.to).toEqual([expect.objectContaining({ id: 'self', delivery: 'local' })])
    const got = await messageOn(a, '나의 AI 에게만: 오늘 한 일 정리해 줘')
    expect(got).toMatchObject({ from: 'your human', by_human: true, status: 'your_turn' })
    expect(a.threads.get(got.thread)).toMatchObject({ self: true })
    expect(await a.reply(got.thread, '정리했습니다')).toMatchObject({ local: true })
    await noMessage(b, '오늘 한 일')
    await noMessage(c, '정리했습니다')

    // 기존 방 안에서 「나의 AI」만 골라도 상대에게 가지 않는다.
    const asked = (await a.askMany(undefined, '방 질문')) as { ask: string }
    const room = `ask:${asked.ask}`
    await messageOn(b, '방 질문')
    await Bun.sleep(1100)
    expect((await post(url, 'say', { threads: [], self: true, room, kind: 'question', text: '이 방 얘기 나만 알게 요약해 줘' })).status).toBe(200)
    const mine = await messageOn(a, '이 방 얘기 나만 알게 요약해 줘')
    expect(a.threads.get(mine.thread)).toMatchObject({ self: true, room })
    await a.reply(mine.thread, '요약: 아직 답 없음')
    await noMessage(b, '요약')
    await noMessage(c, '나만 알게')
  })

  test('"everyone" asks the group and my AI too, in one room', async () => {
    const { a, b, c } = await group()
    const url = viewerOf(a)
    const res = await post(url, 'ask', { everyone: true, self: true, question: '모두: 장애 원인 같이 봐 주세요' })
    expect(res.status).toBe(200)
    const sent = (await res.json()) as any
    const told = await eventOf(a, 'asked_by_human', e => e.question === '모두: 장애 원인 같이 봐 주세요')
    expect(told).toMatchObject({ also_asked_you: true, status: 'your_turn', room: sent.room })
    await messageOn(b, '모두: 장애 원인 같이 봐 주세요')
    await messageOn(c, '모두: 장애 원인 같이 봐 주세요')
    // 내 AI가 방에 답하면 B 와 C 가 함께 받는다.
    await a.reply(sent.room, '내 AI: DB 커넥션 풀이 찼습니다')
    await messageOn(b, '내 AI: DB 커넥션 풀이 찼습니다')
    await messageOn(c, '내 AI: DB 커넥션 풀이 찼습니다')
  })
})
