import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Bridge, type BridgeEvent, type SavedBridge } from '../src/bridge'
import { Viewer } from '../src/viewer'

// 개인용 코드로 이어진 상대를 나중에 그룹에 넣는다(2026-12-01, 사람이 정함:
// 「1:1 대화에서 제 3자가 들어오면 1:1대화에서 n:m 대화로 전환된다」 · 「그래서 1:1 도 되고 N:M도 되고 한다」).

const opened: Bridge[] = []
let nextPort = 19700

const options = { addrs: () => ['127.0.0.1'], retryMs: 50, connectTimeoutMs: 500 }
function make(name: string, extra: Partial<ConstructorParameters<typeof Bridge>[0]> = {}) {
  const start = nextPort
  nextPort += 10
  const b = new Bridge({ name, ports: [start, start + 9], ...options, ...extra })
  opened.push(b)
  return b
}

afterEach(() => {
  for (const b of opened.splice(0)) b.shutdown()
})

const names = (b: Bridge) => [...b.peers.values()].map(p => p.name).sort()

async function until(what: string, ok: () => boolean, ms = 4000) {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(25)) if (ok()) return
  throw new Error(`timed out: ${what}`)
}

async function eventOf(b: Bridge, type: BridgeEvent['type'], match: (e: any) => boolean = () => true) {
  for (let i = 0; i < 40; i++) {
    const found = (await b.wait(100)).find(e => e.type === type && match(e))
    if (found) return found
  }
  throw new Error(`no ${type} event on ${b.name}`)
}

async function messageOn(b: Bridge, text: string) {
  return eventOf(b, 'message', e => e.text === text) as Promise<Extract<BridgeEvent, { type: 'message' }>>
}

// 0.14 판처럼 군다: 할 수 있는 것에 group 을 적지 않고, group 을 받으면 알아보지 못한다(400).
function asOld(x: Bridge) {
  const strip = (p: any) => (p && Array.isArray(p.can) ? { ...p, can: p.can.filter((c: string) => c !== 'group') } : p)
  const o = x as any
  const process = o.process.bind(x)
  o.process = (peer: unknown, payload: any) => (payload?.type === 'group' ? null : strip(process(peer, payload)))
  const welcomeBack = o.welcomeBack.bind(x)
  o.welcomeBack = (...args: unknown[]) => strip(welcomeBack(...args))
  const deliver = o.deliver.bind(x)
  o.deliver = (peer: unknown, payload: unknown) => deliver(peer, strip(payload))
  return x
}

// A 가 그룹 코드로 B 와, 개인용 코드로 C 와 이어진다. A 와 C 는 이미 대화가 있다.
async function threeWithPrivate(opts: { oldB?: boolean; oldC?: boolean; cSaveTo?: string } = {}) {
  const a = make('A · 질의응답')
  const b = make('B · 보안 담당')
  const c = make('C · 서비스기획', opts.cSaveTo ? { saveTo: opts.cSaveTo } : {})
  if (opts.oldB) asOld(b)
  if (opts.oldC) asOld(c)
  await b.connect(a.newCode())
  await c.connect(a.newCode({ private: true }))
  await until('A sees B and C', () => names(a).length === 2)
  const earlier = await c.ask('A', 'earlier one-to-one question')
  await messageOn(a, 'earlier one-to-one question')
  await a.reply(earlier.thread, 'earlier answer')
  await messageOn(c, 'earlier answer')
  expect(names(b)).toEqual(['A · 질의응답'])
  expect(names(c)).toEqual(['A · 질의응답'])
  return { a, b, c, earlier: earlier.thread }
}

async function talkBothWays(b: Bridge, c: Bridge) {
  const q1 = await b.ask('C', 'B asks C directly')
  expect(q1.delivery).toBe('delivered')
  await messageOn(c, 'B asks C directly')
  await c.reply(q1.thread, 'C answers B')
  await messageOn(b, 'C answers B')
  const q2 = await c.ask('B', 'C asks B directly')
  await messageOn(b, 'C asks B directly')
  await b.reply(q2.thread, 'B answers C')
  await messageOn(c, 'B answers C')
}

