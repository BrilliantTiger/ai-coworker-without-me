import { afterEach, expect, test } from 'bun:test'
import type { Server } from 'bun'
import { Bridge, type BridgeEvent } from '../src/bridge'
import { startRelay } from '../src/relay'

// 이쪽 사람이 화면에서 게스트에게 묻거나 쓰면, 내 AI 가 받는 소식에도 그 받는 쪽이 게스트라는 표시가 붙는다(2026-12-18, Gemini 지적).
// 동료와 이름이 같은 게스트에게 내 AI 가 같은 방에서 업무 이야기를 이어 가지 않게 한다.

const opened: Bridge[] = []
const servers: Server<undefined>[] = []
let nextPort = 20900
const options = { addrs: () => ['127.0.0.1'], retryMs: 50, connectTimeoutMs: 500 }

afterEach(() => {
  for (const b of opened.splice(0)) b.shutdown()
  for (const s of servers.splice(0)) s.stop(true)
})

function make(name: string, relay?: string) {
  const start = nextPort
  nextPort += 10
  const b = new Bridge({ name, ports: [start, start + 9], relay, ...options })
  opened.push(b)
  return b
}

async function until(what: string, ok: () => boolean, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(25)) if (ok()) return
  throw new Error(`timed out: ${what}`)
}

async function eventOf(b: Bridge, type: BridgeEvent['type']) {
  for (let i = 0; i < 40; i++) {
    const found = (await b.wait(100)).find(e => e.type === type)
    if (found) return found as any
  }
  throw new Error(`no ${type} event on ${b.name}`)
}

test('asked_by_human and human_wrote mark the guest among the sessions the human wrote to', async () => {
  const r = startRelay({ port: 0, hostname: '127.0.0.1', holdMs: 30_000 })
  servers.push(r)
  const host = make('Host · Claude Code @ box', `http://127.0.0.1:${r.port}`)
  const guest = make('Guest · Codex @ other')
  host.open()
  let code = ''
  await until('relay mailbox open', () => {
    try {
      code = host.makeCode({ guest: true }).code
      return true
    } catch {
      return false
    }
  })
  await guest.connect(code)
  await until('host sees the guest', () => host.peers.size === 1)
  const gid = [...host.peers.values()][0]!
  await host.wait(50)

  await host.askAsHuman({ peers: [gid.key], self: true, question: 'What does the build log say?' })
  const asked = await eventOf(host, 'asked_by_human')
  expect(asked.to).toHaveLength(1)
  expect(asked.to[0].guest).toBe(true)

  const thread = asked.to[0].thread
  await host.sayAsHuman({ threads: [thread], kind: 'question', text: 'And the last line?' })
  const wrote = await eventOf(host, 'human_wrote')
  expect(wrote.to[0].guest).toBe(true)

  // 수집: 대화 보기 화면이 세지 않을 대화. 게스트를 들인 쪽에서도, 게스트 접근키로 들어간 쪽에서도 게스트와의 대화는 모두 든다.
  await until('the guest has the conversation', () => guest.threads.size === 1)
  expect(host.guestThreads()).toEqual([thread])
  expect(guest.guestThreads()).toEqual([...guest.threads.keys()])
}, 30_000)
