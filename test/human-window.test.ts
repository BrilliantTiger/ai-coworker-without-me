import { afterEach, describe, expect, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ElicitRequestSchema, type ElicitRequest, type ElicitResult } from '@modelcontextprotocol/sdk/types.js'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { composeHumanAsk, isBareAck, parseHumanAsk } from '../src/humanask'

// 사람 확인 요청의 질문 창(2026-12-21, 사람이 정함: 「질문 내용을 보여 주지 않고 답만 고르라면 누가 답하냐」
// 「동의합니다 · 확인했습니다 같은 답이면 질문 세션이 왜 있냐」 「질문에 맞는 답변을 미리 제안해야지」).
// 원문은 자르지 않고 남고, 창에는 요약과 원문을 볼 곳이, 「보낼 답」 칸에는 미리 채운 답안이 들어가는지 본다.

const home = mkdtempSync(join(tmpdir(), 'coworker-human-window-'))
const clients: Client[] = []
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close().catch(() => {})
})

let nextPorts = 24600
async function session(clientName: string, client = new Client({ name: clientName, version: '1.0.0' })) {
  const ports = `${nextPorts}-${nextPorts + 9}`
  nextPorts += 10
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(import.meta.dir, '..', 'src', 'mcp.ts')],
      env: { ...process.env, COWORKER_HOME: home, COWORKER_PORTS: ports, COWORKER_CHANNEL: 'off', CLAUDE_CODE_SESSION_ID: '', COWORKER_AUTO_UPDATE: 'off', COWORKER_NOTIFY: 'off', COWORKER_LISTEN_MS: '0' } as Record<string, string>,
      stderr: 'inherit',
    }),
  )
  clients.push(client)
  return async (name: string, args: Record<string, unknown> = {}) => {
    const res = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] }
    const text = res.content[0]!.text
    if (res.isError) throw new Error(text)
    return JSON.parse(text)
  }
}
const refusal = (call: Promise<unknown>) => call.then(() => '(no error)', (e: unknown) => String(e))

function windowClient(answer: (params: ElicitRequest['params']) => Promise<ElicitResult> | ElicitResult) {
  const client = new Client({ name: 'claude-code', version: '1.0.0' }, { capabilities: { elicitation: {} } })
  const shown: ElicitRequest['params'][] = []
  client.setRequestHandler(ElicitRequestSchema, async req => {
    shown.push(req.params)
    return answer(req.params)
  })
  return { client, shown }
}
type Props = Record<string, { title?: string; default?: string; description?: string; oneOf?: { const: string; title: string }[] }>
const propsOf = (p: ElicitRequest['params']) => (p as { requestedSchema: { properties: Props } }).requestedSchema.properties

async function until(ok: () => boolean, what: string, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(25)) if (ok()) return
  throw new Error(`timed out: ${what}`)
}
async function gather<E>(call: (tool: string, args?: Record<string, unknown>) => Promise<{ events: E[] }>, done: (got: E[]) => boolean, what: string) {
  const got: E[] = []
  for (let i = 0; i < 10 && !done(got); i++) got.push(...(await call('wait_for_message', { timeout_sec: 2 })).events)
  if (!done(got)) throw new Error(`did not arrive: ${what}; got ${JSON.stringify(got).slice(0, 600)}`)
  return got
}

// 실제 사례와 같은 꼴: 인수인계 항목 11개와 보충 지시. 세 줄을 훨씬 넘는다.
const LONG = ['보안 담당입니다. 인수인계 항목을 확인하고 정해 주세요.', ...Array.from({ length: 11 }, (_, i) => `${i + 1}. 인수인계 항목 ${i + 1}: 접근 권한과 비밀값 교체 일정`), '보충: 12월 23일까지 교체를 끝내야 합니다.'].join('\n')
const SUMMARY = '인수인계 11개 항목을 받을지 정합니다\n비밀값 교체는 12월 23일까지'
const DRAFT = '11개 항목을 12월 22일 오전에 넘겨받고, 비밀값 교체는 23일 18시까지 끝내겠습니다.'

