import { expect, test } from 'bun:test'
import { findComputerInfo } from '../src/guest'

// 게스트에게 보내는 글의 컴퓨터 정보 검사. 꼴을 바꿔 적어도 찾는다(2026-12-18, Gemini 지적).
test('finds a home path written with percent-encoding, even next to a plain percent sign and when encoded twice', () => {
  const home = process.env.HOME ?? '/Users/someone'
  const enc = encodeURI('file://' + home + '/프로젝트/a.ts')
  expect(findComputerInfo({ text: 'progress 80% ' + enc }).length).toBeGreaterThan(0)
  expect(findComputerInfo({ text: enc.replace(/%/g, '%25') }).length).toBeGreaterThan(0)
})

test('finds private IPv4 and IPv6 addresses', () => {
  expect(findComputerInfo({ text: 'reach me at 192.168.10.4' }).length).toBeGreaterThan(0)
  expect(findComputerInfo({ text: 'or fd12:3456:789a::1' }).length).toBeGreaterThan(0)
  expect(findComputerInfo({ text: 'or fe80::1c2:3ff:fe44:5566' }).length).toBeGreaterThan(0)
})

test('lets ordinary text and relative paths through', () => {
  expect(findComputerInfo({ text: 'see src/foo.ts:12, it fails 80% of the time' })).toEqual([])
})
