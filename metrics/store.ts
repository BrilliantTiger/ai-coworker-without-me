import { SQL } from 'bun'
import type { MetricEvent } from '../src/metrics-schema'
import { versionsSeen, type VersionSeen } from './installs'

// 수집 서버가 쓰는 저장소. 실제로는 PostgreSQL(스키마 coworker_metrics)이고, 시험에서는 메모리다.
// 토큰은 대시보드가 읽을 때만 쓴다(kind: read). 쓰는 쪽은 토큰이 없다: 모든 설치가 설치 id 하나로 똑같이 보낸다.
// 예전(0.27.0)에 낸 사람마다의 쓰기 토큰은 DB 에 kind: write 로 남아 있을 수 있으나 어디에도 쓰지 않는다.
export type Token = { id: number; name: string; kind: 'write' | 'read' }
// who: 설치 id(없으면 'none'). 사람을 가리는 이름은 없다. 집계는 이것으로 설치마다 묶는다.
export type Row = { id: number; at: string; who: string; iid?: string; type: string; n: number; fields: MetricEvent }
// 원본 행 하나(대시보드의 원본 데이터 표). 저장된 칸 그대로다.
export type RawRow = { id: number; at: string; iid?: string; v?: string; app?: string; os?: string; type: string; n: number; fields: MetricEvent }
// 원본 행을 고르는 조건. since 이상 until 미만, 새 것(id 가 큰 것)부터 limit 개. before: 이 id 보다 앞의 것(다음 쪽).
export type RawQuery = { since: string; until?: string; test: boolean; type?: string; what?: string; v?: string; iid?: string; fp?: string; eq?: Record<string, string>; before?: number; limit: number }
// eq 로 거를 수 있는 칸(값이 정확히 같은 것).
export const RAW_EQ = ['feature', 'country', 'region', 'lang', 'app', 'model', 'effort'] as const
const whoOf = (iid: string | undefined | null) => iid || 'none'
export type ErrorGroup = { fp: string; name?: string; place?: string; msg?: string; stack?: string; first_seen: string; last_seen: string; first_v?: string; last_v?: string; count: number }
export type Stored = MetricEvent & { at: string }

// 저장한 조회(query)와 보드(board). 누가 저장했는지는 없다.
export type Saved = { id: number; kind: 'query' | 'board'; name: string; body: unknown; created_at: string; updated_at: string; deleted_at?: string }
export type SavedInput = { id?: number; kind: 'query' | 'board'; name: string; body: unknown }

// 집계 한 번에 읽는 행의 상한.
export const ROWS_CAP = 200_000

export interface Store {
  token(hash: string): Promise<Token | undefined>
  // 같은 묶음(batch)이 같은 설치 id 에서 이미 들어왔으면 넣지 않고 false 를 돌려준다.
  insert(batch: string, events: Stored[]): Promise<boolean>
  // 쌓인 사건의 수. 익명 쓰기의 전체 한도를 보는 데 쓴다.
  count(): Promise<number>
  // since 이상 until 미만. cap(기본 ROWS_CAP) 개까지, 새것 쪽을 남긴다(넘쳤으면 cap + 1 개를 돌려준다).
  rows(since: string, test: boolean, until?: string, cap?: number): Promise<Row[]>
  // 가장 오래된 사건의 때. 없으면 undefined.
  first(test: boolean): Promise<string | undefined>
  // 설치마다 가장 오래된 사건의 때. 「처음 쓰는 설치」를 가르는 데 쓴다.
  firsts(test: boolean): Promise<Record<string, string>>
  // 설치 × 판마다: 그 판으로 보낸 사건의 처음과 마지막 때, 건수. 전체 기간. 신규 설치와 업데이트(판 올림)를 세는 데 쓴다(행 수 = 설치 수 × 판 수).
  versions(test: boolean): Promise<VersionSeen[]>
  // 설치 · 날(한국 시간)마다: 사건이 있었고, 그날 「쓴」 것(글 · 화면 열기 · 결정 · 새 연결)이 있었는지. 전체 기간.
  activity(test: boolean): Promise<{ who: string; day: string; used: boolean }[]>
  // 한 물음 카드의 사건 전부(전체 기간, 오래된 것부터). 설치에 한 번뿐인 물음이라 고른 기간과 상관없이 센다.
  surveys(test: boolean): Promise<Row[]>
  raw(q: RawQuery): Promise<RawRow[]>
  errors(test: boolean): Promise<ErrorGroup[]>
  lastId(): Promise<number>
  // 지운 것도 함께 준다(deleted_at 이 있다). 지운 것은 되살릴 수 있고, 때가 지났다고 없애지 않는다.
  saved(): Promise<Saved[]>
  // id 가 없으면 새로 넣고, 있으면 같은 종류의 지우지 않은 것을 고친다(없으면 undefined).
  saveItem(item: SavedInput): Promise<Saved | undefined>
  markSaved(id: number, deleted: boolean): Promise<Saved | undefined>
}

