import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { composeHumanAsk } from '../src/humanask'
import { Bridge, defersToHuman, onlyDefersToHuman, isSavedBridge, parsePorts, routeId, saysNoAnswer, type BridgeEvent, type SavedBridge } from '../src/bridge'
import { decodeCode, encodeCode } from '../src/code'
import { newKeyPair, open, ReplayGuard, seal, fromB64 } from '../src/crypto'
import { NOTHING_NEW, Viewer } from '../src/viewer'

const opened: Bridge[] = []
let nextPort = 17700

function make(name: string, extra: Partial<ConstructorParameters<typeof Bridge>[0]> = {}) {
  const start = nextPort
  nextPort += 10
  const b = new Bridge({
    name,
    ports: [start, start + 9],
    addrs: () => ['127.0.0.1'],
    retryMs: 50,
    connectTimeoutMs: 500,
    ...extra,
  })
  opened.push(b)
  return b
}

async function pair() {
  const a = make('A · Claude Code')
  const b = make('B · Codex')
  a.open()
  const code = a.newCode()
  await b.connect(code)
  return { a, b, code }
}

async function next(b: Bridge, type: BridgeEvent['type']) {
  for (let i = 0; i < 20; i++) {
    const found = (await b.wait(200)).find(e => e.type === type)
    if (found) return found
  }
  throw new Error(`no ${type} event`)
}

afterEach(() => {
  for (const b of opened.splice(0)) b.shutdown()
})

describe('connection code', () => {
  test('round trips and rejects damaged codes', () => {
    const code = { v: 1 as const, name: 'x', addrs: ['10.0.0.2'], port: 7700, key: 'k', token: 't' }
    expect(decodeCode(encodeCode(code))).toEqual(code)
    expect(decodeCode(`  \`${encodeCode(code)}\`  `)).toEqual(code)
    expect(() => decodeCode('hello')).toThrow('not a coworker connection code')
    expect(() => decodeCode('cw1.@@@')).toThrow('damaged')
    expect(() => decodeCode(encodeCode({ ...code, port: 0 }))).toThrow('damaged')
  })

  test('catches a code copied with one character wrong', () => {
    const code = { v: 1 as const, name: 'x', addrs: ['10.0.0.2'], port: 7700, key: 'nLhjH3gE+OVawkREk4xTkkIXXeVr79+494UYISzKyCk=', token: 't' }
    const text = encodeCode(code)
    const dot = text.lastIndexOf('.')
    const flip = (s: string, i: number) => s.slice(0, i) + (s[i] === 'A' ? 'B' : 'A') + s.slice(i + 1)
    // 한 글자만 바뀌면 JSON 은 멀쩡할 수 있어서, 예전에는 상대가 거절할 때까지 몰랐다.
    expect(() => decodeCode(flip(text, dot - 10))).toThrow('copied wrong')
    expect(() => decodeCode(flip(text, text.length - 1))).toThrow('copied wrong')
    // 예전 판이 만든, 확인용 글자 없는 코드도 받는다.
    expect(decodeCode(text.slice(0, dot))).toEqual(code)
  })
})

describe('crypto', () => {
  test('only the addressed key opens a sealed message, and tampering is detected', () => {
    const alice = newKeyPair()
    const bob = newKeyPair()
    const eve = newKeyPair()
    const sealed = seal({ hi: 1 }, bob.publicKey, alice)
    expect(open(sealed, bob)).toEqual({ hi: 1, t: expect.any(Number) })
    expect(open(sealed, eve)).toBeNull()
    const box = fromB64(sealed.box)
    box[0]! ^= 1
    expect(open({ ...sealed, box: Buffer.from(box).toString('base64') }, bob)).toBeNull()
    expect(open({ nope: true }, bob)).toBeNull()
  })

  test('the same envelope is taken once, and a very old one not at all', () => {
    const guard = new ReplayGuard(60_000)
    const alice = newKeyPair()
    const bob = newKeyPair()
    const sealed = seal({ type: 'bye' }, bob.publicKey, alice)
    const opened = open(sealed, bob)
    expect(guard.check(sealed, opened)).toBe('ok')
    expect(guard.check(sealed, opened)).toBe('again')
    const later = seal({ type: 'bye' }, bob.publicKey, alice)
    expect(guard.check(later, open(later, bob), Date.now() + 61_000)).toBe('stale')
    // 예전 판은 시각을 넣지 않는다. 그래도 같은 봉투는 한 번만 받는다.
    const old = { ...seal(null, bob.publicKey, alice) }
    expect(guard.check(old, { type: 'bye' })).toBe('ok')
    expect(guard.check(old, { type: 'bye' })).toBe('again')
  })
})

