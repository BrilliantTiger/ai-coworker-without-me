import type { Activity } from './more'
import type { Row } from './store'

// 요약의 「설치」 묶음: 전체 설치, 쓴 설치, 신규 설치, 업데이트(판 올림), 판마다의 설치.
// 묶는 단위는 설치(무작위 설치 id)다. 설치 id 는 컴퓨터 계정의 coworker 홈에 한 번 만들고 판을 올려도 그대로다.
// 새로 모으는 것은 없다. 사건마다 이미 실려 오는 판(v)과 때로만 센다. 여기의 계산이 대시보드(metrics/dashboard/app.js 의 DEFS.installs)에 적힌 정의다.
//   신규 설치 = 그 설치의 첫 사건이 고른 기간 안에 왔다.
//   업데이트 = 그 설치가 전에 보낸 어느 판보다도 높은 판의 사건을 처음 보냈다. 「설치 × 판」의 첫 등장으로 세므로,
//             옛 판 세션이 남아 두 판의 사건이 번갈아 와도 한 번이다. 설치의 첫 판은 신규이지 업데이트가 아니다.
//   지금 이 판 = 그 설치가 보낸 가장 높은 판(옛 판 세션이 옛 판 사건을 계속 보내도 깔린 것은 가장 높은 판이다).
// 판은 숫자로 견준다(0.9.0 < 0.10.0). major.minor.fix 꼴이 아닌 판은 견주지 않고 「알 수 없는 판」('')으로 따로 센다.

// 설치 × 판마다: 그 판으로 보낸 사건의 처음과 마지막 때, 건수. 전체 기간에서 읽는다. 판이 없는 사건은 v 가 ''.
export type VersionSeen = { who: string; v: string; first: string; last: string; n: number }

const DAY = 24 * 60 * 60_000
// 「최근」: 지금부터 이만큼 안에 사건이 왔다.
export const RECENT_MS = 7 * DAY
// 새 판의 첫 사건 뒤로 이보다 오래 옛 판의 사건이 이어지면 옛 판 세션이 남아 도는 것으로 어림한다.
export const LINGER_MS = DAY

type Version = readonly [number, number, number]
export const parseVersion = (v: string): Version | undefined => {
  const m = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(v)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined
}
export const compareVersions = (a: Version, b: Version) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
const byVersionDesc = (a: string, b: string) => {
  const x = parseVersion(a), y = parseVersion(b)
  return x && y ? compareVersions(y, x) : x ? -1 : y ? 1 : a < b ? -1 : a > b ? 1 : 0
}

// 받은 행에서 「설치 × 판」을 만든다(메모리 저장소와, 저장소 없이 부르는 시험이 쓴다).
export function versionsSeen(rows: Row[]): VersionSeen[] {
  const out = new Map<string, VersionSeen>()
  for (const r of rows) {
    const v = typeof r.fields.v === 'string' ? r.fields.v : ''
    const k = `${r.who}\n${v}`
    const s = out.get(k)
    if (!s) out.set(k, { who: r.who, v, first: r.at, last: r.at, n: 1 })
    else (s.n++, r.at < s.first && (s.first = r.at), r.at > s.last && (s.last = r.at))
  }
  return [...out.values()]
}

