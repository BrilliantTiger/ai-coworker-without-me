import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HINT, firstTimeHint, hintText, resumeHint } from '../src/hint'

const homes: string[] = []
const newHome = () => {
  const home = join(mkdtempSync(join(tmpdir(), 'coworker-hint-')), '.coworker')
  homes.push(home)
  return home
}
afterAll(() => homes.forEach(h => rmSync(join(h, '..'), { recursive: true, force: true })))

test('the hint on how to start Claude Code as a channel is given once', () => {
  const home = newHome()
  expect(firstTimeHint(home)).toBe(HINT)
  expect(existsSync(join(home, 'hint-shown'))).toBe(true)
  expect(firstTimeHint(home)).toBeUndefined()
})

test('the hint names the plugin channel and points to the install guide', () => {
  expect(HINT).toContain('claude --dangerously-load-development-channels plugin:coworker@ai-coworker-without-me')
  expect(HINT).toContain('claude-cw')
  expect(HINT).toContain('INSTALL.md')
})

test('the resume hint names this session and --channels', () => {
  expect(resumeHint('abc-123')).toContain('claude --resume abc-123 --channels plugin:coworker@ai-coworker-without-me')
  expect(resumeHint('abc-123')).toContain('/exit')
  expect(resumeHint('abc-123')).toContain('듣기 명령')
})

test('on a PC that allows coworker the hint names --channels instead of the development option', () => {
  expect(hintText(true)).toContain('claude --channels plugin:coworker@ai-coworker-without-me')
  expect(hintText(true)).not.toContain('dangerously')
  const home = newHome()
  expect(firstTimeHint(home, () => true)).toBe(hintText(true))
})