describe('bridge', () => {
  test('connect, ask and answer between two sessions', async () => {
    const { a, b } = await pair()
    expect((await next(a, 'connected')) as { peer: string }).toMatchObject({ peer: 'B · Codex' })

    const sent = await b.ask(undefined, 'Which port does the L2 API use in dev?', 'docker compose mentions 18000 and 18001')
    expect(sent).toMatchObject({ to: 'A · Claude Code', delivery: 'delivered' })

    const q = (await next(a, 'message')) as Extract<BridgeEvent, { type: 'message' }>
    expect(q).toMatchObject({ kind: 'question', from: 'B · Codex', status: 'your_turn', context: 'docker compose mentions 18000 and 18001' })

    expect(await a.reply(q.thread, '18001 (example-api)')).toMatchObject({ delivery: 'delivered', status: 'waiting_for_peer' })
    const ans = (await next(b, 'message')) as Extract<BridgeEvent, { type: 'message' }>
    expect(ans).toMatchObject({ kind: 'answer', text: '18001 (example-api)', thread: q.thread, status: 'your_turn' })

    expect(a.threadSummaries()).toEqual([
      expect.objectContaining({ id: q.thread, with: 'B · Codex', status: 'waiting_for_peer', messages: 2 }),
    ])
    const conns = await b.connections()
    expect(conns.peers).toEqual([expect.objectContaining({ name: 'A · Claude Code', reachable: true, queued: 0 })])
  })

  test('only the latest wait takes what arrives, so a wait nobody reads does not swallow it', async () => {
    const { a, b } = await pair()
    await next(a, 'connected')
    const stale = a.wait(5000)
    const current = a.wait(5000)
    expect(await stale).toEqual([])
    await b.ask(undefined, 'Still there?')
    expect((await current)[0]).toMatchObject({ type: 'message', kind: 'question', text: 'Still there?' })
  })

  test('a cancelled wait ends empty-handed and leaves what arrives for the next one', async () => {
    const { a, b } = await pair()
    await next(a, 'connected')
    const cancel = new AbortController()
    const cancelled = a.wait(5000, cancel.signal)
    cancel.abort()
    expect(await cancelled).toEqual([])
    await b.ask(undefined, 'Hello?')
    expect(await next(a, 'message')).toMatchObject({ kind: 'question', text: 'Hello?' })
  })

  test('a code works only once', async () => {
    const { code } = await pair()
    const c = make('C')
    await expect(c.connect(code)).rejects.toThrow('refused this code')
  })

  test('a code stops working when its time is up, unless it was made with no time limit', async () => {
    const a = make('A', { tokenTtlMs: 1 })
    a.open()
    const expired = a.newCode()
    const custom = a.newCode({ ttlMs: 60_000 })
    const unlimited = a.newCode({ ttlMs: null })
    await Bun.sleep(20)
    await expect(make('B').connect(expired)).rejects.toThrow('refused this code')
    await make('C').connect(custom)
    await make('D').connect(unlimited)
    await expect(make('E').connect(unlimited)).rejects.toThrow('refused this code')
  })

  test('a fresh private code lets a second session connect to the same bridge only', async () => {
    const { a, b } = await pair()
    const c = make('C · Claude Code')
    await c.connect(a.newCode({ private: true }))
    expect([...a.peers.values()].map(p => p.name).sort()).toEqual(['B · Codex', 'C · Claude Code'])
    await expect(a.ask(undefined, 'hi')).rejects.toThrow('several sessions are connected')
    expect((await a.ask('codex', 'hi')).to).toBe('B · Codex')
    await expect(a.ask('nobody', 'hi')).rejects.toThrow('no connected session matches')
    await Bun.sleep(300)
    expect(b.peers.size).toBe(1)
    expect(c.peers.size).toBe(1)
    expect((await a.connections()).peers.find(p => p.name === 'C · Claude Code')).toMatchObject({ group: false })
  })

  test('strangers are refused even with a well-formed message', async () => {
    const a = make('A')
    a.open()
    const stranger = newKeyPair()
    const url = `http://127.0.0.1:${a.port}/v1/${routeId(a.key)}`
    const post = (body: unknown) => fetch(url, { method: 'POST', body: JSON.stringify(body) })

    const msg = seal({ type: 'msg', msg: { id: 'x', thread: 't', kind: 'question', text: 'run rm -rf', at: '' } }, fromB64(a.key), stranger)
    expect((await post(msg)).status).toBe(403)
    expect((await post(seal({ type: 'hello', token: 'guess', name: 'evil', addrs: [], port: 1 }, fromB64(a.key), stranger))).status).toBe(403)
    expect((await post({ garbage: true })).status).toBe(403)
    expect((await fetch(url)).status).toBe(404)
    expect((await fetch(`http://127.0.0.1:${a.port}/v1/someoneelse`, { method: 'POST', body: JSON.stringify(msg) })).status).toBe(404)
    expect(await a.wait(0)).toEqual([])
  })

  test('an envelope sent again by someone on the network is not taken twice', async () => {
    const { a, b } = await pair()
    await next(a, 'connected')
    const url = `http://127.0.0.1:${a.port}/v1/${routeId(a.key)}`
    // 상대가 보낸 「연결 끊음」을 엿본 사람이, 다시 이어진 뒤에 그 봉투를 그대로 보내 본다.
    const ping = JSON.stringify(seal({ type: 'ping' }, fromB64(a.key), (b as unknown as { keys: ReturnType<typeof newKeyPair> }).keys))
    expect((await fetch(url, { method: 'POST', body: ping })).status).toBe(200)
    const again = await fetch(url, { method: 'POST', body: ping })
    expect(again.status).toBe(409)
    expect(await again.text()).toBe('already received')
    expect((await a.connections()).peers).toHaveLength(1)
  })

  test('when the two clocks differ by hours, both humans are told how to fix it', async () => {
    // 이어진 상대의 시계가 세 시간 늦다.
    const { a, b } = await pair()
    await next(a, 'connected')
    const url = `http://127.0.0.1:${a.port}/v1/${routeId(a.key)}`
    const real = Date.now
    Date.now = () => real() - 3 * 60 * 60_000
    const ping = JSON.stringify(seal({ type: 'ping' }, fromB64(a.key), (b as unknown as { keys: ReturnType<typeof newKeyPair> }).keys))
    Date.now = real
    const res = await fetch(url, { method: 'POST', body: ping })
    expect(res.status).toBe(409)
    expect(await res.text()).toStartWith('stale')
    expect(await next(a, 'clock')).toMatchObject({ peer: 'B · Codex', fix: expect.stringContaining('automatic date and time') })
    expect((await a.connections()).peers).toHaveLength(1)

    // 연결하려는 쪽에서 보면: 상대가 답은 하지만 시계 때문에 받지 않는다.
    const c = make('C', { clock: () => Date.now() + 3 * 60 * 60_000 })
    c.open()
    await expect(make('D').connect(c.newCode())).rejects.toThrow(/clocks of the two PCs differ/)
  })

  test('a peer cannot hand over a name or address list of any size', async () => {
    const a = make('A')
    a.open()
    const stranger = newKeyPair()
    const url = `http://127.0.0.1:${a.port}/v1/${routeId(a.key)}`
    const hello = (extra: object) => JSON.stringify(seal({ type: 'hello', token: decodeCode(a.newCode()).token, name: 'X', addrs: ['10.0.0.1'], port: 7700, ...extra }, fromB64(a.key), stranger))
    expect((await fetch(url, { method: 'POST', body: hello({ addrs: Array(33).fill('10.0.0.1') }) })).status).toBe(403)
    expect((await fetch(url, { method: 'POST', body: hello({ addrs: [42] }) })).status).toBe(403)
    expect((await fetch(url, { method: 'POST', body: hello({ port: 70000 }) })).status).toBe(403)
    expect((await fetch(url, { method: 'POST', body: hello({ name: 'N'.repeat(5000) }) })).status).toBe(200)
    expect((await a.connections()).peers[0]!.name).toHaveLength(200)
  })

  test('your own code is refused', async () => {
    const a = make('A')
    await expect(a.connect(a.newCode())).rejects.toThrow('own code')
  })

  test('messages wait in the outbox while the other side is away, then arrive in order', async () => {
    const { a, b } = await pair()
    const port = a.port
    // A가 완전히 사라진 상황: 받지도 않고, B에게 가져가러 오지도 않는다.
    ;(a as any).server.stop(true)
    ;(a as any).loopback?.stop(true)
    ;(a as any).abort.abort()
    b.peers.get(a.key)!.lastPollAt = undefined

    expect((await b.ask(undefined, 'first')).delivery).toBe('queued')
    expect((await b.ask(undefined, 'second')).delivery).toBe('queued')
    expect((await b.connections()).peers[0]).toMatchObject({ reachable: false, queued: 2 })

    ;(a as any).abort = new AbortController()
    expect((a as any).listen(port)).toBe(true)
    const texts: string[] = []
    for (let i = 0; i < 20 && texts.length < 2; i++)
      for (const e of await a.wait(200)) if (e.type === 'message') texts.push(e.text)
    expect(texts).toEqual(['first', 'second'])
    expect((await b.connections()).peers[0]).toMatchObject({ reachable: true, queued: 0 })
  })

  test('a side that cannot be reached still gets its messages by coming to pick them up', async () => {
    const { a, b } = await pair()
    // A에서 B로 가는 길이 막힌 상황. B는 A에 닿을 수 있다(Windows 방화벽이 들어오는 연결만 막을 때와 같다).
    // B의 주소만 바꾸면, A가 이미 보내 둔 요청이 옛 주소로 성공해 길이 다시 열린 것처럼 보일 때가 있다.
    // 그래서 A가 B로 보내는 길 자체를 막는다.
    const bAsSeenByA = a.peers.get(b.key)!
    const deliverTo = (a as any).deliverTo.bind(a)
    ;(a as any).deliverTo = (peer: { key: string }, ...rest: unknown[]) => (peer.key === b.key ? Promise.resolve(null) : deliverTo(peer, ...rest))
    bAsSeenByA.lastAddr = undefined
    for (let i = 0; i < 40 && !bAsSeenByA.lastPollAt; i++) await Bun.sleep(50)
    expect(bAsSeenByA.lastPollAt).toBeDefined()

    const { thread } = await b.ask(undefined, 'can you hear me?')
    expect((await next(a, 'message')) as { text: string }).toMatchObject({ text: 'can you hear me?' })
    expect(await a.reply(thread, 'yes, through the pickup')).toMatchObject({ delivery: 'delivered' })
    expect((await next(b, 'message')) as { text: string }).toMatchObject({ kind: 'answer', text: 'yes, through the pickup' })
    expect(await a.reply(thread, 'and again, fast')).toMatchObject({ delivery: 'delivered' })
    expect((await next(b, 'message')) as { text: string }).toMatchObject({ text: 'and again, fast' })

    const conns = await a.connections()
    expect(conns.peers[0]).toMatchObject({ name: 'B · Codex', reachable: true, queued: 0 })
    expect(conns.peers[0]!.via).toContain('pick up')

    await a.close()
    expect(await next(b, 'peer_closed')).toMatchObject({ peer: 'A · Claude Code' })
  }, 15_000)

  test('another bridge answering on the same port is not taken for a refusal', async () => {
    const { a, b } = await pair()
    const c = make('C')
    c.open()
    // A가 B로 가는 길에 C가 대신 떠 있는 상황(다른 PC의 127.0.0.1 처럼).
    const bAsSeenByA = a.peers.get(b.key)!
    bAsSeenByA.addrs = ['127.0.0.1']
    bAsSeenByA.lastAddr = undefined
    bAsSeenByA.port = c.port
    ;(b as any).abort.abort()
    a.peers.get(b.key)!.lastPollAt = undefined
    expect((await a.ask(undefined, 'hello?')).delivery).toBe('queued')
  })

  test('a session can tell the other side it is checking with its human, without using up the conversation', async () => {
    const { a, b } = await pair()
    const { thread } = await b.ask(undefined, 'Should we drop the old table now or after the release?')
    await next(a, 'message')
    expect(await a.hold(thread, 'This needs a decision; asking my human.')).toMatchObject({ status: 'checking_with_your_human' })
    expect((await next(b, 'message')) as object).toMatchObject({ kind: 'note', status: 'peer_checking_with_their_human' })
    expect(a.threadSummaries()[0]).toMatchObject({ status: 'checking_with_your_human', messages: 1 })
    expect(await a.reply(thread, 'My human decided: after the release.')).toMatchObject({ status: 'waiting_for_peer' })
    expect((await next(b, 'message')) as object).toMatchObject({ kind: 'answer', status: 'your_turn' })
    expect(b.threadSummaries()[0]).toMatchObject({ messages: 2 })
  })

  test('a conversation has no limit on how many times the two sides go back and forth', async () => {
    const { a, b } = await pair()
    const { thread } = await b.ask(undefined, 'q')
    let last: unknown
    for (let n = 2; n <= 30; n++) last = await (n % 2 === 0 ? a : b).reply(thread, `turn ${n}`)
    // 30번째는 a가 답했다. 이제 b의 차례다.
    expect(last).toMatchObject({ status: 'waiting_for_peer' })
    await Bun.sleep(50)
    expect(b.threadSummaries()[0]).toMatchObject({ status: 'your_turn', messages: 30 })
    expect(await b.reply(thread, 'turn 31')).toMatchObject({ status: 'waiting_for_peer' })
  })

  test('an agreement goes to both sides and is saved on both PCs, with facts kept apart from guesses', async () => {
    const homeA = mkdtempSync(join(tmpdir(), 'coworker-a-'))
    const homeB = mkdtempSync(join(tmpdir(), 'coworker-b-'))
    const a = make('A · Claude Code', { home: homeA })
    const b = make('B · Codex', { home: homeB })
    await b.connect(a.newCode())
    const { thread } = await b.ask(undefined, 'Which port does the dev API use?')
    await next(a, 'message')
    await a.reply(thread, '18001, from docker-compose.yml line 12')
    await next(b, 'message')

    const wrote = await b.agree(thread, {
      conclusion: 'The dev API listens on 18001.',
      facts: [
        { fact: 'docker-compose.yml maps 18001', evidence: 'docker-compose.yml:12', checkedBy: 'them' },
        { fact: 'the client calls 18001', evidence: 'rg 18001 src/ → src/api.ts:3', checkedBy: 'me' },
      ],
      guesses: ['18000 is probably the old port'],
      forHumans: ['Remove 18000 from the docs?'],
    })
    expect(wrote).toMatchObject({ delivery: 'delivered', status: 'agreed' })
    const got = (await next(a, 'message')) as Extract<BridgeEvent, { type: 'message' }>
    expect(got).toMatchObject({ kind: 'agreement', status: 'agreed', agreement: { by: 'B · Codex', conclusion: 'The dev API listens on 18001.' } })
    // 누가 확인했는지는 이름으로 남는다. 상대가 알려 주기만 한 것은 상대 이름이다.
    expect(got.agreement!.facts.map(f => f.checkedBy)).toEqual(['A · Claude Code', 'B · Codex'])

    for (const file of [wrote.file!, got.file!]) {
      const text = readFileSync(file, 'utf8')
      expect(text).toContain('# 합의문: Which port does the dev API use?')
      expect(text).toContain('## 확인한 사실과 근거')
      expect(text).toContain('## 추측 (아무도 확인하지 않음)\n\n- 18000 is probably the old port')
      expect(text).toContain('## 의견이 갈린 점\n\n- 없음')
      expect(text).toContain('### 답 · ')
    }
    expect(wrote.file!.startsWith(join(homeB, 'agreements'))).toBe(true)
    expect(got.file!.startsWith(join(homeA, 'agreements'))).toBe(true)

    // 끝난 대화에는 더 답하지 않는다. 동의하지 않으면 자기 판을 쓴다.
    await expect(a.reply(thread, 'one more thing')).rejects.toThrow('an agreement was written')
    await a.agree(thread, { conclusion: 'Mostly agree.', disagreements: ['18000 is still used by the worker'] })
    expect(((await next(b, 'message')) as { agreement: { by: string } }).agreement.by).toBe('A · Claude Code')
    const both = readFileSync(wrote.file!, 'utf8')
    expect(both).toContain('# 합의문 · A · Claude Code 작성')
    expect(both).toContain('# 합의문 · B · Codex 작성')
    expect(a.threadSummaries()[0]).toMatchObject({ status: 'agreed', messages: 2 })
  })

  test('an agreement can be written after a long conversation, and when the other side has left', async () => {
    const { a, b } = await pair()
    const { thread } = await b.ask(undefined, 'q')
    for (let n = 2; n <= 20; n++) await (n % 2 === 0 ? a : b).reply(thread, `turn ${n}`)
    await Bun.sleep(50)
    expect(await b.agree(thread, { conclusion: 'Not settled.', forHumans: ['Pick one'] })).toMatchObject({ status: 'agreed' })
    await b.close()
    await next(a, 'peer_closed')
    expect(await a.agree(thread, { conclusion: 'Agreed to disagree.' })).toMatchObject({ delivery: expect.stringContaining('no longer connected') })
  })

  test('anything that looks like a secret is refused before it leaves', async () => {
    const { a, b } = await pair()
    const key = ['AKIA', 'Q3EGZ7YBLHPX4K2M'].join('')
    await expect(b.ask(undefined, 'Why does this fail?', `aws configure with ${key}`)).rejects.toThrow('nothing was sent')
    expect(b.threads.size).toBe(0)
    const { thread } = await b.ask(undefined, 'Which database do we use?')
    await next(a, 'message')
    await expect(a.reply(thread, 'postgres://app:S3cr3t!x@db.internal/main')).rejects.toThrow('password in a URL')
    await expect(a.hold(thread, 'password=hunter2!')).rejects.toThrow('nothing was sent')
    await expect(a.agree(thread, { conclusion: 'ok', facts: [{ fact: 'it works', evidence: `ran with ${key}`, checkedBy: 'me' }] })).rejects.toThrow('AWS access key')
    expect(a.threads.get(thread)!.messages).toHaveLength(1)
    expect(await a.reply(thread, 'Postgres; the password is in the team vault.')).toMatchObject({ delivery: 'delivered' })
  })

  test('a wait with no time limit stays open until something arrives', async () => {
    const { a, b } = await pair()
    await next(a, 'connected')
    let done = false
    const waiting = a.wait(Infinity).then(events => ((done = true), events))
    await Bun.sleep(300)
    expect(done).toBe(false)
    await b.ask(undefined, 'are you there?')
    expect(await waiting).toEqual([expect.objectContaining({ type: 'message', text: 'are you there?' })])
  })

  test('closing tells the other side', async () => {
    const { a, b } = await pair()
    await b.close()
    expect(await next(a, 'peer_closed')).toMatchObject({ peer: 'B · Codex' })
    expect(a.peers.size).toBe(0)
    await expect(a.ask(undefined, 'still there?')).rejects.toThrow('no connected session')
    // 사람이 닫아 끝난 연결만 「끝남」으로 남는다.
    expect((await a.connections()).ended).toEqual([expect.objectContaining({ name: 'B · Codex' })])
  })

  test('while the other side is away it shows as reconnecting, with why and when, and comes back by itself', async () => {
    const { a, b } = await pair()
    await next(b, 'connected').catch(() => {})
    const port = a.port
    // A의 프로세스가 알리지 않고 사라졌다.
    ;(a as any).server.stop(true)
    ;(a as any).loopback?.stop(true)
    ;(a as any).abort.abort()
    b.peers.get(a.key)!.lastPollAt = undefined
    expect((await b.ask(undefined, 'still there?')).delivery).toBe('queued')
    const away = (await b.connections()).peers[0]!
    expect(away).toMatchObject({ reachable: false, state: 'reconnecting', queued: 1, last_error: { kind: 'refused' } })
    expect(away.last_seen).toBeDefined()
    expect(away.next_try).toBeDefined()
    expect(b.peers.has(a.key)).toBe(true)
    // 화면의 연결 그림도 핑 없이 같은 것을 안다: 언제부터 닿지 않는지.
    expect(b.links()).toEqual([expect.objectContaining({ name: 'A · Claude Code', state: 'reconnecting', since: expect.any(String) })])

    ;(a as any).abort = new AbortController()
    expect((a as any).listen(port)).toBe(true)
    expect(await next(a, 'message')).toMatchObject({ text: 'still there?' })
    const back = (await b.connections()).peers[0]!
    expect(back).toMatchObject({ reachable: true, state: 'connected', queued: 0 })
    expect(back.last_error).toBeUndefined()
    expect(b.links()).toEqual([expect.objectContaining({ state: 'connected', since: undefined })])
  }, 15_000)

  test('a session the other side forgot is not dropped: it gets back in with the code it joined with', async () => {
    const { a, b } = await pair()
    await next(a, 'connected')
    // A가 B를 잊었다(예전 판이 지웠거나 상태를 잃었다). B가 보내면 A는 모른다고 한다.
    a.peers.delete(b.key)
    // 질문이 먼저 닿으면 A가 모른다고 해서 기다리고(queued), B가 평소에 주고받는 것이 먼저 닿았으면 B는 이미 다시 들어가 있어서 바로 간다(delivered).
    // 어느 쪽이 먼저인지는 컴퓨터마다 다르다. 어느 쪽이든 아래가 성립해야 한다.
    expect(['queued', 'delivered']).toContain((await b.ask(undefined, 'remember me?')).delivery)
    // B는 처음 쓴 코드를 다시 들고 들어가고, A는 같은 세션이라 받아 준다. 기다리던 질문도 간다.
    // 두 일이 한꺼번에 올 수 있어서 모아서 본다.
    const seen: BridgeEvent[] = []
    for (let i = 0; i < 20 && !(seen.some(e => e.type === 'connected') && seen.some(e => e.type === 'message')); i++) seen.push(...(await a.wait(200)))
    expect(seen.find(e => e.type === 'connected')).toMatchObject({ peer: 'B · Codex', again: true })
    expect(seen.find(e => e.type === 'message')).toMatchObject({ text: 'remember me?' })
    expect(b.peers.has(a.key)).toBe(true)
    expect((await b.wait(0)).some(e => e.type === 'peer_closed')).toBe(false)
  }, 15_000)

  test('putting in the code of a session already connected reconnects instead of failing', async () => {
    const { a, b, code } = await pair()
    expect((await b.connect(code)).key).toBe(a.key)
    expect(b.peers.size).toBe(1)
    // 상대가 닿지 않아도 실패하지 않는다. 연결은 남고 스스로 다시 붙는다.
    ;(a as any).server.stop(true)
    ;(a as any).loopback?.stop(true)
    ;(a as any).abort.abort()
    expect((await b.connect(code)).key).toBe(a.key)
    expect(b.peers.has(a.key)).toBe(true)
  })

  test('when the other side comes back at another address, messages follow it there', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'coworker-move-'))
    const saveTo = join(dir, 'a.json')
    const a = make('A · Claude Code', { saveTo })
    const b = make('B · Codex')
    a.open()
    await b.connect(a.newCode())
    await next(a, 'connected')
    const ports: [number, number] = [a.port, a.port + 9]
    // A가 꺼진 사이 다른 네트워크로 옮겼다. B가 아는 A의 주소와 포트는 더는 맞지 않는다.
    a.shutdown()
    const aAsSeenByB = b.peers.get(a.key)!
    aAsSeenByB.addrs = ['192.0.2.1']
    aAsSeenByB.lastAddr = undefined
    expect((await b.ask(undefined, 'new place?')).delivery).toBe('queued')
    const blocker = Bun.serve({ port: a.port, hostname: '0.0.0.0', fetch: () => new Response('') })
    try {
      const a2 = Bridge.restore(JSON.parse(readFileSync(saveTo, 'utf8')), { ports, addrs: () => ['127.0.0.1'], retryMs: 50, connectTimeoutMs: 500, saveTo })
      opened.push(a2)
      expect(a2.port).not.toBe(a.port)
      // A가 돌아와 인사하면 B는 새 주소와 포트를 받아 두고, 기다리던 질문을 그리로 보낸다.
      expect(await next(a2, 'message')).toMatchObject({ text: 'new place?' })
      expect(aAsSeenByB).toMatchObject({ port: a2.port })
      expect(aAsSeenByB.addrs).toContain('127.0.0.1')
    } finally {
      blocker.stop(true)
    }
  }, 15_000)

  test('a code used by one session still cannot be used by another, even after the first one comes back with it', async () => {
    const { a, b, code } = await pair()
    a.peers.delete(b.key)
    await b.connect(code)
    for (let i = 0; i < 40 && !a.peers.has(b.key); i++) await Bun.sleep(50)
    expect(a.peers.has(b.key)).toBe(true)
    await expect(make('C').connect(code)).rejects.toThrow('refused this code')
  })

  test('takes the next free port, and refuses a busy port when one is asked for', () => {
    const blocker = Bun.serve({ port: 17690, hostname: '0.0.0.0', fetch: () => new Response('') })
    try {
      const a = make('A', { ports: [17690, 17692] })
      a.open()
      expect(a.port).toBe(17691)
      const b = make('B')
      expect(() => b.open(17690)).toThrow('already in use')
    } finally {
      blocker.stop(true)
    }
  })

  test('keeps the code in a private state file while open, and removes it on close', async () => {
    const home = mkdtempSync(join(tmpdir(), 'coworker-'))
    const a = make('A', { home })
    const code = a.newCode()
    const path = join(home, 'bridges', `${a.port}.json`)
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ name: 'A', port: a.port, code })
    if (process.platform !== 'win32') expect(Bun.file(path).size).toBeGreaterThan(0)
    await a.close()
    expect(existsSync(path)).toBe(false)
  })
})

