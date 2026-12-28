import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { EVENTS } from '../src/metrics-schema'
import { bare, checkSql, FILL, EVENT_ABOUT, PgAnalyst, QUERY, TABLES, type Result, SqlError } from '../metrics/query'
import { createCollector } from '../metrics/server'
import { MemoryStore, PgStore } from '../metrics/store'

// 분석 화면이 DB 에 직접 묻는 길(metrics/query.ts, POST /v1/query). SQL 을 받는 길이라 막는 것부터 본다:
// 서버의 검사(한 문장, 읽는 문장만)와, 진짜 PostgreSQL 에서 분석 역할 · 읽기 전용 트랜잭션 · 시간과 행의 한도.

const READ = 'read-token-0123456789abcdef'
const sha = (s: string) => createHash('sha256').update(s).digest('hex')

test('the server takes one reading statement: SELECT, WITH, VALUES, TABLE or EXPLAIN of one', () => {
  const ok = (sql: string) => expect(checkSql(sql)).toMatchObject({ ok: true })
  const no = (sql: unknown, why: RegExp) => {
    const got = checkSql(sql)
    expect(got.ok).toBe(false)
    if (!got.ok) expect(got.error).toMatch(why)
  }
  ok('select 1')
  ok('  SELECT type, count(*) from events group by 1 order by 2 desc ;  ')
  ok('with a as (select 1) select * from a')
  ok('(select 1) union all (select 2)')
  ok('values (1), (2)')
  ok('table events')
  ok('explain select 1')
  ok('explain (analyze, buffers) select 1')
  ok('EXPLAIN ANALYZE VERBOSE with a as (select 1) select * from a')
  // ; 가 글 · 이름 · 주석 · 달러 따옴표 안에 있으면 문장을 나누지 않는다.
  ok("select ';' as a, 'it''s; fine' as b")
  ok('select 1 as "a;b"')
  ok('select 1 -- one; two\n, 2')
  ok('select 1 /* a; /* nested; */ b; */ , 2')
  ok('select $$ a; b $$, $tag$ c; $$ d $tag$')
  ok("select E'a\\'; b' as x")
  ok('select fields->>$1 from events where id > $2;;')
  expect(checkSql('select 1 ; ;')).toMatchObject({ ok: true, sql: 'select 1' })
  expect(checkSql('explain select 1')).toMatchObject({ kind: 'explain' })
  // 여러 문장.
  no('select 1; select 2', /one statement/)
  no('select 1; drop table events', /one statement/)
  no("select 'a'; delete from events; --'", /one statement/)
  no('select 1 /* x */; insert into events default values', /one statement/)
  no("select E'a\\''; drop table events; --'", /one statement|not closed/)
  no('select $a$ x $a$; drop table events', /one statement/)
  // 읽는 문장이 아닌 것.
  for (const sql of ['insert into events default values', 'update events set n = 2', 'delete from events', 'drop table events', 'create table x (a int)', 'alter role x set statement_timeout = 0', 'truncate events', 'do $$ begin perform 1; end $$', "copy events to '/tmp/x'", 'copy (select 1) to stdout', "set statement_timeout = 0", 'reset all', 'begin', 'commit', 'grant select on tokens to public', 'call x()', 'vacuum', 'listen x', 'show all', 'prepare p as select 1', 'execute p', 'lock table events', 'refresh materialized view x', 'analyze events'])
    no(sql, /only reading/)
  no('explain delete from events', /EXPLAIN only of a SELECT/)
  no('explain analyze insert into events default values', /EXPLAIN only of a SELECT/)
  no('explain (analyze) update events set n = 1', /EXPLAIN only of a SELECT/)
  no('/* select */ delete from events', /only reading/)
  no('-- select\ndelete from events', /only reading/)
  // 닫히지 않은 것, 빈 것, 너무 긴 것, 글이 아닌 것.
  no("select 'abc", /not closed/)
  no('select 1 /* abc', /not closed/)
  no('select $$ abc', /not closed/)
  no('', /write a SELECT/)
  no('   ', /write a SELECT/)
  no(undefined, /write a SELECT/)
  no({ sql: 'select 1' }, /write a SELECT/)
  no('select 1' + ' '.repeat(QUERY.maxSql), /longer than/)
  no('select 1\u0000', /cannot be sent/)
  // 자리를 지킨다(오류의 자리를 원문에 맞출 수 있게).
  expect(bare("select 'a;b', 1 -- c;")).toBe(`select ${FILL.repeat(5)}, 1 ${' '.repeat(5)}`)
  expect(checkSql("select 1 where 'a' = 'b' -- why; \n ;")).toMatchObject({ ok: true, sql: "select 1 where 'a' = 'b'" })
})

