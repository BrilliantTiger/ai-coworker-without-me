import type { ErrorGroup, Row } from './store'

// 대시보드가 그리는 집계. 사건 행에서 그때그때 센다(팀 몇 사람의 사건이라 양이 적다).
// 지표마다 어떻게 셌는지는 대시보드(metrics/dashboard/app.js 의 DEFS)에 한 줄씩 적혀 있고, 여기의 계산이 그 정의다.
// 날은 한국 시간으로 나눈다.

const DAY = 24 * 60 * 60_000
const KST = 9 * 60 * 60_000
export const dayOf = (iso: string | number) => new Date((typeof iso === 'number' ? iso : Date.parse(iso)) + KST).toISOString().slice(0, 10)
const median = (xs: number[]) => {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2)
}
const ratio = (num: number, den: number) => (den ? num / den : null)
const bump = (m: Record<string, number>, k: string, n = 1) => void (m[k] = (m[k] ?? 0) + n)

// 불편 신호로 세는 사건. 종류.what 이 열쇠다.
const PAIN: Record<string, string[] | 'all'> = {
  task: ['dismissed', 'reminded'],
  link: ['down', 'still_down', 'connect_failed', 'rejoin_failed', 'cannot_rejoin', 'relay_error', 'pc_paused', 'pc_moved', 'clock_differs', 'undelivered', 'refused_in', 'refused_out', 'peer_ai_silent'],
  blocked: 'all',
  tool: 'all',
  listen: 'all',
  update: ['rejected', 'install_failed'],
  keeper: ['took_over'],
  restore: 'all',
  viewer: ['error', 'script_error'],
  spool: 'all',
}
// AI가 받은 글을 이보다 오래 읽지 않으면 불편 신호로 센다.
export const SLOW_READ_MS = 10 * 60_000
export const NEW_ERROR_MS = 3 * DAY

type Task = { who: string; created?: number; day?: string; answered?: number; how?: string; ended?: boolean; opened?: boolean; dismissed: number; reminders: number; f: Record<string, unknown> }