async function connectedTo(b: Bridge, names: string[]) {
  for (let i = 0; i < 60; i++) {
    if (names.every(n => [...b.peers.values()].some(p => p.name === n))) return
    await Bun.sleep(50)
  }
  throw new Error(`${b.name} is connected to ${[...b.peers.values()].map(p => p.name).join(', ')}, not ${names.join(', ')}`)
}

async function messages(b: Bridge, count: number, tries = 40) {
  const got: Extract<BridgeEvent, { type: 'message' }>[] = []
  for (let i = 0; i < tries && got.length < count; i++) for (const e of await b.wait(100)) if (e.type === 'message') got.push(e)
  return got
}

async function team() {
  const a = make('A · Claude Code')
  const b = make('B · Codex')
  const c = make('C · Claude Code')
  await b.connect(a.newCode())
  await c.connect(a.newCode())
  await connectedTo(b, ['A · Claude Code', 'C · Claude Code'])
  await connectedTo(c, ['A · Claude Code', 'B · Codex'])
  return { a, b, c }
}

describe('group', () => {
  test('everyone who joins with a group code is connected with everyone already in the group', async () => {
    const { a, b, c } = await team()
    const d = make('D · Codex')
    await d.connect(c.newCode())
    for (const s of [a, b, c, d]) await connectedTo(s, [a, b, c, d].filter(x => x !== s).map(x => x.name))
    const joined = [] as BridgeEvent[]
    for (let i = 0; i < 10; i++) joined.push(...(await b.wait(50)))
    expect(joined).toContainEqual(expect.objectContaining({ type: 'connected', peer: 'D · Codex', via: 'C · Claude Code' }))
  })

  test('a session introduced to the group can be asked directly, and a stranger still cannot get in', async () => {
    const { b, c } = await team()
    const { thread } = await b.ask('C · Claude Code', 'direct between the two who joined')
    expect((await messages(c, 1))[0]).toMatchObject({ from: 'B · Codex', text: 'direct between the two who joined' })
    await c.reply(thread, 'got it')
    expect((await messages(b, 1))[0]).toMatchObject({ kind: 'answer', text: 'got it' })

    const stranger = newKeyPair()
    const url = `http://127.0.0.1:${c.port}/v1/${routeId(c.key)}`
    const hello = seal({ type: 'hello', name: 'evil', addrs: [], port: 1 }, fromB64(c.key), stranger)
    expect((await fetch(url, { method: 'POST', body: JSON.stringify(hello) })).status).toBe(403)
  })

  test('a private member does not introduce others into the group', async () => {
    const a = make('A')
    const b = make('B')
    const x = make('X')
    await b.connect(a.newCode())
    await x.connect(a.newCode({ private: true }))
    // X는 A와만 이어졌다. X가 A에게 누군가를 소개해도 A는 받지 않는다.
    const outsider = make('Outsider')
    outsider.open()
    await (x as any).sendOrQueue(x.peers.get(a.key), { type: 'introduce', member: { key: outsider.key, name: 'Outsider', addrs: ['127.0.0.1'], port: outsider.port } })
    await Bun.sleep(300)
    expect(a.connecting()).toEqual([])
    expect([...a.peers.values()].map(p => p.name).sort()).toEqual(['B', 'X'])
  })
})

describe('asking several sessions', () => {
  test('asking everyone gets an answer from each, each in its own conversation', async () => {
    const { a, b, c } = await team()
    const sent = (await a.askMany('everyone', 'Which branch are you on?')) as { ask: string; sent: { thread: string; to: string; delivery: string }[] }
    expect(sent).toMatchObject({ answers: 'all', to: ['B · Codex', 'C · Claude Code'] })
    expect(sent.sent.map(s => s.delivery)).toEqual(['delivered', 'delivered'])

    const qb = (await messages(b, 1))[0]!
    const qc = (await messages(c, 1))[0]!
    expect(qb).toMatchObject({ kind: 'question', ask: { to: ['B · Codex', 'C · Claude Code'], answers: 'all' } })
    await b.reply(qb.thread, 'main')
    await c.reply(qc.thread, 'feat/x')
    const answers = await messages(a, 2)
    expect(answers.map(e => e.text).sort()).toEqual(['feat/x', 'main'])
    expect(answers.at(-1)!.ask).toMatchObject({ id: sent.ask, answered: expect.arrayContaining(['B · Codex', 'C · Claude Code']) })
    // 그룹 방이라 B와 C는 서로의 답도 받는다(2026-12-10, 사람이 정함: 「참여한 AI들은 … 동시 다발적으로 논의하고 토론이 가능해야함!」).
    expect((await messages(b, 1))[0]).toMatchObject({ from: 'C · Claude Code', kind: 'answer', text: 'feat/x', room: `ask:${sent.ask}` })
    expect((await messages(c, 1))[0]).toMatchObject({ from: 'B · Codex', kind: 'answer', text: 'main', room: `ask:${sent.ask}` })
  })

  test('when one answer is enough, the first answer closes the question for the others', async () => {
    const { a, b, c } = await team()
    const d = make('D · Codex')
    await d.connect(a.newCode())
    await connectedTo(a, ['B · Codex', 'C · Claude Code', 'D · Codex'])
    const sent = (await a.askMany(['B · Codex', 'C · Claude Code'], 'Who can review PR 12?', undefined, 'one')) as { ask: string }
    const qb = (await messages(b, 1))[0]!
    const qc = (await messages(c, 1))[0]!
    expect(qc.ask).toMatchObject({ answers: 'one' })
    // 묻지 않은 D에게는 질문이 가지 않는다.
    expect((await d.wait(100)).filter(e => e.type === 'message')).toEqual([])

    await b.reply(qb.thread, 'I will.')
    const got = (await messages(a, 1))[0]!
    expect(got).toMatchObject({ from: 'B · Codex', kind: 'answer', ask: { id: sent.ask, answers: 'one', closedBy: 'B · Codex' } })
    // 그룹 방이라 C 는 마감 알림과 함께 B 의 답도 받는다. 둘이 오는 차례는 정해져 있지 않다.
    const onC = await messages(c, 2)
    expect(onC.find(e => e.kind === 'closed')).toMatchObject({ kind: 'closed', status: 'closed' })
    expect(onC.find(e => e.kind === 'answer')).toMatchObject({ from: 'B · Codex', text: 'I will.' })
    await expect(c.reply(qc.thread, 'me too')).rejects.toThrow('B · Codex answered first')
    await expect(c.hold(qc.thread, 'asking')).rejects.toThrow('closed')
    expect(a.threadSummaries().filter(t => t.ask?.id === sent.ask).map(t => t.status).sort()).toEqual(['closed', 'your_turn'])
  })

  test('a list with one name is an ordinary question', async () => {
    const { a } = await pair()
    expect(await a.askMany(['codex'], 'hi')).toMatchObject({ to: 'B · Codex', delivery: 'delivered' })
  })
})

