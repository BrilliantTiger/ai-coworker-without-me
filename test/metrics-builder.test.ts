import { expect, test } from 'bun:test'
import { BUILD, buildSql, FIELDS, literal, type Catalog } from '../metrics/builder'
import { checkSql } from '../metrics/query'

// 고른 것으로 만드는 조회: 이름은 목록에 있는 것만, 값은 매개변수로만.
const CAT: Catalog = {
  events: { id: 'bigint', received_at: 'timestamp with time zone', at: 'timestamp with time zone', type: 'text', v: 'text', app: 'text', os: 'text', sid: 'text', n: 'integer', test: 'boolean', fields: 'jsonb', iid: 'text' },
  errors: { fp: 'text', test: 'boolean', name: 'text', place: 'text', msg: 'text', stack: 'text', first_seen: 'timestamp with time zone', last_seen: 'timestamp with time zone', first_v: 'text', last_v: 'text', count: 'bigint' },
  reports: { id: 'bigint', event_id: 'bigint', at: 'timestamp with time zone', kind: 'text', body: 'text', screen: 'text', v: 'text' },
}
const ok = (spec: unknown) => {
  const b = buildSql(spec, CAT)
  if (!b.ok) throw new Error(b.error)
  // 매개변수 자리의 수와 값의 수가 같고, 만든 글도 풀어 쓴 글도 서버의 검사를 지난다.
  const used = new Set([...b.sql.matchAll(/\$(\d+)/g)].map(m => Number(m[1])))
  expect([...used].sort((x, y) => x - y)).toEqual(b.params.map((_, i) => i + 1))
  expect(checkSql(b.sql).ok).toBe(true)
  expect(checkSql(b.text).ok).toBe(true)
  return b
}
const err = (spec: unknown) => {
  const b = buildSql(spec, CAT)
  return b.ok ? `built: ${b.sql}` : b.error
}
const E = (c: string) => ({ t: 0, c })
const F = (f: string, num = false) => ({ t: 0, f, ...(num ? { num } : {}) })

