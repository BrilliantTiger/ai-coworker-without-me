import type { Row } from './store'

// 「사람이 왜 답하지 못했나」와 그 둘레의 집계. 지금 모으는 사건(task · msg · peer · viewer)만으로 센다.
// 대화는 해시한 id 로만 잇는다(글 · 이름은 없다). 묶는 단위는 설치(무작위 설치 id)다.
// 여기의 계산이 대시보드(metrics/dashboard/app.js 의 DEFS)에 적힌 정의다.

const DAY = 24 * 60 * 60_000
const median = (xs: number[]) => {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2)
}
// 질문 창이 뜬 때부터 답 없이 닫힌 때까지를 나누는 구간(밀리초). 마지막 칸은 「그 뒤」다.
export const CLOSE_BINS = [1000, 3000, 10_000] as const
// 결정한 뒤 다음 글이 오기까지를 나누는 구간. 마지막 칸은 「그 뒤」다.
export const NEXT_BINS = [60_000, 10 * 60_000, 60 * 60_000, DAY] as const
// 「대화 글로 답함」(surface chat)과 그 답으로 나간 글을 잇는 틈.
const SAME_MS = 10_000
const binIndex = (bins: readonly number[], ms: number) => {
  const i = bins.findIndex(b => ms < b)
  return i < 0 ? bins.length : i
}
export const AFTER_CLOSE = ['window', 'web', 'chat_human', 'chat_ai', 'chat', 'declined', 'replaced', 'bridge_closed', 'none'] as const
export const FIRST_STEPS = ['connected', 'opened', 'question', 'answer'] as const

type Ev = { at: number; what: string; f: Record<string, unknown> }
type Task = { who: string; app: string; sid?: string; source?: string; created?: number; options: number; ev: Ev[] }
type Msg = { at: number; dir: unknown; kind: unknown; by: unknown; needsHuman: boolean; noAnswer: boolean; declined: boolean; n: number }
class Count {
  n = 0
  who = new Set<string>()
  add(who: string, n = 1) {
    this.n += n
    this.who.add(who)
  }
  get out() {
    return { n: this.n, installs: this.who.size }
  }
}

