import { CONV_BINS, SURVEY, WIDTHS } from '../src/metrics-schema'
import type { Row } from './store'

// 0.30.0 부터 모으는 사건으로 세는 것(2026-12-29): 추천 답을 어떻게 보냈나, 「사람이 봄」과 사람의 입력, AI 가 답한 대화를 사람이 열어 봄,
// 화면의 모습 · 따라가기 · 끊김 · 찾기 · 열었다가 그냥 닫음 · 머문 시간, 접근키를 만들고 쓴 것, 켜 둔 세션 수, 한 물음의 답,
// 그리고 지금까지의 사건으로 세는 「처음 쓴 뒤 일주일 안에 다시 씀」. 묶는 단위는 설치(무작위 설치 id)다.
// 여기의 계산이 대시보드(metrics/dashboard/app.js 의 DEFS)에 적힌 정의다.

const DAY = 24 * 60 * 60_000
const WEEK = 7 * DAY
const median = (xs: number[]) => {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2)
}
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
const counts = <K extends string>(keys: readonly K[]) => Object.fromEntries(keys.map(k => [k, new Count()])) as Record<K, Count>
const outs = <K extends string>(c: Record<K, Count>) => Object.fromEntries(Object.entries<Count>(c).map(([k, v]) => [k, v.out])) as Record<K, { n: number; installs: number }>

export const DRAFT_USES = ['kept', 'edited', 'rewritten', 'option', 'unknown', 'no_draft'] as const
export const SEEN_THEN = ['seen_then_1s', 'seen_then_10s', 'seen_then_1m', 'seen_then_10m', 'seen_then_more'] as const
export const FOLLOW_BACK = ['follow_back_3s', 'follow_back_10s', 'follow_back_60s'] as const
export const PANELS = ['key_issue', 'rename', 'new_conv', 'report'] as const
export const KEY_KINDS = ['group', 'private', 'fixed'] as const
// 접근키를 만든 때부터 쓰인 때까지를 나누는 구간(밀리초). 마지막 칸은 「그 뒤」다.
export const KEY_BINS = [60_000, 10 * 60_000, 60 * 60_000, DAY] as const
export const SESSION_BINS = ['1', '2~3', '4~6', '7+'] as const
const sessionBin = (n: number) => (n <= 1 ? 0 : n <= 3 ? 1 : n <= 6 ? 2 : 3)
// 하루에 화면이 앞에 있던 시간(분)을 나누는 구간. 마지막 칸은 「그 뒤」다.
export const VISIT_BINS = [5, 15, 60, 180] as const
// 접근키를 만든 설치가 「처음 쓰는 설치」인 동안: 그 설치의 첫 사건부터 이만큼.
export const FRESH_MS = WEEK
const APP_SLOTS = ['claude', 'codex', 'antigravity', 'gemini', 'other'] as const
const bin = (bins: readonly number[], v: number) => {
  const i = bins.findIndex(b => v < b)
  return i < 0 ? bins.length : i
}

// activity: 설치 · 날(한국 시간)마다 사건이 있었는지와, 그날 「쓴」 것이 있었는지(used). 전체 기간에서 읽는다.
export type Activity = { who: string; day: string; used: boolean }

