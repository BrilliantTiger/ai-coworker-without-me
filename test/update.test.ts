import { afterAll, beforeAll, expect, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { version } from '../package.json'
import { type SigFile, signRelease } from '../src/release-sig'
import { createSession } from '../src/session'
import { ANTIGRAVITY_PLUGIN, ANTIGRAVITY_SOURCE, appUpdate, type Fetched, installed, latestVersion, newer, PLUGIN, releaseAsset, selfUpdate, type Run } from '../src/update'

// 릴리스 브랜치의 매니페스트 노릇을 하는 서버. 시험마다 최신 판 번호를 바꾼다.
let latest = '0.5.0'
const manifest = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => Response.json({ name: 'coworker', version: latest }) })
beforeAll(() => {
  process.env.COWORKER_UPDATE_URL = `http://127.0.0.1:${manifest.port}/plugin.json`
})
afterAll(() => {
  delete process.env.COWORKER_UPDATE_URL
  manifest.stop(true)
})

// claude·codex 명령 대신 부르는 가짜. 부른 명령을 적어 두고, 올리면 설치된 판이 바뀐다.
function fakeApp(installedVersion: string) {
  const calls: string[] = []
  let current = installedVersion
  const exec: Run = async cmd => {
    const args = cmd.slice(1).join(' ')
    calls.push(args)
    if (args === 'plugin list --json') return { code: 0, out: JSON.stringify([{ id: PLUGIN, version: current, scope: 'user' }]) }
    if (args === 'plugin list') return { code: 0, out: `PLUGIN  STATUS  VERSION  SOURCE\n${PLUGIN}  installed, enabled  ${current}  /x\n` }
    if (args.startsWith('plugin update') || args.startsWith('plugin add')) current = latest
    return { code: 0, out: '' }
  }
  return { exec, calls }
}

test('version numbers compare part by part', () => {
  expect(newer('0.4.12', '0.4.11')).toBe(true)
  expect(newer('0.4.10', '0.4.9')).toBe(true)
  expect(newer('0.5.0', '0.4.99')).toBe(true)
  expect(newer('0.4.11', '0.4.11')).toBe(false)
  expect(newer('0.4.9', '0.4.10')).toBe(false)
  expect(newer('abc', '0.1.0')).toBe(false)
})

test('a newer release updates the Claude Code plugin with its own commands', async () => {
  latest = '0.5.0'
  const home = mkdtempSync(join(tmpdir(), 'coworker-update-'))
  const app = fakeApp('0.4.11')
  expect(await selfUpdate('claude', '0.4.11', home, app.exec)).toEqual({ to: '0.5.0' })
  expect(app.calls).toEqual([
    'plugin list --json',
    'plugin marketplace update ai-coworker-without-me',
    `plugin update ${PLUGIN} --scope user --json`,
    'plugin list --json',
  ])
  // 잠금은 풀려 있다.
  expect(existsSync(join(home, 'update.lock'))).toBe(false)
})

test('Codex refreshes the marketplace and adds the plugin again', async () => {
  latest = '0.5.0'
  const home = mkdtempSync(join(tmpdir(), 'coworker-update-'))
  const app = fakeApp('0.4.11')
  expect(await selfUpdate('codex', '0.4.11', home, app.exec)).toEqual({ to: '0.5.0' })
  expect(app.calls).toEqual(['plugin list', 'plugin marketplace upgrade ai-coworker-without-me', `plugin add ${PLUGIN}`, 'plugin list'])
})