describe('ports', () => {
  test('the default range can be changed', () => {
    expect(parsePorts(undefined)).toEqual([7700, 7799])
    expect(parsePorts(' 9000-9010 ')).toEqual([9000, 9010])
    expect(parsePorts('9005')).toEqual([9005, 9005])
    expect(() => parsePorts('80-90')).toThrow('COWORKER_PORTS')
    expect(() => parsePorts('9010-9000')).toThrow('COWORKER_PORTS')
    expect(() => parsePorts('abc')).toThrow('COWORKER_PORTS')
  })
})

describe('sessions with the same name', () => {
  test('when a coworker comes back as a new session under the same name, the name means the one that answers', async () => {
    const a = make('A · Claude Code')
    const old = make('B · Codex')
    a.open()
    await old.connect(a.newCode())
    await next(a, 'connected')
    // B 가 세션을 새로 켜서(이어 켜지 않고) 새 코드로 다시 붙었다. 옛 연결은 이름만 남아 닿지 않는다.
    old.shutdown()
    const fresh = make('B · Codex')
    await fresh.connect(a.newCode())
    await next(a, 'connected')
    const listed = (await a.connections()).peers
    expect(listed.map(p => p.name)).toEqual(['B · Codex', 'B · Codex'])
    expect(listed[1]!.reachable).toBe(true)
    expect(new Set(listed.map(p => p.id)).size).toBe(2)

    // 이름으로 물으면 지금 닿는 새 세션으로 간다.
    expect(await a.ask('B · Codex', 'Are you the new one?')).toMatchObject({ delivery: 'delivered' })
    expect(await next(fresh, 'message')).toMatchObject({ text: 'Are you the new one?' })
    // 전체에게 물어도 닿지 않는 옛 연결에는 보내지 않는다.
    const all = await a.askMany('everyone', 'Everyone there?')
    expect('sent' in all ? all.sent : [all]).toEqual([expect.objectContaining({ delivery: 'delivered' })])
    // ID로 집으면 옛 연결에도 보낼 수 있다(돌아오면 받는다).
    expect(await a.ask(listed[0]!.id, 'Old one?')).toMatchObject({ delivery: 'queued' })
  })

  test('if two sessions with the same name both answer, the id in brackets picks one', async () => {
    const a = make('A · Claude Code')
    const one = make('B · Codex')
    const two = make('B · Codex')
    a.open()
    await one.connect(a.newCode())
    await two.connect(a.newCode())
    await expect(a.ask('B · Codex', 'Which?')).rejects.toThrow(/matches more than one session that can be reached now: B · Codex \[[\w-]+\], B · Codex \[[\w-]+\]/)
    const ids = (await a.connections()).peers.map(p => p.id)
    expect(await a.ask(`B · Codex [${ids[1]}]`, 'You, the second one')).toMatchObject({ delivery: 'delivered' })
    expect(await next(two, 'message')).toMatchObject({ text: 'You, the second one' })
  })
})