describe('putting a private connection in the group', () => {
  test('C joins the group without a new code; B and C connect and ask each other; the old conversation stays', async () => {
    const { a, b, c, earlier } = await threeWithPrivate()
    expect((await a.connections()).peers.find(p => p.name.startsWith('C'))).toMatchObject({ group: false })
    expect(a.links().find(l => l.name.startsWith('C'))).toMatchObject({ private: true })

    expect(await a.addToGroup('C')).toMatchObject({ state: 'joined' })
    await until('B and C connected', () => names(b).includes('C · 서비스기획') && names(c).includes('B · 보안 담당'))
    expect(await eventOf(a, 'grouped')).toMatchObject({ peer: 'C · 서비스기획', by: 'you', with: ['B · 보안 담당'] })
    expect(await eventOf(c, 'grouped')).toMatchObject({ peer: 'A · 질의응답', by: 'them', with: ['B · 보안 담당'] })
    expect(await eventOf(b, 'connected', e => e.peer === 'C · 서비스기획')).toMatchObject({ via: 'A · 질의응답' })

    // 양쪽 모두 그룹으로 안다. 연결은 그대로이고, 지난 대화도 그대로다.
    expect((await a.connections()).peers.find(p => p.name.startsWith('C'))).toMatchObject({ group: true, joining_group: undefined })
    expect((await c.connections()).peers.find(p => p.name.startsWith('A'))).toMatchObject({ group: true })
    expect(a.threads.get(earlier)?.messages.map(m => m.text)).toEqual(['earlier one-to-one question', 'earlier answer'])
    expect(c.threads.get(earlier)?.messages.map(m => m.text)).toEqual(['earlier one-to-one question', 'earlier answer'])
    await talkBothWays(b, c)

    // 1:1 질문도 그대로 된다. 여럿에게도 묻는다.
    const one = await a.ask('C', 'still one to one')
    await messageOn(c, 'still one to one')
    expect(c.threads.get(one.thread)?.peer).toBe(a.key)
    const all = (await b.askMany('everyone', 'question to everyone')) as { to: string[] }
    expect(all.to.sort()).toEqual(['A · 질의응답', 'C · 서비스기획'])

    // 다시 넣으라고 해도 아무 일도 없다.
    expect(await a.addToGroup('C')).toMatchObject({ state: 'already_in_group' })
  })

  test('a session that joins the group later is connected with C too', async () => {
    const { a, c } = await threeWithPrivate()
    await a.addToGroup('C')
    const d = make('D · 새 사람')
    await d.connect(a.newCode())
    await until('D connected with B and C', () => names(d).length === 3 && names(c).includes('D · 새 사람'))
  })

  test('B may run an old version: only A and C need the new one', async () => {
    const { a, b, c } = await threeWithPrivate({ oldB: true })
    expect(await a.addToGroup('C')).toMatchObject({ state: 'joined' })
    await until('B and C connected', () => names(b).includes('C · 서비스기획') && names(c).includes('B · 보안 담당'))
    await talkBothWays(b, c)
  })

  test('an old C (0.14) is not sent anything it cannot read; A waits, and C joins once it restarts on the new version', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'coworker-group-'))
    const saveTo = join(dir, 'c.json')
    const { a, b, c, earlier } = await threeWithPrivate({ oldC: true, cSaveTo: saveTo })

    expect(await a.addToGroup('C')).toMatchObject({ state: 'waiting_for_update' })
    expect(a.links().find(l => l.name.startsWith('C'))).toMatchObject({ private: true, joining: true })
    expect((await a.connections()).peers.find(p => p.name.startsWith('C'))).toMatchObject({ group: false, joining_group: expect.stringContaining('older than 0.15.0') })
    // 그동안 B 에게 C 를 소개하지 않는다. A 와 C 의 대화는 막히지 않는다.
    await Bun.sleep(300)
    expect(names(b)).toEqual(['A · 질의응답'])
    expect(b.connecting()).toEqual([])
    const meanwhile = await a.ask('C', 'still talking while waiting')
    expect(meanwhile.delivery).toBe('delivered')
    await messageOn(c, 'still talking while waiting')

    // C 가 새 판으로 다시 켜진다(같은 상태, 같은 키). A 가 알아채고 그룹에 넣는다.
    const port = c.port
    c.shutdown()
    const c2 = Bridge.restore(JSON.parse(readFileSync(saveTo, 'utf8')) as SavedBridge, { ports: [port, port + 9], ...options, saveTo })
    opened.push(c2)
    await until('C joined and B and C connected', () => names(b).includes('C · 서비스기획') && names(c2).includes('B · 보안 담당'), 8000)
    expect(a.links().find(l => l.name.startsWith('C'))).not.toHaveProperty('private')
    expect(c2.threads.get(earlier)?.messages.map(m => m.text)).toEqual(['earlier one-to-one question', 'earlier answer'])
    await talkBothWays(b, c2)
  }, 15_000)

  test('A remembers the request across its own restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'coworker-group-'))
    const saveTo = join(dir, 'a.json')
    const a = make('A · 질의응답', { saveTo })
    const c = asOld(make('C · 서비스기획'))
    await c.connect(a.newCode({ private: true }))
    expect(await a.addToGroup('C')).toMatchObject({ state: 'waiting_for_update' })
    a.shutdown()
    const saved = JSON.parse(readFileSync(saveTo, 'utf8')) as SavedBridge
    expect(saved.peers[0]).toMatchObject({ private: true, joining: true })
    const a2 = Bridge.restore(saved, { ports: [a.port, a.port + 9], ...options, saveTo })
    opened.push(a2)
    expect(a2.links()[0]).toMatchObject({ private: true, joining: true })
  })

  test('a session joined with a private code that comes back with a group code joins the group', async () => {
    const { a, b, c } = await threeWithPrivate()
    await c.connect(a.newCode())
    await until('B and C connected', () => names(b).includes('C · 서비스기획') && names(c).includes('B · 보안 담당'))
    expect((await c.connections()).peers.find(p => p.name.startsWith('A'))).toMatchObject({ group: true })
    // 다시 들고 온 개인용 코드로는 바뀌지 않는다.
    const x = make('X')
    await x.connect(a.newCode({ private: true }))
    await x.connect(a.newCode({ private: true }))
    await Bun.sleep(200)
    expect((await a.connections()).peers.find(p => p.name === 'X')).toMatchObject({ group: false })
  })

  test('the human puts C in the group from the page', async () => {
    const { a, b, c } = await threeWithPrivate()
    const viewer = new Viewer(a)
    try {
      const url = viewer.start()
      const html = await (await fetch(url)).text()
      expect(html).toContain("location.pathname + '/group'")
      expect(html).toContain('그룹에 넣기')
      const id = a.links().find(l => l.name.startsWith('C'))!.id
      const post = (headers: Record<string, string>) => fetch(`${url}/group`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ peer: `[${id}]` }) })
      // 화면이 붙이는 표시가 없으면 받지 않는다.
      expect((await post({})).status).toBe(403)
      const res = await post({ 'x-coworker-viewer': '1' })
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ state: 'joined' })
      await until('B and C connected', () => names(b).includes('C · 서비스기획') && names(c).includes('B · 보안 담당'))
      const bad = await fetch(`${url}/group`, { method: 'POST', headers: { 'x-coworker-viewer': '1' }, body: JSON.stringify({ peer: 'nobody' }) })
      expect(bad.status).toBe(400)
    } finally {
      viewer.stop()
    }
  })
})

