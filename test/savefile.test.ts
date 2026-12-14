import { afterEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Bridge, type BridgeEvent } from '../src/bridge'
import { writeOver } from '../src/savefile'

const newDir = () => mkdtempSync(join(tmpdir(), 'coworker-savefile-'))
// Windows 에서 다른 프로세스가 파일을 열고 있을 때 이름 바꾸기가 내는 오류.
const heldByAnother = () => Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' })

test('a file is replaced as a whole, in a folder that is made when it is missing, and no temporary file stays', () => {
  const path = join(newDir(), 'sessions', 'a.json')
  expect(writeOver(path, 'one')).toBe(true)
  expect(writeOver(path, 'two')).toBe(true)
  expect(readFileSync(path, 'utf8')).toBe('two')
  expect(readdirSync(dirname(path))).toEqual(['a.json'])
})

test('when another process holds the file for a moment, the write is tried again and lands', () => {
  const path = join(newDir(), 'a.json')
  writeOver(path, 'old')
  let tries = 0
  const rename = (from: string, to: string) => {
    if (++tries <= 3) throw heldByAnother()
    renameSync(from, to)
  }
  expect(writeOver(path, 'new', { waitMs: 2000, rename, held: true })).toBe(true)
  expect(tries).toBe(4)
  expect(readFileSync(path, 'utf8')).toBe('new')
})

test('a file that stays held is given up after the wait: the caller is told, the old file stays whole and no temporary file stays', () => {
  const path = join(newDir(), 'a.json')
  writeOver(path, 'old')
  let tries = 0
  const rename = () => {
    tries++
    throw heldByAnother()
  }
  const started = Date.now()
  expect(writeOver(path, 'new', { waitMs: 150, rename, held: true })).toBe(false)
  expect(Date.now() - started).toBeGreaterThanOrEqual(150)
  expect(tries).toBeGreaterThan(2)
  expect(readFileSync(path, 'utf8')).toBe('old')
  expect(readdirSync(dirname(path))).toEqual(['a.json'])
})

test('it is tried once only: without a wait, for another kind of error, and where an open file does not block a rename', () => {
  const path = join(newDir(), 'a.json')
  writeOver(path, 'old')
  const count = (options: Parameters<typeof writeOver>[2], error: () => Error) => {
    let tries = 0
    const rename = () => {
      tries++
      throw error()
    }
    expect(writeOver(path, 'new', { ...options, rename })).toBe(false)
    return tries
  }
  expect(count({ held: true }, heldByAnother)).toBe(1)
  expect(count({ waitMs: 2000, held: true }, () => Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }))).toBe(1)
  expect(count({ waitMs: 2000, held: false }, heldByAnother)).toBe(1)
  expect(readFileSync(path, 'utf8')).toBe('old')
})

// 아래는 다리가 자기 상태를 저장하는 것을 본다.
const opened: Bridge[] = []
let nextPort = 22900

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

// A 와, 자기 상태를 saveTo 에 저장하는 B 를 잇는다.
async function pairWithSavedJoiner() {
  const dir = mkdtempSync(join(tmpdir(), 'coworker-savefile-'))
  const saveTo = join(dir, 'sessions', 'b.json')
  const a = make('A · Claude Code')
  const b = make('B · Codex', { saveTo })
  a.open()
  await b.connect(a.newCode())
  await next(a, 'connected')
  return { a, b, saveTo }
}

// 그 일이 될 때까지 기다린다. 됐으면 true.
const until = async (done: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms
  while (!done()) {
    if (Date.now() > end) return false
    await Bun.sleep(25)
  }
  return true
}
// 저장된 상태에 그 글이 들어갈 때까지 기다린다. 파일은 바뀌는 중일 수 있다.
const savedHas = (path: string, text: string) =>
  until(() => {
    try {
      return statSync(path).isFile() && readFileSync(path, 'utf8').includes(text)
    } catch {
      return false
    }
  })

// 저장이 한 번 실패하면 전에는 다음에 무엇이 바뀔 때까지 옛 상태가 디스크에 남았다.
// Windows 에서는 다른 프로세스가 상태 파일을 읽는 순간에 저장이 실패한다.
test('a save that could not be written is written a moment later, without waiting for the next change', async () => {
  const { a, b, saveTo } = await pairWithSavedJoiner()
  expect(existsSync(saveTo)).toBe(true)
  // 저장할 자리를 못 쓰게 만든다: 그 이름으로 비어 있지 않은 폴더를 둔다. 어느 운영체제에서나 이름 바꾸기가 실패한다.
  rmSync(saveTo)
  mkdirSync(saveTo)
  writeFileSync(join(saveTo, 'in-the-way'), '')
  await a.ask(undefined, 'Did this reach the disk?')
  await next(b, 'message')
  await Bun.sleep(600)
  expect(statSync(saveTo).isDirectory()).toBe(true)
  // 다시 쓸 수 있게 됐다. 그 뒤로 B에게 새로 일어나는 일은 없다.
  rmSync(saveTo, { recursive: true })
  expect(await savedHas(saveTo, 'Did this reach the disk?')).toBe(true)
  // 임시 파일은 남지 않는다.
  expect(existsSync(`${saveTo}.${process.pid}.tmp`)).toBe(false)
}, 20_000)

test('the state reaches the disk although other processes keep reading the state file', async () => {
  const { a, b, saveTo } = await pairWithSavedJoiner()
  // 상태 파일을 쉬지 않고 읽는 프로세스 둘. 지킴이, 다시 켤 때의 훅, 이 PC의 다른 세션이 이렇게 읽는다.
  // 읽기 시작할 때 표시 파일을 남긴다. 느린 PC에서는 프로세스가 뜨는 데 1초 가까이 걸려서, 정한 시간을 기다리지 않고 그 표시를 본다.
  const dir = dirname(dirname(saveTo))
  const script = join(dir, 'reader.mjs')
  writeFileSync(
    script,
    `import { readFileSync, writeFileSync } from 'node:fs'
const [path, sign, ms] = process.argv.slice(2)
writeFileSync(sign, '')
const end = Date.now() + Number(ms)
while (Date.now() < end) {
  try {
    readFileSync(path)
  } catch {}
}
`,
  )
  const signs = [0, 1].map(i => join(dir, `reader-${i}.reading`))
  const readers = signs.map(sign => Bun.spawn([process.execPath, script, saveTo, sign, '2500'], { stdout: 'ignore', stderr: 'ignore' }))
  expect(await until(() => signs.every(sign => existsSync(sign)), 15_000)).toBe(true)
  for (let i = 0; i < 5; i++) {
    await a.ask(undefined, `question ${i}`)
    await next(b, 'message')
    await Bun.sleep(150)
  }
  expect(await savedHas(saveTo, 'question 4')).toBe(true)
  await Promise.all(readers.map(r => r.exited))
}, 40_000)
