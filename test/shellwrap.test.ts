import { afterAll, expect, test } from 'bun:test'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BEGIN, END, installBlock, removeBlock, wrapper } from '../src/shellwrap'

const dirs: string[] = []
afterAll(() => dirs.forEach(d => rmSync(d, { recursive: true, force: true })))

test('the wrapper goes in once between markers and comes out cleanly', () => {
  const before = 'export PATH=/x:$PATH\n'
  const once = installBlock(before, 'zsh')!
  expect(once).toBe(before + '\n' + wrapper('zsh') + '\n')
  expect(installBlock(once, 'zsh')).toBeUndefined()
  expect(removeBlock(once)).toBe(before)
  // 비어 있던 파일, 옛 판 블록은 바꿔 넣는다.
  expect(installBlock(undefined, 'bash')).toBe(wrapper('bash') + '\n')
  const old = before + '\n' + BEGIN + '\nclaude() { :; }\n' + END + '\nalias x=y\n'
  const replaced = installBlock(old, 'zsh')!
  expect(replaced.split(BEGIN)).toHaveLength(2)
  expect(replaced).toContain('alias x=y')
  expect(replaced).toContain('command claude --channels plugin:coworker@ai-coworker-without-me')
  // Windows 줄바꿈을 지킨다.
  const crlf = installBlock('a\r\n', 'powershell')!
  expect(crlf).not.toMatch(/[^\r]\n/)
  expect(removeBlock(crlf)).toBe('a\r\n')
})

// 실제 셸에서 가짜 claude 를 불러 붙는 인자를 본다.
const posixShells = process.platform === 'win32' ? [] : (['bash', 'zsh'] as const).filter(s => Bun.which(s))
for (const shell of posixShells) {
  test('the ' + shell + ' wrapper adds --channels only to interactive sessions', () => {
    const dir = mkdtempSync(join(tmpdir(), 'coworker-wrap-'))
    dirs.push(dir)
    const fake = join(dir, 'claude')
    writeFileSync(fake, '#!/bin/sh\necho "$*"\n')
    chmodSync(fake, 0o755)
    const rc = join(dir, 'rc')
    writeFileSync(rc, wrapper(shell))
    const call = (args: string) =>
      Bun.spawnSync([shell, '-c', '. ' + rc + '; claude ' + args], { env: { ...process.env, PATH: dir + ':' + process.env.PATH } }).stdout.toString().trim()
    expect(call('')).toBe('--channels plugin:coworker@ai-coworker-without-me')
    expect(call('--resume abc')).toBe('--channels plugin:coworker@ai-coworker-without-me --resume abc')
    expect(call('"fix the bug"')).toBe('--channels plugin:coworker@ai-coworker-without-me fix the bug')
    expect(call('--channels plugin:telegram@claude-plugins-official')).toBe('--channels plugin:telegram@claude-plugins-official')
    expect(call('--dangerously-load-development-channels server:coworker')).toBe('--dangerously-load-development-channels server:coworker')
    expect(call('-p hi')).toBe('-p hi')
    expect(call('mcp list')).toBe('mcp list')
    expect(call('--version')).toBe('--version')
  })
}

test.skipIf(process.platform !== 'win32')('the PowerShell wrapper adds --channels only to interactive sessions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'coworker-wrap-'))
  dirs.push(dir)
  writeFileSync(join(dir, 'claude.cmd'), '@echo %*\r\n')
  const call = (args: string) => {
    const script = wrapper('powershell') + '\nclaude ' + args
    const r = Bun.spawnSync(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', script], { env: { ...process.env, PATH: dir + ';' + process.env.PATH } })
    return r.stdout.toString().trim()
  }
  expect(call('')).toBe('--channels plugin:coworker@ai-coworker-without-me')
  expect(call('--resume abc')).toBe('--channels plugin:coworker@ai-coworker-without-me --resume abc')
  expect(call('-p hi')).toBe('-p hi')
  expect(call('mcp list')).toBe('mcp list')
  expect(call('--channels plugin:x@y')).toBe('--channels plugin:x@y')
})
