import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// 이 PC가 받아 둔 고정 접근키(2026-12-07). 고정 키로 들어간 적이 있거나, 이어진 상대가 「고정 허용」으로 보내 준 것이다.
// 새 세션에서도 코드 없이 그 브릿지에 다시 들어갈 수 있게 둔다. 저절로 들어가지는 않는다: 상관없는 다른 일의 세션까지
// 그 그룹에 섞이면 안 되기 때문이다. AI가 사람에게 한 번 묻고, 사람이 붙으라고 하면 connect 의 saved 로 들어간다.
// key: 그 브릿지의 키. name: 그 브릿지의 이름. code: 고정 키(주소가 바뀌면 새 주소로 고쳐 둔다).
export type SavedKey = { key: string; name: string; code: string; at: string }

const fileOf = (home: string) => join(home, 'fixed.json')

export function savedKeys(home: string | undefined): SavedKey[] {
  if (!home) return []
  try {
    const list = JSON.parse(readFileSync(fileOf(home), 'utf8'))
    return Array.isArray(list)
      ? list.filter((k): k is SavedKey => !!k && typeof k.key === 'string' && typeof k.name === 'string' && typeof k.code === 'string' && typeof k.at === 'string')
      : []
  } catch {
    return []
  }
}

function write(home: string, list: SavedKey[]) {
  try {
    mkdirSync(home, { recursive: true, mode: 0o700 })
    const temp = `${fileOf(home)}.${process.pid}.tmp`
    writeFileSync(temp, JSON.stringify(list.slice(-50), null, 2), { mode: 0o600 })
    renameSync(temp, fileOf(home))
  } catch {}
}

export function keepKey(home: string | undefined, entry: Omit<SavedKey, 'at'>) {
  if (!home) return
  const list = savedKeys(home).filter(k => k.key !== entry.key)
  write(home, [...list, { ...entry, at: new Date().toISOString() }])
}

export function dropKey(home: string | undefined, key: string) {
  if (!home) return
  const list = savedKeys(home)
  if (list.some(k => k.key === key)) write(home, list.filter(k => k.key !== key))
}
