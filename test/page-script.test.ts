import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PAGE } from '../src/page'

// 대화 화면의 스크립트는 문자열 안에 있어서 형 검사(tsc --noEmit)가 보지 않는다.
// 2026-12-07 에 변수 하나(own)의 정의를 지우고 쓰는 줄을 남겼다. 「새 대화」 카드에서 「모두」를 고르면
// ReferenceError 로 화면이 다시 그려지지 않았고, 그 카드의 단추(답 필요 없음, 사람 결정 필요, 배경 · 분류)와 보내기가 죽었다.
// 0.18.0 과 0.18.1 이 그렇게 나갔다. 그래서 스크립트를 꺼내 형 검사기에 넣고, 정의 없이 쓰는 이름이 없는지 본다.
test('the conversation page script uses no name that is not defined', () => {
  const scripts = [...PAGE.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map(match => match[1])
  expect(scripts.length).toBeGreaterThan(0)
  const dir = mkdtempSync(join(tmpdir(), 'coworker-page-'))
  try {
    writeFileSync(join(dir, 'page-script.js'), scripts.join('\n;\n'))
    writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { allowJs: true, checkJs: true, noEmit: true, target: 'es2022', lib: ['es2023', 'dom', 'dom.iterable'], strict: false, noImplicitAny: false, skipLibCheck: true }, files: ['page-script.js'] }))
    const tsc = join(import.meta.dir, '..', 'node_modules', 'typescript', 'bin', 'tsc')
    const run = Bun.spawnSync([process.execPath, tsc, '-p', join(dir, 'tsconfig.json')], { stdout: 'pipe', stderr: 'pipe' })
    const out = run.stdout.toString() + run.stderr.toString()
    // 검사기가 돌았는지: 이 스크립트는 DOM 의 형이 맞지 않는 곳이 있어서 다른 종류의 지적이 늘 나온다.
    expect(out).toContain('page-script.js(')
    // TS2304: Cannot find name. TS2552: Cannot find name, did you mean. TS18004: 줄여 쓴 속성의 이름이 없다.
    const missing = out.split('\n').filter(line => /error TS(2304|2552|18004):/.test(line))
    expect(missing).toEqual([])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 120_000)
