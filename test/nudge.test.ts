import { afterEach, expect, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Bridge, timeOptions, type BridgeEvent, type SavedBridge } from '../src/bridge'
import { createSession } from '../src/session'

// 「오래 기다린다」 알림(peer_human_slow, peer_ai_silent)이 쏟아지지 않는지 본다(2026-12-23).
// 0.20.0~0.27.0 에서는 지킴이와 세션이 간격을 undefined 로 넘겨 다리의 기본값(알림 30분, 틱 5초)을 지웠다:
// 틱이 1ms 마다 돌고, 지킴이의 다리는 틱마다 알림을 만들어, 세션을 다시 켜면 같은 알림 수백 개가 한꺼번에 들어갔다.

const opened: Bridge[] = []
const dirs: string[] = []
let nextPort = 23900
const ports = (): [number, number] => {
  const start = nextPort
  nextPort += 10
  return [start, start + 9]
}
function make(name: string) {
  const b = new Bridge({ name, ports: ports(), addrs: () => ['127.0.0.1'], retryMs: 50, connectTimeoutMs: 500 })
  opened.push(b)
  return b
}
afterEach(() => {
  for (const b of opened.splice(0)) b.shutdown()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
async function until(what: string, ok: () => boolean, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(25)) if (ok()) return
  throw new Error(`timed out: ${what}`)
}
const MIN = 60_000
const nudges = (events: BridgeEvent[]) => events.filter(e => e.type === 'peer_human_slow' || e.type === 'peer_ai_silent').map(e => `${e.type}:${(e as { thread: string }).thread}`)

// S 가 R 에게 둘을 보낸다: 사람 결정이 필요한 글(R 의 사람이 보는 중)과, R 의 AI 가 읽고 답하지 않은 질문.
// 그 상태를 저장한 것을 돌려준다. 둘 다 오래전에 시작된 것으로 적는다.
async function waitingState() {
  const s = make('S')
  const r = make('R')
  await s.connect(r.newCode())
  await until('linked', () => s.peers.size === 1 && r.peers.size === 1 && [...s.peers.values()][0]!.can !== undefined && [...r.peers.values()][0]!.can !== undefined)
  const human = (await s.askMany(undefined, '배포 날짜를 정해 주세요.', undefined, 'all', false, undefined, undefined, false, true)) as { thread: string }
  await until('their human is asked', () => s.threads.get(human.thread)?.status === 'peer_checking_with_their_human')
  const silent = (await s.askMany(undefined, '인수인계서 받으셨나요?')) as { thread: string }
  await until('arrived', () => r.threads.has(silent.thread))
  r.readByAi(silent.thread)
  await until('read', () => !!s.threads.get(silent.thread)!.messages.findLast(m => m.from === 'me')!.marks?.read_by_ai)
  await s.wait(50)
  const saved = JSON.parse(JSON.stringify(s.snapshot())) as SavedBridge
  s.shutdown()
  r.shutdown()
  const th = (id: string) => saved.threads.find(t => t.id === id)!
  th(human.thread).humanSince = new Date(Date.now() - 185 * MIN).toISOString()
  th(silent.thread).messages.findLast(m => m.from === 'me')!.marks!.read_by_ai = new Date(Date.now() - 95 * MIN).toISOString()
  return { saved, human: human.thread, silent: silent.thread }
}
const restore = (saved: SavedBridge, extra: Partial<ConstructorParameters<typeof Bridge>[0]> = {}) => {
  const b = Bridge.restore(saved, { addrs: () => ['127.0.0.1'], retryMs: 50, connectTimeoutMs: 300, ...extra })
  opened.push(b)
  return b
}
const optsOf = (b: Bridge) => (b as unknown as { opts: { tickMs: number; nudgeMs: number } }).opts
const tick = (b: Bridge) => (b as unknown as { checkWaits: () => void }).checkWaits()

test('options given as undefined, or as something that is not a positive time, leave the defaults: tick 5 s, notice 30 min', () => {
  expect(timeOptions({})).toEqual({})
  expect(timeOptions({ COWORKER_NUDGE_MS: '', COWORKER_TICK_MS: 'abc' })).toEqual({})
  expect(timeOptions({ COWORKER_NUDGE_MS: '0', COWORKER_TICK_MS: '-5' })).toEqual({})
  expect(timeOptions({ COWORKER_NUDGE_MS: '600000', COWORKER_TICK_MS: '1000' })).toEqual({ nudgeMs: 600_000, tickMs: 1000 })
  // 타이머가 받지 못하는 값: 1ms 보다 짧은 소수와 32비트 정수를 넘는 수. 타이머에 그대로 주면 1ms 마다 돈다.
  for (const bad of ['0.5', '1e-308', '0.999', '2147483648', '3000000000', '9007199254740991', '1e309', 'Infinity', 'NaN', '   ', '5s', '0x', '-0'])
    expect(timeOptions({ COWORKER_NUDGE_MS: bad, COWORKER_TICK_MS: bad })).toEqual({})
  expect(timeOptions({ COWORKER_NUDGE_MS: '2147483647', COWORKER_TICK_MS: '1' })).toEqual({ nudgeMs: 2_147_483_647, tickMs: 1 })
  // 0.27.0 까지 지킴이와 세션이 넘기던 꼴 그대로.
  for (const bad of [undefined, Number.NaN, 0, -1, Number.POSITIVE_INFINITY, 0.5, 1e-308, 2_147_483_648, 3_000_000_000, Number.MAX_SAFE_INTEGER, '5000' as unknown as number, null as unknown as number]) {
    const b = new Bridge({ name: 'x', ports: ports(), nudgeMs: bad, tickMs: bad, retryMs: bad, pollWaitMs: bad })
    opened.push(b)
    expect(optsOf(b)).toMatchObject({ tickMs: 5000, nudgeMs: 30 * MIN, retryMs: 3000, pollWaitMs: 20_000 })
  }
  // 그런 값으로 연 다리가 실제로 거는 반복 타이머도 1초보다 짧지 않다.
  const real = globalThis.setInterval
  const delays: unknown[] = []
  globalThis.setInterval = ((fn: () => void, ms?: number, ...rest: unknown[]) => (delays.push(ms), real(fn, ms, ...rest))) as typeof setInterval
  try {
    for (const bad of [0.5, 3_000_000_000]) {
      const b = new Bridge({ name: 'z', ports: ports(), addrs: () => ['127.0.0.1'], nudgeMs: bad, tickMs: bad, retryMs: bad })
      opened.push(b)
      b.open()
    }
  } finally {
    globalThis.setInterval = real
  }
  expect(delays.length).toBeGreaterThan(0)
  expect(delays.filter(d => typeof d !== 'number' || d < 1000 || d > 2_147_483_647)).toEqual([])
  const quick = new Bridge({ name: 'y', ports: ports(), nudgeMs: 300, tickMs: 50 })
  opened.push(quick)
  expect(optsOf(quick)).toMatchObject({ tickMs: 50, nudgeMs: 300 })
})

test('a bridge the keeper brings back with no environment variable ticks every 5 s and tells once per interval and conversation', async () => {
  const { saved, human, silent } = await waitingState()
  // 지킴이가 여는 꼴(keep.ts): 환경변수가 없으면 간격 칸이 없다. 예전처럼 undefined 가 와도 같아야 한다.
  const kept = restore(saved, { keeper: true, ...timeOptions({}), nudgeMs: undefined, tickMs: undefined })
  expect(optsOf(kept)).toMatchObject({ tickMs: 5000, nudgeMs: 30 * MIN })
  const pings: unknown[] = []
  ;(kept as unknown as { deliver: (...a: unknown[]) => Promise<unknown> }).deliver = async (...a) => (pings.push(a[1]), { type: 'pong' })
  // 틱이 400번 돌아도(1ms 틱으로 0.4초 동안 일어난 일) 대화마다 하나다.
  for (let i = 0; i < 400; i++) tick(kept)
  const first = await kept.wait(50)
  expect(nudges(first).sort()).toEqual([`peer_ai_silent:${silent}`, `peer_human_slow:${human}`])
  expect(first.find(e => e.type === 'peer_human_slow')).toMatchObject({ minutes: 185 })
  expect(first.find(e => e.type === 'peer_ai_silent')).toMatchObject({ minutes: 95 })
  // 창 상태 묻기는 1분에 한 번이다(예전에는 NaN 이라 아예 돌지 않았다).
  expect(pings.length).toBe(1)
  // 같은 간격 안에서는 다시 알리지 않는다.
  for (let i = 0; i < 400; i++) tick(kept)
  expect(nudges(await kept.wait(50))).toEqual([])
  expect(kept.threads.get(human)!.nudges).toBe(6)
  expect(kept.threads.get(silent)!.silentNudges).toBe(3)
})

test('a saved state whose waiting times cannot be read tells nothing and stores no broken count', async () => {
  const { saved, human, silent } = await waitingState()
  const th = (id: string) => saved.threads.find(t => t.id === id)!
  th(human).humanSince = 'not a time'
  th(silent).messages.findLast(m => m.from === 'me')!.marks!.read_by_ai = 'not a time'
  const back = restore(saved, { keeper: true, ...timeOptions({}) })
  ;(back as unknown as { deliver: (...a: unknown[]) => Promise<unknown> }).deliver = async () => ({ type: 'pong' })
  for (let i = 0; i < 50; i++) tick(back)
  expect(nudges(await back.wait(50))).toEqual([])
  const again = JSON.parse(JSON.stringify(back.snapshot())) as SavedBridge
  expect(again.threads.find(t => t.id === human)!.nudges ?? 0).toBe(0)
  expect(again.threads.find(t => t.id === silent)!.silentNudges ?? 0).toBe(0)
})

test('a saved state that an older version left with null counts and hundreds of the same notice is brought back as one notice per conversation', async () => {
  const { saved, human, silent } = await waitingState()
  // 0.27.0 이하의 지킴이가 남긴 꼴: 횟수가 null(NaN 이 저장된 것)이고, 같은 알림이 수백 개 쌓여 있다.
  saved.threads.find(t => t.id === human)!.nudges = null as unknown as number
  saved.threads.find(t => t.id === silent)!.silentNudges = null as unknown as number
  const flood: BridgeEvent[] = []
  for (let i = 0; i < 204; i++) {
    const at = new Date(Date.now() - 1000 + i).toISOString()
    flood.push({ type: 'peer_human_slow', thread: human, peer: 'R', subject: '배포 날짜를 정해 주세요.', since: at, minutes: 185, at })
    flood.push({ type: 'peer_ai_silent', thread: silent, peer: 'R', subject: '인수인계서 받으셨나요?', read_at: at, minutes: 3, at })
  }
  const other: BridgeEvent = { type: 'peer_closed', peer: 'someone else', at: new Date().toISOString() } as BridgeEvent
  saved.events = [...flood.slice(0, 100), other, ...flood.slice(100)]
  const back = restore(saved, timeOptions({}))
  // 세션이 넘겨받자마자 가져가는 것: 종류 · 대화마다 가장 새것 하나, 다른 소식은 그대로.
  const taken = await back.wait(50)
  expect(nudges(taken).sort()).toEqual([`peer_ai_silent:${silent}`, `peer_human_slow:${human}`])
  expect(taken.find(e => e.type === 'peer_human_slow')).toMatchObject({ at: flood[406]!.at })
  expect(taken.filter(e => e.type === 'peer_closed').length).toBe(1)
  // null 이던 횟수에서 되살려도 한 번만 알린다.
  for (let i = 0; i < 400; i++) tick(back)
  expect(nudges(await back.wait(50)).sort()).toEqual([`peer_ai_silent:${silent}`, `peer_human_slow:${human}`])
  for (let i = 0; i < 400; i++) tick(back)
  expect(nudges(await back.wait(50))).toEqual([])
  // AI 가 아직 가져가지 않은 알림이 있으면 쌓지 않고 새것으로 바꾼다.
  const emit = (e: BridgeEvent) => (back as unknown as { emit: (e: BridgeEvent) => void }).emit(e)
  for (let i = 0; i < 50; i++) emit({ ...flood[0]!, minutes: 200 + i } as BridgeEvent)
  const again = await back.wait(50)
  expect(nudges(again)).toEqual([`peer_human_slow:${human}`])
  expect(again[0]).toMatchObject({ minutes: 249 })
  // 저장되는 횟수는 수다(null 이 아니다).
  const snap = JSON.parse(JSON.stringify(back.snapshot())) as SavedBridge
  expect(snap.threads.find(t => t.id === human)!.nudges).toBe(6)
  expect(snap.threads.find(t => t.id === silent)!.silentNudges).toBe(3)
})

test('the bridge of a session started with no environment variable ticks every 5 s, never every millisecond', async () => {
  const home = join(mkdtempSync(join(tmpdir(), 'coworker-nudge-')), '.coworker')
  dirs.push(join(home, '..'))
  const was = { nudge: process.env.COWORKER_NUDGE_MS, tick: process.env.COWORKER_TICK_MS, ports: process.env.COWORKER_PORTS }
  delete process.env.COWORKER_NUDGE_MS
  delete process.env.COWORKER_TICK_MS
  const range = ports()
  process.env.COWORKER_PORTS = `${range[0]}-${range[1]}`
  // 이 세션이 거는 반복 타이머의 간격을 모두 적는다.
  const real = globalThis.setInterval
  const delays: unknown[] = []
  globalThis.setInterval = ((fn: () => void, ms?: number, ...rest: unknown[]) => (delays.push(ms), real(fn, ms, ...rest))) as typeof setInterval
  try {
    const session = createSession({ channel: false, hint: false, home, folder: () => undefined })
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    await session.server.connect(serverSide)
    const client = new Client({ name: 'claude-code', version: '1.0.0' })
    await client.connect(clientSide)
    const res = (await client.callTool({ name: 'open_bridge', arguments: {} })) as { isError?: boolean }
    expect(res.isError).not.toBe(true)
    await client.close()
    session.shutdown()
  } finally {
    globalThis.setInterval = real
    for (const [k, v] of [['COWORKER_NUDGE_MS', was.nudge], ['COWORKER_TICK_MS', was.tick], ['COWORKER_PORTS', was.ports]] as const) v === undefined ? delete process.env[k] : (process.env[k] = v)
  }
  expect(delays).toContain(5000)
  expect(delays.filter(d => typeof d !== 'number' || !Number.isFinite(d) || d < 1000)).toEqual([])
})