import { afterEach, expect, test } from 'bun:test'
import { failsOnWindows, skippedOnWindows, unsteady } from './known'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ElicitRequestSchema, type ElicitRequest, type ElicitResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { limitAfterCut, listenLimit, listenTimeout, waitSeconds, waitsShort } from '../src/limits'
import { readSaved, savedPath, stillRunning } from '../src/resume'

// 실제 MCP 서버 두 개를 띄워, Claude Code 쪽과 Codex 쪽이 도구만으로 주고받는지 본다.
const home = mkdtempSync(join(tmpdir(), 'coworker-mcp-'))
const clients: Client[] = []

// Windows 의 Bun 에서는 MCP 호출을 expect(…).rejects 로 기다리면 이미 온 거절을 놓치고, 요청 시간(60초)이 다할 때까지 서 있는다.
// 그래서 MCP 호출의 거절은 이것으로 글을 받아서 본다. 거절되지 않으면 '(no error)' 다.
// (2026-12-07: GitHub Windows 러너에서 이 꼴의 시험이 매번 첫 시도에 20초를 넘겼고, 집 Windows PC에서도 같았다. 거절을 받아서 보게 고치자 0.2초에 끝났다.)
const refusal = (call: Promise<unknown>) => call.then(() => '(no error)', (e: unknown) => String(e))

async function session(clientName: string, env: Record<string, string> = {}, client = new Client({ name: clientName, version: '1.0.0' })) {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(import.meta.dir, '..', 'src', 'mcp.ts')],
      // 시험을 채널로 켠 Claude Code 안에서 돌려도 채널로 바뀌지 않게 정해 둔다.
      // Claude Code 안에서 돌려도 그 세션 ID를 물려받지 않게 비운다. 다시 켜기 시험만 따로 준다.
      // 듣기가 스스로 끝나는 시간은 세션이 도는 곳에 따라 다르다. 어디서 돌려도 같게, 끝을 두지 않는 쪽으로 정해 둔다. 그 시험만 따로 준다.
      env: { ...process.env, COWORKER_HOME: home, COWORKER_CHANNEL: 'off', CLAUDE_CODE_SESSION_ID: '', COWORKER_AUTO_UPDATE: 'off', COWORKER_NOTIFY: 'off', COWORKER_LISTEN_MS: '0', COWORKER_NO_WINDOW_MS: '0', ...env } as Record<string, string>,
      stderr: 'inherit',
    }),
  )
  clients.push(client)
  return async (name: string, args: Record<string, unknown> = {}, signal?: AbortSignal) => {
    const res = (await client.callTool({ name, arguments: args }, undefined, { signal })) as { isError?: boolean; content: { text: string }[] }
    const text = res.content[0]!.text
    if (res.isError) throw new Error(text)
    return JSON.parse(text)
  }
}

// 시험마다 띄운 세션은 그 시험이 끝나면 닫는다. 파일 끝까지 두면 뒤의 시험일수록 살아 있는 세션 프로세스가 수십 개 쌓여서,
// GitHub 의 Windows 러너(코어 둘)에서 뒤쪽 시험(다시 켜기 훅 시험들)이 열 배 넘게 느려지고 제 시간을 넘겼다(2026-12-07:
// 그 시험이 시간을 넘길 때 러너가 남은 프로세스 48개를 정리했고, 바로 앞 시험들도 평소 1~2초가 20~27초 걸렸다).
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close().catch(() => {})
})

// Windows: 파일을 상대 경로로 붙인 질문에 「전체 경로로 주라」는 거절이 오지 않고 답이 없어서, 시험이 시간 초과로 끝난다.
skippedOnWindows('a Claude Code session and a Codex session talk through the tools', async () => {
  const claude = await session('claude-code')
  const codex = await session('codex-mcp-client')

  const opened = await claude('open_bridge', { model: 'Fable 5.2', effort: 'max' })
  expect(opened.name).toMatch(/ · Claude Code @ /)
  expect(opened.port).toBeGreaterThanOrEqual(7700)
  expect(opened.code).toStartWith('cw1.')
  expect(existsSync(join(home, 'bridges', `${opened.port}.json`))).toBe(true)
  expect(opened.viewer).toStartWith('http://127.0.0.1:')

  const joined = await codex('connect', { code: opened.code, model: 'GPT-5.5' })
  expect(joined.connected).toBe(opened.name)
  expect(joined.myName).toMatch(/ · Codex @ /)
  expect(joined.myPort).not.toBe(opened.port)
  // 연 쪽과 연결한 쪽이 저마다 자기 링크를 받고, AI에게 주는 안내에도 그 링크가 들어 있다.
  expect(joined.viewer).toStartWith('http://127.0.0.1:')
  expect(joined.viewer).not.toBe(opened.viewer)
  expect(opened.next).toContain(opened.viewer)
  expect(joined.next).toContain(joined.viewer)

  // 이어지면 서로 어느 AI 도구이고 무슨 모델을 어떤 강도로 쓰는지 안다. 도구는 MCP 클라이언트에서 알고, 모델과 강도는 AI가 적은 것이다.
  expect((await claude('wait_for_message', { timeout_sec: 5 })).events[0]).toMatchObject({ type: 'connected', peer: joined.myName, about: { app: 'Codex', model: 'GPT-5.5' } })
  expect((await codex('list_connections')).peers[0].about).toEqual({ app: 'Claude Code', model: 'Fable 5.2', effort: 'max' })

  const asked = await codex('send_question', { question: 'What is 2+2?', context: 'just checking', category: '산수' })
  expect(asked.delivery).toBe('delivered')

  const got = (await claude('wait_for_message', { timeout_sec: 5 })).events[0]
  expect(got).toMatchObject({ type: 'message', kind: 'question', text: 'What is 2+2?', thread: asked.thread, category: '산수' })

  await claude('reply', { thread: got.thread, text: '4' })
  const answer = (await codex('wait_for_message', { timeout_sec: 5 })).events[0]
  expect(answer).toMatchObject({ type: 'message', kind: 'answer', text: '4' })

  // 답이 필요 없는 알림: 보낸 AI에게는 기다리지 말라고 하고, 받은 AI에게는 답하지 않아도 된다고 알린다.
  const told = await codex('send_question', { question: 'FYI: the build server restarts at 14:00.', no_answer_needed: true })
  expect(told.next).toContain('do not wait for an answer')
  expect(asked.next).not.toContain('do not wait for an answer')
  const notice = (await claude('wait_for_message', { timeout_sec: 5 })).events[0]
  expect(notice).toMatchObject({ type: 'message', kind: 'question', thread: told.thread, no_answer_needed: true })
  expect((await claude('inbox')).conversations.find((c: { id: string }) => c.id === told.thread)).toMatchObject({ status: 'your_turn', no_answer_needed: true })
  // 표시를 빠뜨리고 글에만 「답 필요 없다」고 적어도 알림으로 나간다.
  const plain = await codex('send_question', { question: 'QA 서버를 14시에 다시 켰습니다. (답 필요 없습니다)' })
  expect(plain.next).toContain('do not wait for an answer')
  expect((await claude('wait_for_message', { timeout_sec: 5 })).events[0]).toMatchObject({ type: 'message', kind: 'question', thread: plain.thread, no_answer_needed: true })

  // 파일을 붙여 보낸다. 보낸 AI는 이름과 크기와 sha256 을, 받은 AI는 저장한 자리와 확인 결과를 본다.
  const attach = join(home, 'bundle-note.md')
  writeFileSync(attach, '# bundle\n')
  const withFile = await codex('send_question', { question: 'Here is the note for the bundle.', files: [attach] })
  // 견주기 전에 값을 꺼내 둔다(견주는 함수가 견준 자리를 바꿔 놓는다).
  const sha256: string = withFile.files[0].sha256
  expect(sha256).toMatch(/^[0-9a-f]{64}$/)
  expect(withFile).toMatchObject({ delivery: 'delivered', files: [{ name: 'bundle-note.md', size: 9, sha256 }] })
  expect(withFile.next).toContain('which files went')
  const arrived = (await claude('wait_for_message', { timeout_sec: 5 })).events[0]
  const savedTo: string = arrived.files[0].saved_to
  expect(savedTo).toStartWith(join(home, 'files'))
  expect(arrived).toMatchObject({ type: 'message', thread: withFile.thread, files: [{ name: 'bundle-note.md', size: 9, sha256, verified: true, saved_to: savedTo }] })
  expect(readFileSync(savedTo, 'utf8')).toBe('# bundle\n')
  // 주고받은 파일은 양쪽 대화 기록에 남는다: 누가, 언제, 이름, sha256.
  expect((await claude('read_conversation', { thread: arrived.thread })).messages[0]).toMatchObject({ from: 'peer', at: expect.any(String), files: [{ name: 'bundle-note.md', sha256, ok: true }] })
  for (let i = 0; i < 40 && (await codex('read_conversation', { thread: withFile.thread })).messages[0].files[0].ok !== true; i++) await Bun.sleep(50)
  expect((await codex('read_conversation', { thread: withFile.thread })).messages[0]).toMatchObject({ from: 'me', files: [{ name: 'bundle-note.md', sha256, ok: true }] })
  // 전체 경로가 아니면 보내지 않는다.
  expect(await refusal(codex('send_question', { question: 'With a relative path.', files: ['bundle-note.md'] }))).toMatch('full path')

  expect((await codex('inbox')).conversations[0]).toMatchObject({ id: asked.thread, status: 'your_turn', messages: 2 })

  // 사람은 브라우저에서 같은 대화를 본다.
  const view = (await (await fetch(`${opened.viewer}/data`)).json()) as { conversations: unknown[] }
  expect(view.conversations[0]).toMatchObject({ id: asked.thread, startedBy: 'peer', peerName: joined.myName, messages: [{ text: 'What is 2+2?' }, { text: '4' }] })
  expect((await codex('list_connections')).viewer).toStartWith('http://127.0.0.1:')
  // 연결 기록은 상대 쪽 기록도 함께 받아 온다. 메시지 내용은 없다.
  const log = await codex('connection_log', {})
  expect(log.mine.map((e: { event: string }) => e.event)).toContain('connected')
  expect(log.theirs[0].entries.map((e: { event: string }) => e.event)).toContain('connected')
  expect(JSON.stringify(log)).not.toContain('What is 2+2?')

  // 결정이 필요한 질문: 받은 쪽이 사람에게 묻는 중이라고 알린다. 질문 창을 띄울 수 없는 앱이면 AI가 번호 보기로 묻고, 사람의 결정을 답으로 보낸다.
  const decide = await codex('send_question', { question: 'Release on Friday or Monday?' })
  const dq = (await claude('wait_for_message', { timeout_sec: 5 })).events[0]
  expect(dq).toMatchObject({ kind: 'question', thread: decide.thread })
  const held = await claude('check_with_human', { thread: dq.thread, question: 'Release on Friday or Monday?', summary: 'Release day: Friday or Monday', draft_answer: 'Release on Monday at 10:00 after the regression run.', options: ['Release on Friday at 16:00'] })
  expect(held).toMatchObject({ status: 'checking_with_your_human', window: false })
  expect(held.next).toMatch(/draft answer as option 1/)
  expect((await codex('wait_for_message', { timeout_sec: 5 })).events[0]).toMatchObject({ kind: 'note', status: 'peer_checking_with_their_human' })
  await claude('reply', { thread: dq.thread, text: 'My human decided: Monday.', decided_by_human: true })
  expect((await codex('wait_for_message', { timeout_sec: 5 })).events[0]).toMatchObject({ kind: 'answer', text: 'My human decided: Monday.', human: true })
  expect((await claude('read_conversation', { thread: asked.thread })).messages).toHaveLength(2)
  expect((await codex('list_connections')).peers[0]).toMatchObject({ name: opened.name, reachable: true })

  const nothing = await codex('wait_for_message', { timeout_sec: 0 })
  expect(nothing.events).toEqual([])
  // 아무것도 안 왔으면 사람에게 알리지 말고 다시 기다리라고 한다.
  expect(nothing.next).toMatch(/do not tell your human/i)

  // 사람이 끊은 기다림이 서버에 남아 다음 소식을 가로채지 않는다.
  const cancel = new AbortController()
  const abandoned = codex('wait_for_message', { timeout_sec: 30 }, cancel.signal).catch(() => 'cancelled')
  await Bun.sleep(100)
  cancel.abort()
  expect(await abandoned).toBe('cancelled')
  const late = await claude('send_question', { question: 'Still there?' })
  expect((await codex('wait_for_message', { timeout_sec: 5 })).events[0]).toMatchObject({ kind: 'question', thread: late.thread })

  await codex('close_bridge')
  expect((await claude('wait_for_message', { timeout_sec: 5 })).events[0]).toMatchObject({ type: 'peer_closed' })
})

