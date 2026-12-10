import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import type { Server } from 'bun'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Bridge, cleanGroupKeys, peerId, routeId, type BridgeEvent, type GroupKeyNote, type SavedBridge } from '../src/bridge'
import { fromB64, open, seal } from '../src/crypto'
import { startRelay } from '../src/relay'
import { Viewer } from '../src/viewer'

const root = join(import.meta.dir, '..')
const opened: Bridge[] = []
const relays: Server<undefined>[] = []
const viewers: Viewer[] = []
const clients: Client[] = []
const temps: string[] = []
let nextPort = 20400

function tempDir(label: string) {
  const dir = mkdtempSync(join(tmpdir(), `coworker-gkm-${label}-`))
  temps.push(dir)
  return dir
}

const baseOptions = { addrs: () => ['127.0.0.1'], retryMs: 50, connectTimeoutMs: 500 }

function make(name: string, extra: Partial<ConstructorParameters<typeof Bridge>[0]> = {}) {
  const start = nextPort
  nextPort += 10
  const b = new Bridge({ name, ports: [start, start + 9], home: extra.home ?? tempDir('home'), ...baseOptions, ...extra })
  opened.push(b)
  return b
}

afterEach(async () => {
  for (const c of clients.splice(0)) await c.close().catch(() => {})
  for (const v of viewers.splice(0)) v.stop()
  for (const b of opened.splice(0)) b.shutdown()
  for (const r of relays.splice(0)) r.stop(true)
})

afterAll(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true })
})

const peerNames = (b: Bridge) => [...b.peers.values()].map(p => p.name).sort()

async function until(what: string, ok: () => boolean, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(25)) if (ok()) return
  throw new Error(`timed out: ${what}`)
}

async function eventOf<T extends BridgeEvent['type']>(
  b: Bridge,
  type: T,
  match: (e: Extract<BridgeEvent, { type: T }>) => boolean = () => true,
): Promise<Extract<BridgeEvent, { type: T }>> {
  for (let i = 0; i < 60; i++) {
    const found = (await b.wait(100)).find((e): e is Extract<BridgeEvent, { type: T }> => e.type === type && match(e as Extract<BridgeEvent, { type: T }>))
    if (found) return found
  }
  throw new Error(`no ${type} event on ${b.name}`)
}

async function mcpSession(env: Record<string, string> = {}) {
  const client = new Client({ name: 'test-mcp-client', version: '1.0.0' })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(root, 'src', 'mcp.ts')],
      env: {
        ...process.env,
        COWORKER_HOME: env.COWORKER_HOME ?? tempDir('mcp-home'),
        COWORKER_CHANNEL: 'off',
        CLAUDE_CODE_SESSION_ID: '',
        COWORKER_AUTO_UPDATE: 'off',
        COWORKER_NOTIFY: 'off',
        COWORKER_KEEP: 'off',
        COWORKER_RELAY: '',
        COWORKER_RELAY_KEY: '',
        ...env,
      } as Record<string, string>,
      stderr: 'inherit',
    }),
  )
  clients.push(client)
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] }
    const text = res.content[0]?.text ?? ''
    if (res.isError) throw new Error(text)
    return JSON.parse(text)
  }
  return { client, call }
}