export function installs(seen: VersionSeen[], activity: Activity[], opts: { now: number; days: string[]; inPeriod: (day: string) => boolean; binOf: (day: string) => string; dayOf: (at: string | number) => string }) {
  const { now, inPeriod, binOf, dayOf } = opts
  const daily = Object.fromEntries(opts.days.map(d => [d, { new: 0, upgraded: 0, upgrades: 0, used: 0 }]))
  const sets = Object.fromEntries(opts.days.map(d => [d, { upgraded: new Set<string>(), used: new Set<string>() }]))
  // 설치 id 가 없는 행은 설치로 세지 않는다. 몇 건인지만 낸다.
  let noIid = 0
  const per = new Map<string, VersionSeen[]>()
  for (const s of seen) {
    if (s.who === 'none') noIid += s.n
    else per.set(s.who, [...(per.get(s.who) ?? []), s])
  }
  const table = new Map<string, { v: string; new: number; new_in: number; up: number; up_in: number; now: number; recent: number }>()
  const slot = (v: string) => {
    if (!table.has(v)) table.set(v, { v, new: 0, new_in: 0, up: 0, up_in: 0, now: 0, recent: 0 })
    return table.get(v)!
  }
  const paths = new Map<string, { from: string; to: string; n: number; total: number; first: string; last: string }>()
  const fresh = new Set<string>(), upgraded = new Set<string>(), downgraded = new Set<string>(), odd = new Set<string>(), oddNames = new Set<string>()
  const topOf = new Map<string, string>()
  let upgrades = 0, downgrades = 0, oddEvents = 0, lingering = 0, firstAt: string | undefined
  for (const [who, list] of per) {
    list.sort((a, b) => (a.first < b.first ? -1 : a.first > b.first ? 1 : byVersionDesc(b.v, a.v)))
    const first = list[0]!
    const last = list.reduce((m, s) => (s.last > m ? s.last : m), first.last)
    const recent = now - Date.parse(last) <= RECENT_MS
    if (firstAt === undefined || first.first < firstAt) firstAt = first.first
    const firstDay = dayOf(first.first)
    const startV = parseVersion(first.v) ? first.v : ''
    slot(startV).new++
    if (inPeriod(firstDay)) {
      fresh.add(who)
      slot(startV).new_in++
      daily[binOf(firstDay)]!.new++
    }
    let top: { v: string; k: Version } | undefined
    const known: { k: Version; first: number; last: number }[] = []
    for (const s of list) {
      const k = parseVersion(s.v)
      if (!k) {
        odd.add(who)
        oddEvents += s.n
        if (oddNames.size < 10) oddNames.add(s.v.slice(0, 24))
        continue
      }
      known.push({ k, first: Date.parse(s.first), last: Date.parse(s.last) })
      if (!top) top = { v: s.v, k }
      else if (compareVersions(k, top.k) > 0) {
        const day = dayOf(s.first), inside = inPeriod(day)
        const key = `${top.v} → ${s.v}`
        const p = paths.get(key) ?? { from: top.v, to: s.v, n: 0, total: 0, first: s.first, last: s.first }
        paths.set(key, p)
        p.total++
        if (s.first < p.first) p.first = s.first
        if (s.first > p.last) p.last = s.first
        slot(s.v).up++
        if (inside) {
          p.n++
          upgrades++
          upgraded.add(who)
          slot(s.v).up_in++
          const bin = binOf(day)
          daily[bin]!.upgrades++
          sets[bin]!.upgraded.add(who)
        }
        top = { v: s.v, k }
      } else if (compareVersions(k, top.k) < 0 && inPeriod(dayOf(s.first))) {
        // 가장 높던 판보다 낮은 판이 그 뒤에 처음 보였다: 판을 내렸거나, 같은 계정의 다른 AI 도구에 옛 판이 깔려 있다.
        downgrades++
        downgraded.add(who)
      }
    }
    const now_ = slot(top?.v ?? '')
    now_.now++
    if (recent) now_.recent++
    topOf.set(who, top?.v ?? '')
    if (known.some(a => known.some(b => compareVersions(a.k, b.k) < 0 && a.last > b.first + LINGER_MS))) lingering++
  }
  const used = new Set<string>()
  for (const a of activity) {
    if (a.who === 'none' || !inPeriod(a.day)) continue
    used.add(a.who)
    sets[binOf(a.day)]!.used.add(a.who)
  }
  for (const d of opts.days) (daily[d]!.upgraded = sets[d]!.upgraded.size), (daily[d]!.used = sets[d]!.used.size)
  const versions = [...table.values()].sort((a, b) => byVersionDesc(a.v, b.v))
  const latest = versions.find(x => parseVersion(x.v))?.v ?? null
  const behind = versions.filter(x => x.v !== latest && parseVersion(x.v))
  // 기간 안에 쓴 설치를, 그 설치가 보낸 가장 높은 판으로 나눈 것(옛 화면이 읽는 칸).
  const byVersion: Record<string, number> = {}
  for (const who of used) byVersion[topOf.get(who) ?? ''] = (byVersion[topOf.get(who) ?? ''] ?? 0) + 1
  return {
    total: per.size,
    used: used.size,
    new: fresh.size,
    upgraded: { installs: upgraded.size, n: upgrades },
    downgraded: { installs: downgraded.size, n: downgrades },
    // 전체 기간. versions: 그런 판의 글자(열 개까지).
    unknown: { installs: odd.size, events: oddEvents, versions: [...oddNames].sort() },
    no_iid: noIid,
    first_at: firstAt ?? null,
    daily,
    latest,
    behind: { installs: behind.reduce((s, x) => s + x.now, 0), recent: behind.reduce((s, x) => s + x.recent, 0) },
    versions,
    paths: [...paths.values()].sort((a, b) => byVersionDesc(a.to, b.to) || byVersionDesc(a.from, b.from)),
    lingering,
    byVersion,
  }
}