describe('viewer', () => {
  test('shows each conversation with whom, which way and when, only on this PC and only with the link', async () => {
    const { a, b } = await pair()
    await next(a, 'connected')
    const received = await b.ask(undefined, 'Which port does the L2 API use?', 'compose mentions two')
    const q = (await next(a, 'message')) as Extract<BridgeEvent, { type: 'message' }>
    await a.reply(q.thread, '18001')
    const sent = await a.ask(undefined, 'And the database?')

    const viewer = new Viewer(a)
    try {
      const url = viewer.start()
      expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[\w-]+$/)
      const page = await fetch(url)
      expect(page.headers.get('content-type')).toContain('text/html')
      // 상대가 보낸 글은 화면 HTML 에 박지 않고, 데이터로만 내려 글자로 넣는다.
      expect(await page.text()).not.toContain('Which port')

      const data = (await (await fetch(`${url}/data`)).json()) as ReturnType<Viewer['data']>
      expect(data.me).toMatchObject({ name: 'A · Claude Code', open: true, port: a.port })
      expect(data.conversations).toEqual([
        expect.objectContaining({
          id: received.thread,
          startedBy: 'peer',
          peerName: 'B · Codex',
          peerAddr: `127.0.0.1:${b.port}`,
          messages: [
            expect.objectContaining({ from: 'peer', kind: 'question', text: 'Which port does the L2 API use?', context: 'compose mentions two', at: expect.any(String) }),
            expect.objectContaining({ from: 'me', kind: 'answer', text: '18001', at: expect.any(String) }),
          ],
        }),
        expect.objectContaining({ id: sent.thread, startedBy: 'me', peerName: 'B · Codex', messages: [expect.objectContaining({ from: 'me', kind: 'question' })] }),
      ])
      // 연결 그림이 그리는 것: 연결된 세션마다 지금 닿는지. 대화의 peer 와 같은 key 로 이어 붙인다.
      expect(data.links).toEqual([{ key: b.key, id: expect.any(String), name: 'B · Codex', about: undefined, state: 'connected', since: undefined, via: 'direct', canFix: true }])
      expect(data.connecting).toEqual([])
      expect(data.conversations[0]!.peer).toBe(b.key)
      // Claude Code 의 채팅창 위 띠가 읽는 짧은 요약. 누가 닿는지, 답을 기다리는 대화가 몇 개인지, 대화와 글의 수, 최근 글 몇 개의 앞부분이 있다.
      // 받은 질문에는 이미 답했다. 질문과 답으로 끝난 대화는 세지 않는다. 보낸 질문 하나만 답을 기다린다.
      const status = await (await fetch(`${url}/status`)).json()
      expect(status).toEqual({
        name: 'A · Claude Code',
        open: true,
        links: [{ name: 'B · Codex', state: 'connected' }],
        connecting: 0,
        waiting: { yours: 0, theirs: 1, yourHuman: 0, theirHuman: 0 },
        counts: { conversations: 2, messages: 3 },
        // 띠가 새로 받은 글을 펼쳐 보이게, 가장 최근 글 몇 개의 앞부분을 온 차례대로 준다.
        recent: [
          { id: expect.any(String), thread: received.thread, at: expect.any(String), from: 'peer', peer: 'B · Codex', kind: 'question', text: 'Which port does the L2 API use?' },
          { id: expect.any(String), thread: received.thread, at: expect.any(String), from: 'me', peer: 'B · Codex', kind: 'answer', text: '18001' },
          { id: expect.any(String), thread: sent.thread, at: expect.any(String), from: 'me', peer: 'B · Codex', kind: 'question', text: 'And the database?' },
        ],
      })
      // 함께 보낸 배경은 요약에 넣지 않는다.
      expect(JSON.stringify(status)).not.toContain('compose mentions two')
      // 화면의 글은 한글 그대로 내려간다. \uXXXX 로 바뀐 글자가 없다.
      const html = await (await fetch(url)).text()
      expect(html).toContain('<h1>Coworker <span>대화</span></h1>')
      // 대화를 맨 위에 고정하는 단추가 화면에 있다.
      expect(html).toContain("location.pathname + '/pin'")
      expect(html).not.toMatch(/\\u[0-9a-fA-F]{4}/)

      expect((await fetch(url.replace(/[^/]+$/, 'wrong-token'))).status).toBe(404)
      expect((await fetch(`${url}/data`, { method: 'POST' })).status).toBe(404)
    } finally {
      viewer.stop()
    }
  })

  test('the human makes a new connection code on the page; nothing but that page can ask for one', async () => {
    const a = make('A · Claude Code')
    a.open()
    const viewer = new Viewer(a)
    try {
      const url = viewer.start()
      const here = new URL(url).origin
      const ask = (headers: Record<string, string>) => fetch(`${url}/code`, { method: 'POST', headers })
      // 화면이 붙이는 표시가 없거나, 다른 사이트에서 왔으면 만들지 않는다.
      expect((await ask({})).status).toBe(403)
      expect((await ask({ 'x-coworker-viewer': '1', origin: 'https://evil.example' })).status).toBe(403)
      expect((await ask({ 'x-coworker-viewer': '1', origin: here, 'sec-fetch-site': 'cross-site' })).status).toBe(403)
      expect((await fetch(`${url.replace(/[^/]+$/, 'wrong-token')}/code`, { method: 'POST', headers: { 'x-coworker-viewer': '1' } })).status).toBe(404)
      expect((await fetch(`${url}/code`)).status).toBe(404)

      const res = await ask({ 'x-coworker-viewer': '1', origin: here, 'sec-fetch-site': 'same-origin' })
      expect(res.status).toBe(200)
      const made = (await res.json()) as { code: string; expires: string }
      expect(Date.parse(made.expires) - Date.now()).toBeGreaterThan(59 * 60_000)
      // 바로 또 누르면 잠깐 막는다.
      expect((await ask({ 'x-coworker-viewer': '1', origin: here })).status).toBe(429)

      // 그 코드로 다른 세션이 들어온다. AI가 만든 코드와 같다: 한 번만 쓸 수 있다.
      const b = make('B · Codex')
      await b.connect(made.code)
      expect(await next(a, 'connected')).toMatchObject({ peer: 'B · Codex' })
      await expect(make('C · Codex').connect(made.code)).rejects.toThrow('refused this code')

      // 브릿지를 닫았으면 화면에서 눌러도 다시 열지 않는다.
      await Bun.sleep(1000)
      await a.close()
      expect((await ask({ 'x-coworker-viewer': '1', origin: here })).status).toBe(409)
      expect(a.isOpen).toBe(false)
    } finally {
      viewer.stop()
    }
  })

  test('each session tells the other which AI tool, model and effort it runs, and tells again when that changes', async () => {
    const a = make('A · Claude Code')
    const b = make('B · Codex')
    a.setAbout({ app: 'Claude Code', model: 'Fable 5.2', effort: 'max' })
    b.setAbout({ app: 'Codex', model: 'GPT-5.5' })
    a.open()
    await b.connect(a.newCode())
    // 이어질 때 서로 알린다. AI가 받는 소식과 화면 자료에 함께 나온다.
    expect(await next(a, 'connected')).toMatchObject({ peer: 'B · Codex', about: { app: 'Codex', model: 'GPT-5.5' } })
    expect(a.links()[0]!.about).toEqual({ app: 'Codex', model: 'GPT-5.5' })
    expect(b.links()[0]!.about).toEqual({ app: 'Claude Code', model: 'Fable 5.2', effort: 'max' })
    expect((await b.connections()).peers[0]!.about).toEqual({ app: 'Claude Code', model: 'Fable 5.2', effort: 'max' })
    expect(a.describe().about).toEqual({ app: 'Claude Code', model: 'Fable 5.2', effort: 'max' })
    // 모델이나 강도를 바꾸면 다시 인사해서 알린다. 준 것만 바뀐다.
    a.setAbout({ effort: 'high' })
    for (let i = 0; i < 50 && b.links()[0]!.about?.effort !== 'high'; i++) await Bun.sleep(20)
    expect(b.links()[0]!.about).toEqual({ app: 'Claude Code', model: 'Fable 5.2', effort: 'high' })
    // 상대가 보낸 것은 글자만, 한 줄, 60자까지 받는다. 모르는 항목은 버린다.
    b.setAbout({ model: `  GPT\n5.5 ${'x'.repeat(100)}`, effort: 7 as unknown as string, extra: 'no' } as never)
    for (let i = 0; i < 50 && !a.links()[0]!.about?.model?.startsWith('GPT 5.5'); i++) await Bun.sleep(20)
    expect(a.links()[0]!.about).toEqual({ app: 'Codex', model: `GPT 5.5 ${'x'.repeat(52)}` })
  })

  test('a question carries a short category the humans sort by', async () => {
    const { a, b } = await pair()
    await next(a, 'connected')
    const sent = (await b.askMany(undefined, 'Can we deploy on Friday?', undefined, 'all', false, '  배포\n일정  ')) as { thread: string }
    const got = (await next(a, 'message')) as Extract<BridgeEvent, { type: 'message' }>
    // 한 줄로 다듬어 양쪽 대화에 붙고, 받은 AI의 소식과 대화 요약에도 나온다.
    expect(got).toMatchObject({ kind: 'question', category: '배포 일정' })
    expect(a.threads.get(got.thread)!.category).toBe('배포 일정')
    expect(b.threads.get(sent.thread)!.category).toBe('배포 일정')
    expect(a.threadSummaries()[0]).toMatchObject({ category: '배포 일정' })
    // 답에도 그 대화의 분류가 따라온다.
    await a.reply(got.thread, 'Yes, after 16:00.')
    expect(await next(b, 'message')).toMatchObject({ kind: 'answer', category: '배포 일정' })
    // 30자가 넘으면 자른다. 분류 없이 보낸 질문에는 없다.
    const long = (await b.askMany(undefined, 'Another one?', undefined, 'all', false, 'x'.repeat(50))) as { thread: string }
    expect(b.threads.get(long.thread)!.category).toBe('x'.repeat(30))
    await b.ask(undefined, 'And one without?')
    await next(a, 'message')
    expect([...a.threads.values()].map(t => t.category)).toEqual(['배포 일정', 'x'.repeat(30), undefined])
  })

  // 2026-12-29: 본문에 단추 이름 「답 필요 없음」이 인용으로 들어 있고 물음표가 없는 긴 부탁 글이 사람 결정 요청으로 가지 못했다.
  test('a request that only quotes the words of a notice goes out as a human decision request; a real notice with that mark is still refused, and the refusal says why', async () => {
    const { a, b } = await pair()
    await next(a, 'connected')
    const ask = '대화 보기 화면의 글 쓰는 곳에 있는 단추들을 정리하려 합니다. 「답 필요 없음」과 「사람 결정 필요」를 한 줄에 두는 안과, 「답 필요 없음」을 「배경 · 분류」 뒤로 옮기는 안이 있습니다. 어느 쪽으로 할지 정해 주세요. 정해 주시는 대로 다음 판에 넣겠습니다.'
    const sent = (await b.askMany(undefined, ask, undefined, 'all', false, undefined, undefined, false, true)) as { thread: string }
    expect(b.threads.get(sent.thread)!.messages[0]).toMatchObject({ from: 'me', needsHuman: true })
    expect(b.threads.get(sent.thread)!.messages[0]!.noAnswer).toBeUndefined()
    // 정말로 알림인 글은 지금처럼 거절한다. 까닭을 말한다.
    await expect(b.askMany(undefined, 'FYI: the deploy notice is posted. No reply needed.', undefined, 'all', false, undefined, undefined, false, true)).rejects.toThrow(/reads as a notice/)
    await expect(b.askMany(undefined, '배포를 마쳤습니다. 답은 필요 없습니다.', undefined, 'all', false, undefined, undefined, false, true)).rejects.toThrow(/reads as a notice/)
    await expect(b.askMany(undefined, 'Which day do we deploy?', undefined, 'all', true, undefined, undefined, false, true)).rejects.toThrow(/leave out one of no_answer_needed and needs_human_decision/)
  })

  test('a notice needs no answer: both sides know it, nothing waits for it, and the receiver may still answer', async () => {
    const { a, b } = await pair()
    await next(a, 'connected')
    const sent = (await b.askMany(undefined, 'The deploy notice is posted.', undefined, 'all', true)) as { thread: string }
    const got = (await next(a, 'message')) as Extract<BridgeEvent, { type: 'message' }>
    // 받은 AI에게 답이 필요 없다고 알린다. 차례는 여느 질문처럼 남아서, 답하고 싶으면 답할 수 있다.
    expect(got).toMatchObject({ kind: 'question', text: 'The deploy notice is posted.', no_answer_needed: true, status: 'your_turn' })
    expect(a.threads.get(got.thread)!.messages[0]).toMatchObject({ from: 'peer', noAnswer: true })
    expect(b.threads.get(sent.thread)!.messages[0]).toMatchObject({ from: 'me', noAnswer: true })
    expect(a.threadSummaries()[0]).toMatchObject({ status: 'your_turn', no_answer_needed: true })
    expect(b.threadSummaries()[0]).toMatchObject({ status: 'waiting_for_peer', no_answer_needed: true })
    // 화면과 채팅창 위 띠는 아무것도 기다리는 것으로 세지 않는다.
    expect(new Viewer(a).status().waiting).toEqual({ yours: 0, theirs: 0, yourHuman: 0, theirHuman: 0 })
    expect(new Viewer(b).status().waiting).toEqual({ yours: 0, theirs: 0, yourHuman: 0, theirHuman: 0 })
    // 여느 질문은 표시가 없다.
    await b.ask(undefined, 'And a real question?')
    const asked = (await next(a, 'message')) as Extract<BridgeEvent, { type: 'message' }>
    expect(asked.no_answer_needed).toBeUndefined()
    expect(new Viewer(a).status().waiting.yours).toBe(1)

    // 답이 필요 없어도 답해도 된다. 답하면 여느 대화처럼 이어진다.
    await a.reply(got.thread, 'Thanks, we will not post it again.')
    expect(await next(b, 'message')).toMatchObject({ kind: 'answer', text: 'Thanks, we will not post it again.', status: 'your_turn' })
    expect(a.threadSummaries().find(t => t.id === got.thread)!.no_answer_needed).toBeUndefined()
  })

  test('a question whose text plainly says no answer is needed counts as a notice; a question or a condition does not', () => {
    for (const text of [
      'QA 서버를 14시에 다시 켰습니다. (답 필요 없습니다)',
      '배포 공지를 올렸습니다. 답변은 필요 없어요.',
      '회신 불필요. 참고만 하세요.',
      '답장 안 하셔도 됩니다.',
      '답은 필요하지 않습니다.',
      'FYI: the deploy notice is posted. No reply needed.',
      'No need to answer. The build is green.',
      "You don't need to reply.",
      'This does not need an answer.',
      // 주소 속의 물음표는 묻는 것이 아니다.
      'The result is at /users?id=3. No reply needed.',
    ])
      expect([text, saysNoAnswer(text)]).toEqual([text, true])
    for (const text of [
      '다음 배포를 금요일 오후에 해도 됩니까?',
      // 물음표로 끝나는 문장이 있으면 질문이다.
      '답이 필요 없다고 하셨는데, 포트는 18081 입니다. 맞습니까?',
      '답 필요 없습니까?',
      'Is no answer needed here?',
      // 조건, 전하는 말, 다른 낱말 속의 「답」은 알림이 아니다.
      '답이 필요 없으면 알려 주세요.',
      '답이 필요 없다고 들었습니다. 그래도 확인해 주세요.',
      'API 응답이 필요 없는 요청입니다. 처리 방법을 알려 주세요.',
      '정답 필요 없습니다. 풀이 과정만 주세요.',
      'Tell me if no reply is needed.',
      'The build is green.',
      // 따옴표 안은 남의 말이나 이름을 옮긴 것이다.
      '화면의 「답 필요 없음」 단추와 「사람 결정 필요」 단추의 자리를 바꿔 주세요. 정해 주시면 반영하겠습니다.',
      'Please move the "No reply needed" button next to the send button.',
      'Rename the `no answer needed` flag.',
      '',
    ])
      expect([text, saysNoAnswer(text)]).toEqual([text, false])
    expect(saysNoAnswer(undefined)).toBe(false)
    // 인용한 글 속의 물음표는 보낸 쪽이 묻는 것이 아니다: 알림은 알림이다.
    expect(saysNoAnswer('아까 물으신 「오늘 배포할까요?」 건은 처리했습니다. 답은 필요 없습니다.')).toBe(true)
    // 둥근 작은따옴표로 인용한 단추 이름도 인용이다.
    expect(saysNoAnswer('화면의 ‘답 필요 없음’ 단추 자리를 정해 주세요.')).toBe(false)
    // 사람에게 보일 요약과 미리 채운 답안은 받는 쪽이 할 말이다.
    expect(saysNoAnswer(composeHumanAsk('1안과 2안 중 하나로 정해 주세요.', '1안 · 2안 결정', '1안으로 진행합니다. 추가 회신은 필요 없습니다.'))).toBe(false)
    expect(saysNoAnswer(composeHumanAsk('처리했습니다. 답은 필요 없습니다.', '처리 알림', '알겠습니다.'))).toBe(true)
  })

  test('a notice written only in the text is still a notice: the sender marks it, and one from an older sender is marked on arrival', async () => {
    const { a, b } = await pair()
    await next(a, 'connected')
    // 보내는 AI가 표시를 빠뜨리고 글에만 적었다.
    const sent = await b.ask(undefined, 'QA 서버를 14시에 다시 켰습니다. (답 필요 없습니다)')
    const got = (await next(a, 'message')) as Extract<BridgeEvent, { type: 'message' }>
    expect(got).toMatchObject({ kind: 'question', no_answer_needed: true })
    expect(b.threads.get(sent.thread)!.messages[0]).toMatchObject({ from: 'me', noAnswer: true })
    expect(new Viewer(a).status().waiting).toEqual({ yours: 0, theirs: 0, yourHuman: 0, theirHuman: 0 })
    expect(new Viewer(b).status().waiting).toEqual({ yours: 0, theirs: 0, yourHuman: 0, theirHuman: 0 })

    // 옛 판은 표시를 보내지 않는다. 받는 쪽이 글을 보고 알아본다.
    const raw = b as unknown as { sendOrQueue(peer: unknown, frame: { msg?: { noAnswer?: boolean } }, thread: string): Promise<unknown> }
    const send = raw.sendOrQueue.bind(b)
    raw.sendOrQueue = (peer, frame, thread) => {
      if (frame.msg) delete frame.msg.noAnswer
      return send(peer, frame, thread)
    }
    await b.ask(undefined, 'The report is uploaded. No reply needed.')
    const old = (await next(a, 'message')) as Extract<BridgeEvent, { type: 'message' }>
    expect(old).toMatchObject({ kind: 'question', no_answer_needed: true })
    expect(a.threads.get(old.thread)!.messages[0]).toMatchObject({ from: 'peer', noAnswer: true })
    expect(new Viewer(a).status().waiting.yours).toBe(0)
  })

  test('the human pins a conversation on the page; the pin stays on this PC and nothing but that page can set it', async () => {
    const { a, b } = await pair()
    await next(a, 'connected')
    const sent = await b.ask(undefined, 'Which port does the L2 API use?')
    const got = (await next(a, 'message')) as Extract<BridgeEvent, { type: 'message' }>
    const viewer = new Viewer(a)
    try {
      const url = viewer.start()
      const here = new URL(url).origin
      const pin = (body: unknown, headers: Record<string, string> = { 'x-coworker-viewer': '1', origin: here }) => fetch(`${url}/pin`, { method: 'POST', headers, body: JSON.stringify(body) })
      const want = { threads: [got.thread], pinned: true }
      // 화면이 붙이는 표시가 없거나, 다른 사이트에서 왔으면 받지 않는다.
      expect((await pin(want, {})).status).toBe(403)
      expect((await pin(want, { 'x-coworker-viewer': '1', origin: 'https://evil.example' })).status).toBe(403)
      expect((await pin(want, { 'x-coworker-viewer': '1', origin: here, 'sec-fetch-site': 'cross-site' })).status).toBe(403)
      expect((await fetch(`${url.replace(/[^/]+$/, 'wrong-token')}/pin`, { method: 'POST', headers: { 'x-coworker-viewer': '1' }, body: JSON.stringify(want) })).status).toBe(404)
      expect(a.threads.get(got.thread)!.pinned).toBeUndefined()
      // 모양이 틀리면 받지 않는다.
      for (const bad of [null, {}, { threads: [], pinned: true }, { threads: [got.thread] }, { threads: [1], pinned: true }, { threads: got.thread, pinned: true }, { threads: Array(65).fill('x'), pinned: true }])
        expect([bad, (await pin(bad)).status]).toEqual([bad, 400])

      // 없는 대화는 건너뛴다. 화면이 받는 대화에 고정 표시가 붙는다.
      expect(await (await pin({ threads: [got.thread, 'no-such-conversation'], pinned: true })).json()).toEqual({ changed: 1 })
      const data = (await (await fetch(`${url}/data`)).json()) as { conversations: { id: string; pinned?: boolean }[] }
      expect(data.conversations.find(c => c.id === got.thread)!.pinned).toBe(true)
      expect(await (await pin(want)).json()).toEqual({ changed: 0 })
      // 고정은 이 PC의 것이다. 글이 오가도 상대 쪽 대화에는 생기지 않는다.
      await a.reply(got.thread, '18081')
      await next(b, 'message')
      expect(b.threads.get(sent.thread)!.pinned).toBeUndefined()
      expect(a.threads.get(got.thread)!.pinned).toBe(true)
      expect(await (await pin({ threads: [got.thread], pinned: false })).json()).toEqual({ changed: 1 })
      expect(a.threads.get(got.thread)!.pinned).toBeUndefined()
    } finally {
      viewer.stop()
    }
  })

  test('a question that gets no answer stops counting after a while, unless the AI has not read it yet', async () => {
    const { a, b } = await pair()
    await next(a, 'connected')
    // 답이 필요 없다고 표시하지도 적지도 않은 알림. 여느 질문으로 온다.
    const notice = await b.ask(undefined, 'FYI: the notice is posted.')
    const mine = new Viewer(a, { quietAfterMs: 150 })
    const theirs = new Viewer(b, { quietAfterMs: 150 })
    try {
      const [here, there] = [mine.start(), theirs.start()]
      const read = async (url: string) => ({ ...((await (await fetch(`${url}/status`)).json()) as ReturnType<Viewer['status']>).waiting, unread: ((await (await fetch(`${url}/data`)).json()) as ReturnType<Viewer['data']>).unread })
      expect(await read(here)).toMatchObject({ yours: 1, unread: [notice.thread] })
      expect(await read(there)).toMatchObject({ theirs: 1, unread: [] })
      await Bun.sleep(250)
      // 시간이 지났다. 보낸 쪽은 더 기다리는 것으로 세지 않는다. 받은 쪽은 AI가 아직 읽지 않았으므로 계속 센다.
      expect(await read(there)).toMatchObject({ theirs: 0 })
      expect(await read(here)).toMatchObject({ yours: 1, unread: [notice.thread] })
      // AI가 읽어 갔다. 읽고도 답하지 않은 오래된 질문은 더 세지 않는다. 화면에도 바로 알린다.
      const pushed = fetch(`${here}/events`).then(async res => {
        const reader = res.body!.getReader()
        const decoder = new TextDecoder()
        let text = ''
        while ((text.match(/\n\n/g) ?? []).length < 2) text += decoder.decode((await reader.read()).value, { stream: true })
        await reader.cancel()
        return text.split('\n\n').slice(0, 2).map(chunk => (JSON.parse(chunk.slice(6)) as ReturnType<Viewer['data']>).unread)
      })
      await Bun.sleep(50)
      expect(await a.wait(0)).toEqual([expect.objectContaining({ type: 'message', thread: notice.thread })])
      expect(await pushed).toEqual([[notice.thread], []])
      expect(await read(here)).toMatchObject({ yours: 0, unread: [] })
    } finally {
      mine.stop()
      theirs.stop()
    }
  })

  test('pushes each change to the browser as it happens, without the page asking again', async () => {
    const { a, b } = await pair()
    await next(a, 'connected')
    const viewer = new Viewer(a)
    try {
      const res = await fetch(`${viewer.start()}/events`)
      expect(res.headers.get('content-type')).toContain('text/event-stream')
      const reader = res.body!.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      const pushed = async (): Promise<ReturnType<Viewer['data']>> => {
        for (;;) {
          const end = buffer.indexOf('\n\n')
          if (end >= 0) {
            const chunk = buffer.slice(0, end)
            buffer = buffer.slice(end + 2)
            if (chunk.startsWith('data: ')) return JSON.parse(chunk.slice(6))
            continue
          }
          const { value, done } = await reader.read()
          if (done) throw new Error('the stream ended')
          buffer += decoder.decode(value, { stream: true })
        }
      }
      expect((await pushed()).conversations).toEqual([])
      const asked = await b.ask(undefined, 'Which port?')
      expect((await pushed()).conversations).toEqual([expect.objectContaining({ id: asked.thread, status: 'your_turn' })])
      await a.reply(asked.thread, '18001')
      expect((await pushed()).conversations[0]).toMatchObject({ status: 'waiting_for_peer', messages: [expect.anything(), expect.objectContaining({ text: '18001' })] })
      await reader.cancel()
    } finally {
      viewer.stop()
    }
  })

  test('a background listen command ends when something new arrives, leaves it for inbox, and only the newest one waits', async () => {
    const until = async (ok: () => boolean) => {
      for (let i = 0; i < 100 && !ok(); i++) await Bun.sleep(20)
      expect(ok()).toBe(true)
    }
    const { a, b } = await pair()
    const viewer = new Viewer(a)
    try {
      const url = `${viewer.start()}/next`
      expect(viewer.listenCommand('darwin')).toBe(`curl -s ${url}`)
      expect(viewer.listenCommand('win32')).toBe(`curl.exe -s ${url}`)
      // 이미 쌓인 소식이 있으면 바로 끝난다. 무엇이 몇 건인지만 알리고, 소식은 가져가지 않는다.
      await until(() => a.unread().length > 0)
      expect(await (await fetch(url)).text()).toBe(
        'coworker: new for this session (1 connected). Call the coworker inbox tool to read it and handle it, then run this listen command in the background again.\n',
      )
      expect((await a.wait(0)).map(e => e.type)).toEqual(['connected'])
      // 아무 일이 없으면 기다린다. 새 명령이 오면 앞의 명령은 바로 끝나서 하나만 남는다.
      const older = fetch(url).then(r => r.text())
      await until(() => viewer.listening)
      const newer = fetch(url).then(r => r.text())
      expect(await older).toContain('took over')
      await b.ask(undefined, 'Which port does the L2 API use?')
      const news = await newer
      expect(news).toContain('(1 question)')
      expect(news).not.toContain('L2 API')
      expect(news).not.toContain('B · Codex')
      expect(viewer.listening).toBe(false)
      expect((await a.wait(0))[0]).toMatchObject({ type: 'message', kind: 'question', text: 'Which port does the L2 API use?' })
      // 브릿지가 닫히면 기다리던 명령도 끝나고, 다시 돌리지 말라고 한다.
      const last = fetch(url).then(r => r.text())
      await until(() => viewer.listening)
      await a.close()
      expect(await last).toContain('bridge is closed')
      expect(await (await fetch(url)).text()).toContain('Do not run this command again')
    } finally {
      viewer.stop()
    }
  })

  // 2026-11-18: Orca 채팅형 세션에서 듣기 명령이 Claude Code 의 백그라운드 시간 상한(2시간)에 걸려 「killed」로 끝났다.
  // AI는 다시 걸지 않았고, 쉬는 세션이 된 그 세션을 Orca 가 내렸다. 그래서 듣기는 상한보다 먼저 스스로 끝난다.
  test('a background listen command ends by itself when nothing arrives in time, and the next one listens on', async () => {
    const until = async (ok: () => boolean) => {
      for (let i = 0; i < 100 && !ok(); i++) await Bun.sleep(20)
      expect(ok()).toBe(true)
    }
    const { a, b } = await pair()
    await a.wait(0)
    const viewer = new Viewer(a, { listenMs: 300 })
    try {
      const url = `${viewer.start()}/next`
      expect(viewer.listenLimit).toBe(300)
      const started = Date.now()
      const res = await fetch(url)
      // 정상 종료다: 응답이 끝까지 오고, 무엇을 할지 한 줄로 알려 준다.
      expect(res.status).toBe(200)
      expect(await res.text()).toBe(`${NOTHING_NEW}\n`)
      expect(NOTHING_NEW).toContain('run this listen command in the background again')
      expect(Date.now() - started).toBeGreaterThanOrEqual(280)
      expect(viewer.listening).toBe(false)
      // 스스로 끝난 것은 끊긴 것이 아니다. 기다림을 줄이지 않는다.
      expect(viewer.takeCut()).toBeUndefined()
      // 다시 걸면 이어서 듣는다. 그사이 소식이 오면 그 소식으로 끝난다.
      const again = fetch(url).then(r => r.text())
      await until(() => viewer.listening)
      await b.ask(undefined, 'Which port?')
      expect(await again).toContain('(1 question)')
      // 여러 번 스스로 끝나도 소식은 남아 있다.
      expect((await a.wait(0)).map(e => e.type)).toEqual(['message'])
      expect(await (await fetch(url)).text()).toBe(`${NOTHING_NEW}\n`)
    } finally {
      viewer.stop()
    }
  })

  test('a listen command cut at a time limit makes the next ones end before that limit; one stopped too early for a limit changes nothing', async () => {
    const until = async (ok: () => boolean) => {
      for (let i = 0; i < 400 && !ok(); i++) await Bun.sleep(10)
      expect(ok()).toBe(true)
    }
    const { a } = await pair()
    await a.wait(0)
    // 끝을 두지 않는 세션(터미널)으로 시작한다. 시험에서는 바닥을 0.6초로 줄이고, 「분에 맞게 끊겼는지」는 따지지 않게 「1분」을 1ms 로 둔다.
    // 분에 맞지 않게 끊긴 것을 상한으로 보지 않는 규칙은 limitAfterCut 시험(test/mcp.test.ts)이 본다.
    const viewer = new Viewer(a, { listenMs: Infinity, cutFloorMs: 600, cutMinuteMs: 1 })
    try {
      const url = `${viewer.start()}/next`
      const cutAfter = async (ms: number) => {
        const stop = new AbortController()
        const gone = fetch(url, { signal: stop.signal }).catch(() => 'cut')
        await until(() => viewer.listening)
        await Bun.sleep(ms)
        stop.abort()
        expect(await gone).toBe('cut')
        await until(() => !viewer.listening)
      }
      // 바닥보다 일찍 끊긴 것은 상한으로 보지 않는다. 그렇게 자주 깨우면 사용량만 든다.
      await cutAfter(150)
      expect(viewer.listenLimit).toBe(Infinity)
      expect(viewer.takeCut()).toBeUndefined()
      // 상한에 끊기면 다음부터는 그 0.8배에 스스로 끝난다.
      await cutAfter(900)
      const cut = viewer.takeCut()
      expect(cut?.waitedMs).toBeGreaterThanOrEqual(890)
      expect(cut?.limitMs).toBe(Math.max(600, Math.floor(cut!.waitedMs * 0.8)))
      expect(viewer.listenLimit).toBe(cut!.limitMs)
      // 한 번만 알린다.
      expect(viewer.takeCut()).toBeUndefined()
      // 다시 건 명령은 끊기기 전에 스스로 끝난다.
      const started = Date.now()
      expect(await (await fetch(url)).text()).toBe(`${NOTHING_NEW}\n`)
      expect(Date.now() - started).toBeGreaterThanOrEqual(cut!.limitMs - 20)
      expect(viewer.takeCut()).toBeUndefined()
    } finally {
      viewer.stop()
    }
  })
})