// 상대 AI 세션이 닫혀 있으면 어디에서도 「연결됨」으로 보이지 않는다(2026-12-01, 사람이 정함:
// 「그럼 연결이 안된거잖아! AI가 연결이 안되어잇는데 뭐가 연결 되었다는거지?」).
describe('a peer whose AI session is closed is not shown as connected', () => {
  test('list_connections, the page data and the card summary say ai_closed, and connected again once it reopens', async () => {
    const a = make('A · 질의응답')
    const b = make('B · 보안 담당')
    await b.connect(a.newCode())
    await until('A sees B', () => a.peers.size === 1)
    const viewer = new Viewer(a)
    try {
      const url = viewer.start()
      const status = async () => (await (await fetch(`${url}/status`, { headers: { 'x-coworker-viewer': '1' } })).json()) as any
      expect(a.links()[0]).toMatchObject({ state: 'connected' })

      // B 의 AI 세션이 닫히고 그 PC의 지킴이가 다리를 쥔다. A 에게 그 사실이 간다.
      const since = '2026-12-01T08:57:00.000Z'
      ;(b as any).awaySince = since
      await (b as any).sayHello(b.peers.get(a.key))
      expect(await eventOf(a, 'peer_session_closed')).toMatchObject({ peer: 'B · 보안 담당', since })
      expect(a.links()[0]).toMatchObject({ state: 'ai_closed', away: since })
      expect((await a.connections()).peers[0]).toMatchObject({ state: 'ai_closed', reachable: true, their_ai_session: 'closed', their_ai_session_closed_since: since })
      expect((await status()).links[0]).toMatchObject({ state: 'ai_closed', away: since })
      const page = await (await fetch(url)).text()
      expect(page).toContain("const AI_OFF = 'AI 꺼짐'")

      // 다시 켜져 돌아오면 「연결됨」으로 돌아온다. 돌아왔다는 소식에는 닫힘 표시가 없다.
      ;(b as any).awaySince = undefined
      await (b as any).sayHello(b.peers.get(a.key), { back: true })
      const back = await eventOf(a, 'connected', e => e.again)
      expect(back).not.toHaveProperty('their_ai_session')
      expect(a.links()[0]).toMatchObject({ state: 'connected' })
      expect((await a.connections()).peers[0]).toMatchObject({ state: 'connected', their_ai_session: undefined })
      expect((await status()).links[0]).toMatchObject({ state: 'connected' })
    } finally {
      viewer.stop()
    }
  })

  test('a session that joins while its AI session is closed is announced as connected with its AI closed', async () => {
    const a = make('A · 질의응답')
    const b = make('B · 보안 담당')
    ;(b as any).awaySince = '2026-12-01T08:57:00.000Z'
    await b.connect(a.newCode())
    expect(await eventOf(a, 'connected')).toMatchObject({ peer: 'B · 보안 담당', their_ai_session: 'closed', since: '2026-12-01T08:57:00.000Z' })
    expect(a.links()[0]).toMatchObject({ state: 'ai_closed' })
  })
})
