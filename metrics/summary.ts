import { FEATURES } from './features'
import type { ErrorGroup, Row } from './store'
import { why } from './why'
import { more, type Activity } from './more'
import { installs as countInstalls, versionsSeen, type VersionSeen } from './installs'

// 대시보드가 그리는 집계. 사건 행에서 그때그때 센다. 사람을 가리는 이름은 없다: 묶는 단위는 설치(무작위 설치 id)다.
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

// 날이 이보다 많으면 날마다 그래프를 주 단위(월요일부터)로 묶는다.
export const WEEKLY_OVER = 120
const dayStart = (day: string) => Date.parse(`${day}T00:00:00+09:00`)
// 그 날이 든 주의 월요일.
const weekOf = (day: string) => {
  const t = dayStart(day)
  return dayOf(t - ((new Date(t + KST).getUTCDay() + 6) % 7) * DAY)
}

// 기간: days(오늘까지 며칠) 또는 from ~ to(둘 다 그날을 포함한다. 한국 시간의 날).
export function summarize(rows: Row[], groups: ErrorGroup[], opts: { days?: number; from?: string; to?: string; now?: number; lastId?: number; truncated?: boolean; firsts?: Record<string, string>; activity?: Activity[]; surveys?: Row[]; versions?: VersionSeen[] }) {
  const now = opts.now ?? Date.now()
  const to = opts.to ?? dayOf(now)
  const asked = opts.from ?? dayOf(dayStart(to) - ((opts.days ?? 14) - 1) * DAY)
  const from = asked > to ? to : asked
  const realDays: string[] = []
  for (let t = dayStart(from); t <= dayStart(to); t += DAY) realDays.push(dayOf(t))
  const inDays = new Set(realDays)
  const weekly = realDays.length > WEEKLY_OVER
  // 그래프의 한 칸: 날, 또는 주(기간의 첫 주는 기간의 첫날부터다). 기간 밖의 날은 칸이 없다('').
  const binOf = (day: string) => (!inDays.has(day) ? '' : !weekly ? day : weekOf(day) < from ? from : weekOf(day))
  const days = weekly ? [...new Set(realDays.map(binOf))] : realDays
  const bins = new Set(days)
  // 하루 넘긴 결정을 세려고 기간보다 하루 앞의 행까지 받는다(all). 그 밖의 숫자는 기간 안의 행(rows)만 센다.
  const all = rows
  rows = all.filter(r => inDays.has(dayOf(r.at)))
  const installs = [...new Set(rows.map(r => r.who))].sort()
  // 「설치」 묶음(metrics/installs.ts): 전체 기간의 「설치 × 판」과 「설치 · 날」로 센다. 둘이 없으면(시험) 받은 행에서 만든다.
  const activityOf = () => [...new Map(all.map(r => [`${r.who}:${dayOf(r.at)}`, { who: r.who, day: dayOf(r.at), used: false }])).values()]
  const counted = countInstalls(opts.versions ?? versionsSeen(all), opts.activity ?? activityOf(), { now, days, inPeriod: day => inDays.has(day), binOf, dayOf })
  // 참고: 「새 판」 사건(coworker 앱이 스스로 새 판을 받아 바꿀 때만 나온다). 기간 안의 건수와 설치.
  const updateEvents = { installed: new Set<string>(), rejected: new Set<string>(), install_failed: new Set<string>() }
  const updateCounts = { installed: 0, rejected: 0, install_failed: 0 }
  const perDay = <T>(make: () => T) => Object.fromEntries(days.map(d => [d, make()])) as Record<string, T>

  // ── 할 일(사람 결정 요청) ──
  const tasks = new Map<string, Task>()
  const activeDays = new Map<string, Set<string>>()
  for (const r of all) {
    const d0 = dayOf(r.at), d = binOf(d0)
    if (!activeDays.has(r.who)) activeDays.set(r.who, new Set())
    if (inDays.has(d0)) activeDays.get(r.who)!.add(d0)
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
  const stale = { num: 0, den: 0, daily: perDay(() => ({ num: 0, den: 0 })), byInstall: {} as Record<string, { num: number; den: number }> }
  const opened = { num: 0, den: 0, daily: perDay(() => ({ num: 0, den: 0 })), byInstall: {} as Record<string, { num: number; den: number }> }
  const created = { n: 0, daily: perDay(() => 0), byInstall: {} as Record<string, number> }
  const decideMs: number[] = []
  const records = { tasks: 0, assignee: 0, owner: 0, visibility: 0, source: 0 }
  const slot = (m: Record<string, { num: number; den: number }>, k: string) => (m[k] ??= { num: 0, den: 0 })
  for (const t of tasks.values()) {
    if (t.created === undefined || !t.day || !bins.has(t.day)) continue
    created.n++
    created.daily[t.day]!++
    bump(created.byInstall, t.who)
    records.tasks++
    for (const k of ['assignee', 'owner', 'visibility', 'source'] as const) if (t.f[k] !== undefined) records[k]++
    const answered = t.answered !== undefined && t.how === 'answered'
    if (answered) decideMs.push(t.answered! - t.created)
    // ① 하루 넘게 답하지 않은 비율: 생긴 지 24시간이 지났거나 이미 답한 결정 요청 가운데, 24시간 안에 답하지 않은 것.
    // 「답 안 함(나중에)」은 답한 것으로 치지 않는다. 브릿지가 닫혀 끝난 것은 뺀다.
    const inTime = answered && t.answered! - t.created <= DAY
    if (!(t.ended && !answered) && (inTime || now - t.created >= DAY)) {
      for (const s of [stale, stale.daily[t.day]!, slot(stale.byInstall, t.who)]) (s.den++, inTime || s.num++)
    }
    // ③ 답하기 전에 그 대화의 원문을 연 비율: 답한 결정 요청 가운데, 결정 요청이 생긴 뒤 대화 보기 화면에서 그 대화를 본 것.
    if (answered) for (const s of [opened, opened.daily[t.day]!, slot(opened.byInstall, t.who)]) (s.den++, t.opened && s.num++)
  }
  // ⑤ 하루에 사람에게 온 할 일 수: 설치마다 (기간 안에 생긴 결정 요청 수 ÷ 그 설치의 사건이 하나라도 있던 날 수), 그 평균.
  const perPerson = Object.fromEntries(installs.map(p => [p, (activeDays.get(p)?.size ?? 0) ? (created.byInstall[p] ?? 0) / activeDays.get(p)!.size : null]))
  const rates = Object.values(perPerson).filter((v): v is number => v !== null)

  // ── 그 밖의 사건 ──
  const grasp: number[] = []
  const graspDaily = perDay(() => [] as number[])
  const graspBy: Record<string, number[]> = {}
  const decided = { human: 0, ai: 0, daily: perDay(() => ({ human: 0, ai: 0 })) }
  const decidedWho = new Set<string>()
  const usage = perDay(() => ({ questions: 0, answers: 0, notes: 0, agreements: 0, handoffs: 0, received: 0, sessions: 0, bridges: 0, connections: 0 }))
  const sessions = perDay(() => new Set<string>())
  const delays = { ai_read: [] as number[], human_seen: [] as number[] }
  const downMs: number[] = []
  const pain = new Map<string, { n: number; daily: Record<string, number>; detail: Record<string, number>; installs: Set<string> }>()
  const hurt = (key: string, r: Row, n: number, detail?: unknown) => {
    const p = pain.get(key) ?? { n: 0, daily: perDay(() => 0), detail: {}, installs: new Set<string>() }
    pain.set(key, p)
    p.n += n
    const d = binOf(dayOf(r.at))
    if (d in p.daily) p.daily[d]! += n
    if (typeof detail === 'string') bump(p.detail, detail, n)
    p.installs.add(r.who)
  }
  const errs = new Map<string, { n: number; installs: Set<string>; versions: Set<string>; first: string; last: string; name?: unknown; where?: unknown; msg?: unknown; stack?: unknown; fatal: boolean }>()
  const errDaily = perDay(() => 0)
  const errByVersion: Record<string, number> = {}
  const reports: Record<string, unknown>[] = []
  // 누가 쓰나(익명): 칸마다 값별 설치 수와 사건 수. 설치는 무작위 설치 id 다. 값이 없는 사건은 「모름」('')으로 센다.
  const WHO = ['country', 'region', 'lang', 'app', 'model', 'effort'] as const
  // 화면 언어: 대화 보기 화면을 연 브라우저의 언어 설정. 화면을 연 사건에만 있다(0.29.0 부터).
  const uiLang = new Map<string, { events: number; installs: Set<string> }>()
  const who = Object.fromEntries(WHO.map(k => [k, new Map<string, { events: number; installs: Set<string> }>()])) as Record<(typeof WHO)[number], Map<string, { events: number; installs: Set<string> }>>
  // 대화 보기 화면의 기능마다 쓴 횟수와 쓴 설치. 한 번도 쓰이지 않은 기능도 0 으로 남는다.
  const uses = new Map(FEATURES.map(x => [x.id as string, { n: 0, installs: new Set<string>(), daily: perDay(() => 0) }]))

  for (const r of rows) {
    const f = r.fields
    const d = binOf(dayOf(r.at))
    const n = r.n || 1
    if (r.type === 'update' && typeof f.what === 'string' && f.what in updateCounts) {
      const what = f.what as keyof typeof updateCounts
      updateCounts[what] += n
      updateEvents[what].add(r.who)
    }
    if (r.type === 'report') reports.push({ id: r.id, at: r.at, iid: r.iid, kind: f.kind, text: f.text, screen: f.screen, via: f.via, v: f.v, app: f.app })
    if (r.type === 'error' && typeof f.fp === 'string') {
      const g = errs.get(f.fp) ?? { n: 0, installs: new Set<string>(), versions: new Set<string>(), first: r.at, last: r.at, fatal: false }
      errs.set(f.fp, g)
      g.n += n
      g.installs.add(r.who)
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
    if (!bins.has(d)) continue
    for (const k of WHO) {
      // 지역은 국가와 함께 적는다(같은 이름의 지역이 여러 나라에 있다).
      const raw = typeof f[k] === 'string' ? (f[k] as string) : ''
      const v = k === 'region' && raw ? `${typeof f.country === 'string' ? f.country : '??'} · ${raw}` : raw
      const x = who[k].get(v) ?? { events: 0, installs: new Set<string>() }
      who[k].set(v, x)
      x.events += n
      x.installs.add(r.who)
    }
    if (r.type === 'viewer' && f.what === 'opened') {
      const v = typeof f.ui_lang === 'string' ? f.ui_lang : ''
      const x = uiLang.get(v) ?? { events: 0, installs: new Set<string>() }
      uiLang.set(v, x)
      x.events += n
      x.installs.add(r.who)
    }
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
        decidedWho.add(r.who)
        decided.daily[d]![who] += n
      }
    } else if (r.type === 'bridge' && f.what === 'opened') u.bridges += n
    else if (r.type === 'peer' && f.what === 'connected') u.connections += n
    else if (r.type === 'viewer' && f.what === 'first_action' && typeof f.ms === 'number') {
      grasp.push(f.ms)
      graspDaily[d]!.push(f.ms)
      ;(graspBy[r.who] ??= []).push(f.ms)
    } else if (r.type === 'viewer' && f.what === 'use' && typeof f.feature === 'string') {
      const x = uses.get(f.feature)
      if (x) (x.n += n), x.installs.add(r.who), (x.daily[d]! += n)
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
    // unit: days 의 한 칸이 하루인지 한 주(그 칸의 날부터 다음 칸 전날까지)인지. truncated: 행이 너무 많아 가장 오래된 쪽이 잘렸다.
    period: { from, to, unit: weekly ? 'week' : 'day', truncated: opts.truncated === true },
    // n: 기간 안에 사건을 보낸 설치. 그 밖은 metrics/installs.ts. byVersion 은 기간 안에 쓴 설치를 그 설치가 보낸 가장 높은 판으로 나눈 것이다.
    installs: { n: installs.length, ...counted, update_events: Object.fromEntries((['installed', 'rejected', 'install_failed'] as const).map(k => [k, { n: updateCounts[k], installs: updateEvents[k].size }])) },
    events: rows.length,
    prd: {
      stale: { value: ratio(stale.num, stale.den), target: 0.1, ...stale, installs: Object.keys(stale.byInstall).length },
      grasp: { median_ms: median(grasp), target_ms: 30_000, n: grasp.length, installs: Object.keys(graspBy).length, within_n: grasp.filter(x => x <= 30_000).length, within: ratio(grasp.filter(x => x <= 30_000).length, grasp.length), daily: Object.fromEntries(days.map(d => [d, median(graspDaily[d]!)])), byInstall: Object.fromEntries(Object.entries(graspBy).map(([k, v]) => [k, median(v)])) },
      opened: { value: ratio(opened.num, opened.den), target: 0.3, ...opened, installs: Object.keys(opened.byInstall).length },
      edited: { available: false },
      perDay: { value: rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : null, n: created.n, daily: created.daily, byInstall: perPerson },
      decided: { value: ratio(decided.human, decided.human + decided.ai), ...decided, installs: decidedWho.size },
    },
    usage: { daily: usage, totals, decide_ms: median(decideMs), ai_read_ms: median(delays.ai_read), human_seen_ms: median(delays.human_seen), down_ms: median(downMs) },
    records,
    segments: Object.fromEntries(WHO.map(k => [k, [...who[k]].map(([value, x]) => ({ value, events: x.events, installs: x.installs.size })).sort((a, b) => b.installs - a.installs || b.events - a.events || (a.value < b.value ? -1 : 1))])),
    ui_lang: [...uiLang].map(([value, x]) => ({ value, events: x.events, installs: x.installs.size })).sort((a, b) => b.installs - a.installs || b.events - a.events || (a.value < b.value ? -1 : 1)),
    // 사람이 왜 답하지 못했나와 그 둘레(metrics/why.ts). 기간 하루 앞의 행까지 보고, 숫자는 기간 안의 것만 센다.
    why: why(all, { now, days, firsts: opts.firsts, inPeriod: at => inDays.has(dayOf(at)), binOf: at => binOf(dayOf(at)), dayOf }),
    // 0.30.0 부터 모으는 것과 다시 쓴 비율(metrics/more.ts).
    more: more(all, { now, days, firsts: opts.firsts, activity: opts.activity, surveys: opts.surveys, inPeriod: at => inDays.has(dayOf(at)), binOf: at => binOf(dayOf(at)), dayOf }),
    features: FEATURES.map(x => ({ ...x, n: uses.get(x.id)!.n, installs: uses.get(x.id)!.installs.size, daily: uses.get(x.id)!.daily })),
    pain: [...pain].map(([key, p]) => ({ key, n: p.n, installs: p.installs.size, daily: p.daily, detail: p.detail })).sort((a, b) => b.n - a.n),
    reports: reports.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 200),
    errors: {
      daily: errDaily,
      byVersion: errByVersion,
      groups: [...errs]
        .map(([fp, g]) => {
          const first = allTime.get(fp)?.first_seen ?? g.first
          return { fp, name: g.name, where: g.where, msg: g.msg, stack: g.stack, fatal: g.fatal, n: g.n, installs: g.installs.size, versions: [...g.versions].sort(), first, last: g.last, first_v: allTime.get(fp)?.first_v, total: allTime.get(fp)?.count ?? g.n, isNew: now - Date.parse(first) <= NEW_ERROR_MS }
        })
        .sort((a, b) => Number(b.isNew) - Number(a.isNew) || b.n - a.n),
    },
  }
}
export type Summary = ReturnType<typeof summarize>