describe('the shape of a request for a human decision', () => {
  test('the summary and the drafted answer ride after the full text and come apart again', () => {
    const text = composeHumanAsk(LONG, SUMMARY, DRAFT)
    expect(text.startsWith(LONG)).toBe(true)
    expect(parseHumanAsk(text)).toEqual({ body: LONG, summary: SUMMARY, draft: DRAFT })
    // 머리줄이 없으면 원문 그대로다.
    expect(parseHumanAsk(LONG)).toEqual({ body: LONG })
    // 영어도 같다. 요약은 세 줄까지만 남는다.
    expect(parseHumanAsk(composeHumanAsk('Please confirm the handover.', 'a\nb\nc\nd', 'Take it over on Monday at 10:00.'))).toEqual({ body: 'Please confirm the handover.', summary: 'a\nb\nc', draft: 'Take it over on Monday at 10:00.' })
  })

  test('bare acknowledgements are told apart from concrete answers', () => {
    for (const bare of ['동의합니다', '확인했습니다', '동의하지 않습니다', 'OK', 'I agree', 'Got it.', '네']) expect(isBareAck(bare)).toBe(true)
    for (const real of ['동의합니다. 월요일 10시에 넘겨받겠습니다.', 'Release on Monday at 10:00.', '확인했습니다만 23일은 어렵고 24일 오전에 하겠습니다.']) expect(isBareAck(real)).toBe(false)
  })
})

