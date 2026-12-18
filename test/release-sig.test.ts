import { expect, test } from 'bun:test'
import { createPublicKey, generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { version } from '../package.json'
import { RELEASE_KEYS } from '../src/release-keys'
import { isVersion, keyId, MAX_BUNDLE_BYTES, parseSig, releaseMessage, signRelease, verifyRelease } from '../src/release-sig'

const root = join(import.meta.dir, '..')
const read = (f: string) => readFileSync(join(root, f), 'utf8')
const testKey = () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  return { pem: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(), spki: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') }
}

test('the app trusts two distinct Ed25519 keys: the one CI signs with and an offline recovery key', () => {
  expect(RELEASE_KEYS.length).toBe(2)
  const ids = new Set<string>()
  for (const k of RELEASE_KEYS) {
    const key = createPublicKey({ key: Buffer.from(k.spki, 'base64'), format: 'der', type: 'spki' })
    expect(key.asymmetricKeyType).toBe('ed25519')
    ids.add(keyId(k.spki))
  }
  expect(ids.size).toBe(2)
})

test('the signed message binds the asset, the version, the size and the hash', () => {
  expect(releaseMessage('0.24.0', 12, 'ab'.repeat(32)).toString()).toBe(`coworker-release-v1\nasset:coworker.js\nversion:0.24.0\nsize:12\nsha256:${'ab'.repeat(32)}\n`)
  for (const ok of ['0.24.0', '1.0.0', '10.20.30']) expect(isVersion(ok)).toBe(true)
  for (const bad of ['0.24', '0.24.0.1', '00.24.0', '0.24.0-rc', ' 0.24.0', '9999999999.0.0', 24]) expect(isVersion(bad)).toBe(false)
})

test('the real bundle signs and verifies, and any change to it, its version or its key is refused', () => {
  const bundle = readFileSync(join(root, 'plugin', 'coworker.js'))
  const key = testKey()
  const sig = signRelease(bundle, version, key.pem)
  expect(verifyRelease(bundle, sig, version, [key.spki])).toBeUndefined()
  // 앱에 박힌 키가 아니면 믿지 않는다.
  expect(verifyRelease(bundle, sig, version, RELEASE_KEYS.map(k => k.spki))).toBe('unknown_key')
  const changed = Buffer.from(bundle)
  changed[changed.length - 2]! ^= 1
  expect(verifyRelease(changed, sig, version, [key.spki])).toBe('hash_mismatch')
  expect(verifyRelease(bundle.subarray(0, bundle.length - 1), sig, version, [key.spki])).toBe('size_mismatch')
  expect(verifyRelease(bundle, sig, '99.0.0', [key.spki])).toBe('version_mismatch')
  // .sig 의 값을 고쳐 써도 서명이 맞지 않는다.
  expect(verifyRelease(changed, { ...sig, sha256: require('node:crypto').createHash('sha256').update(changed).digest('hex') }, version, [key.spki])).toBe('invalid_signature')
  expect(verifyRelease(bundle, { ...sig, signatures: [{ ...sig.signatures[0]!, sig: Buffer.alloc(64).toString('base64') }] }, version, [key.spki])).toBe('invalid_signature')
  expect(verifyRelease(bundle, { ...sig, signatures: [{ ...sig.signatures[0]!, sig: 'AA==' }] }, version, [key.spki])).toBe('invalid_signature')
  // 서명 파일은 그대로 읽힌다. 엉뚱한 것은 받지 않는다.
  expect(parseSig(JSON.stringify(sig))).toEqual(sig)
  const one = sig.signatures[0]!
  for (const bad of [{ ...one, sig: `${one.sig.slice(0, -4)}!!==` }, { ...one, sig: ` ${one.sig}` }, { ...one, keyId: one.keyId.toUpperCase() }, { ...one, keyId: 'x' }])
    expect(parseSig(JSON.stringify({ ...sig, signatures: [bad] }))).toBeUndefined()
  for (const bad of ['', 'null', '[]', '<html>', JSON.stringify({ ...sig, format: 'x' }), JSON.stringify({ ...sig, size: -1 }), JSON.stringify({ ...sig, size: 1.5 }), JSON.stringify({ ...sig, sha256: 'AB' }), JSON.stringify({ ...sig, signatures: [] }), JSON.stringify({ ...sig, version: '1.0' })])
    expect(parseSig(bad)).toBeUndefined()
  expect(verifyRelease(bundle, { ...sig, size: MAX_BUNDLE_BYTES + 1 }, version, [key.spki])).toBe('too_large')
})

test('the bundle keeps the line that apps up to 0.23.0 look for before they take a new version', () => {
  // 0.23.0 이하의 src/update.ts 는 받은 파일 앞 500자에 이 문자열이 있어야 바꾼다. 없으면 그 앱들은 첫 서명판으로 올라오지 못한다.
  expect(read('plugin/coworker.js').slice(0, 500)).toContain('// AI Co-worker Without Me: built from src/')
})

test('the release workflow signs and checks coworker.js, uploads it as a draft, checks it, publishes it and checks the public files before the release branch moves', () => {
  const yml = read('.github/workflows/release.yml')
  const at = (s: string, from = 0) => {
    const i = yml.indexOf(s, from)
    expect(i).toBeGreaterThan(-1)
    return i
  }
  const sign = at('bun scripts/sign-release.ts plugin/coworker.js')
  const check = at('bun scripts/verify-release.ts plugin/coworker.js')
  const create = at('gh release create "$TAG" plugin/coworker.js "$RUNNER_TEMP/coworker.js.sig" --draft')
  const upload = at('gh release upload "$TAG" plugin/coworker.js "$RUNNER_TEMP/coworker.js.sig" --clobber')
  const uploaded = at('bun scripts/verify-release.ts "$RUNNER_TEMP/uploaded/coworker.js"')
  const publish = at('gh release edit "$TAG" --draft=false')
  const published = at('bun scripts/verify-release.ts "$RUNNER_TEMP/published/coworker.js"')
  const move = at('refs/heads/release', published)
  expect(sign < check && check < upload && upload < create && create < uploaded && uploaded < publish && publish < published && published < move).toBe(true)
  // 앱이 받는 공개 주소에서 받아 확인한다.
  expect(yml).toContain('https://github.com/${GITHUB_REPOSITORY}/releases/download/${TAG}')
  // 비밀키는 서명하는 단계만 본다.
  expect(yml.match(/secrets\.COWORKER_RELEASE_SIGNING_KEY/g)?.length).toBe(1)
  const signStep = yml.slice(yml.lastIndexOf('- name:', sign), sign)
  expect(signStep).toContain('COWORKER_RELEASE_SIGNING_KEY: ${{ secrets.COWORKER_RELEASE_SIGNING_KEY }}')
})

test('the bundle carries the keys the app trusts', () => {
  const bundle = read('plugin/coworker.js')
  for (const k of RELEASE_KEYS) expect(bundle).toContain(k.spki)
})

test('the sign and verify scripts do what the release workflow relies on', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'coworker-sign-'))
  const bundle = join(dir, 'coworker.js')
  writeFileSync(bundle, '// a bundle\n')
  const key = testKey()
  const run = async (args: string[], env: Record<string, string> = {}) => {
    const p = Bun.spawn([process.execPath, ...args], { cwd: root, env: { ...process.env, ...env }, stdout: 'pipe', stderr: 'pipe' })
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
    return { code, out: out + err }
  }
  const sigFile = join(dir, 'coworker.js.sig')
  // 비밀이 비어 있으면 서명하지 않고 실패한다.
  expect((await run(['scripts/sign-release.ts', bundle, '1.2.3', sigFile], { COWORKER_RELEASE_SIGNING_KEY: '' })).code).not.toBe(0)
  const signed = await run(['scripts/sign-release.ts', bundle, '1.2.3', sigFile], { COWORKER_RELEASE_SIGNING_KEY: key.pem })
  expect(signed.code).toBe(0)
  // 비밀키는 출력에도 서명 파일에도 없다.
  expect(signed.out).not.toContain('PRIVATE KEY')
  expect(readFileSync(sigFile, 'utf8')).not.toContain('PRIVATE KEY')
  expect((await run(['scripts/verify-release.ts', bundle, sigFile, '1.2.3', '--key', key.spki])).code).toBe(0)
  expect((await run(['scripts/verify-release.ts', bundle, sigFile, '1.2.4', '--key', key.spki])).code).not.toBe(0)
  // 앱에 박힌 키로는 시험 키의 서명이 통과하지 않는다.
  expect((await run(['scripts/verify-release.ts', bundle, sigFile, '1.2.3'])).code).not.toBe(0)
})