test('a quote tag in any script, and a parenthesis that closes too early, do not hide a second statement', () => {
  const no = (sql: string) => { const c = checkSql(sql); return c.ok ? `accepted: ${sql}` : c.error }
  // PostgreSQL 은 달러 따옴표의 이름표에 한글 같은 글자도 받는다. 그 안의 ' 는 글의 시작이 아니다.
  for (const tag of ['$가$', '$tag$', '$é$', '$_1$', '$日本$', '$\u{1F600}$', '$$'])
    expect(no(`explain select ${tag} ' ${tag}; commit; begin read write; select lo_create(0) -- '`)).toBe('one statement at a time: remove the ";" in the middle')
  expect(no("select $가$ ' $가$; drop table events -- '")).toMatch(/^one statement/)
  expect(checkSql("select $가$ it's; one $가$ as v")).toMatchObject({ ok: true, kind: 'rows' })
  expect(checkSql('select 가$1$ from (select 1 as 가$1$) q')).toMatchObject({ ok: true })
  // 감싸는 괄호를 닫고 나가는 꼴.
  expect(no('select 1 as g) as q union all select * from (select 2 as g')).toBe('a parenthesis is not closed, or is closed twice')
  expect(no('select (1')).toBe('a parenthesis is not closed, or is closed twice')
  // 괄호로 싼 EXPLAIN 은 거절한다(전에는 여기서 서버 오류가 났다).
  expect(no('(explain select 1)')).toBe('EXPLAIN only of a SELECT')
  expect(no('((explain (analyze) select 1))')).toBe('EXPLAIN only of a SELECT')
  // 한글 같은 글자 뒤의 e 는 이름의 끝이지 E'…' 의 시작이 아니다.
  expect(no("explain select 가e'\\'; commit; select 1 -- '")).toMatch(/^one statement/)
  expect(no("select 가e'\\'; select 2 -- '")).toMatch(/^one statement/)
  expect(checkSql("select e'it\\'s; one' as v")).toMatchObject({ ok: true })
  expect(no('select 1)')).toBe('a parenthesis is not closed, or is closed twice')
  expect(checkSql("select ')' as a, \"(\" as b, (1 + (2)) -- )\n from (select 1 as \"(\") q")).toMatchObject({ ok: true })
  expect(checkSql('explain (analyze, verbose) select 1')).toMatchObject({ ok: true, kind: 'explain', body: 26 })
  expect(checkSql('EXPLAIN ANALYZE VERBOSE with x as (select 1) select * from x')).toMatchObject({ ok: true, kind: 'explain', body: 23 })
})

test('every table column and every event kind in the list has a line that says what it is', () => {
  for (const type of Object.keys(EVENTS)) expect(EVENT_ABOUT[type] ?? `no line for ${type}`).not.toMatch(/^no line/)
  expect(Object.keys(EVENT_ABOUT).filter(t => !(t in EVENTS))).toEqual([])
  expect(Object.keys(TABLES).sort()).toEqual(['errors', 'events', 'reports'])
})

test('without the read token nothing is asked, and a server with no analysis role says so', async () => {
  const store = new MemoryStore()
  store.tokens.set(sha(READ), { id: 3, name: 'board', kind: 'read' })
  store.tokens.set(sha('write-token-0123456789abcdef'), { id: 1, name: 'one', kind: 'write' })
  const handle = createCollector(store)
  const ask = (token: string | null, path = '/v1/query', method = 'POST') => handle(new Request(`http://x${path}`, { method, headers: token ? { authorization: `Bearer ${token}` } : {}, ...(method === 'POST' ? { body: JSON.stringify({ sql: 'select 1' }) } : {}) }))
  for (const path of ['/v1/query', '/v1/schema']) {
    const method = path === '/v1/query' ? 'POST' : 'GET'
    expect((await ask(null, path, method)).status).toBe(401)
    expect((await ask('wrong-token-0123456789abcdef', path, method)).status).toBe(401)
    expect((await ask('write-token-0123456789abcdef', path, method)).status).toBe(403)
    expect((await ask(READ, path, method)).status).toBe(503)
  }
  expect((await ask(READ, '/v1/query', 'GET')).status).toBe(404)
  expect((await handle(new Request(`http://x/v1/query?token=${READ}`, { method: 'POST', body: '{"sql":"select 1"}' }))).status).toBe(401)
})

