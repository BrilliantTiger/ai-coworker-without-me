import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Bridge, cleanName, type BridgeEvent, type SavedBridge } from '../src/bridge'
import { Viewer } from '../src/viewer'

// 이름 바로 바꾸기(2026-12-23, 사람이 정함: 「이름 수정이 관리자나, 누구든 세션 재접속 안하고 바로 수정 될 수 있어야」).
// 브릿지를 닫거나 다시 잇지 않고 바꾸고, 이어진 모든 세션에 바로 가는지. 같은 그룹이면 남의 이름도 바꾸는지.
// 닿지 않는 세션에는 돌아올 때 가는지, 엇갈린 변경이 하나로 모이는지, 게스트와 옛 판 앞에서 어떻게 되는지를 본다.

const stops: (() => void)[] = []
const dirs: string[] = []
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const home = () => {
  const dir = mkdtempSync(join(tmpdir(), 'cw-rename-'))
  dirs.push(dir)
  return dir
}
let nextPort = 47400
const ports = (): [number, number] => {
  nextPort += 10
  return [nextPort - 10, nextPort - 1]
}
const OPTS = { addrs: () => ['127.0.0.1'], retryMs: 40, maxRetryMs: 80, connectTimeoutMs: 400, pollWaitMs: 150 }
function make(name: string, extra: Record<string, unknown> = {}) {
  const b = new Bridge({ name, home: home(), ports: ports(), ...OPTS, ...extra })
  stops.push(() => b.shutdown())
  return b
}
async function until<T>(get: () => T | undefined | false, ms = 4000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = get()
    if (v) return v
    if (Date.now() > end) throw new Error('timed out waiting')
    await Bun.sleep(15)
  }
}
const drain = async (b: Bridge) => (await b.wait(0)) as BridgeEvent[]
const names = (b: Bridge) => b.links().map(l => l.name).sort()
// 세 세션이 한 그룹에 있다.
async function group() {
  const a = make('A'), b = make('B'), c = make('C')
  a.open()
  await b.connect(a.newCode())
  await c.connect(a.newCode())
  await until(() => b.links().length === 2 && c.links().length === 2)
  for (const x of [a, b, c]) await drain(x)
  return { a, b, c }
}

test('a session renames itself while connected: every linked session shows the new name at once, and conversations, ids and the group stay', async () => {
  const { a, b, c } = await group()
  const asked = await b.ask('A', 'a question')
  await until(() => a.conversation(asked.thread!))
  const idBefore = b.links().find(l => l.name === 'A')!.id
  const done = await a.rename('  A, the planner\n ')
  expect(done).toMatchObject({ name: 'A, the planner', was: 'A', id: 'self' })
  expect(done.told.map(t => t.delivery)).toEqual(['delivered', 'delivered'])
  await until(() => names(b).includes('A, the planner') && names(c).includes('A, the planner'))
  expect(a.describe().name).toBe('A, the planner')
  // 다시 잇지 않았다: 짧은 ID, 그룹, 대화가 그대로다. 지난 대화에 적힌 이름도 새 이름이다.
  expect(b.links().find(l => l.name === 'A, the planner')!.id).toBe(idBefore)
  expect(b.links().some(l => l.private)).toBe(false)
  expect(b.conversation(asked.thread!)).toMatchObject({ shown: { peerName: 'A, the planner' } })
  // 소식 하나: 누구 이름이 무엇에서 무엇으로, 누가.
  expect((await drain(b)).filter(e => e.type === 'renamed')).toMatchObject([{ type: 'renamed', peer: 'A, the planner', was: 'A', id: idBefore, by: 'A, the planner' }])
  expect((await drain(a)).filter(e => e.type === 'renamed')).toMatchObject([{ self: true, peer: 'A, the planner', was: 'A', by: 'you' }])
  // 옛 이름으로 불러도 그 세션에 간다. 새 이름으로도 간다.
  const viaNew = await c.ask('planner', 'by the new name')
  await until(() => a.conversation(viaNew.thread!))
  // 새로 들어오는 세션도 새 이름을 받는다.
  const d = make('D')
  await d.connect(a.newCode())
  expect(names(d)).toContain('A, the planner')
})

test('anyone in the group can rename another session; it becomes that session\'s own name and everyone is told who did it', async () => {
  const { a, b, c } = await group()
  const done = await b.rename('coworker 기획 및 PM 애리', 'C')
  expect(done).toMatchObject({ name: 'coworker 기획 및 PM 애리', was: 'C' })
  expect(done.told.find(t => t.id === done.id)!.delivery).toBe('delivered')
  expect(done.note).toBeUndefined()
  await until(() => c.describe().name === 'coworker 기획 및 PM 애리' && names(a).includes('coworker 기획 및 PM 애리'))
  expect(names(b)).toContain('coworker 기획 및 PM 애리')
  expect((await drain(c)).filter(e => e.type === 'renamed')).toMatchObject([{ self: true, peer: 'coworker 기획 및 PM 애리', was: 'C', by: 'B' }])
  expect((await drain(a)).filter(e => e.type === 'renamed').length).toBe(1)
  // 그 세션이 새로 맺는 연결에도 그 이름이 간다. 그 세션은 언제든 다시 바꿀 수 있다.
  const d = make('D')
  c.open()
  await d.connect(c.newCode({ private: true }))
  expect(names(d)).toEqual(['coworker 기획 및 PM 애리'])
  await c.rename('애리')
  await until(() => names(a).includes('애리') && names(b).includes('애리') && names(d).includes('애리'))
  // 옛 이름으로 불러도 그 세션에 간다(새 이름에 옛 이름이 들어 있지 않아도).
  const viaOld = await a.ask('C', 'by the first name')
  await until(() => c.conversation(viaOld.thread!))
  await expect(a.ask('Z', 'nobody')).rejects.toThrow('no connected session matches')
})