describe('group fixed key visibility', () => {
  test('propagates makeFixedKey, first-PC binding with sessions, restore without duplicate events, and revokeFixed across the group', async () => {
    const bSaveDir = tempDir('b-save')
    const bSaveTo = join(bSaveDir, 'b.json')
    const a = make('A · 호스트')
    const b = make('B · 동료', { saveTo: bSaveTo })
    const c = make('C · 외부합류')

    await b.connect(a.newCode())
    await until('A and B connected', () => a.peers.has(b.key) && b.peers.has(a.key))

    // A가 고정 키를 만들면 B가 group_keys를 받아 목록과 이벤트를 갱신한다.
    const fk = a.makeFixedKey('외부')
    const addedEv = await eventOf(b, 'group_fixed_key', e => e.action === 'added' && e.key.id === fk.id)
    expect(addedEv).toMatchObject({
      type: 'group_fixed_key',
      action: 'added',
      key: { id: fk.id, name: '외부', bound: false, sessions: [] },
      by: a.name,
      by_id: peerId(a.key),
    })
    expect(b.groupFixedKeys()).toEqual([
      {
        id: fk.id,
        name: '외부',
        bound: false,
        made: expect.any(String),
        sessions: [],
        issuedBy: a.name,
        issuedById: peerId(a.key),
      },
    ])

    // B를 저장 후 복원해도 groupKeys가 유지되며, 동일 목록 재인사 시 중복 이벤트가 발생하지 않는다.
    b.persist()
    const bPort = b.port
    b.shutdown()
    const saved = JSON.parse(readFileSync(bSaveTo, 'utf8')) as SavedBridge
    expect(saved.peers[0]?.groupKeys).toEqual([expect.objectContaining({ id: fk.id, name: '외부', bound: false })])
    const b2 = Bridge.restore(saved, { ports: [bPort, bPort + 9], home: tempDir('b2-home'), ...baseOptions, saveTo: bSaveTo })
    opened.push(b2)
    expect(b2.groupFixedKeys()).toEqual([expect.objectContaining({ id: fk.id, name: '외부', bound: false, issuedBy: a.name })])
    await Bun.sleep(250)
    expect((await b2.wait(0)).filter(e => e.type === 'group_fixed_key')).toEqual([])

    // C가 고정 키로 A에 들어오면 B2와 자동 연결되고, B2는 bound: true와 sessions 갱신 및 bound 이벤트를 받는다.
    await c.connect(fk.code)
    await until('C and B2 auto-connected directly', () => b2.peers.has(c.key) && c.peers.has(b2.key))
    const boundEv = await eventOf(b2, 'group_fixed_key', e => e.action === 'bound' && e.key.id === fk.id)
    expect(boundEv).toMatchObject({
      type: 'group_fixed_key',
      action: 'bound',
      key: { id: fk.id, name: '외부', bound: true, sessions: [`${c.name} [${peerId(c.key)}]`] },
      by: a.name,
      by_id: peerId(a.key),
    })
    expect(b2.groupFixedKeys()).toEqual([
      expect.objectContaining({
        id: fk.id,
        name: '외부',
        bound: true,
        sessions: [`${c.name} [${peerId(c.key)}]`],
        issuedBy: a.name,
        issuedById: peerId(a.key),
      }),
    ])
    // C도 hello_ack.groupKeys를 통해 A의 고정 키 상태를 본다.
    expect(c.groupFixedKeys()).toEqual([expect.objectContaining({ id: fk.id, name: '외부', bound: true, issuedBy: a.name })])

    // A가 고정 키를 회수하면 B2 목록에서 지워지고 revoked 이벤트를 받는다.
    await a.revokeFixed(fk.id)
    const revokedEv = await eventOf(b2, 'group_fixed_key', e => e.action === 'revoked' && e.key.id === fk.id)
    expect(revokedEv).toMatchObject({
      type: 'group_fixed_key',
      action: 'revoked',
      key: { id: fk.id, name: '외부', bound: true, sessions: [] },
      by: a.name,
      by_id: peerId(a.key),
    })
    expect(b2.groupFixedKeys()).toEqual([])
  }, 15_000)

  test('fixed-key joiner auto-connects to existing group peers over 1-hop peer_relay and updates bound/sessions', async () => {
    const r = startRelay({ port: 0, hostname: '127.0.0.1', holdMs: 30_000 })
    relays.push(r)
    const relayUrl = `http://127.0.0.1:${r.port}`

    const a = make('A · 중계호스트', { relay: relayUrl, relayOnly: true, addrs: () => [], relayTimeoutMs: 4000 })
    a.open()
    expect(await a.relayReady(3000)).toBe('ok')
    const b = make('B · NAT동료', { addrs: () => [], relayTimeoutMs: 4000 })
    const c = make('C · 고정키외부', { addrs: () => [], relayTimeoutMs: 4000 })

    await b.connect(a.newCode())
    await until('A and B connected', () => a.peers.has(b.key) && b.peers.has(a.key))

    const fk = a.makeFixedKey('외부고정')
    await eventOf(b, 'group_fixed_key', e => e.action === 'added' && e.key.id === fk.id)

    await c.connect(fk.code)
    await until('B and C auto-connected via 1-hop peer_relay', () => b.peers.has(c.key) && c.peers.has(b.key), 8000)
    expect(b.links().find(l => l.key === c.key)).toMatchObject({ state: 'connected', via: 'relay' })
    await until(
      'B sees bound fixed key with C session',
      () => b.groupFixedKeys().some(k => k.id === fk.id && k.bound && k.sessions.includes(`${c.name} [${peerId(c.key)}]`)),
    )

    // 1홉 중계로 C ↔ B 간 양방향 질문·답이 오간다.
    const q = await c.ask('B', 'fixed key peer relay ping')
    expect(q.delivery).toBe('delivered')
    await eventOf(b, 'message', e => e.text === 'fixed key peer relay ping')
    await b.reply(q.thread, 'fixed key peer relay pong')
    await eventOf(c, 'message', e => e.text === 'fixed key peer relay pong')
  }, 20_000)

  test('shares fixed keys on allowFixed and addToGroup, and clears on dropPeer / close', async () => {
    const a = make('A · 호스트')
    const b = make('B · 동료')
    const p = make('P · 개인에서그룹')

    await b.connect(a.newCode())
    await p.connect(a.newCode({ private: true }))
    await until('A connected to B and P', () => a.peers.size === 2)

    const fk = a.makeFixedKey('기존키')
    await until('B receives 기존키', () => b.groupFixedKeys().some(k => k.id === fk.id))
    // 개인용 상태인 P는 받지 않는다.
    await Bun.sleep(150)
    expect(p.groupFixedKeys()).toEqual([])

    // P를 그룹에 넣으면 A의 고정 키를 받는다.
    expect(await a.addToGroup('P')).toMatchObject({ state: 'joined' })
    await until('P receives 기존키 after addToGroup', () => p.groupFixedKeys().some(k => k.id === fk.id))

    // A가 P에게 allowFixed를 부여하면 B도 새 고정 키를 본다.
    const allowed = await a.allowFixed('P')
    await until('B sees allowed key for P', () => b.groupFixedKeys().some(k => k.id === allowed.id && k.bound))

    // A가 브릿지를 닫으면 B에서 A의 groupKeys가 즉시 지워진다.
    await a.close()
    await until('B drops A and clears groupFixedKeys', () => !b.peers.has(a.key))
    expect(b.groupFixedKeys()).toEqual([])
  }, 15_000)

  test('exposes group_fixed_keys in MCP list_connections and group_fixed_key in inbox', async () => {
    const a = await mcpSession()
    const b = await mcpSession()

    const openedA = await a.call('open_bridge', { name: 'MCP-A' })
    await b.call('connect', { code: openedA.code, name: 'MCP-B' })

    const fixed = await a.call('open_bridge', { fixed_for: '외부기획' })
    let found = false
    for (let i = 0; i < 40; i++) {
      const conns = await b.call('list_connections')
      if (conns.group_fixed_keys?.some((k: { id: string; name: string; issuedBy: string }) => k.id === fixed.fixed_key && k.name === '외부기획' && k.issuedBy === 'MCP-A')) {
        found = true
        break
      }
      await Bun.sleep(50)
    }
    expect(found).toBe(true)

    const box = await b.call('inbox')
    expect(box.events).toContainEqual(
      expect.objectContaining({
        type: 'group_fixed_key',
        action: 'added',
        key: expect.objectContaining({ id: fixed.fixed_key, name: '외부기획', bound: false }),
        by: 'MCP-A',
      }),
    )
    expect(box.next).toContain('group_fixed_key')
  }, 30_000)
})