export function summarize(rows: Row[], groups: ErrorGroup[], opts: { days: number; now?: number; lastId?: number }) {
  const now = opts.now ?? Date.now()
  const days: string[] = []
  for (let i = opts.days - 1; i >= 0; i--) days.push(dayOf(now - i * DAY))
  const inDays = new Set(days)
  // 하루 넘긴 결정을 세려고 기간보다 하루 앞의 행까지 받는다(all). 그 밖의 숫자는 기간 안의 행(rows)만 센다.
  const all = rows
  rows = all.filter(r => inDays.has(dayOf(r.at)))
  const people = [...new Set(rows.map(r => r.who))].sort()
  // 설치 수와 판별 분포: 설치 id(없으면 사람)마다 마지막으로 보낸 판 하나.
  const lastV = new Map<string, string>()
  for (const r of rows) if (typeof r.fields.v === 'string') lastV.set(r.iid ?? `who:${r.who}`, r.fields.v)
  const installsByVersion: Record<string, number> = {}
  for (const v of lastV.values()) bump(installsByVersion, v)
  const named = [...new Set(rows.filter(r => r.named).map(r => r.who))].sort()
  const perDay = <T>(make: () => T) => Object.fromEntries(days.map(d => [d, make()])) as Record<string, T>

  // ── 할 일(사람 결정 요청) ──
  const tasks = new Map<string, Task>()
  const activeDays = new Map<string, Set<string>>()
  for (const r of all) {
    const d = dayOf(r.at)
    if (!activeDays.has(r.who)) activeDays.set(r.who, new Set())
    if (inDays.has(d)) activeDays.get(r.who)!.add(d)
    if (r.type !== 'task' || typeof r.fields.task !== 'string') continue
    const id = `${r.who}:${r.fields.task}`
    const t = tasks.get(id) ?? { who: r.who, dismissed: 0, reminders: 0, f: {} }
    tasks.set(id, t)
    const at = Date.parse(r.at)
    const what = r.fields.what
    if (what === 'created') (t.created = at), (t.day = d), (t.f = r.fields)
    else if (what === 'answered') (t.answered = at), (t.how = String(r.fields.how ?? 'answered')), (t.opened = r.fields.opened_source === true)
    else if (what === 'ended') t.ended = true
    else if (what === 'dismissed') t.dismissed++
    else if (what === 'reminded') t.reminders = Math.max(t.reminders, Number(r.fields.reminders ?? 0))
  }
  const stale = { num: 0, den: 0, daily: perDay(() => ({ num: 0, den: 0 })), byPerson: {} as Record<string, { num: number; den: number }> }
  const opened = { num: 0, den: 0, daily: perDay(() => ({ num: 0, den: 0 })), byPerson: {} as Record<string, { num: number; den: number }> }
  const created = { n: 0, daily: perDay(() => 0), byPerson: {} as Record<string, number> }
  const decideMs: number[] = []
  const records = { tasks: 0, assignee: 0, owner: 0, visibility: 0, source: 0 }
  const slot = (m: Record<string, { num: number; den: number }>, k: string) => (m[k] ??= { num: 0, den: 0 })
  for (const t of tasks.values()) {
    if (t.created === undefined || !t.day || !inDays.has(t.day)) continue
    created.n++
    created.daily[t.day]!++
    bump(created.byPerson, t.who)
    records.tasks++
    for (const k of ['assignee', 'owner', 'visibility', 'source'] as const) if (t.f[k] !== undefined) records[k]++
    const answered = t.answered !== undefined && t.how === 'answered'
    if (answered) decideMs.push(t.answered! - t.created)
    // ① 하루 넘게 답하지 않은 비율: 생긴 지 24시간이 지났거나 이미 답한 결정 요청 가운데, 24시간 안에 답하지 않은 것.
    // 「답 안 함(나중에)」은 답한 것으로 치지 않는다. 브릿지가 닫혀 끝난 것은 뺀다.
    const inTime = answered && t.answered! - t.created <= DAY
    if (!(t.ended && !answered) && (inTime || now - t.created >= DAY)) {
      for (const s of [stale, stale.daily[t.day]!, slot(stale.byPerson, t.who)]) (s.den++, inTime || s.num++)
    }
    // ③ 답하기 전에 그 대화의 원문을 연 비율: 답한 결정 요청 가운데, 결정 요청이 생긴 뒤 대화 보기 화면에서 그 대화를 본 것.
    if (answered) for (const s of [opened, opened.daily[t.day]!, slot(opened.byPerson, t.who)]) (s.den++, t.opened && s.num++)
  }
  // ⑤ 하루에 사람에게 온 할 일 수: 사람마다 (기간 안에 생긴 결정 요청 수 ÷ 그 사람의 사건이 하나라도 있던 날 수), 그 평균.
  const perPerson = Object.fromEntries(people.map(p => [p, (activeDays.get(p)?.size ?? 0) ? (created.byPerson[p] ?? 0) / activeDays.get(p)!.size : null]))
  const rates = Object.values(perPerson).filter((v): v is number => v !== null)

  // ── 그 밖의 사건 ──
  const grasp: number[] = []
  const graspDaily = perDay(() => [] as number[])
  const graspBy: Record<string, number[]> = {}
  const decided = { human: 0, ai: 0, daily: perDay(() => ({ human: 0, ai: 0 })) }
  const usage = perDay(() => ({ questions: 0, answers: 0, notes: 0, agreements: 0, handoffs: 0, received: 0, sessions: 0, bridges: 0, connections: 0 }))
  const sessions = perDay(() => new Set<string>())
  const delays = { ai_read: [] as number[], human_seen: [] as number[] }
  const downMs: number[] = []
  const pain = new Map<string, { n: number; daily: Record<string, number>; detail: Record<string, number>; people: Set<string> }>()
  const hurt = (key: string, r: Row, n: number, detail?: unknown) => {
    const p = pain.get(key) ?? { n: 0, daily: perDay(() => 0), detail: {}, people: new Set<string>() }
    pain.set(key, p)
    p.n += n
    const d = dayOf(r.at)
    if (d in p.daily) p.daily[d]! += n
    if (typeof detail === 'string') bump(p.detail, detail, n)
    p.people.add(r.who)
  }
  const errs = new Map<string, { n: number; people: Set<string>; versions: Set<string>; first: string; last: string; name?: unknown; where?: unknown; msg?: unknown; stack?: unknown; fatal: boolean }>()
  const errDaily = perDay(() => 0)
  const errByVersion: Record<string, number> = {}
  const reports: Record<string, unknown>[] = []
  const versions: Record<string, string> = {}

  for (const r of rows) {
    const f = r.fields
    const d = dayOf(r.at)
    const n = r.n || 1
    if (typeof f.v === 'string') versions[r.who] = f.v
    if (r.type === 'report') reports.push({ at: r.at, who: r.who, kind: f.kind, text: f.text, screen: f.screen, via: f.via, v: f.v, app: f.app })
    if (r.type === 'error' && typeof f.fp === 'string') {
      const g = errs.get(f.fp) ?? { n: 0, people: new Set<string>(), versions: new Set<string>(), first: r.at, last: r.at, fatal: false }
      errs.set(f.fp, g)
      g.n += n
      g.people.add(r.who)
      if (typeof f.v === 'string') g.versions.add(f.v), bump(errByVersion, f.v, n)
      if (r.at < g.first) g.first = r.at
      if (r.at > g.last) g.last = r.at
      g.name ??= f.name
      g.where ??= f.where
      g.msg ??= f.msg
      g.stack ??= f.stack
      g.fatal ||= f.fatal === true
      if (d in errDaily) errDaily[d]! += n
    }
    if (!inDays.has(d)) continue
    const u = usage[d]!
    if (typeof f.sid === 'string') sessions[d]!.add(`${r.who}:${f.sid}`)
    if (r.type === 'msg') {
      if (f.dir === 'in') u.received += n
      else if (f.kind === 'question') u.questions += n
      else if (f.kind === 'answer') u.answers += n
      else if (f.kind === 'note') u.notes += n
      else if (f.kind === 'agreement') u.agreements += n
      else if (f.kind === 'handoff') u.handoffs += n
      // 문제 5: 보낸 답 가운데 사람이 정한 것과 AI가 스스로 답한 것. 「답 안 함」은 뺀다.
      if (f.dir === 'out' && f.kind === 'answer' && f.declined !== true) {
        const who = f.by === 'human' ? 'human' : 'ai'
        decided[who] += n
        decided.daily[d]![who] += n
      }
    } else if (r.type === 'bridge' && f.what === 'opened') u.bridges += n
    else if (r.type === 'peer' && f.what === 'connected') u.connections += n
    else if (r.type === 'viewer' && f.what === 'first_action' && typeof f.ms === 'number') {
      grasp.push(f.ms)
      graspDaily[d]!.push(f.ms)
      ;(graspBy[r.who] ??= []).push(f.ms)
    } else if (r.type === 'delay' && typeof f.ms === 'number') {
      if (f.stage === 'ai_read') {
        delays.ai_read.push(f.ms)
        if (f.ms >= SLOW_READ_MS) hurt('delay.ai_slow', r, 1)
      } else if (f.stage === 'human_seen') delays.human_seen.push(f.ms)
    } else if (r.type === 'link' && f.what === 'up' && typeof f.ms === 'number') downMs.push(f.ms)
    if (r.type === 'task' && f.what === 'answered' && f.how === 'declined') hurt('task.declined', r, n)
    const wants = PAIN[r.type]
    if (wants && typeof f.what === 'string' && (wants === 'all' || wants.includes(f.what))) hurt(`${r.type}.${f.what}`, r, n, f.why ?? f.kind ?? f.tool ?? f.how ?? f.action ?? f.reason)
  }
  for (const d of days) usage[d]!.sessions = sessions[d]!.size
  const allTime = new Map(groups.map(g => [g.fp, g]))
  const totals = Object.fromEntries(Object.keys(usage[days[0]!]!).map(k => [k, days.reduce((s, d) => s + (usage[d]! as Record<string, number>)[k]!, 0)]))

  return {
    generated: new Date(now).toISOString(),
    last: opts.lastId ?? 0,
    days,
    people,
    named,
    installs: { n: new Set(rows.map(r => r.iid ?? `who:${r.who}`)).size, anonymous: new Set(rows.filter(r => !r.named).map(r => r.iid)).size, byVersion: installsByVersion },
    versions,
    events: rows.length,
    prd: {
      stale: { value: ratio(stale.num, stale.den), target: 0.1, ...stale },
      grasp: { median_ms: median(grasp), target_ms: 30_000, n: grasp.length, within: ratio(grasp.filter(x => x <= 30_000).length, grasp.length), daily: Object.fromEntries(days.map(d => [d, median(graspDaily[d]!)])), byPerson: Object.fromEntries(Object.entries(graspBy).map(([k, v]) => [k, median(v)])) },
      opened: { value: ratio(opened.num, opened.den), target: 0.3, ...opened },
      edited: { available: false },
      perDay: { value: rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : null, n: created.n, daily: created.daily, byPerson: perPerson },
      decided: { value: ratio(decided.human, decided.human + decided.ai), ...decided },
    },
    usage: { daily: usage, totals, decide_ms: median(decideMs), ai_read_ms: median(delays.ai_read), human_seen_ms: median(delays.human_seen), down_ms: median(downMs) },
    records,
    pain: [...pain].map(([key, p]) => ({ key, n: p.n, people: p.people.size, daily: p.daily, detail: p.detail })).sort((a, b) => b.n - a.n),
    reports: reports.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 200),
    errors: {
      daily: errDaily,
      byVersion: errByVersion,
      groups: [...errs]
        .map(([fp, g]) => {
          const first = allTime.get(fp)?.first_seen ?? g.first
          return { fp, name: g.name, where: g.where, msg: g.msg, stack: g.stack, fatal: g.fatal, n: g.n, people: g.people.size, versions: [...g.versions].sort(), first, last: g.last, first_v: allTime.get(fp)?.first_v, total: allTime.get(fp)?.count ?? g.n, isNew: now - Date.parse(first) <= NEW_ERROR_MS }
        })
        .sort((a, b) => Number(b.isNew) - Number(a.isNew) || b.n - a.n),
    },
  }
}
export type Summary = ReturnType<typeof summarize>
