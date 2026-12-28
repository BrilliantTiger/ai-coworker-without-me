import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { createCollector, SAVED, savedBody } from '../metrics/server'
import { MemoryStore, PgStore, type Saved, type Store } from '../metrics/store'

// 팀이 분석 화면에서 이름 붙여 저장한 조회와 보드(GET · POST /v1/saved). 지우기는 표시만 하고, 되살릴 수 있고, 때가 지났다고 없어지지 않는다.
const READ = 'read-token-0123456789abcdef'
const sha = (s: string) => createHash('sha256').update(s).digest('hex')

async function exercise(store: Store, handle: (req: Request) => Promise<Response>) {
  const call = async (method: 'GET' | 'POST', body?: unknown, token: string | null = READ) => {
    const res = await handle(new Request('http://x/v1/saved', { method, headers: token ? { authorization: `Bearer ${token}` } : {}, ...(method === 'POST' ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}) }))
    return { status: res.status, body: (await res.json()) as { item?: Saved; items?: Saved[]; error?: string } }
  }
  const list = async () => (await call('GET')).body.items!
  // 토큰 없이는 읽지도 쓰지도 못한다.
  expect((await call('GET', undefined, null)).status).toBe(401)
  expect((await call('POST', { op: 'save', kind: 'query', name: 'x', body: { sql: 'select 1' } }, null)).status).toBe(401)
  expect((await call('POST', { op: 'save', kind: 'query', name: 'x', body: { sql: 'select 1' } }, 'wrong-token-0123456789abcdef')).status).toBe(401)
  expect(await list()).toEqual([])

  // 저장: 조회 글과 그래프 설정만 남는다. 모르는 칸은 버린다.
  const chart = { kind: 'bar', x: 0, ys: [1], series: -1, agg: 'sum' }
  const made = await call('POST', { op: 'save', kind: 'query', name: '  날마다 사건 수  ', body: { sql: 'select 1 as a, 2 as b', tz: 'UTC', test: true, tab: 'chart', chart, rows: [[1, 2]], who: '연규' } })
  expect(made.status).toBe(200)
  const q1 = made.body.item!
  expect(q1).toMatchObject({ kind: 'query', name: '날마다 사건 수', body: { sql: 'select 1 as a, 2 as b', tz: 'UTC', test: true, tab: 'chart', chart } })
  expect(Object.keys(q1.body as object).sort()).toEqual(['chart', 'sql', 'tab', 'test', 'tz'])
  expect(Object.keys(q1).sort()).toEqual(['body', 'created_at', 'id', 'kind', 'name', 'updated_at'])
  // 고치기(같은 id), 복제(id 없이 다시 저장).
  const edited = await call('POST', { op: 'save', id: q1.id, kind: 'query', name: '날마다 사건', body: { sql: 'select 3' } })
  expect(edited.body.item).toMatchObject({ id: q1.id, name: '날마다 사건', body: { sql: 'select 3', tz: 'Asia/Seoul', test: false, tab: 'table' } })
  const copy = (await call('POST', { op: 'save', kind: 'query', name: '날마다 사건 (복사)', body: edited.body.item!.body })).body.item!
  expect(copy.id).not.toBe(q1.id)
  // 보드: 저장한 조회의 id 들. 같은 것은 한 번만.
  const board = (await call('POST', { op: 'save', kind: 'board', name: '주간 보드', body: { items: [q1.id, copy.id, q1.id] } })).body.item!
  expect(board).toMatchObject({ kind: 'board', body: { items: [q1.id, copy.id] } })
  expect((await list()).map(i => [i.kind, i.name])).toEqual([['query', '날마다 사건'], ['query', '날마다 사건 (복사)'], ['board', '주간 보드']])

  // 지우기는 표시다. 목록에 남고, 되살리면 그대로 돌아온다. 지운 것은 고치지 못한다.
  const gone = await call('POST', { op: 'delete', id: copy.id })
  expect(gone.body.item!.deleted_at).toMatch(/^\d{4}-/)
  expect((await list()).find(i => i.id === copy.id)!.deleted_at).toBeDefined()
  expect((await call('POST', { op: 'save', id: copy.id, kind: 'query', name: 'x', body: { sql: 'select 1' } })).status).toBe(404)
  const back = await call('POST', { op: 'restore', id: copy.id })
  expect(back.body.item).toMatchObject({ id: copy.id, name: '날마다 사건 (복사)', body: copy.body as object })
  expect(back.body.item!.deleted_at).toBeUndefined()
  // 종류를 바꿔 고칠 수 없고, 없는 것은 없다고 한다.
  expect((await call('POST', { op: 'save', id: q1.id, kind: 'board', name: 'x', body: { items: [] } })).status).toBe(404)
  expect((await call('POST', { op: 'delete', id: 999_999 })).status).toBe(404)

  // 받지 않는 것.
  const no = async (body: unknown) => { const r = await call('POST', body); return r.status === 400 || r.status === 413 ? r.body.error : `accepted ${r.status}` }
  expect(await no('not json')).toMatch(/^send JSON/)
  expect(await no([])).toMatch(/^send JSON/)
  expect(await no({ op: 'drop', id: 1 })).toBe('op: save, delete or restore')
  expect(await no({ op: 'delete' })).toBe('bad id')
  expect(await no({ op: 'delete', id: '1; drop table saved' })).toBe('bad id')
  expect(await no({ op: 'save', kind: 'table', name: 'x', body: {} })).toBe('kind: query or board')
  expect(await no({ op: 'save', kind: 'query', name: '', body: { sql: 'select 1' } })).toMatch(/^name:/)
  expect(await no({ op: 'save', kind: 'query', name: 'x'.repeat(SAVED.name + 1), body: { sql: 'select 1' } })).toMatch(/^name:/)
  expect(await no({ op: 'save', kind: 'query', name: 'a\nb', body: { sql: 'select 1' } })).toMatch(/^name:/)
  expect(await no({ op: 'save', kind: 'query', name: 'x', body: { sql: '' } })).toBe('query: sql is missing or too long')
  expect(await no({ op: 'save', kind: 'query', name: 'x', body: { sql: 'select 1', chart: 'bar' } })).toBe('query: chart is not a small object')
  expect(await no({ op: 'save', kind: 'query', name: 'x', body: { sql: 'select 1', chart: { title: 'x'.repeat(3000) } } })).toBe('query: chart is not a small object')
  // jsonb 가 받지 않는 NUL 은 서버 오류가 아니라 거절이다.
  expect(await no({ op: 'save', kind: 'query', name: 'x', body: { sql: 'select 1\u0000' } })).toBe('body: a NUL character cannot be stored')
  expect(await no({ op: 'save', kind: 'query', name: 'x', body: { sql: 'select 1', chart: { title: 'a\u0000b' } } })).toBe('body: a NUL character cannot be stored')
  expect(await no({ op: 'save', kind: 'board', name: 'x', body: { items: ['1'] } })).toMatch(/^board:/)
  expect(await no({ op: 'save', kind: 'board', name: 'x', body: { items: Array.from({ length: SAVED.board + 1 }, (_, i) => i + 1) } })).toMatch(/^board:/)
  expect(await no({ op: 'save', kind: 'query', name: 'x', body: { sql: `select '${'가'.repeat(30_000)}'` } })).toBe('too large')
  // 이름과 글은 값으로만 들어간다.
  const odd = (await call('POST', { op: 'save', kind: 'query', name: "x'); drop table saved; --", body: { sql: "select ''' ; drop table events; --'" } })).body.item!
  expect((await list()).find(i => i.id === odd.id)).toMatchObject({ name: "x'); drop table saved; --", body: { sql: "select ''' ; drop table events; --'" } })
  expect((await list()).length).toBe(4)
}