describe('security and isolation', () => {
  test('wire group_keys and hello_ack.groupKeys payloads carry metadata only without tokens, pc verifiers, or raw codes', async () => {
    const a = make('A · 보안호스트')
    const b = make('B · 감시동료')
    const c = make('C · 고정사용자')

    await b.connect(a.newCode())
    await until('A and B connected', () => a.peers.has(b.key) && b.peers.has(a.key))

    // B로 들어오는 실제 HTTP 봉투를 가로채서 복호화해 wire 페이로드를 직접 검사한다.
    const captured: unknown[] = []
    const origRespond = (b as any).respond.bind(b)
    ;(b as any).respond = async (sealed: unknown, seenAt: string | undefined, relayed: boolean, hold?: () => void) => {
      const decoded = open(sealed, b.keys)
      if (decoded) captured.push(decoded)
      return origRespond(sealed, seenAt, relayed, hold)
    }

    const fk = a.makeFixedKey('보안키')
    await until('B received group_keys wire frame', () => captured.some((p: any) => p.type === 'group_keys'))
    await c.connect(fk.code)
    await until(
      'B received bound group_keys wire frame',
      () => captured.some((p: any) => p.type === 'group_keys' && p.keys?.[0]?.bound === true),
    )

    const grant = [...((a as any).grants as Map<string, { id: string; token: string; pc?: string }>).values()][0]!
    expect(grant.token).toBeTruthy()
    expect(grant.pc).toBeTruthy()

    const wireGroupKeys = captured.filter((p: any) => p.type === 'group_keys') as { type: 'group_keys'; keys: GroupKeyNote[] }[]
    expect(wireGroupKeys.length).toBeGreaterThanOrEqual(2)
    for (const frame of wireGroupKeys) {
      const raw = JSON.stringify(frame)
      expect(raw).not.toContain(grant.token)
      expect(raw).not.toContain(grant.pc!)
      expect(raw).not.toContain('cw1.')
      for (const note of frame.keys) {
        expect(Object.keys(note).sort()).toEqual(['bound', 'id', 'made', 'name', 'sessions'])
      }
    }

    // hello_ack.groupKeys 도 실제 봉투를 열어 비밀값 없음을 확인한다.
    const hello = seal(
      { type: 'hello', name: b.name, addrs: ['127.0.0.1'], port: b.port, can: ['files', 'refusals', 'group', 'needs_human', 'fixed', 'peer_relay', 'group_keys'] },
      fromB64(a.key),
      b.keys,
    )
    const res = await fetch(`http://127.0.0.1:${a.port}/v1/${routeId(a.key)}`, { method: 'POST', body: JSON.stringify(hello) })
    expect(res.status).toBe(200)
    const ack = open(await res.json(), b.keys) as { type: string; groupKeys?: GroupKeyNote[] }
    expect(ack.type).toBe('hello_ack')
    expect(ack.groupKeys).toHaveLength(1)
    const rawAck = JSON.stringify(ack.groupKeys)
    expect(rawAck).not.toContain(grant.token)
    expect(rawAck).not.toContain(grant.pc!)
    expect(rawAck).not.toContain('cw1.')
    expect(Object.keys(ack.groupKeys![0]!).sort()).toEqual(['bound', 'id', 'made', 'name', 'sessions'])

    // cleanGroupKeys 방어적 검증: undefined vs [], 추가 필드 제거, 잘못된 항목 무시.
    expect(cleanGroupKeys(undefined)).toBeUndefined()
    expect(cleanGroupKeys('bad')).toBeUndefined()
    expect(cleanGroupKeys([])).toEqual([])
    expect(
      cleanGroupKeys([
        { id: 'k1', name: '정상', bound: true, made: '2026-12-10T00:00:00.000Z', sessions: ['S1'], token: 'secret', pc: 'verifier', code: 'cw1.xxx' },
        { id: 'k1', name: '중복무시', bound: false, made: '2026-12-10T00:00:00.000Z', sessions: [] },
        { id: '', name: '빈ID', bound: false, made: '2026-12-10T00:00:00.000Z', sessions: [] },
        { id: 'k2', name: '잘못된bound', bound: 'yes', made: '2026-12-10T00:00:00.000Z', sessions: [] },
      ]),
    ).toEqual([{ id: 'k1', name: '정상', bound: true, made: '2026-12-10T00:00:00.000Z', sessions: ['S1'] }])
  }, 15_000)

  test('private 1-on-1 peer never receives group_keys/hello_ack.groupKeys and cannot inject groupKeys', async () => {
    const a = make('A · 그룹호스트')
    const p = make('P · 개인1대1')
    a.open()
    a.makeFixedKey('그룹전용키')

    await p.connect(a.newCode({ private: true }))
    await until('A and P connected privately', () => a.peers.get(p.key)?.private === true && p.peers.get(a.key)?.private === true)
    expect(p.groupFixedKeys()).toEqual([])

    // 개인 상대가 재인사를 보내도 hello_ack에 groupKeys·members가 실리지 않는다.
    const hello = seal({ type: 'hello', name: p.name, addrs: ['127.0.0.1'], port: p.port }, fromB64(a.key), p.keys)
    const ackRes = await fetch(`http://127.0.0.1:${a.port}/v1/${routeId(a.key)}`, { method: 'POST', body: JSON.stringify(hello) })
    const ack = open(await ackRes.json(), p.keys) as { type: string; groupKeys?: unknown; members?: unknown }
    expect(ack.type).toBe('hello_ack')
    expect(ack.groupKeys).toBeUndefined()
    expect(ack.members).toBeUndefined()

    // A가 새 고정 키를 만들어도 개인 상대에게는 전송되지 않는다.
    a.makeFixedKey('또다른그룹키')
    await Bun.sleep(200)
    expect(p.groupFixedKeys()).toEqual([])

    // 개인 상대가 조작된 group_keys를 보내도 A가 무시한다.
    const spoof = seal(
      { type: 'group_keys', keys: [{ id: 'spoof1', name: '위조키', bound: false, made: new Date().toISOString(), sessions: [] }] },
      fromB64(a.key),
      p.keys,
    )
    const spoofRes = await fetch(`http://127.0.0.1:${a.port}/v1/${routeId(a.key)}`, { method: 'POST', body: JSON.stringify(spoof) })
    expect(spoofRes.status).toBe(200)
    expect(a.groupFixedKeys()).toEqual([])
    expect((await a.wait(0)).filter(e => e.type === 'group_fixed_key')).toEqual([])
  }, 15_000)
})

