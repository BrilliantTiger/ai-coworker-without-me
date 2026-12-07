import { expect, test } from 'bun:test'
import { readHookInput } from '../src/wake'

// 훅 입력이 다 왔는데 입력의 끝(EOF)이 오지 않는 경우. GitHub 의 Windows 러너에서 훅이 이것 때문에 30초 넘게 멈췄다(2026-12-07).
test('the restart hook reads its input as soon as the JSON is complete, without waiting for the end of the input', async () => {
  const input = JSON.stringify({ session_id: 'wake-session', hook_event_name: 'SessionStart', source: 'resume' })
  const encoder = new TextEncoder()
  // 둘로 나눠 보내고 끝은 보내지 않는다.
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(encoder.encode(input.slice(0, 20)))
      setTimeout(() => c.enqueue(encoder.encode(input.slice(20))), 50)
    },
  })
  const started = Date.now()
  expect(await readHookInput(stream, 10_000)).toBe(input)
  expect(Date.now() - started).toBeLessThan(2000)
})

test('the restart hook stops waiting for its input after a while when nothing complete arrives', async () => {
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new TextEncoder().encode('{"session_id": "half'))
    },
  })
  const started = Date.now()
  expect(await readHookInput(stream, 300)).toBe('{"session_id": "half')
  expect(Date.now() - started).toBeLessThan(2000)
})

test('the restart hook reads an input that ends normally', async () => {
  expect(await readHookInput(new Blob(['{"session_id":"s"}']).stream())).toBe('{"session_id":"s"}')
  expect(await readHookInput(new Blob(['']).stream())).toBe('')
})