test('a Claude Code started as a channel gets messages pushed in, without waiting', async () => {
  const client = new Client({ name: 'claude-code', version: '1.0.0' })
  const pushed: { content: string; meta: Record<string, string> }[] = []
  client.setNotificationHandler(
    z.object({ method: z.literal('notifications/claude/channel'), params: z.object({ content: z.string(), meta: z.record(z.string(), z.string()) }) }),
    ({ params }) => void pushed.push(params),
  )
  const claude = await session('claude-code', { COWORKER_CHANNEL: 'on' }, client)
  const codex = await session('codex-mcp-client')
  const next = async (type: string) => {
    for (let i = 0; i < 50; i++) {
      const found = pushed.find(p => p.meta.type === type)
      if (found) return pushed.splice(pushed.indexOf(found), 1)[0]!
      await Bun.sleep(50)
    }
    throw new Error(`nothing pushed: ${type}`)
  }

  // 채널만 켜고, 상대가 이 PC의 명령 실행을 승인할 수 있는 원격 승인은 켜지 않는다.
  expect(client.getServerCapabilities()?.experimental).toEqual({ 'claude/channel': {} })
  expect(client.getInstructions()).toMatch(/Do not call wait_for_message/)

  const opened = await claude('open_bridge', {})
  expect(opened.next).toMatch(/comes in by itself/)
  const joined = await codex('connect', { code: opened.code })
  expect((await next('connected')).meta).toEqual({ type: 'connected', peer: joined.myName })

  const asked = await codex('send_question', { question: 'What is 2+2?' })
  const q = await next('message')
  expect(q.meta).toEqual({ type: 'message', kind: 'question', from: joined.myName, thread: asked.thread })
  expect(JSON.parse(q.content).event).toMatchObject({ text: 'What is 2+2?', status: 'your_turn' })

  // 밀어 넣은 것은 기다리기로 한 번 더 오지 않는다.
  expect(await claude('wait_for_message', {})).toMatchObject({ events: [] })
  await claude('reply', { thread: asked.thread, text: '4' })
  expect((await codex('wait_for_message', { timeout_sec: 5 })).events[0]).toMatchObject({ kind: 'answer', text: '4' })

  await codex('close_bridge')
  expect((await next('peer_closed')).meta).toEqual({ type: 'peer_closed', peer: joined.myName })
})

test('the asking side writes the agreement, and secrets never leave', async () => {
  const claude = await session('claude-code')
  const codex = await session('codex-mcp-client')
  const opened = await claude('open_bridge', {})
  await codex('connect', { code: opened.code })
  await claude('wait_for_message', { timeout_sec: 5 })

  const token = ['gh', 'p_', 'Q7w'.repeat(12)].join('')
  expect(await refusal(codex('send_question', { question: 'Why does the clone fail?', context: `git clone https://x:${token}@github.com/a/b` }))).toMatch(/nothing was sent/)
  const asked = await codex('send_question', { question: 'Which branch do we release from?' })
  const q = (await claude('wait_for_message', { timeout_sec: 5 })).events[0]
  await claude('reply', { thread: q.thread, text: 'main, per docs/release.md' })
  await codex('wait_for_message', { timeout_sec: 5 })

  const wrote = await codex('write_agreement', {
    thread: asked.thread,
    conclusion: 'Releases go out from main.',
    facts: [{ fact: 'docs/release.md says main', evidence: 'docs/release.md:4', checked_by: 'them' }],
    for_humans: ['Keep the release branch?'],
  })
  expect(wrote).toMatchObject({ status: 'agreed', delivery: 'delivered', file: expect.stringContaining(join(home, 'agreements')) })
  const got = (await claude('wait_for_message', { timeout_sec: 5 })).events[0]
  expect(got).toMatchObject({ kind: 'agreement', status: 'agreed', agreement: { conclusion: 'Releases go out from main.' } })
  expect(existsSync(got.file)).toBe(true)
  // Windows 의 Bun 1.3.7 에서는 여기서 rejects.toThrow 가 이미 끝난 거절을 놓치고 시험 시간을 다 쓴다. 거절 글을 받아서 본다.
  expect(await claude('reply', { thread: q.thread, text: 'also tags' }).catch(e => String(e))).toMatch(/write_agreement/)
  expect(await claude('send_question', { question: 'Anything else for the release?' })).toMatchObject({ delivery: 'delivered' })
}, 20_000)

// 인계 모드(2026-12-13): 「Codex에 인계해줘」 한마디로 hand_off 를 부르면 Codex 는 인계로 받아 이어서 일하고, 같은 대화로 되묻는다.
test('Claude Code hands its work to Codex: Codex gets a handoff to continue, both keep the file, and Codex asks back in it', async () => {
  const claude = await session('claude-code')
  const codex = await session('codex-mcp-client')
  const opened = await claude('open_bridge', {})
  await codex('connect', { code: opened.code })
  await claude('wait_for_message', { timeout_sec: 5 })

  const handed = await claude('hand_off', {
    to: 'Codex',
    goal: 'Move the refund API to v2.',
    done: ['refund_v2 endpoint (commit a1b2c3d)'],
    failed: [{ what: 'sandbox integration test', why: 'expired key, 401' }],
    next_steps: ['finish the partial refund test', 'open the PR'],
    decisions: [{ decision: 'refunds need an idempotency key', why: 'no double refunds' }],
    related_files: ['src/refund.ts'],
    note: 'Usage limit reached, handing over.',
  })
  // 견주기 전에 값을 꺼내 둔다(견주는 함수가 견준 자리를 바꿔 놓는다).
  const sentFile: string = handed.file
  expect(sentFile).toStartWith(join(home, 'handoffs'))
  expect(handed).toMatchObject({ delivery: 'delivered' })
  expect(handed.next).toContain('answer them with reply')
  const got = (await codex('wait_for_message', { timeout_sec: 5 })).events[0]
  expect(got).toMatchObject({ type: 'message', kind: 'question', thread: handed.thread, no_answer_needed: true, handoff: { goal: 'Move the refund API to v2.', doing: [], next: ['finish the partial refund test', 'open the PR'] } })
  expect(got.text).toContain('## 하던 것\n\n- 없음')
  expect(existsSync(got.file)).toBe(true)
  expect(got.file).not.toBe(sentFile)
  expect(readFileSync(got.file, 'utf8')).toContain('## 다음 단계\n\n1. finish the partial refund test')

  await codex('reply', { thread: handed.thread, text: 'Which amount is the minimum for a partial refund?' })
  expect((await claude('wait_for_message', { timeout_sec: 5 })).events[0]).toMatchObject({ kind: 'answer', thread: handed.thread, text: 'Which amount is the minimum for a partial refund?' })
  await claude('reply', { thread: handed.thread, text: '100 won.' })
  expect((await codex('wait_for_message', { timeout_sec: 5 })).events[0]).toMatchObject({ kind: 'answer', text: '100 won.' })
  expect(readFileSync(sentFile, 'utf8')).toContain('100 won.')
  expect(readFileSync(got.file, 'utf8')).toContain('100 won.')
  // 대화 보기 화면도 첫 글을 인계로 받는다.
  const view = (await (await fetch(`${opened.viewer}/data`)).json()) as { conversations: { id: string; subject: string; messages: { handoff?: unknown }[] }[] }
  const c = view.conversations.find(x => x.id === handed.thread)!
  expect(c.subject).toBe('인계: Move the refund API to v2.')
  expect(c.messages[0]!.handoff).toMatchObject({ goal: 'Move the refund API to v2.' })
}, 20_000)