describe('self-healing reconnect mesh', () => {
  test('reconnecting peer receives members and groupKeys in hello_ack, host sends symmetric introduce, and peers auto-connect with no loop', async () => {
    const dir = tempDir('mesh-direct')
    const bSaveTo = join(dir, 'b.json')
    const a = make('A · 호스트')
    const b = make('B · 재연결동료', { saveTo: bSaveTo })
    const c = make('C · 중간합류')

    await b.connect(a.newCode())
    await until('A and B connected', () => a.peers.has(b.key) && b.peers.has(a.key))

    // B가 오프라인인 동안 C가 A에 합류하고, A는 고정 키도 만든다.
    b.persist()
    const bPort = b.port
    b.shutdown()

    const fk = a.makeFixedKey('부재중키')
    await c.connect(a.newCode())
    await until('A and C connected', () => a.peers.has(c.key) && c.peers.has(a.key))

    // C가 B에 대한 소개 대기를 잃어버린 상황을 만든다(예: 재시작/유실).
    ;(c as any).invites.clear()
    expect(c.peers.has(b.key)).toBe(false)
    expect(c.connecting()).toEqual([])

    // B가 재시작해 A에 다시 인사(sayHello -> welcomeBack)한다.
    const savedB = JSON.parse(readFileSync(bSaveTo, 'utf8')) as SavedBridge
    const b2 = Bridge.restore(savedB, { ports: [bPort, bPort + 9], home: tempDir('b2-mesh'), ...baseOptions, saveTo: bSaveTo })
    opened.push(b2)

    await until('B2 and C auto-connected after reconnect', () => b2.peers.has(c.key) && c.peers.has(b2.key), 8000)
    expect(b2.groupFixedKeys()).toEqual([expect.objectContaining({ id: fk.id, name: '부재중키', issuedBy: a.name })])

    // B2 ↔ C 직접 대화 검증.
    const q = await b2.ask('C', 'healed direct hello')
    expect(q.delivery).toBe('delivered')
    await eventOf(c, 'message', e => e.text === 'healed direct hello')
    await c.reply(q.thread, 'healed direct reply')
    await eventOf(b2, 'message', e => e.text === 'healed direct reply')

    // 안정화된 뒤 hello/introduce 무한 루프가 돌지 않는지 확인한다.
    let extraWelcomes = 0
    for (const node of [a, b2, c]) {
      const orig = (node as any).welcomeBack.bind(node)
      ;(node as any).welcomeBack = (...args: unknown[]) => {
        extraWelcomes++
        return orig(...args)
      }
    }
    await Bun.sleep(400)
    expect(extraWelcomes).toBe(0)
  }, 15_000)

  test('reconnecting peer heals mesh over 1-hop peer_relay even when direct addresses are unreachable and C lost invites', async () => {
    const r = startRelay({ port: 0, hostname: '127.0.0.1', holdMs: 30_000 })
    relays.push(r)
    const relayUrl = `http://127.0.0.1:${r.port}`

    const a = make('A · 중계호스트', { relay: relayUrl, relayOnly: true, addrs: () => [], relayTimeoutMs: 4000 })
    a.open()
    expect(await a.relayReady(3000)).toBe('ok')
    const b = make('B · 재연결NAT', { addrs: () => [], relayTimeoutMs: 4000 })
    const c = make('C · 합류NAT', { addrs: () => [], relayTimeoutMs: 4000 })

    await b.connect(a.newCode())
    await until('A and B connected', () => a.peers.has(b.key) && b.peers.has(a.key))

    // C가 합류하고 양쪽의 소개 대기를 비워 미연결 상태로 만든다.
    await c.connect(a.newCode())
    await until('A sees B and C', () => a.peers.has(b.key) && a.peers.has(c.key))
    await until('initial mesh settled', () => b.peers.has(c.key) && c.peers.has(b.key), 8000)
    b.peers.delete(c.key)
    c.peers.delete(b.key)
    ;(b as any).invites.clear()
    ;(c as any).invites.clear()
    expect(peerNames(b)).toEqual(['A · 중계호스트'])
    expect(peerNames(c)).toEqual(['A · 중계호스트'])

    // B가 A에게 sayHello로 재연결하면 hello_ack.members + A의 대칭 introduce(B) -> C 로 1홉 peer_relay 재연결이 복구된다.
    await (b as any).sayHello(b.peers.get(a.key))
    await until('B and C healed over peer_relay', () => b.peers.has(c.key) && c.peers.has(b.key), 8000)
    const q = await b.ask('C', 'healed relay hello')
    expect(q.delivery).toBe('delivered')
    await eventOf(c, 'message', e => e.text === 'healed relay hello')
  }, 20_000)
})