test('Antigravity reads installed version from array or plugins wrapper and updates via agy plugin install', async () => {
  const fromArray: Run = async () => ({ code: 0, out: JSON.stringify([{ name: ANTIGRAVITY_PLUGIN, version: '0.22.0', enabled: true }]) })
  expect(await installed('antigravity', fromArray)).toEqual({ version: '0.22.0' })

  const fromObject: Run = async () => ({ code: 0, out: JSON.stringify({ plugins: [{ id: ANTIGRAVITY_PLUGIN, version: '0.22.1' }] }) })
  expect(await installed('antigravity', fromObject)).toEqual({ version: '0.22.1' })

  const invalidSemver: Run = async () => ({ code: 0, out: JSON.stringify([{ name: ANTIGRAVITY_PLUGIN, version: 'dev' }]) })
  expect(await installed('antigravity', invalidSemver)).toBeUndefined()

  const missing: Run = async () => ({ code: 0, out: JSON.stringify([{ name: 'other', version: '1.0.0' }]) })
  expect(await installed('antigravity', missing)).toBeUndefined()

  const failed: Run = async () => ({ code: 1, out: '' })
  expect(await installed('antigravity', failed)).toBeUndefined()

  latest = '0.5.0'
  const home = mkdtempSync(join(tmpdir(), 'coworker-update-'))
  const calls: string[] = []
  let current = '0.4.11'
  const exec: Run = async cmd => {
    const args = cmd.slice(1).join(' ')
    calls.push(args)
    if (args === 'plugin list --json') return { code: 0, out: JSON.stringify([{ name: ANTIGRAVITY_PLUGIN, version: current }]) }
    if (args === `plugin install ${ANTIGRAVITY_SOURCE}`) current = latest
    return { code: 0, out: '' }
  }
  expect(await selfUpdate('antigravity', '0.4.11', home, exec)).toEqual({ to: '0.5.0' })
  expect(calls).toEqual(['plugin list --json', `plugin install ${ANTIGRAVITY_SOURCE}`, 'plugin list --json'])
  expect(existsSync(join(home, 'update.lock'))).toBe(false)
})

test('nothing runs when this is the newest release, when another session already updated, or while another session updates', async () => {
  const home = mkdtempSync(join(tmpdir(), 'coworker-update-'))
  latest = '0.4.11'
  const same = fakeApp('0.4.11')
  expect(await selfUpdate('claude', '0.4.11', home, same.exec)).toBeUndefined()
  expect(same.calls).toEqual([])

  // 다른 세션이 이미 올렸다. 명령은 돌리지 않고, 설치된 새 판을 알려 준다.
  latest = '0.5.0'
  const done = fakeApp('0.5.0')
  expect(await selfUpdate('claude', '0.4.11', home, done.exec)).toEqual({ to: '0.5.0' })
  expect(done.calls).toEqual(['plugin list --json', 'plugin list --json'])

  // 다른 세션이 올리는 중이다(잠금이 있다).
  writeFileSync(join(home, 'update.lock'), '')
  const busy = fakeApp('0.4.11')
  expect(await selfUpdate('claude', '0.4.11', home, busy.exec)).toBeUndefined()
  expect(busy.calls).toEqual([])
})

test('after an update the AI tells its human once to reload', async () => {
  process.env.COWORKER_UPDATE_FIRST_MS = '10'
  try {
    const home = mkdtempSync(join(tmpdir(), 'coworker-update-'))
    const session = createSession({ channel: false, hint: false, home, folder: () => undefined, autoUpdate: true, updater: async () => ({ to: '9.9.9' }) })
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    await session.server.connect(serverSide)
    const client = new Client({ name: 'claude-code', version: '1.0.0' })
    await client.connect(clientSide)
    const call = async () => JSON.parse(((await client.callTool({ name: 'list_connections', arguments: {} })) as { content: { text: string }[] }).content[0]!.text)
    let told: { update?: unknown; next?: string } | undefined
    for (let i = 0; i < 50 && !told; i++) {
      await Bun.sleep(20)
      const got = await call()
      if (got.update) told = got
    }
    expect(told?.update).toEqual({ running: version, installed: '9.9.9' })
    expect(told?.next).toMatch(/coworker 9\.9\.9 is installed .*\/reload-plugins/)
    // 한 번만 알린다.
    expect((await call()).update).toBeUndefined()
    await client.close()
    session.shutdown()
  } finally {
    delete process.env.COWORKER_UPDATE_FIRST_MS
  }
})