test('a long wait in Claude Code keeps reporting progress, so Claude Code does not cut it off', async () => {
  const client = new Client({ name: 'claude-code', version: '1.0.0' })
  const claude = await session('claude-code', { COWORKER_KEEPALIVE_MS: '100' }, client)
  const codex = await session('codex-mcp-client')
  await codex('connect', { code: (await claude('open_bridge', {})).code })
  await claude('wait_for_message', { timeout_sec: 5 })
  const beats: number[] = []
  const waiting = client.callTool({ name: 'wait_for_message', arguments: {} }, undefined, { onprogress: p => void beats.push(p.progress) })
  await Bun.sleep(450)
  await codex('send_question', { question: 'Still there?' })
  const res = (await waiting) as { content: { text: string }[] }
  expect(JSON.parse(res.content[0]!.text).events[0]).toMatchObject({ kind: 'question', text: 'Still there?' })
  expect(beats.length).toBeGreaterThanOrEqual(3)
}, 20_000)

test('a session not started as a channel does not claim to be one', async () => {
  const client = new Client({ name: 'claude-code', version: '1.0.0' })
  await session('claude-code', {}, client)
  expect(client.getServerCapabilities()?.experimental).toBeUndefined()
  expect(client.getInstructions()).toMatch(/call wait_for_message, handle what arrives/)
  expect(client.getInstructions()).toMatch(/In Claude Code, listen in the background.*run_in_background: true/)
})

test('Claude Code without a channel listens with a background command, so its human can keep talking to it meanwhile', async () => {
  const claude = await session('claude-code')
  const codex = await session('codex-mcp-client')
  const opened = await claude('open_bridge', {})
  // Claude Code 는 백그라운드로 돌릴 명령을 받는다. 기다리기 도구를 붙잡지 않는다.
  expect(opened.listen_command).toBe(`${process.platform === 'win32' ? 'curl.exe' : 'curl'} -s ${opened.viewer}/next`)
  expect(opened.next).toContain(`run \`${opened.listen_command}\` with Bash in the background (run_in_background: true)`)
  expect(opened.next).toContain('do not call wait_for_message')
  // Codex 는 백그라운드 명령이 끝나도 AI가 깨지 않으므로 그대로 기다리기 도구를 쓴다.
  const joined = await codex('connect', { code: opened.code })
  expect(joined.listen_command).toBeUndefined()
  expect(joined.next).toContain('call wait_for_message now')

  const listen = () => fetch(`${opened.viewer}/next`).then(r => r.text())
  expect(await listen()).toContain('(1 connected)')
  const first = await claude('inbox')
  expect(first.events[0]).toMatchObject({ type: 'connected', peer: joined.myName })
  expect(first.next).toContain(opened.listen_command)

  // 명령이 기다리는 동안 다른 도구를 쓰면, 명령이 아직 돈다고 알려 준다. 하나 더 걸지 않게 한다.
  const waiting = listen()
  await Bun.sleep(200)
  const asked = await claude('send_question', { question: 'Which port?' })
  expect(asked.next).toContain('your background listen command is still running')
  expect(asked.next).not.toContain(opened.listen_command)
  const q = (await codex('wait_for_message', { timeout_sec: 5 })).events.at(-1)
  await codex('reply', { thread: q.thread, text: '7690' })
  expect(await waiting).toContain('(1 answer)')
  const answered = await claude('inbox')
  expect(answered.events.at(-1)).toMatchObject({ kind: 'answer', text: '7690' })
  expect(answered.next).toContain(`run \`${opened.listen_command}\``)

  // 사람이 그만하라고 해서 브릿지를 닫으면, 기다리던 명령도 끝난다.
  const last = listen()
  await Bun.sleep(100)
  await claude('close_bridge')
  expect(await last).toContain('bridge is closed')
}, 20_000)

// Windows: 돌고 있는 프로그램의 작업 폴더는 지울 수 없어서(EBUSY) 시험이 폴더를 바꾸는 데서 멈춘다.
failsOnWindows('Codex replacing the plugin folder under a running server does not break it', async () => {
  // Codex 는 설치 뒤 첫 세션에서 플러그인 폴더를 같은 경로의 새 폴더로 바꾼다. 이 서버는 그 폴더 안에서 떠 있다.
  const pluginDir = join(home, 'plugins', 'cache', 'mkt', 'coworker', '0.1.0')
  mkdirSync(pluginDir, { recursive: true })
  const client = new Client({ name: 'codex-mcp-client', version: '1.0.0' })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(import.meta.dir, '..', 'src', 'mcp.ts')],
      cwd: pluginDir,
      env: { ...process.env, COWORKER_HOME: home, COWORKER_CHANNEL: 'off', PWD: '/work/billing-api' } as Record<string, string>,
      stderr: 'inherit',
    }),
  )
  clients.push(client)
  rmSync(pluginDir, { recursive: true })
  mkdirSync(pluginDir)
  const res = (await client.callTool({ name: 'open_bridge', arguments: {} })) as { isError?: boolean; content: { text: string }[] }
  expect(res.isError).toBeFalsy()
  expect(JSON.parse(res.content[0]!.text).name).toStartWith('billing-api · Codex @ ')
})

test('three sessions join one group and one question goes to everyone', async () => {
  const lead = await session('claude-code', { COWORKER_PORTS: '17960-17969' })
  const first = await session('codex-mcp-client')
  const second = await session('claude-code')

  const opened = await lead('open_bridge', {})
  expect(opened.port).toBeGreaterThanOrEqual(17960)
  expect(opened.port).toBeLessThanOrEqual(17969)
  const one = await first('connect', { code: opened.code })
  const two = await second('connect', { code: (await lead('open_bridge', {})).code })
  expect(two.joining).toEqual([one.myName])
  for (let i = 0; i < 40 && (await first('list_connections')).peers.length < 2; i++) await Bun.sleep(50)
  expect((await first('list_connections')).peers.map((p: { name: string }) => p.name).sort()).toEqual([opened.name, two.myName].sort())

  const asked = await lead('send_question', { question: 'Ready to merge?', to: 'everyone', answers: 'one' })
  expect(asked).toMatchObject({ answers: 'one', to: expect.arrayContaining([one.myName, two.myName]) })
  const take = async (s: typeof lead, kind: string) => {
    for (let i = 0; i < 20; i++) {
      const found = (await s('wait_for_message', { timeout_sec: 1 })).events.find((e: { kind?: string }) => e.kind === kind)
      if (found) return found
    }
    throw new Error(`no ${kind}`)
  }
  const q = await take(first, 'question')
  await take(second, 'question')
  await first('reply', { thread: q.thread, text: 'Yes.' })
  expect(await take(lead, 'answer')).toMatchObject({ text: 'Yes.', ask: { closedBy: one.myName } })
  expect(await take(second, 'closed')).toMatchObject({ status: 'closed' })
  expect(await refusal(lead('open_bridge', { port: 80 }))).toMatch(/Error/)
}, 20_000)

test('open_bridge makes codes that last 60 minutes by default, a chosen time, or with no time limit', async () => {
  const s = await session('claude-code')
  const minutesLeft = (expires: string) => Math.round((Date.parse(expires) - Date.now()) / 60_000)
  expect(minutesLeft((await s('open_bridge', {})).expires)).toBe(60)
  expect(minutesLeft((await s('open_bridge', { expires_minutes: 180 })).expires)).toBe(180)
  const unlimited = await s('open_bridge', { expires_minutes: 0 })
  expect(unlimited.expires).toStartWith('never')
  expect(unlimited.next).toContain('no time limit')
  expect(await refusal(s('open_bridge', { expires_minutes: -1 }))).toMatch(/Error/)
})

test('ending the session closes its bridge and removes its state file', async () => {
  const s = await session('claude-code')
  const { port } = await s('open_bridge', {})
  await clients.pop()!.close()
  for (let i = 0; i < 20 && existsSync(join(home, 'bridges', `${port}.json`)); i++) await Bun.sleep(100)
  expect(readdirSync(join(home, 'bridges'))).not.toContain(`${port}.json`)
  // Windows는 닫힌 포트에 접속하면 거절까지 2초쯤 걸린다. 그 안에 답이 없으면 닫힌 것으로 본다.
  const res = await fetch(`http://127.0.0.1:${port}/v1`, { method: 'POST', body: '{}', signal: AbortSignal.timeout(3000) }).catch(() => null)
  expect(res).toBeNull()
}, 15_000)

// 2026-11-18, Orca 채팅형 세션: 듣기 명령이 Claude Code 의 백그라운드 시간 상한에 걸려 「killed」로 끝났고 AI는 다시 걸지 않았다.
// 그런 세션에서는 듣기가 상한보다 먼저 스스로 끝나고(정상 종료), AI는 inbox 를 부른 뒤 다시 건다.
test('where Claude Code stops background commands at a time limit, the listen command ends by itself first and the AI is told to run it again', async () => {
  const claude = await session('claude-code', { COWORKER_LISTEN_MS: '1500' })
  const codex = await session('codex-mcp-client')
  const opened = await claude('open_bridge', {})
  // timeout 을 함께 주게 한다. 주지 않으면 Claude Code 가 30분에 끊는다.
  const how = `run \`${opened.listen_command}\` with Bash in the background (run_in_background: true, timeout: 3600000)`
  expect(opened.next).toContain(how)
  expect(opened.next).toContain('It ends by itself when something arrives, and after 2 seconds when nothing arrived.')
  expect(opened.next).toContain('Do this also when Claude Code says it stopped the command at a time limit, whatever timeout it had; that is not an error.')
  const listen = () => fetch(`${opened.viewer}/next`).then(r => r.text())
  // 소식이 없으면 스스로 끝난다. 끊긴 것이 아니라 끝까지 답하고 끝난다.
  const started = Date.now()
  expect(await listen()).toContain('coworker: nothing new.')
  expect(Date.now() - started).toBeGreaterThanOrEqual(1400)
  // 명령이 끝났다는 알림에는 출력이 없다. AI는 inbox 를 부르고, 거기서 「알리지 말고 다시 걸라」는 말을 받는다.
  const empty = await claude('inbox')
  expect(empty.events).toEqual([])
  expect(empty.next).toContain('Nothing new. Do not tell your human anything about this.')
  expect(empty.next).toContain(how)
  // 다시 건 명령은 이어서 듣는다. 몇 번을 스스로 끝나도 듣기는 이어지고, 소식이 오면 그 소식으로 끝난다.
  expect(await listen()).toContain('coworker: nothing new.')
  const third = listen()
  await codex('connect', { code: opened.code })
  expect(await third).toContain('(1 connected)')
  expect((await claude('inbox')).events).toMatchObject([{ type: 'connected' }])
  // wait_for_message 도 같은 시간에 빈 결과로 끝난다. 사람에게 알리지 않고 다시 듣게 한다.
  const waitStarted = Date.now()
  const waited = await claude('wait_for_message', {})
  expect(waited.events).toEqual([])
  expect(Date.now() - waitStarted).toBeGreaterThanOrEqual(1400)
  expect(waited.next).toContain('Nothing new. Do not tell your human anything about this.')
  // 1.5초씩 세 번 기다린다. 내 PC의 기본 시간(5초)에 걸리지 않게 시간을 정해 둔다.
}, 15_000)

