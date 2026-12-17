import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// 라이선스는 순수 MIT 다(GitHub·SPDX 가 MIT 로 알아봐야 한다). 출처는 저작권 줄에 들어 있고, MIT 조건에 따라 복사본에도 남는다.
// 저장소, 플러그인, 디렉터리판의 LICENSE·NOTICE 가 같고, 묶은 서버 머리에도 같은 저작권 줄이 있는지 지킨다.
const root = join(import.meta.dir, '..')
// Windows 의 체크아웃은 줄 끝을 CRLF 로 바꿀 수 있어서 \n 으로 맞춰 읽는다.
const read = (f: string) => readFileSync(join(root, f), 'utf8').replaceAll('\r\n', '\n')
const COPYRIGHT = 'Copyright (c) 2026 Yeongyu Yang — AI Co-worker Without Me (https://github.com/BrilliantTiger/ai-coworker-without-me)'

test('LICENSE is plain MIT with the project in its copyright line, and the plugin and directory copies are the same', () => {
  const license = read('LICENSE')
  expect(license.startsWith(`MIT License\n\n${COPYRIGHT}\n\nPermission is hereby granted`)).toBe(true)
  expect(license).not.toContain('Attribution')
  expect(read('NOTICE')).toContain(COPYRIGHT)
  for (const f of ['LICENSE', 'NOTICE']) {
    expect(read(`plugin/${f}`)).toBe(read(f))
    expect(read(`directory/${f}`)).toBe(read(f))
  }
})

test('every license field says MIT', () => {
  expect(JSON.parse(read('package.json')).license).toBe('MIT')
  for (const f of ['plugin/.claude-plugin/plugin.json', 'plugin/.antigravity-plugin/plugin.json', 'directory/.claude-plugin/plugin.json'])
    expect(JSON.parse(read(f)).license).toBe('MIT')
})

test('the built server starts with the copyright line and the SPDX id', () => {
  const head = read('plugin/coworker.js').split('\n').slice(0, 8).join('\n')
  expect(head).toContain(`// ${COPYRIGHT}`)
  expect(head).toContain('// SPDX-License-Identifier: MIT')
})
