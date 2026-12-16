import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { networkInterfaces, platform, release, tmpdir } from 'node:os'
import { join } from 'node:path'
import { Bridge, type BridgeEvent } from '../src/bridge'

// 다리는 PC의 모든 주소에서 듣는다. 같은 PC의 세션, 지킴이, 다시 켜는 쪽은 127.0.0.1 로 그 포트를 부른다.
// 어떤 운영체제는 다른 프로그램이 127.0.0.1 에서 듣는 포트를 모든 주소로 또 열게 둔다. 그러면 127.0.0.1 로 건 연결은 그 프로그램으로 가서,
// 같은 PC의 세션이 다리에 닿지 못했다. 아래 시험은 그 포트를 다리가 쓰지 않는지, 연 뒤에는 127.0.0.1 쪽도 다리가 쥐고 있는지를 본다.
// 포트는 이 파일의 것만 쓴다. 다른 시험 파일의 포트는 그대로다.
let nextPort = 23500
const take = (count = 10) => {
  const start = nextPort
  nextPort += count
  return start
}

const opened: Bridge[] = []
const servers: { stop(now?: boolean): unknown }[] = []
const programs: ReturnType<typeof Bun.spawn>[] = []

function make(name: string, ports?: [number, number], extra: Partial<ConstructorParameters<typeof Bridge>[0]> = {}) {
  const start = ports ? ports[0] : take()
  const b = new Bridge({
    name,
    ports: ports ?? [start, start + 9],
    addrs: () => ['127.0.0.1'],
    retryMs: 50,
    connectTimeoutMs: 500,
    ...extra,
  })
  opened.push(b)
  return b
}

async function next(b: Bridge, type: BridgeEvent['type']) {
  for (let i = 0; i < 20; i++) {
    const found = (await b.wait(200)).find(e => e.type === type)
    if (found) return found
  }
  throw new Error(`no ${type} event`)
}

// 이 프로세스 안에서 그 주소의 그 포트를 연다. 못 열면 undefined.
function listen(hostname: string, port: number) {
  try {
    const server = Bun.serve({ hostname, port, fetch: () => new Response('another program', { status: 404 }) })
    servers.push(server)
    return server
  } catch {
    return undefined
  }
}

// 다른 프로그램: 따로 띄운 프로세스가 127.0.0.1 의 그 포트에서 듣는다. 열었으면 'listening', 못 열었으면 'refused' 를 한 줄 적는다.
// 정한 시간을 기다리지 않고 그 줄을 기다린다. 새 프로세스는 뜨는 데 1초가 넘게 걸릴 수 있다.
const PROGRAM = `
try {
  Bun.serve({ hostname: '127.0.0.1', port: Number(process.env.OTHER_PORT), fetch: () => new Response('another program', { status: 404 }) })
  console.log('listening')
} catch {
  console.log('refused')
}
`
let programFile: string | undefined