test('saved queries and boards: save, edit, copy, delete as a mark, restore', async () => {
  const store = new MemoryStore()
  store.tokens.set(sha(READ), { id: 3, name: 'board', kind: 'read' })
  await exercise(store, createCollector(store))
  expect(savedBody('query', { sql: 'select 1', tz: 'Europe/Paris' })).toMatchObject({ tz: 'Asia/Seoul' })
  // 살아 있는 것의 수에 한도가 있다. 지운 것은 세지 않는다.
  const full = new MemoryStore()
  full.tokens.set(sha(READ), { id: 3, name: 'board', kind: 'read' })
  const handle = createCollector(full)
  for (let i = 0; i < SAVED.items; i++) await full.saveItem({ kind: 'query', name: `q${i}`, body: { sql: 'select 1' } })
  const post = (body: unknown) => handle(new Request('http://x/v1/saved', { method: 'POST', headers: { authorization: `Bearer ${READ}` }, body: JSON.stringify(body) }))
  expect((await post({ op: 'save', kind: 'query', name: 'one more', body: { sql: 'select 1' } })).status).toBe(400)
  expect((await post({ op: 'delete', id: 1 })).status).toBe(200)
  expect((await post({ op: 'save', kind: 'query', name: 'one more', body: { sql: 'select 1' } })).status).toBe(200)
  // 되살리는 것도 그 수에 든다: 꽉 찬 채로는 되살리지 못한다. 꽉 찬 채로도 있는 것을 고칠 수는 있다.
  const back = await post({ op: 'restore', id: 1 })
  expect(back.status).toBe(400)
  expect(((await back.json()) as { error: string }).error).toMatch(/^at most 500 saved items/)
  expect((await full.saved()).filter(i => !i.deleted_at).length).toBe(SAVED.items)
  expect((await post({ op: 'save', id: 2, kind: 'query', name: 'renamed', body: { sql: 'select 2' } })).status).toBe(200)
  expect((await post({ op: 'delete', id: 2 })).status).toBe(200)
  expect((await post({ op: 'restore', id: 1 })).status).toBe(200)
})