test('after an update an Antigravity session tells its human once to restart via /mcp and resume', async () => {
  process.env.COWORKER_UPDATE_FIRST_MS = '10'
  try {
    const home = mkdtempSync(join(tmpdir(), 'coworker-update-'))
    const apps: string[] = []
    const session = createSession({
      channel: false,
      hint: false,
      home,
      folder: () => undefined,
      autoUpdate: true,
      updater: async app => {
        apps.push(app)
        return { to: '9.9.9' }
      },
    })
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    await session.server.connect(serverSide)
    const client = new Client({ name: 'antigravity-client', version: '1.0.0' })
    await client.connect(clientSide)
    const call = async () => JSON.parse(((await client.callTool({ name: 'list_connections', arguments: {} })) as { content: { text: string }[] }).content[0]!.text)
    let told: { update?: unknown; next?: string; session_id?: string } | undefined
    for (let i = 0; i < 50 && !told; i++) {
      await Bun.sleep(20)
      const got = await call()
      if (got.update) told = got
    }
    expect(apps).toEqual(['antigravity'])
    expect(told?.update).toEqual({ running: version, installed: '9.9.9' })
    expect(told?.next).toMatch(/coworker 9\.9\.9 is installed .*\/mcp.*open_bridge with resume/)
    expect(told?.next).toContain(told?.session_id ?? '')
    expect((await call()).update).toBeUndefined()
    await client.close()
    session.shutdown()
  } finally {
    delete process.env.COWORKER_UPDATE_FIRST_MS
  }
})

// 서명 시험용 키. 앱에 박힌 키가 아니라 시험마다 만든다.
const testKey = () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  return { pem: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(), spki: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') }
}

// 릴리스 자산 노릇을 하는 가짜 다운로드. 받은 주소를 순서대로 적는다.
function fakeRelease(files: Record<string, Uint8Array | 'throw' | number>) {
  const asked: string[] = []
  const fetch = async (url: string, max: number): Promise<Fetched> => {
    asked.push(url)
    const f = files[url]
    if (f === 'throw') throw new Error('offline')
    if (f === undefined) return { status: 404 }
    if (typeof f === 'number') return { status: f }
    if (f.byteLength > max) return { status: 200, too_large: true }
    return { status: 200, bytes: f }
  }
  return { asked, fetch }
}