async function otherProgram(port: number): Promise<'listening' | 'refused'> {
  if (!programFile) {
    programFile = join(mkdtempSync(join(tmpdir(), 'coworker-loopback-')), 'other.js')
    writeFileSync(programFile, PROGRAM)
  }
  const program = Bun.spawn([process.execPath, programFile], { env: { ...process.env, OTHER_PORT: String(port) }, stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' })
  programs.push(program)
  const reader = (program.stdout as ReadableStream<Uint8Array>).getReader()
  const decoder = new TextDecoder()
  let said = ''
  while (!said.includes('\n')) {
    const { value, done } = await reader.read()
    if (done) break
    said += decoder.decode(value, { stream: true })
  }
  reader.releaseLock()
  const line = said.trim()
  if (line !== 'listening' && line !== 'refused') throw new Error(`the other program said "${line}"`)
  return line
}

// 그 주소의 그 포트에서 답하는 것이 다리인지. 다리는 모르는 주소에 'not found' 로 답한다.
async function answers(addr: string, port: number) {
  try {
    const res = await fetch(`http://${addr}:${port}/`, { signal: AbortSignal.timeout(2000) })
    return (await res.text()) === 'not found' ? 'the bridge' : 'another program'
  } catch {
    return 'nobody'
  }
}

// 이 PC의 127.0.0.1 아닌 주소 하나. 없으면 undefined.
const lanAddress = () =>
  Object.values(networkInterfaces())
    .flat()
    .find(n => n && n.family === 'IPv4' && !n.internal && !n.address.startsWith('169.254.'))?.address

afterEach(async () => {
  for (const b of opened.splice(0)) b.shutdown()
  for (const s of servers.splice(0)) s.stop(true)
  for (const p of programs.splice(0)) {
    p.kill()
    await p.exited
  }
})

test('what this system does with one port on 127.0.0.1 and on every address (written to the output, for the record)', async () => {
  const say = (s: unknown) => (s ? 'opens' : 'is refused')
  const [p1, p2, p3] = [take(1), take(1), take(1)]
  const first = listen('127.0.0.1', p1)
  const all = listen('0.0.0.0', p1)
  const local = all ? await answers('127.0.0.1', p1) : undefined
  const every = listen('0.0.0.0', p2)
  const loop = listen('127.0.0.1', p2)
  listen('127.0.0.1', p3)
  const twice = listen('127.0.0.1', p3)
  console.log(
    `loopback-port on ${platform()} ${release()}, bun ${Bun.version}, in one process: 127.0.0.1 first: ${say(first)}, then every address ${say(all)}` +
      `${local ? ` (127.0.0.1 is answered by ${local === 'another program' ? 'the first listener' : local})` : ''}; every address first: ${say(every)}, then 127.0.0.1 ${say(loop)}; 127.0.0.1 twice: the second ${say(twice)}`,
  )
  expect(first).toBeDefined()
  expect(every).toBeDefined()
})

test('a bridge opened without a port passes over a port whose 127.0.0.1 side another program holds, and a session on the same PC reaches the bridge', async () => {
  const start = take()
  expect(await otherProgram(start)).toBe('listening')
  const a = make('A · Claude Code', [start, start + 9])
  a.open()
  expect(a.port).toBe(start + 1)
  expect(await answers('127.0.0.1', a.port)).toBe('the bridge')
  expect(await answers('127.0.0.1', start)).toBe('another program')
  const b = make('B · Codex')
  await b.connect(a.newCode())
  await next(a, 'connected')
}, 20_000)

test('a bridge opened with a port whose 127.0.0.1 side another program holds refuses, also when it is started again; it opens when that program is gone', async () => {
  const port = take()
  expect(await otherProgram(port)).toBe('listening')
  const a = make('A · Claude Code', [port, port + 9])
  expect(() => a.open(port)).toThrow(`port ${port} is already in use; pick another port or leave it empty`)
  expect(a.isOpen).toBe(false)
  expect(() => a.open(port, { same: true })).toThrow(`port ${port} is already in use; pick another port or leave it empty`)
  expect(a.isOpen).toBe(false)
  // 못 연 다리는 그 포트의 어느 쪽도 쥐고 있지 않다.
  expect(await answers('127.0.0.1', port)).toBe('another program')
  for (const p of programs.splice(0)) {
    p.kill()
    await p.exited
  }
  a.open(port, { same: true })
  expect(a.port).toBe(port)
  expect(await answers('127.0.0.1', port)).toBe('the bridge')
}, 20_000)

test('while a bridge is open, another program cannot take the 127.0.0.1 side of its port, and a session on the same PC reaches the bridge', async () => {
  const port = take()
  const a = make('A · Claude Code', [port, port + 9])
  a.open(port)
  expect(!!listen('127.0.0.1', port)).toBe(false)
  expect(await otherProgram(port)).toBe('refused')
  expect(await answers('127.0.0.1', port)).toBe('the bridge')
  const b = make('B · Codex')
  await b.connect(a.newCode())
  await next(a, 'connected')
}, 20_000)

test('peers reach the bridge at another address of the PC as before, and the address a request came from is right for both kinds of connection', async () => {
  const lan = lanAddress()
  let via = lan ?? '127.0.0.1'
  const a = make('A · Claude Code', undefined, { addrs: () => [via] })
  const seen: (string | undefined)[] = []
  const respond = (a as any).respond.bind(a)
  ;(a as any).respond = (sealed: unknown, seenAt: string | undefined, ...rest: unknown[]) => {
    seen.push(seenAt)
    return respond(sealed, seenAt, ...rest)
  }
  a.open()
  if (lan) {
    expect(await answers(lan, a.port)).toBe('the bridge')
    const b = make('B · Codex')
    await b.connect(a.newCode())
    await next(a, 'connected')
    expect(seen).toContain(lan)
    expect(seen).not.toContain('127.0.0.1')
  } else console.log('loopback-port: this PC has no address besides 127.0.0.1, so the other address was not checked')
  via = '127.0.0.1'
  const c = make('C · Codex')
  await c.connect(a.newCode())
  await next(a, 'connected')
  expect(seen).toContain('127.0.0.1')
  expect(seen.every(s => s === lan || s === '127.0.0.1')).toBe(true)
}, 20_000)

test('a bridge that stops frees its port on every address, so the same port opens again at once', async () => {
  const port = take()
  const a = make('A · Claude Code', [port, port + 9])
  a.open(port)
  a.shutdown()
  expect(await answers('127.0.0.1', port)).toBe('nobody')
  for (const host of ['127.0.0.1', '0.0.0.0']) {
    const server = listen(host, port)
    expect(server).toBeDefined()
    server!.stop(true)
  }
  for (let i = 0; i < 3; i++) {
    const again = make('A · Claude Code', [port, port + 9])
    again.open(port, { same: true })
    expect(again.port).toBe(port)
    expect(await answers('127.0.0.1', port)).toBe('the bridge')
    again.shutdown()
  }
  // 포트를 주지 않고 열어도 첫 포트가 다시 잡힌다.
  const last = make('A · Claude Code', [port, port + 9])
  last.open()
  expect(last.port).toBe(port)
})