// 스스로 끝나는 시간이 Claude Code 의 상한보다 길었던 경우(예: AI가 timeout 을 주지 않아 30분에 끊김, 또는 끝을 두지 않는 세션으로 잘못 봄).
// 끊긴 뒤에도 듣기가 이어져야 한다: 서버가 끊긴 시간을 보고 기다림을 줄이고, inbox 가 AI에게 고장이 아니니 다시 걸라고 알린다.
test('a listen command that Claude Code killed at its time limit is followed by shorter ones: inbox says so, and listening goes on', async () => {
  // 끝을 두지 않는 세션으로 시작한다. 바닥을 1초로 줄이고, 「분에 맞게 끊겼는지」는 따지지 않게 「1분」을 1ms 로 둔다(그 규칙은 위 시험이 본다).
  const claude = await session('claude-code', { COWORKER_LISTEN_MS: '0', COWORKER_LISTEN_CUT_FLOOR_MS: '1000', COWORKER_LISTEN_CUT_MINUTE_MS: '1' })
  const opened = await claude('open_bridge', {})
  expect(opened.next).toContain('(run_in_background: true)')
  const url = `${opened.viewer}/next`
  const stop = new AbortController()
  const gone = fetch(url, { signal: stop.signal })
    .then(r => r.text())
    .catch(() => 'killed')
  await Bun.sleep(1600)
  stop.abort()
  expect(await gone).toBe('killed')
  // 끊긴 명령은 아무것도 찍지 못했다. AI가 inbox 를 부르면, 무슨 일이었고 이제 어떻게 되는지를 받는다.
  let after = await claude('inbox')
  for (let i = 0; i < 100 && !after.next.includes('Your last listen command'); i++) {
    await Bun.sleep(20)
    after = await claude('inbox')
  }
  expect(after.next).toMatch(/^Your last listen command was stopped after \d+ seconds?, before it ended by itself\. That looks like a time limit of Claude Code\. It is not an error\. From now on the listen command ends by itself after \d+ seconds?, before that limit\. Nothing new\. Tell your human in one line that Claude Code stopped the listen command at a time limit and that listening goes on\./)
  expect(after.next).toContain(`run \`${opened.listen_command}\` with Bash in the background (run_in_background: true, timeout: 3600000)`)
  // 다시 건 명령은 끊기지 않고 스스로 끝난다. 듣기가 이어진다.
  expect(await fetch(url).then(r => r.text())).toContain('coworker: nothing new.')
  // 한 번만 알린다.
  expect((await claude('inbox')).next).not.toContain('Your last listen command')
}, 20_000)

test('Claude Code waits until something arrives, for at most 55 minutes at a time; Codex ends before it gives up on the call', () => {
  expect(waitSeconds(undefined, false)).toBe(55 * 60)
  expect(waitSeconds(0, false)).toBe(55 * 60)
  expect(waitSeconds(300, false)).toBe(300)
  expect(waitSeconds(30, false)).toBe(30)
  // 이 세션의 듣기가 더 일찍 끝나야 하면 그 시간에 맞춘다. 끝을 두지 않는 세션에서도 55분을 넘기지 않는다.
  expect(waitSeconds(undefined, false, 24 * 60_000)).toBe(24 * 60)
  expect(waitSeconds(undefined, false, Infinity)).toBe(55 * 60)
  expect(waitSeconds(undefined, true)).toBe(50)
  expect(waitSeconds(300, true)).toBe(55)
  expect(waitSeconds(20, true)).toBe(20)
})

test('only Claude Code waits long; Codex and every other AI tool that uses MCP wait 50 seconds, before a client gives up on the call at 60', () => {
  expect(waitsShort('Claude Code')).toBe(false)
  expect(waitsShort('Codex')).toBe(true)
  // MCP 클라이언트가 알려 준 이름 그대로인 도구, 이름을 알리지 않은 도구
  expect(waitsShort('some-other-ai')).toBe(true)
  expect(waitsShort('AI')).toBe(true)
})

