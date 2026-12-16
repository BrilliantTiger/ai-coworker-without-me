import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

// 파일을 통째로 바꿔 쓴다. 다 썼으면 true.
// 임시 파일에 쓰고 이름을 바꾼다. 그래서 읽는 쪽은 옛 것이든 새 것이든 온전한 파일을 본다.
//
// Windows 에서는 다른 프로세스가 그 파일을 열고 있는 순간에 이름 바꾸기가 EPERM 으로 실패한다.
// 세션의 상태 파일은 다른 프로세스도 읽는다: 지킴이, 다시 켤 때의 훅, 이 PC의 다른 세션.
// 2026-11-19 에 Windows 에서 쟀다(bun 1.4.4). 0.1초마다 바꿔 쓸 때, 혼자 쓰면 79번 가운데 0번,
// 두 프로세스가 쉬지 않고 읽으면 197번 가운데 120번 실패했다. 다른 운영체제에서는 읽는 프로세스가 있어도 바뀐다.
// 전에는 이 실패를 그냥 넘겼다. 그러면 다음에 무엇이 바뀔 때까지 디스크에 옛 상태가 남는다.
// 그사이에 세션이 끝나면, 다시 켠 세션이나 지킴이가 옛 상태로 이어 간다: 읽은 소식을 한 번 더 받거나, 방금 쌓인 보낼 글이 빠진다.
//
// 읽기는 금방 끝난다. 그래서 waitMs 동안 잠깐씩 쉬며 다시 해 본다. 그래도 안 되면 false 를 돌려주고, 부른 쪽이 조금 뒤에 다시 쓴다.
// 그동안 이 프로세스는 다른 일을 못 하므로 waitMs 는 짧게 준다.
const PAUSE_MS = 10
// 다른 프로세스가 파일을 열고 있어서 실패했을 때의 오류 코드.
const HELD = new Set(['EPERM', 'EBUSY', 'EACCES'])

export type WriteOverOptions = {
  // 다른 프로세스가 파일을 놓기를 기다리는 시간. 0 이면 한 번만 해 본다.
  waitMs?: number
  // 아래 둘은 시험용이다. rename: 이름 바꾸기. held: 위 오류를 「누가 열고 있다」로 볼지(Windows 에서만 그렇다).
  rename?: (from: string, to: string) => void
  held?: boolean
}

export function writeOver(path: string, text: string, options: WriteOverOptions = {}): boolean {
  const { waitMs = 0, rename = renameSync, held = process.platform === 'win32' } = options
  const tmp = `${path}.${process.pid}.tmp`
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    writeFileSync(tmp, text, { mode: 0o600 })
    const end = Date.now() + waitMs
    for (;;) {
      try {
        rename(tmp, path)
        return true
      } catch (e) {
        const code = (e as { code?: unknown } | undefined)?.code
        if (!held || typeof code !== 'string' || !HELD.has(code) || Date.now() >= end) throw e
        Bun.sleepSync(PAUSE_MS)
      }
    }
  } catch {
    // 쓰다 만 임시 파일은 남기지 않는다.
    try {
      rmSync(tmp, { force: true })
    } catch {}
    return false
  }
}
