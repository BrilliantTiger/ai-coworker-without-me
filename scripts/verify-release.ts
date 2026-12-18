#!/usr/bin/env bun
import { readFileSync } from 'node:fs'
import { RELEASE_KEYS } from '../src/release-keys'
import { keyId, parseSig, verifyRelease } from '../src/release-sig'

// 앱과 똑같이 확인한다: bun scripts/verify-release.ts <coworker.js> <coworker.js.sig> <판>
// 앱에 박힌 공개키(src/release-keys.ts)와 앱이 쓰는 함수(src/release-sig.ts verifyRelease)를 그대로 쓴다.
// 릴리스 CI 가 게시 전과 게시 뒤(공개된 자산을 다시 받아) 이것으로 막는다. 사람이 받은 파일을 손으로 확인할 때도 쓴다.
// --key <SPKI base64> 는 PR CI 의 시험 키용이다. 그때는 박힌 키 대신 그 키만 믿는다.
const args = process.argv.slice(2)
const at = args.indexOf('--key')
const testKey = at >= 0 ? args.splice(at, 2)[1] : undefined
// --key 를 주고 값을 빠뜨렸으면 박힌 키로 조용히 넘어가지 않고 멈춘다.
if (at >= 0 && !testKey) throw new Error('--key needs a public key (SPKI DER, base64)')
const [bundle, sigFile, version] = args
if (!bundle || !sigFile || !version) throw new Error('usage: bun scripts/verify-release.ts <coworker.js> <coworker.js.sig> <version> [--key <spki base64>]')
const sig = parseSig(readFileSync(sigFile, 'utf8'))
if (!sig) {
  console.error(`${sigFile} is not a valid signature file`)
  process.exit(1)
}
const keys = testKey ? [testKey] : RELEASE_KEYS.map(k => k.spki)
const bad = verifyRelease(readFileSync(bundle), sig, version, keys)
if (bad) {
  console.error(`${bundle} does not verify as ${version}: ${bad}`)
  process.exit(1)
}
const by = RELEASE_KEYS.find(k => sig.signatures.some(s => s.keyId === keyId(k.spki)))?.name ?? 'the given test key'
console.log(`${bundle} verifies as ${version}, signed by ${by}`)