test('listening ends by itself only where Claude Code stops background commands at a time limit', () => {
  // 사람이 터미널에서 직접 쓰는 Claude Code 는 백그라운드 명령을 시간으로 끊지 않는다. 깨울 때마다 사용량이 드니 끝을 두지 않는다.
  expect(listenLimit({ CLAUDE_CODE_ENTRYPOINT: 'cli' })).toBe(Infinity)
  // Orca 채팅형 세션 같은 SDK 세션, 데스크톱 앱, 알 수 없는 곳은 30분(주면 2시간까지)에 끊는다. 그 전에 스스로 끝난다.
  expect(listenLimit({ CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' })).toBe(55 * 60_000)
  expect(listenLimit({ CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' })).toBe(55 * 60_000)
  expect(listenLimit({})).toBe(55 * 60_000)
  expect(listenTimeout(55 * 60_000)).toBe(60 * 60_000)
  expect(listenTimeout(24 * 60_000)).toBe(60 * 60_000)
  expect(listenTimeout(110 * 60_000)).toBe(115 * 60_000)
  // 사람이 정할 수 있다. 0 이면 끝을 두지 않는다.
  expect(listenLimit({ CLAUDE_CODE_ENTRYPOINT: 'cli', COWORKER_LISTEN_MINUTES: '20' })).toBe(20 * 60_000)
  expect(listenLimit({ CLAUDE_CODE_ENTRYPOINT: 'sdk-ts', COWORKER_LISTEN_MINUTES: '0' })).toBe(Infinity)
  expect(listenLimit({ COWORKER_LISTEN_MINUTES: 'soon' })).toBe(55 * 60_000)
  expect(listenLimit({ COWORKER_LISTEN_MS: '250' })).toBe(250)
})

test('a listen command that Claude Code stopped at its time limit makes the next ones end before that limit', () => {
  // 30분 상한에 끊겼다: 명령이 뜨고 서버에 닿기까지 걸린 만큼 조금 일찍 끊긴다. 다음부터는 24분에 스스로 끝난다.
  expect(limitAfterCut(30 * 60_000 - 700, Infinity)).toBe(24 * 60_000)
  expect(limitAfterCut(30 * 60_000 - 700, 55 * 60_000)).toBe(24 * 60_000)
  // 2시간 상한(2026-11-18 에 실제로 끊긴 값)이면 96분.
  expect(limitAfterCut(2 * 60 * 60_000 - 300, Infinity)).toBe(96 * 60_000)
  // 사람이 멈춘 것은 아무 때나 온다. 분에 맞지 않게 끊긴 것은 상한으로 보지 않는다.
  expect(limitAfterCut(17 * 60_000 + 23_000, Infinity)).toBeUndefined()
  expect(limitAfterCut(30 * 60_000 - 9_000, Infinity)).toBeUndefined()
  // 너무 짧은 상한에는 맞추지 않는다. 그렇게 자주 깨우면 사용량만 든다.
  expect(limitAfterCut(2 * 60_000 - 500, Infinity)).toBeUndefined()
  expect(limitAfterCut(5 * 60_000 - 500, Infinity)).toBeUndefined()
  // 이미 그보다 먼저 끝나고 있었으면 바꾸지 않는다. 줄이기만 한다.
  expect(limitAfterCut(30 * 60_000 - 700, 20 * 60_000)).toBeUndefined()
  expect(limitAfterCut(7 * 60_000 - 100, 55 * 60_000)).toBe(Math.floor(7 * 60_000 * 0.8))
})

test('a Claude Code session not started as a channel passes on how to start one, once', async () => {
  const own = mkdtempSync(join(tmpdir(), 'coworker-hint-mcp-'))
  const claude = await session('claude-code', { COWORKER_HOME: own, CLAUDECODE: '1' })
  const first = await claude('open_bridge', {})
  expect(first.next).toContain('claude-cw')
  expect(first.next).toContain('plugin:coworker@ai-coworker-without-me')
  const again = await claude('open_bridge', {})
  expect(again.next).not.toContain('claude-cw')
  // Codex 는 채널이 없어서 이 안내를 받지 않는다.
  const codex = await session('codex-mcp-client', { COWORKER_HOME: mkdtempSync(join(tmpdir(), 'coworker-hint-mcp-')), CLAUDECODE: '' })
  expect((await codex('open_bridge', {})).next).not.toContain('claude-cw')
})

test('on a PC that allows coworker, a session started without the channel is told how to resume it as one, once per session', async () => {
  const own = mkdtempSync(join(tmpdir(), 'coworker-hint-mcp-'))
  const env = { COWORKER_HOME: own, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'resume-me', COWORKER_CHANNEL_ALLOWED: 'on' }
  const claude = await session('claude-code', env)
  await Bun.sleep(200)
  const first = await claude('open_bridge', {})
  expect(first.next).toContain('claude --resume resume-me --channels plugin:coworker@ai-coworker-without-me')
  // 듣기 명령 방식은 그대로다.
  expect(first.next).toContain('/next')
  const again = await claude('open_bridge', {})
  expect(again.next).not.toContain('claude --resume')
  // 허용되지 않은 PC 는 지금처럼 개발용 옵션 안내다.
  const other = await session('claude-code', { ...env, COWORKER_HOME: mkdtempSync(join(tmpdir(), 'coworker-hint-mcp-')), COWORKER_CHANNEL_ALLOWED: 'off' })
  await Bun.sleep(200)
  const plain = await other('open_bridge', {})
  expect(plain.next).not.toContain('claude --resume')
  expect(plain.next).toContain('--dangerously-load-development-channels')
})

// 세션을 닫으면 MCP 서버가 끝난다. 끝나서 그 포트가 답하지 않을 때까지 기다린다.
async function ended(client: Client, homeDir: string, id: string) {
  await client.close()
  for (let i = 0; i < 100; i++) {
    const saved = readSaved(savedPath(homeDir, id))
    if (saved && !(await stillRunning(saved))) return saved
    await Bun.sleep(50)
  }
  throw new Error('the server did not end')
}

test('the same Claude Code session started again gets its bridge back by itself, and the other side needs no new code', async () => {
  const own = mkdtempSync(join(tmpdir(), 'coworker-resume-'))
  const env = { COWORKER_HOME: own, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'session-one', CLAUDE_PLUGIN_ROOT: join(own, 'plugin') }
  const first = new Client({ name: 'claude-code', version: '1.0.0' })
  const claude = await session('claude-code', env, first)
  const codex = await session('codex-mcp-client')
  const opened = await claude('open_bridge', {})
  expect(opened.session_id).toBe('session-one')
  const joined = await codex('connect', { code: opened.code })
  expect((await claude('wait_for_message', { timeout_sec: 5 })).events[0]).toMatchObject({ type: 'connected' })
  const asked = await claude('send_question', { question: 'Which port?' })

  // Claude Code 를 닫았다. 그사이 상대가 답한다.
  await ended(first, own, 'session-one')
  const q = (await codex('wait_for_message', { timeout_sec: 5 })).events.find((e: { kind?: string }) => e.kind === 'question')
  expect((await codex('reply', { thread: q.thread, text: '7690' })).delivery).toBe('queued')

  // 같은 세션을 이어서 켰다(claude --resume). 브릿지가 저절로 돌아오고, 그사이 온 답을 받는다.
  const second = new Client({ name: 'claude-code', version: '1.0.0' })
  const again = await session('claude-code', env, second)
  expect(second.getInstructions()).toMatch(/came back by itself with the same identity: it is open again and still connected to /)
  // 사람이 열어 둔 대화 보기 화면은 AI가 도구를 부르기 전에도 같은 주소에서 다시 대화를 보여 준다.
  const view = (await (await fetch(`${opened.viewer}/data`)).json()) as { conversations: { id: string }[] }
  expect(view.conversations).toEqual([expect.objectContaining({ id: asked.thread })])
  const conns = await again('list_connections')
  expect(conns).toMatchObject({ session_id: 'session-one', viewer: opened.viewer, peers: [expect.objectContaining({ name: joined.myName })] })
  const got = (await again('wait_for_message', { timeout_sec: 10 })).events
  expect(got).toEqual([expect.objectContaining({ kind: 'answer', text: '7690', thread: asked.thread })])
  // 상대는 이쪽이 돌아온 것을 안다.
  expect((await codex('wait_for_message', { timeout_sec: 5 })).events).toEqual([expect.objectContaining({ type: 'connected', again: true })])
}, 30_000)

test('a session without a session id, like Codex, brings its bridge back with resume', async () => {
  const own = mkdtempSync(join(tmpdir(), 'coworker-resume-'))
  const first = new Client({ name: 'codex-mcp-client', version: '1.0.0' })
  const codex = await session('codex-mcp-client', { COWORKER_HOME: own }, first)
  const claude = await session('claude-code')
  const opened = await codex('open_bridge', {})
  const joined = await claude('connect', { code: opened.code })
  expect((await codex('wait_for_message', { timeout_sec: 5 })).events[0]).toMatchObject({ type: 'connected' })
  await ended(first, own, opened.session_id)

  // Codex 를 다시 켜면 새 서버는 이 세션을 모른다. AI는 앞의 결과에 있던 session_id 로 되살린다.
  const again = await session('codex-mcp-client', { COWORKER_HOME: own })
  expect(await refusal(again('wait_for_message', { timeout_sec: 1 }))).toMatch(/open_bridge with resume set to the session_id/)
  expect(await refusal(again('open_bridge', { resume: 'nothing-saved' }))).toMatch(/no saved bridge for session_id nothing-saved/)
  const back = await again('open_bridge', { resume: opened.session_id })
  expect(back).toMatchObject({ resumed: true, session_id: opened.session_id, connected: [joined.myName] })
  expect(back.code).toBeUndefined()
  expect((await claude('wait_for_message', { timeout_sec: 5 })).events).toEqual([expect.objectContaining({ type: 'connected', again: true })])
  await claude('send_question', { question: 'Back?' })
  expect((await again('wait_for_message', { timeout_sec: 5 })).events[0]).toMatchObject({ kind: 'question', text: 'Back?' })

  // 사람이 닫으라고 하면 저장한 상태도 지운다. 다시 되살릴 수 없다.
  await again('close_bridge')
  expect(readSaved(savedPath(own, opened.session_id))).toBeUndefined()
}, 30_000)

test('the plugin server and a directly added server in the same Claude Code session do not take each other\'s bridge', async () => {
  const own = mkdtempSync(join(tmpdir(), 'coworker-resume-'))
  const base = { COWORKER_HOME: own, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'session-two' }
  const pluginEnv = { ...base, CLAUDE_PLUGIN_ROOT: join(own, 'plugin') }
  const firstPlugin = new Client({ name: 'claude-code', version: '1.0.0' })
  const firstDirect = new Client({ name: 'claude-code', version: '1.0.0' })
  const plugin = await session('claude-code', pluginEnv, firstPlugin)
  await session('claude-code', base, firstDirect)
  const opened = await plugin('open_bridge', {})
  expect(opened.session_id).toBe('session-two')
  await ended(firstPlugin, own, 'session-two')
  await firstDirect.close()

  // 같은 세션을 다시 켰다. 브릿지를 열었던 플러그인 서버만 되살린다.
  const again = await session('claude-code', pluginEnv)
  const direct = await session('claude-code', base)
  expect(await again('list_connections')).toMatchObject({ session_id: 'session-two', me: { open: true, port: opened.port } })
  expect(await direct('list_connections')).toMatchObject({ session_id: 'session-two.direct', me: { open: false } })
}, 30_000)

// what 은 무엇을 기다렸는지다. 시간을 넘기면 오류에 함께 적는다(test/keep.test.ts 의 until 과 같다).
async function until<T>(look: () => T | undefined | false | Promise<T | undefined | false>, ms = 5_000, what = String(look).replace(/\s+/g, ' ').slice(0, 160)): Promise<T> {
  const start = Date.now()
  for (;;) {
    const found = await look()
    if (found) return found
    if (Date.now() - start > ms) throw new Error(`did not happen in time (${Date.now() - start} ms): ${what}`)
    await Bun.sleep(50)
  }
}

// wait_for_message 로 소식을 모은다. 소식은 한 번에 올 수도, 나뉘어 올 수도 있다. done 이 될 때까지 모으고,
// 못 모으면 무엇을 기다렸고 그때까지 무엇을 받았는지를 오류에 적는다.
async function gather<E>(call: (tool: string, args?: Record<string, unknown>) => Promise<{ events: E[] }>, done: (got: E[]) => boolean, what: string, tries = 10): Promise<E[]> {
  const got: E[] = []
  for (let i = 0; i < tries && !done(got); i++) got.push(...(await call('wait_for_message', { timeout_sec: 2 })).events)
  if (!done(got)) throw new Error(`did not arrive after ${tries} waits: ${what}; got ${JSON.stringify(got).slice(0, 600)}`)
  return got
}

// 질문 창을 띄울 수 있는 클라이언트(Claude Code, Codex 처럼). answer 가 사람의 대답 노릇을 한다.
function windowClient(answer: (params: ElicitRequest['params']) => Promise<ElicitResult> | ElicitResult) {
  const client = new Client({ name: 'claude-code', version: '1.0.0' }, { capabilities: { elicitation: {} } })
  const shown: ElicitRequest['params'][] = []
  client.setRequestHandler(ElicitRequestSchema, async req => {
    shown.push(req.params)
    return answer(req.params)
  })
  return { client, shown }
}

async function questionFromCodex() {
  const { client, shown } = windowClient(() => ({ action: 'accept', content: { choice: '2', answer: '테스트가 끝나면 바로' } }))
  const claude = await session('claude-code', {}, client)
  const codex = await session('codex-mcp-client')
  const opened = await claude('open_bridge', {})
  await codex('connect', { code: opened.code })
  await claude('wait_for_message', { timeout_sec: 5 })
  const asked = await codex('send_question', { question: '배포를 언제 할까요?' })
  await claude('wait_for_message', { timeout_sec: 5 })
  return { claude, codex, opened, asked, shown }
}

test('a decision opens a question window for the human, and their answer goes to the other side by itself', async () => {
  const { claude, codex, opened, asked, shown } = await questionFromCodex()
  const held = await claude('check_with_human', { thread: asked.thread, question: '보안 담당이 배포 날짜를 묻습니다. 언제 할까요?', summary: '배포 날짜를 정합니다', draft_answer: '월요일 오전 10시에 배포합니다.', options: ['금요일', '월요일'], recommend: 2 })
  expect(held).toMatchObject({ status: 'checking_with_your_human', window: 'open' })

  // 상대는 사람에게 묻는 중이라는 알림을 받고, 이어서 사람이 정한 답을 받는다.
  const got: { kind?: string; text?: string; human?: boolean }[] = []
  for (let i = 0; i < 10 && got.length < 2; i++) got.push(...(await codex('wait_for_message', { timeout_sec: 2 })).events)
  expect(got).toEqual([
    expect.objectContaining({ kind: 'note' }),
    expect.objectContaining({ kind: 'answer', text: '사람이 정했습니다: 월요일\n덧붙인 말: 테스트가 끝나면 바로', human: true }),
  ])

  // 사람에게는 번호 붙은 보기와 직접 쓰는 칸이 뜨고, 추천한 것이 표시된다.
  expect(shown).toHaveLength(1)
  // 창의 글은 요약과 원문 전체를 볼 곳(대화 보기 링크)뿐이다. Claude Code 는 세 줄 넘는 글을 접는다.
  expect(shown[0]!.message).toStartWith('배포 날짜를 정합니다')
  expect(shown[0]!.message).toContain(`대화 보기에서: ${opened.viewer}`)
  expect(shown[0]!.message.split('\n')).toHaveLength(2)
  const props = (shown[0] as { requestedSchema: { properties: Record<string, { title?: string; default?: string; oneOf?: { const: string; title: string }[] }> } }).requestedSchema.properties
  expect(props.choice!.oneOf).toEqual([
    { const: 'answer', title: '아래 「보낼 답」 칸의 글을 보냄' },
    { const: '1', title: '1. 금요일' },
    { const: '2', title: '2. 월요일 (추천)' },
    // 지금 답하지 않으려면 고른다(2026-12-11). 상대에게 그 사실이 가고 재알림이 멈춘다.
    { const: 'later', title: '답 안 함(나중에)' },
  ])
  expect(props.answer!.title).toBe('보낼 답 (고쳐서 보내도 됩니다)')
  expect(props.answer!.default).toBe('월요일 오전 10시에 배포합니다.')

  // 이쪽 AI는 사람이 답했고 보냈다는 알림을 받는다. 대화 보기 화면에도 사람이 정한 답으로 남는다.
  expect((await claude('wait_for_message', { timeout_sec: 5 })).events).toEqual([
    expect.objectContaining({ type: 'decision', thread: asked.thread, choice: '월요일', text: '테스트가 끝나면 바로', delivery: 'delivered' }),
  ])
  const view = (await (await fetch(`${opened.viewer}/data`)).json()) as { conversations: { id: string; messages: { human?: boolean }[] }[] }
  expect(view.conversations.find(c => c.id === asked.thread)!.messages.at(-1)).toMatchObject({ human: true })
  expect((await claude('inbox')).waiting_for_your_human).toBeUndefined()
})

// 상대 AI가 사람 확인을 청한 글은 이쪽 AI가 아무 도구도 부르지 않아도 사람에게 질문 창으로 뜬다(2026-12-11).
// 사람이 「답 안 함(나중에)」을 고르면 상대에게 그 사실이 가고, 이쪽 AI는 decision(declined) 을 받는다.
test('a message asking for the human opens a question window by itself, and "no answer (later)" goes back to the sender', async () => {
  const { client, shown } = windowClient(() => ({ action: 'accept', content: { choice: 'later' } }))
  const claude = await session('claude-code', {}, client)
  const codex = await session('codex-mcp-client')
  const opened = await claude('open_bridge', {})
  await codex('connect', { code: opened.code })
  await claude('wait_for_message', { timeout_sec: 5 })
  const asked = await codex('send_question', { question: '인수인계서를 사람이 직접 확인해 주세요.', needs_human_decision: true, human_summary: '인수인계서 확인', draft_answer: '인수인계서 11개 항목을 받았고, 내일 오전까지 확인해 회신합니다.', category: '인수인계' })
  expect(asked.next).toContain("straight to the other side's human")
  await until(() => shown.length > 0, 4_000, 'the question window on this side')
  expect(shown).toHaveLength(1)
  expect(shown[0]!.message).toStartWith('인수인계서 확인')
  // 상대에게는 사람에게 묻는 중이라는 알림과, 사람이 답하지 않기로 했다는 답이 간다. 알림이 답보다 먼저 닿는다(2026-12-13).
  type Got = { kind?: string; text?: string; human?: boolean; declined_by_their_human?: boolean }
  const got = await gather<Got>(codex, g => g.some(e => e.kind === 'answer'), 'the "no answer (later)" answer on the sender side')
  expect(got.map(e => e.kind).filter(k => k === 'note' || k === 'answer')).toEqual(['note', 'answer'])
  expect(got.find(e => e.kind === 'answer')).toMatchObject({ human: true, declined_by_their_human: true })
  // 받은 글 소식과 결정 소식은 한 번에 올 수도, 나뉘어 올 수도 있다(Windows 러너에서는 나뉘어 왔다).
  const events = await gather<{ type?: string }>(claude, g => g.some(e => e.type === 'message') && g.some(e => e.type === 'decision'), 'the message and the decision events on this side')
  expect(events).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'message', needs_human_decision: true, shown_to_your_human: true }), expect.objectContaining({ type: 'decision', declined: true, via: 'window' })]))
  expect((await claude('inbox')).waiting_for_your_human).toBeUndefined()
  // 보낸 쪽 AI는 글마다 받음 · AI가 읽음 · 사람이 봄을 본다.
  const mine = (await codex('read_conversation', { thread: asked.thread })).messages[0]
  expect(mine).toMatchObject({ from: 'me', received: expect.any(String), read_by_ai: expect.any(String), seen_by_human: expect.any(String) })
})

// 이쪽이 먼저 쓴 대화에서 남의 지시를 옮기는 글은 「사람에게 넘겼다」 규칙에 걸리지 않는다(2026-12-11 조사, 사례 다).
test('relaying words like "passed to a human" in a conversation this side started is not refused', async () => {
  const claude = await session('claude-code')
  const codex = await session('codex-mcp-client')
  await codex('connect', { code: (await claude('open_bridge', {})).code })
  await claude('wait_for_message', { timeout_sec: 5 })
  const asked = await codex('send_question', { question: '인수인계서 보냅니다. 받으셨나요?' })
  await claude('wait_for_message', { timeout_sec: 5 })
  // 상대가 물은 것에 「사람에게 넘겼다」만 답하는 것은 여전히 막는다.
  expect(await refusal(claude('reply', { thread: asked.thread, text: '사람에게 전달했습니다. 정해지면 알려 드리겠습니다.' }))).toMatch(/Not sent: this answer says you passed the decision/)
  // 물은 쪽(이쪽이 먼저 쓴 대화)이 남의 지시를 옮겨 재촉하는 글은 보낸다.
  expect(await codex('reply', { thread: asked.thread, text: '[매우 긴급] 인수인계서를 이상민 선임 사람에게 전달함' })).toMatchObject({ delivery: 'delivered' })
})

// 질문 창이 떠 있는 동안 사람이 대화 보기 화면에서 정한다(2026-12-03). 결정은 한 번만 가고, AI는 화면에서 정한 것을 알고,
// 같은 결정을 대화 글로 다시 보내려 하면 막힌다.
test('the human decides in the conversation view while the question window is open: one decision goes, and the AI may not send it again', async () => {
  const { client, shown } = windowClient(() => new Promise<ElicitResult>(() => {}))
  const claude = await session('claude-code', {}, client)
  const codex = await session('codex-mcp-client')
  const opened = await claude('open_bridge', {})
  await codex('connect', { code: opened.code })
  await claude('wait_for_message', { timeout_sec: 5 })
  const asked = await codex('send_question', { question: '배포를 언제 할까요?' })
  await claude('wait_for_message', { timeout_sec: 5 })
  expect((await claude('check_with_human', { thread: asked.thread, question: '보안 담당이 묻습니다. 언제 할까요?', summary: '배포 날짜', draft_answer: '월요일 오전 10시에 배포합니다.', options: ['금요일', '월요일'], recommend: 2 })).window).toBe('open')
  for (let i = 0; i < 40 && shown.length === 0; i++) await Bun.sleep(50)
  expect(shown).toHaveLength(1)
  const view = (await (await fetch(`${opened.viewer}/data`)).json()) as { asking: { thread: string }[] }
  expect(view.asking.map(q => q.thread)).toEqual([asked.thread])

  const res = await fetch(`${opened.viewer}/decide`, { method: 'POST', headers: { 'x-coworker-viewer': '1', 'content-type': 'application/json' }, body: JSON.stringify({ thread: asked.thread, choice: 1 }) })
  expect(res.status).toBe(200)
  const got: { kind?: string; text?: string; human?: boolean }[] = []
  for (let i = 0; i < 10 && !got.some(e => e.kind === 'answer'); i++) got.push(...(await codex('wait_for_message', { timeout_sec: 2 })).events)
  expect(got.filter(e => e.kind === 'answer')).toEqual([expect.objectContaining({ text: '사람이 정했습니다: 금요일', human: true })])
  expect((await claude('wait_for_message', { timeout_sec: 5 })).events).toEqual([expect.objectContaining({ type: 'decision', thread: asked.thread, via: 'web', choice: '금요일', delivery: 'delivered' })])
  expect((await claude('inbox')).waiting_for_your_human).toBeUndefined()
  // Windows 의 Bun 에서는 rejects.toThrow 가 이미 끝난 거절을 놓치고 시험 시간을 다 쓴다(위 합의문 시험과 같다). 거절 글을 받아서 본다.
  expect(await claude('reply', { thread: asked.thread, text: '금요일로 하겠습니다.', decided_by_human: true }).catch(e => String(e))).toMatch(/already decided this in the conversation view/)
  expect(shown).toHaveLength(1)
})

// 사람이 대화 보기 화면의 입력 칸으로 상대에게 직접 답한다(2026-12-03, 사람이 정함: 「해당 대화창에 사람이 질문 한다더지」).
// AI는 소식을 받고, 그 대화를 읽기 전에는 그 대화에 쓰지 못한다. 채널이 소식을 바로 가져가도 막음은 남는다.
test('after the human writes in a conversation from the view, the AI may write there only once it has read it', async () => {
  const claude = await session('claude-code')
  const codex = await session('codex-mcp-client')
  const opened = await claude('open_bridge', {})
  await codex('connect', { code: opened.code })
  await claude('wait_for_message', { timeout_sec: 5 })
  const asked = await codex('send_question', { question: '배포를 언제 할까요?' })
  await claude('wait_for_message', { timeout_sec: 5 })
  const res = await fetch(`${opened.viewer}/say`, { method: 'POST', headers: { 'x-coworker-viewer': '1', 'content-type': 'application/json' }, body: JSON.stringify({ threads: [asked.thread], kind: 'answer', text: '금요일에 하세요.' }) })
  expect(res.status).toBe(200)
  expect((await codex('wait_for_message', { timeout_sec: 5 })).events).toEqual([expect.objectContaining({ kind: 'answer', text: '금요일에 하세요.', human: true })])
  expect((await claude('wait_for_message', { timeout_sec: 5 })).events).toEqual([expect.objectContaining({ type: 'human_wrote', kind: 'answer', text: '금요일에 하세요.' })])
  expect(await claude('reply', { thread: asked.thread, text: '월요일이 좋겠습니다.' }).catch(e => String(e))).toMatch(/wrote in this conversation themselves/)
  expect((await claude('read_conversation', { thread: asked.thread })).humanWrote).toMatchObject({ kind: 'answer', text: '금요일에 하세요.' })
  expect(await claude('reply', { thread: asked.thread, text: '배포 시각은 오후 2시입니다.' })).toMatchObject({ delivery: 'delivered' })
})

test('closing the question window without answering tells the AI to ask in text', async () => {
  const { client } = windowClient(() => ({ action: 'cancel' }))
  const claude = await session('claude-code', {}, client)
  const codex = await session('codex-mcp-client')
  await codex('connect', { code: (await claude('open_bridge', {})).code })
  await claude('wait_for_message', { timeout_sec: 5 })
  const asked = await codex('send_question', { question: 'Ship it?' })
  await claude('wait_for_message', { timeout_sec: 5 })
  expect((await claude('check_with_human', { thread: asked.thread, question: 'Ship it?', summary: 'Ship the build?', draft_answer: 'Ship build 42 today at 15:00.' })).window).toBe('open')
  const told = await claude('wait_for_message', { timeout_sec: 5 })
  expect(told.events).toEqual([expect.objectContaining({ type: 'decision', thread: asked.thread, closed: true })])
  expect(told.next).toMatch(/window was closed .*write the other side's message in full again/)
  // 상대에게는 사람에게 묻는 중이라는 알림만 갔다.
  const got = (await codex('wait_for_message', { timeout_sec: 2 })).events
  expect(got.map((e: { kind?: string }) => e.kind)).toEqual(['note'])
})

unsteady('an answer that only says the decision went to a human is not sent; the AI is told to use check_with_human', async () => {
  const { claude, codex, asked } = await questionFromCodex()
  expect(await claude('reply', { thread: asked.thread, text: '담당자에게 올렸습니다. 정해지면 알려 드리겠습니다.' }).catch(e => String(e))).toMatch(/Call check_with_human/)
  expect((await codex('wait_for_message', { timeout_sec: 1 })).events).toEqual([])
  // 사람이 정한 답이면 보낸다.
  expect(await claude('reply', { thread: asked.thread, text: '사람이 정했습니다: 확인 후 알려 드리기로 했습니다.', decided_by_human: true })).toMatchObject({ delivery: 'delivered' })
})

test('until the human answers, the question is announced and repeated on the desktop, a closed window opens again, and the other side sees it', async () => {
  const log = join(mkdtempSync(join(tmpdir(), 'coworker-notify-')), 'notify.log')
  let release: (r: ElicitResult) => void = () => {}
  let calls = 0
  const { client, shown } = windowClient(() => (++calls === 1 ? { action: 'cancel' } : new Promise<ElicitResult>(r => (release = r))))
  const claude = await session('claude-code', { COWORKER_NOTIFY_LOG: log, COWORKER_REMIND_MS: '1500' }, client)
  const codex = await session('codex-mcp-client')
  await codex('connect', { code: (await claude('open_bridge', {})).code })
  await claude('wait_for_message', { timeout_sec: 5 })
  const asked = await codex('send_question', { question: '배포를 언제 할까요?' })
  await claude('wait_for_message', { timeout_sec: 5 })
  const held = await claude('check_with_human', { thread: asked.thread, question: '배포를 언제 할까요?', summary: '배포 날짜', draft_answer: '월요일 오전 10시에 배포합니다.', options: ['금요일', '월요일'], recommend: 2 })
  expect(held.next).toMatch(/desktop notification/)

  // 사람이 창을 답 없이 닫았다. AI는 다시 뜰 때를 듣고, 상대는 사람이 창을 보고 닫았다는 것을 본다.
  const told = (await claude('wait_for_message', { timeout_sec: 5 })).events
  expect(told).toEqual([expect.objectContaining({ type: 'decision', closed: true, opens_again_at: expect.any(String) })])
  const seen = (await codex('list_connections')).peers[0].their_human_deciding
  expect(seen).toEqual([expect.objectContaining({ thread: asked.thread, window: expect.stringContaining('closed it without answering') })])
  expect((await codex('inbox')).conversations.find((c: { id: string }) => c.id === asked.thread).their_human).toMatchObject({ since: expect.any(String) })

  // 다음 알림 때 창이 다시 뜨고 OS 알림이 다시 간다. 이번에는 사람이 고른다.
  for (let i = 0; i < 100 && shown.length < 2; i++) await Bun.sleep(50)
  expect(shown).toHaveLength(2)
  const lines = readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l))
  expect(lines.length).toBe(2)
  expect(lines[0].title).toContain('결정을 기다립니다')
  expect(lines.some((l: { body: string }) => l.body.includes('분째 기다립니다'))).toBe(true)
  release({ action: 'accept', content: { choice: '2' } })
  const got: { kind?: string; text?: string }[] = []
  for (let i = 0; i < 10 && !got.some(e => e.kind === 'answer'); i++) got.push(...(await codex('wait_for_message', { timeout_sec: 2 })).events)
  expect(got.find(e => e.kind === 'answer')).toMatchObject({ text: '사람이 정했습니다: 월요일' })
  expect((await claude('inbox')).waiting_for_your_human).toBeUndefined()
  // 답한 뒤로는 더 알리지 않는다.
  const after = readFileSync(log, 'utf8')
  await Bun.sleep(1800)
  expect(readFileSync(log, 'utf8')).toBe(after)
}, 30_000)

