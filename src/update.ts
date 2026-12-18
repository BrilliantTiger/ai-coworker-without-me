import { closeSync, mkdirSync, openSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ASSET, checkSig, isVersion, MAX_SIG_BYTES, parseSig, type RejectReason, SIG_ASSET, trustedKeys, verifyRelease } from './release-sig'

// 플러그인으로 설치한 coworker 가 스스로 최신 판으로 올린다(사람이 정함, 2026-11-11: 「최초에 시작해서 옛 버전이면 업데이트하면 되지 않아?」).
// 릴리스 브랜치의 매니페스트에서 최신 판 번호를 읽고, 지금 도는 판보다 새로우면 그 앱의 플러그인 명령으로 올린다.
// Claude Code 와 Codex 는 플러그인을 켤 때 불러오므로, 켜 둔 세션은 다시 불러올 때까지 예전 판으로 돈다.
// 끄려면 COWORKER_AUTO_UPDATE=off (Claude Code 는 플러그인 설정의 Auto update 를 off).

export const MARKETPLACE = 'ai-coworker-without-me'
export const PLUGIN = `coworker@${MARKETPLACE}`
export const ANTIGRAVITY_PLUGIN = 'coworker'
export const ANTIGRAVITY_SOURCE = 'https://github.com/BrilliantTiger/ai-coworker-without-me/tree/release/plugin'
const LATEST_URL = 'https://raw.githubusercontent.com/BrilliantTiger/ai-coworker-without-me/release/plugin/.claude-plugin/plugin.json'
// 여러 세션이 한꺼번에 올리지 않게 거는 잠금. 이보다 오래된 잠금은 올리다 멈춘 프로세스가 남긴 것으로 본다.
const STALE_LOCK_MS = 10 * 60_000
const MAX_MANIFEST_BYTES = 64 * 1024

export type App = 'claude' | 'codex' | 'antigravity'

// 새 판이 있는지 보는 간격. COWORKER_UPDATE_EVERY_MS 는 시험용이다.
export const UPDATE_EVERY_MS = Number(process.env.COWORKER_UPDATE_EVERY_MS) || 6 * 60 * 60_000
// 뜬 뒤 처음 볼 때까지. 같은 PC의 여러 세션이 한꺼번에 보지 않게 흩는다. COWORKER_UPDATE_FIRST_MS 는 시험용이다.
export const firstCheckMs = () => Number(process.env.COWORKER_UPDATE_FIRST_MS) || 5_000 + Math.random() * 25_000
export type Run = (cmd: string[]) => Promise<{ code: number; out: string }>

const run: Run = async cmd => {
  const p = Bun.spawn(cmd, { stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' })
  const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited])
  return { code, out }
}

// a 가 b 보다 새 판인가. 0.4.12 같은 번호를 마디마다 숫자로 견준다.
export function newer(a: string, b: string): boolean {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  if ([...pa, ...pb].some(n => !Number.isInteger(n))) return false
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0
    const y = pb[i] ?? 0
    if (x !== y) return x > y
  }
  return false
}

// 릴리스한 최신 판. 플러그인을 설치하는 곳(release 브랜치)의 매니페스트에서 읽는다. 닿지 않으면 모른다고 둔다.
export async function latestVersion(url = process.env.COWORKER_UPDATE_URL || LATEST_URL): Promise<string | undefined> {
  try {
    // 매니페스트는 1KB 남짓이다. 상한을 넘는 응답은 받다가 끊는다(앱이 메모리를 다 쓰고 붙은 세션이 끊기지 않게).
    const got = await fetchBytes(url, MAX_MANIFEST_BYTES, 10_000)
    if (!got.bytes) return undefined
    const version = (JSON.parse(new TextDecoder().decode(got.bytes)) as { version?: unknown }).version
    return isVersion(version) ? version : undefined
  } catch {
    return undefined
  }
}