export function more(all: Row[], opts: { now: number; inPeriod: (at: number) => boolean; dayOf: (at: number) => string; days: string[]; binOf: (at: number) => string; firsts?: Record<string, string>; activity?: Activity[]; surveys?: Row[] }) {
  const { now, inPeriod, dayOf } = opts
  const rows = [...all].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id - b.id))
  const firstOf = (who: string) => (opts.firsts?.[who] !== undefined ? Date.parse(opts.firsts[who]!) : undefined)
  const isFresh = (who: string, at: number) => {
    const f = firstOf(who)
    return f !== undefined && at - f < FRESH_MS
  }
  const draft = { all: counts(DRAFT_USES), fresh: counts(DRAFT_USES), old: counts(DRAFT_USES), apps: new Map<string, Record<(typeof DRAFT_USES)[number], Count>>() }
  const key = counts(['open_conv', 'open_ai_answered', 'follow_jump', ...FOLLOW_BACK, 'live_lost', 'find', 'seen_active', 'seen_idle', ...SEEN_THEN, ...PANELS.flatMap(p => [`${p}_open`, `${p}_idle`])] as string[])
  const aiOpenDaily: Record<string, { ai: number; other: number }> = Object.fromEntries(opts.days.map(d => [d, { ai: 0, other: 0 }]))
  const opensOfDay = new Map<string, { ai: number; other: number }>()
  const sessionsOfDay = new Map<string, Set<string>>()
  const firstInput = { c: new Count(), ms: [] as number[], by: { click: 0, wheel: 0, key: 0 } as Record<string, number> }
  const lastState = new Map<string, Record<string, unknown>>()
  const widths = counts(WIDTHS)
  const visits = { c: new Count(), perDay: new Map<string, number>() }
  const keys = Object.fromEntries((['all', 'fresh', 'old'] as const).map(g => [g, Object.fromEntries(KEY_KINDS.map(k => [k, { made: new Count(), used: new Count(), dropped: new Count(), bins: KEY_BINS.map(() => 0).concat(0), ms: [] as number[] }]))])) as Record<'all' | 'fresh' | 'old', Record<(typeof KEY_KINDS)[number], { made: Count; used: Count; dropped: Count; bins: number[]; ms: number[] }>>
  const live = { c: new Count(), bins: SESSION_BINS.map(() => 0), maxBy: new Map<string, number>(), apps: Object.fromEntries(APP_SLOTS.map(a => [a, 0])) as Record<string, number> }
  const survey = { shown: new Set<string>(), closed: new Set<string>(), answer: new Map<string, string>() }
  // 한 물음의 답은 기간과 상관없이 설치의 마지막 답을 센다(한 설치에 한 번뿐인 물음이다). surveys: 전체 기간의 그 사건들. 없으면(시험) 받은 행에서 찾는다.
  for (const r of opts.surveys ?? rows) {
    const f = r.fields as Record<string, unknown>
    if (r.type !== 'survey') continue
    if (f.what === 'shown') survey.shown.add(r.who)
    else if (f.what === 'closed') survey.closed.add(r.who)
    else if (f.what === 'answered' && typeof f.choice === 'string') survey.answer.set(r.who, f.choice)
  }
  for (const r of rows) {
    const f = r.fields as Record<string, unknown>
    const at = Date.parse(r.at)
    const n = r.n || 1
    if (!inPeriod(at)) continue
    const dayKey = `${r.who}:${dayOf(at)}`
    if (typeof f.sid === 'string') {
      if (!sessionsOfDay.has(dayKey)) sessionsOfDay.set(dayKey, new Set())
      sessionsOfDay.get(dayKey)!.add(f.sid)
    }
    if (r.type === 'task' && f.what === 'answered' && f.how === 'answered' && (f.surface === 'window' || f.surface === 'web')) {
      const use = (DRAFT_USES as readonly string[]).includes(String(f.draft_use)) ? (f.draft_use as (typeof DRAFT_USES)[number]) : f.has_draft === true ? 'unknown' : 'no_draft'
      draft.all[use].add(r.who)
      draft[isFresh(r.who, at) ? 'fresh' : 'old'][use].add(r.who)
      const app = typeof f.app === 'string' ? f.app : ''
      if (!draft.apps.has(app)) draft.apps.set(app, counts(DRAFT_USES))
      draft.apps.get(app)![use].add(r.who)
    } else if (r.type === 'viewer' && f.what === 'count' && typeof f.key === 'string' && key[f.key]) {
      key[f.key]!.add(r.who, n)
      if (f.key === 'open_ai_answered' || f.key === 'open_conv') {
        const d = opts.binOf(at), which = f.key === 'open_ai_answered' ? 'ai' : 'other'
        if (aiOpenDaily[d]) aiOpenDaily[d]![which] += n
        const o = opensOfDay.get(dayKey) ?? { ai: 0, other: 0 }
        opensOfDay.set(dayKey, o)
        o[which] += n
      }
    } else if (r.type === 'viewer' && f.what === 'first_input' && typeof f.ms === 'number') {
      firstInput.c.add(r.who)
      firstInput.ms.push(f.ms)
      if (typeof f.input === 'string' && f.input in firstInput.by) firstInput.by[f.input]!++
    } else if (r.type === 'viewer' && f.what === 'state') {
      lastState.set(r.who, f)
      if (typeof f.width === 'string' && f.width in widths) widths[f.width as (typeof WIDTHS)[number]].add(r.who)
    } else if (r.type === 'viewer' && f.what === 'visit' && typeof f.min === 'number') {
      visits.c.add(r.who)
      visits.perDay.set(dayKey, (visits.perDay.get(dayKey) ?? 0) + f.min)
    } else if (r.type === 'key' && typeof f.kind === 'string' && f.kind in keys.all) {
      for (const g of ['all', isFresh(r.who, at) ? 'fresh' : 'old'] as const) {
        const k = keys[g][f.kind as (typeof KEY_KINDS)[number]]
        if (f.what === 'made') k.made.add(r.who, n)
        else if (f.what === 'dropped') k.dropped.add(r.who, n)
        else if (f.what === 'used') {
          k.used.add(r.who, n)
          if (typeof f.ms === 'number') {
            k.bins[bin(KEY_BINS, f.ms)]!++
            k.ms.push(f.ms)
          }
        }
      }
    } else if (r.type === 'install' && f.what === 'sessions' && typeof f.sessions === 'number') {
      live.c.add(r.who)
      live.bins[sessionBin(f.sessions)]!++
      live.maxBy.set(r.who, Math.max(live.maxBy.get(r.who) ?? 0, f.sessions))
      for (const a of APP_SLOTS) if (typeof f[a] === 'number') live.apps[a] = live.apps[a]! + (f[a] as number)
    }
  }
  // 그날 쓴 세션 수별로: 사람이 연 대화 가운데 AI 가 답해 둔 것.
  const openBySessions = SESSION_BINS.map(() => ({ ai: 0, other: 0, install_days: 0 }))
  for (const [k, o] of opensOfDay) {
    const b = openBySessions[sessionBin(sessionsOfDay.get(k)?.size ?? 1)]!
    b.ai += o.ai
    b.other += o.other
    b.install_days++
  }
  // 화면의 모습은 설치마다 기간 안의 마지막 것을 센다.
  const settings = { installs: lastState.size, follow_on: 0, follow_off: 0, motion_on: 0, motion_off: 0, convs: Object.fromEntries(CONV_BINS.map(b => [b, 0])) as Record<string, number> }
  for (const f of lastState.values()) {
    if (f.follow === true) settings.follow_on++
    else if (f.follow === false) settings.follow_off++
    if (f.motion === true) settings.motion_on++
    else if (f.motion === false) settings.motion_off++
    if (typeof f.convs === 'string' && f.convs in settings.convs) settings.convs[f.convs]!++
  }
  const visitBins = VISIT_BINS.map(() => 0).concat(0)
  for (const min of visits.perDay.values()) visitBins[bin(VISIT_BINS, min)]!++
  const maxBins = SESSION_BINS.map(() => 0)
  for (const m of live.maxBy.values()) maxBins[sessionBin(m)]!++
  const keyOut = (g: 'all' | 'fresh' | 'old') => KEY_KINDS.map(k => ({ kind: k, made: keys[g][k].made.out, used: keys[g][k].used.out, dropped: keys[g][k].dropped.out, bins: keys[g][k].bins, median_ms: median(keys[g][k].ms) }))
  const choice = Object.fromEntries(SURVEY.choices.map(c => [c.key, 0])) as Record<string, number>
  for (const c of survey.answer.values()) if (c in choice) choice[c]!++
  const idleThen = SEEN_THEN.reduce((s, k) => s + key[k]!.n, 0)
  return {
    draft: { all: outs(draft.all), fresh: outs(draft.fresh), old: outs(draft.old), by_app: [...draft.apps].map(([app, c]) => ({ app, ...outs(c) })).sort((a, b) => (a.app < b.app ? -1 : 1)) },
    seen: { active: key.seen_active!.out, idle: key.seen_idle!.out, then: SEEN_THEN.map(k => key[k]!.n), never: Math.max(0, key.seen_idle!.n - idleThen), first_input: { ...firstInput.c.out, median_ms: median(firstInput.ms), by: firstInput.by } },
    ai_opened: { ai: key.open_ai_answered!.out, other: key.open_conv!.out, daily: aiOpenDaily, by_sessions: openBySessions },
    settings,
    widths: outs(widths),
    follow: { jump: key.follow_jump!.out, back: FOLLOW_BACK.map(k => key[k]!.n) },
    live_lost: key.live_lost!.out,
    find: key.find!.out,
    panels: PANELS.map(p => ({ key: p, open: key[`${p}_open`]!.out, idle: key[`${p}_idle`]!.out })),
    visits: { ...visits.c.out, install_days: visits.perDay.size, bins: visitBins, per_day_median: median([...visits.perDay.values()]) },
    keys: { all: keyOut('all'), fresh: keyOut('fresh'), old: keyOut('old') },
    sessions_now: { samples: live.c.out, bins: live.bins, max_by_install: maxBins, apps: live.apps },
    survey: { q: SURVEY.q, shown: survey.shown.size, answered: survey.answer.size, closed: survey.closed.size, choices: SURVEY.choices.map(c => ({ key: c.key, label: c.label, installs: choice[c.key]! })) },
    retention: retention(opts.activity ?? [], now, dayOf),
  }
}