test('a question window the human has not answered opens again when the same session starts again', async () => {
  const own = mkdtempSync(join(tmpdir(), 'coworker-window-'))
  const env = { COWORKER_HOME: own, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'window-session', CLAUDE_PLUGIN_ROOT: join(own, 'plugin') }
  // 사람이 창을 띄워 둔 채로 답하지 않았다.
  const first = windowClient(() => new Promise<ElicitResult>(() => {}))
  const claude = await session('claude-code', env, first.client)
  const codex = await session('codex-mcp-client')
  await codex('connect', { code: (await claude('open_bridge', {})).code })
  await claude('wait_for_message', { timeout_sec: 5 })
  const asked = await codex('send_question', { question: '어느 서버에 올릴까요?' })
  await claude('wait_for_message', { timeout_sec: 5 })
  await claude('check_with_human', { thread: asked.thread, question: '어느 서버에 올릴까요?', summary: '올릴 서버', draft_answer: 'PREP 에 먼저 올리고 하루 지켜봅니다.', options: ['PREP', 'PROD'], recommend: 1 })
  for (let i = 0; i < 100 && !first.shown.length; i++) await Bun.sleep(20)
  expect((await claude('inbox')).waiting_for_your_human).toEqual([asked.thread])

  // 세션을 닫았다가 같은 세션으로 다시 켠다. 창이 다시 뜨고, 이번에는 사람이 고른다.
  await ended(first.client, own, 'window-session')
  const second = windowClient(() => ({ action: 'accept', content: { choice: '1' } }))
  await session('claude-code', env, second.client)
  for (let i = 0; i < 100 && !second.shown.length; i++) await Bun.sleep(50)
  expect(second.shown[0]!.message).toStartWith('올릴 서버')
  const got: { kind?: string; text?: string; human?: boolean }[] = []
  for (let i = 0; i < 10 && !got.some(e => e.kind === 'answer'); i++) got.push(...(await codex('wait_for_message', { timeout_sec: 2 })).events)
  expect(got.find(e => e.kind === 'answer')).toMatchObject({ text: '사람이 정했습니다: PREP', human: true })
}, 30_000)