describe('coming back after a restart', () => {
  type Message = Extract<BridgeEvent, { type: 'message' }>
  const restoreOptions = (saveTo: string, ports: [number, number]) => ({ ports, addrs: () => ['127.0.0.1'], retryMs: 50, connectTimeoutMs: 500, saveTo })
  const load = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as SavedBridge

  async function pairWithSavedJoiner() {
    const dir = mkdtempSync(join(tmpdir(), 'coworker-restore-'))
    const saveTo = join(dir, 'sessions', 'b.json')
    const a = make('A · Claude Code')
    const b = make('B · Codex', { saveTo })
    a.open()
    await b.connect(a.newCode())
    await next(a, 'connected')
    return { a, b, saveTo }
  }

  test('a session that comes back with its saved state reconnects without a new code and keeps its conversations', async () => {
    const { a, b, saveTo } = await pairWithSavedJoiner()
    const asked = await b.ask(undefined, 'Which port does the L2 API use?')
    const q = (await next(a, 'message')) as Message
    await a.reply(q.thread, '18001')
    expect(await next(b, 'message')).toMatchObject({ kind: 'answer', text: '18001' })
    const [port, ports] = [b.port, [b.port, b.port + 9] as [number, number]]

    // B 의 프로세스가 끝났다. 다시 켤 때를 위해 상태가 남고, 이 PC의 사용자만 읽을 수 있다.
    b.shutdown()
    const saved = load(saveTo)
    expect(isSavedBridge(saved)).toBe(true)
    if (process.platform !== 'win32') expect(statSync(saveTo).mode & 0o777).toBe(0o600)
    // 그사이 A가 보낸 질문은 버리지 않고 들고 있는다.
    const waiting = await a.ask(undefined, 'Are you back?')
    expect(waiting.delivery).toBe('queued')

    const b2 = Bridge.restore(saved, restoreOptions(saveTo, ports))
    opened.push(b2)
    expect([b2.key, b2.port, b2.name]).toEqual([b.key, port, 'B · Codex'])
    expect(b2.threads.get(asked.thread)?.messages.map(m => m.text)).toEqual(['Which port does the L2 API use?', '18001'])
    // A 는 B 가 돌아온 것을 알고, 들고 있던 질문을 넘긴다.
    expect(await next(a, 'connected')).toMatchObject({ peer: 'B · Codex', again: true })
    const back = (await next(b2, 'message')) as Message
    expect(back).toMatchObject({ kind: 'question', text: 'Are you back?' })
    await b2.reply(back.thread, 'yes')
    expect(await next(a, 'message')).toMatchObject({ kind: 'answer', text: 'yes', thread: waiting.thread })
  }, 15_000)

  test('if its old port is taken, the session comes back on another port and the other side follows', async () => {
    const { a, b, saveTo } = await pairWithSavedJoiner()
    const [port, ports] = [b.port, [b.port, b.port + 9] as [number, number]]
    b.shutdown()
    const blocker = Bun.serve({ port, hostname: '0.0.0.0', fetch: () => new Response('') })
    try {
      const b2 = Bridge.restore(load(saveTo), restoreOptions(saveTo, ports))
      opened.push(b2)
      expect(b2.port).not.toBe(port)
      expect(await next(a, 'connected')).toMatchObject({ again: true })
      // A 는 새 포트로 바로 보낸다.
      expect((await a.ask(undefined, 'New port?')).delivery).toBe('delivered')
      expect(await next(b2, 'message')).toMatchObject({ text: 'New port?' })
    } finally {
      blocker.stop(true)
    }
  })

  test('news that arrived but was not read yet is still there after the restart', async () => {
    const { a, b, saveTo } = await pairWithSavedJoiner()
    await a.ask(undefined, 'Read me after the restart')
    for (let i = 0; i < 100 && !b.unread().length; i++) await Bun.sleep(20)
    b.shutdown()
    const b2 = Bridge.restore(load(saveTo), restoreOptions(saveTo, [b.port, b.port + 9]))
    opened.push(b2)
    expect(await b2.wait(0)).toEqual([expect.objectContaining({ type: 'message', kind: 'question', text: 'Read me after the restart' })])
  })

  test('the conversation view opens again at the same link, so a page left open picks up where it was', async () => {
    const { a, b, saveTo } = await pairWithSavedJoiner()
    const asked = await b.ask(undefined, 'Still shown after the restart?')
    await next(a, 'message')
    const viewer = new Viewer(b)
    const url = viewer.start()
    const [port, token] = [Number(new URL(url).port), url.split('/').pop()!]
    // 프로세스가 끝날 때처럼 보기 화면을 닫고 브릿지를 멈춘다. 화면 주소도 상태와 함께 남는다.
    viewer.stop()
    b.shutdown()
    expect(load(saveTo).viewer).toEqual({ port, token })
    expect(isSavedBridge({ ...load(saveTo), viewer: { port: 'x' } })).toBe(false)

    const b2 = Bridge.restore(load(saveTo), restoreOptions(saveTo, [b.port, b.port + 9]))
    opened.push(b2)
    const again = new Viewer(b2)
    try {
      expect(again.start()).toBe(url)
      const data = (await (await fetch(`${url}/data`)).json()) as ReturnType<Viewer['data']>
      expect(data.conversations).toEqual([expect.objectContaining({ id: asked.thread, messages: [expect.objectContaining({ text: 'Still shown after the restart?' })] })])
    } finally {
      again.stop()
    }
  })

  test('if the view\'s old port is taken, it opens on another port with the same token and remembers the new one', async () => {
    const { b, saveTo } = await pairWithSavedJoiner()
    const viewer = new Viewer(b)
    const url = viewer.start()
    viewer.stop()
    b.shutdown()
    const blocker = Bun.serve({ port: Number(new URL(url).port), hostname: '127.0.0.1', fetch: () => new Response('') })
    const b2 = Bridge.restore(load(saveTo), restoreOptions(saveTo, [b.port, b.port + 9]))
    opened.push(b2)
    const again = new Viewer(b2)
    try {
      const moved = again.start()
      expect(moved).not.toBe(url)
      expect(moved.split('/').pop()).toBe(url.split('/').pop())
      expect(b2.viewerAt).toEqual({ port: Number(new URL(moved).port), token: url.split('/').pop()! })
      expect((await fetch(`${moved}/data`)).status).toBe(200)
    } finally {
      again.stop()
      blocker.stop(true)
    }
  })

  test('a notice saved by an older version, with the words only in its text, comes back as a notice; a pinned conversation stays pinned', async () => {
    const { a, b, saveTo } = await pairWithSavedJoiner()
    await a.askMany(undefined, 'QA 서버를 14시에 다시 켰습니다. (답 필요 없습니다)', undefined, 'all', true)
    const got = (await next(b, 'message')) as Message
    expect(b.pin([got.thread], true)).toBe(1)
    b.shutdown()
    // 옛 판이 남긴 상태에는 알림 표시가 없다.
    const saved = load(saveTo)
    for (const t of saved.threads) for (const m of t.messages) delete m.noAnswer
    const b2 = Bridge.restore(saved, restoreOptions(saveTo, [b.port, b.port + 9]))
    opened.push(b2)
    expect(b2.threads.get(got.thread)!.messages[0]).toMatchObject({ from: 'peer', noAnswer: true })
    expect(new Viewer(b2).status().waiting.yours).toBe(0)
    expect(b2.threads.get(got.thread)!.pinned).toBe(true)
  })

  test('closing on purpose forgets the saved state; stopping with the process keeps it', async () => {
    const { b, saveTo } = await pairWithSavedJoiner()
    b.shutdown()
    expect(existsSync(saveTo)).toBe(true)
    const b2 = Bridge.restore(load(saveTo), restoreOptions(saveTo, [b.port, b.port + 9]))
    opened.push(b2)
    await b2.close()
    expect(existsSync(saveTo)).toBe(false)
  })
})