export class MemoryStore implements Store {
  tokens = new Map<string, Token>()
  events: (Row & { test: boolean })[] = []
  private batches = new Set<string>()
  private groups = new Map<string, ErrorGroup>()
  async token(hash: string) {
    return this.tokens.get(hash)
  }
  async count() {
    return this.events.length
  }
  async insert(batch: string, events: Stored[]) {
    const key = `${whoKey(events)}:${batch}`
    if (this.batches.has(key)) return false
    this.batches.add(key)
    for (const e of events) {
      const test = e.test === true
      this.events.push({ id: this.events.length + 1, at: e.at, who: whoOf(str(e.iid)), iid: str(e.iid), type: e.t, n: typeof e.n === 'number' ? e.n : 1, fields: e, test })
      if (e.t !== 'error' || typeof e.fp !== 'string') continue
      const k = `${e.fp}:${test}`
      const g = this.groups.get(k)
      const v = typeof e.v === 'string' ? e.v : undefined
      if (!g) this.groups.set(k, { fp: e.fp, name: str(e.name), place: str(e.where), msg: str(e.msg), stack: str(e.stack), first_seen: e.at, last_seen: e.at, first_v: v, last_v: v, count: typeof e.n === 'number' ? e.n : 1 })
      else (g.count += typeof e.n === 'number' ? e.n : 1), (g.last_seen = e.at > g.last_seen ? e.at : g.last_seen), (g.last_v = v ?? g.last_v)
    }
    return true
  }
  async rows(since: string, test: boolean, until?: string, cap = ROWS_CAP) {
    return this.events.filter(e => e.at >= since && (!until || e.at < until) && e.test === test).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id - b.id)).slice(-(cap + 1))
  }
  async surveys(test: boolean) {
    return this.events.filter(e => e.test === test && e.type === 'survey').sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id - b.id))
  }
  async activity(test: boolean) {
    const out = new Map<string, { who: string; day: string; used: boolean }>()
    for (const e of this.events) {
      if (e.test !== test) continue
      const day = new Date(Date.parse(e.at) + 9 * 60 * 60_000).toISOString().slice(0, 10)
      const f = e.fields as Record<string, unknown>
      const used = e.type === 'msg' || (e.type === 'viewer' && f.what === 'opened') || (e.type === 'task' && f.what === 'answered') || (e.type === 'peer' && f.what === 'connected')
      const k = `${e.who}:${day}`
      const a = out.get(k) ?? { who: e.who, day, used: false }
      out.set(k, a)
      a.used ||= used
    }
    return [...out.values()]
  }
  async versions(test: boolean) {
    return versionsSeen(this.events.filter(e => e.test === test))
  }
  async firsts(test: boolean) {
    const out: Record<string, string> = {}
    for (const e of this.events) if (e.test === test && (out[e.who] === undefined || e.at < out[e.who]!)) out[e.who] = e.at
    return out
  }
  async first(test: boolean) {
    return this.events.filter(e => e.test === test).reduce<string | undefined>((m, e) => (m === undefined || e.at < m ? e.at : m), undefined)
  }
  async raw(q: RawQuery) {
    return this.events
      .filter(e => e.test === q.test && e.at >= q.since && (!q.until || e.at < q.until) && (!q.type || e.type === q.type) && (!q.what || e.fields.what === q.what) && (!q.v || e.fields.v === q.v) && (!q.iid || e.iid === q.iid) && (!q.fp || e.fields.fp === q.fp) && Object.entries(q.eq ?? {}).every(([k, v]) => e.fields[k] === v) && (q.before === undefined || e.id < q.before))
      .sort((a, b) => b.id - a.id)
      .slice(0, q.limit)
      .map(e => ({ id: e.id, at: e.at, iid: e.iid, v: str(e.fields.v), app: str(e.fields.app), os: str(e.fields.os), type: e.type, n: e.n, fields: e.fields }))
  }
  async errors(test: boolean) {
    return [...this.groups].filter(([k]) => k.endsWith(`:${test}`)).map(([, g]) => g)
  }
  async lastId() {
    return this.events.length
  }
  items: Saved[] = []
  async saved() {
    return this.items.map(i => ({ ...i }))
  }
  async saveItem(item: SavedInput) {
    const at = new Date().toISOString()
    if (item.id === undefined) {
      const made: Saved = { id: this.items.length + 1, kind: item.kind, name: item.name, body: JSON.parse(JSON.stringify(item.body)), created_at: at, updated_at: at }
      this.items.push(made)
      return { ...made }
    }
    const found = this.items.find(i => i.id === item.id && i.kind === item.kind && !i.deleted_at)
    if (!found) return undefined
    Object.assign(found, { name: item.name, body: JSON.parse(JSON.stringify(item.body)), updated_at: at })
    return { ...found }
  }
  async markSaved(id: number, deleted: boolean) {
    const found = this.items.find(i => i.id === id)
    if (!found) return undefined
    if (deleted) found.deleted_at = new Date().toISOString()
    else delete found.deleted_at
    return { ...found }
  }
}