const DB = process.env.METRICS_TEST_DB
test.skipIf(!DB)('with PostgreSQL: the analysis role reads the three tables and nothing else, writes nothing, and is stopped by the time and row limits', async () => {
  const { SQL } = await import('bun')
  const admin = new SQL({ url: DB!, max: 1 })
  const file = async (name: string) => await Bun.file(new URL(`../metrics/migrations/${name}`, import.meta.url)).text()
  await admin.unsafe('drop schema if exists coworker_metrics cascade')
  for (const name of ['001_init.sql', '002_anonymous.sql', '003_common.sql', '004_analysis.sql', '004_analysis.sql', '006_who.sql']) await admin.unsafe(await file(name))
  await admin.unsafe(`
    do $$ begin
      if not exists (select from pg_roles where rolname = 'cm_test_writer') then create role cm_test_writer login password 'writer-pw'; end if;
      if not exists (select from pg_roles where rolname = 'cm_test_reader') then create role cm_test_reader login password 'reader-pw'; end if;
      if not exists (select from pg_roles where rolname = 'cm_test_analyst') then create role cm_test_analyst login password 'analyst-pw'; end if;
    end $$;
    create schema if not exists cm_other;
    create table if not exists cm_other.secret (v text);
    drop table if exists public.cm_private;
    create table public.cm_private (v text);
    revoke all on public.cm_private from public;`)
  await admin.unsafe((await file('grants.sql')).replaceAll(':writer', 'cm_test_writer').replaceAll(':reader', 'cm_test_reader'))
  // psql 이 넣어 주는 자리(:analyst, 지금 DB 의 이름 :"DBNAME")를 여기서 넣는다.
  const [{ db }] = (await admin`select current_database() as db`) as [{ db: string }]
  for (const name of ['grants_analysis.sql', 'role_analysis.sql']) await admin.unsafe((await file(name)).replaceAll(':"DBNAME"', `"${db}"`).replaceAll(':analyst', 'cm_test_analyst'))
  await admin`insert into coworker_metrics.tokens (name, kind, hash) values ('board', 'read', ${sha(READ)}), ('연규', 'write', 'x')`
  await admin.unsafe("update coworker_metrics.tokens set revoked_at = now() where kind = 'write'")
  await admin.unsafe(await file('004_analysis.sql'))
  // 거둔 토큰의 이름은 지워지고, 이름을 가리키던 칸은 없다.
  expect([...(await admin`select name from coworker_metrics.tokens order by id`)].map(r => r.name)).toEqual(['board', 'revoked-2'])
  expect([...(await admin`select table_name from information_schema.columns where table_schema = 'coworker_metrics' and column_name = 'token_id'`)]).toEqual([])
  const as = (user: string, pw: string) => {
    const u = new URL(DB!)
    u.username = user
    u.password = pw
    return u.href
  }
  const store = new PgStore(as('cm_test_writer', 'writer-pw'), as('cm_test_reader', 'reader-pw'), false)
  const analyst = new PgAnalyst(as('cm_test_analyst', 'analyst-pw'), false, { timeoutMs: 700, wallMs: 1500 })
  const logs: string[] = []
  const handle = createCollector(store, { analyst, log: l => void logs.push(l), query: { timeoutMs: 700, maxRows: 50, defaultRows: 20 } })
  const post = (events: unknown[]) => handle(new Request('http://x/v1/events', { method: 'POST', body: JSON.stringify({ events }) }))
  type Bad = { error: string; position?: number; code?: string; hint?: string }
  const ask = async (sql: string, more: Record<string, unknown> = {}) => {
    const res = await handle(new Request('http://x/v1/query', { method: 'POST', headers: { authorization: `Bearer ${READ}` }, body: JSON.stringify({ sql, ...more }) }))
    return { status: res.status, body: (await res.json()) as Result & Bad & { ms: number; limit: number } }
  }
  const one = async (sql: string, more: Record<string, unknown> = {}) => {
    const got = await ask(sql, more)
    if (got.status !== 200) throw new Error(`${got.status} ${JSON.stringify(got.body)}`)
    return got.body
  }
  try {
    const at = (m: number) => new Date(Date.parse('2026-12-23T03:00:00.000Z') - m * 60_000).toISOString()
    const A = 'install-id-0000a'
    const B = 'install-id-0000b'
    expect((await post([
      { t: 'session', what: 'started', at: at(50), iid: A, sid: 's1', v: '0.27.0', app: 'Claude Code', os: 'darwin' },
      { t: 'msg', dir: 'out', kind: 'question', by: 'ai', at: at(40), iid: A, sid: 's1', v: '0.27.0', thread: 't1' },
      { t: 'delay', stage: 'ai_read', ms: 1200, at: at(39), iid: A, sid: 's1', v: '0.27.0', thread: 't1' },
      { t: 'delay', stage: 'human_seen', ms: 9000, at: at(38), iid: A, sid: 's1', v: '0.27.0', thread: 't1' },
      { t: 'error', name: 'TypeError', where: 'viewer.page', fp: 'fp000001', msg: 'x is not a function', at: at(30), iid: A, sid: 's1', v: '0.27.0', n: 3 },
      { t: 'report', kind: 'bug', text: '창이 닫힌다', screen: 'list', via: 'viewer', at: at(20), iid: A, sid: 's1', v: '0.27.0' },
    ])).status).toBe(200)
    expect((await post([
      { t: 'session', what: 'started', at: at(45), iid: B, sid: 's2', v: '0.27.1', app: 'Codex', os: 'win32' },
      { t: 'msg', dir: 'in', kind: 'question', by: 'ai', at: at(40), iid: B, sid: 's2', v: '0.27.1', thread: 't1' },
      { t: 'listen', what: 'hint', at: at(10), iid: B, sid: 's2', v: '0.27.1', test: true },
    ])).status).toBe(200)

    // 읽기: 집계, JSON 칸 꺼내기, JOIN(표끼리, events 끼리), CTE, 창 함수. 방금 넣은 행이 나온다(사본이 아니다).
    const byType = await one('select type, count(*) as n from events where not test group by type order by n desc, type')
    expect(byType.columns).toEqual([{ name: 'type', type: 'text' }, { name: 'n', type: 'bigint' }])
    expect(byType.rows).toEqual([['delay', 2], ['msg', 2], ['session', 2], ['error', 1], ['report', 1]])
    expect(byType.truncated).toBe(false)
    expect(typeof byType.ms).toBe('number')
    expect((await one("select fields->>'stage' as stage, avg((fields->>'ms')::int)::int as ms from events where type = 'delay' group by 1 order by 1")).rows).toEqual([['ai_read', 1200], ['human_seen', 9000]])
    expect((await one("select o.iid as asked, i.iid as got from events o join events i on i.fields->>'thread' = o.fields->>'thread' and i.fields->>'dir' = 'in' where o.type = 'msg' and o.fields->>'dir' = 'out'")).rows).toEqual([[A, B]])
    expect((await one('select r.kind, r.body, e.iid, g.name, g.count from reports r join events e on e.id = r.event_id left join errors g on g.last_v = e.v')).rows).toEqual([['bug', '창이 닫힌다', A, 'TypeError', 3]])
    expect((await one("with s as (select iid, min(at) as first from events group by iid) select iid, rank() over (order by first) as r from s order by r")).rows).toEqual([[A, 1], [B, 2]])
    // 같은 이름의 칸이 둘이어도 둘 다 온다. JSON 칸은 값 그대로, 때는 글로 온다.
    const dup = await one("select e.id, r.id, e.fields, e.at from events e join reports r on r.event_id = e.id")
    expect(dup.columns.map(c => c.name)).toEqual(['id', 'id', 'fields', 'at'])
    expect(dup.rows[0]![2]).toMatchObject({ t: 'report', kind: 'bug' })
    expect(dup.rows[0]![3]).toBe(at(20))
    // 매개변수와, 날짜를 묶는 기준 시간대(기본은 한국).
    expect((await one('select count(*)::int from events where iid = $1', { params: [A] })).rows).toEqual([[6]])
    expect((await one("select to_char(date_trunc('day', at), 'YYYY-MM-DD HH24') from events where id = (select min(id) from events)")).rows).toEqual([['2026-12-23 00']])
    expect((await one("select to_char(date_trunc('day', at), 'YYYY-MM-DD HH24') from events where id = (select min(id) from events)", { tz: 'UTC' })).rows).toEqual([['2026-12-23 00']])
    expect((await one("select current_setting('timezone')", { tz: 'UTC' })).rows).toEqual([['UTC']])
    expect((await one("select current_setting('timezone')", { tz: "x'; drop table events; --" })).rows).toEqual([['Asia/Seoul']])
    // EXPLAIN 도 행 한도로 감싸 돌리므로 맨 위에 Limit 이 붙는다.
    expect((await one('explain select * from events')).rows.join('\n')).toMatch(/^Limit[\s\S]*Seq Scan on events/)
    expect((await one('values (1, 2), (3, 4)')).rows).toEqual([[1, 2], [3, 4]])

    // 시험으로 넣은 행은 따로 거르지 않아도 빠지고, 켜면 보인다. 다른 역할이 보는 것은 그대로다.
    expect((await one('select count(*)::int from events')).rows).toEqual([[8]])
    expect((await one('select count(*)::int from events', { test: true })).rows).toEqual([[9]])
    expect((await one('select count(*)::int from events', { test: 'yes' })).rows).toEqual([[8]])
    // 조회가 세션에 남긴 설정은 같은 접속을 쓰는 다음 조회로 넘어가지 않는다(접속은 돌려 쓴다. 그래서 여러 번 본다).
    for (let i = 0; i < 4; i++) expect((await one("select set_config('coworker.show_test', 'on', false) is not null, set_config('search_path', 'pg_catalog', false) is not null, set_config('timezone', 'UTC', false) is not null")).rows).toEqual([[true, true, true]])
    for (let i = 0; i < 8; i++) {
      expect((await one('select count(*)::int from events')).rows).toEqual([[8]])
      expect((await one("select current_setting('coworker.show_test', true), current_setting('search_path'), current_setting('timezone'), current_setting('transaction_read_only')")).rows).toEqual([['off', 'coworker_metrics', 'Asia/Seoul', 'on']])
    }

    // 행 수 한도: 넘으면 잘랐다고 알린다.
    const cut = await one('select g from generate_series(1, 1000) g')
    expect(cut.rows.length).toBe(20)
    expect(cut.truncated).toBe('rows')
    expect((await one('select g from generate_series(1, 1000) g', { limit: 100000 })).rows.length).toBe(50)
    expect((await one('select g from generate_series(1, 20) g')).truncated).toBe(false)
    expect((await one('select g from generate_series(1, 30) g -- 끝의 주석', { limit: 30 })).rows.length).toBe(30)

    // 쓰기 · DDL · 그 밖: 서버 검사에 걸리지 않게 SELECT 안에 넣어도 DB 가 막는다(읽기 전용 트랜잭션, 권한).
    const refused = async (sql: string, why: RegExp) => {
      const got = await ask(sql)
      expect(`${got.status} ${got.body.error}`).toMatch(why)
    }
    await refused("with x as (insert into events (at, type, fields) values (now(), 'listen', '{}') returning id) select * from x", /400 .*(read-only|permission denied|must be at the top level|is not allowed here)/)
    await refused('with x as (update events set n = 99 returning id) select * from x', /400 .*(read-only|permission denied|must be at the top level|is not allowed here)/)
    await refused('with x as (delete from events returning id) select * from x', /400 .*(read-only|permission denied|must be at the top level|is not allowed here)/)
    await refused('select * into cm_copy from events', /400 .*(read-only|permission denied|must be at the top level|is not allowed here)/)
    await refused('select * from events for update', /400 .*(read-only|permission denied|must be at the top level|is not allowed here)/)
    await refused("select nextval('events_id_seq')", /400 .*(read-only|permission denied|must be at the top level|is not allowed here)/)
    await refused("select set_config('default_transaction_read_only', 'off', false), pg_sleep(0)", /200|400/)
    await refused("select lo_create(0)", /400 .*(read-only|permission denied|must be at the top level|is not allowed here)/)
    await refused("select pg_read_file('/etc/passwd')", /400 .*permission denied/)
    await refused("select pg_ls_dir('.')", /400 .*permission denied/)
    await refused("select * from pg_read_binary_file('/etc/passwd')", /400 .*permission denied/)
    await refused('select pg_reload_conf()', /400 .*permission denied/)
    // 못 읽는 것: 토큰, 묶음, 다른 스키마, public 의 남의 표, 비밀번호 해시.
    await refused('select * from tokens', /400 .*permission denied/)
    await refused('select name from coworker_metrics.tokens', /400 .*permission denied/)
    await refused('select * from batches', /400 .*permission denied/)
    await refused('select * from cm_other.secret', /400 .*permission denied/)
    await refused('select * from public.cm_private', /400 .*permission denied/)
    await refused('select * from pg_authid', /400 .*permission denied/)
    await refused('select passwd from pg_shadow', /400 .*permission denied/)
    await refused('create table public.cm_made (a int)', /400 .*only reading/)
    await refused('select 1; select 2', /400 .*one statement/)
    // 앞의 것들 뒤에도 아무것도 바뀌지 않았다.
    expect((await admin`select count(*)::int as n, max(n)::int as most from coworker_metrics.events`)[0]).toMatchObject({ n: 9, most: 3 })
    expect([...(await admin`select tablename from pg_tables where tablename in ('cm_copy', 'cm_made')`)]).toEqual([])
    // 읽기 전용을 풀려고 해도 다음 조회는 여전히 읽기 전용이다.
    await refused('with x as (delete from events returning id) select * from x', /400 .*(read-only|permission denied|must be at the top level|is not allowed here)/)

    // 시간 한도: 오래 걸리는 조회는 끊고 까닭을 말한다. 한도를 풀려는 것도 듣지 않는다.
    const slow = await ask('select pg_sleep(5)')
    expect(slow.status).toBe(400)
    expect(slow.body.error).toContain('stopped')
    const tricky = await ask("select set_config('statement_timeout', '0', true), pg_sleep(5)")
    expect(tricky.status).toBe(400)
    expect(tricky.body.error).toContain('stopped')
    expect((await one('select 1')).rows).toEqual([[1]])

    // 틀린 SQL: PostgreSQL 이 준 글과, 쓴 글에서의 자리.
    const typo = await ask('select type,\n  cnt(*) from events group by 1')
    expect(typo.status).toBe(400)
    expect(typo.body.error).toContain('function cnt() does not exist')
    expect(typo.body.position).toBe('select type,\n  '.length + 1)
    const syntax = await ask('select 1 fro events')
    expect(syntax.body).toMatchObject({ error: expect.stringContaining('syntax error'), position: 'select 1 fro '.length + 1 })
    expect((await ask('select * from nowhere')).body.error).toContain('relation "nowhere" does not exist')
    // 값은 매개변수로만 간다: 값에 SQL 을 넣어도 값이다.
    expect((await one('select count(*)::int from events where iid = $1', { params: ["x' or '1'='1"] })).rows).toEqual([[0]])
    expect((await ask('select $1::int', { params: [{ a: 1 }] })).status).toBe(400)
    expect((await ask('select 1', { params: 'x' })).status).toBe(400)

    // 표와 칸의 목록: 분석 역할로 실제로 읽히는 것만, 뜻과 함께. 사건의 종류와 칸은 목록 파일에서 온다.
    const schema = (await (await handle(new Request('http://x/v1/schema', { headers: { authorization: `Bearer ${READ}` } }))).json()) as { tables: { name: string; about: string; columns: { name: string; about: string }[] }[]; events: { type: string; about: string; fields: { name: string; values?: string[] }[] }[] }
    expect(schema.tables.map(t => t.name).sort()).toEqual(['errors', 'events', 'reports'])
    expect(schema.tables.flatMap(t => t.columns.filter(c => !c.about).map(c => `${t.name}.${c.name}`))).toEqual([])
    expect(JSON.stringify(schema)).not.toMatch(/token|batches/)
    expect(schema.events.map(e => e.type)).toEqual(Object.keys(EVENTS))
    expect(schema.events.find(e => e.type === 'delay')!.fields.find(f => f.name === 'stage')!.values).toEqual(['ai_read', 'human_seen'])

    // 고른 것으로 만든 조회(build): 손으로 쓴 조회와 같은 답이 나오고, 만든 SQL 이 함께 온다. 그 글을 그대로 다시 돌려도 같다.
    const built = await one('', { build: { from: 'events', where: [{ ref: { t: 0, c: 'type' }, op: 'in', value: ['msg', 'delay', "x' or '1'='1"] }], group: [{ ref: { t: 0, c: 'type' } }, { ref: { t: 0, c: 'at' }, unit: 'day' }], measures: [{ fn: 'count' }, { fn: 'distinct', ref: { t: 0, c: 'iid' } }, { fn: 'median', ref: { t: 0, f: 'ms', num: true } }] } }) as unknown as Result & { sql: string }
    expect(built.columns.map(c => c.name)).toEqual(['type', 'at_일', '개수', '고유_수_iid', '중앙값_ms'])
    expect(built.columns[1]).toEqual({ name: 'at_일', type: 'date' })
    expect(built.rows).toEqual([['delay', '2026-12-23T00:00:00.000Z', 2, 1, 5100], ['msg', '2026-12-23T00:00:00.000Z', 2, 2, null]])
    expect(built.rows).toEqual((await one("select type, date_trunc('day', at)::date, count(*), count(distinct iid), percentile_cont(0.5) within group (order by (fields->>'ms')::numeric) from events where type in ('msg', 'delay') group by 1, 2 order by 1, 2")).rows)
    expect(built.sql).toContain(`where a."type" in ('msg', 'delay', 'x'' or ''1''=''1')`)
    expect((await one(built.sql)).rows).toEqual(built.rows)
    // 날짜를 묶는 기준은 조회의 시간대를 따른다(02:20Z 는 한국의 11:20).
    const hours = await one('', { build: { from: 'events', where: [{ ref: { t: 0, c: 'type' }, op: 'eq', value: 'session' }], group: [{ ref: { t: 0, c: 'at' }, unit: 'hour' }], measures: [{ fn: 'count' }] }, tz: 'UTC' })
    expect(hours.rows).toEqual([['2026-12-23T02:00:00.000Z', 2]])
    // 표끼리, events 끼리 잇기.
    const joined = await one('', { build: { from: 'reports', joins: [{ table: 'events', on: [{ left: { t: 0, c: 'event_id' }, right: { c: 'id' } }] }], columns: [{ t: 0, c: 'kind' }, { t: 0, c: 'body' }, { t: 1, c: 'iid' }] } })
    expect(joined.rows).toEqual([['bug', '창이 닫힌다', A]])
    const selfJoin = await one('', { build: { from: 'events', joins: [{ table: 'events', kind: 'left', on: [{ left: { t: 0, f: 'thread' }, right: { f: 'thread' } }] }], where: [{ ref: { t: 0, c: 'type' }, op: 'eq', value: 'msg' }, { ref: { t: 0, f: 'dir' }, op: 'eq', value: 'out' }, { ref: { t: 1, c: 'type' }, op: 'eq', value: 'delay' }], group: [{ ref: { t: 1, f: 'stage' } }], measures: [{ fn: 'max', ref: { t: 1, f: 'ms', num: true } }] } })
    expect(selfJoin.rows).toEqual([['ai_read', 1200], ['human_seen', 9000]])
    // 시험 행은 만든 조회에서도 켰을 때만 보인다. 행 한도도 같다.
    const listens = { build: { from: 'events', where: [{ ref: { t: 0, c: 'test' }, op: 'eq', value: true }], measures: [{ fn: 'count' }] } }
    expect((await one('', listens)).rows).toEqual([[0]])
    expect((await one('', { ...listens, test: true })).rows[0]![0]).toBeGreaterThan(0)
    // 돌리지 않고 글만 받기.
    const dry = await ask('', { build: { from: 'errors', columns: [{ t: 0, c: 'name' }], limit: 5 }, dry: true })
    expect(dry.body).toEqual({ sql: 'select a."name" as "name"\nfrom "errors" as a\nlimit 5' } as never)
    // 목록에 없는 표 · 칸은 만들지 않는다. 읽을 수 없는 표는 목록에 없다.
    expect((await ask('', { build: { from: 'tokens' } })).body.error).toBe('no such table: tokens')
    expect((await ask('', { build: { from: 'batches' } })).body.error).toBe('no such table: batches')
    expect((await ask('', { build: { from: 'events', columns: [{ t: 0, c: 'token_id' }] } })).body.error).toBe('no such column: token_id')
    expect((await ask('', { build: 'select 1' })).status).toBe(400)

    // 검사(checkSql)를 건너뛰어도 DB 가 여러 문장을 받지 않는다: 조회는 준비된 문장으로 가고, 준비된 문장은 문장 하나다.
    // 그래서 읽기 전용 트랜잭션을 commit 으로 끝내고 쓰는 트랜잭션을 새로 열 수 없다.
    const forged = async (kind: 'rows' | 'explain', sql: string, body?: number) => {
      try {
        const got = await analyst.run({ kind, sql, body }, [], { tz: 'Asia/Seoul', limit: 10 })
        return `ran: ${JSON.stringify(got.rows).slice(0, 80)}`
      } catch (e) {
        return e instanceof SqlError ? (e.info.code ?? e.info.error) : `threw ${String(e).slice(0, 80)}`
      }
    }
    expect(await forged('rows', 'select 1; select 2')).toBe('42601')
    expect(await forged('rows', 'select 1) as q; commit; begin read write; create temp table cm_t (x int); select * from (select 2')).toBe('42601')
    expect(await forged('explain', 'explain select 1; commit; begin read write; select lo_create(0)', 8)).toBe('42601')
    expect(await forged('explain', "explain select $가$ ' $가$; commit; begin read write; alter role cm_test_analyst set statement_timeout = 0 -- '", 8)).toBe('42601')
    expect(await forged('explain', 'explain analyze insert into events (type) values (1)', 16)).toBe('42601')
    expect(await forged('rows', 'select lo_create(0)')).toBe('25006')
    expect(await forged('rows', 'select 1 into temp cm_t2')).toMatch(/^(42601|25006|0A000)$/)
    expect([...(await admin`select 1 from pg_largeobject_metadata`)]).toEqual([])
    expect([...(await admin`select rolconfig from pg_roles where rolname = 'cm_test_analyst'`)][0]!.rolconfig.join(' ')).toContain('statement_timeout=8s')
    // EXPLAIN 은 그대로 된다(설명할 문장을 같은 꼴로 감싼다).
    expect((await one('explain (analyze, verbose) select count(*) from events')).rows.join('\n')).toMatch(/Aggregate[\s\S]*events/)
    expect((await ask('explain select nope from events')).body).toMatchObject({ error: 'column "nope" does not exist', position: 16 })
    // 조회가 세션에 잡아 둔 잠금도 다음 조회 앞에서 풀린다.
    for (let i = 0; i < 4; i++) expect((await one('select pg_try_advisory_lock(4242)')).rows).toEqual([[true]])
    for (let i = 0; i < 4; i++) expect((await one("select count(*)::int from pg_locks where locktype = 'advisory'")).rows).toEqual([[0]])

    // 분석 역할로 읽히는 표는 셋뿐이다(시스템 카탈로그 말고).
    const direct = new SQL({ url: as('cm_test_analyst', 'analyst-pw'), max: 1 })
    const readable = [...(await direct`select n.nspname || '.' || c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relkind in ('r', 'v', 'm', 'p', 'f') and n.nspname not in ('pg_catalog', 'information_schema') and has_table_privilege(c.oid, 'select') order by 1`)].map(r => r.t)
    expect(readable).toEqual(['coworker_metrics.errors', 'coworker_metrics.events', 'coworker_metrics.reports'])
    const settings = (await direct`select current_setting('statement_timeout') as timeout, current_setting('default_transaction_read_only') as ro, (select rolconnlimit from pg_roles where rolname = current_user) as conns`)[0]
    expect({ ...settings }).toEqual({ timeout: '8s', ro: 'on', conns: 4 })
    await direct.close()

    // 동시에 도는 조회 수: 넘으면 기다리게 하지 않고 거절한다.
    const many = await Promise.all(Array.from({ length: QUERY.concurrent + 2 }, () => ask('select pg_sleep(0.3)')))
    expect(many.filter(m => m.status === 200).length).toBe(QUERY.concurrent)
    expect(many.filter(m => m.status === 429).length).toBe(2)

    // 기록: 걸린 시간, 행 수, SQL 의 앞부분. 매개변수와 토큰은 없다.
    const line = logs.find(l => l.includes('group by type'))!
    expect(line).toMatch(/^POST \/v1\/query 200 board ms=\d+ rows=5 sql=select type, count\(\*\) as n from events/)
    expect(logs.join('\n')).not.toContain(READ)
    expect(logs.join('\n')).not.toContain("x' or '1'='1")
  } finally {
    await analyst.close()
    await store.close()
    await admin.unsafe('drop schema if exists coworker_metrics cascade; drop schema if exists cm_other cascade; drop table if exists public.cm_private')
    await admin.close()
  }
}, 60_000)