import { afterEach, describe, expect, test } from 'bun:test'
import type { Server } from 'bun'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Bridge, routeId, type BridgeEvent, type SavedBridge } from '../src/bridge'
import { fromB64, newKeyPair, open, ReplayGuard, seal, type KeyPair } from '../src/crypto'
import { startRelay } from '../src/relay'

// 받는 쪽이 다시 켜지거나 지킴이가 다리를 넘겨받은 뒤에도, 예전에 받은 봉투를 다시 받지 않는다(2026-12-18).
// 전에는 nonce 기억이 메모리에만 있어서, 다시 켠 뒤 2시간 안에 엿본 「연결 끊음」을 다시 보내면 연결이 끊겼다.

const bridges: Bridge[] = []
const servers: Server<undefined>[] = []
let nextPort = 18400

const temp = (name: string) => mkdtempSync(join(tmpdir(), `coworker-replay-${name}-`))

function make(name: string, extra: Partial<ConstructorParameters<typeof Bridge>[0]> = {}) {
  const start = nextPort
  nextPort += 10
  const b = new Bridge({ name, ports: [start, start + 9], addrs: () => ['127.0.0.1'], retryMs: 50, connectTimeoutMs: 500, pollWaitMs: 1000, ...extra })
  bridges.push(b)
  return b
}

async function next(b: Bridge, type: BridgeEvent['type']) {
  for (let i = 0; i < 40; i++) {
    const found = (await b.wait(200)).find(e => e.type === type)
    if (found) return found
  }
  throw new Error(`no ${type} event`)
}

async function until(ok: () => boolean, ms = 8000) {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error('timed out')
    await Bun.sleep(50)
  }
}

const keysOf = (b: Bridge) => (b as unknown as { keys: KeyPair }).keys
const load = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as SavedBridge
const post = (url: string, body: string) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body })

afterEach(() => {
  for (const b of bridges.splice(0)) b.shutdown()
  for (const s of servers.splice(0)) s.stop(true)
})

