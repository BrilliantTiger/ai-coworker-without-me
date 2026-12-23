import { COMMON, EVENTS } from '../src/metrics-schema'

// SQL 을 쓰지 않고 고른 것(표, 잇기, 거르기, 묶기, 셈, 정렬)을 조회 한 문장으로 바꾼다.
// 이름은 모두 목록에 있는 것만 쓴다: 표와 칸은 분석 역할이 실제로 읽을 수 있는 것(catalog), fields 안의 칸은 src/metrics-schema.ts 에 적힌 것.
// 고른 사람이 넣은 값은 SQL 글에 넣지 않고 매개변수($1 …)로만 넘긴다. text 는 편집기에 보여 주려고 값을 글로 풀어 쓴 것이고, 돌리는 것은 sql + params 다.

export type Catalog = Record<string, Record<string, string>>
export type Ref = { t: number; c?: string; f?: string; num?: boolean }
export type BuildSpec = {
  from: string
  joins?: { table: string; kind?: string; on: { left: Ref; right: Ref }[] }[]
  where?: { ref: Ref; op: string; value?: unknown }[]
  group?: { ref: Ref; unit?: string }[]
  measures?: { fn: string; ref?: Ref; p?: number }[]
  columns?: Ref[]
  order?: { i: number; dir?: string }[]
  limit?: number
}
export type Built = { ok: true; sql: string; params: (string | number | boolean)[]; text: string } | { ok: false; error: string }

export const BUILD = { joins: 3, where: 12, group: 4, measures: 6, columns: 30, order: 4, list: 30, text: 200, params: 50, rows: 5000 }
export const UNITS: Record<string, string> = { hour: '시', day: '일', week: '주', month: '월' }
export const MEASURES: Record<string, string> = { count: '개수', distinct: '고유_수', sum: '합', avg: '평균', median: '중앙값', min: '최소', max: '최대', percentile: '백분위' }
export const OPS = ['eq', 'ne', 'lt', 'le', 'gt', 'ge', 'in', 'contains', 'null', 'notnull', 'last_days'] as const
const COMPARE: Record<string, string> = { eq: '=', ne: '<>', lt: '<', le: '<=', gt: '>', ge: '>=' }
const ALIAS = ['a', 'b', 'c', 'd']
// fields 안에 들 수 있는 칸의 이름 전부.
export const FIELDS = new Set([...Object.keys(COMMON), ...Object.values(EVENTS).flatMap(f => Object.keys(f))])
const NAME = /^[a-z_][a-z0-9_]{0,62}$/

type Kind = 'time' | 'num' | 'bool' | 'json' | 'text'
export const kindOf = (type: string): Kind => (/timestamp|date/.test(type) ? 'time' : /int|numeric|real|double|decimal/.test(type) ? 'num' : /bool/.test(type) ? 'bool' : /json/.test(type) ? 'json' : 'text')
const CAST: Record<Kind, string> = { time: 'timestamptz', num: 'numeric', bool: 'boolean', json: 'text', text: 'text' }

class Bad extends Error {}
const bad = (msg: string): never => { throw new Bad(msg) }
const list = <T>(v: unknown, max: number, what: string): T[] => (v === undefined || v === null ? [] : Array.isArray(v) && v.length <= max ? (v as T[]) : bad(`${what}: a list of at most ${max}`))
const obj = (v: unknown, what: string) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : bad(`${what}: not an object`))

export function buildSql(input: unknown, catalog: Catalog): Built {
  try {
    return build(obj(input, 'build') as unknown as BuildSpec, catalog)
  } catch (e) {
    if (e instanceof Bad) return { ok: false, error: e.message }
    throw e
  }
}