test('a table, a filter, a time unit, a group and measures become one statement with the values as parameters', () => {
  const b = ok({
    from: 'events',
    where: [{ ref: E('type'), op: 'in', value: ['msg', 'task'] }, { ref: E('at'), op: 'last_days', value: 14 }, { ref: E('test'), op: 'eq', value: false }, { ref: E('n'), op: 'ge', value: '2' }, { ref: E('at'), op: 'lt', value: '2026-12-24' }, { ref: F('what'), op: 'notnull' }, { ref: E('v'), op: 'contains', value: '0.2_%' }],
    group: [{ ref: E('at'), unit: 'day' }, { ref: E('os') }, { ref: F('what') }],
    measures: [{ fn: 'count' }, { fn: 'distinct', ref: E('iid') }, { fn: 'sum', ref: E('n') }, { fn: 'avg', ref: F('ms', true) }, { fn: 'median', ref: F('ms', true) }, { fn: 'percentile', p: 95, ref: F('ms', true) }],
    order: [{ i: 4, dir: 'desc' }, { i: 1 }],
    limit: 200,
  })
  expect(b.sql.split('\n')[0]).toBe(`select date_trunc('day', a."at")::date as "at_일",`)
  expect(b.sql).toContain('a."os" as "os"')
  expect(b.sql).toMatch(/\(a\."fields"->>\$\d+::text\) as "what"/)
  expect(b.sql).toContain('count(*) as "개수"')
  expect(b.sql).toContain('count(distinct a."iid") as "고유_수_iid"')
  expect(b.sql).toContain('sum(a."n") as "합_n"')
  expect(b.sql).toMatch(/percentile_cont\(0\.5\) within group \(order by \(case when a\."fields"->>\$\d+::text ~ /)
  expect(b.sql).toMatch(/percentile_cont\(\$\d+::float8\) within group .* as "p95_ms"/)
  expect(b.sql).toContain('from "events" as a')
  expect(b.sql).toMatch(/where a\."type" in \(\$\d+::text, \$\d+::text\)\n  and a\."at" >= now\(\) - make_interval\(days => \$\d+::int\)\n  and a\."test" = \$\d+::boolean\n  and a\."n" >= \$\d+::numeric\n  and a\."at" < \$\d+::timestamptz/)
  expect(b.sql).toMatch(/ilike '%' \|\| \$\d+::text \|\| '%' escape '\\'/)
  expect(b.sql).toMatch(/group by 1, 2, 3\norder by 4 desc nulls last, 1 asc\nlimit 200$/)
  expect(b.params.slice(0, 7)).toEqual(['msg', 'task', 14, false, 2, '2026-12-24', 'what'])
  expect(b.params).toContain('0.2\\_\\%')
  expect(b.params).toContain(0.95)
  expect(b.text).toContain("a.\"type\" in ('msg', 'task')")
  expect(b.text).toContain("'2026-12-24'::timestamptz")
  expect(b.text).not.toMatch(/\$\d/)
})

test('tables are joined on listed columns or fields, also events with itself, and plain rows come out when nothing is grouped', () => {
  const self = ok({
    from: 'events',
    joins: [{ table: 'events', kind: 'left', on: [{ left: E('sid'), right: { c: 'sid' } }, { left: F('thread'), right: { f: 'thread' } }] }, { table: 'reports', on: [{ left: { t: 1, c: 'id' }, right: { c: 'event_id' } }] }],
    where: [{ ref: { t: 1, c: 'type' }, op: 'eq', value: 'msg' }],
    columns: [E('at'), { t: 1, c: 'at' }, { t: 2, c: 'kind' }, F('thread')],
  })
  expect(self.sql).toContain('left join "events" as b on a."sid" = b."sid" and (a."fields"->>$1::text) = (b."fields"->>$2::text)')
  expect(self.sql).toContain('join "reports" as c on b."id" = c."event_id"')
  expect(self.sql).toContain('select a."at" as "a_at",\n  b."at" as "b_at",\n  c."kind" as "c_kind",')
  // 종류가 다른 칸은 글로 맞춰 견준다.
  expect(ok({ from: 'errors', joins: [{ table: 'events', on: [{ left: E('fp'), right: { f: 'fp' } }, { left: E('count'), right: { c: 'v' } }] }] }).sql).toContain('a."count"::text = b."v"::text')
  expect(ok({ from: 'errors' }).sql).toBe('select a.*\nfrom "errors" as a')
  expect(ok({ from: 'reports', joins: [{ table: 'events', on: [{ left: E('event_id'), right: { c: 'id' } }] }] }).sql).toBe('select a.*,\n  b.*\nfrom "reports" as a\njoin "events" as b on a."event_id" = b."id"')
  // 묶기만 하면 서로 다른 값의 목록이다. 같은 이름의 칸은 번호가 붙는다.
  expect(ok({ from: 'events', group: [{ ref: E('os') }, { ref: E('os') }] }).sql).toBe('select distinct a."os" as "os",\n  a."os" as "os_2"\nfrom "events" as a\norder by 1, 2')
})

test('what someone typed never becomes part of the statement', () => {
  const evil = "x'; drop table events; -- \\ $1 $$ \"q\" /* */"
  const b = ok({ from: 'events', where: [{ ref: E('type'), op: 'eq', value: evil }, { ref: E('v'), op: 'in', value: [evil, 'b'] }, { ref: F('what'), op: 'contains', value: evil }, { ref: E('os'), op: 'ne', value: evil }] })
  expect(b.sql).not.toContain('drop')
  expect(b.sql).not.toMatch(/"q"|\/\*|--|\$\$/)
  expect(b.params.filter(p => typeof p === 'string' && p.includes('drop')).length).toBe(4)
  // 풀어 쓴 글에서는 따옴표가 겹쳐져 글 값 안에 머문다: 검사가 한 문장으로 본다.
  expect(b.text).toContain(literal(evil))
  expect(literal("a'b")).toBe("'a''b'")
  expect(checkSql(b.text)).toMatchObject({ ok: true, kind: 'rows' })
  // 이름 자리에 넣은 것은 목록에 없으면 거절이다.
  for (const name of ['tokens', 'batches', 'pg_authid', 'events; drop table events', 'events" as a; --', 'public.events', 'coworker_metrics.tokens', '', 'EVENTS', '__proto__', 'constructor', 'toString']) {
    expect(err({ from: name })).toMatch(/^no such table/)
    expect(err({ from: 'events', joins: [{ table: name, on: [{ left: E('id'), right: { c: 'id' } }] }] })).toMatch(/^no such table/)
  }
  for (const name of ['token_id', 'hash', 'id" from tokens --', 'id; select 1', 'a.id', '*', '', 'ID', '__proto__', 'constructor', 'hasOwnProperty']) {
    expect(err({ from: 'events', columns: [E(name)] })).toMatch(/^no such column/)
    expect(err({ from: 'events', where: [{ ref: E(name), op: 'null' }] })).toMatch(/^no such column/)
    expect(err({ from: 'events', group: [{ ref: E(name) }] })).toMatch(/^no such column/)
    expect(err({ from: 'events', measures: [{ fn: 'max', ref: E(name) }] })).toMatch(/^no such column/)
    expect(err({ from: 'reports', joins: [{ table: 'events', on: [{ left: E('event_id'), right: { c: name } }] }] })).toMatch(/^no such column/)
  }
  for (const name of ["ms' or 1=1 --", 'nope', '', '__proto__', 'constructor']) expect(err({ from: 'events', columns: [F(name)] })).toMatch(/^no such field/)
  expect(FIELDS.has('ms') && FIELDS.has('what') && FIELDS.has('thread')).toBe(true)
})

test('what cannot be built is refused with a line that says why', () => {
  expect(err(null)).toBe('build: not an object')
  expect(err([])).toBe('build: not an object')
  expect(err({ from: 'errors', columns: [F('ms')] })).toBe('errors has no fields')
  expect(err({ from: 'events', columns: [{ t: 1, c: 'id' }] })).toBe('column: no such table in this query')
  expect(err({ from: 'events', columns: [{ t: -1, c: 'id' }] })).toBe('column: no such table in this query')
  expect(err({ from: 'events', columns: [{ t: 0.5, c: 'id' }] })).toBe('column: no such table in this query')
  // 잇는 칸의 왼쪽은 앞서 나온 표여야 한다.
  expect(err({ from: 'events', joins: [{ table: 'reports', on: [{ left: { t: 1, c: 'id' }, right: { c: 'event_id' } }] }] })).toBe('column: no such table in this query')
  expect(err({ from: 'events', joins: [{ table: 'reports', on: [] }] })).toBe('join: say which columns must be equal')
  expect(err({ from: 'events', joins: [{ table: 'reports', kind: 'cross', on: [{ left: E('id'), right: { c: 'event_id' } }] }] })).toBe('join: inner or left')
  expect(err({ from: 'events', joins: [{ table: 'events', on: [{ left: E('fields'), right: { c: 'fields' } }] }] })).toBe('join: fields cannot be compared as a whole')
  expect(err({ from: 'events', joins: Array.from({ length: BUILD.joins + 1 }, () => ({ table: 'events', on: [{ left: E('id'), right: { c: 'id' } }] })) })).toMatch(/^joins: a list of at most/)
  expect(err({ from: 'events', where: [{ ref: E('type'), op: 'like', value: 'x' }] })).toBe('where: no such comparison: like')
  expect(err({ from: 'events', where: [{ ref: E('type'), op: '= 1 or 1', value: 'x' }] })).toMatch(/^where: no such comparison/)
  expect(err({ from: 'events', where: [{ ref: E('n'), op: 'eq', value: '1 or 1=1' }] })).toBe('value: not a number')
  // 너무 긴 수는 JS 에서 Infinity 가 된다. 풀어 쓴 글에 Infinity 가 들어가지 않게 받지 않는다.
  expect(err({ from: 'events', where: [{ ref: E('n'), op: 'eq', value: '9'.repeat(400) }] })).toBe('value: not a number')
  expect(err({ from: 'events', where: [{ ref: E('n'), op: 'eq', value: '9'.repeat(41) }] })).toBe('value: not a number')
  expect(err({ from: 'events', where: [{ ref: E('test'), op: 'eq', value: 'maybe' }] })).toBe('value: not true or false')
  expect(err({ from: 'events', where: [{ ref: E('at'), op: 'ge', value: "now(); select pg_sleep(9)" }] })).toMatch(/^value: a date like/)
  expect(err({ from: 'events', where: [{ ref: E('at'), op: 'last_days', value: 0 }] })).toBe('last days: 1 to 3650')
  expect(err({ from: 'events', where: [{ ref: E('type'), op: 'last_days', value: 3 }] })).toBe('last days: only on a time')
  expect(err({ from: 'events', where: [{ ref: E('n'), op: 'contains', value: '1' }] })).toBe('contains: only on text')
  expect(err({ from: 'events', where: [{ ref: E('type'), op: 'in', value: [] }] })).toBe('where in: give at least one value')
  expect(err({ from: 'events', where: [{ ref: E('type'), op: 'in', value: Array.from({ length: BUILD.list + 1 }, (_, i) => String(i)) }] })).toMatch(/^where in: a list of at most/)
  expect(err({ from: 'events', where: [{ ref: E('type'), op: 'eq', value: 'x'.repeat(BUILD.text + 1) }] })).toMatch(/^value: text of at most/)
  expect(err({ from: 'events', where: [{ ref: E('type'), op: 'eq', value: { a: 1 } }] })).toMatch(/^value: text of at most/)
  expect(err({ from: 'events', where: [{ ref: E('fields'), op: 'null' }] })).toBe('where: pick a field inside fields')
  expect(err({ from: 'events', where: Array.from({ length: 3 }, () => ({ ref: E('type'), op: 'in', value: Array.from({ length: 20 }, (_, i) => String(i)) })) })).toBe('too many values')
  expect(err({ from: 'events', group: [{ ref: E('type'), unit: 'day' }] })).toBe('group: a time unit only on a time')
  expect(err({ from: 'events', group: [{ ref: E('at'), unit: "day') , now(" }] })).toBe('group: hour, day, week or month')
  expect(err({ from: 'events', measures: [{ fn: 'sum', ref: E('type') }] })).toMatch(/^sum: only on a number/)
  expect(err({ from: 'events', measures: [{ fn: 'sum', ref: F('ms') }] })).toMatch(/^sum: only on a number/)
  expect(err({ from: 'events', measures: [{ fn: 'string_agg', ref: E('type') }] })).toBe('measure: no such one: string_agg')
  expect(err({ from: 'events', measures: [{ fn: 'percentile', p: 100, ref: E('n') }] })).toBe('percentile: between 0 and 100')
  expect(err({ from: 'events', measures: [{ fn: 'percentile', p: '50) from tokens --', ref: E('n') }] })).toBe('percentile: between 0 and 100')
  expect(err({ from: 'events', group: [{ ref: E('os') }], order: [{ i: 2 }] })).toBe('order: no such result column')
  expect(err({ from: 'events', group: [{ ref: E('os') }], order: [{ i: '1; drop' }] })).toBe('order: no such result column')
  expect(err({ from: 'events', group: [{ ref: E('os') }], order: [{ i: 1, dir: 'desc; drop' }] })).toBe('order: asc or desc')
  for (const limit of [0, -1, 1.5, BUILD.rows + 1, '10', '1; drop']) expect(err({ from: 'events', limit })).toBe(`limit: 1 to ${BUILD.rows}`)
})