// 이 PC에 지금 설치된 판과 그 범위(Claude Code: user · project 등). 다른 세션이 이미 올렸는지 보려고 쓴다.
export async function installed(app: App, exec: Run = run): Promise<{ version: string; scope?: string } | undefined> {
  try {
    if (app === 'claude') {
      const { code, out } = await exec([command('claude'), 'plugin', 'list', '--json'])
      if (code !== 0) return undefined
      const list = JSON.parse(out) as { id?: string; version?: string; scope?: string }[]
      const found = list.find(p => p.id === PLUGIN)
      return found?.version ? { version: found.version, scope: found.scope } : undefined
    }
    if (app === 'antigravity') {
      const { code, out } = await exec([command('agy'), 'plugin', 'list', '--json'])
      if (code !== 0) return undefined
      const parsed = JSON.parse(out) as unknown
      const list = (Array.isArray(parsed) ? parsed : (parsed as { plugins?: unknown })?.plugins) as
        | { id?: string; name?: string; version?: unknown }[]
        | undefined
      if (!Array.isArray(list)) return undefined
      const found = list.find(p => p?.name === ANTIGRAVITY_PLUGIN || p?.id === ANTIGRAVITY_PLUGIN)
      return typeof found?.version === 'string' && /^\d+\.\d+\.\d+$/.test(found.version) ? { version: found.version } : undefined
    }
    const { code, out } = await exec([command('codex'), 'plugin', 'list'])
    if (code !== 0) return undefined
    const line = out.split('\n').find(l => l.trim().startsWith(`${PLUGIN} `))
    const version = line?.trim().split(/\s{2,}/)[2]
    return version && /^\d+(\.\d+)*$/.test(version) ? { version } : undefined
  } catch {
    return undefined
  }
}

// 새 판이 있으면 올린다. 올렸거나(또는 다른 세션이 이미 올려) 지금 도는 판보다 새 판이 설치돼 있으면 그 판을 돌려준다.
export async function selfUpdate(app: App, current: string, home: string, exec: Run = run): Promise<{ to: string } | undefined> {
  const latest = await latestVersion()
  if (!latest || !newer(latest, current)) return undefined
  const release = lock(home)
  // 다른 세션이 올리는 중이다. 다음에 볼 때 설치된 판을 보고 알린다.
  if (!release) return undefined
  try {
    const before = await installed(app, exec)
    if (!before || newer(latest, before.version)) {
      if (app === 'claude') {
        await exec([command('claude'), 'plugin', 'marketplace', 'update', MARKETPLACE])
        await exec([command('claude'), 'plugin', 'update', PLUGIN, ...(before?.scope ? ['--scope', before.scope] : []), '--json'])
      } else if (app === 'antigravity') {
        await exec([command('agy'), 'plugin', 'install', ANTIGRAVITY_SOURCE])
      } else {
        await exec([command('codex'), 'plugin', 'marketplace', 'upgrade', MARKETPLACE])
        await exec([command('codex'), 'plugin', 'add', PLUGIN])
      }
    }
    const after = await installed(app, exec)
    return after && newer(after.version, current) ? { to: after.version } : undefined
  } finally {
    release()
  }
}

// coworker 앱(디렉터리판이 붙는 serve)도 스스로 새 판을 받는다(사람이 정함, 2026-11-12).
// 앱은 플러그인 명령으로 설치한 것이 아니라 사람이 받은 coworker.js 파일 하나라서, 그 파일을 새 판의 릴리스 파일로 바꾼다.
// 0.24.0 부터는 서명을 확인한다(사람이 정함, 2026-12-18: 「4가지 다해」. 설계: Claude×Gemini 합의, src/release-sig.ts).
//   1. 릴리스의 coworker.js.sig 를 먼저 받아, 그 서명이 받으려는 판의 것이고 앱에 박힌 공개키(src/release-keys.ts)로 맞는지 본다.
//   2. 맞을 때만 coworker.js 를 서명된 크기까지 받고, 받은 바이트로 서명을 다시 확인한다.
//   3. 그 뒤에야 파일로 쓰고, 그 판으로 한 번 띄워 판 번호를 묻는다(이 판의 Bun 에서 켜지는지 본다). 확인 전에는 받은 코드를 실행하지 않는다.
// 서명이 없거나 틀리면 지금 판을 그대로 두고 까닭을 돌려준다. serve 가 update.log 에 남기고, 붙은 세션이 사람에게 한 번 알린다.
// 도는 앱은 예전 판으로 계속 돈다. 새 판으로 다시 켜는 것은 serve 가 붙은 세션이 없을 때 한다.
// COWORKER_RELEASE_BASE 는 시험용이다. 공개키는 환경변수로 바꿀 수 없다(시험은 deps.keys 로만).
export const releaseAsset = (version: string, name = ASSET) =>
  `${process.env.COWORKER_RELEASE_BASE || 'https://github.com/BrilliantTiger/ai-coworker-without-me/releases/download'}/v${version}/${name}`