const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
const whoKey = (events: Stored[]) => `i:${str(events[0]?.iid) ?? ''}`

// 연결은 적게 쓴다(DB 가 1GB 다): 쓰기 둘, 읽기 하나. 쓰기 역할은 이 스키마에 넣기만 하고, 읽기 역할은 읽기만 한다.
type SavedRow = { id: string | number; kind: 'query' | 'board'; name: string; body: unknown; created_at: Date | string; updated_at: Date | string; deleted_at: Date | string | null }
const savedOf = (r: SavedRow): Saved => ({ id: Number(r.id), kind: r.kind, name: r.name, body: typeof r.body === 'string' ? JSON.parse(r.body) : r.body, created_at: new Date(r.created_at).toISOString(), updated_at: new Date(r.updated_at).toISOString(), ...(r.deleted_at ? { deleted_at: new Date(r.deleted_at).toISOString() } : {}) })

export class PgStore implements Store {
  private rw: SQL
  private ro: SQL
  constructor(writeUrl: string, readUrl: string, tls: boolean | { rejectUnauthorized: boolean; ca?: string } = true) {
    this.rw = new SQL({ url: writeUrl, max: 2, idleTimeout: 60, connectionTimeout: 15, tls })
    this.ro = new SQL({ url: readUrl, max: 1, idleTimeout: 60, connectionTimeout: 15, tls })
  }
  async token(hash: string) {
    const rows = (await this.ro`select id, name, kind from coworker_metrics.tokens where hash = ${hash} and revoked_at is null`) as Token[]
    return rows[0]
  }
  async count() {
    const rows = (await this.ro`select count(*) as n from coworker_metrics.events`) as { n: string | number }[]
    return Number(rows[0]?.n ?? 0)
  }
  async insert(batch: string, events: Stored[]) {
    return await this.rw.begin(async tx => {
      const fresh = (await tx`insert into coworker_metrics.batches (who, hash) values (${whoKey(events)}, ${batch}) on conflict do nothing returning hash`) as unknown[]
      if (!fresh.length) return false
      const payload = JSON.stringify(events)
      // 사건은 한 번에 넣는다. 칸은 서버가 이미 목록대로 걸러 낸 것이다.
      await tx`
        with rows as (
          insert into coworker_metrics.events (at, iid, type, v, app, os, sid, country, region, lang, model, effort, n, test, fields)
          select (e->>'at')::timestamptz, e->>'iid', e->>'t', e->>'v', e->>'app', e->>'os', e->>'sid', e->>'country', e->>'region', e->>'lang', e->>'model', e->>'effort', coalesce((e->>'n')::int, 1), coalesce((e->>'test')::boolean, false), e
          from jsonb_array_elements((${payload}::text)::jsonb) as e
          returning id, at, type, v, test, fields
        ), rep as (
          insert into coworker_metrics.reports (event_id, at, kind, body, screen, via, v, test)
          select id, at, fields->>'kind', fields->>'text', fields->>'screen', fields->>'via', v, test from rows where type = 'report' and fields ? 'text' and fields ? 'kind'
        )
        insert into coworker_metrics.errors (fp, test, name, place, msg, stack, first_seen, last_seen, first_v, last_v, count)
        select fields->>'fp', test, max(fields->>'name'), max(fields->>'where'), max(fields->>'msg'), max(fields->>'stack'), min(at), max(at), min(v), max(v), sum(coalesce((fields->>'n')::int, 1))
        from rows where type = 'error' and fields ? 'fp' group by fields->>'fp', test
        on conflict (fp, test) do update set last_seen = greatest(coworker_metrics.errors.last_seen, excluded.last_seen), first_seen = least(coworker_metrics.errors.first_seen, excluded.first_seen), last_v = excluded.last_v, count = coworker_metrics.errors.count + excluded.count,
          msg = coalesce(coworker_metrics.errors.msg, excluded.msg), stack = coalesce(coworker_metrics.errors.stack, excluded.stack)
      `
      return true
    })
  }
  async first(test: boolean) {
    const rows = (await this.ro`select min(at) as at from coworker_metrics.events where test = ${test}`) as { at: Date | string | null }[]
    return rows[0]?.at ? new Date(rows[0].at).toISOString() : undefined
  }
  async surveys(test: boolean) {
    const rows = (await this.ro`
      select e.id, e.at, e.iid, e.type, e.n, e.fields from coworker_metrics.events e
      where e.test = ${test} and e.type = 'survey' order by e.at, e.id limit ${ROWS_CAP}`) as { id: string | number; at: Date | string; iid: string | null; type: string; n: number; fields: MetricEvent | string }[]
    return rows.map(r => ({ id: Number(r.id), at: new Date(r.at).toISOString(), who: whoOf(r.iid), iid: r.iid ?? undefined, type: r.type, n: r.n, fields: typeof r.fields === 'string' ? (JSON.parse(r.fields) as MetricEvent) : r.fields }))
  }
  async activity(test: boolean) {
    const rows = (await this.ro`
      select iid, to_char(at at time zone 'Asia/Seoul', 'YYYY-MM-DD') as day,
        bool_or(type = 'msg' or (type = 'viewer' and fields->>'what' = 'opened') or (type = 'task' and fields->>'what' = 'answered') or (type = 'peer' and fields->>'what' = 'connected')) as used
      from coworker_metrics.events where test = ${test} group by 1, 2`) as { iid: string | null; day: string; used: boolean }[]
    return rows.map(r => ({ who: whoOf(r.iid), day: r.day, used: !!r.used }))
  }
  async versions(test: boolean) {
    const rows = (await this.ro`select iid, v, min(at) as first, max(at) as last, count(*) as n from coworker_metrics.events where test = ${test} group by iid, v`) as { iid: string | null; v: string | null; first: Date | string; last: Date | string; n: string | number }[]
    return rows.map(r => ({ who: whoOf(r.iid), v: r.v ?? '', first: new Date(r.first).toISOString(), last: new Date(r.last).toISOString(), n: Number(r.n) }))
  }
  async firsts(test: boolean) {
    const rows = (await this.ro`select iid, min(at) as at from coworker_metrics.events where test = ${test} group by iid`) as { iid: string | null; at: Date | string }[]
    return Object.fromEntries(rows.map(r => [whoOf(r.iid), new Date(r.at).toISOString()]))
  }
  async rows(since: string, test: boolean, until?: string, cap = ROWS_CAP) {
    // 새것 쪽을 남긴다. 상한을 넘었는지 알 수 있게 하나 더 읽는다.
    const rows = (await this.ro`
      select e.id, e.at, e.iid, e.type, e.n, e.fields from coworker_metrics.events e
      where e.at >= ${since}::timestamptz and (${until ?? null}::timestamptz is null or e.at < ${until ?? null}::timestamptz) and e.test = ${test}
      order by e.at desc, e.id desc limit ${cap + 1}`) as { id: string | number; at: Date | string; iid: string | null; type: string; n: number; fields: MetricEvent | string }[]
    rows.reverse()
    return rows.map(r => ({ id: Number(r.id), at: new Date(r.at).toISOString(), who: whoOf(r.iid), iid: r.iid ?? undefined, type: r.type, n: r.n, fields: typeof r.fields === 'string' ? (JSON.parse(r.fields) as MetricEvent) : r.fields }))
  }
  async raw(q: RawQuery) {
    const n = (v: string | number | undefined) => v ?? null
    const rows = (await this.ro`
      select e.id, e.at, e.iid, e.v, e.app, e.os, e.type, e.n, e.fields from coworker_metrics.events e
      where e.test = ${q.test} and e.at >= ${q.since}::timestamptz
        and (${n(q.until)}::timestamptz is null or e.at < ${n(q.until)}::timestamptz)
        and (${n(q.type)}::text is null or e.type = ${n(q.type)}::text)
        and (${n(q.what)}::text is null or e.fields->>'what' = ${n(q.what)}::text)
        and (${n(q.v)}::text is null or e.v = ${n(q.v)}::text)
        and (${n(q.iid)}::text is null or e.iid = ${n(q.iid)}::text)
        and (${n(q.fp)}::text is null or e.fields->>'fp' = ${n(q.fp)}::text)
        and e.fields @> (${JSON.stringify(q.eq ?? {})}::text)::jsonb
        and (${n(q.before)}::bigint is null or e.id < ${n(q.before)}::bigint)
      order by e.id desc limit ${q.limit}`) as { id: string | number; at: Date | string; iid: string | null; v: string | null; app: string | null; os: string | null; type: string; n: number; fields: MetricEvent | string }[]
    return rows.map(r => ({ id: Number(r.id), at: new Date(r.at).toISOString(), iid: r.iid ?? undefined, v: r.v ?? undefined, app: r.app ?? undefined, os: r.os ?? undefined, type: r.type, n: r.n, fields: typeof r.fields === 'string' ? (JSON.parse(r.fields) as MetricEvent) : r.fields }))
  }
  async errors(test: boolean) {
    const rows = (await this.ro`select fp, name, place, msg, stack, first_seen, last_seen, first_v, last_v, count from coworker_metrics.errors where test = ${test}`) as (Omit<ErrorGroup, 'first_seen' | 'last_seen' | 'count'> & { first_seen: Date; last_seen: Date; count: string | number })[]
    return rows.map(r => ({ ...r, name: r.name ?? undefined, place: r.place ?? undefined, msg: r.msg ?? undefined, stack: r.stack ?? undefined, first_v: r.first_v ?? undefined, last_v: r.last_v ?? undefined, first_seen: new Date(r.first_seen).toISOString(), last_seen: new Date(r.last_seen).toISOString(), count: Number(r.count) }))
  }
  async lastId() {
    const rows = (await this.ro`select coalesce(max(id), 0) as id from coworker_metrics.events`) as { id: string | number }[]
    return Number(rows[0]?.id ?? 0)
  }
  async saved() {
    return ((await this.ro`select id, kind, name, body, created_at, updated_at, deleted_at from coworker_metrics.saved order by id`) as SavedRow[]).map(savedOf)
  }
  async saveItem(item: SavedInput) {
    const body = JSON.stringify(item.body)
    const rows = (item.id === undefined
      ? await this.rw`insert into coworker_metrics.saved (kind, name, body) values (${item.kind}, ${item.name}, (${body}::text)::jsonb) returning id, kind, name, body, created_at, updated_at, deleted_at`
      : await this.rw`update coworker_metrics.saved set name = ${item.name}, body = (${body}::text)::jsonb, updated_at = now() where id = ${item.id} and kind = ${item.kind} and deleted_at is null returning id, kind, name, body, created_at, updated_at, deleted_at`) as SavedRow[]
    return rows[0] ? savedOf(rows[0]) : undefined
  }
  async markSaved(id: number, deleted: boolean) {
    const rows = (await this.rw`update coworker_metrics.saved set deleted_at = case when ${deleted} then now() else null end, updated_at = now() where id = ${id} returning id, kind, name, body, created_at, updated_at, deleted_at`) as SavedRow[]
    return rows[0] ? savedOf(rows[0]) : undefined
  }
  async close() {
    await Promise.all([this.rw.close(), this.ro.close()])
  }
}