test('the app installs a new coworker.js only when its signature checks out, and runs it only after that', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'coworker-app-update-'))
  const script = join(dir, 'coworker.js')
  const OLD = 'old bundle'
  writeFileSync(script, OLD)
  const NEW = new TextEncoder().encode('#!/usr/bin/env bun\n// new bundle 9.9.9\n')
  const key = testKey()
  const other = testKey()
  const enc = (s: SigFile) => new TextEncoder().encode(JSON.stringify(s))
  const good = signRelease(NEW, '9.9.9', key.pem)
  const url = releaseAsset('9.9.9')
  const sigUrl = releaseAsset('9.9.9', 'coworker.js.sig')
  expect(url).toBe('https://github.com/BrilliantTiger/ai-coworker-without-me/releases/download/v9.9.9/coworker.js')
  expect(sigUrl).toBe(`${url}.sig`)

  let ran = 0
  const attempt = async (files: Record<string, Uint8Array | 'throw' | number>, says = '9.9.9', current = version) => {
    const release = fakeRelease(files)
    const res = await appUpdate(script, current, dir, {
      latest: async () => '9.9.9',
      fetch: release.fetch,
      versionOf: async () => (ran++, says),
      keys: [key.spki],
    })
    return { res, asked: release.asked }
  }
  const refused = async (files: Record<string, Uint8Array | 'throw' | number>, reason: string, fetchesBundle: boolean) => {
    const { res, asked } = await attempt(files)
    expect(res).toMatchObject({ status: 'rejected', version: '9.9.9', reason })
    // 서명이 맞지 않으면 coworker.js 는 받지도 않는다.
    expect(asked[0]).toBe(sigUrl)
    expect(asked.includes(url)).toBe(fetchesBundle)
    expect(readFileSync(script, 'utf8')).toBe(OLD)
    expect(readdirSync(dir).filter(f => f.includes('.download'))).toEqual([])
    expect(ran).toBe(0)
  }

  // 서명이 없다.
  await refused({ [url]: NEW }, 'missing_signature', false)
  // 서명 파일이 아니다(웹 페이지 등).
  await refused({ [sigUrl]: new TextEncoder().encode('<html>not found</html>'), [url]: NEW }, 'bad_signature_file', false)
  // 다른 판의 서명, 옛 판의 서명(되돌리기): 그 판의 파일과 서명을 새 판 자리에 내밀어도 판이 서명에 묶여 있어 맞지 않는다.
  await refused({ [sigUrl]: enc(signRelease(NEW, '9.9.10', key.pem)), [url]: NEW }, 'version_mismatch', false)
  await refused({ [sigUrl]: enc(signRelease(NEW, '0.1.0', key.pem)), [url]: NEW }, 'version_mismatch', false)
  // .sig 의 판만 고쳐 쓴 옛 판 서명.
  await refused({ [sigUrl]: enc({ ...signRelease(NEW, '0.1.0', key.pem), version: '9.9.9' }), [url]: NEW }, 'invalid_signature', false)
  // 믿지 않는 키의 서명. 믿는 키의 이름(keyId)을 붙여도 서명이 맞지 않는다.
  await refused({ [sigUrl]: enc(signRelease(NEW, '9.9.9', other.pem)), [url]: NEW }, 'unknown_key', false)
  const forged = signRelease(NEW, '9.9.9', other.pem)
  forged.signatures[0]!.keyId = good.signatures[0]!.keyId
  await refused({ [sigUrl]: enc(forged), [url]: NEW }, 'invalid_signature', false)
  // 서명은 맞는데 받은 파일이 다르다: 한 바이트 바뀜, 잘림, 서명된 크기보다 큼.
  const tampered = NEW.slice()
  tampered[5]! ^= 1
  await refused({ [sigUrl]: enc(good), [url]: tampered }, 'hash_mismatch', true)
  await refused({ [sigUrl]: enc(good), [url]: NEW.slice(0, NEW.length - 3) }, 'size_mismatch', true)
  await refused({ [sigUrl]: enc(good), [url]: new Uint8Array([...NEW, 10]) }, 'size_mismatch', true)

  // 닿지 않으면 거절이 아니라 다음에 다시 본다.
  expect((await attempt({ [sigUrl]: 'throw', [url]: NEW })).res).toEqual({ status: 'unreachable' })
  expect((await attempt({ [sigUrl]: 503, [url]: NEW })).res).toEqual({ status: 'unreachable' })
  expect((await attempt({ [sigUrl]: enc(good), [url]: 'throw' })).res).toEqual({ status: 'unreachable' })
  expect(readFileSync(script, 'utf8')).toBe(OLD)
  expect(ran).toBe(0)

  // 서명이 맞아도, 이 Bun 에서 켜서 판을 물어 다른 답이면 바꾸지 않는다. 판을 묻는 실행은 서명 확인 뒤 한 번.
  const wrong = await attempt({ [sigUrl]: enc(good), [url]: NEW }, '0.0.1')
  expect(wrong.res).toMatchObject({ status: 'rejected', reason: 'version_check_failed' })
  expect(ran).toBe(1)
  expect(readFileSync(script, 'utf8')).toBe(OLD)

  // 서명은 맞는데 이 PC에서 바꿔 넣지 못하면 거절이 아니라 설치 실패다. 지금 판을 그대로 둔다.
  ran = 0
  const stuck = await appUpdate(script, version, dir, {
    latest: async () => '9.9.9',
    fetch: fakeRelease({ [sigUrl]: enc(good), [url]: NEW }).fetch,
    versionOf: async () => '9.9.9',
    keys: [key.spki],
    rename: () => {
      throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
    },
  })
  expect(stuck).toMatchObject({ status: 'install_failed', version: '9.9.9' })
  expect(readFileSync(script, 'utf8')).toBe(OLD)
  expect(readdirSync(dir).filter(f => f.includes('.download'))).toEqual([])

  // 맞는 서명이면 바꾼다.
  ran = 0
  const ok = await attempt({ [sigUrl]: enc(good), [url]: NEW })
  expect(ok.res).toEqual({ status: 'updated', to: '9.9.9' })
  expect(ok.asked).toEqual([sigUrl, url])
  expect(ran).toBe(1)
  expect(readFileSync(script)).toEqual(Buffer.from(NEW))
  expect(readdirSync(dir).filter(f => f.includes('.download'))).toEqual([])

  // 이미 최신이면 받지 않는다. 판 번호 꼴이 아니면 보지 않는다.
  const same = await attempt({ [sigUrl]: enc(good), [url]: NEW }, '9.9.9', '9.9.9')
  expect(same).toEqual({ res: { status: 'up_to_date' }, asked: [] })
  for (const odd of ['9.9', '09.9.9', '9.9.9.1', '9.9.9-beta'])
    expect(await appUpdate(script, version, dir, { latest: async () => odd, fetch: async () => { throw new Error('fetched') }, keys: [key.spki] })).toEqual({ status: 'up_to_date' })
})

