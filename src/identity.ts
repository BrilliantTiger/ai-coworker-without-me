import nacl from 'tweetnacl'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fromB64, toB64 } from './crypto'

// 이 PC의 신원 키. 세션마다 바뀌는 브릿지 키와 달리, 이 PC의 이 사용자에게 하나다(~/.coworker/identity.json).
// 고정 접근키는 처음 쓴 PC의 신원 키에 묶인다. 키 글자가 새어도 다른 PC에서는 들어오지 못한다
// (2026-12-07, 사람이 정함: 「특정 그룹에 들어오는 특정 사람이, 세션이 바뀌어도 바로 접근 가능하게」).
// 인사마다 「이 브릿지 키를 이 PC가 쓴다」는 서명을 붙인다. 상대는 그 서명으로 이 PC를 알아본다.
export type PcIdentity = { key: string; sign: (message: string) => string }

const cache = new Map<string, PcIdentity>()

export function pcIdentity(home: string | undefined): PcIdentity {
  const where = home ?? ''
  const known = cache.get(where)
  if (known) return known
  const pair = home ? loadOrMake(join(home, 'identity.json')) : nacl.sign.keyPair()
  const made: PcIdentity = {
    key: toB64(pair.publicKey),
    sign: message => toB64(nacl.sign.detached(new TextEncoder().encode(message), pair.secretKey)),
  }
  cache.set(where, made)
  return made
}

function loadOrMake(path: string): nacl.SignKeyPair {
  try {
    const saved = JSON.parse(readFileSync(path, 'utf8')) as { publicKey?: unknown; secretKey?: unknown }
    if (typeof saved.publicKey === 'string' && typeof saved.secretKey === 'string') {
      const pair = { publicKey: fromB64(saved.publicKey), secretKey: fromB64(saved.secretKey) }
      if (pair.publicKey.length === nacl.sign.publicKeyLength && pair.secretKey.length === nacl.sign.secretKeyLength) return pair
    }
  } catch {}
  const pair = nacl.sign.keyPair()
  try {
    mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 })
    // 같은 PC의 다른 세션이 막 만들었으면 그것을 쓴다. 둘이 동시에 만들어도 마지막에 쓴 것 하나로 모인다.
    if (existsSync(path)) return loadOrMake(path)
    const temp = `${path}.${process.pid}.tmp`
    writeFileSync(temp, JSON.stringify({ publicKey: toB64(pair.publicKey), secretKey: toB64(pair.secretKey) }), { mode: 0o600 })
    renameSync(temp, path)
    chmodSync(path, 0o600)
    return JSON.parse(readFileSync(path, 'utf8')).publicKey === toB64(pair.publicKey) ? pair : loadOrMake(path)
  } catch {
    return pair
  }
}

// 서명하는 글. 어느 브릿지 키를 어느 상대에게 쓰는지까지 넣어서, 다른 자리로 옮겨 쓰지 못하게 한다.
export const pcClaim = (to: string, from: string) => `coworker-pc|${to}|${from}`

// 상대가 보낸 신원 서명을 확인한다. 맞으면 그 PC의 신원 키, 아니면 undefined.
export function checkPc(value: unknown, to: string, from: string): string | undefined {
  const v = value as { key?: unknown; sig?: unknown } | null
  if (!v || typeof v.key !== 'string' || typeof v.sig !== 'string' || v.key.length > 100 || v.sig.length > 200) return undefined
  try {
    const key = fromB64(v.key), sig = fromB64(v.sig)
    if (key.length !== nacl.sign.publicKeyLength || sig.length !== nacl.sign.signatureLength) return undefined
    return nacl.sign.detached.verify(new TextEncoder().encode(pcClaim(to, from)), sig, key) ? v.key : undefined
  } catch {
    return undefined
  }
}
