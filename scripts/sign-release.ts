#!/usr/bin/env bun
import { readFileSync, writeFileSync } from 'node:fs'
import { signRelease, verifyRelease } from '../src/release-sig'

// 릴리스 CI 가 coworker.js 에 서명한다: bun scripts/sign-release.ts <coworker.js> <판> <내보낼 .sig>
// 비밀키(PKCS#8 PEM)는 환경변수 COWORKER_RELEASE_SIGNING_KEY 로만 받는다. 화면·파일에 쓰지 않는다.
// 비어 있으면 실패한다: 서명 없는 릴리스는 나가지 않는다.
const [bundle, version, out] = process.argv.slice(2)
if (!bundle || !version || !out) throw new Error('usage: bun scripts/sign-release.ts <coworker.js> <version> <out.sig>')
const key = process.env.COWORKER_RELEASE_SIGNING_KEY ?? ''
if (!key.trim()) {
  console.error('COWORKER_RELEASE_SIGNING_KEY is empty: set the repository secret before releasing')
  process.exit(1)
}
const bytes = readFileSync(bundle)
const sig = signRelease(bytes, version, key)
// 서명에 쓴 키의 공개키로 바로 다시 확인한다(앱에 박힌 키인지는 scripts/verify-release.ts 가 본다).
const { createPrivateKey, createPublicKey } = await import('node:crypto')
const spki = createPublicKey(createPrivateKey(key)).export({ format: 'der', type: 'spki' }).toString('base64')
if (verifyRelease(bytes, sig, version, [spki])) throw new Error('the signature just made does not verify')
writeFileSync(out, `${JSON.stringify(sig, null, 2)}\n`)
console.log(`signed ${bundle} as ${version} (key ${sig.signatures[0]!.keyId}) -> ${out}`)
