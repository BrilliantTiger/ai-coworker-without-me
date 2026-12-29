import { SQL } from 'bun'
import { COMMON, EVENTS, type Spec } from '../src/metrics-schema'

// 분석 화면이 수집 DB 에 직접 묻는 길(POST /v1/query)과 표 · 칸 목록(GET /v1/schema).
// 두 겹으로 막는다. ① DB: 분석 전용 역할은 분석용 표의 SELECT 권한뿐이고(tokens · batches 는 못 읽는다), 조회는 READ ONLY 트랜잭션에서 돈다.
// ② 서버: 한 번에 한 문장, SELECT(WITH … SELECT, VALUES, TABLE, EXPLAIN)만 받는다.
// 한도: 문장 시간(역할 설정과 트랜잭션 양쪽) + 서버의 벽시계(넘으면 그 연결의 조회를 취소한다), 행 수, 응답 크기, 동시에 도는 조회 수.

export const QUERY = { maxSql: 20_000, maxParams: 50, timeoutMs: 8000, wallMs: 12_000, maxRows: 5000, defaultRows: 1000, maxBytes: 4 * 1024 * 1024, concurrent: 2 }

// body: EXPLAIN 일 때, 설명할 문장이 시작하는 자리(explain 과 그 옵션 뒤).
export type Checked = { ok: true; kind: 'rows' | 'explain'; sql: string; body?: number } | { ok: false; error: string }
const STARTS = ['select', 'with', 'values', 'table']