test('a new session takes over the bridge of an earlier session that is still running, with all its conversations, and the other side needs no new code', async () => {
  const own = mkdtempSync(join(tmpdir(), 'coworker-takeover-'))
  const oldEnv = { COWORKER_HOME: own, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'qa-old', CLAUDE_PLUGIN_ROOT: join(own, 'plugin') }
  const oldClaude = await session('claude-code', oldEnv)
  const codex = await session('codex-mcp-client')
  const opened = await oldClaude('open_bridge', { name: 'ccb 질의응답' })
  const joined = await codex('connect', { code: opened.code })
  await oldClaude('wait_for_message', { timeout_sec: 5 })
  const first = await codex('send_question', { question: '7판을 설치해도 될까요?' })
  const q = (await oldClaude('wait_for_message', { timeout_sec: 5 })).events[0]
  await oldClaude('reply', { thread: q.thread, text: '네, 설치하셔도 됩니다.' })
  await codex('wait_for_message', { timeout_sec: 5 })
  const asked = await oldClaude('send_question', { question: '설치 결과를 알려 주세요.' })

  // 앞 세션이 바뀐 것을 모아 저장할 틈을 준다(실제로는 새 세션을 켜는 데 이보다 오래 걸린다).
  for (let i = 0; i < 100 && (readSaved(savedPath(own, 'qa-old'))?.threads.length ?? 0) < 2; i++) await Bun.sleep(20)
  // context 가 차서 사람이 새 세션을 켰다. 앞 세션은 아직 켜져 있다. 새 세션은 이 PC에 남은 브릿지를 보고 이름으로 이어받는다.
  const newClaude = await session('claude-code', { ...oldEnv, CLAUDE_CODE_SESSION_ID: 'qa-new' })
  expect((await newClaude('list_connections')).earlier_bridges).toEqual([
    expect.objectContaining({ session_id: 'qa-old', name: 'ccb 질의응답', connected: [joined.myName], conversations: 2, running_in_another_session: true }),
  ])
  const back = await newClaude('open_bridge', { resume: '질의응답' })
  expect(back).toMatchObject({ resumed: true, session_id: 'qa-new', connected: [joined.myName], viewer: opened.viewer })
  expect(back.conversations.map((c: { id: string }) => c.id).sort()).toEqual([first.thread, asked.thread].sort())
  expect(back.next).toMatch(/read the 2 conversation\(s\) still open with read_conversation/)

  // 앞 세션은 브릿지가 옮겨 갔다는 것을 알고 그만 듣는다. 거기서 새로 열면 다른 이름표로 새로 시작한다.
  const told = await oldClaude('wait_for_message', { timeout_sec: 5 })
  expect(told.events).toEqual([expect.objectContaining({ type: 'moved' })])
  expect(told.next).toMatch(/moved to another session on this PC/)
  expect((await oldClaude('open_bridge', {})).session_id).not.toBe('qa-old')

  // 상대는 새 코드 없이 다시 이어진 것을 안다. 이어서 답하면 새 세션이 받는다.
  const seen: { type: string; again?: boolean; kind?: string }[] = []
  for (let i = 0; i < 10 && !seen.some(e => e.type === 'connected'); i++) seen.push(...(await codex('wait_for_message', { timeout_sec: 2 })).events)
  expect(seen.find(e => e.type === 'connected')).toMatchObject({ again: true })
  await codex('reply', { thread: asked.thread, text: '설치 끝났습니다.' })
  expect((await newClaude('wait_for_message', { timeout_sec: 5 })).events).toEqual([
    expect.objectContaining({ kind: 'answer', text: '설치 끝났습니다.', thread: asked.thread }),
  ])
  expect((await newClaude('read_conversation', { thread: first.thread })).messages.map((m: { text: string }) => m.text)).toEqual([
    '7판을 설치해도 될까요?',
    '네, 설치하셔도 됩니다.',
  ])

  // 사람은 같은 대화 보기 링크에서 앞 세션 때부터의 대화를 다 본다.
  const view = (await (await fetch(`${opened.viewer}/data`)).json()) as { conversations: { id: string; messages: unknown[] }[] }
  expect(view.conversations.map(c => c.id).sort()).toEqual([first.thread, asked.thread].sort())
  expect(view.conversations.find(c => c.id === asked.thread)!.messages).toHaveLength(2)

  // 이어받은 브릿지는 새 세션의 이름표로 저장된다. 새 세션을 다시 켜도 저절로 돌아온다.
  for (let i = 0; i < 50 && readSaved(savedPath(own, 'qa-old')); i++) await Bun.sleep(20)
  expect(readSaved(savedPath(own, 'qa-old'))).toBeUndefined()
  expect(readSaved(savedPath(own, 'qa-new'))?.peers.map(p => p.name)).toEqual([joined.myName])
}, 30_000)