test('saved items cannot fill the table: a cap on all rows, deleted ones included, and on writes a minute', async () => {
  let clock = Date.parse('2026-12-23T00:00:00Z')
  const store = new MemoryStore()
  store.tokens.set(sha(READ), { id: 3, name: 'board', kind: 'read' })
  const handle = createCollector(store, { now: () => clock })
  const post = (body: unknown) => handle(new Request('http://x/v1/saved', { method: 'POST', headers: { authorization: `Bearer ${READ}` }, body: JSON.stringify(body) }))
  const one = { op: 'save', kind: 'query', name: 'q', body: { sql: 'select 1' } }
  // 1분에 받는 쓰기.
  for (let i = 0; i < SAVED.writes; i++) expect((await post(one)).status).toBe(200)
  expect((await post(one)).status).toBe(429)
  expect((await post({ op: 'delete', id: 1 })).status).toBe(429)
  clock += 61_000
  expect((await post({ op: 'delete', id: 1 })).status).toBe(200)
  // 지운 것까지 합친 수: 지우고 새로 만들기를 되풀이해도 표가 끝없이 자라지 않는다.
  for (let i = store.items.length; i < SAVED.total; i++) { const made = await store.saveItem({ kind: 'query', name: 'old', body: { sql: 'select 1' } }); await store.markSaved(made!.id, true) }
  clock += 61_000
  const refused = await post(one)
  expect(refused.status).toBe(400)
  expect(((await refused.json()) as { error: string }).error).toMatch(/^at most 5000 saved items in all/)
  // 지운 것을 되살려 고쳐 쓰는 길은 열려 있다.
  expect((await post({ op: 'restore', id: 1 })).status).toBe(200)
  expect((await post({ op: 'save', id: 1, kind: 'query', name: 'reused', body: { sql: 'select 2' } })).status).toBe(200)
})

const DB = process.env.METRICS_TEST_DB
test.skipIf(!DB)('with PostgreSQL: the same, and the writer role cannot remove a saved row while the analysis role cannot see the table', async () => {
  const { SQL } = await import('bun')
  const admin = new SQL({ url: DB!, max: 1 })
  const file = async (name: string) => await Bun.file(new URL(`../metrics/migrations/${name}`, import.meta.url)).text()
  const [{ db }] = (await admin`select current_database() as db`) as [{ db: string }]
  await admin.unsafe('drop schema if exists coworker_metrics cascade')
  for (const name of ['001_init.sql', '002_anonymous.sql', '003_common.sql', '004_analysis.sql', '005_saved.sql', '005_saved.sql', '006_who.sql']) await admin.unsafe(await file(name))
  await admin.unsafe(`
    do $$ begin
      if not exists (select from pg_roles where rolname = 'cm_test_writer') then create role cm_test_writer login password 'writer-pw'; end if;
      if not exists (select from pg_roles where rolname = 'cm_test_reader') then create role cm_test_reader login password 'reader-pw'; end if;
      if not exists (select from pg_roles where rolname = 'cm_test_analyst') then create role cm_test_analyst login password 'analyst-pw'; end if;
    end $$;`)
  const put = (text: string) => text.replaceAll(':"DBNAME"', `"${db}"`).replaceAll(':writer', 'cm_test_writer').replaceAll(':reader', 'cm_test_reader').replaceAll(':analyst', 'cm_test_analyst')
  for (const name of ['grants.sql', 'grants_analysis.sql', 'role_analysis.sql', 'grants_saved.sql']) await admin.unsafe(put(await file(name)))
  await admin`insert into coworker_metrics.tokens (name, kind, hash) values ('board', 'read', ${sha(READ)})`
  const as = (user: string, pw: string) => { const u = new URL(DB!); u.username = user; u.password = pw; return u.href }
  const store = new PgStore(as('cm_test_writer', 'writer-pw'), as('cm_test_reader', 'reader-pw'), false)
  const refused = async (url: string, sql: string) => {
    const c = new SQL({ url, max: 1 })
    try { await c.unsafe(sql); return 'ran' } catch (e) { return (e as { errno?: string }).errno ?? String(e) } finally { await c.close() }
  }
  try {
    await exercise(store, createCollector(store))
    // 쓰기 역할은 행을 지우지 못한다(지우기는 표시다). 읽기 역할은 쓰지 못한다. 분석 역할은 이 표를 읽지 못한다.
    expect(await refused(as('cm_test_writer', 'writer-pw'), 'delete from coworker_metrics.saved')).toBe('42501')
    expect(await refused(as('cm_test_writer', 'writer-pw'), 'truncate coworker_metrics.saved')).toBe('42501')
    expect(await refused(as('cm_test_reader', 'reader-pw'), "update coworker_metrics.saved set name = 'x'")).toBe('42501')
    expect(await refused(as('cm_test_analyst', 'analyst-pw'), 'begin read only; select * from coworker_metrics.saved')).toBe('42501')
    expect(Number(((await admin`select count(*) as n from coworker_metrics.saved`) as { n: string }[])[0]!.n)).toBe(4)
  } finally {
    await store.close()
    await admin.unsafe('drop schema if exists coworker_metrics cascade')
    await admin.close()
  }
}, 60_000)