export type AppUpdateResult =
  | { status: 'updated'; to: string }
  // 새 판이 없거나, 다른 프로세스가 올리는 중이거나, 받지 못했다(다음에 다시 본다).
  | { status: 'up_to_date' | 'locked' | 'unreachable' }
  // 받은 것이 서명 확인을 통과하지 못했다. 지금 판을 그대로 둔다.
  | { status: 'rejected'; version: string; reason: RejectReason; detail: string }
  // 서명은 맞았는데 이 PC에 쓰거나 바꿔 넣지 못했다(디스크 가득, 권한, Windows 에서 파일이 잡힘). 지금 판을 그대로 둔다. 다음에 다시 해 본다.
  | { status: 'install_failed'; version: string; detail: string }

// 받은 결과. status 는 HTTP 상태. too_large 면 상한을 넘어 받다가 끊었다.
export type Fetched = { status: number; bytes?: Uint8Array; too_large?: boolean }

export type AppUpdateDeps = {
  latest?: () => Promise<string | undefined>
  fetch?: (url: string, max: number) => Promise<Fetched>
  versionOf?: (file: string) => Promise<string | undefined>
  keys?: readonly string[]
  // 시험용: 파일 바꿔 넣기.
  rename?: (from: string, to: string) => void
}

// 상한까지만 받는다. 크다고 적혀 있거나 받다가 넘으면 끊는다.
const fetchBytes = async (url: string, max: number, timeoutMs = 60_000): Promise<Fetched> => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, { signal: controller.signal })
    if (!res.ok || !res.body) return { status: res.status }
    if (Number(res.headers.get('content-length') ?? 0) > max) return { status: res.status, too_large: true }
    const parts: Uint8Array[] = []
    let size = 0
    for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += part.byteLength
      if (size > max) return { status: res.status, too_large: true }
      parts.push(part)
    }
    const bytes = new Uint8Array(size)
    let at = 0
    for (const part of parts) bytes.set(part, (at += part.byteLength) - part.byteLength)
    return { status: res.status, bytes }
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}

// 받은 파일을 그 판으로 띄워 판 번호를 묻는다(bun coworker.js version). 서명을 확인한 뒤에만 부른다.
const versionOfFile = async (file: string) => {
  const p = Bun.spawn([process.execPath, '--no-install', file, 'version'], { stdout: 'pipe', stderr: 'ignore', stdin: 'ignore' })
  const timer = setTimeout(() => p.kill(), 15_000)
  const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited])
  clearTimeout(timer)
  return code === 0 ? out.trim() : undefined
}

// Windows 에서는 다른 프로세스(지킴이, 백신)가 파일을 읽는 순간 이름 바꾸기가 실패한다. 잠깐씩 다시 해 본다(src/savefile.ts 와 같은 까닭).
function renameOver(from: string, to: string, waitMs = 5000) {
  const end = Date.now() + waitMs
  for (;;) {
    try {
      return renameSync(from, to)
    } catch (e) {
      const code = (e as { code?: unknown } | undefined)?.code
      if (process.platform !== 'win32' || typeof code !== 'string' || !['EPERM', 'EBUSY', 'EACCES'].includes(code) || Date.now() >= end) throw e
      Bun.sleepSync(20)
    }
  }
}