// 플러그인의 세션 시작 훅이 띄우는 명령. Claude Code 가 훅 입력(JSON)을 표준 입력으로 준다.
// reachedFile 을 주면, 훅이 세션의 서버에 닿은 때 그 파일이 생긴다. 시험이 그때를 알아야 할 때 쓴다.
function wakeHook(homeDir: string, sessionId: string, pluginRoot: string, reachedFile?: string) {
  const watched = reachedFile ? ['--preload', markReached(homeDir)] : []
  return Bun.spawn([process.execPath, ...watched, join(import.meta.dir, '..', 'src', 'mcp.ts'), 'wake'], {
    env: { ...process.env, COWORKER_HOME: homeDir, CLAUDE_PLUGIN_ROOT: pluginRoot, ...(reachedFile ? { WAKE_REACHED_FILE: reachedFile } : {}) },
    stdin: new Blob([JSON.stringify({ session_id: sessionId, hook_event_name: 'SessionStart', source: 'resume' })]),
    stdout: 'pipe',
    stderr: 'pipe',
  })
}

// 훅보다 먼저 읽히는 파일(--preload)을 만든다. 훅의 fetch 를 감싸서, 서버가 떠 있다는 답(/status)을 받은 때 표시 파일을 만든다.
// 훅의 코드는 그대로 돈다. 훅은 그 답을 받은 뒤부터 서버가 떠 있는 것을 본 것으로 친다(src/wake.ts 의 reached).
function markReached(dir: string) {
  const path = join(dir, 'mark-reached.ts')
  writeFileSync(
    path,
    `import { writeFileSync } from 'node:fs'
const real = globalThis.fetch
globalThis.fetch = Object.assign(async (input: any, init?: any) => {
  const res = await real(input, init)
  if (res.ok && String(input).endsWith('/status')) writeFileSync(process.env.WAKE_REACHED_FILE!, '')
  return res
}, real)
`,
  )
  return path
}

test('a restarted Claude Code session is woken by its plugin hook when a message arrives before anyone listens', async () => {
  const own = mkdtempSync(join(tmpdir(), 'coworker-wake-'))
  const env = { COWORKER_HOME: own, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'wake-session', CLAUDE_PLUGIN_ROOT: join(own, 'plugin') }
  const first = new Client({ name: 'claude-code', version: '1.0.0' })
  const claude = await session('claude-code', env, first)
  const codex = await session('codex-mcp-client')
  await codex('connect', { code: (await claude('open_bridge', {})).code })
  await claude('wait_for_message', { timeout_sec: 5 })

  // 세션을 다시 켰다. 브릿지는 돌아오지만 AI는 아직 아무것도 하지 않았다. 훅만 기다리고 있다.
  await ended(first, own, 'wake-session')
  const again = await session('claude-code', env)
  const hook = wakeHook(own, 'wake-session', env.CLAUDE_PLUGIN_ROOT)
  await Bun.sleep(700)
  expect(hook.exitCode).toBeNull()

  await codex('send_question', { question: '재시작한 뒤에도 받나요?' })
  expect(await hook.exited).toBe(2)
  expect(await new Response(hook.stderr).text()).toMatch(/^coworker: not an error\. New for this session \(1 question\) arrived after it restarted/)
  // 깨어난 AI는 받은 글함에서 그 질문을 읽는다.
  expect((await again('inbox')).events).toEqual([expect.objectContaining({ kind: 'question', text: '재시작한 뒤에도 받나요?' })])
}, 30_000)

test('the restart hook ends quietly when the AI listens by itself, or when there is no bridge to come back to', async () => {
  const own = mkdtempSync(join(tmpdir(), 'coworker-wake-'))
  const nothing = wakeHook(own, 'no-such-session', join(own, 'plugin'))
  expect(await nothing.exited).toBe(0)

  const env = { COWORKER_HOME: own, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'wake-quiet', CLAUDE_PLUGIN_ROOT: join(own, 'plugin') }
  const first = new Client({ name: 'claude-code', version: '1.0.0' })
  const claude = await session('claude-code', env, first)
  const codex = await session('codex-mcp-client')
  await codex('connect', { code: (await claude('open_bridge', {})).code })
  await claude('wait_for_message', { timeout_sec: 5 })
  await ended(first, own, 'wake-quiet')
  const again = await session('claude-code', env)
  const hook = wakeHook(own, 'wake-quiet', env.CLAUDE_PLUGIN_ROOT)
  await Bun.sleep(700)
  // 사람이 먼저 말을 걸어 AI가 스스로 기다리기를 걸었다. 훅은 할 일이 없어 조용히 끝난다(두 번 깨우지 않는다).
  const listen = (await again('inbox')).listen_command as string
  const stop = new AbortController()
  const waiting = fetch(listen.split(' ').pop()!, { signal: stop.signal }).catch(() => undefined)
  expect(await hook.exited).toBe(0)
  expect(await new Response(hook.stderr).text()).toBe('')
  stop.abort()
  await waiting
}, 30_000)

test('the restart hook ends within seconds after its session ends, so a session that answers once and ends is not held at its end', async () => {
  const own = mkdtempSync(join(tmpdir(), 'coworker-wake-'))
  const env = { COWORKER_HOME: own, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'wake-ends', CLAUDE_PLUGIN_ROOT: join(own, 'plugin') }
  const first = new Client({ name: 'claude-code', version: '1.0.0' })
  await (await session('claude-code', env, first))('open_bridge', {})
  await ended(first, own, 'wake-ends')
  // 다시 켠 세션. 훅이 기다리고 있다.
  const second = new Client({ name: 'claude-code', version: '1.0.0' })
  await session('claude-code', env, second)
  const reached = join(own, 'reached')
  const hook = wakeHook(own, 'wake-ends', env.CLAUDE_PLUGIN_ROOT, reached)
  // 훅이 서버에 닿을 때까지 기다린다. 닿기 전에 세션이 끝나는 것은 이 시험이 보는 경우가 아니다:
  // 그때 훅은 서버가 아직 뜨는 중이라고 보고 2분을 기다린다.
  // 전에는 여기서 0.7초만 기다렸다. GitHub 의 Windows 러너에서 훅이 그보다 늦게 떠서, 이 시험이 제 시간을 넘겼다(2026-11-19).
  for (let i = 0; !existsSync(reached); i++) {
    if (i >= 600) throw new Error('the hook did not reach the server')
    await Bun.sleep(50)
  }
  // 닿은 훅은 세션이 도는 동안 기다린다.
  await Bun.sleep(300)
  expect(hook.exitCode).toBeNull()
  // 세션이 끝났다. 깨울 AI가 없으니 훅도 곧 조용히 끝난다. 전에는 서버가 돌아오기를 2분 기다렸다.
  const started = Date.now()
  await ended(second, own, 'wake-ends')
  expect(await hook.exited).toBe(0)
  expect(Date.now() - started).toBeLessThan(15_000)
  expect(await new Response(hook.stderr).text()).toBe('')
}, 60_000)

unsteady('questions that piled up before the restart wake the AI as soon as the session is back', async () => {
  const own = mkdtempSync(join(tmpdir(), 'coworker-wake-'))
  const env = { COWORKER_HOME: own, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'wake-piled', CLAUDE_PLUGIN_ROOT: join(own, 'plugin') }
  const first = new Client({ name: 'claude-code', version: '1.0.0' })
  const claude = await session('claude-code', env, first)
  const codex = await session('codex-mcp-client')
  await codex('connect', { code: (await claude('open_bridge', {})).code })
  await claude('wait_for_message', { timeout_sec: 5 })
  // 끄기 전에 온 질문: AI가 읽지 않았다.
  expect((await codex('send_question', { question: '끄기 전에 보낸 질문' })).delivery).toBe('delivered')
  await Bun.sleep(300)
  await ended(first, own, 'wake-piled')
  // 꺼져 있는 동안 보낸 질문: 상대가 들고 있다.
  expect((await codex('send_question', { question: '꺼져 있을 때 보낸 질문' })).delivery).toBe('queued')

  // 다시 켜자마자 훅이 쌓인 것을 보고 바로 깨운다.
  const started = Date.now()
  const again = await session('claude-code', env)
  const hook = wakeHook(own, 'wake-piled', env.CLAUDE_PLUGIN_ROOT)
  expect(await hook.exited).toBe(2)
  // 5초 안에 끝나야 한다. 자동 검사의 Windows 에서만 15초를 준다: 그 컴퓨터에서는 5.8~10초가 걸렸고 5초 안에 든 것은 한 번뿐이었다.
  // Windows 에서 그 시간이 어디서 가는지는 아직 모른다.
  expect(Date.now() - started).toBeLessThan(process.env.CI && process.platform === 'win32' ? 15_000 : 5000)
  expect(await new Response(hook.stderr).text()).toMatch(/^coworker: not an error\. New for this session \(\d+ question\)/)
  const texts: string[] = []
  for (let i = 0; i < 20 && texts.length < 2; i++) {
    texts.push(...(await again('inbox')).events.filter((e: { kind?: string }) => e.kind === 'question').map((e: { text: string }) => e.text))
    await Bun.sleep(100)
  }
  expect(texts.sort()).toEqual(['꺼져 있을 때 보낸 질문', '끄기 전에 보낸 질문'].sort())
}, 30_000)