test('the release manifest is read up to a small size limit', async () => {
  const big = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response(new ReadableStream({ start: c => (c.enqueue(new TextEncoder().encode(`{"version":"9.9.9","pad":"${'x'.repeat(100_000)}"}`)), c.close()) })) })
  try {
    expect(await latestVersion(`http://127.0.0.1:${big.port}/plugin.json`)).toBeUndefined()
  } finally {
    big.stop(true)
  }
  expect(await latestVersion()).toBe(latest)
})

test('no environment variable changes the keys the app trusts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'coworker-app-env-'))
  const script = join(dir, 'coworker.js')
  writeFileSync(script, 'old')
  const key = testKey()
  const NEW = new TextEncoder().encode('// new\n')
  const sig = new TextEncoder().encode(JSON.stringify(signRelease(NEW, '9.9.9', key.pem)))
  const names = ['COWORKER_RELEASE_KEYS', 'COWORKER_RELEASE_KEY', 'COWORKER_RELEASE_PUBLIC_KEY', 'COWORKER_TRUSTED_KEYS', 'COWORKER_RELEASE_SIGNING_KEY']
  for (const n of names) process.env[n] = key.spki
  try {
    const release = fakeRelease({ [releaseAsset('9.9.9', 'coworker.js.sig')]: sig, [releaseAsset('9.9.9')]: NEW })
    expect(await appUpdate(script, version, dir, { latest: async () => '9.9.9', fetch: release.fetch, versionOf: async () => '9.9.9' })).toMatchObject({
      status: 'rejected',
      reason: 'unknown_key',
    })
    expect(readFileSync(script, 'utf8')).toBe('old')
  } finally {
    for (const n of names) delete process.env[n]
  }
})