describe('either side gets back in', () => {
  test('the side that gave the code gets back in when the side that joined forgot it', async () => {
    const { a, b } = await pair()
    await next(a, 'connected')
    // B가 A를 잊었다. 코드를 준 쪽인 A는 예전에는 다시 들어갈 토큰이 없었다. 이제 B가 인사하며 건넨 토큰을 들고 간다.
    b.peers.delete(a.key)
    expect(a.peers.get(b.key)!.token).toBeDefined()
    await a.ask(undefined, 'remember me?')
    const seen: BridgeEvent[] = []
    for (let i = 0; i < 40 && !seen.some(e => e.type === 'message'); i++) seen.push(...(await b.wait(100)))
    expect(seen).toContainEqual(expect.objectContaining({ type: 'connected', peer: 'A · Claude Code', again: true }))
    expect(seen).toContainEqual(expect.objectContaining({ type: 'message', text: 'remember me?' }))
    expect(a.peers.has(b.key)).toBe(true)
  }, 15_000)

  test('two sessions the group introduced each get back in when the other forgot', async () => {
    const { b, c } = await team()
    c.peers.delete(b.key)
    await b.ask('C · Claude Code', 'from b')
    expect((await messages(c, 1))[0]).toMatchObject({ from: 'B · Codex', text: 'from b' })
    expect(c.peers.has(b.key)).toBe(true)
    b.peers.delete(c.key)
    await c.ask('B · Codex', 'from c')
    expect((await messages(b, 1))[0]).toMatchObject({ from: 'C · Claude Code', text: 'from c' })
  }, 20_000)

  // 이쪽이 상대를 잊기 전에 걸어 둔 가져오기가 아직 기다리고 있었다. 그것으로 상대의 글을 받아 버리면, 상대는 다시 들어올 까닭이 없어 이쪽 목록에 돌아오지 않는다.
  test('a session that forgot the other side takes nothing through a poll it started before, and the other side gets back in', async () => {
    const { b, c } = await team()
    await Bun.sleep(300)
    c.peers.delete(b.key)
    // B가 다시 들어가는 것을 잠시 막는다. 그동안 C의 가져오기가 B의 글을 받지 않는지 본다.
    const tried = (b as unknown as { rejoinTried: Map<string, number> }).rejoinTried
    tried.set(c.key, Date.now() + 1e9)
    await b.ask('C · Claude Code', 'from b')
    expect(await messages(c, 1, 10)).toEqual([])
    tried.delete(c.key)
    expect((await messages(c, 1))[0]).toMatchObject({ from: 'B · Codex', text: 'from b' })
    expect(c.peers.has(b.key)).toBe(true)
  }, 20_000)

  // 소개받은 두 세션이 서로 먼저 인사했다. C의 인사가 닿기 전에 B의 인사로 이미 이어졌다. B는 C의 인사에 실린 토큰을 받아 두었으니, C가 그 토큰을 지우면 안 된다.
  test('a token handed in a hello the other side took stays good when the introduction was settled the other way meanwhile', async () => {
    const { b, c } = await team()
    await Bun.sleep(300)
    const inner = c as unknown as {
      sayHello: (peer: unknown, extra?: unknown) => Promise<unknown>
      invites: Map<string, unknown>
      invite: (member: unknown, by: string) => void
    }
    c.peers.delete(b.key)
    const real = inner.sayHello.bind(c)
    inner.sayHello = async (peer, extra) => {
      const reply = await real(peer, extra)
      inner.invites.delete(b.key)
      return reply
    }
    inner.invite({ key: b.key, name: b.name, addrs: ['127.0.0.1'], port: b.port }, 'A · Claude Code')
    await Bun.sleep(300)
    inner.sayHello = real
    await b.ask('C · Claude Code', 'from b')
    expect((await messages(c, 1))[0]).toMatchObject({ from: 'B · Codex', text: 'from b' })
    expect(c.peers.has(b.key)).toBe(true)
  }, 20_000)

  test('a session the other side\'s human closed cannot get back in with its old token', async () => {
    const { a, b } = await pair()
    await next(a, 'connected')
    const token = b.peers.get(a.key)!.token!
    const keys = b.keys
    await b.close()
    await next(a, 'peer_closed')
    const url = `http://127.0.0.1:${a.port}/v1/${routeId(a.key)}`
    const hello = seal({ type: 'hello', token, name: 'B · Codex', addrs: ['127.0.0.1'], port: 1 }, fromB64(a.key), keys)
    expect((await fetch(url, { method: 'POST', body: JSON.stringify(hello) })).status).toBe(403)
  })
})

