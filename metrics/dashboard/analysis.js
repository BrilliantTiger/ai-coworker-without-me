'use strict'
// coworker 분석. 수집 DB 에 SELECT 한 문장을 묻고(api/v1/query), 결과를 표와 고른 종류의 그래프로 본다.
// 받은 값은 모두 textContent 로만 넣는다. 그래프는 캔버스에 그리고 풍선말도 캔버스에 그린다(HTML 로 풀어 넣는 길이 없다).
;(function () {
  var cfg = window.METRICS_CONFIG || { url: 'api' }
  var $ = function (id) { return document.getElementById(id) }
  var PALETTE = ['#4353c4', '#f2845c', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#8b5fd6', '#ec4647']
  var NAVY = '#24295c', INK = '#1c1f3a', MUTED = '#5d6183', LINE = '#dcdeea'
  var PAGE = 100
  var MAX_SERIES = 8
  var editor, schema, chart
  var result = null
  var view = { sort: null, hidden: {}, order: [], page: 0 }
  var boardId = 0
  var running = null
  var pending = null
  // 그래프를 다른 자리(보드의 칸)에 그릴 때만 채운다. 비어 있으면 분석 화면의 그래프 자리다.
  var stage = null
  var saved = []
  var current = null
  var lastBuild = null
  var lastHist = null
  var boardCharts = []

  // 주소의 # 뒤에 지금 보는 것(조회, 날짜 기준, 그래프 설정)을 싣는다. 그 주소를 받은 팀원에게 같은 것이 열린다.
  // # 뒤는 서버로 가지 않는다. 결과가 아니라 조회만 실리므로, 여는 사람이 그때의 DB 에 다시 묻는다.
  function encode(o) { return btoa(unescape(encodeURIComponent(JSON.stringify(o)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') }
  function decode(s) { try { return JSON.parse(decodeURIComponent(escape(atob(s.replace(/-/g, '+').replace(/_/g, '/'))))) } catch (e) { return null } }
  function remember() {
    if (!result || stage || boardId) return
    var s = { sql: result.sql, tz: $('tz').value, test: $('test').checked, tab: $('chartview').hidden ? 'table' : 'chart', chart: cf }
    if (current) s.id = current.id
    try { history.replaceState(null, '', '#s=' + encode(s)) } catch (e) {}
  }
  function fromAddress() {
    var m = /^#s=([A-Za-z0-9_-]+)$/.exec(location.hash)
    var s = m && decode(m[1])
    return s && typeof s.sql === 'string' ? s : null
  }

  function h(tag, cls, text) {
    var e = document.createElement(tag)
    if (cls) e.className = cls
    if (text !== undefined && text !== null) e.textContent = String(text)
    for (var i = 3; i < arguments.length; i++) if (arguments[i]) e.appendChild(arguments[i])
    return e
  }
  var fmt = function (n) { return typeof n === 'number' ? n.toLocaleString('ko-KR', { maximumFractionDigits: 3 }) : String(n) }
  var isNum = function (t) { return /^(bigint|smallint|integer|real|double|numeric)$/.test(t) }
  var isTime = function (t) { return /^(timestamptz|timestamp|date)$/.test(t) }
  var pad2 = function (n) { return (n < 10 ? '0' : '') + n }

  // 때는 고른 날짜 기준(한국 시간 / UTC)으로 보인다.
  function showTime(iso, type) {
    var d = new Date(iso)
    if (isNaN(d.getTime())) return String(iso)
    if (type === 'date' || type === 'timestamp') return String(iso).replace('T', ' ').replace(/(\.000)?Z$/, '').replace(/ 00:00:00$/, '')
    var shift = $('tz').value === 'UTC' ? 0 : 9 * 60
    var t = new Date(d.getTime() + shift * 60000)
    var day = t.getUTCFullYear() + '-' + pad2(t.getUTCMonth() + 1) + '-' + pad2(t.getUTCDate())
    var clock = pad2(t.getUTCHours()) + ':' + pad2(t.getUTCMinutes()) + ':' + pad2(t.getUTCSeconds())
    return clock === '00:00:00' ? day : day + ' ' + clock
  }
  function show(v, type) {
    if (v === null || v === undefined) return ''
    if (typeof v === 'object') return JSON.stringify(v)
    if (isTime(type) && typeof v === 'string') return showTime(v, type)
    return String(v)
  }

  function api(path, body) {
    var ctl = new AbortController()
    var p = fetch(cfg.url + path, { method: body ? 'POST' : 'GET', headers: body ? { 'x-coworker-dash': '1', 'content-type': 'application/json' } : { 'x-coworker-dash': '1' }, body: body ? JSON.stringify(body) : undefined, cache: 'no-store', signal: ctl.signal }).then(function (r) {
      return r.json().catch(function () { return { error: '서버의 답을 읽지 못했습니다(' + r.status + ').' } }).then(function (j) { return { status: r.status, body: j } })
    })
    p.abort = function () { ctl.abort() }
    return p
  }

  // ── 표와 칸 ──────────────────────────────────────────────────────────────
  var STARTERS = [
    ["사건 종류마다 몇 건","select type as 종류, fields->>'what' as 갈래, sum(n) as 건수\nfrom events\ngroup by 1, 2\norder by 건수 desc",{"kind":"hbar","x":0,"ys":[2],"series":-1,"agg":"sum","sort":"desc","top":20,"log":false,"labels":false,"second":-1,"title":"","size":-1}],
    ["날마다 사건 수와 설치 수","select date_trunc('day', at)::date as 날, count(*) as 사건, count(distinct iid) as 설치\nfrom events\ngroup by 1\norder by 1",{"kind":"line","x":0,"ys":[1],"series":-1,"agg":"sum","sort":"none","top":0,"log":false,"labels":false,"second":-1,"title":"","size":-1}],
    ["PRD ① 하루 넘게 답하지 않은 결정 요청","-- 생긴 지 24시간이 지났거나 이미 답한 결정 요청 가운데, 24시간 안에 답하지 않은 것의 비율(%).\n-- 「답 안 함」은 답으로 치지 않고, 브릿지가 닫혀 끝난 것은 뺀다. 목표는 10% 이하.\nwith t as (\n  select iid, fields->>'task' as task,\n    min(at) filter (where fields->>'what' = 'created') as 생긴_때,\n    min(at) filter (where fields->>'what' = 'answered' and coalesce(fields->>'how', 'answered') = 'answered') as 답한_때,\n    bool_or(fields->>'what' = 'answered' and fields->>'opened_source' = 'true') as 원문_열음,\n    bool_or(fields->>'what' = 'ended') as 끝남\n  from events\n  where type = 'task' and fields ? 'task'\n  group by 1, 2\n)\nselect 생긴_때::date as 날,\n  round(100.0 * count(*) filter (where 답한_때 is null or 답한_때 - 생긴_때 > interval '24 hours') / count(*), 1) as 하루_넘긴_비율,\n  count(*) filter (where 답한_때 is null or 답한_때 - 생긴_때 > interval '24 hours') as 하루_넘김,\n  count(*) as 결정_요청\nfrom t\nwhere 생긴_때 is not null\n  and not (끝남 and 답한_때 is null)\n  and (답한_때 - 생긴_때 <= interval '24 hours' or now() - 생긴_때 >= interval '24 hours')\ngroup by 1\norder by 1",{"kind":"bar","x":0,"ys":[1],"series":-1,"agg":"sum","sort":"none","top":0,"log":false,"labels":false,"second":-1,"title":"","size":-1}],
    ["PRD ② 상황 파악 시간","-- 대화 보기 화면을 연 때부터 첫 행동까지 걸린 시간(근사치). 목표는 가운데값 30초 이하.\nselect date_trunc('day', at)::date as 날,\n  round((percentile_cont(0.5) within group (order by (fields->>'ms')::numeric) / 1000)::numeric, 1) as 가운데값_초,\n  round(100.0 * count(*) filter (where (fields->>'ms')::numeric <= 30000) / count(*), 1) as 삼십초_안_비율,\n  count(*) as 건수\nfrom events\nwhere type = 'viewer' and fields->>'what' = 'first_action' and fields ? 'ms'\ngroup by 1\norder by 1",{"kind":"line","x":0,"ys":[1],"series":-1,"agg":"sum","sort":"none","top":0,"log":false,"labels":false,"second":-1,"title":"","size":-1}],
    ["PRD ③ 답하기 전에 원문을 연 비율","-- 답한 결정 요청 가운데, 답하기 전에 대화 보기 화면에서 그 대화를 본 것의 비율(%). 목표는 30% 이하.\nwith t as (\n  select iid, fields->>'task' as task,\n    min(at) filter (where fields->>'what' = 'created') as 생긴_때,\n    min(at) filter (where fields->>'what' = 'answered' and coalesce(fields->>'how', 'answered') = 'answered') as 답한_때,\n    bool_or(fields->>'what' = 'answered' and fields->>'opened_source' = 'true') as 원문_열음,\n    bool_or(fields->>'what' = 'ended') as 끝남\n  from events\n  where type = 'task' and fields ? 'task'\n  group by 1, 2\n)\nselect 생긴_때::date as 날,\n  round(100.0 * count(*) filter (where 원문_열음) / count(*), 1) as 원문_연_비율,\n  count(*) filter (where 원문_열음) as 원문_열음,\n  count(*) as 답한_결정\nfrom t\nwhere 생긴_때 is not null and 답한_때 is not null\ngroup by 1\norder by 1",{"kind":"bar","x":0,"ys":[1],"series":-1,"agg":"sum","sort":"none","top":0,"log":false,"labels":false,"second":-1,"title":"","size":-1}],
    ["PRD ④ 대신: 사람이 정한 답과 AI 가 스스로 한 답","-- ④(사람이 고친 비율)는 아직 모으지 않는다. 그 자리에, 보낸 답을 누가 정했는지를 본다.\nselect date_trunc('day', at)::date as 날, fields->>'by' as 정한_쪽, sum(n) as 답\nfrom events\nwhere type = 'msg' and fields->>'dir' = 'out' and fields->>'kind' = 'answer'\ngroup by 1, 2\norder by 1, 2",{"kind":"stack","x":0,"ys":[2],"series":1,"agg":"sum","sort":"none","top":0,"log":false,"labels":false,"second":-1,"title":"","size":-1}],
    ["PRD ⑤ 설치마다 하루에 온 결정 요청","-- 설치마다 (생긴 결정 요청 수 ÷ 그 설치의 사건이 하나라도 있던 날 수).\nwith 쓴_날 as (\n  select iid, count(distinct at::date) as 날수 from events group by 1\n), 요청 as (\n  select iid, count(*) as 수 from events where type = 'task' and fields->>'what' = 'created' group by 1\n)\nselect d.iid as 설치, coalesce(r.수, 0) as 결정_요청, d.날수 as 쓴_날, round(coalesce(r.수, 0)::numeric / d.날수, 2) as 하루에\nfrom 쓴_날 d\nleft join 요청 r using (iid)\norder by 하루에 desc",{"kind":"hbar","x":0,"ys":[3],"series":-1,"agg":"sum","sort":"desc","top":20,"log":false,"labels":false,"second":-1,"title":"","size":-1}],
    ["누가 쓰나: 국가 · 언어 · 모델마다 설치와 사건","-- 사건에 붙은 국가(country), 언어 설정(lang), AI 도구(app), 모델(model)마다 설치 수와 사건 수. 사람 이름은 없다.\n-- 국가 · 지역은 서버가 보낸 쪽 주소로 찾아 붙인 것이다(주소는 저장하지 않는다. VPN 이면 다르게 나올 수 있다).\nselect coalesce(country, '모름') as 국가, coalesce(lang, '모름') as 언어, coalesce(app, '모름') as AI_도구, coalesce(model, '모름') as 모델,\n  count(distinct iid) as 설치, sum(n) as 사건\nfrom events\ngroup by 1, 2, 3, 4\norder by 설치 desc, 사건 desc",{"kind":"hbar","x":0,"ys":[5],"series":-1,"agg":"sum","sort":"desc","top":30,"log":false,"labels":true,"second":-1,"title":"","size":-1}],
    ["기능별 사용","-- 대화 보기 화면의 기능마다 사람이 쓴 횟수와 쓴 설치 수. 한 번도 쓰이지 않은 기능은 여기에 나오지 않는다(현황 화면의 표에는 0 으로 나온다).\nselect fields->>'feature' as 기능, sum(n) as 누른_횟수, count(distinct iid) as 쓴_설치\nfrom events\nwhere type = 'viewer' and fields->>'what' = 'use'\ngroup by 1\norder by 누른_횟수 desc",{"kind":"hbar","x":0,"ys":[1],"series":-1,"agg":"sum","sort":"desc","top":30,"log":false,"labels":true,"second":-1,"title":"","size":-1}],
    ["불편 신호: 무엇이 몇 번, 몇 설치에서","select type as 종류, coalesce(fields->>'what', fields->>'reason', fields->>'kind') as 갈래, sum(n) as 횟수, count(distinct iid) as 설치\nfrom events\nwhere type in ('link', 'blocked', 'tool', 'restore', 'spool', 'listen', 'update', 'keeper')\ngroup by 1, 2\norder by 횟수 desc",{"kind":"hbar","x":1,"ys":[2],"series":0,"agg":"sum","sort":"desc","top":20,"log":false,"labels":false,"second":-1,"title":"","size":-1}],
    ["오류: 판 · OS 마다","select v as 판, os, fields->>'name' as 오류, sum(n) as 횟수, count(distinct iid) as 설치\nfrom events\nwhere type = 'error'\ngroup by 1, 2, 3\norder by 횟수 desc",{"kind":"stack","x":0,"ys":[3],"series":1,"agg":"sum","sort":"none","top":0,"log":false,"labels":false,"second":-1,"title":"","size":-1}],
    ["오류 묶음","select name as 오류, place as 난_곳, count as 횟수, first_v as 처음_판, last_v as 마지막_판, last_seen as 마지막\nfrom errors\norder by last_seen desc"],
    ["설치 추이: 쓴 설치와 새 설치","with 첫날 as (\n  select iid, min(at)::date as 날 from events group by 1\n)\nselect d.날, d.쓴_설치, coalesce(f.새_설치, 0) as 새_설치\nfrom (select at::date as 날, count(distinct iid) as 쓴_설치 from events group by 1) d\nleft join (select 날, count(*) as 새_설치 from 첫날 group by 1) f using (날)\norder by 1",{"kind":"line","x":0,"ys":[1,2],"series":-1,"agg":"sum","sort":"none","top":0,"log":false,"labels":false,"second":-1,"title":"","size":-1}],
    ["신규 설치와 업데이트: 날마다","-- 신규 설치 = 그 설치의 첫 사건이 온 날. 업데이트 = 그 설치가 전에 보낸 어느 판보다도 높은 판의 사건을 처음 보낸 날.\n-- 「설치 × 판」의 첫 등장으로 세므로 옛 판 세션이 남아 두 판의 사건이 번갈아 와도 한 번이다. 판은 숫자로 견준다(0.9.0 < 0.10.0).\n-- 숫자.숫자.숫자 꼴이 아닌 판은 업데이트를 세는 데서 뺀다. 수집은 0.27.0(2026-12-23)부터라 그 전부터 쓰던 곳도 처음 보인 날에 신규로 나온다.\nwith 판 as (\n  select iid, v, string_to_array(v, '.')::int[] as 판_숫자, min(at) as 처음\n  from events\n  where iid is not null and v similar to '[0-9]{1,6}.[0-9]{1,6}.[0-9]{1,6}'\n  group by 1, 2\n), 차례 as (\n  select *, max(판_숫자) over (partition by iid order by 처음 rows between unbounded preceding and 1 preceding) as 앞의_가장_높은_판\n  from 판\n), 올림 as (\n  select 처음::date as 날, count(distinct iid) as 업데이트한_설치, count(*) as 업데이트_횟수\n  from 차례 where 판_숫자 > 앞의_가장_높은_판 group by 1\n), 첫날 as (\n  select 날, count(*) as 신규_설치\n  from (select iid, min(at)::date as 날 from events where iid is not null group by 1) 설치\n  group by 1\n), 쓴 as (\n  select at::date as 날, count(distinct iid) as 쓴_설치 from events where iid is not null group by 1\n)\nselect 쓴.날, 쓴.쓴_설치, coalesce(첫날.신규_설치, 0) as 신규_설치, coalesce(올림.업데이트한_설치, 0) as 업데이트한_설치, coalesce(올림.업데이트_횟수, 0) as 업데이트_횟수\nfrom 쓴\nleft join 첫날 using (날)\nleft join 올림 using (날)\norder by 1",{"kind":"line","x":0,"ys":[1,2,3],"series":-1,"agg":"sum","sort":"none","top":0,"log":false,"labels":false,"second":-1,"title":"","size":-1}],
    ["판 올림 경로: 어느 판에서 어느 판으로","-- 설치마다 판이 처음 보인 차례로, 그 앞의 가장 높은 판보다 높은 판이 처음 보인 것(업데이트)을 「어느 판에서 → 어느 판으로」로 묶는다.\n-- 판은 숫자로 견준다(0.9.0 < 0.10.0). 숫자.숫자.숫자 꼴이 아닌 판은 뺀다. 낮은 판이 뒤에 처음 보인 것(판을 내림)은 세지 않는다.\nwith 판 as (\n  select iid, v, string_to_array(v, '.')::int[] as 판_숫자, min(at) as 처음\n  from events\n  where iid is not null and v similar to '[0-9]{1,6}.[0-9]{1,6}.[0-9]{1,6}'\n  group by 1, 2\n), 차례 as (\n  select *, max(판_숫자) over (partition by iid order by 처음 rows between unbounded preceding and 1 preceding) as 앞의_가장_높은_판\n  from 판\n)\nselect array_to_string(앞의_가장_높은_판, '.') || ' → ' || v as 경로, count(*) as 설치, min(처음) as 처음, max(처음) as 마지막\nfrom 차례\nwhere 판_숫자 > 앞의_가장_높은_판\ngroup by 앞의_가장_높은_판, 판_숫자, v\norder by 판_숫자, 앞의_가장_높은_판",{"kind":"hbar","x":0,"ys":[1],"series":-1,"agg":"sum","sort":"none","top":0,"log":false,"labels":true,"second":-1,"title":"","size":-1}],
    ["판 · OS 마다 설치 수","select v as 판, os, count(distinct iid) as 설치\nfrom events\ngroup by 1, 2\norder by 1, 2",{"kind":"stack","x":0,"ys":[2],"series":1,"agg":"sum","sort":"none","top":0,"log":false,"labels":false,"second":-1,"title":"","size":-1}],
    ["읽기까지 걸린 시간(가운데값, 초)","select fields->>'stage' as 단계,\n  round((percentile_cont(0.5) within group (order by (fields->>'ms')::int) / 1000)::numeric, 1) as 가운데값_초,\n  count(*) as 건수\nfrom events\nwhere type = 'delay'\ngroup by 1",{"kind":"bar","x":0,"ys":[1],"series":-1,"agg":"sum","sort":"none","top":0,"log":false,"labels":true,"second":-1,"title":"","size":-1}],
    ["질문과 그 답 붙이기(events 끼리)","select q.id, q.at as 물은_때, a.at as 답한_때, a.fields->>'by' as 답한_쪽,\n  round(extract(epoch from a.at - q.at)) as 걸린_초\nfrom events q\njoin events a on a.fields->>'thread' = q.fields->>'thread' and a.sid = q.sid\n  and a.type = 'msg' and a.fields->>'kind' = 'answer' and a.fields->>'dir' = 'in' and a.at > q.at\nwhere q.type = 'msg' and q.fields->>'kind' = 'question' and q.fields->>'dir' = 'out'\norder by q.at desc"],
    ["할 일의 기록: 칸이 채워진 수","-- 생긴 결정 요청마다 담당 · 책임자 · 공개 범위 · 출처가 함께 기록됐는지 (PRD 05절).\nselect date_trunc('day', at)::date as 날, count(*) as 결정_요청,\n  count(*) filter (where fields ? 'assignee') as 담당,\n  count(*) filter (where fields ? 'owner') as 책임자,\n  count(*) filter (where fields ? 'visibility') as 공개_범위,\n  count(*) filter (where fields ? 'source') as 출처\nfrom events\nwhere type = 'task' and fields->>'what' = 'created'\ngroup by 1\norder by 1",{"kind":"line","x":0,"ys":[1,2,3,4,5],"series":-1,"agg":"sum","sort":"none","top":0,"log":false,"labels":false,"second":-1,"title":"","size":-1}],
    ["신고 목록","select r.at as 때, r.kind as 종류, r.body as 글, r.screen as 화면, r.v as 판, e.iid as 설치\nfrom reports r join events e on e.id = r.event_id\norder by r.at desc"]
  ]
  function fieldExpr(f) {
    if (f.kind === '수') return "(fields->>'" + f.name + "')::bigint as " + f.name
    if (f.kind === '참 · 거짓') return "(fields->>'" + f.name + "')::boolean as " + f.name
    return "fields->>'" + f.name + "' as " + f.name
  }
  function drawSchema() {
    var box = $('schema')
    box.textContent = ''
    box.appendChild(h('h3', null, '표'))
    schema.tables.forEach(function (t) {
      var d = h('details', 'tbl')
      var sum = h('summary', null, null, h('span', 'name', t.name), h('span', 'about', t.about))
      d.appendChild(sum)
      var see = h('button', 'tolink', '이 표의 행 보기')
      see.type = 'button'
      see.addEventListener('click', function () { setSql('select *\nfrom ' + t.name + '\norder by ' + (t.columns.some(function (c) { return c.name === 'id' }) ? 'id' : t.columns[0].name) + ' desc\nlimit 100', true) })
      d.appendChild(see)
      var ul = h('ul', 'fieldlist')
      t.columns.forEach(function (c) {
        var b = h('button', 'ins', c.name)
        b.type = 'button'
        b.title = '편집기에 넣기'
        b.addEventListener('click', function () { editor.insert(c.name) })
        ul.appendChild(h('li', null, null, b, h('span', 'ftype', c.type), h('span', 'fabout', c.about)))
      })
      d.appendChild(ul)
      box.appendChild(d)
    })
    box.appendChild(h('h3', null, '사건의 종류 (events.type) 와 fields 의 칸'))
    schema.events.forEach(function (ev) {
      var d = h('details', 'tbl')
      d.appendChild(h('summary', null, null, h('span', 'name', ev.type), h('span', 'about', ev.about)))
      var see = h('button', 'tolink', '이 종류의 행 보기')
      see.type = 'button'
      see.addEventListener('click', function () {
        setSql('select id, at, iid, v,\n  ' + ev.fields.map(fieldExpr).join(',\n  ') + "\nfrom events\nwhere type = '" + ev.type + "'\norder by id desc\nlimit 100", true)
      })
      d.appendChild(see)
      var ul = h('ul', 'fieldlist')
      ev.fields.forEach(function (f) {
        var b = h('button', 'ins', f.name)
        b.type = 'button'
        b.title = "편집기에 fields->>'" + f.name + "' 넣기"
        b.addEventListener('click', function () { editor.insert("fields->>'" + f.name + "'") })
        ul.appendChild(h('li', null, null, b, h('span', 'ftype', f.kind), f.values ? h('span', 'fabout', f.values.join(' · ')) : null))
      })
      d.appendChild(ul)
      box.appendChild(d)
    })
    box.appendChild(h('h3', null, '모든 사건에 붙는 칸'))
    box.appendChild(h('p', 'fabout', schema.common.map(function (c) { return c.name }).join(' · ')))
    box.appendChild(h('p', 'note', '한 번에 ' + fmt(schema.limits.rows) + '행, ' + schema.limits.seconds + '초까지입니다.'))
    var names = {}
    schema.tables.forEach(function (t) { names[t.name] = t.columns.map(function (c) { return c.name }) })
    if (editor.schema) editor.schema(names)
  }

  // ── 편집기 ──────────────────────────────────────────────────────────────
  function makeEditor() {
    var first = "select type as 종류, fields->>'what' as 갈래, sum(n) as 건수\nfrom events\ngroup by 1, 2\norder by 건수 desc"
    if (window.CoworkerEditor) return window.CoworkerEditor.create($('editor'), { doc: first, onRun: run, label: 'SQL 편집기' })
    // 편집기 부품을 읽지 못했을 때: 보통 글 상자로 같은 일을 한다.
    var ta = h('textarea')
    ta.value = first
    ta.spellcheck = false
    ta.setAttribute('aria-label', 'SQL 편집기')
    ta.addEventListener('keydown', function (e) { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); run() } })
    $('editor').appendChild(ta)
    return {
      get: function () { return ta.value },
      set: function (t) { ta.value = t },
      insert: function (t) { ta.setRangeText(t, ta.selectionStart, ta.selectionEnd, 'end'); ta.focus() },
      goto: function (p) { ta.focus(); ta.setSelectionRange(p - 1, p - 1) },
      focus: function () { ta.focus() },
    }
  }
  function setSql(text, go) {
    editor.set(text)
    if (go) run()
  }

  // ── 돌리기 ──────────────────────────────────────────────────────────────
  function run() { go(null) }
  function go(build) {
    if (running) running.abort()
    var sql = build ? '' : editor.get()
    $('bstatus').textContent = ''
    var started = Date.now()
    $('error').hidden = true
    $('run').disabled = true
    $('status').textContent = '묻는 중…'
    var body = { tz: $('tz').value, limit: Number($('limit').value), test: $('test').checked }
    if (build) body.build = build
    else body.sql = sql
    var mine = (running = api('/v1/query', body))
    mine.then(function (r) {
      if (running !== mine) return
      running = null
      $('run').disabled = false
      $('status').textContent = ''
      if (r.status !== 200) return build ? builderError(r.body) : showError(r.body, sql)
      result = r.body
      // 고른 것으로 만든 조회: 서버가 만든 SQL 이 함께 온다. 편집기에 넣어, 거기서 고쳐 다시 돌릴 수 있게 한다.
      if (build) { sql = String(r.body.sql || ''); editor.set(sql); lastBuild = { spec: build, sql: sql } }
      result.sql = sql
      // 고르기로 만든 조회 그대로면, 그래프에서 누른 묶음의 원본 행까지 내려갈 수 있다.
      result.build = lastBuild && lastBuild.sql === sql ? lastBuild.spec : null
      result.took = Date.now() - started
      view = { sort: null, hidden: {}, order: result.columns.map(function (_, i) { return i }), page: 0 }
      drawResult()
      remember()
    }, function (e) {
      if (running !== mine) return
      running = null
      $('run').disabled = false
      $('status').textContent = ''
      if (e && e.name === 'AbortError') return
      showError({ error: '수집 서버에 닿지 않습니다. 잠시 뒤 다시 돌려 보세요.' }, sql)
    })
  }
  var KNOWN = [
    [/^one statement at a time/, '한 번에 한 문장만 돌립니다. 가운데의 ; 를 지워 주세요.'],
    [/^only reading is possible here/, '여기서는 읽기만 됩니다. SELECT, WITH, VALUES, TABLE, EXPLAIN 으로 시작해 주세요.'],
    [/^EXPLAIN only of a SELECT/, 'EXPLAIN 은 SELECT 에만 쓸 수 있습니다.'],
    [/^write a SELECT/, 'SELECT 를 써 주세요.'],
    [/^a quote or a comment is not closed/, '따옴표나 주석이 닫히지 않았습니다.'],
    [/^the query was stopped: it ran longer than (\d+) seconds/, '$1초를 넘어 조회를 멈췄습니다. 기간을 좁히거나 거르는 조건을 더해 주세요.'],
    [/^other queries are running/, '다른 조회가 돌고 있습니다. 잠시 뒤 다시 돌려 주세요.'],
    [/^too many requests/, '요청이 너무 잦습니다. 1분 뒤 다시 돌려 주세요.'],
    [/^analysis is not set up/, '이 서버에는 분석용 DB 계정이 아직 없습니다.'],
    [/^permission denied for (\w+) (\S+)/, '$2 은(는) 분석에서 읽을 수 없습니다(권한 없음).'],
    [/^cannot execute (.+) in a read-only transaction/, '읽기만 됩니다: $1 은(는) 돌릴 수 없습니다.'],
  ]
  function showError(body, sql) {
    var box = $('error')
    box.textContent = ''
    var text = String((body && body.error) || '알 수 없는 오류')
    var known = null
    KNOWN.forEach(function (k) { if (!known && k[0].test(text)) known = text.replace(k[0], k[1]).replace(/\. Narrow.*$/, '') })
    box.appendChild(h('div', 'what', known || text))
    // PostgreSQL 이 준 글은 그대로도 보인다(찾아보기 쉽게).
    if (known && body.code) box.appendChild(h('div', 'more', 'PostgreSQL: ' + text))
    if (body.detail) box.appendChild(h('div', 'more', body.detail))
    if (body.hint) box.appendChild(h('div', 'more', '도움말: ' + body.hint))
    if (body.position) {
      var at = body.position - 1
      var before = sql.slice(0, at)
      var line = before.split('\n').length
      var col = at - before.lastIndexOf('\n')
      var lineStart = before.lastIndexOf('\n') + 1
      var lineEnd = sql.indexOf('\n', at)
      var whole = sql.slice(lineStart, lineEnd < 0 ? sql.length : lineEnd)
      var word = /^[^\s,()]+/.exec(sql.slice(at))
      var pre = h('pre')
      pre.appendChild(document.createTextNode(whole.slice(0, at - lineStart)))
      pre.appendChild(h('mark', null, word ? word[0] : sql.charAt(at) || ' '))
      pre.appendChild(document.createTextNode(whole.slice(at - lineStart + (word ? word[0].length : 1))))
      var go = h('button', 'tolink', line + '번째 줄 ' + col + '번째 글자로 가기')
      go.type = 'button'
      go.addEventListener('click', function () { editor.goto(body.position) })
      box.appendChild(pre)
      box.appendChild(go)
    }
    box.hidden = false
  }

  // ── 결과 표 ──────────────────────────────────────────────────────────────
  function sorted() {
    var rows = result.rows
    if (!view.sort) return rows
    var i = view.sort.col, dir = view.sort.dir
    return rows.slice().sort(function (a, b) {
      var x = a[i], y = b[i]
      if (x === null || x === undefined) return y === null || y === undefined ? 0 : 1
      if (y === null || y === undefined) return -1
      if (typeof x === 'number' && typeof y === 'number') return (x - y) * dir
      x = typeof x === 'object' ? JSON.stringify(x) : String(x)
      y = typeof y === 'object' ? JSON.stringify(y) : String(y)
      return x < y ? -dir : x > y ? dir : 0
    })
  }
  var shown = function () { return view.order.filter(function (i) { return !view.hidden[i] }) }
  function drawResult() {
    $('result').hidden = false
    var n = result.rows.length
    $('info').textContent = fmt(n) + '행 · ' + (result.ms < 1000 ? result.ms + '밀리초' : Math.round(result.ms / 100) / 10 + '초')
    var cut = $('cut')
    cut.hidden = !result.truncated
    if (result.truncated === 'rows') cut.textContent = '결과가 더 있습니다. 앞의 ' + fmt(n) + '행만 가져왔습니다(한 번에 ' + fmt(result.limit) + '행까지). 묶거나 거르는 조건을 더하면 전부를 볼 수 있습니다. 내려받는 것도 이 ' + fmt(n) + '행입니다.'
    if (result.truncated === 'size') cut.textContent = '결과가 너무 커서 앞의 ' + fmt(n) + '행만 가져왔습니다. 칸을 줄이거나 조건을 더해 주세요. 내려받는 것도 이 ' + fmt(n) + '행입니다.'
    drawPicker()
    drawGrid()
    drawChartForm(true)
    // 주소로 받은 그래프 설정: 칸 번호가 이 결과에 있는 것일 때만 쓴다.
    if (pending) {
      var p = pending, n2 = result.columns.length
      pending = null
      var c0 = chartFrom(p.chart, n2)
      if (c0) { cf = c0; drawChartForm(false) }
      if (p.tab === 'chart') tab('chart')
    }
    if (!$('chartview').hidden) drawChart()
  }
  // 받은 그래프 설정(주소, 저장한 조회)을 이 결과에 맞는 것일 때만 쓴다: 아는 종류, 이 결과에 있는 칸 번호.
  function chartFrom(c, n2) {
    var inRange = function (i) { return Number.isInteger(i) && i >= -1 && i < n2 }
    if (!(c && typeof c === 'object' && KINDS.some(function (k) { return k[0] === c.kind }) && AGGS.some(function (a) { return a[0] === c.agg }) && inRange(c.x) && c.x >= 0 && Array.isArray(c.ys) && c.ys.every(function (y) { return inRange(y) && y >= 0 }) && inRange(c.series) && inRange(c.second) && inRange(c.size))) return null
    return { kind: c.kind, x: c.x, ys: c.ys.slice(0, 12), series: c.series, agg: c.agg, sort: /^(none|desc|asc|name)$/.test(c.sort) ? c.sort : 'none', top: [0, 5, 10, 20, 50].indexOf(c.top) >= 0 ? c.top : 0, log: c.log === true, labels: c.labels === true, second: c.second, title: typeof c.title === 'string' ? c.title.slice(0, 120) : '', size: c.size }
  }
  function drawPicker() {
    var box = $('colpick')
    box.textContent = ''
    view.order.forEach(function (ci, pos) {
      var c = result.columns[ci]
      var lab = h('label', 'colitem')
      var cb = h('input')
      cb.type = 'checkbox'
      cb.checked = !view.hidden[ci]
      cb.addEventListener('change', function () { view.hidden[ci] = !cb.checked; view.page = 0; drawGrid() })
      lab.appendChild(cb)
      lab.appendChild(document.createTextNode(' ' + c.name))
      var move = function (by, text, label) {
        var b = h('button', null, text)
        b.type = 'button'
        b.setAttribute('aria-label', c.name + ' ' + label)
        b.disabled = pos + by < 0 || pos + by >= view.order.length
        b.addEventListener('click', function (e) {
          e.preventDefault()
          var o = view.order
          o.splice(pos + by, 0, o.splice(pos, 1)[0])
          drawPicker()
          drawGrid()
        })
        return b
      }
      lab.appendChild(move(-1, '◀', '앞으로'))
      lab.appendChild(move(1, '▶', '뒤로'))
      box.appendChild(lab)
    })
  }
  function cell(v, type) {
    var td = h('td')
    if (v === null || v === undefined) { td.className = 'null'; td.textContent = '없음'; return td }
    if (typeof v === 'number') { td.className = 'num'; td.textContent = fmt(v); return td }
    var text = show(v, type)
    if (typeof v === 'object' || text.length > 90) {
      var d = h('details', 'long')
      d.appendChild(h('summary', null, text.slice(0, 80) + (text.length > 80 ? ' …' : '')))
      d.appendChild(h('pre', 'json', typeof v === 'object' ? JSON.stringify(v, null, 2) : text))
      td.appendChild(d)
      return td
    }
    td.textContent = text
    return td
  }
  function drawGrid() {
    var cols = shown()
    var head = $('grid').tHead, body = $('grid').tBodies[0]
    head.textContent = ''
    body.textContent = ''
    var tr = h('tr')
    cols.forEach(function (ci) {
      var c = result.columns[ci]
      var th = h('th', isNum(c.type) ? 'num' : null, c.name, h('span', 'ctype', c.type))
      th.tabIndex = 0
      th.scope = 'col'
      if (view.sort && view.sort.col === ci) th.setAttribute('aria-sort', view.sort.dir > 0 ? 'ascending' : 'descending')
      var flip = function () {
        view.sort = view.sort && view.sort.col === ci ? (view.sort.dir > 0 ? { col: ci, dir: -1 } : null) : { col: ci, dir: 1 }
        view.page = 0
        drawGrid()
      }
      th.addEventListener('click', flip)
      th.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip() } })
      tr.appendChild(th)
    })
    head.appendChild(tr)
    var rows = sorted()
    var pages = Math.max(1, Math.ceil(rows.length / PAGE))
    view.page = Math.min(view.page, pages - 1)
    rows.slice(view.page * PAGE, view.page * PAGE + PAGE).forEach(function (r) {
      var row = h('tr')
      cols.forEach(function (ci) { row.appendChild(cell(r[ci], result.columns[ci].type)) })
      body.appendChild(row)
    })
    if (!rows.length) body.appendChild(h('tr', null, null, h('td', 'null', '행이 없습니다.')))
    var pager = $('pager')
    pager.textContent = ''
    if (pages > 1) {
      var nav = function (text, to) {
        var b = h('button', 'btn', text)
        b.type = 'button'
        b.disabled = to < 0 || to >= pages
        b.addEventListener('click', function () { view.page = to; drawGrid(); $('grid').scrollIntoView({ block: 'nearest' }) })
        return b
      }
      pager.appendChild(nav('이전', view.page - 1))
      pager.appendChild(h('span', null, fmt(view.page * PAGE + 1) + '–' + fmt(Math.min(rows.length, (view.page + 1) * PAGE)) + ' / ' + fmt(rows.length) + '행'))
      pager.appendChild(nav('다음', view.page + 1))
    }
  }

  // ── 내려받기 ─────────────────────────────────────────────────────────────
  function save(name, type, text) {
    var a = h('a')
    a.href = URL.createObjectURL(new Blob([text], { type: type }))
    a.download = name
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(function () { URL.revokeObjectURL(a.href) }, 1000)
  }
  var stamp = function () { var d = new Date(); return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' + pad2(d.getHours()) + pad2(d.getMinutes()) }
  function csv() {
    var cols = shown()
    var q = function (v, type) {
      var s = show(v, type)
      // 표 계산 앱이 수식으로 읽지 않게 한다(글로 온 값만. 수는 그대로 둔다).
      if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = "'" + s
      return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
    }
    var lines = [cols.map(function (ci) { return q(result.columns[ci].name) }).join(',')]
    sorted().forEach(function (r) { lines.push(cols.map(function (ci) { return q(r[ci], result.columns[ci].type) }).join(',')) })
    // 맨 앞의 BOM: 엑셀이 UTF-8 로 읽어 한글이 깨지지 않는다.
    save('coworker-' + stamp() + '.csv', 'text/csv;charset=utf-8', '\ufeff' + lines.join('\r\n') + '\r\n')
  }
  function json() {
    var cols = shown()
    var names = cols.map(function (ci) { return result.columns[ci].name })
    var dup = names.some(function (n, i) { return names.indexOf(n) !== i })
    var rows = sorted().map(function (r) {
      // 같은 이름의 칸이 둘이면 이름표로는 하나가 사라지므로 차례대로 둔다.
      if (dup) return cols.map(function (ci) { return r[ci] })
      var o = {}
      cols.forEach(function (ci, i) { o[names[i]] = r[ci] })
      return o
    })
    save('coworker-' + stamp() + '.json', 'application/json', JSON.stringify({ sql: result.sql, columns: cols.map(function (ci) { return result.columns[ci] }), truncated: result.truncated, rows: rows }, null, 1))
  }

  // ── 그래프 ──────────────────────────────────────────────────────────────
  var KINDS = [
    ['bar', '막대 (나란히)'], ['stack', '막대 (쌓기)'], ['percent', '막대 (100%)'], ['hbar', '가로 막대'], ['line', '선'], ['area', '영역'],
    ['scatter', '산점도'], ['bubble', '버블'], ['pie', '원'], ['donut', '도넛'], ['hist', '히스토그램'], ['box', '상자 그림'], ['heat', '히트맵'], ['funnel', '깔때기'], ['number', '숫자 하나'], ['pivot', '피벗 표'],
  ]
  var AGGS = [['sum', '합'], ['count', '개수'], ['distinct', '고유 수'], ['avg', '평균'], ['median', '중앙값'], ['min', '최소'], ['max', '최대'], ['p90', '90번째 백분위']]
  var cf = null
  function quantile(sortedNums, q) {
    if (!sortedNums.length) return null
    var pos = (sortedNums.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos)
    return sortedNums[lo] + (sortedNums[hi] - sortedNums[lo]) * (pos - lo)
  }
  function aggregate(values, how) {
    if (how === 'count') return values.length
    if (how === 'distinct') { var seen = {}; values.forEach(function (v) { seen[typeof v === 'object' ? JSON.stringify(v) : String(v)] = 1 }); return Object.keys(seen).length }
    var nums = values.map(Number).filter(function (v) { return isFinite(v) })
    if (!nums.length) return null
    if (how === 'sum') return nums.reduce(function (a, b) { return a + b }, 0)
    if (how === 'avg') return nums.reduce(function (a, b) { return a + b }, 0) / nums.length
    if (how === 'min') return Math.min.apply(null, nums)
    if (how === 'max') return Math.max.apply(null, nums)
    nums.sort(function (a, b) { return a - b })
    return quantile(nums, how === 'p90' ? 0.9 : 0.5)
  }
  function defaults() {
    var cols = result.columns
    var nums = cols.map(function (c, i) { return isNum(c.type) ? i : -1 }).filter(function (i) { return i >= 0 })
    var rest = cols.map(function (_, i) { return i }).filter(function (i) { return nums.indexOf(i) < 0 })
    var timeCol = cols.findIndex(function (c) { return isTime(c.type) })
    var x = timeCol >= 0 ? timeCol : rest.length ? rest[0] : 0
    var ys = nums.filter(function (i) { return i !== x }).slice(0, 1)
    var others = rest.filter(function (i) { return i !== x })
    // 묶는 칸이 둘이고 수가 하나면 둘째 칸으로 계열을 나눈다.
    var series = ys.length === 1 && others.length === 1 && nums.length === 1 ? others[0] : -1
    return { kind: timeCol >= 0 ? 'line' : 'bar', x: x, ys: ys, series: series, agg: ys.length ? 'sum' : 'count', sort: 'none', top: 0, log: false, labels: false, second: -1, title: '', size: -1 }
  }
  function option(value, text, selected) { var o = h('option', null, text); o.value = value; o.selected = !!selected; return o }
  function field(label, control, wide) { var l = h('label', wide ? 'wide' : null, label); l.appendChild(control); return l }
  function drawChartForm(reset) {
    if (reset || !cf) cf = defaults()
    var box = $('chartform')
    box.textContent = ''
    var cols = result.columns
    var sel = function (key, items, onChange) {
      var s = h('select')
      items.forEach(function (it) { s.appendChild(option(it[0], it[1], String(cf[key]) === String(it[0]))) })
      s.addEventListener('change', function () { cf[key] = /^-?\d+$/.test(s.value) ? Number(s.value) : s.value; if (onChange) onChange(); drawChartForm(false); drawChart() })
      return s
    }
    var colItems = function (none) { return (none ? [[-1, none]] : []).concat(cols.map(function (c, i) { return [i, c.name] })) }
    var k = cf.kind
    box.appendChild(field('종류', sel('kind', KINDS)))
    var xName = k === 'hist' ? '값을 볼 칸' : k === 'scatter' || k === 'bubble' ? 'X (수)' : k === 'number' ? null : k === 'pivot' || k === 'heat' ? '행' : 'X · 이름'
    if (xName) box.appendChild(field(xName, sel('x', colItems())))
    if (k !== 'hist') {
      var fs = h('fieldset', 'wide')
      fs.appendChild(h('legend', null, k === 'scatter' || k === 'bubble' ? 'Y (수)' : '값 (Y, 여럿 고를 수 있습니다)'))
      var list = h('div', 'ylist')
      var single = /^(pie|donut|box|heat|funnel|number|pivot|scatter|bubble)$/.test(k)
      cols.forEach(function (c, i) {
        var lab = h('label', 'check')
        var cb = h('input')
        cb.type = single ? 'radio' : 'checkbox'
        cb.name = 'ycol'
        cb.checked = cf.ys.indexOf(i) >= 0
        cb.addEventListener('change', function () {
          if (single) cf.ys = [i]
          else if (cb.checked) cf.ys.push(i)
          else cf.ys = cf.ys.filter(function (y) { return y !== i })
          drawChartForm(false)
          drawChart()
        })
        lab.appendChild(cb)
        lab.appendChild(document.createTextNode(' ' + c.name))
        list.appendChild(lab)
      })
      fs.appendChild(list)
      box.appendChild(fs)
      box.appendChild(field('셈', sel('agg', AGGS)))
    }
    if (k === 'bubble') box.appendChild(field('크기 (수)', sel('size', colItems('없음'))))
    if (!/^(pie|donut|hist|box|funnel|number)$/.test(k)) box.appendChild(field(k === 'pivot' || k === 'heat' ? '열' : '계열 나눔 (색)', sel('series', colItems('없음'))))
    if (/^(bar|stack|percent|hbar|pie|donut|funnel|box|pivot|heat)$/.test(k)) {
      box.appendChild(field('정렬', sel('sort', [['none', '결과 그대로'], ['desc', '값 큰 것부터'], ['asc', '값 작은 것부터'], ['name', '이름 순']])))
      box.appendChild(field('위에서 몇 개', sel('top', [[0, '전부'], [5, '5개'], [10, '10개'], [20, '20개'], [50, '50개']])))
    }
    if (/^(bar|line|area)$/.test(k) && cf.ys.length > 1 && cf.series < 0) box.appendChild(field('보조 축에 둘 값', sel('second', [[-1, '없음']].concat(cf.ys.map(function (y) { return [y, cols[y].name] })))))
    var opts = h('div', 'opts wide')
    var toggle = function (key, text) {
      var lab = h('label', 'check')
      var cb = h('input')
      cb.type = 'checkbox'
      cb.checked = !!cf[key]
      cb.addEventListener('change', function () { cf[key] = cb.checked; drawChart() })
      lab.appendChild(cb)
      lab.appendChild(document.createTextNode(' ' + text))
      return lab
    }
    if (/^(bar|hbar|line|area|scatter|bubble)$/.test(k)) opts.appendChild(toggle('log', '로그 축'))
    if (!/^(number|pivot|hist)$/.test(k)) opts.appendChild(toggle('labels', '값 표시'))
    box.appendChild(opts)
    var title = h('input')
    title.type = 'text'
    title.value = cf.title
    title.placeholder = '없으면 비워 둡니다'
    title.addEventListener('change', function () { cf.title = title.value; drawChart() })
    box.appendChild(field('제목', title, true))
  }
  var keyOf = function (v, type) { return v === null || v === undefined ? '(없음)' : show(v, type) }
  // X(와 계열)로 묶어 값마다 센 것. { cats, series: [{ name, data }] }
  function grouped() {
    var cols = result.columns, x = cf.x, xt = cols[x].type
    var cats = [], catIndex = {}
    var seriesDefs = []
    if (cf.series >= 0) {
      var y = cf.ys[0]
      var names = [], seen = {}
      result.rows.forEach(function (r) { var s = keyOf(r[cf.series], cols[cf.series].type); if (!seen[s]) { seen[s] = 1; names.push(s) } })
      names.forEach(function (s) { seriesDefs.push({ name: s, y: y, match: s }) })
    } else cf.ys.forEach(function (y) { seriesDefs.push({ name: cols[y].name, y: y, match: null }) })
    var buckets = seriesDefs.map(function () { return {} })
    result.rows.forEach(function (r) {
      var c = keyOf(r[x], xt)
      if (!(c in catIndex)) { catIndex[c] = cats.length; cats.push(c) }
      seriesDefs.forEach(function (sd, si) {
        if (sd.match !== null && keyOf(r[cf.series], cols[cf.series].type) !== sd.match) return
        var v = sd.y === undefined ? 1 : r[sd.y]
        if (v === null || v === undefined) { if (cf.agg !== 'count') return }
        ;(buckets[si][c] = buckets[si][c] || []).push(v)
      })
    })
    if (!seriesDefs.length) { seriesDefs.push({ name: '개수', y: undefined, match: null }); buckets.push({}); result.rows.forEach(function (r) { var c = keyOf(r[x], xt); (buckets[0][c] = buckets[0][c] || []).push(1) }) }
    var how = seriesDefs[0].y === undefined ? 'count' : cf.agg
    var series = seriesDefs.map(function (sd, si) { return { name: sd.name, y: sd.y, data: cats.map(function (c) { return buckets[si][c] ? aggregate(buckets[si][c], how) : null }) } })
    // 정렬과 위에서 몇 개는 첫 값(계열이 여럿이면 합)으로 한다.
    var total = cats.map(function (_, i) { return series.reduce(function (a, s) { return a + (s.data[i] || 0) }, 0) })
    var order = cats.map(function (_, i) { return i })
    if (cf.sort === 'desc') order.sort(function (a, b) { return total[b] - total[a] })
    if (cf.sort === 'asc') order.sort(function (a, b) { return total[a] - total[b] })
    if (cf.sort === 'name') order.sort(function (a, b) { return cats[a] < cats[b] ? -1 : cats[a] > cats[b] ? 1 : 0 })
    var dropped = 0
    if (cf.top > 0 && order.length > cf.top) { dropped = order.length - cf.top; order = order.slice(0, cf.top) }
    return { cats: order.map(function (i) { return cats[i] }), series: series.map(function (s) { return { name: s.name, y: s.y, data: order.map(function (i) { return s.data[i] }) } }), dropped: dropped }
  }
  var text = function (size, color) { return { fontFamily: 'Pretendard, "Apple SD Gothic Neo", "Malgun Gothic", system-ui, sans-serif', fontSize: size || 12, color: color || MUTED } }
  function base() {
    return {
      color: PALETTE, animation: false, textStyle: text(12, INK),
      title: cf.title ? { text: cf.title, left: 0, top: 0, textStyle: { fontFamily: text().fontFamily, fontSize: 15, fontWeight: 600, color: INK } } : undefined,
      tooltip: { renderMode: 'richText', backgroundColor: INK, borderWidth: 0, textStyle: { fontFamily: text().fontFamily, fontSize: 13, color: '#fff' }, confine: true },
      grid: { left: 8, right: 16, top: cf.title ? 64 : 40, bottom: 8, containLabel: true },
    }
  }
  var axisCommon = function () { return { axisLine: { lineStyle: { color: LINE } }, axisTick: { show: false }, axisLabel: text(11), splitLine: { lineStyle: { color: LINE } }, nameTextStyle: text(11) } }
  function note(msg) { (stage ? stage.note : $('chartnote')).textContent = msg || '' }
  function drawChart() {
    if (!result) return
    var el = stage ? stage.el : $('chart'), alt = stage ? stage.alt : $('chartalt')
    alt.textContent = ''
    note('')
    if (!stage) hideDrill()
    var k = cf.kind, cols = result.columns
    var needY = !/^(hist)$/.test(k)
    if (!result.rows.length) { el.hidden = true; return note('행이 없어 그릴 것이 없습니다.') }
    if (needY && !cf.ys.length && cf.agg !== 'count') { cf.agg = 'count' }
    var notes = []
    if (k === 'number' || k === 'pivot') {
      el.hidden = true
      if (chart) { chart.dispose(); chart = null }
      if (k === 'number') {
        var y = cf.ys[0]
        var v = aggregate(result.rows.map(function (r) { return y === undefined ? 1 : r[y] }).filter(function (v) { return v !== null && v !== undefined }), y === undefined ? 'count' : cf.agg)
        alt.appendChild(h('div', 'bignum', v === null ? '—' : fmt(Math.round(v * 100) / 100)))
        alt.appendChild(h('div', 'bigname', cf.title || (y === undefined ? '행 수' : cols[y].name + ' · ' + AGGS.filter(function (a) { return a[0] === cf.agg })[0][1])))
        return
      }
      var g = grouped()
      var t = h('table', 'pivot'), hr = h('tr', null, null, h('th', null, cols[cf.x].name))
      g.series.forEach(function (s) { var th = h('th', 'num', s.name); hr.appendChild(th) })
      t.appendChild(h('thead', null, null, hr))
      var tb = h('tbody')
      g.cats.forEach(function (c, i) {
        var tr = h('tr', null, null, h('th', 'rowhead', c))
        g.series.forEach(function (s) { tr.appendChild(h('td', 'num', s.data[i] === null ? '' : fmt(Math.round(s.data[i] * 100) / 100))) })
        tb.appendChild(tr)
      })
      t.appendChild(tb)
      alt.appendChild(h('div', 'scroll', null, t))
      if (g.dropped) note('위에서 ' + cf.top + '개만 보입니다(' + g.dropped + '개 더 있음).')
      return
    }
    if (!window.CoworkerCharts) { el.hidden = true; return note('그래프 부품을 읽지 못했습니다. 표로 보거나 「피벗 표」 · 「숫자 하나」를 골라 주세요.') }
    el.hidden = false
    if (!chart) {
      chart = window.CoworkerCharts.init(el, null, { renderer: 'canvas' })
      // 막대 · 점 · 조각 · 칸을 누르면 그것을 이루는 행을 아래에 보인다.
      if (!stage) chart.on('click', drill)
    }
    var o = base()
    var label = cf.labels ? { show: true, fontSize: 11, color: INK, fontFamily: text().fontFamily } : { show: false }
    var valueAxis = function (name) { return Object.assign(axisCommon(), { type: cf.log ? 'log' : 'value', name: name || '', minorSplitLine: { show: false } }) }
    if (/^(bar|stack|percent|hbar|line|area)$/.test(k)) {
      var g2 = grouped()
      if (g2.series.length > MAX_SERIES) { notes.push('계열이 ' + g2.series.length + '개라 앞의 ' + MAX_SERIES + '개만 그렸습니다. 조회에서 줄이거나 「피벗 표」로 보세요.'); g2.series = g2.series.slice(0, MAX_SERIES) }
      if (g2.dropped) notes.push('위에서 ' + cf.top + '개만 보입니다(' + g2.dropped + '개 더 있음).')
      if (k === 'percent') {
        var sums = g2.cats.map(function (_, i) { return g2.series.reduce(function (a, s) { return a + (s.data[i] || 0) }, 0) })
        g2.series.forEach(function (s) { s.data = s.data.map(function (v, i) { return sums[i] ? Math.round(((v || 0) / sums[i]) * 1000) / 10 : 0 }) })
      }
      var cat = Object.assign(axisCommon(), { type: 'category', data: g2.cats, splitLine: { show: false }, axisLabel: Object.assign(text(11), { hideOverlap: true }) })
      var horizontal = k === 'hbar'
      var val = valueAxis()
      if (k === 'percent') { val.max = 100; val.axisLabel = Object.assign(text(11), { formatter: '{value}%' }); val.type = 'value' }
      var secondOn = cf.second >= 0 && /^(bar|line|area)$/.test(k) && g2.series.length > 1
      if (horizontal) { o.yAxis = Object.assign(cat, { inverse: true }); o.xAxis = val } else { o.xAxis = cat; o.yAxis = secondOn ? [val, Object.assign(valueAxis(cols[cf.second].name), { splitLine: { show: false } })] : val }
      o.tooltip.trigger = 'axis'
      o.tooltip.axisPointer = { type: k === 'line' || k === 'area' ? 'line' : 'shadow', lineStyle: { color: MUTED }, shadowStyle: { color: 'rgba(36,41,92,0.07)' } }
      var one = g2.series.length === 1
      o.legend = one ? undefined : { top: cf.title ? 30 : 4, left: 0, icon: 'roundRect', itemWidth: 10, itemHeight: 10, textStyle: text(12, INK) }
      o.series = g2.series.map(function (s) {
        var isLine = k === 'line' || k === 'area'
        return {
          name: s.name, type: isLine ? 'line' : 'bar', data: s.data,
          stack: k === 'stack' || k === 'percent' ? 'all' : k === 'area' && g2.series.length > 1 ? 'all' : undefined,
          yAxisIndex: secondOn && s.y === cf.second ? 1 : 0,
          areaStyle: k === 'area' ? { opacity: one ? 0.18 : 0.6 } : undefined,
          lineStyle: { width: 2 }, symbol: 'circle', symbolSize: 8, showSymbol: g2.cats.length <= 40, connectNulls: false,
          barMaxWidth: 36, itemStyle: Object.assign(isLine ? {} : { borderRadius: k === 'stack' || k === 'percent' ? 0 : horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0], borderColor: '#fff', borderWidth: k === 'stack' || k === 'percent' ? 1 : 0 }, one ? { color: NAVY } : {}),
          label: Object.assign({}, label, { position: isLine ? 'top' : horizontal ? 'right' : k === 'stack' || k === 'percent' ? 'inside' : 'top', color: k === 'stack' || k === 'percent' ? '#fff' : INK }),
        }
      })
      if (secondOn) notes.push('축이 둘입니다: 왼쪽과 오른쪽의 눈금이 달라 높이를 서로 견주면 안 됩니다.')
    } else if (k === 'scatter' || k === 'bubble') {
      var yi = cf.ys[0]
      if (yi === undefined || !isNum(cols[cf.x].type) && !isTime(cols[cf.x].type)) { el.hidden = true; return note('산점도는 X 와 Y 가 모두 수여야 합니다. X 와 Y 에 수인 칸을 골라 주세요.') }
      var groups = {}, order2 = []
      var sizes = []
      result.rows.forEach(function (r) {
        var xv = isTime(cols[cf.x].type) ? Date.parse(r[cf.x]) : Number(r[cf.x]), yv = Number(r[yi])
        if (!isFinite(xv) || !isFinite(yv) || r[cf.x] === null || r[yi] === null) return
        var s = cf.series >= 0 ? keyOf(r[cf.series], cols[cf.series].type) : cols[yi].name
        if (!groups[s]) { groups[s] = []; order2.push(s) }
        var size = k === 'bubble' && cf.size >= 0 ? Number(r[cf.size]) : null
        if (size !== null && isFinite(size)) sizes.push(size)
        groups[s].push([xv, yv, size])
      })
      if (order2.length > 3) notes.push('계열이 ' + order2.length + '개라 앞의 3개만 그렸습니다(점이 겹치면 색을 가리기 어렵습니다).')
      order2 = order2.slice(0, 3)
      var maxSize = sizes.length ? Math.max.apply(null, sizes) : 1
      o.xAxis = Object.assign(valueAxis(cols[cf.x].name), { type: isTime(cols[cf.x].type) ? 'time' : cf.log ? 'log' : 'value', scale: true, nameLocation: 'middle', nameGap: 28 })
      o.yAxis = Object.assign(valueAxis(cols[yi].name), { scale: true })
      o.grid.bottom = 28
      o.tooltip.trigger = 'item'
      o.legend = order2.length > 1 ? { top: cf.title ? 30 : 4, left: 0, icon: 'circle', itemWidth: 10, itemHeight: 10, textStyle: text(12, INK) } : undefined
      o.series = order2.map(function (s) {
        return { name: s, type: 'scatter', data: groups[s], symbolSize: k === 'bubble' && cf.size >= 0 ? function (d) { return 8 + 36 * Math.sqrt(Math.max(0, d[2] || 0) / (maxSize || 1)) } : 9, itemStyle: Object.assign({ opacity: 0.8, borderColor: '#fff', borderWidth: 2 }, order2.length === 1 ? { color: NAVY } : {}), label: Object.assign({}, label, { position: 'top', formatter: function (p) { return fmt(p.value[1]) } }) }
      })
    } else if (k === 'pie' || k === 'donut' || k === 'funnel') {
      var g3 = grouped()
      var s0 = g3.series[0]
      var items = g3.cats.map(function (c, i) { return { name: c, value: s0.data[i] } }).filter(function (d) { return d.value !== null && d.value > 0 })
      if (k !== 'funnel' && items.length > MAX_SERIES) {
        // 조각이 많으면 작은 것들을 「그 밖」으로 모은다(회색).
        items.sort(function (a, b) { return b.value - a.value })
        var rest = items.slice(MAX_SERIES - 1).reduce(function (a, d) { return a + d.value }, 0)
        notes.push('조각이 ' + items.length + '개라 작은 ' + (items.length - MAX_SERIES + 1) + '개를 「그 밖」으로 모았습니다.')
        items = items.slice(0, MAX_SERIES - 1).concat([{ name: '그 밖', value: rest, itemStyle: { color: '#b9bccd' } }])
      }
      if (g3.dropped) notes.push('위에서 ' + cf.top + '개만 보입니다(' + g3.dropped + '개 더 있음).')
      o.tooltip.trigger = 'item'
      o.grid = undefined
      o.legend = { top: cf.title ? 30 : 4, left: 0, type: 'scroll', icon: 'roundRect', itemWidth: 10, itemHeight: 10, textStyle: text(12, INK) }
      var lab2 = { show: true, fontFamily: text().fontFamily, fontSize: 12, color: INK, formatter: cf.labels ? '{b}  {c} ({d}%)' : '{b}' }
      if (k === 'funnel') {
        if (items.length > 12) { notes.push('단계가 ' + items.length + '개라 앞의 12개만 그렸습니다.'); items = items.slice(0, 12) }
        o.series = [{ type: 'funnel', data: items, sort: cf.sort === 'none' ? 'none' : 'descending', top: cf.title ? 70 : 44, bottom: 10, left: '8%', width: '74%', gap: 2, minSize: '2%', label: Object.assign({}, lab2, { position: 'right', formatter: cf.labels ? '{b}  {c}' : '{b}' }), itemStyle: { borderColor: '#fff', borderWidth: 2 }, color: PALETTE }]
      } else o.series = [{ type: 'pie', data: items, radius: k === 'donut' ? ['46%', '70%'] : '70%', center: ['50%', '56%'], label: lab2, labelLine: { lineStyle: { color: LINE } }, itemStyle: { borderColor: '#fff', borderWidth: 2 } }]
    } else if (k === 'hist') {
      if (!isNum(cols[cf.x].type)) { el.hidden = true; return note('히스토그램은 수인 칸의 분포를 봅니다. 「값을 볼 칸」에 수인 칸을 골라 주세요.') }
      var vals = result.rows.map(function (r) { return r[cf.x] }).filter(function (v) { return typeof v === 'number' && isFinite(v) })
      if (!vals.length) { el.hidden = true; return note('수가 없어 그릴 것이 없습니다.') }
      var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals)
      var bins = Math.min(40, Math.max(5, Math.ceil(Math.log2(vals.length) + 1)))
      var step = (hi - lo) / bins || 1
      if (!stage) lastHist = { lo: lo, step: step, bins: bins }
      var counts = []
      for (var b = 0; b < bins; b++) counts.push(0)
      vals.forEach(function (v) { counts[Math.min(bins - 1, Math.floor((v - lo) / step))]++ })
      var r3 = function (n) { return Math.round(n * 100) / 100 }
      o.xAxis = Object.assign(axisCommon(), { type: 'category', data: counts.map(function (_, i) { return fmt(r3(lo + i * step)) + '–' + fmt(r3(lo + (i + 1) * step)) }), splitLine: { show: false }, name: cols[cf.x].name, nameLocation: 'middle', nameGap: 30, axisLabel: Object.assign(text(11), { hideOverlap: true }) })
      o.yAxis = Object.assign(axisCommon(), { type: 'value', name: '행 수' })
      o.grid.bottom = 30
      o.tooltip.trigger = 'axis'
      o.tooltip.axisPointer = { type: 'shadow', shadowStyle: { color: 'rgba(36,41,92,0.07)' } }
      o.series = [{ type: 'bar', name: '행 수', data: counts, barCategoryGap: '4%', itemStyle: { color: NAVY, borderRadius: [4, 4, 0, 0] } }]
    } else if (k === 'box') {
      var yb = cf.ys[0]
      if (yb === undefined || !isNum(cols[yb].type)) { el.hidden = true; return note('상자 그림은 묶음마다 수의 퍼짐을 봅니다. 값에 수인 칸을 하나 골라 주세요.') }
      var byCat = {}, catList = []
      result.rows.forEach(function (r) {
        var c = keyOf(r[cf.x], cols[cf.x].type)
        if (typeof r[yb] !== 'number') return
        if (!byCat[c]) { byCat[c] = []; catList.push(c) }
        byCat[c].push(r[yb])
      })
      if (cf.sort === 'name') catList.sort()
      if (cf.top > 0) catList = catList.slice(0, cf.top)
      if (catList.length > 30) { notes.push('묶음이 ' + catList.length + '개라 앞의 30개만 그렸습니다.'); catList = catList.slice(0, 30) }
      var five = catList.map(function (c) { var a = byCat[c].slice().sort(function (p, q) { return p - q }); return [a[0], quantile(a, 0.25), quantile(a, 0.5), quantile(a, 0.75), a[a.length - 1]] })
      o.xAxis = Object.assign(axisCommon(), { type: 'category', data: catList, splitLine: { show: false } })
      o.yAxis = Object.assign(valueAxis(cols[yb].name), { type: 'value', scale: true })
      o.tooltip.trigger = 'item'
      o.series = [{ type: 'boxplot', name: cols[yb].name, data: five, itemStyle: { color: '#e9eaf5', borderColor: NAVY, borderWidth: 2 }, boxWidth: [10, 44] }]
      notes.push('상자: 아래 사분위–가운데값–위 사분위, 수염: 최소–최대. 결과의 행 하나하나로 셉니다(조회에서 이미 묶었으면 묶음이 값 하나입니다).')
    } else if (k === 'heat') {
      if (cf.series < 0) { el.hidden = true; return note('히트맵은 행과 열이 만나는 칸을 색으로 봅니다. 「열」에 칸을 골라 주세요.') }
      var g4 = grouped()
      var ys4 = g4.series.map(function (s) { return s.name }).slice(0, 40)
      var data4 = [], max4 = 0
      g4.series.slice(0, 40).forEach(function (s, yi2) { s.data.forEach(function (v, xi) { if (v !== null) { data4.push([xi, yi2, Math.round(v * 100) / 100]); if (v > max4) max4 = v } }) })
      o.xAxis = Object.assign(axisCommon(), { type: 'category', data: g4.cats, splitArea: { show: false }, splitLine: { show: false } })
      o.yAxis = Object.assign(axisCommon(), { type: 'category', data: ys4, splitLine: { show: false } })
      o.grid.right = 90
      o.tooltip.trigger = 'item'
      // 크기는 한 색의 밝기로: 옅은 남색에서 짙은 남색으로.
      o.visualMap = { min: 0, max: max4 || 1, calculable: false, orient: 'vertical', right: 0, top: 'middle', itemHeight: 140, text: [fmt(max4 || 1), '0'], inRange: { color: ['#e9eaf5', '#9aa0d0', '#4a54a6', NAVY] }, textStyle: text(11) }
      o.series = [{ type: 'heatmap', data: data4, itemStyle: { borderColor: '#fff', borderWidth: 2 }, label: Object.assign({}, label, { color: INK }) }]
    }
    note(notes.join(' '))
    chart.setOption(o, true)
    chart.resize()
    remember()
  }

  function tab(which) {
    var t = which === 'table'
    $('tabtable').setAttribute('aria-selected', String(t))
    $('tabchart').setAttribute('aria-selected', String(!t))
    $('tableview').hidden = !t
    $('chartview').hidden = t
    if (!t && result) drawChart()
    remember()
  }

  // ── 고르기로 만들기 ─────────────────────────────────────────────────────
  // 여기서 고른 것은 서버가 SQL 로 바꾼다(metrics/builder.ts). 이름은 서버가 가진 목록에서만 찾고, 넣은 값은 매개변수로 간다.
  var OPS = [['eq', '같다'], ['ne', '다르다'], ['in', '이 중 하나 (쉼표로)'], ['contains', '글자를 품는다'], ['gt', '보다 크다'], ['ge', '이상'], ['lt', '보다 작다'], ['le', '이하'], ['last_days', '최근 며칠'], ['notnull', '값이 있다'], ['null', '비어 있다']]
  var UNITS = [['', '그대로'], ['hour', '시'], ['day', '일'], ['week', '주'], ['month', '월']]
  var FNS = [['count', '개수'], ['distinct', '고유 수'], ['sum', '합'], ['avg', '평균'], ['median', '중앙값'], ['percentile', '백분위'], ['min', '최소'], ['max', '최대']]
  var ALIAS = ['a', 'b', 'c', 'd']
  var fresh = function (from) { return { from: from, joins: [], where: [], group: [], measures: [{ fn: 'count', ref: '', p: '90' }], order: '', dir: 'desc', limit: '' } }
  var bs = fresh('events')
  var fieldList = null
  function btables() { return [bs.from].concat(bs.joins.map(function (j) { return j.table })) }
  function tableOf(name) { return schema.tables.filter(function (t) { return t.name === name })[0] }
  // fields 안의 칸: 이름마다 하나. 수로 적힌 칸은 수로 읽는다.
  function fields() {
    if (fieldList) return fieldList
    var seen = {}
    fieldList = []
    schema.events.forEach(function (e) { e.fields.forEach(function (f) { if (!seen[f.name]) { seen[f.name] = 1; fieldList.push({ name: f.name, num: f.kind === '수' }) } }) })
    fieldList.sort(function (x, y) { return x.name < y.name ? -1 : 1 })
    return fieldList
  }
  // 고를 수 있는 칸. upTo 앞의 표들에서, only 가 있으면 그 표에서만.
  function refs(upTo, only) {
    var out = [], names = btables()
    names.forEach(function (name, t) {
      if (t >= upTo || (only !== undefined && t !== only)) return
      var table = tableOf(name)
      if (!table) return
      var pre = names.length > 1 ? ALIAS[t] + ' · ' : ''
      var hasFields = false
      table.columns.forEach(function (c) { if (/json/.test(c.type)) hasFields = true; else out.push({ value: t + '|c|' + c.name, label: pre + c.name, type: c.type }) })
      if (hasFields) fields().forEach(function (f) { out.push({ value: t + '|f|' + f.name + (f.num ? '|n' : ''), label: pre + 'fields 안 ' + f.name + (f.num ? ' (수)' : ''), type: f.num ? 'numeric' : 'text' }) })
    })
    return out
  }
  function typeOfRef(value) { var r = refs(9).filter(function (x) { return x.value === value })[0]; return r ? r.type : '' }
  function firstRef(upTo, only, want) { var list = refs(upTo, only); var r = (want && list.filter(function (x) { return want(x.type) })[0]) || list[0]; return r ? r.value : '' }
  function toRef(v) { var p = String(v).split('|'); var r = { t: Number(p[0]) }; if (p[1] === 'f') { r.f = p[2]; if (p[3] === 'n') r.num = true } else r.c = p[2]; return r }
  function refSelect(value, upTo, only, onChange, label, extra) {
    var s = h('select')
    s.setAttribute('aria-label', label)
    if (extra) s.appendChild(option('', extra, value === ''))
    refs(upTo, only).forEach(function (r) { s.appendChild(option(r.value, r.label, r.value === value)) })
    s.addEventListener('change', function () { onChange(s.value) })
    return s
  }
  function pick(list, value, onChange, label) {
    var s = h('select')
    s.setAttribute('aria-label', label)
    list.forEach(function (o) { s.appendChild(option(o[0], o[1], o[0] === value)) })
    s.addEventListener('change', function () { onChange(s.value) })
    return s
  }
  function typed(value, onChange, label, placeholder, narrow) {
    var i = h('input', narrow ? 'narrow' : null)
    i.type = 'text'
    i.value = value || ''
    i.placeholder = placeholder || ''
    i.setAttribute('aria-label', label)
    i.addEventListener('input', function () { onChange(i.value) })
    return i
  }
  function small(text, onClick) { var b = h('button', 'btn small', text); b.type = 'button'; b.addEventListener('click', onClick); return b }
  // 표가 바뀌거나 빠지면 그 표의 칸을 고른 줄은 뺀다.
  function dropRefs(t) {
    var keep = function (x) { return String(x.ref).split('|')[0] !== String(t) }
    bs.where = bs.where.filter(keep)
    bs.group = bs.group.filter(keep)
    bs.measures = bs.measures.filter(keep)
    bs.order = ''
  }
  function section(box, label, rows, addLabel, onAdd) {
    var sec = h('div', 'bsec')
    sec.appendChild(h('span', 'blabel', label))
    var list = h('div', 'brows')
    rows.forEach(function (r) { list.appendChild(r) })
    if (addLabel) { var add = h('div', 'brow'); add.appendChild(small(addLabel, onAdd)); list.appendChild(add) }
    sec.appendChild(list)
    box.appendChild(sec)
  }
  function outputs() {
    var label = function (v) { var r = refs(9).filter(function (x) { return x.value === v })[0]; return r ? r.label : '' }
    return bs.group.map(function (g) { return label(g.ref) + (g.unit ? ' (' + UNITS.filter(function (u) { return u[0] === g.unit })[0][1] + ')' : '') }).concat(bs.measures.map(function (m) { return FNS.filter(function (f) { return f[0] === m.fn })[0][1] + (m.ref ? ' ' + label(m.ref) : '') }))
  }
  function drawBuilder() {
    if (!schema) return
    var box = $('bbody')
    box.textContent = ''
    var n = btables().length
    var again = drawBuilder
    var r0 = h('div', 'brow')
    r0.appendChild(pick(schema.tables.map(function (t) { return [t.name, t.name + ' — ' + t.about] }), bs.from, function (v) { bs = fresh(v); again() }, '표'))
    section(box, '표', [r0])
    section(box, '잇기', bs.joins.map(function (j, i) {
      var k = i + 1, r = h('div', 'brow')
      r.appendChild(pick([['inner', '양쪽에 다 있는 행만'], ['left', '앞 표의 행은 모두']], j.kind, function (v) { j.kind = v }, '잇는 방식'))
      r.appendChild(pick(schema.tables.map(function (t) { return [t.name, ALIAS[k] + ' · ' + t.name] }), j.table, function (v) {
        j.table = v
        dropRefs(k)
        j.right = firstRef(k + 1, k)
        bs.joins.forEach(function (later, li) { if (li > i && String(later.left).split('|')[0] === String(k)) later.left = firstRef(li + 1) })
        again()
      }, '이을 표'))
      r.appendChild(refSelect(j.left, k, undefined, function (v) { j.left = v }, '앞 표의 칸'))
      r.appendChild(h('span', 'beq', '='))
      r.appendChild(refSelect(j.right, k + 1, k, function (v) { j.right = v }, '이을 표의 칸'))
      if (k === bs.joins.length) r.appendChild(small('빼기', function () { bs.joins.pop(); dropRefs(k); again() }))
      return r
    }), bs.joins.length < 3 ? '표 잇기' : '', function () {
      var k = bs.joins.length + 1
      var j = { kind: 'inner', table: bs.from === 'events' ? 'events' : 'events', left: '', right: '' }
      bs.joins.push(j)
      // 흔한 잇기를 먼저 골라 둔다: 신고는 실려 온 사건과, 오류는 지문으로, 사건끼리는 세션으로.
      var guess = bs.from === 'reports' && k === 1 ? ['0|c|event_id', '1|c|id'] : bs.from === 'errors' && k === 1 ? ['0|c|fp', '1|f|fp'] : [(k - 1) + '|c|sid', k + '|c|sid']
      var has = function (v, upTo, only) { return refs(upTo, only).some(function (x) { return x.value === v }) }
      j.left = has(guess[0], k) ? guess[0] : firstRef(k)
      j.right = has(guess[1], k + 1, k) ? guess[1] : firstRef(k + 1, k)
      again()
    })
    section(box, '거르기', bs.where.map(function (w, i) {
      var r = h('div', 'brow')
      r.appendChild(refSelect(w.ref, n, undefined, function (v) { w.ref = v; again() }, '거를 칸'))
      r.appendChild(pick(OPS, w.op, function (v) { w.op = v; again() }, '견주기'))
      if (w.op !== 'null' && w.op !== 'notnull') r.appendChild(typed(w.value, function (v) { w.value = v }, '값', w.op === 'in' ? 'msg, task' : w.op === 'last_days' ? '14' : isTime(kindName(typeOfRef(w.ref))) ? '2026-12-23' : '값', w.op === 'last_days'))
      r.appendChild(small('빼기', function () { bs.where.splice(i, 1); again() }))
      return r
    }), bs.where.length < 12 ? '조건 더하기' : '', function () { bs.where.push({ ref: firstRef(n), op: 'eq', value: '' }); again() })
    section(box, '묶기', bs.group.map(function (g, i) {
      var r = h('div', 'brow')
      r.appendChild(refSelect(g.ref, n, undefined, function (v) { g.ref = v; if (!isTime(kindName(typeOfRef(v)))) g.unit = ''; again() }, '묶을 칸'))
      if (isTime(kindName(typeOfRef(g.ref)))) r.appendChild(pick(UNITS, g.unit, function (v) { g.unit = v; again() }, '시간 단위'))
      r.appendChild(small('빼기', function () { bs.group.splice(i, 1); bs.order = ''; again() }))
      return r
    }), bs.group.length < 4 ? '묶을 칸 더하기' : '', function () { var t = refs(n).some(function (x) { return x.value === '0|c|at' }) && !bs.group.length ? '0|c|at' : firstRef(n, undefined, function (type) { return isTime(kindName(type)) }); bs.group.push({ ref: t, unit: isTime(kindName(typeOfRef(t))) ? 'day' : '' }); again() })
    section(box, '셈', bs.measures.map(function (m, i) {
      var r = h('div', 'brow')
      r.appendChild(pick(FNS, m.fn, function (v) {
        m.fn = v
        var needsNum = /^(sum|avg|median|percentile)$/.test(v)
        if (v !== 'count' && (!m.ref || (needsNum && !isNum(kindName(typeOfRef(m.ref)))))) m.ref = firstRef(n, undefined, needsNum ? function (type) { return isNum(kindName(type)) } : null)
        again()
      }, '셈'))
      r.appendChild(refSelect(m.ref, n, undefined, function (v) { m.ref = v; again() }, '셀 칸', m.fn === 'count' ? '행 수' : ''))
      if (m.fn === 'percentile') r.appendChild(typed(m.p, function (v) { m.p = v }, '몇 번째 백분위', '90', true))
      r.appendChild(small('빼기', function () { bs.measures.splice(i, 1); bs.order = ''; again() }))
      return r
    }), bs.measures.length < 6 ? '셈 더하기' : '', function () { bs.measures.push({ fn: 'count', ref: '', p: '90' }); again() })
    var ro = h('div', 'brow')
    var outs = outputs()
    ro.appendChild(pick([['', outs.length ? '묶은 칸 차례로' : '정하지 않음']].concat(outs.map(function (o, i) { return [String(i + 1), (i + 1) + '번째 칸: ' + o] })), bs.order, function (v) { bs.order = v }, '정렬할 칸'))
    ro.appendChild(pick([['desc', '큰 것부터'], ['asc', '작은 것부터']], bs.dir, function (v) { bs.dir = v }, '정렬 방향'))
    ro.appendChild(typed(bs.limit, function (v) { bs.limit = v }, '행 수', '행 수 (비우면 전부)', false))
    section(box, '정렬', [ro])
  }
  // 서버가 준 칸의 형을 화면이 쓰는 이름으로(isNum · isTime 이 아는 이름).
  function kindName(type) { return /timestamp|date/.test(type) ? 'timestamptz' : /int|numeric|real|double/.test(type) ? 'numeric' : type }
  function spec() {
    var s = { from: bs.from }
    if (bs.joins.length) s.joins = bs.joins.map(function (j) { return { table: j.table, kind: j.kind, on: [{ left: toRef(j.left), right: toRef(j.right) }] } })
    if (bs.where.length) s.where = bs.where.map(function (w) {
      var o = { ref: toRef(w.ref), op: w.op }
      if (w.op === 'in') o.value = String(w.value || '').split(',').map(function (x) { return x.trim() }).filter(Boolean)
      else if (w.op === 'last_days') o.value = Number(w.value)
      else if (w.op !== 'null' && w.op !== 'notnull') o.value = String(w.value === undefined || w.value === null ? '' : w.value).trim()
      return o
    })
    if (bs.group.length) s.group = bs.group.map(function (g) { var o = { ref: toRef(g.ref) }; if (g.unit) o.unit = g.unit; return o })
    if (bs.measures.length) s.measures = bs.measures.map(function (m) { var o = { fn: m.fn }; if (m.ref) o.ref = toRef(m.ref); if (m.fn === 'percentile') o.p = Number(m.p || 90); return o })
    if (bs.order) s.order = [{ i: Number(bs.order), dir: bs.dir }]
    if (String(bs.limit).trim()) s.limit = Number(bs.limit)
    return s
  }
  var BUILD_ERRORS = [
    [/^value: not a number/, '수를 넣을 자리에 수가 아닌 값이 있습니다.'],
    [/^value: a date like/, '날짜는 2026-12-23 또는 2026-12-23T09:00 처럼 넣어 주세요.'],
    [/^value: not true or false/, '참 · 거짓 칸에는 true 나 false 를 넣어 주세요.'],
    [/^where in: give at least one value/, '「이 중 하나」에는 값을 쉼표로 나눠 하나 이상 넣어 주세요.'],
    [/^last days:/, '「최근 며칠」에는 1 에서 3650 사이의 수를 넣고, 때를 담은 칸에만 쓸 수 있습니다.'],
    [/^contains:/, '「글자를 품는다」는 글 칸에만 쓸 수 있습니다.'],
    [/^(sum|avg|median|percentile): only on a number/, '합 · 평균 · 중앙값 · 백분위는 수 칸에만 쓸 수 있습니다.'],
    [/^percentile:/, '백분위는 0 과 100 사이의 수로 넣어 주세요(예: 90).'],
    [/^limit:/, '행 수는 1 에서 5,000 사이의 수로 넣어 주세요.'],
    [/^order:/, '정렬할 칸을 다시 골라 주세요.'],
    [/^too many values/, '넣은 값이 너무 많습니다(모두 합쳐 50개까지).'],
  ]
  function builderError(body) {
    var msg = String((body && body.error) || '')
    var known = BUILD_ERRORS.filter(function (e) { return e[0].test(msg) })[0]
    $('run').disabled = false
    $('status').textContent = ''
    if (body && (body.position !== undefined || body.code)) return showError(body, editor.get())
    $('bstatus').textContent = known ? known[1] : '조회를 만들지 못했습니다: ' + msg
  }

  // ── 그래프에서 고른 것의 행 ─────────────────────────────────────────────
  function hideDrill() { $('drill').hidden = true; $('drill').textContent = '' }
  function miniTable(cols, rows, max) {
    var t = h('table', 'grid'), hr = h('tr')
    cols.forEach(function (c) { hr.appendChild(h('th', isNum(c.type) ? 'num' : null, c.name)) })
    t.appendChild(h('thead', null, null, hr))
    var tb = h('tbody')
    rows.slice(0, max).forEach(function (r) { var tr = h('tr'); cols.forEach(function (c, i) { tr.appendChild(cell(r[i], c.type)) }); tb.appendChild(tr) })
    t.appendChild(tb)
    return h('div', 'scroll', null, t)
  }
  // 묶은 칸의 값 하나를, 그 묶음에 드는 원본 행을 고르는 조건으로 바꾼다. 시간 단위로 묶었으면 그 시 · 일 · 주 · 월의 처음과 끝.
  function groupConds(g, v) {
    if (v === null || v === undefined) return [{ ref: g.ref, op: 'null' }]
    if (!g.unit) return [{ ref: g.ref, op: 'eq', value: String(v) }]
    if (g.unit === 'hour') {
      var t = Date.parse(v)
      if (!isFinite(t)) return null
      return [{ ref: g.ref, op: 'ge', value: new Date(t).toISOString() }, { ref: g.ref, op: 'lt', value: new Date(t + 3600000).toISOString() }]
    }
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v))
    if (!m) return null
    var d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
    var from = d.toISOString().slice(0, 10)
    if (g.unit === 'month') d.setUTCMonth(d.getUTCMonth() + 1)
    else d.setUTCDate(d.getUTCDate() + (g.unit === 'week' ? 7 : 1))
    // 날짜만 쓰면 서버가 조회의 날짜 기준(한국 시간 또는 UTC)의 자정으로 읽는다.
    return [{ ref: g.ref, op: 'ge', value: from }, { ref: g.ref, op: 'lt', value: d.toISOString().slice(0, 10) }]
  }
  function drill(p) {
    if (!result || stage) return
    var cols = result.columns, k = cf.kind, x = cf.x, said = [], rows, picks = []
    var bySeries = cf.series >= 0 && /^(bar|stack|percent|hbar|line|area|heat)$/.test(k)
    if (k === 'hist') {
      if (!lastHist) return
      var a = lastHist.lo + p.dataIndex * lastHist.step, b = a + lastHist.step, last = p.dataIndex === lastHist.bins - 1
      rows = result.rows.filter(function (r) { return typeof r[x] === 'number' && r[x] >= a && (last ? r[x] <= b : r[x] < b) })
      said.push(cols[x].name + ' ' + fmt(Math.round(a * 100) / 100) + '–' + fmt(Math.round(b * 100) / 100))
    } else if (k === 'scatter' || k === 'bubble') {
      var v = p.value, yi = cf.ys[0]
      if (!Array.isArray(v)) return
      rows = result.rows.filter(function (r) { return r[x] !== null && r[yi] !== null && (isTime(cols[x].type) ? Date.parse(r[x]) : Number(r[x])) === v[0] && Number(r[yi]) === v[1] && (cf.series < 0 || keyOf(r[cf.series], cols[cf.series].type) === p.seriesName) })
      if (rows.length) said.push(cols[x].name + ' = ' + show(rows[0][x], cols[x].type), cols[yi].name + ' = ' + fmt(v[1]))
    } else {
      var cat = p.name, sname = p.seriesName
      if (k === 'heat') {
        var g = grouped(), hv = p.value
        if (!Array.isArray(hv)) return
        cat = g.cats[hv[0]]
        sname = g.series[hv[1]] && g.series[hv[1]].name
      }
      rows = result.rows.filter(function (r) { return keyOf(r[x], cols[x].type) === cat && (!bySeries || keyOf(r[cf.series], cols[cf.series].type) === sname) })
      said.push(cols[x].name + ' = ' + cat)
      if (bySeries) said.push(cols[cf.series].name + ' = ' + sname)
      if (rows.length) { picks.push([x, rows[0][x]]); if (bySeries) picks.push([cf.series, rows[0][cf.series]]) }
    }
    var box = $('drill')
    box.textContent = ''
    box.hidden = false
    var head = h('div', 'drillhead')
    head.appendChild(h('h3', null, '고른 것: ' + said.join(' · ')))
    head.appendChild(small('닫기', hideDrill))
    box.appendChild(head)
    if (!rows.length) { box.appendChild(h('p', 'note', '이 조각은 여러 묶음을 합친 것(「기타」)이거나 그래프에서 셈한 값이라, 결과에서 짚을 행이 없습니다.')); return }
    box.appendChild(h('p', 'note', '결과에서 이것을 이루는 ' + fmt(rows.length) + '행' + (rows.length > 100 ? ' 가운데 앞의 100행' : '') + '입니다.'))
    box.appendChild(miniTable(cols, rows, 100))
    // 고르기로 만든 조회면, 묶기 전의 원본 행까지 내려간다: 같은 표 · 잇기 · 거르기에, 누른 묶음의 조건을 더해 다시 묻는다.
    var b0 = result.build, groups = b0 && Array.isArray(b0.group) ? b0.group : []
    var conds = []
    var ok = picks.length > 0 && picks.every(function (pk) { if (pk[0] >= groups.length) return false; var c = groupConds(groups[pk[0]], pk[1]); if (!c) return false; conds = conds.concat(c); return true })
    if (ok && (b0.where || []).length + conds.length <= 12) {
      var open = h('button', 'btn', '이 묶음의 원본 행 보기')
      open.type = 'button'
      open.addEventListener('click', function () {
        var s = { from: b0.from, limit: 1000, where: (b0.where || []).concat(conds) }
        if (b0.joins) s.joins = b0.joins
        hideDrill()
        tab('table')
        go(s)
      })
      box.appendChild(open)
      box.appendChild(h('p', 'note', '묶기와 셈을 빼고 같은 조건으로 다시 묻습니다(1,000행까지).'))
    } else box.appendChild(h('p', 'note', b0 ? '이 그래프의 가로 칸이 묶은 칸이 아니어서, 결과의 행까지만 보입니다.' : '직접 쓴 조회는 결과의 행까지 보입니다. 「고르기로 만들기」로 만든 조회에서는 묶기 전의 원본 행까지 내려갑니다.'))
    box.scrollIntoView({ block: 'nearest' })
  }

  // ── 저장한 조회와 보드 ──────────────────────────────────────────────────
  // 조회 글과 그래프 설정만 저장한다(결과는 두지 않는다: 열 때 다시 묻는다). 지운 것은 없어지지 않고, 되살릴 수 있다.
  var SAVE_ERRORS = [
    [/^name:/, '이름은 1자에서 80자까지, 한 줄로 써 주세요.'],
    [/^at most \d+ saved items in all/, '지운 것까지 합쳐 5,000개가 찼습니다. 새로 만들지 말고 「지운 것」에서 하나를 되살려 고쳐 써 주세요.'],
    [/^at most/, '살아 있는 것이 500개입니다. 쓰지 않는 것을 지운 뒤 다시 해 주세요.'],
    [/^body: a NUL/, '글에 저장할 수 없는 글자(NUL)가 있습니다.'],
    [/^query: sql/, '조회 글이 비었거나 너무 깁니다.'],
    [/^board:/, '보드 하나에는 조회를 24개까지 넣습니다.'],
    [/^no such saved item/, '그 사이에 지워졌거나 없는 것입니다. 목록을 다시 읽었습니다.'],
    [/^too large/, '저장하기에 너무 깁니다.'],
    [/^too many requests/, '요청이 너무 잦습니다. 1분 뒤 다시 해 주세요.'],
  ]
  function savedNote(msg) { $('savednote').textContent = msg || '' }
  function loadSaved() {
    return api('/v1/saved').then(function (r) {
      if (r.status !== 200) { $('saved').textContent = ''; $('saved').appendChild(h('p', 'empty', '저장한 것을 읽지 못했습니다(' + r.status + ').')); return }
      saved = r.body.items || []
      drawSaved()
    }, function () { $('saved').textContent = ''; $('saved').appendChild(h('p', 'empty', '수집 서버에 닿지 않습니다.')) })
  }
  var posting = false
  function post(body, done) {
    // 보드는 목록을 통째로 바꿔 저장한다. 앞의 저장이 끝나기 전에 또 보내면 앞의 것이 덮인다.
    if (posting) { savedNote('앞의 저장이 끝난 뒤 다시 해 주세요.'); return Promise.resolve(null) }
    posting = true
    savedNote('')
    return api('/v1/saved', body).then(function (r) {
      posting = false
      if (r.status !== 200) {
        var msg = String((r.body && r.body.error) || '')
        var known = SAVE_ERRORS.filter(function (e) { return e[0].test(msg) })[0]
        savedNote(known ? known[1] : '저장하지 못했습니다(' + r.status + ').')
        if (r.status === 404) loadSaved()
        return null
      }
      return loadSaved().then(function () { if (done) done(r.body.item); return r.body.item })
    }, function () { posting = false; savedNote('수집 서버에 닿지 않습니다.'); return null })
  }
  function copyText(text, button, back) {
    var done = function (ok) { button.textContent = ok ? '복사했습니다' : '복사하지 못했습니다'; if (!ok) savedNote(text); setTimeout(function () { button.textContent = back }, 2500) }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(function () { done(true) }, function () { done(false) })
    else done(false)
  }
  var here = function (hash) { return location.href.replace(/#.*$/, '') + hash }
  var liveQueries = function () { return saved.filter(function (i) { return i.kind === 'query' && !i.deleted_at }) }
  var liveBoards = function () { return saved.filter(function (i) { return i.kind === 'board' && !i.deleted_at }) }
  function openSaved(it) {
    current = { id: it.id, name: it.name }
    var b = it.body || {}
    $('tz').value = b.tz === 'UTC' ? 'UTC' : 'Asia/Seoul'
    $('test').checked = b.test === true
    pending = { chart: b.chart, tab: b.tab }
    if (b.tab !== 'chart') tab('table')
    $('keepbox').hidden = true
    setSql(String(b.sql || ''), true)
  }
  function drawSaved() {
    var box = $('saved')
    box.textContent = ''
    var queries = liveQueries(), boards = liveBoards(), gone = saved.filter(function (i) { return i.deleted_at })
    box.appendChild(h('h3', null, '조회'))
    if (!queries.length) box.appendChild(h('p', 'empty', '아직 없습니다. 조회를 돌린 뒤 결과 위의 「저장」으로 이름을 붙여 둡니다.'))
    queries.forEach(function (it) {
      var row = h('div', 'srow')
      var name = h('button', 'slink', it.name)
      name.type = 'button'
      if (current && current.id === it.id) name.setAttribute('aria-current', 'true')
      name.addEventListener('click', function () { openSaved(it); drawSaved() })
      row.appendChild(name)
      var acts = h('div', 'sacts')
      acts.appendChild(small('복제', function () { post({ op: 'save', kind: 'query', name: (it.name + ' (복사)').slice(0, 80), body: it.body }) }))
      var addr = small('주소', function () { copyText(here('#q=' + it.id), addr, '주소') })
      addr.setAttribute('aria-label', it.name + ' 의 주소 복사')
      acts.appendChild(addr)
      acts.appendChild(small('지우기', function () { post({ op: 'delete', id: it.id }, function () { if (current && current.id === it.id) current = null; savedNote('「' + it.name + '」을(를) 지웠습니다. 아래 「지운 것」에서 되살릴 수 있습니다.') }) }))
      if (boards.length) {
        var to = h('select')
        to.setAttribute('aria-label', it.name + ' 을(를) 보드에 넣기')
        to.appendChild(option('', '보드에 넣기…'))
        boards.forEach(function (b) { to.appendChild(option(b.id, b.name)) })
        to.addEventListener('change', function () {
          var b = boards.filter(function (x) { return String(x.id) === to.value })[0]
          to.value = ''
          if (!b) return
          var items = ((b.body && b.body.items) || []).slice()
          if (items.indexOf(it.id) >= 0) return savedNote('「' + b.name + '」에 이미 있습니다.')
          items.push(it.id)
          post({ op: 'save', id: b.id, kind: 'board', name: b.name, body: { items: items } }, function () { savedNote('「' + b.name + '」에 넣었습니다.') })
        })
        acts.appendChild(to)
      }
      row.appendChild(acts)
      box.appendChild(row)
    })
    box.appendChild(h('h3', null, '보드'))
    if (!boards.length) box.appendChild(h('p', 'empty', '저장한 조회 여럿을 한 화면에 모아 봅니다. 열 때마다 다시 묻습니다.'))
    boards.forEach(function (b) {
      var row = h('div', 'srow')
      var a = h('a', 'slink', b.name + ' · ' + ((b.body && b.body.items) || []).length + '개')
      a.href = '#b=' + b.id
      row.appendChild(a)
      var acts = h('div', 'sacts')
      acts.appendChild(small('지우기', function () { post({ op: 'delete', id: b.id }, function () { savedNote('보드 「' + b.name + '」을(를) 지웠습니다. 아래 「지운 것」에서 되살릴 수 있습니다.') }) }))
      row.appendChild(acts)
      box.appendChild(row)
    })
    var make = h('div', 'srow newboard')
    var bn = h('input')
    bn.type = 'text'; bn.maxLength = 80; bn.placeholder = '새 보드 이름'; bn.setAttribute('aria-label', '새 보드 이름'); bn.autocomplete = 'off'
    var create = function () { if (!bn.value.trim()) return bn.focus(); post({ op: 'save', kind: 'board', name: bn.value, body: { items: [] } }) }
    bn.addEventListener('keydown', function (e) { if (e.key === 'Enter') create() })
    make.appendChild(bn)
    make.appendChild(small('만들기', create))
    box.appendChild(make)
    if (gone.length) {
      var d = h('details', 'gone')
      d.appendChild(h('summary', null, '지운 것 ' + gone.length + '개'))
      d.appendChild(h('p', 'note', '지운 것은 없어지지 않습니다. 언제든 되살릴 수 있습니다.'))
      gone.forEach(function (it) {
        var row = h('div', 'srow')
        row.appendChild(h('span', 'sname', (it.kind === 'board' ? '보드 · ' : '') + it.name))
        var acts = h('div', 'sacts')
        acts.appendChild(small('되살리기', function () { post({ op: 'restore', id: it.id }) }))
        row.appendChild(acts)
        d.appendChild(row)
      })
      box.appendChild(d)
    }
  }
  function keepForm() {
    var box = $('keepbox')
    if (!box.hidden) { box.hidden = true; return }
    if (!result) return
    box.textContent = ''
    box.hidden = false
    var name = h('input')
    name.type = 'text'; name.maxLength = 80; name.placeholder = '이름 (예: 주마다 새 설치)'; name.setAttribute('aria-label', '저장할 이름'); name.autocomplete = 'off'
    name.value = current ? current.name : cf.title || ''
    box.appendChild(name)
    var keep = function (id) {
      if (!name.value.trim()) return name.focus()
      var body = { sql: result.sql, tz: $('tz').value, test: $('test').checked, tab: $('chartview').hidden ? 'table' : 'chart', chart: cf }
      var req = { op: 'save', kind: 'query', name: name.value, body: body }
      if (id) req.id = id
      post(req, function (item) { current = { id: item.id, name: item.name }; box.hidden = true; savedNote('「' + item.name + '」(으)로 저장했습니다.'); drawSaved(); remember() }).then(function (item) { if (!item) $('keepnote').textContent = $('savednote').textContent })
    }
    var b
    if (current) {
      b = h('button', 'btn primary', '고쳐 저장'); b.type = 'button'; b.addEventListener('click', function () { keep(current.id) }); box.appendChild(b)
      b = h('button', 'btn', '새 이름으로 따로 저장'); b.type = 'button'; b.addEventListener('click', function () { keep(0) }); box.appendChild(b)
    } else {
      b = h('button', 'btn primary', '저장'); b.type = 'button'; b.addEventListener('click', function () { keep(0) }); box.appendChild(b)
    }
    name.addEventListener('keydown', function (e) { if (e.key === 'Enter') keep(current ? current.id : 0) })
    b = h('button', 'btn', '취소'); b.type = 'button'; b.addEventListener('click', function () { box.hidden = true }); box.appendChild(b)
    var kn = h('span', 'status'); kn.id = 'keepnote'; kn.setAttribute('role', 'status'); box.appendChild(kn)
    box.appendChild(h('p', 'note', '조회 글과 날짜 기준, 지금의 그래프 설정을 저장합니다. 결과는 저장하지 않고, 열 때마다 다시 묻습니다. 팀 모두에게 보입니다.'))
    name.focus()
  }

  // 보드: 저장한 조회 여럿을 한 화면에. 열 때마다 하나씩 차례로 다시 묻는다.
  function renderInto(res, conf, st) {
    var keep = [result, cf, chart]
    result = res; cf = conf; chart = null; stage = st
    try { drawChart() } finally { st.chart = chart; result = keep[0]; cf = keep[1]; chart = keep[2]; stage = null }
    if (st.chart) boardCharts.push(st.chart)
  }
  function showBoard(id) {
    boardId = id
    $('work').hidden = true
    var box = $('board')
    box.hidden = false
    document.title = 'coworker 분석 · 보드'
    var draw = function () {
      boardCharts.forEach(function (c) { c.dispose() })
      boardCharts = []
      box.textContent = ''
      var b = saved.filter(function (i) { return i.id === id && i.kind === 'board' })[0]
      var back = h('a', 'tolink', '← 분석으로')
      back.href = here('')
      if (!b) { box.appendChild(h('h2', null, '그 번호의 보드가 없습니다')); box.appendChild(back); return }
      document.title = b.name + ' · coworker 분석'
      var items = ((b.body && b.body.items) || []).slice()
      var put = function (next, say) { return post({ op: 'save', id: b.id, kind: 'board', name: b.name, body: { items: next } }).then(function (item) { if (item) draw(); else say.textContent = $('savednote').textContent }) }
      var head = h('div', 'boardhead')
      head.appendChild(h('h2', null, b.name))
      var say = h('span', 'status'); say.setAttribute('role', 'status')
      if (b.deleted_at) {
        head.appendChild(small('되살리기', function () { post({ op: 'restore', id: b.id }).then(draw) }))
      } else {
        var rename = small('이름 바꾸기', function () {
          var inp = h('input'); inp.type = 'text'; inp.maxLength = 80; inp.value = b.name; inp.setAttribute('aria-label', '보드 이름')
          var okb = small('바꾸기', function () { if (!inp.value.trim()) return inp.focus(); post({ op: 'save', id: b.id, kind: 'board', name: inp.value, body: { items: items } }).then(function (item) { if (item) draw(); else say.textContent = $('savednote').textContent }) })
          inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') okb.click() })
          rename.replaceWith(inp, okb)
          inp.focus()
        })
        head.appendChild(rename)
        var addr = small('주소 복사', function () { copyText(here('#b=' + b.id), addr, '주소 복사') })
        head.appendChild(addr)
        head.appendChild(small('다시 묻기', draw))
      }
      head.appendChild(back)
      head.appendChild(say)
      box.appendChild(head)
      box.appendChild(h('p', 'note', b.deleted_at ? '지운 보드입니다. 되살릴 수 있습니다.' : '열 때마다 지금의 DB 에 다시 묻습니다. 조회를 넣으려면 분석 화면의 「저장한 조회」에서 「보드에 넣기」를 고릅니다.'))
      if (!items.length) { box.appendChild(h('p', 'empty', '아직 넣은 조회가 없습니다.')); return }
      var grid = h('div', 'tiles')
      box.appendChild(grid)
      var jobs = []
      items.forEach(function (qid, pos) {
        var it = saved.filter(function (i) { return i.id === qid && i.kind === 'query' })[0]
        var tile = h('section', 'tile')
        var th = h('div', 'tilehead')
        th.appendChild(h('h3', null, it ? it.name : '없는 조회 (#' + qid + ')'))
        var acts = h('div', 'sacts')
        if (it && !it.deleted_at) { var open = h('a', 'tolink', '분석에서 열기'); open.href = here('#q=' + it.id); acts.appendChild(open) }
        if (!b.deleted_at) {
          if (pos > 0) { var up = small('앞으로', function () { var n = items.slice(); n.splice(pos, 1); n.splice(pos - 1, 0, qid); put(n, say) }); up.setAttribute('aria-label', (it ? it.name : qid) + ' 을(를) 앞으로'); acts.appendChild(up) }
          var out = small('빼기', function () { put(items.filter(function (x) { return x !== qid }), say) }); out.setAttribute('aria-label', (it ? it.name : qid) + ' 을(를) 보드에서 빼기'); acts.appendChild(out)
        }
        th.appendChild(acts)
        tile.appendChild(th)
        var info = h('p', 'note', '')
        tile.appendChild(info)
        grid.appendChild(tile)
        if (!it) { info.textContent = '저장한 조회를 찾지 못했습니다.'; return }
        if (it.deleted_at) { info.textContent = '지운 조회입니다.'; tile.appendChild(small('되살리기', function () { post({ op: 'restore', id: it.id }).then(draw) })); return }
        var st = { el: h('div', 'chartbox tilechart'), alt: h('div'), note: h('p', 'note') }
        st.el.setAttribute('role', 'img'); st.el.setAttribute('aria-label', it.name + ' 그래프')
        st.el.hidden = true
        tile.appendChild(st.note); tile.appendChild(st.el); tile.appendChild(st.alt)
        info.textContent = '기다리는 중…'
        var ask = function (tries) {
          info.textContent = '묻는 중…'
          var body = it.body || {}
          return api('/v1/query', { sql: String(body.sql || ''), tz: body.tz === 'UTC' ? 'UTC' : 'Asia/Seoul', limit: 1000, test: body.test === true }).then(function (r) {
            if (r.status === 429 && tries < 3) return new Promise(function (res) { setTimeout(res, 1500) }).then(function () { return ask(tries + 1) })
            if (r.status !== 200) { info.textContent = '조회가 되지 않았습니다: ' + String((r.body && r.body.error) || r.status).slice(0, 200) + ' — 「분석에서 열기」로 고칠 수 있습니다.'; return }
            var res = r.body
            res.sql = body.sql
            info.textContent = fmt(res.rows.length) + '행' + (res.truncated ? ' (더 있음: 앞의 것만 가져왔습니다)' : '') + ' · ' + (body.tz === 'UTC' ? 'UTC' : '한국 시간') + (body.test === true ? ' · 시험으로 넣은 것 포함' : '')
            var conf = body.tab === 'chart' ? chartFrom(body.chart, res.columns.length) : null
            if (conf) renderInto(res, conf, st)
            else { st.alt.appendChild(miniTable(res.columns, res.rows, 12)); if (res.rows.length > 12) st.note.textContent = '앞의 12행입니다. 전부는 「분석에서 열기」로 봅니다.' }
          }, function () { info.textContent = '수집 서버에 닿지 않습니다.' })
        }
        jobs.push(ask)
      })
      // 한 번에 하나씩 묻는다(서버가 동시에 받는 조회 수가 적다).
      var next = function (i) { if (i < jobs.length && boardId === id) jobs[i](0).then(function () { next(i + 1) }) }
      next(0)
    }
    loadSaved().then(draw)
  }

  // ── 시작 ────────────────────────────────────────────────────────────────
  editor = makeEditor()
  STARTERS.forEach(function (s, i) { $('starter').appendChild(option(i, s[0])) })
  $('starter').addEventListener('change', function () {
    var s = STARTERS[Number($('starter').value)]
    $('starter').value = ''
    if (!s) return
    // 예시에는 어울리는 그래프가 함께 있다.
    pending = s[2] ? { chart: s[2], tab: 'chart' } : null
    if (!s[2]) tab('table')
    setSql(s[1], true)
  })
  $('brun').addEventListener('click', function () { go(spec()) })
  $('bshow').addEventListener('click', function () {
    $('bstatus').textContent = ''
    api('/v1/query', { build: spec(), dry: true }).then(function (r) { if (r.status !== 200) return builderError(r.body); editor.set(String(r.body.sql || '')); editor.focus() }, function () { builderError({ error: '수집 서버에 닿지 않습니다.' }) })
  })
  $('run').addEventListener('click', run)
  $('tabtable').addEventListener('click', function () { tab('table') })
  $('tabchart').addEventListener('click', function () { tab('chart') })
  $('share').addEventListener('click', function () {
    remember()
    var done = function (ok) { $('share').textContent = ok ? '주소를 복사했습니다' : '주소창의 주소를 복사해 주세요'; setTimeout(function () { $('share').textContent = '주소 복사' }, 2500) }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(location.href).then(function () { done(true) }, function () { done(false) })
    else done(false)
  })
  $('keep').addEventListener('click', keepForm)
  $('csv').addEventListener('click', csv)
  $('json').addEventListener('click', json)
  ;['tz', 'test', 'limit'].forEach(function (id) { $(id).addEventListener('change', function () { if (result) run() }) })
  window.addEventListener('resize', function () { if (chart) chart.resize(); boardCharts.forEach(function (c) { c.resize() }) })
  if (window.matchMedia('(max-width: 980px)').matches) $('sidebox').open = false
  api('/v1/schema').then(function (r) {
    if (r.status !== 200) { $('schema').textContent = ''; $('schema').appendChild(h('p', 'empty', r.status === 503 ? '이 서버에는 분석용 DB 계정이 아직 없습니다.' : '표 목록을 읽지 못했습니다(' + r.status + ').')); return }
    schema = r.body
    drawSchema()
    drawBuilder()
  }, function () { $('schema').textContent = ''; $('schema').appendChild(h('p', 'empty', '수집 서버에 닿지 않습니다.')) })
  // 주소가 가리키는 것: 보드(#b=번호), 저장한 조회(#q=번호), 예시(#ex=이름), 그때 보던 것(#s=…).
  window.addEventListener('hashchange', function () { location.reload() })
  var at = /^#(b|q)=(\d{1,12})$/.exec(location.hash)
  var ex = /^#ex=(.+)$/.exec(location.hash)
  if (at && at[1] === 'b') showBoard(Number(at[2]))
  else if (at) {
    loadSaved().then(function () {
      var it = saved.filter(function (i) { return i.id === Number(at[2]) && i.kind === 'query' })[0]
      if (it && !it.deleted_at) return openSaved(it)
      savedNote(it ? '지운 조회입니다. 아래 「지운 것」에서 되살릴 수 있습니다.' : '그 번호로 저장한 조회가 없습니다.')
      run()
    })
  } else {
    var title = ex ? (function () { try { return decodeURIComponent(ex[1]) } catch (e) { return '' } })() : ''
    var st = title ? STARTERS.filter(function (s) { return s[0] === title })[0] : null
    pending = st ? (st[2] ? { sql: st[1], chart: st[2], tab: 'chart' } : { sql: st[1] }) : fromAddress()
    if (pending) {
      editor.set(pending.sql)
      if (pending.tz === 'UTC') $('tz').value = 'UTC'
      $('test').checked = pending.test === true
    }
    var wantId = pending && Number.isInteger(pending.id) ? pending.id : 0
    run()
    loadSaved().then(function () {
      var it = wantId ? saved.filter(function (i) { return i.id === wantId && i.kind === 'query' && !i.deleted_at })[0] : null
      if (it) current = { id: it.id, name: it.name }
    })
  }
})()
