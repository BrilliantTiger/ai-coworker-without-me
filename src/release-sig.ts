import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'
import { RELEASE_KEYS } from './release-keys'

// 앱판 릴리스 서명(사람이 정함, 2026-12-18). 릴리스 CI 가 coworker.js 와 함께 coworker.js.sig 를 올린다.
// 서명하는 것은 파일 바이트만이 아니라 아래 줄들이다. 판 번호가 들어 있어서, 옛 판이나 다른 판의 서명을 새 판 자리에 내밀어도 맞지 않는다.
//   coworker-release-v1 / asset:coworker.js / version:<판> / size:<바이트 수> / sha256:<16진수>
// 앱은 이 줄을 .sig 에 적힌 값이 아니라 자기가 받으려는 판과, 실제로 받은 바이트로 다시 만들어 확인한다.
// 방식은 Ed25519(node:crypto). 묶음 파일에 새 패키지가 들지 않고 Bun 에서 그대로 돈다. 설계 합의: Claude×Gemini, 2026-12-18.

export const SIG_FORMAT = 'coworker-release-v1'
export const ASSET = 'coworker.js'
export const SIG_ASSET = `${ASSET}.sig`
// .sig 는 작다. 이보다 크면 받다가 끊는다.
export const MAX_SIG_BYTES = 4096
// coworker.js 의 상한. 지금 약 1.4MB 다. 실제로 받을 때는 서명된 크기까지만 받는다.
export const MAX_BUNDLE_BYTES = 16 * 1024 * 1024

export type RejectReason =
  | 'missing_signature'
  | 'bad_signature_file'
  | 'version_mismatch'
  | 'unknown_key'
  | 'invalid_signature'
  | 'too_large'
  | 'size_mismatch'
  | 'hash_mismatch'
  | 'version_check_failed'

export type SigFile = {
  format: typeof SIG_FORMAT
  version: string
  size: number
  sha256: string
  signatures: { keyId: string; sig: string }[]
}

// 릴리스 판 번호는 major.minor.fix 하나뿐이다(scripts/release.ts). 앞자리 0, 마디 수가 다른 것, 너무 큰 수는 받지 않는다.
export const isVersion = (v: unknown): v is string => typeof v === 'string' && /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/.test(v)

export const sha256Hex = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

export function releaseMessage(version: string, size: number, sha256: string): Buffer {
  return Buffer.from(`${SIG_FORMAT}\nasset:${ASSET}\nversion:${version}\nsize:${size}\nsha256:${sha256}\n`, 'utf8')
}

// 공개키의 짧은 이름. 맞는 키를 고르는 데만 쓴다. 믿을지는 서명이 정한다.
export const keyId = (spki: string) => sha256Hex(Buffer.from(spki, 'base64')).slice(0, 16)

export function parseSig(text: string): SigFile | undefined {
  try {
    const s = JSON.parse(text) as Partial<SigFile>
    if (s.format !== SIG_FORMAT || !isVersion(s.version)) return undefined
    if (!Number.isSafeInteger(s.size) || (s.size as number) <= 0) return undefined
    if (typeof s.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(s.sha256)) return undefined
    if (!Array.isArray(s.signatures) || s.signatures.length === 0 || s.signatures.length > 8) return undefined
    // 서명은 정확히 64바이트의 표준 base64, keyId 는 16자 16진수. Buffer.from 은 base64 가 아닌 글자를 조용히 버리므로 먼저 꼴을 본다.
    for (const g of s.signatures)
      if (typeof g?.keyId !== 'string' || !/^[0-9a-f]{16}$/.test(g.keyId) || typeof g?.sig !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(g.sig)) return undefined
    // 아는 칸만 돌려준다.
    return {
      format: SIG_FORMAT,
      version: s.version,
      size: s.size as number,
      sha256: s.sha256,
      signatures: s.signatures.map(g => ({ keyId: g.keyId, sig: g.sig })),
    }
  } catch {
    return undefined
  }
}

// 서명이 version·size·sha256 에 맞는가. 믿는 키 가운데 하나로 맞으면 된다.
function signedBy(sig: SigFile, version: string, size: number, sha256: string, keys: readonly string[]): RejectReason | undefined {
  const message = releaseMessage(version, size, sha256)
  let known = false
  for (const g of sig.signatures) {
    const spki = keys.find(k => keyId(k) === g.keyId)
    if (!spki) continue
    known = true
    const raw = Buffer.from(g.sig, 'base64')
    if (raw.length !== 64) continue
    try {
      if (verify(null, message, createPublicKey({ key: Buffer.from(spki, 'base64'), format: 'der', type: 'spki' }), raw)) return undefined
    } catch {}
  }
  return known ? 'invalid_signature' : 'unknown_key'
}

export const trustedKeys = () => RELEASE_KEYS.map(k => k.spki)

// coworker.js 를 받기 전에: .sig 가 이 판의 것이고 믿는 키로 서명됐는가. 크기와 해시는 .sig 의 값으로 본다(받은 뒤 verifyRelease 가 다시 본다).
export function checkSig(sig: SigFile, version: string, keys: readonly string[] = trustedKeys()): RejectReason | undefined {
  if (sig.version !== version) return 'version_mismatch'
  if (sig.size > MAX_BUNDLE_BYTES) return 'too_large'
  return signedBy(sig, version, sig.size, sig.sha256, keys)
}

// 받은 뒤에: 서명 줄을 받은 바이트로 다시 만들어 확인한다. 이것이 통과해야만 파일로 쓰고 실행한다.
export function verifyRelease(bytes: Uint8Array, sig: SigFile, version: string, keys: readonly string[] = trustedKeys()): RejectReason | undefined {
  const first = checkSig(sig, version, keys)
  if (first) return first
  if (bytes.byteLength !== sig.size) return 'size_mismatch'
  const sha256 = sha256Hex(bytes)
  if (sha256 !== sig.sha256) return 'hash_mismatch'
  return signedBy(sig, version, bytes.byteLength, sha256, keys)
}

// 릴리스 CI 가 쓴다(scripts/sign-release.ts). 비밀키는 PKCS#8 PEM.
export function signRelease(bytes: Uint8Array, version: string, privatePem: string): SigFile {
  if (!isVersion(version)) throw new Error(`not a release version: ${version}`)
  const key = createPrivateKey(privatePem)
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('the signing key is not an Ed25519 key')
  const spki = createPublicKey(key).export({ format: 'der', type: 'spki' }).toString('base64')
  const sha256 = sha256Hex(bytes)
  const sig = sign(null, releaseMessage(version, bytes.byteLength, sha256), key).toString('base64')
  return { format: SIG_FORMAT, version, size: bytes.byteLength, sha256, signatures: [{ keyId: keyId(spki), sig }] }
}