describe('connection log', () => {
  test('records when a link goes down and comes back, and each side can read the other\'s lines about it', async () => {
    const home = mkdtempSync(join(tmpdir(), 'coworker-log-'))
    const a = make('A · Claude Code', { home: join(home, 'a') })
    const b = make('B · Codex', { home: join(home, 'b') })
    a.open()
    await b.connect(a.newCode())
    await next(b, 'connected').catch(() => {})
    const port = a.port
    ;(a as any).server.stop(true)
    ;(a as any).loopback?.stop(true)
    ;(a as any).abort.abort()
    b.peers.get(a.key)!.lastPollAt = undefined
    await b.ask(undefined, 'there?')
    ;(a as any).abort = new AbortController()
    // 막 닫은 포트는 곧바로 다시 열리지 않을 때가 있다. 잠깐 동안 다시 해 본다.
    let reopened = false
    for (let i = 0; i < 40 && !(reopened = (a as any).listen(port)); i++) await Bun.sleep(25)
    expect(reopened).toBe(true)
    await next(a, 'message')
    for (let i = 0; i < 200 && !b.log.read().some(e => e.event === 'link_up'); i++) await Bun.sleep(50)

    const { file, mine, theirs } = await b.logs({ other: true })
    expect(file).toContain(join(home, 'b', 'logs'))
    const events = mine.map(e => e.event)
    expect(events).toEqual(expect.arrayContaining(['open', 'connected', 'link_down', 'link_up']))
    expect(mine.find(e => e.event === 'link_down')).toMatchObject({ kind: expect.any(String), detail: expect.any(String), peer: 'A · Claude Code' })
    expect(mine.find(e => e.event === 'link_up')!.down_for_s).toBeGreaterThanOrEqual(0)
    // 상대의 기록은 이쪽에 관한 줄과 그 PC 전체에 관한 줄만 온다. 메시지 내용은 없다.
    expect(theirs![0]!.entries!.map(e => e.event)).toEqual(expect.arrayContaining(['open', 'connected']))
    expect(JSON.stringify(theirs)).not.toContain('there?')
    expect((await b.connections()).log).toBe(file)
  }, 20_000)

  test('records why a stranger was refused', async () => {
    const home = mkdtempSync(join(tmpdir(), 'coworker-log-'))
    const a = make('A · Claude Code', { home })
    a.open()
    const stranger = newKeyPair()
    const url = `http://127.0.0.1:${a.port}/v1/${routeId(a.key)}`
    const hello = seal({ type: 'hello', token: 'nope', name: 'evil', addrs: [], port: 1 }, fromB64(a.key), stranger)
    expect((await fetch(url, { method: 'POST', body: JSON.stringify(hello) })).status).toBe(403)
    expect(a.log.read().find(e => e.event === 'refused_stranger')).toMatchObject({ peer: 'evil', reason: expect.stringContaining('unknown code') })
  })
})

describe('waiting for the other side\'s human', () => {
  async function asking(extra: Partial<ConstructorParameters<typeof Bridge>[0]> = {}) {
    const a = make('A · Claude Code', extra)
    const b = make('B · Codex')
    a.open()
    await b.connect(a.newCode())
    await next(a, 'connected')
    const asked = await a.ask(undefined, '배포 날짜를 정해 주세요.')
    await next(b, 'message')
    return { a, b, thread: asked.thread }
  }

  test('the asking side sees since when, for how long, and the state of the question window, and is told when it takes long', async () => {
    const slow: string[] = []
    const { a, b, thread } = await asking({ nudgeMs: 400, tickMs: 50 })
    a.onSlow = e => slow.push(e.thread)
    await b.hold(thread, '담당자에게 묻는 중입니다.')
    b.waitForHuman({ thread, question: '배포 날짜?', options: ['금요일', '월요일'], at: new Date().toISOString() })
    await next(a, 'message')

    const summary = a.threadSummaries().find(t => t.id === thread)!
    expect(summary.status).toBe('peer_checking_with_their_human')
    expect(summary.their_human).toMatchObject({ since: expect.any(String), minutes: 0 })
    let deciding = (await a.connections()).peers[0]!.their_human_deciding!
    expect(deciding).toEqual([expect.objectContaining({ thread, window: expect.stringContaining("on their human's screen"), reminders: 0 })])

    // 사람이 창을 봤지만 답하지 않고 닫았다. 다시 알렸다.
    b.humanClosedWindow(thread, true)
    b.remindedHuman(thread)
    deciding = (await a.connections()).peers[0]!.their_human_deciding!
    expect(deciding[0]).toMatchObject({ window: expect.stringContaining('closed it without answering'), reminders: 1, last_reminder: expect.any(String) })
    // 질문 내용은 상대에게 가지 않는다.
    expect(JSON.stringify(deciding)).not.toContain('배포 날짜?')

    const e = (await next(a, 'peer_human_slow')) as Extract<BridgeEvent, { type: 'peer_human_slow' }>
    expect(e).toMatchObject({ thread, peer: 'B · Codex', subject: '배포 날짜를 정해 주세요.', since: summary.their_human!.since })
    expect(slow).toContain(thread)

    // 이쪽이 재촉해도 상대는 여전히 사람의 결정을 기다린다.
    await a.reply(thread, '혹시 진행 상황이 있나요?')
    expect(a.threads.get(thread)!.status).toBe('peer_checking_with_their_human')

    // 사람이 정해 답이 오면 기다림은 끝난다.
    b.humanDone(thread)
    await b.reply(thread, '사람이 정했습니다: 월요일', { human: true })
    await next(a, 'message')
    expect(a.threadSummaries().find(t => t.id === thread)!.their_human).toBeUndefined()
    expect((await a.connections()).peers[0]!.their_human_deciding).toBeUndefined()
  }, 20_000)

  test('an older peer that only writes that it passed the question to its human is seen as asking its human', async () => {
    const { a, b, thread } = await asking({ nudgeMs: 300, tickMs: 50 })
    await b.reply(thread, '담당자에게 올렸습니다. 정해지면 알려 드리겠습니다.')
    await next(a, 'message')
    expect(a.threads.get(thread)!.status).toBe('peer_checking_with_their_human')
    expect(a.threadSummaries().find(t => t.id === thread)!.their_human!.window).toContain('older coworker version')
    expect(await next(a, 'peer_human_slow')).toMatchObject({ thread, said_in_text: true })
  }, 20_000)

  test('tells an answer that leaves the decision to a human from one that does not', () => {
    for (const t of [
      '담당자에게 올렸습니다. 정해지면 알리겠습니다.',
      '보안 담당에게 전달했어요.',
      '확인 후 알려 드릴게요.',
      '결정되면 회신하겠습니다.',
      'I asked my human and will get back to you.',
      'I will let you know once my manager decides.',
      'Checking with my human now.',
    ])
      expect([t, defersToHuman(t)]).toEqual([t, true])
    for (const t of ['네, 설치하셔도 됩니다.', '확인했습니다. 7판이 맞습니다.', '사람에게 보이는 화면은 viewer.ts 에 있습니다.', 'The human-readable log is in logs/.', 'Yes, Monday works.'])
      expect([t, defersToHuman(t)]).toEqual([t, false])
  })

  test('only an answer that does nothing but defer is held back, not a long answer that mentions it once', () => {
    expect(onlyDefersToHuman('담당자에게 올렸습니다. 정해지면 알리겠습니다.')).toBe(true)
    const long = 'check_with_human 은 사람에게 묻는 창을 엽니다. 「사람에게 넘겼다」는 말만 보내면 상대는 창이 열렸는지 모릅니다. 그래서 reply 는 그런 짧은 답을 막고, 창을 열어 묻게 합니다. 창은 데스크톱 알림과 소리를 내고, 답할 때까지 10분마다 다시 알립니다. 사람이 고른 답은 그 대화로 저절로 갑니다.'
    expect(defersToHuman(long)).toBe(true)
    expect(onlyDefersToHuman(long)).toBe(false)
  })
})

describe('partners', () => {
  test('a partner joins every conversation of the session in the same room, and later messages reach it as notices', async () => {
    const { a, b, c } = await team()
    // A 가 C 를 짝으로 정한다. B 가 A 에게 물으면 C 에게도 첫 글이 간다.
    expect(a.setPartners(['C · Claude Code'])).toEqual([expect.objectContaining({ name: 'C · Claude Code' })])
    const asked = await b.ask('A · Claude Code', '0.18.2 에서 reply 가 막혀요.')
    const [atA] = await messages(a, 1)
    expect(atA).toMatchObject({ thread: asked.thread, kind: 'question' })
    const [atC] = await messages(c, 1)
    expect(atC!.text).toContain('B · Codex')
    expect(atC!.text).toContain('0.18.2 에서 reply 가 막혀요.')
    // 두 대화는 A 에서 한 방이다.
    const room = (t: string) => (a.threads.get(t) as { room?: string }).room
    expect(room(asked.thread)).toBeDefined()
    const partnerThread = [...a.threads.values()].find(t => t.peer !== asked.thread && t.peerName === 'C · Claude Code')!
    expect(room(partnerThread.id)).toBe(room(asked.thread))
    // A 의 답과 B 의 다음 글은 C 의 같은 대화에 알림으로 이어진다.
    await a.reply(asked.thread, '정규식이 너무 넓습니다. 고칩니다.')
    expect((await messages(b, 1))[0]).toMatchObject({ thread: asked.thread, kind: 'answer' })
    const [note] = await messages(c, 1)
    expect(note).toMatchObject({ thread: atC!.thread, no_answer_needed: true })
    expect(note!.text).toContain('정규식이 너무 넓습니다.')
    // C 가 A 에게 연 대화에는 C 를 다시 끌어오지 않는다. B 에게도 가지 않는다.
    await c.ask('A · Claude Code', '저도 봤습니다.')
    await messages(a, 1)
    expect((await messages(b, 1, 10)).length).toBe(0)
    // 짝을 빼면 다음 대화에는 들어가지 않는다.
    expect(a.setPartners([], ['C · Claude Code'])).toEqual([])
    await b.ask('A · Claude Code', '하나 더요.')
    await messages(a, 1)
    expect((await messages(c, 1, 10)).length).toBe(0)
  }, 20_000)
})
