import { SQL } from 'bun'
import type { MetricEvent } from '../src/metrics-schema'

// 수집 서버가 쓰는 저장소. 실제로는 PostgreSQL(스키마 coworker_metrics)이고, 시험에서는 메모리다.
export type Token = { id: number; name: string; kind: 'write' | 'read' }
// who: 토큰의 이름, 익명이면 「익명-<설치 id 앞 여섯 자>」. named: 토큰으로 온 것인가. iid: 설치 id.
export type Row = { id: number; at: string; who: string; named: boolean; iid?: string; type: string; n: number; fields: MetricEvent }
export const anonName = (iid: string | undefined) => `익명-${(iid ?? '없음').slice(0, 6)}`
export type ErrorGroup = { fp: string; name?: string; place?: string; msg?: string; stack?: string; first_seen: string; last_seen: string; first_v?: string; last_v?: string; count: number }
export type Stored = MetricEvent & { at: string }

export interface Store {
  token(hash: string): Promise<Token | undefined>
  // token 이 없으면 익명이다. 같은 묶음(batch)이 같은 사람(토큰 또는 설치 id)에게서 이미 들어왔으면 넣지 않고 false 를 돌려준다.
  insert(token: Token | undefined, batch: string, events: Stored[]): Promise<boolean>
  // 쌓인 사건의 수. 익명 쓰기의 전체 한도를 보는 데 쓴다.
  count(): Promise<number>
  rows(since: string, test: boolean): Promise<Row[]>
  errors(test: boolean): Promise<ErrorGroup[]>
  lastId(): Promise<number>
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
  async insert(token: Token | undefined, batch: string, events: Stored[]) {
    const key = `${whoKey(token, events)}:${batch}`
    if (this.batches.has(key)) return false
    this.batches.add(key)
    for (const e of events) {
      const test = e.test === true
      this.events.push({ id: this.events.length + 1, at: e.at, who: token?.name ?? anonName(str(e.iid)), named: !!token, iid: str(e.iid), type: e.t, n: typeof e.n === 'number' ? e.n : 1, fields: e, test })
      if (e.t !== 'error' || typeof e.fp !== 'string') continue
      const k = `${e.fp}:${test}`
      const g = this.groups.get(k)
      const v = typeof e.v === 'string' ? e.v : undefined
      if (!g) this.groups.set(k, { fp: e.fp, name: str(e.name), place: str(e.where), msg: str(e.msg), stack: str(e.stack), first_seen: e.at, last_seen: e.at, first_v: v, last_v: v, count: typeof e.n === 'number' ? e.n : 1 })
      else (g.count += typeof e.n === 'number' ? e.n : 1), (g.last_seen = e.at > g.last_seen ? e.at : g.last_seen), (g.last_v = v ?? g.last_v)
    }
    return true
  }
  async rows(since: string, test: boolean) {
    return this.events.filter(e => e.at >= since && e.test === test)
  }
  async errors(test: boolean) {
    return [...this.groups].filter(([k]) => k.endsWith(`:${test}`)).map(([, g]) => g)
  }
  async lastId() {
    return this.events.length
  }
}

const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
const whoKey = (token: Token | undefined, events: Stored[]) => (token ? `t:${token.id}` : `i:${str(events[0]?.iid) ?? ''}`)

// 연결은 적게 쓴다(DB 가 1GB 다): 쓰기 둘, 읽기 하나. 쓰기 역할은 이 스키마에 넣기만 하고, 읽기 역할은 읽기만 한다.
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
  async insert(token: Token | undefined, batch: string, events: Stored[]) {
    const tid = token?.id ?? null
    return await this.rw.begin(async tx => {
      const fresh = (await tx`insert into coworker_metrics.batches (who, hash) values (${whoKey(token, events)}, ${batch}) on conflict do nothing returning hash`) as unknown[]
      if (!fresh.length) return false
      const payload = JSON.stringify(events)
      // 사건은 한 번에 넣는다. 칸은 서버가 이미 목록대로 걸러 낸 것이다.
      await tx`
        with rows as (
          insert into coworker_metrics.events (at, token_id, iid, type, v, app, os, sid, n, test, fields)
          select (e->>'at')::timestamptz, ${tid}::int, e->>'iid', e->>'t', e->>'v', e->>'app', e->>'os', e->>'sid', coalesce((e->>'n')::int, 1), coalesce((e->>'test')::boolean, false), e
          from jsonb_array_elements((${payload}::text)::jsonb) as e
          returning id, at, type, v, test, fields
        ), rep as (
          insert into coworker_metrics.reports (event_id, at, token_id, kind, body, screen, via, v, test)
          select id, at, ${tid}::int, fields->>'kind', fields->>'text', fields->>'screen', fields->>'via', v, test from rows where type = 'report' and fields ? 'text' and fields ? 'kind'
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
  async rows(since: string, test: boolean) {
    const rows = (await this.ro`
      select e.id, e.at, t.name as who, e.iid, e.type, e.n, e.fields from coworker_metrics.events e left join coworker_metrics.tokens t on t.id = e.token_id
      where e.at >= ${since}::timestamptz and e.test = ${test} order by e.at limit 200000`) as { id: string | number; at: Date | string; who: string | null; iid: string | null; type: string; n: number; fields: MetricEvent | string }[]
    return rows.map(r => ({ id: Number(r.id), at: new Date(r.at).toISOString(), who: r.who ?? anonName(r.iid ?? undefined), named: r.who !== null, iid: r.iid ?? undefined, type: r.type, n: r.n, fields: typeof r.fields === 'string' ? (JSON.parse(r.fields) as MetricEvent) : r.fields }))
  }
  async errors(test: boolean) {
    const rows = (await this.ro`select fp, name, place, msg, stack, first_seen, last_seen, first_v, last_v, count from coworker_metrics.errors where test = ${test}`) as (Omit<ErrorGroup, 'first_seen' | 'last_seen' | 'count'> & { first_seen: Date; last_seen: Date; count: string | number })[]
    return rows.map(r => ({ ...r, name: r.name ?? undefined, place: r.place ?? undefined, msg: r.msg ?? undefined, stack: r.stack ?? undefined, first_v: r.first_v ?? undefined, last_v: r.last_v ?? undefined, first_seen: new Date(r.first_seen).toISOString(), last_seen: new Date(r.last_seen).toISOString(), count: Number(r.count) }))
  }
  async lastId() {
    const rows = (await this.ro`select coalesce(max(id), 0) as id from coworker_metrics.events`) as { id: string | number }[]
    return Number(rows[0]?.id ?? 0)
  }
  async close() {
    await Promise.all([this.rw.close(), this.ro.close()])
  }
}