test('the app downloads the release over HTTP up to the signed size and no further', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'coworker-app-http-'))
  const script = join(dir, 'coworker.js')
  writeFileSync(script, 'old')
  const key = testKey()
  const NEW = new TextEncoder().encode('// new 9.9.9\n')
  let body: Uint8Array = NEW
  let sig = JSON.stringify(signRelease(NEW, '9.9.9', key.pem))
  const served: string[] = []
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: req => {
      const path = new URL(req.url).pathname
      served.push(path)
      if (path === '/v9.9.9/coworker.js.sig') return new Response(sig)
      // 길이를 미리 알리지 않고 흘려보낸다. 상한을 넘으면 앱이 끊어야 한다.
      if (path === '/v9.9.9/coworker.js') return new Response(new ReadableStream({ start: c => (c.enqueue(body), c.close()) }))
      return new Response('no', { status: 404 })
    },
  })
  process.env.COWORKER_RELEASE_BASE = `http://127.0.0.1:${server.port}`
  try {
    const deps = { latest: async () => '9.9.9', versionOf: async () => '9.9.9', keys: [key.spki] }
    body = new Uint8Array(NEW.length + 100_000).fill(65)
    expect(await appUpdate(script, version, dir, deps)).toMatchObject({ status: 'rejected', reason: 'size_mismatch' })
    sig = 'x'.repeat(5000)
    expect(await appUpdate(script, version, dir, deps)).toMatchObject({ status: 'rejected', reason: 'bad_signature_file' })
    expect(readFileSync(script, 'utf8')).toBe('old')
    body = NEW
    sig = JSON.stringify(signRelease(NEW, '9.9.9', key.pem))
    expect(await appUpdate(script, version, dir, deps)).toEqual({ status: 'updated', to: '9.9.9' })
    expect(readFileSync(script, 'utf8')).toBe('// new 9.9.9\n')
  } finally {
    delete process.env.COWORKER_RELEASE_BASE
    server.stop(true)
  }
})

test('a session on the app tells its human once when the app refused a new version', async () => {
  const home = mkdtempSync(join(tmpdir(), 'coworker-update-'))
  let rejected: { version: string; reason: string; detail: string } | undefined
  const session = createSession({
    channel: false,
    hint: false,
    home,
    folder: () => undefined,
    app: { downloaded: () => undefined, rejected: () => rejected, restartCommand: 'bun "/x/coworker.js" autostart on', updateFile: '/x/update.log' },
  })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await session.server.connect(serverSide)
  const client = new Client({ name: 'claude-code', version: '1.0.0' })
  await client.connect(clientSide)
  const call = async () => JSON.parse(((await client.callTool({ name: 'list_connections', arguments: {} })) as { content: { text: string }[] }).content[0]!.text)
  expect((await call()).update).toBeUndefined()
  rejected = { version: '9.9.9', reason: 'invalid_signature', detail: 'the signature does not match' }
  const told = await call()
  expect(told.update).toEqual({ running: version, installed: undefined, rejected: { version: '9.9.9', reason: 'invalid_signature' } })
  expect(told.next).toMatch(/did not install the new version 9\.9\.9.*signature check failed.*keeps running.*update\.log/)
  expect((await call()).update).toBeUndefined()
  // 다른 까닭이면 다시 한 번 알린다.
  rejected = { ...rejected, reason: 'missing_signature' }
  expect((await call()).update?.rejected).toEqual({ version: '9.9.9', reason: 'missing_signature' })
  await client.close()
  session.shutdown()
})

test('a session on the app tells its human once that the app downloaded a new version', async () => {
  const home = mkdtempSync(join(tmpdir(), 'coworker-update-'))
  let downloaded: string | undefined
  const session = createSession({
    channel: false,
    hint: false,
    home,
    folder: () => undefined,
    app: { downloaded: () => downloaded, restartCommand: 'bun "/x/coworker.js" autostart on' },
  })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await session.server.connect(serverSide)
  const client = new Client({ name: 'claude-code', version: '1.0.0' })
  await client.connect(clientSide)
  const call = async () => JSON.parse(((await client.callTool({ name: 'list_connections', arguments: {} })) as { content: { text: string }[] }).content[0]!.text)
  expect((await call()).update).toBeUndefined()
  downloaded = '9.9.9'
  const told = await call()
  expect(told.update).toEqual({ running: version, installed: '9.9.9' })
  expect(told.next).toMatch(/app downloaded 9\.9\.9 .*autostart on/)
  expect((await call()).update).toBeUndefined()
  await client.close()
  session.shutdown()
})

test('coworker.js says its own version', async () => {
  const p = Bun.spawn([process.execPath, join(import.meta.dir, '..', 'src', 'mcp.ts'), 'version'], { stdout: 'pipe' })
  expect((await new Response(p.stdout).text()).trim()).toBe(version)
  expect(await p.exited).toBe(0)
})