// 주석은 빈칸으로, 문자열 · 따옴표 이름 · 달러 따옴표는 FILL 로 바꾼 글. 그 밖의 글자는 자리 그대로 둔다. 닫히지 않았으면 undefined.
export const FILL = '\u0001'
export function bare(sql: string): string | undefined {
  let out = ''
  let i = 0
  const pad = (to: number, fill = ' ') => {
    out += fill.repeat(to - i)
    i = to
  }
  while (i < sql.length) {
    const c = sql[i]!
    const two = sql.slice(i, i + 2)
    if (two === '--') {
      const end = sql.indexOf('\n', i)
      pad(end < 0 ? sql.length : end)
    } else if (two === '/*') {
      // PostgreSQL 의 블록 주석은 겹친다.
      let depth = 1
      let j = i + 2
      while (j < sql.length && depth > 0) {
        if (sql.startsWith('/*', j)) (depth++, (j += 2))
        else if (sql.startsWith('*/', j)) (depth--, (j += 2))
        else j++
      }
      if (depth > 0) return undefined
      pad(j)
    } else if (c === "'" || c === '"') {
      // E'…' 는 역슬래시로도 따옴표를 넣는다.
      const escapes = c === "'" && /[eE]$/.test(sql.slice(0, i)) && !/[A-Za-z0-9_$\u0080-\uffff][eE]$/.test(sql.slice(0, i))
      let j = i + 1
      for (;;) {
        if (j >= sql.length) return undefined
        if (escapes && sql[j] === '\\') j += 2
        else if (sql[j] === c && sql[j + 1] === c) j += 2
        else if (sql[j] === c) break
        else j++
      }
      pad(j + 1, FILL)
    } else if (c === '$') {
      // 달러 따옴표의 이름표에는 ASCII 밖의 글자도 올 수 있다($가$). 그것을 놓치면 그 안의 ' 를 글의 시작으로 잘못 읽어 뒤의 ; 를 못 본다.
      const tag = /^\$([A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)?\$/.exec(sql.slice(i))
      // 이름 뒤에 붙은 $ 는 이름의 일부다(a$b$). 매개변수 $1 은 여기 걸리지 않는다.
      if (tag && !/[A-Za-z0-9_\u0080-\uffff]$/.test(sql.slice(0, i))) {
        const end = sql.indexOf(tag[0], i + tag[0].length)
        if (end < 0) return undefined
        pad(end + tag[0].length, FILL)
      } else {
        out += c
        i++
      }
    } else {
      out += c
      i++
    }
  }
  return out
}

export function checkSql(input: unknown): Checked {
  if (typeof input !== 'string' || !input.trim()) return { ok: false, error: 'write a SELECT' }
  if (input.length > QUERY.maxSql) return { ok: false, error: `the query is longer than ${QUERY.maxSql} characters` }
  if (input.includes('\u0000')) return { ok: false, error: 'the query holds a character that cannot be sent' }
  const plain = bare(input)
  if (plain === undefined) return { ok: false, error: 'a quote or a comment is not closed' }
  // 끝의 ; 는 떼고, 그 밖에 ; 가 있으면 여러 문장이다.
  const end = plain.replace(/[\s;]+$/, '').length
  if (plain.slice(0, end).includes(';')) return { ok: false, error: 'one statement at a time: remove the ";" in the middle' }
  const sql = input.slice(0, end)
  const words = plain.slice(0, end).toLowerCase()
  // 괄호는 짝이 맞아야 한다. 서버는 조회를 select * from ( … ) limit 으로 감싸 돌리는데, 닫는 괄호가 남으면 그 감싸기 밖으로 나간다.
  let depth = 0
  for (const ch of words) {
    if (ch === '(') depth++
    else if (ch === ')' && --depth < 0) break
  }
  if (depth !== 0) return { ok: false, error: 'a parenthesis is not closed, or is closed twice' }
  const first = (text: string) => /^[\s(]*([a-z]+)/.exec(text)?.[1] ?? ''
  const head = first(words)
  if (STARTS.includes(head)) return { ok: true, kind: 'rows', sql }
  if (head === 'explain') {
    // explain [ ( 옵션 … ) | analyze | verbose ] 뒤에 오는 문장도 읽는 문장이어야 한다.
    // 괄호로 싼 EXPLAIN 은 PostgreSQL 에 없는 꼴이다.
    const lead = /^\s*explain\b\s*(\([^)]*\))?(\s*\b(analyze|verbose)\b)*/.exec(words)?.[0]
    if (lead === undefined) return { ok: false, error: 'EXPLAIN only of a SELECT' }
    if (STARTS.includes(first(words.slice(lead.length)))) return { ok: true, kind: 'explain', sql, body: lead.length }
    return { ok: false, error: 'EXPLAIN only of a SELECT' }
  }
  return { ok: false, error: 'only reading is possible here: start with SELECT, WITH, VALUES, TABLE or EXPLAIN' }
}

export type Column = { name: string; type: string }
export type Result = { columns: Column[]; rows: unknown[][]; truncated: false | 'rows' | 'size' }
export type QueryError = { error: string; position?: number; detail?: string; hint?: string; code?: string }
export class SqlError extends Error {
  constructor(public info: QueryError) {
    super(info.error)
  }
}

// 자주 나오는 타입 번호의 이름. 그 밖은 번호 그대로 보인다.
const TYPES: Record<number, string> = { 16: 'boolean', 20: 'bigint', 21: 'smallint', 23: 'integer', 25: 'text', 114: 'json', 3802: 'jsonb', 700: 'real', 701: 'double', 1700: 'numeric', 1082: 'date', 1114: 'timestamp', 1184: 'timestamptz', 1186: 'interval', 1043: 'varchar', 18: 'char', 19: 'name', 705: 'text', 2950: 'uuid', 1009: 'text[]', 1007: 'integer[]', 3807: 'jsonb[]' }
const NUMERIC = new Set(['bigint', 'numeric'])
const TZ = /^(UTC|[A-Za-z_]+\/[A-Za-z_+-]+(\/[A-Za-z_+-]+)?)$/

export interface Analyst {
  run(checked: { kind: 'rows' | 'explain'; sql: string }, params: unknown[], opts: { tz: string; limit: number; test?: boolean }): Promise<Result>
  columns(): Promise<{ table: string; column: string; type: string }[]>
}

export class PgAnalyst implements Analyst {
  private sql: SQL
  private limits: typeof QUERY
  constructor(url: string, tls: boolean | { rejectUnauthorized: boolean; ca?: string } = true, limits: Partial<typeof QUERY> = {}) {
    this.limits = { ...QUERY, ...limits }
    // 수집(쓰기) 연결과 따로 둔다. 동시에 도는 조회 수 + 취소를 보낼 하나.
    this.sql = new SQL({ url, max: this.limits.concurrent + 1, idleTimeout: 30, connectionTimeout: 15, tls })
  }
  async run(checked: { kind: 'rows' | 'explain'; sql: string; body?: number }, given: unknown[], opts: { tz: string; limit: number; test?: boolean }): Promise<Result> {
    const { timeoutMs, wallMs, maxBytes } = this.limits
    const tz = TZ.test(opts.tz) ? opts.tz : 'Asia/Seoul'
    const limit = opts.limit
    // 행 수 한도: 조회를 감싸서 하나 더 받아 본다. 줄 주석으로 끝나도 되게 줄을 바꾼다. EXPLAIN 은 설명할 문장을 같은 꼴로 감싼다.
    // 한도는 매개변수로 넘긴다. 매개변수가 하나라도 있으면 준비된 문장으로 가고, PostgreSQL 은 준비된 문장에 문장 하나만 받는다:
    // 위의 검사(checkSql)가 무엇을 놓치더라도 여러 문장은 DB 가 거절한다. 그래서 읽기 전용 트랜잭션을 문장으로 빠져나갈 수 없다.
    const prefix = ' select * from (\n'
    const cut = checked.kind === 'explain' ? (checked.body ?? 0) : 0
    const params = [...given, limit + 1]
    const text = `${checked.sql.slice(0, cut)}${prefix}${checked.sql.slice(cut)}\n) as q limit $${params.length}::int`
    const shift = prefix.length
    try {
      return await this.sql.begin('read only', async tx => {
        const [{ pid }] = (await tx`select pg_backend_pid() as pid`) as [{ pid: number }]
        // 접속은 여러 조회가 돌려 쓴다. 앞선 조회가 set_config(…, false)로 세션에 남긴 설정(시험 행 보기, search_path 등)을
        // 역할의 기본값으로 되돌린 뒤에 이 조회의 것을 건다. 읽기 전용은 RESET ALL 이 건드리지 않는다.
        await tx.unsafe('reset all')
        // 앞선 조회가 세션에 잡아 둔 잠금(pg_advisory_lock)도 푼다.
        await tx.unsafe('select pg_advisory_unlock_all()')
        await tx.unsafe(`set local statement_timeout = ${Math.round(timeoutMs)}`)
        await tx.unsafe(`set local timezone = '${tz}'`)
        // 시험으로 넣은 행은 켰을 때만 보인다(004_analysis.sql 의 행 단위 정책).
        await tx.unsafe(`set local coworker.show_test = '${opts.test ? 'on' : 'off'}'`)
        // 벽시계: 문장 시간 한도가 어떤 까닭으로든 듣지 않아도 이 연결의 조회를 끊는다.
        const timer = setTimeout(() => void this.sql`select pg_cancel_backend(${pid})`.catch(() => {}), wallMs)
        try {
          const got = (await tx.unsafe(text, params as never[]).values()) as unknown[][] & { columns?: { name: string; type: number }[] }
          const columns = (got.columns ?? []).map(c => ({ name: c.name, type: TYPES[c.type] ?? `type ${c.type}` }))
          const rows: unknown[][] = []
          let bytes = 0
          let truncated: Result['truncated'] = false
          for (const raw of got) {
            if (rows.length >= limit) {
              truncated = 'rows'
              break
            }
            const row = raw.map((v, i) => value(v, columns[i]?.type))
            bytes += JSON.stringify(row).length
            if (bytes > maxBytes) {
              truncated = 'size'
              break
            }
            rows.push(row)
          }
          // 이 조회가 세션에 잡은 잠금은 여기서 푼다(오류로 끝난 조회의 것은 이 접속의 다음 조회 앞에서, 또는 접속이 쉬다 닫힐 때 풀린다).
          await tx.unsafe('select pg_advisory_unlock_all()')
          return { columns, rows, truncated }
        } finally {
          clearTimeout(timer)
        }
      })
    } catch (e) {
      throw asSqlError(e, shift, checked.sql.length, timeoutMs)
    }
  }
  // 분석 역할로 실제로 읽히는 표와 칸. 권한이 없는 것은 information_schema 에 나오지 않는다.
  async columns() {
    return (await this.sql`select table_name as "table", column_name as "column", data_type as "type" from information_schema.columns where table_schema = 'coworker_metrics' order by table_name, ordinal_position`) as { table: string; column: string; type: string }[]
  }
  async close() {
    await this.sql.close()
  }
}

function value(v: unknown, type: string | undefined): unknown {
  if (typeof v === 'bigint') return Number.isSafeInteger(Number(v)) ? Number(v) : String(v)
  if (typeof v === 'string' && type && NUMERIC.has(type) && /^-?\d+(\.\d+)?$/.test(v)) {
    const n = Number(v)
    return Number.isFinite(n) && (Number.isSafeInteger(n) || (v.includes('.') && v.replace(/[-.]/g, '').length <= 15)) ? n : v
  }
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString()
  if (v instanceof Uint8Array) return `(${v.length} bytes)`
  return v
}

// PostgreSQL 이 준 오류만 사람에게 보인다(글, 자리, 덧붙인 말). 접속 오류 같은 것은 주소가 섞일 수 있어 그대로 던진다.
function asSqlError(e: unknown, shift: number, length: number, timeoutMs: number): unknown {
  const x = e as { name?: string; message?: string; errno?: string; position?: string; detail?: string; hint?: string }
  if (!x || x.name !== 'PostgresError' || typeof x.errno !== 'string' || !/^[0-9A-Z]{5}$/.test(x.errno)) return e
  // 08: 접속, 28: 인증, 3D: 없는 DB, 53: 자원, 57P: 서버가 내려감. 조회 탓이 아니다.
  if (/^(08|28|3D|53|57P)/.test(x.errno)) return e
  if (x.errno === '57014') return new SqlError({ error: `the query was stopped: it ran longer than ${Math.round(timeoutMs / 1000)} seconds. Narrow the period or add a filter.`, code: x.errno })
  const at = Number(x.position) - shift
  return new SqlError({ error: String(x.message ?? 'error'), ...(Number.isInteger(at) && at >= 1 && at <= length + 1 ? { position: at } : {}), ...(x.detail ? { detail: String(x.detail) } : {}), ...(x.hint ? { hint: String(x.hint) } : {}), code: x.errno })
}

// 동시에 도는 조회 수를 센다. 넘으면 기다리지 않고 거절한다(쌓이지 않게).
export function gate(max: number) {
  let running = 0
  return async <T>(work: () => Promise<T>): Promise<T | 'busy'> => {
    if (running >= max) return 'busy'
    running++
    try {
      return await work()
    } finally {
      running--
    }
  }
}

// ── 표와 칸의 뜻 ──────────────────────────────────────────────────────────
// 표의 칸은 DB 에서 읽고(분석 역할로 실제로 읽히는 것), 사건의 종류와 fields 의 칸은 src/metrics-schema.ts 에서 뽑는다.
// 여기에는 사람이 읽을 한 줄만 둔다. 목록에 새 종류 · 새 칸이 생기면 화면에 바로 나오고, 뜻이 비어 있으면 시험이 알려 준다.

export const TABLES: Record<string, { about: string; columns: Record<string, string> }> = {
  events: {
    about: '수집한 사건 하나하나. coworker 가 보낸 그대로다',
    columns: {
      id: '들어온 차례대로 붙은 번호',
      received_at: '서버가 받은 때',
      at: '그 일이 일어난 때(보낸 PC 의 시계)',
      type: '사건의 종류(아래 「사건의 종류」)',
      v: 'coworker 판',
      app: 'AI 도구 종류',
      os: 'OS 종류',
      sid: '세션의 id(브릿지 공개키를 해시한 것. 같은 세션이면 같다)',
      n: '같은 사건을 묶어 보낸 횟수(보통 1)',
      test: '시험으로 넣은 행인가. 보통 조회에서는 뺀다',
      fields: '사건의 모든 칸(JSON). fields->>\'what\' 처럼 꺼낸다',
      iid: '설치 id(컴퓨터 계정마다의 무작위 값. 사람 이름과 이어지지 않는다)',
      country: '국가(ISO 두 글자). 서버가 보낸 쪽 주소로 찾아 붙였다. 주소는 저장하지 않는다. VPN 이면 다르게 나올 수 있다',
      region: '지역(시 · 도 수준의 이름). country 와 같이 붙였다',
      lang: '보낸 PC 의 언어 설정(언어-지역까지. 예: ko-KR)',
      model: '그 세션의 AI 모델(코드 이름 꼴. 모르면 비어 있다)',
      effort: '그 세션의 effort(모르면 비어 있다)',
    },
  },
  errors: {
    about: '같은 오류를 지문(fp)으로 묶은 것',
    columns: { fp: '오류 지문(events 의 fields->>\'fp\' 와 같다)', test: '시험으로 넣은 것인가', name: '오류 이름', place: '어디에서 잡혔나', msg: '오류 글(경로 · 주소 · 따옴표 안을 가린 것)', stack: '스택(coworker 의 함수 · 파일 이름 · 줄 번호만)', first_seen: '처음 본 때', last_seen: '마지막으로 본 때', first_v: '처음 본 판', last_v: '마지막으로 본 판', count: '일어난 횟수' },
  },
  reports: {
    about: '사람이 「불편 · 버그 알리기」로 보낸 신고',
    columns: { id: '신고 번호', event_id: '이 신고가 실려 온 사건(events.id)', at: '보낸 때', kind: '종류(discomfort 불편, bug 버그, idea 제안)', body: '신고 글', screen: '어느 화면에서 썼나', via: '어디서 보냈나(viewer: 대화 보기 화면)', v: 'coworker 판', test: '시험으로 넣은 것인가' },
  },
}

export const EVENT_ABOUT: Record<string, string> = {
  session: '세션이 AI 도구와 이어졌다',
  bridge: '브릿지를 열고, 닫고, 되살리고, 옮겼다',
  peer: '상대 세션이 이어지고, 떠나고, 그룹에 들어왔다',
  msg: '글(질문 · 답 · 알림 · 합의문 · 인계)이 오갔다. 글 내용은 없다',
  delay: '받은 글이 AI 에게 읽히고 사람 화면에 보이기까지 걸린 시간',
  task: '사람에게 온 할 일(결정 요청 등)이 생기고, 보이고, 답해졌다',
  viewer: '대화 보기 화면을 열고, 첫 행동을 하고, 기능을 쓰고(use: feature 가 기능 이름, n 이 횟수), 오류를 받았다. count 는 화면에서 센 횟수(key 가 무엇을, n 이 횟수), state 는 화면의 모습(창 너비 · 따라가기 · 모션 · 대화 수 구간), first_input 은 화면이 처음 보인 때부터 사람의 첫 입력까지(「사람이 봄」 뒤 첫 입력은 count 의 seen_then_*), visit 은 앞에 있던 분',
  link: '연결이 끊기고, 돌아오고, 실패하고, 거절됐다',
  blocked: '보내기가 막혔다(비밀값, 게스트에게 가는 컴퓨터 정보, 대화 보기 링크)',
  tool: 'AI 의 도구 호출이 오류로 끝났거나 곧바로 다시 불렸다',
  listen: '듣기 방식에 관한 일(채널 없이 켜짐, 안내가 뜸, 듣기 명령이 끊김)',
  update: '자동 업데이트가 설치되거나 거절 · 실패했다',
  keeper: '지킴이가 기다리고, 넘겨받고, 넘겨주고, 멈췄다',
  restore: '브릿지를 되살리지 못했다',
  rename: '세션 이름을 바꿨다(이름 글자는 없다)',
  spool: '보내지 못해 버린 사건의 수',
  error: '버그 · 오류',
  report: '사람이 보낸 신고',
  key: '접근키를 만들고(made), 그 키로 연결되고(used, ms 는 만든 뒤 걸린 시간), 거뒀다(dropped). 키 값은 없고 게스트 접근키는 세지 않는다',
  install: '이 설치에서 같은 때에 켜 둔 세션 수(한 시간에 한 번)',
  survey: '대화 보기 화면의 한 물음 카드가 보이고, 답해지고, 닫혔다(choice 가 고른 보기)',
}

const KIND: Record<Spec['k'], string> = { enum: '정해진 값', int: '수', bool: '참 · 거짓', id: '해시한 id', name: '코드에 적힌 이름', text: '글', lang: '언어 설정', model: '모델 이름' }
const specOf = (name: string, spec: Spec) => ({ name, kind: KIND[spec.k], ...(spec.k === 'enum' ? { values: [...spec.of] } : {}) })

export async function describe(analyst: Analyst) {
  const live = await analyst.columns()
  const tables = [...new Set(live.map(c => c.table))].map(name => ({
    name,
    about: TABLES[name]?.about ?? '',
    columns: live.filter(c => c.table === name).map(c => ({ name: c.column, type: c.type, about: TABLES[name]?.columns[c.column] ?? '' })),
  }))
  return {
    schema: 'coworker_metrics',
    tables,
    // 모든 사건에 붙는 칸과, 종류마다 fields 에 드는 칸.
    common: Object.entries(COMMON).map(([k, s]) => specOf(k, s)),
    events: Object.entries(EVENTS).map(([type, fields]) => ({ type, about: EVENT_ABOUT[type] ?? '', fields: Object.entries(fields).map(([k, s]) => specOf(k, s)) })),
    limits: { rows: QUERY.maxRows, seconds: Math.round(QUERY.timeoutMs / 1000) },
  }
}