describe('viewer groupFixed data and page rendering', () => {
  test('Viewer.data() and /data include groupFixed with issuer metadata, and PAGE includes read-only group fixed key UI', async () => {
    const a = make('A · 발급호스트')
    const b = make('B · 조회동료')
    await b.connect(a.newCode())
    await until('A and B connected', () => a.peers.has(b.key) && b.peers.has(a.key))

    const fk = a.makeFixedKey('협력사')
    await until('B has group fixed key', () => b.groupFixedKeys().some(k => k.id === fk.id))

    const viewer = new Viewer(b)
    viewers.push(viewer)
    const url = viewer.start()

    expect(viewer.data().groupFixed).toEqual([
      {
        id: fk.id,
        name: '협력사',
        bound: false,
        made: expect.any(String),
        sessions: [],
        issuedBy: a.name,
        issuedById: peerId(a.key),
      },
    ])

    const httpData = (await (await fetch(`${url}/data`)).json()) as { groupFixed: unknown[] }
    expect(httpData.groupFixed).toEqual(viewer.data().groupFixed)

    const html = await (await fetch(url)).text()
    expect(html).toContain('그룹 고정 접근키 · ')
    expect(html).toContain('발급: ')
    expect(html).toContain('대기 중')
    expect(html).toContain('묶임')
    expect(html).toContain('그룹 고정키 ')
  }, 15_000)
})