describe('replay guard journal', () => {
  const alice = newKeyPair()
  const bob = newKeyPair()
  const envelope = (payload: unknown = { type: 'bye' }) => {
    const sealed = seal(payload, bob.publicKey, alice)
    return { sealed, opened: open(sealed, bob) }
  }

  test('a new guard reading the same journal refuses what the old one took', () => {
    const path = join(temp('j'), 'replay', 'x.log')
    const first = new ReplayGuard(60_000, Date.now, path)
    const e = envelope()
    expect(first.check(e.sealed, e.opened)).toBe('ok')
    const second = new ReplayGuard(60_000, Date.now, path)
    expect(second.check(e.sealed, e.opened)).toBe('again')
    // 새 봉투는 그대로 받는다.
    const f = envelope()
    expect(second.check(f.sealed, f.opened)).toBe('ok')
  })

  test('only nonces whose envelopes would be refused as too old anyway are dropped from the journal', () => {
    const path = join(temp('j'), 'x.log')
    let now = Date.now()
    const guard = new ReplayGuard(60_000, () => now, path)
    const e = envelope()
    expect(guard.check(e.sealed, e.opened, now)).toBe('ok')
    // 59초 뒤 다시 켜도 기억한다.
    now += 59_000
    expect(new ReplayGuard(60_000, () => now, path).check(e.sealed, e.opened, now)).toBe('again')
    // 기한이 지나면 일지에서 읽지 않지만, 그 봉투는 시각 검사로 거절된다.
    now += 2_000
    expect(new ReplayGuard(60_000, () => now, path).check(e.sealed, e.opened, now)).toBe('stale')
  })

  test('an envelope stamped ahead of this clock is remembered until it would be stale', () => {
    const path = join(temp('j'), 'x.log')
    const real = Date.now()
    const ahead = { sealed: seal({ type: 'bye' }, bob.publicKey, alice), opened: { type: 'bye', t: real + 50_000 } }
    expect(new ReplayGuard(60_000, () => real, path).check(ahead.sealed, ahead.opened, real)).toBe('ok')
    // 받은 때로부터 60초가 지났어도 t 로부터는 아직 60초가 안 됐다.
    const later = real + 100_000
    expect(new ReplayGuard(60_000, () => later, path).check(ahead.sealed, ahead.opened, later)).toBe('again')
  })

  test('an envelope from a version without a send time is remembered across restarts too', () => {
    const path = join(temp('j'), 'x.log')
    const old = seal(null, bob.publicKey, alice)
    expect(new ReplayGuard(60_000, Date.now, path).check(old, { type: 'bye' })).toBe('ok')
    expect(new ReplayGuard(60_000, Date.now, path).check(old, { type: 'bye' })).toBe('again')
  })

  test('a damaged journal line is skipped, and the rest still counts', () => {
    const path = join(temp('j'), 'x.log')
    const e = envelope()
    expect(new ReplayGuard(60_000, Date.now, path).check(e.sealed, e.opened)).toBe('ok')
    writeFileSync(path, `garbage\n${readFileSync(path, 'utf8')}12`)
    expect(new ReplayGuard(60_000, Date.now, path).check(e.sealed, e.opened)).toBe('again')
  })

  test('the journal is rewritten without expired lines once it grows', () => {
    const path = join(temp('j'), 'x.log')
    let now = Date.now()
    const guard = new ReplayGuard(1_000, () => now, path)
    for (let i = 0; i < 5000; i++) {
      const s = seal({ type: 'ping' }, bob.publicKey, alice)
      guard.check(s, { type: 'ping', t: now }, now)
      now += 2
    }
    const lines = readFileSync(path, 'utf8').trim().split('\n')
    expect(lines.length).toBeLessThan(5000)
    // 남은 줄은 다 아직 기한 안이다(압축한 뒤 붙은 줄 포함).
    const last = new ReplayGuard(1_000, () => now, path)
    const recent = seal({ type: 'ping' }, bob.publicKey, alice)
    expect(last.check(recent, { type: 'ping', t: now }, now)).toBe('ok')
  })

  test('past the cap the earliest nonces are let go, and envelopes that old are refused by the floor', () => {
    const path = join(temp('j'), 'x.log')
    let now = Date.now()
    const guard = new ReplayGuard(60_000, () => now, path, 100)
    const sent: { s: ReturnType<typeof seal>; t: number }[] = []
    for (let i = 0; i < 150; i++) {
      const s = seal({ type: 'ping' }, bob.publicKey, alice)
      sent.push({ s, t: now })
      expect(guard.check(s, { type: 'ping', t: now }, now)).toBe('ok')
      now += 10
    }
    const restarted = new ReplayGuard(60_000, () => now, path, 100)
    for (const { s, t } of sent) expect(restarted.check(s, { type: 'ping', t }, now)).toBe('again')
    const fresh = seal({ type: 'ping' }, bob.publicKey, alice)
    expect(restarted.check(fresh, { type: 'ping', t: now }, now)).toBe('ok')
  })
  test('one sender flooding past the cap only moves its own floor; other senders are untouched', () => {
    const path = join(temp('j'), 'x.log')
    const now = Date.now()
    const carol = newKeyPair()
    const guard = new ReplayGuard(60_000, () => now, path, 100)
    const fromBob = seal({ type: 'ping' }, bob.publicKey, carol)
    expect(guard.check(fromBob, { type: 'ping', t: now }, now)).toBe('ok')
    // alice 가 앞선 시각을 찍은 봉투를 쏟아 넣는다.
    for (let i = 0; i < 300; i++) {
      const s = seal({ type: 'ping' }, bob.publicKey, alice)
      // 넘친 뒤로는 alice 자신의 같은 시각 봉투가 floor 에 걸린다. 그건 alice 만의 일이다.
      guard.check(s, { type: 'ping', t: now + 59_000 }, now)
    }
    const restarted = new ReplayGuard(60_000, () => now, path, 100)
    // carol 의 봉투는 기억하고, carol 의 새 봉투는 막히지 않는다.
    expect(restarted.check(fromBob, { type: 'ping', t: now }, now)).toBe('again')
    expect(restarted.check(seal({ type: 'ping' }, bob.publicKey, carol), { type: 'ping', t: now }, now)).toBe('ok')
  })

  test('a sender whose clock runs slow is not blocked by its own floor once the cap is passed', () => {
    // Gemini 의 반례: 시계가 10분 느린 정상 동료가 상한을 넘겨 보낸 뒤에도, 방금 봉인한 봉투는 받아야 한다.
    const path = join(temp('j'), 'x.log')
    let now = Date.now()
    const guard = new ReplayGuard(2 * 60 * 60_000, () => now, path, 100)
    const slow = () => now - 10 * 60_000
    for (let i = 0; i < 150; i++) {
      guard.check(seal({ type: 'file' }, bob.publicKey, alice), { type: 'file', t: slow() }, now)
      now += 10
    }
    now += 30_000
    expect(guard.check(seal({ type: 'msg' }, bob.publicKey, alice), { type: 'msg', t: slow() }, now)).toBe('ok')
  })

  test('an envelope whose send time is not a number is refused', () => {
    const s = seal({ type: 'bye' }, bob.publicKey, alice)
    const guard = new ReplayGuard(60_000)
    expect(guard.check(s, { type: 'bye', t: 'soon' })).toBe('stale')
    expect(guard.check(s, { type: 'bye', t: null })).toBe('stale')
  })

  test('the same envelope written with other base64 letters does not open', () => {
    // base64 는 같은 바이트를 여러 글자로 적을 수 있다. 글자를 바꿔 nonce 기억을 지나가지 못하게 한다(Gemini 재현).
    const s = seal({ type: 'bye' }, bob.publicKey, alice)
    expect(open(s, bob)).not.toBeNull()
    expect(open({ ...s, nonce: s.nonce + '=' }, bob)).toBeNull()
    expect(open({ ...s, nonce: ' ' + s.nonce }, bob)).toBeNull()
    expect(open({ ...s, nonce: s.nonce + '=\n#floor x 9999999999999' }, bob)).toBeNull()
    expect(open({ ...s, from: s.from + '=' }, bob)).toBeNull()
    // guard 만 쓰는 곳에서도 한 줄을 둘로 만들 글자는 받지 않는다.
    const guard = new ReplayGuard(60_000)
    expect(guard.check({ ...s, nonce: s.nonce + '\n#floor x 1' }, open(s, bob))).toBe('again')
  })

  test('cutting back past the cap with many senders stays quick', () => {
    let now = Date.now()
    const guard = new ReplayGuard(2 * 60 * 60_000, () => now)
    // 봉인은 이 시험이 보려는 것이 아니라 비싸서, 판정에 쓰는 칸만 채운 봉투를 쓴다.
    const senders = Array.from({ length: 10 }, (_, i) => `sender${i}`)
    const started = performance.now()
    for (let i = 0; i < 70_000; i++) {
      guard.check({ from: senders[i % 10]!, nonce: `n${i}`, box: '' }, { type: 'ping', t: now }, now)
      if (i % 100 === 0) now++
    }
    // 예전 구현(보낸 쪽마다 한두 개씩 깎으며 전체를 다시 훑음)은 같은 일에 몇 초가 걸렸다.
    expect(performance.now() - started).toBeLessThan(2000)
  })

  test('peek remembers nothing until commit', () => {
    const path = join(temp('j'), 'x.log')
    const guard = new ReplayGuard(60_000, Date.now, path)
    const e = envelope()
    expect(guard.peek(e.sealed, e.opened)).toBe('ok')
    expect(guard.peek(e.sealed, e.opened)).toBe('ok')
    expect(existsSync(path)).toBe(false)
    guard.commit(e.sealed, e.opened)
    expect(guard.peek(e.sealed, e.opened)).toBe('again')
    expect(new ReplayGuard(60_000, Date.now, path).peek(e.sealed, e.opened)).toBe('again')
  })
})