function build(spec: BuildSpec, catalog: Catalog): Built {
  const params: (string | number | boolean)[] = []
  const param = (v: string | number | boolean, cast: string) => {
    if (params.length >= BUILD.params) bad('too many values')
    params.push(v)
    return `$${params.length}::${cast}`
  }
  const tables: string[] = []
  const table = (name: unknown) => (typeof name === 'string' && NAME.test(name) && Object.hasOwn(catalog, name) ? name : bad(`no such table: ${String(name).slice(0, 40)}`))
  tables.push(table(spec.from))

  // 칸 하나를 가리키는 것을 SQL 식으로. 이름은 목록에서 찾은 것만 쓰고, fields 안의 칸 이름은 값으로 넘긴다.
  const expr = (r: unknown, upTo = tables.length): { sql: string; kind: Kind; label: string } => {
    const ref = obj(r, 'column') as Ref
    const t = ref.t
    if (!Number.isInteger(t) || t < 0 || t >= upTo) bad('column: no such table in this query')
    const name = tables[t]!
    const cols = catalog[name]!
    const a = ALIAS[t]!
    if (ref.f !== undefined) {
      if (typeof ref.f !== 'string' || !FIELDS.has(ref.f)) bad(`no such field: ${String(ref.f).slice(0, 40)}`)
      if (!Object.hasOwn(cols, 'fields') || kindOf(cols.fields!) !== 'json') bad(`${name} has no fields`)
      const text = `${a}."fields"->>${param(ref.f, 'text')}`
      // 수로 쓸 때: 수 모양일 때만 바꾼다(아니면 비운다). 그래야 한 행 때문에 조회 전체가 서지 않는다.
      return ref.num === true ? { sql: `(case when ${text} ~ '^-?[0-9]+(\\.[0-9]+)?$' then (${a}."fields"->>${param(ref.f, 'text')})::numeric end)`, kind: 'num', label: ref.f } : { sql: `(${text})`, kind: 'text', label: ref.f }
    }
    if (typeof ref.c !== 'string' || !NAME.test(ref.c) || !Object.hasOwn(cols, ref.c)) bad(`no such column: ${String(ref.c).slice(0, 40)}`)
    return { sql: `${a}."${ref.c}"`, kind: kindOf(cols[ref.c!]!), label: ref.c! }
  }
  const scalar = (v: unknown, kind: Kind): string | number | boolean => {
    // 수는 40자리까지만 받는다. 더 길면 JS 의 수로 읽을 때 Infinity 가 되어, 풀어 쓴 글이 깨진다.
    if (kind === 'num') return typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && /^-?\d{1,40}(\.\d{1,20})?$/.test(v.trim()) && Number.isFinite(Number(v)) ? Number(v) : bad('value: not a number')
    if (kind === 'bool') return v === true || v === 'true' ? true : v === false || v === 'false' ? false : bad('value: not true or false')
    if (typeof v === 'number' && Number.isFinite(v)) v = String(v)
    if (typeof v === 'boolean') v = String(v)
    if (typeof v !== 'string' || v.length > BUILD.text || v.includes('\u0000')) return bad(`value: text of at most ${BUILD.text} characters`)
    if (kind === 'time' && !/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}(:?\d{2})?)?)?$/.test(v)) bad('value: a date like 2026-12-23 or 2026-12-23T09:00')
    return v
  }

  const from = [`from "${tables[0]}" as a`]
  for (const j of list<NonNullable<BuildSpec['joins']>[number]>(spec.joins, BUILD.joins, 'joins')) {
    const join = obj(j, 'join') as unknown as NonNullable<BuildSpec['joins']>[number]
    const kind = join.kind === undefined || join.kind === 'inner' ? 'join' : join.kind === 'left' ? 'left join' : bad('join: inner or left')
    const name = table(join.table)
    const k = tables.push(name) - 1
    const on = list<{ left: Ref; right: Ref }>(join.on, 4, 'join on')
    if (!on.length) bad('join: say which columns must be equal')
    const pairs = on.map(p => {
      const pair = obj(p, 'join on')
      const left = expr(pair.left, k)
      const right = expr({ ...obj(pair.right, 'join on'), t: k })
      if (left.kind === 'json' || right.kind === 'json') bad('join: fields cannot be compared as a whole')
      // 종류가 다른 칸(예: 수와 글)은 글로 맞춰 견준다.
      return left.kind === right.kind ? `${left.sql} = ${right.sql}` : `${left.sql}::text = ${right.sql}::text`
    })
    from.push(`${kind} "${name}" as ${ALIAS[k]} on ${pairs.join(' and ')}`)
  }

  const where = list<NonNullable<BuildSpec['where']>[number]>(spec.where, BUILD.where, 'where').map(w => {
    const cond = obj(w, 'where') as unknown as NonNullable<BuildSpec['where']>[number]
    const e = expr(cond.ref)
    if (e.kind === 'json') bad('where: pick a field inside fields')
    const op = cond.op
    if (op === 'null') return `${e.sql} is null`
    if (op === 'notnull') return `${e.sql} is not null`
    if (typeof op === 'string' && Object.hasOwn(COMPARE, op)) return `${e.sql} ${COMPARE[op]} ${param(scalar(cond.value, e.kind), CAST[e.kind])}`
    if (op === 'in') {
      const values = list<unknown>(cond.value, BUILD.list, 'where in')
      if (!values.length) bad('where in: give at least one value')
      return `${e.sql} in (${values.map(v => param(scalar(v, e.kind), CAST[e.kind])).join(', ')})`
    }
    if (op === 'contains') {
      if (e.kind !== 'text') bad('contains: only on text')
      const text = scalar(cond.value, 'text') as string
      return `${e.sql} ilike '%' || ${param(text.replace(/[\\%_]/g, ch => `\\${ch}`), 'text')} || '%' escape '\\'`
    }
    if (op === 'last_days') {
      if (e.kind !== 'time') bad('last days: only on a time')
      const days = Number(cond.value)
      if (!Number.isInteger(days) || days < 1 || days > 3650) bad('last days: 1 to 3650')
      return `${e.sql} >= now() - make_interval(days => ${param(days, 'int')})`
    }
    return bad(`where: no such comparison: ${String(op).slice(0, 20)}`)
  })

  const out: string[] = []
  const names = new Set<string>()
  const named = (sql: string, label: string) => {
    let name = label
    for (let i = 2; names.has(name); i++) name = `${label}_${i}`
    names.add(name)
    out.push(`${sql} as "${name}"`)
  }
  const groups = list<NonNullable<BuildSpec['group']>[number]>(spec.group, BUILD.group, 'group').map(g => {
    const group = obj(g, 'group') as unknown as NonNullable<BuildSpec['group']>[number]
    const e = expr(group.ref)
    if (e.kind === 'json') bad('group: pick a field inside fields')
    if (group.unit === undefined || group.unit === '') return named(e.sql, e.label)
    if (!Object.hasOwn(UNITS, group.unit)) bad('group: hour, day, week or month')
    if (e.kind !== 'time') bad('group: a time unit only on a time')
    // 날짜 기준은 조회를 돌릴 때 정한 시간대다(보통 한국 시간).
    const trunc = `date_trunc('${group.unit}', ${e.sql})`
    return named(group.unit === 'hour' ? trunc : `${trunc}::date`, `${e.label}_${UNITS[group.unit]}`)
  })
  const measures = list<NonNullable<BuildSpec['measures']>[number]>(spec.measures, BUILD.measures, 'measures').map(m => {
    const measure = obj(m, 'measure') as unknown as NonNullable<BuildSpec['measures']>[number]
    const fn = measure.fn
    if (typeof fn !== 'string' || !Object.hasOwn(MEASURES, fn)) return bad(`measure: no such one: ${String(fn).slice(0, 20)}`)
    if (fn === 'count' && measure.ref === undefined) return named('count(*)', MEASURES.count!)
    const e = expr(measure.ref)
    if (e.kind === 'json') bad('measure: pick a field inside fields')
    const label = `${MEASURES[fn]}_${e.label}`
    if (fn === 'count') return named(`count(${e.sql})`, label)
    if (fn === 'distinct') return named(`count(distinct ${e.sql})`, label)
    if (fn === 'min' || fn === 'max') return named(`${fn}(${e.sql})`, label)
    if (e.kind !== 'num') bad(`${fn}: only on a number (for a field inside fields, read it as a number)`)
    if (fn === 'sum') return named(`sum(${e.sql})`, label)
    if (fn === 'avg') return named(`round(avg(${e.sql}), 3)`, label)
    if (fn === 'median') return named(`percentile_cont(0.5) within group (order by ${e.sql})`, label)
    const p = Number(measure.p)
    if (!(p > 0 && p < 100)) bad('percentile: between 0 and 100')
    return named(`percentile_cont(${param(Math.round(p * 100) / 10000, 'float8')}) within group (order by ${e.sql})`, `p${String(Math.round(p * 100) / 100).replace('.', '_')}_${e.label}`)
  })
  const plain = !groups.length && !measures.length
  if (plain) {
    const cols = list<Ref>(spec.columns, BUILD.columns, 'columns')
    if (cols.length) for (const c of cols) { const e = expr(c); named(e.sql, tables.length > 1 && c.f === undefined ? `${ALIAS[c.t]}_${e.label}` : e.label) }
    else out.push(...tables.map((_, i) => `${ALIAS[i]}.*`))
  }

  const order = list<NonNullable<BuildSpec['order']>[number]>(spec.order, BUILD.order, 'order').map(o => {
    const by = obj(o, 'order') as unknown as NonNullable<BuildSpec['order']>[number]
    // 결과의 몇 번째 칸인지로 정한다. a.* 로 고른 때는 칸 수를 모르므로 이름 붙인 칸이 있을 때만.
    if (!Number.isInteger(by.i) || by.i < 1 || by.i > (names.size || 200)) bad('order: no such result column')
    return `${by.i} ${by.dir === 'desc' ? 'desc' : by.dir === undefined || by.dir === 'asc' ? 'asc' : bad('order: asc or desc')}${by.dir === 'desc' ? ' nulls last' : ''}`
  })
  const limit = spec.limit === undefined ? undefined : Number.isInteger(spec.limit) && spec.limit! >= 1 && spec.limit! <= BUILD.rows ? spec.limit : bad(`limit: 1 to ${BUILD.rows}`)

  const lines = [`select ${out.join(',\n  ')}`, ...from]
  if (where.length) lines.push(`where ${where.join('\n  and ')}`)
  if (groups.length && measures.length) lines.push(`group by ${groups.map((_, i) => i + 1).join(', ')}`)
  // 묶기만 하고 셈이 없으면 서로 다른 값의 목록이다.
  if (groups.length && !measures.length) lines[0] = lines[0]!.replace(/^select /, 'select distinct ')
  if (order.length) lines.push(`order by ${order.join(', ')}`)
  else if (groups.length) lines.push(`order by ${groups.map((_, i) => i + 1).join(', ')}`)
  if (limit !== undefined) lines.push(`limit ${limit}`)
  const sql = lines.join('\n')
  return { ok: true, sql, params, text: inline(sql, params) }
}

// 편집기에 보여 줄 글: 매개변수 자리에 값을 SQL 글로 풀어 쓴다. 만든 SQL 에서 $ 다음에 수가 오는 곳은 매개변수뿐이다.
export const literal = (v: string | number | boolean) => (typeof v === 'number' ? String(v) : typeof v === 'boolean' ? String(v) : `'${v.replace(/'/g, "''")}'`)
function inline(sql: string, params: (string | number | boolean)[]) {
  return sql.replace(/\$(\d+)::(text|numeric|int|float8|boolean|timestamptz)/g, (_, n: string, cast: string) => {
    const v = params[Number(n) - 1]!
    return cast === 'text' || typeof v !== 'string' ? literal(v) : `${literal(v)}::${cast}`
  })
}