describe('the question window and the conversation view', () => {
  test('check_with_human refuses a bare draft or a missing summary; send_question refuses a human request without its parts', async () => {
    const claude = await session('claude-code')
    const codex = await session('codex-mcp-client')
    await codex('connect', { code: (await claude('open_bridge', {})).code })
    await claude('wait_for_message', { timeout_sec: 5 })
    // 받는 쪽 사람에게 묻는 글은 요약과 미리 채운 답안이 있어야 나간다.
    expect(await refusal(codex('send_question', { question: LONG, needs_human_decision: true }))).toMatch(/needs_human_decision needs human_summary .* and draft_answer/)
    expect(await refusal(codex('send_question', { question: LONG, needs_human_decision: true, human_summary: SUMMARY, draft_answer: '동의합니다' }))).toMatch(/says nothing about what is decided/)
    expect((await claude('wait_for_message', { timeout_sec: 1 })).events).toEqual([])
    const asked = await codex('send_question', { question: '배포를 언제 할까요?' })
    await claude('wait_for_message', { timeout_sec: 5 })
    expect(await refusal(claude('check_with_human', { thread: asked.thread, question: '배포를 언제 할까요?', summary: '배포 날짜', draft_answer: '확인했습니다' }))).toMatch(/says nothing about what is decided/)
    expect(await refusal(claude('check_with_human', { thread: asked.thread, question: '배포를 언제 할까요?', summary: '배포 날짜', draft_answer: '월요일 10시에 배포합니다.', options: ['동의합니다', '월요일'] }))).toMatch(/"동의합니다" says nothing/)
    expect(await refusal(claude('check_with_human', { thread: asked.thread, question: '배포를 언제 할까요?', draft_answer: '월요일 10시에 배포합니다.' }))).toMatch(/needs summary/)
  })

  test('a long request opens a window with its summary, a link to the full text and the drafted answer; sending the draft sends it whole', async () => {
    const { client, shown } = windowClient(p => ({ action: 'accept', content: { choice: 'answer', answer: propsOf(p).answer!.default! } }))
    const claude = await session('claude-code', client)
    const codex = await session('codex-mcp-client')
    const opened = await claude('open_bridge', {})
    await codex('connect', { code: opened.code })
    await claude('wait_for_message', { timeout_sec: 5 })
    const asked = await codex('send_question', { question: LONG, needs_human_decision: true, human_summary: SUMMARY, draft_answer: DRAFT, category: '인수인계' })
    await until(() => shown.length > 0, 'the question window')
    const lines = shown[0]!.message.split('\n')
    // 세 줄을 넘지 않는다: 요약 두 줄과 원문 전체를 볼 곳.
    expect(lines).toEqual(['인수인계 11개 항목을 받을지 정합니다', '비밀값 교체는 12월 23일까지', `원문 전체(${LONG.split('\n').length + 2}줄)와 고칠 수 있는 답안은 대화 보기에서: ${opened.viewer}`])
    const props = propsOf(shown[0]!)
    // 고정 한 단어 보기는 없다. 「보낼 답」 칸에 상대가 미리 채운 답안이 들어 있다.
    expect(props.choice!.oneOf).toEqual([
      { const: 'answer', title: '아래 「보낼 답」 칸의 글을 보냄 — 상대 AI가 미리 채운 답안입니다. 확인하고 고쳐서 보내세요' },
      { const: 'later', title: '답 안 함(나중에)' },
    ])
    expect(props.answer!.default).toBe(DRAFT)
    expect(JSON.stringify(props)).not.toContain('동의합니다')
    // 보낸 쪽에는 답안이 사람이 정한 답으로 그대로 간다.
    const got = await gather<{ kind?: string; text?: string; human?: boolean }>(codex, g => g.some(e => e.kind === 'answer'), 'the decision')
    expect(got.find(e => e.kind === 'answer')).toMatchObject({ human: true, text: `사람이 정했습니다: ${DRAFT}` })
  })

  test('the conversation view keeps the full text, shows the summary and fills the answer box; another option goes without the unchanged draft', async () => {
    const { client, shown } = windowClient(() => new Promise<ElicitResult>(() => {}))
    const claude = await session('claude-code', client)
    const codex = await session('codex-mcp-client')
    const opened = await claude('open_bridge', {})
    await codex('connect', { code: opened.code })
    await claude('wait_for_message', { timeout_sec: 5 })
    const asked = await codex('send_question', { question: LONG, needs_human_decision: true, human_summary: SUMMARY, draft_answer: DRAFT })
    await until(() => shown.length > 0, 'the automatic window')
    type Asking = { thread: string; question: string; summary?: string; draft?: string; options: string[] }
    const view = (await (await fetch(`${opened.viewer}/data`)).json()) as { asking: Asking[] }
    const q = view.asking.find(a => a.thread === asked.thread)!
    // 원문은 한 글자도 잘리지 않는다. 붙여 온 요약과 답안은 따로 있다.
    expect(q.question).toContain(LONG)
    expect(q.question).not.toContain('[미리 채운 답안]')
    expect(q).toMatchObject({ summary: SUMMARY, draft: DRAFT, options: [] })
    // 이쪽 AI가 사실을 확인해 더 나은 답안과 다른 보기를 넣는다. 창이 그것으로 바뀐다.
    const mine = '11개 항목은 22일 오전에 넘겨받고, 비밀값 교체는 24일 오전으로 하루 늦춥니다(23일은 정기 점검).'
    await claude('check_with_human', { thread: asked.thread, question: LONG, summary: '인수인계 11개 항목 · 비밀값 교체 날짜', draft_answer: mine, options: ['23일 18시까지 교체를 끝냅니다'] })
    await until(() => shown.length > 1, 'the window with the checked draft')
    const props = propsOf(shown[1]!)
    expect(props.answer!.default).toBe(mine)
    expect(props.choice!.oneOf![0]).toEqual({ const: 'answer', title: '아래 「보낼 답」 칸의 글을 보냄 (추천)' })
    // 화면에서 다른 보기를 고르고 답안은 그대로 두었다. 고른 보기만 간다.
    const res = await fetch(`${opened.viewer}/decide`, { method: 'POST', headers: { 'x-coworker-viewer': '1', 'content-type': 'application/json' }, body: JSON.stringify({ thread: asked.thread, choice: 1, text: mine }) })
    expect(res.status).toBe(200)
    const got = await gather<{ kind?: string; text?: string }>(codex, g => g.some(e => e.kind === 'answer'), 'the decision from the view')
    expect(got.find(e => e.kind === 'answer')!.text).toBe('사람이 정했습니다: 23일 18시까지 교체를 끝냅니다')
  })

  test('choosing to send an empty answer box sends nothing; the AI is told to show the full text again', async () => {
    const { client } = windowClient(() => ({ action: 'accept', content: { choice: 'answer', answer: '  ' } }))
    const claude = await session('claude-code', client)
    const codex = await session('codex-mcp-client')
    await codex('connect', { code: (await claude('open_bridge', {})).code })
    await claude('wait_for_message', { timeout_sec: 5 })
    const asked = await codex('send_question', { question: '배포를 언제 할까요?' })
    await claude('wait_for_message', { timeout_sec: 5 })
    await claude('check_with_human', { thread: asked.thread, question: '배포를 언제 할까요?', summary: '배포 날짜', draft_answer: '월요일 10시에 배포합니다.' })
    const told = await claude('wait_for_message', { timeout_sec: 5 })
    expect(told.events).toEqual([expect.objectContaining({ type: 'decision', thread: asked.thread, closed: true, answered: false, answer_box_empty: true })])
    expect(told.next).toMatch(/write the other side's message in full again/)
    expect((await claude('inbox')).waiting_for_your_human).toEqual([asked.thread])
    const sent = (await codex('wait_for_message', { timeout_sec: 2 })).events as { kind?: string }[]
    expect(sent.map(e => e.kind)).toEqual(['note'])
  })
})