describe('an envelope captured before a restart is refused after it', () => {
  // A 가 받는 쪽. B 가 보낸 「연결 끊음」을 누가 엿봤다. B 는 이어져 있다.
  async function setup(extra: Partial<ConstructorParameters<typeof Bridge>[0]> = {}) {
    const dir = temp('pair')
    const home = join(dir, 'home-a')
    const saveTo = join(dir, 'a.json')
    const a = make('A · Claude Code', { home, saveTo, ...extra })
    a.open()
    const b = make('B · Codex', extra.relay ? { relay: extra.relay, addrs: () => [] } : {})
    await b.connect(a.newCode())
    await next(a, 'connected')
    return { a, b, home, saveTo }
  }

  // 받는 쪽을 끄고 같은 상태로 다시 연다. keeper 면 지킴이가 넘겨받은 것과 같다.
  function restart(a: Bridge, home: string, saveTo: string, extra: Partial<ConstructorParameters<typeof Bridge>[0]> = {}, saveNext = saveTo) {
    const port = a.port
    a.shutdown()
    const a2 = Bridge.restore(load(saveTo), { home, saveTo: saveNext, ports: [port, port + 9], addrs: () => ['127.0.0.1'], retryMs: 50, connectTimeoutMs: 500, pollWaitMs: 1000, ...extra })
    bridges.push(a2)
    return a2
  }

  for (const keeper of [false, true])
    test(`bye, sent directly, after ${keeper ? 'the keeper took the bridge over' : 'the session restarted'}`, async () => {
      const { a, b, home, saveTo } = await setup()
      const url = `http://127.0.0.1:${a.port}/v1/${routeId(a.key)}`
      const bye = JSON.stringify(seal({ type: 'bye' }, fromB64(a.key), keysOf(b)))
      expect((await post(url, bye)).status).toBe(200)
      expect(a.peers.has(b.key)).toBe(false)
      // 사람이 새 코드로 다시 잇는다.
      await b.connect(a.newCode())
      await until(() => a.peers.has(b.key))
      const a2 = restart(a, home, saveTo, keeper ? { keeper: true } : {})
      await until(() => a2.peers.has(b.key))
      // 첫 bye 로 생긴 소식(저장돼 다시 켠 뒤에도 남은 것)은 먼저 읽어 둔다.
      await a2.wait(300)
      const again = await post(url, bye)
      expect(again.status).toBe(409)
      expect(await again.text()).toBe('already received')
      expect(a2.peers.has(b.key)).toBe(true)
      expect((await a2.wait(300)).filter(e => e.type === 'peer_closed')).toEqual([])
      if (!keeper) {
        // 진짜로 다시 보낸 글은 그대로 들어온다.
        await b.ask(undefined, 'still here?')
        expect(await next(a2, 'message')).toMatchObject({ text: 'still here?' })
      }
    }, 20_000)

  test('bye, sent again through the relay mailbox, after a restart', async () => {
    const server = startRelay({ port: 0, hostname: '127.0.0.1', holdMs: 5000 })
    servers.push(server)
    const relay = `http://127.0.0.1:${server.port}`
    const { a, b, home, saveTo } = await setup({ relay, addrs: () => [] })
    expect(await a.relayReady(2000)).toBe('ok')
    const box = a.addrs()[0]!
    const bye = JSON.stringify(seal({ type: 'bye' }, fromB64(a.key), keysOf(b)))
    expect((await post(box, bye)).status).toBe(200)
    expect(a.peers.has(b.key)).toBe(false)
    await b.connect(a.newCode())
    await until(() => a.peers.has(b.key))
    const a2 = restart(a, home, saveTo, { relay, addrs: () => [] })
    expect(await a2.relayReady(2000)).toBe('ok')
    expect(a2.addrs()[0]).toBe(box)
    await until(() => a2.peers.has(b.key))
    expect((await post(box, bye)).status).toBe(409)
    expect(a2.peers.has(b.key)).toBe(true)
  }, 20_000)

  test('hello, sent again after a restart, neither announces a reconnect nor changes the address', async () => {
    const { a, b, home, saveTo } = await setup()
    const url = `http://127.0.0.1:${a.port}/v1/${routeId(a.key)}`
    // B 가 예전에 보낸 인사. 그 뒤로 B 의 주소는 바뀔 수 있다.
    const hello = JSON.stringify(seal({ type: 'hello', name: 'B · Codex', addrs: ['127.0.0.1', '192.0.2.7'], port: b.port, back: true }, fromB64(a.key), keysOf(b)))
    expect((await post(url, hello)).status).toBe(200)
    const a2 = restart(a, home, saveTo)
    await until(() => a2.peers.has(b.key))
    const peer = a2.peers.get(b.key)!
    // 다시 켠 뒤 B 의 주소가 바뀌었다고 하자.
    peer.addrs = ['127.0.0.1']
    await a2.wait(300)
    const again = await post(url, hello)
    expect(again.status).toBe(409)
    expect(a2.peers.get(b.key)!.addrs).toEqual(['127.0.0.1'])
    expect((await a2.wait(300)).filter(e => e.type === 'connected')).toEqual([])
  }, 20_000)

  test('a bridge that was handed over takes nothing more, so the one that took it over gets it', async () => {
    const { a, b } = await setup()
    const url = `http://127.0.0.1:${a.port}/v1/${routeId(a.key)}`
    ;(a as unknown as { handedOver: boolean }).handedOver = true
    const ping = seal({ type: 'ping' }, fromB64(a.key), keysOf(b))
    const res = await post(url, JSON.stringify(ping))
    expect(res.status).toBe(503)
    // 넘겨받은 쪽이 같은 봉투를 받을 수 있게, 넘겨준 쪽은 그 nonce 를 적지 않는다.
    const journal = join((a as unknown as { opts: { home: string } }).opts.home, 'replay', `${routeId(a.key)}.log`)
    expect(readFileSync(journal, 'utf8')).not.toContain(ping.nonce)
  })


  test('envelopes from a stranger without a code are not written down', async () => {
    const { a, home } = await setup()
    const journal = join(home, 'replay', `${routeId(a.key)}.log`)
    const strangers: string[] = []
    const url = `http://127.0.0.1:${a.port}/v1/${routeId(a.key)}`
    for (let i = 0; i < 20; i++) {
      const stranger = newKeyPair()
      strangers.push(Buffer.from(stranger.publicKey).toString('base64'))
      expect((await post(url, JSON.stringify(seal({ type: 'hello', token: 'guess', name: 'evil', addrs: [], port: 1 }, fromB64(a.key), stranger)))).status).toBe(403)
      expect((await post(url, JSON.stringify(seal({ type: 'bye' }, fromB64(a.key), stranger)))).status).toBe(403)
    }
    const written = readFileSync(journal, 'utf8')
    for (const s of strangers) expect(written).not.toContain(s)
  })

  test('a handover sealed with its own key is taken only from this PC directly, not through a relay', async () => {
    const { a } = await setup()
    const own = seal({ type: 'handover' }, fromB64(a.key), keysOf(a))
    const respond = (a as unknown as { respond: (s: unknown, seenAt: string | undefined, relayed?: boolean) => Promise<{ status: number }> }).respond.bind(a)
    expect((await respond(own, undefined, true)).status).toBe(403)
    expect((await respond(own, '192.0.2.10')).status).toBe(403)
    expect((a as unknown as { handedOver: boolean }).handedOver).toBe(false)
  })


  test('bye, sent again after another session took the bridge over under a new name', async () => {
    // 새 세션이 앞 세션의 다리를 이어받으면 상태 파일 이름이 바뀐다(session.ts resumeBridge). 일지는 다리의 키를 따라간다.
    const { a, b, home, saveTo } = await setup()
    const url = `http://127.0.0.1:${a.port}/v1/${routeId(a.key)}`
    const bye = JSON.stringify(seal({ type: 'bye' }, fromB64(a.key), keysOf(b)))
    expect((await post(url, bye)).status).toBe(200)
    await b.connect(a.newCode())
    await until(() => a.peers.has(b.key))
    const a2 = restart(a, home, saveTo, {}, join(home, '..', 'another-session.json'))
    await until(() => a2.peers.has(b.key))
    expect((await post(url, bye)).status).toBe(409)
    expect(a2.peers.has(b.key)).toBe(true)
  }, 20_000)

  test('bye, carried again by a group session (peer_req), after a restart', async () => {
    const { a, b, home, saveTo } = await setup()
    const bye = JSON.stringify(seal({ type: 'bye' }, fromB64(a.key), keysOf(b)))
    type Relay = { handlePeerRelay: (from: unknown, p: unknown) => Promise<{ type: string; status?: number } | null>; peers: Map<string, unknown> }
    // 같은 그룹의 세션(여기서는 B 자신의 연결)이 B 의 봉투를 안쪽에 담아 넘긴다.
    const carry = (x: Bridge, id: string) => {
      const inner = x as unknown as Relay
      return inner.handlePeerRelay(inner.peers.get(b.key), { type: 'peer_req', id, from: b.key, to: x.key, body: bye })
    }
    expect(await carry(a, 'r1')).toMatchObject({ type: 'peer_res', status: 200 })
    await b.connect(a.newCode())
    await until(() => a.peers.has(b.key))
    const a2 = restart(a, home, saveTo)
    await until(() => a2.peers.has(b.key))
    expect(await carry(a2, 'r2')).toMatchObject({ type: 'peer_res', status: 409 })
    expect(a2.peers.has(b.key)).toBe(true)
  }, 20_000)

  test('an old answer handed back after a restart is not taken', async () => {
    const { a, b, home, saveTo } = await setup()
    // 중계 서버나 길목에 선 사람이 B 의 예전 답 봉투를 쥐고 있다가, 다시 켠 A 의 요청에 그것을 돌려준다.
    const old = JSON.stringify(seal({ type: 'ok' }, fromB64(a.key), keysOf(b)))
    const fake = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response(old, { headers: { 'content-type': 'application/json' } }) })
    try {
      type Inner = { peers: Map<string, { port: number }>; deliverTo: (peer: unknown, addr: string, body: string, ms: number) => Promise<unknown> }
      const ask = (x: Bridge) => {
        const inner = x as unknown as Inner
        return inner.deliverTo({ ...inner.peers.get(b.key)!, port: fake.port }, '127.0.0.1', '{}', 2000)
      }
      expect(await ask(a)).toMatchObject({ type: 'ok' })
      const a2 = restart(a, home, saveTo)
      expect(await ask(a2)).toBeNull()
    } finally {
      fake.stop(true)
    }
  }, 20_000)

  test('an answer that does not fit the request does not count as delivered', async () => {
    const { a, b } = await setup()
    // 중계 서버가 poll 의 새 답(batch)을 쥐고 있다가 글의 답으로 꽂는다. 이쪽은 아직 ok 를 받은 적이 없다.
    const batch = JSON.stringify(seal({ type: 'batch', items: [] }, fromB64(a.key), keysOf(b)))
    const fake = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response(batch, { headers: { 'content-type': 'application/json' } }) })
    try {
      // B 는 꺼져 있어 가져가지도 않는다. 이쪽이 직접 보내는 길만 남는다.
      b.shutdown()
      const peer = a.peers.get(b.key)!
      ;(peer as unknown as { lastPollAt?: number }).lastPollAt = 0
      peer.addrs = ['127.0.0.1']
      peer.port = fake.port!
      peer.lastAddr = undefined
      const sent = await a.ask(undefined, 'Did this arrive?')
      expect(sent.delivery).toBe('queued')
      // 맞지 않는 답을 준 주소를 닿은 곳으로 삼지 않는다.
      expect(peer.lastAddr).toBeUndefined()
    } finally {
      fake.stop(true)
    }
  })

  test('a greeting posted directly that names only loopback addresses still teaches where it came from', async () => {
    // IPv6 만 쓰는 망의 Windows 는 내놓을 주소가 127.0.0.1 뿐이다. 걸러져 비면 보낸 IP 로만 직접 주소를 안다.
    const { a, b } = await setup()
    const url = `http://127.0.0.1:${a.port}/v1/${routeId(a.key)}`
    const hello = JSON.stringify(seal({ type: 'hello', name: 'B · Codex', addrs: [], port: b.port }, fromB64(a.key), keysOf(b)))
    expect((await post(url, hello)).status).toBe(200)
    expect(a.peers.get(b.key)!.addrs).toEqual(['127.0.0.1'])
  })

  test('a greeting from a session that is not relay only still teaches its address, even when its only other address is a mailbox', async () => {
    // IPv6 만 쓰는 Windows 에 중계 서버를 둔 세션: 인사 주소는 ['127.0.0.1', 우편함]. 루프백이 걸러져도 보낸 IP 를 배운다(Gemini 반례).
    const { a, b } = await setup()
    const box = 'http://127.0.0.1:9/v1/box/abcdefghijklmnopqrstuv'
    const hello = seal({ type: 'hello', name: 'B · Codex', addrs: ['127.0.0.1', box], port: b.port }, fromB64(a.key), keysOf(b))
    const respond = (a as unknown as { respond: (s: unknown, seenAt: string | undefined, relayed?: boolean) => Promise<{ status: number }> }).respond.bind(a)
    expect((await respond(hello, '2001:db8::2', false)).status).toBe(200)
    expect(a.peers.get(b.key)!.addrs).toEqual(['2001:db8::2', box])
  })

  test('a greeting that names no direct address does not get the address it was posted from', async () => {
    const { a, b } = await setup()
    const url = `http://127.0.0.1:${a.port}/v1/${routeId(a.key)}`
    // 중계 전용 상대의 새 인사를, 우편함 대신 누군가 이쪽 포트로 바로 넘겼다.
    const box = 'http://127.0.0.1:9/v1/box/abcdefghijklmnopqrstuv'
    const hello = JSON.stringify(seal({ type: 'hello', name: 'B · Codex', addrs: [box], port: 9 }, fromB64(a.key), keysOf(b)))
    expect((await post(url, hello)).status).toBe(200)
    expect(a.peers.get(b.key)!.addrs).toEqual([box])
  })

  test('closing the bridge removes its journal with its saved state', async () => {
    const { a, home } = await setup()
    const journal = join(home, 'replay', `${routeId(a.key)}.log`)
    expect(existsSync(journal)).toBe(true)
    await a.close()
    expect(existsSync(journal)).toBe(false)
  })
})