test('a session that cannot be reached gets its new name when it comes back; until then the group already shows it, and it survives a restart', async () => {
  const a = make('A'), b = make('B')
  const file = join(home(), 'c.json')
  let c = make('C', { saveTo: file })
  a.open()
  await b.connect(a.newCode())
  await c.connect(a.newCode())
  await until(() => b.links().length === 2 && c.links().length === 2)
  const saved = c.snapshot()
  c.shutdown()
  const done = await b.rename('C renamed while away', 'C')
  expect(done.told.find(t => t.id === done.id)!.delivery).toBe('queued')
  expect(done.note).toContain('has not received its new name yet')
  // 닿는 그룹 세션에는 이미 새 이름이다.
  await until(() => names(a).includes('C renamed while away'))
  expect(names(b)).toContain('C renamed while away')
  // 그 세션이 다시 켜지면 받는다. 옛 이름으로 인사해도 새 이름이 이긴다.
  c = Bridge.restore(saved as SavedBridge, { home: home(), ports: [saved.port, saved.port], ...OPTS, saveTo: file })
  stops.push(() => c.shutdown())
  c.open()
  await until(() => c.describe().name === 'C renamed while away', 8000)
  expect(names(a)).toContain('C renamed while away')
  expect(names(b)).toContain('C renamed while away')
  // 다시 켜도 남는다.
  const again = c.snapshot()
  c.shutdown()
  const c2 = Bridge.restore(again as SavedBridge, { home: home(), ports: [again.port, again.port], ...OPTS })
  stops.push(() => c2.shutdown())
  expect(c2.describe().name).toBe('C renamed while away')
  c2.open()
  await Bun.sleep(300)
  expect(names(a)).toContain('C renamed while away')
}, 30_000)

test('changes that cross end as one: the last one wins everywhere', async () => {
  const { a, b, c } = await group()
  await Promise.all([a.rename('first', 'C'), b.rename('second', 'C')])
  await Bun.sleep(5)
  await c.rename('third, by itself')
  await until(() => [a, b].every(x => names(x).includes('third, by itself')))
  expect(c.describe().name).toBe('third, by itself')
  await a.rename('fourth', 'third')
  await until(() => c.describe().name === 'fourth' && names(b).includes('fourth') && names(a).includes('fourth'))
})

test('names are checked: one line, no control characters, a length limit, never empty, and not over and over', async () => {
  expect(cleanName(' a\u0000b\n\tc\u2028 ')).toBe('a b c')
  expect(cleanName('x'.repeat(500)).length).toBe(200)
  expect(cleanName(7)).toBe('')
  const { a, b } = await group()
  await expect(a.rename(' \n ')).rejects.toThrow('cannot be empty')
  await expect(a.rename('nobody', 'no such session')).rejects.toThrow('no connected session')
  expect((await a.rename('A')).told).toEqual([])
  for (let i = 0; i < 6; i++) await a.rename(`A${i}`)
  await expect(a.rename('A again')).rejects.toThrow('Wait a minute')
  await until(() => names(b).includes('A5'))
})

test('a session linked 1-on-1 is not in the group: it cannot rename this session, and this session cannot rename it', async () => {
  const a = make('A'), p = make('P')
  a.open()
  await p.connect(a.newCode({ private: true }))
  await expect(a.rename('renamed by A', 'P')).rejects.toThrow('linked 1-on-1')
  await expect(p.rename('renamed by P', 'A')).rejects.toThrow('linked 1-on-1')
  // 스스로 바꾸는 것은 1:1 에도 간다.
  await p.rename('P itself')
  await until(() => names(a).includes('P itself'))
})

test('the human renames from the conversation view: this session and a session of the group', async () => {
  const { a, b } = await group()
  const viewer = new Viewer(a)
  stops.push(() => viewer.stop())
  const url = viewer.start()
  const post = (body: unknown, headers: Record<string, string> = { 'x-coworker-viewer': '1' }) => fetch(`${url}/rename`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  expect((await post({ name: 'x' }, {})).status).not.toBe(200)
  expect((await post({ name: '' })).status).toBe(400)
  expect(await (await post({ name: 'A by its human' })).json()).toMatchObject({ name: 'A by its human', was: 'A' })
  await until(() => names(b).includes('A by its human'))
  const id = a.links().find(l => l.name === 'B')!.id
  expect(await (await post({ name: 'B by A\'s human', peer: `[${id}]` })).json()).toMatchObject({ name: "B by A's human", was: 'B' })
  await until(() => b.describe().name === "B by A's human")
  const page = await (await fetch(url)).text()
  expect(page).toContain('id="rnopen"')
  expect(page).toContain('이름 바꾸기')
})