const DETAIL: Record<RejectReason, string> = {
  missing_signature: 'the release has no coworker.js.sig',
  bad_signature_file: 'coworker.js.sig is not a valid signature file',
  version_mismatch: 'coworker.js.sig is for another version',
  unknown_key: 'coworker.js.sig is signed by a key this app does not trust',
  invalid_signature: 'the signature does not match',
  too_large: 'the download is larger than allowed',
  size_mismatch: 'coworker.js is not the size that was signed',
  hash_mismatch: 'coworker.js is not the file that was signed',
  version_check_failed: 'the verified file did not start and report its version with this Bun',
}

export async function appUpdate(script: string, current: string, home: string, deps: AppUpdateDeps = {}): Promise<AppUpdateResult> {
  const latest = await (deps.latest ?? latestVersion)()
  if (!isVersion(latest) || !newer(latest, current)) return { status: 'up_to_date' }
  const release = lock(home)
  if (!release) return { status: 'locked' }
  const get = deps.fetch ?? fetchBytes
  const keys = deps.keys ?? trustedKeys()
  const reject = (reason: RejectReason): AppUpdateResult => ({ status: 'rejected', version: latest, reason, detail: DETAIL[reason] })
  const tmp = `${script}.${process.pid}.download`
  try {
    const sigRes = await get(releaseAsset(latest, SIG_ASSET), MAX_SIG_BYTES).catch(() => undefined)
    if (!sigRes) return { status: 'unreachable' }
    // 새 판이 나왔다고 하는데 서명이 없다. 서명 없는 판은 받지 않는다.
    if (sigRes.status === 404) return reject('missing_signature')
    if (sigRes.too_large) return reject('bad_signature_file')
    if (!sigRes.bytes) return { status: 'unreachable' }
    const sig = parseSig(new TextDecoder().decode(sigRes.bytes))
    if (!sig) return reject('bad_signature_file')
    const pre = checkSig(sig, latest, keys)
    if (pre) return reject(pre)
    // 서명이 맞을 때만 coworker.js 를 받는다. 서명된 크기를 넘으면 끊는다.
    const got = await get(releaseAsset(latest), sig.size).catch(() => undefined)
    if (got?.too_large) return reject('size_mismatch')
    if (!got?.bytes) return { status: 'unreachable' }
    const bad = verifyRelease(got.bytes, sig, latest, keys)
    if (bad) return reject(bad)
    // 여기까지 와야 파일로 쓰고 실행한다.
    try {
      rmSync(tmp, { force: true })
      writeFileSync(tmp, got.bytes, { mode: 0o600, flag: 'wx' })
    } catch (e) {
      return { status: 'install_failed', version: latest, detail: `could not write ${tmp}: ${e instanceof Error ? e.message : e}` }
    }
    if ((await (deps.versionOf ?? versionOfFile)(tmp).catch(() => undefined)) !== latest) return reject('version_check_failed')
    try {
      ;(deps.rename ?? renameOver)(tmp, script)
    } catch (e) {
      return { status: 'install_failed', version: latest, detail: `could not replace ${script}: ${e instanceof Error ? e.message : e}` }
    }
    return { status: 'updated', to: latest }
  } catch {
    return { status: 'unreachable' }
  } finally {
    rmSync(tmp, { force: true })
    release()
  }
}

// 명령의 실제 경로. Windows 에서는 claude.exe 처럼 확장자가 붙는다. 찾지 못하면 이름 그대로 둔다.
function command(name: string) {
  return Bun.which(name) ?? name
}

function lock(home: string): (() => void) | undefined {
  const path = join(home, 'update.lock')
  try {
    mkdirSync(home, { recursive: true, mode: 0o700 })
    closeSync(openSync(path, 'wx'))
    return () => rmSync(path, { force: true })
  } catch {
    try {
      if (Date.now() - statSync(path).mtimeMs > STALE_LOCK_MS) {
        rmSync(path, { force: true })
        closeSync(openSync(path, 'wx'))
        return () => rmSync(path, { force: true })
      }
    } catch {}
    return undefined
  }
}