// 처음 쓴 뒤 일주일 안에 다시 쓴 설치. 처음 쓴 주(월요일부터)별로 본다.
// 「다시」는 첫 날 다음 날부터 7일째까지다. 켜짐: 그 사이에 사건이 하나라도 있었다. 씀: 그 사이에 글을 주고받았거나, 화면을 열었거나, 결정했거나, 새로 연결했다.
// 수집을 시작한 날(가장 이른 날)에 처음 보인 설치는 그 전부터 쓰던 것일 수 있어 뺀다. 7일이 아직 다 지나지 않은 설치는 「아직 모름」이다.
function retention(activity: Activity[], now: number, dayOf: (at: number) => string) {
  const days = new Map<string, Map<string, boolean>>()
  for (const a of activity) {
    if (!days.has(a.who)) days.set(a.who, new Map())
    const m = days.get(a.who)!
    m.set(a.day, (m.get(a.day) ?? false) || a.used)
  }
  const start = [...days.values()].flatMap(m => [...m.keys()]).sort()[0]
  const at = (day: string) => Date.parse(`${day}T00:00:00Z`)
  const today = at(dayOf(now))
  const weeks = new Map<string, { installs: number; known: number; back: number; back_used: number; pending: number }>()
  let old = 0
  for (const m of days.values()) {
    const first = [...m.keys()].sort()[0]!
    if (first === start) {
      old++
      continue
    }
    const t0 = at(first)
    const monday = new Date(t0 - ((new Date(t0).getUTCDay() + 6) % 7) * DAY).toISOString().slice(0, 10)
    const w = weeks.get(monday) ?? { installs: 0, known: 0, back: 0, back_used: 0, pending: 0 }
    weeks.set(monday, w)
    w.installs++
    const later = [...m].filter(([d]) => at(d) > t0 && at(d) <= t0 + WEEK)
    const back = later.length > 0, used = later.some(([, u]) => u)
    // 7일째 날이 다 지나야 「다시 쓰지 않았다」를 안다. 이미 다시 쓴 것은 그 전에도 안다.
    if (today > t0 + WEEK) w.known++
    else if (!used) w.pending++
    if (back) w.back++
    if (used) w.back_used++
  }
  return { start: start ?? null, old_installs: old, weeks: [...weeks].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([week, w]) => ({ week, ...w })) }
}