// rows: 기간 하루 앞부터 읽은 행. inPeriod: 그때가 기간 안인지. binOf: 그때의 그래프 칸(기간 밖이면 '').
// firsts: 설치마다 첫 사건의 때(전체 기간에서). 없으면 읽은 행에서 찾는다.
export function why(all: Row[], opts: { now: number; days: string[]; inPeriod: (at: number) => boolean; binOf: (at: number) => string; dayOf: (at: number) => string; firsts?: Record<string, string> }) {
  const { now, inPeriod, binOf } = opts
  const rows = [...all].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id - b.id))
  const tasks = new Map<string, Task>()
  const threads = new Map<string, Msg[]>()
  const lastOfSession = new Map<string, number>()
  const seenFirst = new Map<string, number>()
  const active = new Set<string>()
  // 대화 보기 화면을 연 횟수: 설치 · 날마다.
  const opens = new Map<string, number>()
  const openWho = new Set<string>()
  // 세션 id 는 그 세션의 다리 공개키를 해시한 것이고 상대 id 도 같은 식이라, 상대 id 가 어느 설치의 세션인지 서버에서 이을 수 있다.
  const ownerOfSession = new Map<string, string>()
  const pairs = new Map<string, { who: string; peer: string }>()
  const sessionsOfDay = new Map<string, Set<string>>()
  const step = new Map<string, Partial<Record<(typeof FIRST_STEPS)[number], number>>>()
  for (const r of rows) {
    const f = r.fields as Record<string, unknown>
    const at = Date.parse(r.at)
    if (!seenFirst.has(r.who)) seenFirst.set(r.who, at)
    if (inPeriod(at)) active.add(r.who)
    if (typeof f.sid === 'string') {
      lastOfSession.set(`${r.who}:${f.sid}`, at)
      ownerOfSession.set(f.sid, r.who)
      if (inPeriod(at)) {
        const k = `${r.who}:${opts.dayOf(at)}`
        if (!sessionsOfDay.has(k)) sessionsOfDay.set(k, new Set())
        sessionsOfDay.get(k)!.add(f.sid)
      }
    }
    if (typeof f.peer === 'string' && inPeriod(at)) pairs.set(`${r.who}|${f.peer}`, { who: r.who, peer: f.peer })
    const st = step.get(r.who) ?? {}
    step.set(r.who, st)
    // 연결: 새로 이어진 때. 수집을 시작하기 전에 이어 둔 설치는 그 사건이 없으므로, 되살린 브릿지에 상대가 있거나 글이 오간 첫 때로 본다.
    if ((r.type === 'peer' && f.what === 'connected') || (r.type === 'bridge' && f.what === 'restored' && Number(f.peers) > 0) || r.type === 'msg') st.connected ??= at
    if (r.type === 'viewer' && f.what === 'opened') st.opened ??= at
    if (r.type === 'viewer' && f.what === 'opened' && inPeriod(at)) {
      const k = `${r.who}:${opts.dayOf(at)}`
      opens.set(k, (opens.get(k) ?? 0) + (r.n || 1))
      openWho.add(r.who)
    }
    if (r.type === 'msg' && f.kind === 'question') st.question ??= at
    else if (r.type === 'msg' && f.kind === 'answer' && st.question !== undefined) st.answer ??= at
    if (r.type === 'msg' && typeof f.thread === 'string') {
      const key = `${r.who}:${f.thread}`
      const list = threads.get(key) ?? []
      threads.set(key, list)
      list.push({ at, dir: f.dir, kind: f.kind, by: f.by, needsHuman: f.needs_human === true, noAnswer: f.no_answer === true, declined: f.declined === true, n: r.n || 1 })
    }
    if (r.type !== 'task' || typeof f.task !== 'string' || typeof f.what !== 'string') continue
    const key = `${r.who}:${f.task}`
    const t = tasks.get(key) ?? { who: r.who, app: typeof f.app === 'string' ? f.app : '', options: 0, ev: [] }
    tasks.set(key, t)
    if (f.what === 'created') {
      t.created = at
      t.options = typeof f.options === 'number' ? f.options : 0
    }
    if (typeof f.sid === 'string') t.sid = f.sid
    if (typeof f.source === 'string') t.source = f.source
    if (typeof f.app === 'string') t.app = f.app
    t.ev.push({ at, what: f.what, f })
  }
  const msgsOf = (t: Task) => (t.source ? (threads.get(`${t.who}:${t.source}`) ?? []) : [])
  const endOf = (t: Task) => t.ev.find(e => e.what === 'answered' || e.what === 'ended')

  // ── 답 없이 닫은 질문이 그 뒤 어디에서, 얼마 만에 답을 받았나 ──
  // 질문 창을 답 없이 닫은(「보낼 답」을 비운 채 닫은 것 포함) 결정 요청마다, 처음 닫은 때부터 그 요청이 끝난 때까지.
  const after = new Map<string, { c: Count; ms: number[] }>(AFTER_CLOSE.map(k => [k, { c: new Count(), ms: [] }]))
  const closedTasks = new Count()
  // ── 질문 창이 뜬 때부터 닫힌 때까지, AI 도구별 ──
  const windows = new Map<string, { shown: Count; answered: Count; closed: number[]; closedWho: Set<string>; empty: number; notShown: Count }>()
  const win = (app: string) => {
    const k = app || ''
    if (!windows.has(k)) windows.set(k, { shown: new Count(), answered: new Count(), closed: CLOSE_BINS.map(() => 0).concat(0), closedWho: new Set(), empty: 0, notShown: new Count() })
    return windows.get(k)!
  }
  // ── 세 갈래 ──
  const total = { created: new Count(), answered: new Count(), declined: new Count(), ended: new Count(), waiting: new Count() }
  const unseen = { never_shown: new Count(), not_shown: new Count(), stale: new Count(), reminded: new Count(), reminders: 0 }
  const hard = { closed: new Count(), declined: new Count(), opened_source: new Count(), came_back: new Count() }
  const nofit = { wrote: new Count(), both: new Count(), empty: new Count(), had_options: new Count(), no_options: new Count() }
  const answerMs: number[] = []
  // ── 결정한 뒤 ──
  const next = { decided: new Count(), got: new Count(), ms: [] as number[], bins: NEXT_BINS.map(() => 0).concat(0), ended: new Count(), silent: new Count() }

  for (const t of tasks.values()) {
    const end = endOf(t)
    const firstClose = t.ev.find(e => e.what === 'dismissed' && e.f.how !== 'not_shown')
    if (firstClose && inPeriod(firstClose.at)) {
      closedTasks.add(t.who)
      let kind: (typeof AFTER_CLOSE)[number] = 'none'
      if (end && end.at >= firstClose.at) {
        if (end.what === 'ended') kind = end.f.how === 'bridge_closed' ? 'bridge_closed' : 'replaced'
        else if (end.f.how === 'declined') kind = 'declined'
        else if (end.f.surface === 'window') kind = 'window'
        else if (end.f.surface === 'web') kind = 'web'
        else {
          // 대화 글로 답이 나갔다. 그 답이 「사람이 정함」으로 나갔는지는 같은 대화의 그때 나간 답에 적혀 있다.
          const sent = msgsOf(t).filter(m => m.dir === 'out' && m.kind === 'answer' && Math.abs(m.at - end.at) <= SAME_MS).sort((a, b) => Math.abs(a.at - end.at) - Math.abs(b.at - end.at))[0]
          kind = !sent ? 'chat' : sent.by === 'human' ? 'chat_human' : 'chat_ai'
        }
      }
      const a = after.get(kind)!
      a.c.add(t.who)
      if (kind !== 'none' && end) a.ms.push(end.at - firstClose.at)
    }
    // 창: 띄운 것마다 그다음 일(답 없이 닫힘 · 창을 못 띄움 · 창에서 답함)과 잇는다.
    let shownAt: number | undefined
    for (const e of t.ev) {
      const w = win(typeof e.f.app === 'string' ? e.f.app : t.app)
      if (e.what === 'shown' && e.f.surface === 'window') {
        shownAt = e.at
        if (inPeriod(e.at)) w.shown.add(t.who)
      } else if (e.what === 'dismissed' && inPeriod(e.at)) {
        if (e.f.how === 'not_shown') w.notShown.add(t.who)
        else {
          // 띄운 때를 모르면(기간보다 앞서 띄웠다) 마지막 칸에 넣지 않고 뺀다.
          if (shownAt !== undefined) w.closed[binIndex(CLOSE_BINS, e.at - shownAt)]!++, w.closedWho.add(t.who)
          if (e.f.how === 'empty') w.empty++
        }
        shownAt = undefined
      } else if (e.what === 'answered' && e.f.surface === 'window' && inPeriod(e.at)) w.answered.add(t.who)
    }
    if (t.created !== undefined && inPeriod(t.created)) {
      total.created.add(t.who)
      const answered = end?.what === 'answered' && end.f.how === 'answered'
      const declined = end?.what === 'answered' && end.f.how === 'declined'
      if (answered) total.answered.add(t.who), answerMs.push(end!.at - t.created)
      else if (declined) total.declined.add(t.who)
      else if (end) total.ended.add(t.who)
      else total.waiting.add(t.who)
      // 못 봤을 수 있다는 신호.
      const anyShown = t.ev.some(e => e.what === 'shown')
      if (!anyShown && !answered && !declined) unseen.never_shown.add(t.who)
      if (t.ev.some(e => e.what === 'dismissed' && e.f.how === 'not_shown')) unseen.not_shown.add(t.who)
      // PRD ① 과 같은 셈: 생긴 지 24시간이 지났거나 이미 답한 것 가운데 24시간 안에 답하지 않은 것. 브릿지가 닫혀 끝난 것은 뺀다.
      const inTime = answered && end!.at - t.created <= DAY
      if (!(end?.what === 'ended') && !inTime && now - t.created >= DAY) unseen.stale.add(t.who)
      const reminders = t.ev.reduce((m, e) => (e.what === 'reminded' ? Math.max(m, Number(e.f.reminders ?? 0)) : m), 0)
      if (reminders > 0) unseen.reminded.add(t.who), (unseen.reminders += reminders)
      // 봤지만 정하지 못했을 수 있다는 신호.
      if (t.ev.some(e => e.what === 'dismissed' && e.f.how === 'closed')) hard.closed.add(t.who)
      if (declined) hard.declined.add(t.who)
      if (answered && end!.f.opened_source === true) hard.opened_source.add(t.who)
      if (answered && firstClose && firstClose.at < end!.at) hard.came_back.add(t.who)
      // 보기에 하고 싶은 답이 없었을 수 있다는 신호.
      if (t.options > 0) nofit.had_options.add(t.who)
      else nofit.no_options.add(t.who)
      if (answered && t.options > 0 && end!.f.picked === 'written') nofit.wrote.add(t.who)
      if (answered && t.options > 0 && end!.f.picked === 'both') nofit.both.add(t.who)
      if (t.ev.some(e => e.what === 'dismissed' && e.f.how === 'empty')) nofit.empty.add(t.who)
    }
    // 결정한 뒤: 사람이 답한 결정 요청마다 그 대화에 다음 글이 온 때, 그 대화가 합의나 닫힘으로 끝났는지.
    if (end?.what === 'answered' && end.f.how === 'answered' && inPeriod(end.at)) {
      next.decided.add(t.who)
      const later = msgsOf(t).filter(m => m.at > end.at)
      const came = later.find(m => m.dir === 'in')
      const done = later.some(m => m.kind === 'agreement' || m.kind === 'closed')
      if (came) next.got.add(t.who), next.ms.push(came.at - end.at), next.bins[binIndex(NEXT_BINS, came.at - end.at)]!++
      if (done) next.ended.add(t.who)
      if (!came && !done) next.silent.add(t.who)
    }
  }

  // ── 한 설치에서 동시에 기다린 결정 요청 ──
  // 요청마다 생긴 때부터 끝난 때(답함 · 「답 안 함」 · 끝남)까지 기다린 것으로 본다. 끝 사건이 없으면 그 세션의 마지막 사건 때까지로 본다.
  const marks = new Map<string, { at: number; d: 1 | -1 }[]>()
  let unknownEnd = 0
  for (const t of tasks.values()) {
    if (t.created === undefined) continue
    const end = endOf(t)
    if (!end) unknownEnd++
    const till = end ? end.at : Math.max(t.created, (t.sid && lastOfSession.get(`${t.who}:${t.sid}`)) || t.created)
    const list = marks.get(t.who) ?? []
    marks.set(t.who, list)
    list.push({ at: t.created, d: 1 }, { at: Math.max(till, t.created), d: -1 })
  }
  const together = { times: 0, overlapped: 0, max: 0, who: new Set<string>(), maxBy: {} as Record<string, number> }
  for (const [who, list] of marks) {
    list.sort((a, b) => a.at - b.at || a.d - b.d)
    let cur = 0, most = 0
    for (const m of list) {
      cur += m.d
      if (m.d !== 1 || !inPeriod(m.at)) continue
      most = Math.max(most, cur)
      if (cur >= 2) together.overlapped++, together.who.add(who)
      if (cur === 2) together.times++
    }
    if (most > 0) together.maxBy[String(most)] = (together.maxBy[String(most)] ?? 0) + 1
    together.max = Math.max(together.max, most)
  }

  // ── 받은 질문: 사람이 답할 것(결정 요청)과 AI가 답할 것 ──
  // AI가 답할 것은 대화 단위로 잇는다: 받은 질문(사람 결정 필요 · 답 필요 없음 표시가 없는 것) 뒤에 그 대화로 나간 첫 답이 그때까지의 질문을 답한 것으로 센다.
  const ai = { received: new Count(), by_ai: new Count(), by_human: new Count(), waiting: new Count() }
  // ── AI가 스스로 답한 대화에 그 뒤 사람이 직접 답했나 ──
  const redo = { ai: new Count(), human_after: new Count(), daily: Object.fromEntries(opts.days.map(d => [d, { ai: 0, human_after: 0 }])) as Record<string, { ai: number; human_after: number }> }
  for (const [key, list] of threads) {
    const who = key.slice(0, key.indexOf(':'))
    let pending = 0
    let aiAnswer: number | undefined
    for (const m of list) {
      if (m.dir === 'in' && m.kind === 'question' && !m.needsHuman && !m.noAnswer) {
        if (inPeriod(m.at)) ai.received.add(who, m.n), (pending += m.n)
      } else if (m.dir === 'out' && m.kind === 'answer' && !m.declined) {
        if (pending) (m.by === 'human' ? ai.by_human : ai.by_ai).add(who, pending)
        pending = 0
        if (m.by === 'human') {
          if (aiAnswer !== undefined) {
            redo.human_after.add(who)
            const d = binOf(aiAnswer)
            if (d in redo.daily) redo.daily[d]!.human_after++
            aiAnswer = undefined
          }
        } else if (inPeriod(m.at)) {
          redo.ai.add(who)
          const d = binOf(m.at)
          if (d in redo.daily) redo.daily[d]!.ai++
          aiAnswer = m.at
        }
      }
    }
    if (pending) ai.waiting.add(who, pending)
  }

  // ── 처음 쓰는 설치의 흐름 ──
  // 기간 안에 첫 사건이 있는 설치만 본다. 첫 사건부터 단계마다 처음 닿은 때까지.
  const firstOf = (who: string) => (opts.firsts?.[who] !== undefined ? Date.parse(opts.firsts[who]!) : seenFirst.get(who))
  const fresh = [...seenFirst.keys()].filter(w => { const f = firstOf(w); return f !== undefined && inPeriod(f) })
  const old = [...active].filter(w => !fresh.includes(w)).length
  const steps = FIRST_STEPS.map((k, i) => {
    const ms: number[] = []
    let stopped = 0
    for (const w of fresh) {
      const st = step.get(w) ?? {}
      if (st[k] !== undefined) ms.push(Math.max(0, st[k]! - firstOf(w)!))
      // 멈춘 단계: 이 단계까지는 차례로 닿았고 다음 단계에는 닿지 않았다.
      if (FIRST_STEPS.slice(0, i + 1).every(x => st[x] !== undefined) && (i === FIRST_STEPS.length - 1 ? false : st[FIRST_STEPS[i + 1]!] === undefined)) stopped++
    }
    return { key: k, reached: ms.length, median_ms: median(ms), stopped }
  })
  const stoppedAtStart = fresh.filter(w => step.get(w)?.connected === undefined).length

  // ── 함께 켜 둔 세션 수(어림) ──
  // 설치 · 날마다 그날 사건을 보낸 세션(브릿지를 연 세션)의 수. 세션이 꺼진 때는 모르므로 「동시에」가 아니라 「그날에」다.
  const SESSION_BINS = [[1, 1], [2, 3], [4, 6], [7, Infinity]] as const
  const mostOf = new Map<string, number>()
  const sessionDays = SESSION_BINS.map(() => 0)
  for (const [k, set] of sessionsOfDay) {
    const who = k.slice(0, k.lastIndexOf(':'))
    mostOf.set(who, Math.max(mostOf.get(who) ?? 0, set.size))
    sessionDays[SESSION_BINS.findIndex(b => set.size >= b[0] && set.size <= b[1])]!++
  }
  const sessionInstalls = SESSION_BINS.map(b => [...mostOf.values()].filter(n => n >= b[0] && n <= b[1]).length)
  // ── 누구의 AI 와 연결하나(어림) ──
  // 사건에 실린 상대마다: 그 상대의 세션이 같은 설치의 것인지, 다른 설치의 것인지, 사건을 보낸 적이 없어 모르는지.
  const withWhom = { same: new Count(), other: new Count(), unknown: new Count() }
  for (const p of pairs.values()) {
    const owner = ownerOfSession.get(p.peer)
    ;(owner === undefined ? withWhom.unknown : owner === p.who ? withWhom.same : withWhom.other).add(p.who)
  }

  return {
    sessions: { bins: ['1', '2~3', '4~6', '7+'], install_days: sessionDays, installs: sessionInstalls },
    with_whom: { same: withWhom.same.out, other: withWhom.other.out, unknown: withWhom.unknown.out },
    tasks: { created: total.created.out, answered: total.answered.out, declined: total.declined.out, ended: total.ended.out, waiting: total.waiting.out, answer_ms: median(answerMs) },
    unseen: { never_shown: unseen.never_shown.out, not_shown: unseen.not_shown.out, stale: unseen.stale.out, reminded: { ...unseen.reminded.out, reminders: unseen.reminders } },
    hard: { closed: hard.closed.out, declined: hard.declined.out, opened_source: hard.opened_source.out, came_back: hard.came_back.out },
    nofit: { had_options: nofit.had_options.out, no_options: nofit.no_options.out, wrote: nofit.wrote.out, both: nofit.both.out, empty: nofit.empty.out },
    after_close: { ...closedTasks.out, by: AFTER_CLOSE.map(k => ({ key: k, ...after.get(k)!.c.out, median_ms: median(after.get(k)!.ms), max_ms: after.get(k)!.ms.length ? Math.max(...after.get(k)!.ms) : null })) },
    together: { tasks: [...marks.values()].reduce((s, l) => s + l.filter(m => m.d === 1 && inPeriod(m.at)).length, 0), times: together.times, overlapped: together.overlapped, max: together.max, installs: together.who.size, max_by_install: together.maxBy, unknown_end: unknownEnd },
    windows: { bins: [...CLOSE_BINS], by: [...windows].map(([app, w]) => ({ app, shown: w.shown.n, answered: w.answered.n, closed: w.closed, closed_installs: w.closedWho.size, empty: w.empty, not_shown: w.notShown.n, installs: new Set([...w.shown.who, ...w.notShown.who, ...w.closedWho]).size })).filter(w => w.shown || w.answered || w.not_shown || w.closed.some(Boolean)).sort((a, b) => b.shown - a.shown || (a.app < b.app ? -1 : 1)) },
    questions: { human: { received: total.created.out, answered: total.answered.out, declined: total.declined.out, ended: total.ended.out, waiting: total.waiting.out }, ai: { received: ai.received.out, by_ai: ai.by_ai.out, by_human: ai.by_human.out, waiting: ai.waiting.out } },
    after_decision: { decided: next.decided.out, got: next.got.out, median_ms: median(next.ms), bins: [...NEXT_BINS], by_bin: next.bins, ended: next.ended.out, silent: next.silent.out },
    ai_then_human: { ai: redo.ai.out, human_after: redo.human_after.out, daily: redo.daily },
    // 참고: 화면을 연 횟수. 설치가 화면을 한 번이라도 연 날마다 그날 연 횟수를 세어 가운데값과 가장 많은 값을 낸다.
    viewer_opens: { n: [...opens.values()].reduce((a, b) => a + b, 0), installs: openWho.size, install_days: opens.size, per_day_median: median([...opens.values()]), per_day_max: opens.size ? Math.max(...opens.values()) : null },
    first_run: { installs: fresh.length, old_installs: old, stopped_at_start: stoppedAtStart, steps },
  }
}
