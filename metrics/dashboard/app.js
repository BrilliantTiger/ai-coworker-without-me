'use strict'
// coworker 수집 현황. 수집 서버의 /v1/summary 를 읽어 그리고, /v1/changes 로 새 사건을 기다렸다가 다시 그린다.
// 받은 글(신고 글, 오류 글)은 모두 textContent 로만 넣는다. HTML 로 풀어 넣는 길은 쓰지 않는다. 그림은 SVG 를 직접 그린다.
;(function () {
  var cfg = window.METRICS_CONFIG || {}
  var app = document.getElementById('app')
  var live = document.getElementById('live')
  var tip = document.getElementById('tip')
  var daysSel = document.getElementById('days')
  var whoSel = document.getElementById('who')
  var testBox = document.getElementById('test')
  var SVG = 'http://www.w3.org/2000/svg'
  var last = -1
  var round = 0

  // 지표마다 어떻게 셌는지 한 줄. 서버의 metrics/summary.ts 가 이대로 센다.
  var DEFS = {
    stale: '결정 = 사람 결정 요청(질문 창). 생긴 지 24시간이 지났거나 이미 답한 결정 요청 가운데, 24시간 안에 답하지 않은 비율. 「답 안 함」은 답으로 치지 않고, 브릿지가 닫혀 끝난 것은 뺀다. 「직접 할 일」은 아직 수집 불가(기능 없음).',
    grasp: '대화 보기 화면을 연 때부터 그 화면에서 첫 행동(답하기 · 봤음 · 글 쓰기)을 한 때까지의 가운데값. 근사치 — PRD 의 정의(사람이 상황을 말하는 데 걸린 시간)는 사람을 앉혀 재야 한다.',
    opened: '답한 결정 요청 가운데, 요청이 생긴 뒤 답하기 전에 대화 보기 화면에서 그 대화의 원문을 본 비율.',
    edited: '종류나 차례를 사람이 고치는 기능이 아직 없다. 기능이 생기면 이 자리에 센다.',
    perDay: '사람마다 (기간 안에 생긴 결정 요청 수 ÷ 그 사람의 사건이 하나라도 있던 날 수)를 구해 평균한 것. 「확인만」(봤음 표시)과 「직접 할 일」은 넣지 않았다.',
    decided: '보낸 답 가운데 사람이 정한 답과 AI가 스스로 답한 것의 수. 「답 안 함」은 뺀다. (PRD 01절 문제 5)',
  }
  var PAIN = {
    'task.dismissed': '질문 창을 답 없이 닫음', 'task.reminded': '답이 없어 다시 알림', 'task.declined': '「답 안 함」으로 넘김',
    'link.down': '연결 끊김', 'link.still_down': '끊긴 채 오래감', 'link.connect_failed': '연결 실패', 'link.rejoin_failed': '다시 연결 실패', 'link.cannot_rejoin': '다시 연결할 수 없음',
    'link.relay_error': '중계 서버 오류', 'link.pc_paused': 'PC가 잠들었다 깸', 'link.pc_moved': 'PC가 다른 망으로 옮겨짐', 'link.clock_differs': 'PC 시계가 다름', 'link.undelivered': '전달되지 않음',
    'link.refused_in': '들어온 연결을 거절', 'link.refused_out': '연결이 거절됨', 'link.peer_ai_silent': '상대 AI가 읽지 않음',
    'blocked.secret': '비밀값이 있어 막힌 전송', 'blocked.guest_info': '이 컴퓨터에 관한 것이 있어 막힌 전송(게스트)', 'blocked.view_link': '대화 보기 링크가 있어 막힌 전송',
    'tool.error': '도구 호출 오류', 'tool.retry': '오류 뒤 같은 도구 다시 호출', 'listen.no_channel': '채널 없이 시작', 'listen.hint': '듣기 안내가 나감', 'listen.cut': '듣기가 끊김',
    'update.rejected': '새 판을 거절', 'update.install_failed': '새 판 설치 실패', 'keeper.took_over': '세션이 닫혀 지킴이가 넘겨받음', 'restore.failed': '브릿지 되살리기 실패',
    'viewer.error': '화면의 요청이 거절됨', 'viewer.script_error': '화면 스크립트 오류', 'spool.dropped': '보내지 못하고 버린 사건', 'delay.ai_slow': 'AI가 받은 글을 10분 넘게 읽지 않음',
  }
  var USAGE = [['sessions', '세션'], ['bridges', '연 브릿지'], ['connections', '연결'], ['questions', '보낸 질문'], ['answers', '보낸 답'], ['notes', '보낸 알림'], ['agreements', '합의문'], ['received', '받은 글']]
  var KINDS = { discomfort: '불편', bug: '버그', idea: '제안' }

  function h(tag, cls, text) {
    var e = document.createElement(tag)
    if (cls) e.className = cls
    if (text !== undefined && text !== null) e.textContent = String(text)
    for (var i = 3; i < arguments.length; i++) if (arguments[i]) e.appendChild(arguments[i])
    return e
  }
  function s(tag, attrs, text) {
    var e = document.createElementNS(SVG, tag)
    for (var k in attrs) e.setAttribute(k, attrs[k])
    if (text !== undefined) e.textContent = String(text)
    return e
  }
  var pct = function (v) { return v === null || v === undefined ? '—' : Math.round(v * 100) + '%' }
  var num = function (v, d) { return v === null || v === undefined ? '—' : (Math.round(v * Math.pow(10, d || 0)) / Math.pow(10, d || 0)).toLocaleString('ko-KR') }
  function dur(ms) {
    if (ms === null || ms === undefined) return '—'
    if (ms < 1000) return ms + '밀리초'
    if (ms < 60000) return Math.round(ms / 100) / 10 + '초'
    if (ms < 3600000) return Math.round(ms / 6000) / 10 + '분'
    return Math.round(ms / 360000) / 10 + '시간'
  }
  var md = function (day) { return Number(day.slice(5, 7)) + '/' + Number(day.slice(8, 10)) }
  function when(iso) {
    var d = new Date(iso)
    var p = function (n) { return (n < 10 ? '0' : '') + n }
    return d.getMonth() + 1 + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
  }

  function showTip(ev, lines) {
    tip.textContent = ''
    lines.forEach(function (l, i) { tip.appendChild(h('div', i ? '' : 'tiphead', l)) })
    tip.hidden = false
    var x = Math.min(ev.clientX + 12, window.innerWidth - tip.offsetWidth - 8)
    tip.style.left = Math.max(8, x) + 'px'
    tip.style.top = Math.max(8, ev.clientY - tip.offsetHeight - 10) + 'px'
  }
  var hideTip = function () { tip.hidden = true }

  // 날마다의 값 하나를 막대로. 목표가 있으면 점선과 글로 함께 보인다. 값이 없는 날은 비워 둔다.
  // points: [{day, value(null 가능), label}], opts: {max, target, targetLabel, fmt, kind:'bar'|'line', second:[...]}
  function chart(points, opts) {
    var W = 560, H = 150, L = 34, R = 8, T = 12, B = 22
    var vals = points.map(function (p) { return (p.value || 0) + (p.second || 0) })
    var max = Math.max(opts.max || 0, opts.target ? opts.target * 1.25 : 0, Math.max.apply(null, vals.concat([0])))
    if (!max) max = 1
    var svg = s('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'chart', role: 'img', 'aria-label': opts.title || '' })
    var y = function (v) { return T + (H - T - B) * (1 - v / max) }
    var step = (W - L - R) / points.length
    ;[0, max].forEach(function (v) {
      svg.appendChild(s('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: 'grid' }))
      svg.appendChild(s('text', { x: L - 6, y: y(v) + 4, class: 'axis end' }, opts.fmt(v)))
    })
    var every = Math.ceil(points.length / 7)
    points.forEach(function (p, i) {
      var x = L + step * i
      if (i % every === 0 || i === points.length - 1) svg.appendChild(s('text', { x: x + step / 2, y: H - 6, class: 'axis mid' }, md(p.day)))
      var bw = Math.max(2, Math.min(22, step - 2))
      var bx = x + (step - bw) / 2
      if (p.value !== null && p.value !== undefined && (p.value > 0 || p.second > 0 || opts.zero)) {
        var top = y(p.value)
        var hh = Math.max(p.value > 0 ? 2 : 1, y(0) - top)
        svg.appendChild(s('rect', { x: bx, y: y(0) - hh, width: bw, height: hh, rx: Math.min(3, bw / 2), class: 'bar' }))
        if (p.second) {
          var h2 = Math.max(2, y(0) - y(p.second) - 2)
          svg.appendChild(s('rect', { x: bx, y: y(0) - hh - 2 - h2, width: bw, height: h2, rx: Math.min(3, bw / 2), class: 'bar second' }))
        }
      }
      var hit = s('rect', { x: x, y: T, width: step, height: H - T - B, class: 'hit', tabindex: 0 })
      var say = function (ev) { showTip(ev.clientX !== undefined ? ev : { clientX: hit.getBoundingClientRect().left, clientY: hit.getBoundingClientRect().top }, [p.day].concat(p.label)) }
      hit.addEventListener('mousemove', say)
      hit.addEventListener('focus', say)
      hit.addEventListener('mouseleave', hideTip)
      hit.addEventListener('blur', hideTip)
      svg.appendChild(hit)
    })
    if (opts.target) {
      svg.appendChild(s('line', { x1: L, x2: W - R, y1: y(opts.target), y2: y(opts.target), class: 'target' }))
      svg.appendChild(s('text', { x: W - R, y: y(opts.target) - 5, class: 'axis end targetlabel' }, opts.targetLabel))
    }
    return svg
  }
  // 작은 흐름 그림(표의 한 칸). 값만 보인다.
  function spark(values, title) {
    var W = 120, H = 24
    var max = Math.max.apply(null, values.concat([1]))
    var svg = s('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'spark', role: 'img', 'aria-label': title })
    var step = W / values.length
    values.forEach(function (v, i) {
      var hh = v ? Math.max(2, (H - 2) * (v / max)) : 1
      svg.appendChild(s('rect', { x: i * step + 0.5, y: H - hh, width: Math.max(1, step - 1.5), height: hh, rx: 1, class: v ? 'bar' : 'bar none' }))
    })
    return svg
  }
  function table(head, rows, cls) {
    var t = h('table', cls || '')
    var tr = h('tr')
    head.forEach(function (c) { tr.appendChild(h('th', '', c)) })
    t.appendChild(h('thead', '', null, tr))
    var body = h('tbody')
    rows.forEach(function (r) {
      var row = h('tr')
      r.forEach(function (c) { row.appendChild(c instanceof Node ? h('td', '', null, c) : h('td', '', c)) })
      body.appendChild(row)
    })
    t.appendChild(body)
    return h('div', 'scroll', null, t)
  }
  function section(title, note) {
    var sec = h('section', 'block')
    sec.appendChild(h('h2', '', title))
    if (note) sec.appendChild(h('p', 'note', note))
    return sec
  }
  // 목표와 견준 상태. 색이 아니라 모양과 말로 보인다.
  function state(value, target, lowerIsBetter) {
    if (value === null || value === undefined) return '○ 아직 자료 없음'
    var ok = lowerIsBetter ? value <= target : value >= target
    return ok ? '● 목표 안' : '◐ 목표 밖'
  }

  function draw(d) {
    app.textContent = ''
    var p = d.prd
    if (!d.events) {
      app.appendChild(h('div', 'blank', null,
        h('h2', '', testBox.checked ? '시험으로 넣은 사건이 없습니다' : '아직 받은 사건이 없습니다'),
        h('p', '', whoSel.value === 'named' ? '이름 붙은 사람(토큰을 넣은 팀원)이 이 기간에 보낸 사건이 없습니다. 「전체」로 바꾸면 익명 설치의 숫자가 보입니다.' : '수집은 늘 켜져 있습니다. 0.27.0 이상인 coworker 세션이 켜지면 여기에 숫자가 나타납니다.'),
        h('p', '', null, link('setup.html', '이름으로 보이게 하기 · 수집하는 것'))))
      return
    }
    // ── PRD 성공 기준 다섯 ──
    var hero = h('section', 'hero')
    hero.appendChild(h('h2', '', 'PRD 성공 기준'))
    hero.appendChild(h('p', 'heronote', '채연님 PRD 07절의 다섯 가지. 목표는 초안이고, 숫자 아래에 어떻게 셌는지 적었습니다. 기간 ' + d.days.length + '일, 설치 ' + d.installs.n + '개(익명 ' + d.installs.anonymous + '개), 이름 붙은 사람 ' + d.named.length + '명.'))
    var figs = h('div', 'figs')
    ;[
      ['① 놓친 할 일', pct(p.stale.value), '목표 10% 이하', state(p.stale.value, 0.1, true), p.stale.den ? p.stale.den + '개 가운데 ' + p.stale.num + '개' : ''],
      ['② 상황 파악', dur(p.grasp.median_ms), '목표 30초 이내 · 근사치', state(p.grasp.median_ms, 30000, true), p.grasp.n ? p.grasp.n + '번 잰 가운데값' : ''],
      ['③ 원문 의존', pct(p.opened.value), '목표 30% 이하', state(p.opened.value, 0.3, true), p.opened.den ? '답한 ' + p.opened.den + '개 가운데 ' + p.opened.num + '개' : ''],
      ['④ 잘못된 구분', '—', '목표 10% 이하', '○ 아직 수집 불가(기능 없음)', ''],
      ['⑤ 하루 할 일 수', num(p.perDay.value, 1), '목표 없음 · 늘어나는지 본다', p.perDay.value === null ? '○ 아직 자료 없음' : '', p.perDay.n ? '기간 안에 ' + p.perDay.n + '개' : ''],
    ].forEach(function (f) {
      figs.appendChild(h('div', 'fig', null, h('div', 'figname', f[0]), h('div', 'fignum', f[1]), h('div', 'figstate', f[3]), h('div', 'figmeta', f[2]), h('div', 'figmeta', f[4])))
    })
    hero.appendChild(figs)
    app.appendChild(hero)

    // 사람마다의 표에는 이름 붙은 사람만 넣는다. 익명 설치는 위의 숫자와 그래프에 들어 있다.
    var per = function (fn) { return d.named.map(function (who) { return [who].concat(fn(who)) }) }
    var grid = h('div', 'two')
    var a = section('① 하루 넘게 답하지 않은 결정', DEFS.stale)
    a.appendChild(chart(d.days.map(function (day) { var x = p.stale.daily[day]; return { day: day, value: x.den ? x.num / x.den : null, label: [x.den ? pct(x.num / x.den) + ' (' + x.num + '/' + x.den + ')' : '해당하는 결정 요청 없음'] } }), { max: 1, target: 0.1, targetLabel: '목표 10%', fmt: pct, zero: true, title: '날마다 하루 넘게 답하지 않은 결정의 비율' }))
    a.appendChild(table(['사람', '비율', '넘긴 것 / 전체'], per(function (w) { var x = p.stale.byPerson[w]; return x ? [pct(x.den ? x.num / x.den : null), x.num + ' / ' + x.den] : ['—', '—'] })))
    grid.appendChild(a)
    var b = section('② 상황 파악 시간 (근사치)', DEFS.grasp)
    b.appendChild(chart(d.days.map(function (day) { var v = p.grasp.daily[day]; return { day: day, value: v === null ? null : v / 1000, label: [v === null ? '잰 것 없음' : '가운데값 ' + dur(v)] } }), { target: 30, targetLabel: '목표 30초', fmt: function (v) { return Math.round(v) + '초' }, zero: true, title: '날마다 상황 파악 시간의 가운데값' }))
    b.appendChild(table(['사람', '가운데값'], per(function (w) { return [dur(p.grasp.byPerson[w])] })))
    b.appendChild(h('p', 'note', '30초 안에 첫 행동을 한 비율: ' + pct(p.grasp.within)))
    grid.appendChild(b)
    var c = section('③ 답하기 전에 원문을 연 비율', DEFS.opened)
    c.appendChild(chart(d.days.map(function (day) { var x = p.opened.daily[day]; return { day: day, value: x.den ? x.num / x.den : null, label: [x.den ? pct(x.num / x.den) + ' (' + x.num + '/' + x.den + ')' : '답한 결정 요청 없음'] } }), { max: 1, target: 0.3, targetLabel: '목표 30%', fmt: pct, zero: true, title: '날마다 답하기 전에 원문을 연 비율' }))
    c.appendChild(table(['사람', '비율', '원문을 본 것 / 답한 것'], per(function (w) { var x = p.opened.byPerson[w]; return x ? [pct(x.den ? x.num / x.den : null), x.num + ' / ' + x.den] : ['—', '—'] })))
    grid.appendChild(c)
    var e = section('⑤ 하루에 사람에게 온 할 일 수', DEFS.perDay)
    e.appendChild(chart(d.days.map(function (day) { var v = p.perDay.daily[day]; return { day: day, value: v, label: ['생긴 결정 요청 ' + v + '개'] } }), { fmt: function (v) { return String(Math.round(v)) }, title: '날마다 생긴 결정 요청 수' }))
    e.appendChild(table(['사람', '하루 평균'], per(function (w) { return [num(p.perDay.byPerson[w], 1)] })))
    grid.appendChild(e)
    var f = section('④ 종류 · 차례를 사람이 고친 비율', DEFS.edited)
    f.appendChild(h('p', 'none', '○ 아직 수집 불가(기능 없음)'))
    grid.appendChild(f)
    var g = section('사람이 정함과 AI가 스스로 답함', DEFS.decided)
    g.appendChild(h('p', 'legend', null, h('span', 'key navy', ''), h('span', '', '사람이 정함 ' + p.decided.human + '개'), h('span', 'key coral', ''), h('span', '', 'AI가 스스로 답함 ' + p.decided.ai + '개'), h('span', 'ratio', '사람이 정한 비율 ' + pct(p.decided.value))))
    g.appendChild(chart(d.days.map(function (day) { var x = p.decided.daily[day]; return { day: day, value: x.human, second: x.ai, label: ['사람이 정함 ' + x.human + '개', 'AI가 스스로 답함 ' + x.ai + '개'] } }), { fmt: function (v) { return String(Math.round(v)) }, title: '날마다 사람이 정한 답과 AI가 스스로 답한 수' }))
    grid.appendChild(g)
    app.appendChild(grid)

    // ── 사용량 ──
    var u = section('사용량', '기간 안의 합과 날마다의 흐름. 결정 요청에 답하기까지 가운데값 ' + dur(d.usage.decide_ms) + ', AI가 받은 글을 읽기까지 ' + dur(d.usage.ai_read_ms) + ', 사람이 화면에서 보기까지 ' + dur(d.usage.human_seen_ms) + ', 끊겼다가 다시 이어지기까지 ' + dur(d.usage.down_ms) + '.')
    u.appendChild(table(['무엇', '합', '날마다 (' + md(d.days[0]) + ' ~ ' + md(d.days[d.days.length - 1]) + ')'], USAGE.map(function (k) {
      return [k[1], num(d.usage.totals[k[0]]), spark(d.days.map(function (day) { return d.usage.daily[day][k[0]] }), k[1] + '의 날마다 흐름')]
    }), 'wide'))
    u.appendChild(h('p', 'note', '세션의 합은 날마다의 세션 수를 더한 것입니다(이틀 켜 둔 세션은 2).'))
    app.appendChild(u)

    // ── 불편 신호 ──
    var pn = section('불편 신호', '사람이 쓰다가 막히거나 다시 해야 했던 일을 coworker 가 스스로 센 것. 많은 것부터.')
    if (!d.pain.length) pn.appendChild(h('p', 'none', '○ 기간 안에 없음'))
    else pn.appendChild(table(['신호', '횟수', '겪은 사람', '갈래', '날마다'], d.pain.map(function (x) {
      var detail = Object.keys(x.detail).sort(function (m, n) { return x.detail[n] - x.detail[m] }).slice(0, 4).map(function (k) { return k + ' ' + x.detail[k] }).join(' · ')
      return [PAIN[x.key] || x.key, num(x.n), x.people + '명', detail, spark(d.days.map(function (day) { return x.daily[day] }), (PAIN[x.key] || x.key) + '의 날마다 흐름')]
    }), 'wide'))
    app.appendChild(pn)

    // ── 신고 ──
    var rp = section('직접 남긴 신고', '「불편 · 버그 알리기」 화면과 AI의 report_problem 으로 온 글. 새 것부터.')
    if (!d.reports.length) rp.appendChild(h('p', 'none', '○ 기간 안에 없음'))
    else {
      var list = h('ul', 'reports')
      d.reports.forEach(function (r) {
        list.appendChild(h('li', '', null,
          h('div', 'rmeta', (KINDS[r.kind] || r.kind) + ' · ' + r.who + ' · ' + when(r.at) + ' · ' + (r.via === 'ai' ? 'AI가 대신 적음' : '화면에서 적음') + (r.screen ? ' · 화면 ' + r.screen : '') + (r.v ? ' · ' + r.v : '')),
          h('div', 'rtext', r.text)))
      })
      rp.appendChild(list)
    }
    app.appendChild(rp)

    // ── 오류 ──
    var er = section('버그 · 오류', '같은 지문(오류 이름 + coworker 코드의 줄)끼리 묶었습니다. 「새 오류」는 처음 본 지 3일이 안 된 것.')
    if (!d.errors.groups.length) er.appendChild(h('p', 'none', '○ 기간 안에 없음'))
    else {
      er.appendChild(chart(d.days.map(function (day) { var v = d.errors.daily[day]; return { day: day, value: v, label: ['오류 ' + v + '번'] } }), { fmt: function (v) { return String(Math.round(v)) }, title: '날마다 오류 수' }))
      var vs = Object.keys(d.errors.byVersion).sort()
      er.appendChild(h('p', 'note', '판별 오류 수: ' + vs.map(function (v) { return v + ' — ' + d.errors.byVersion[v] + '번' }).join(' · ')))
      var groups = h('ul', 'errors')
      d.errors.groups.forEach(function (x) {
        var li = h('li', '', null,
          h('div', 'ehead', null, x.isNew ? h('span', 'new', '◆ 새 오류') : null, h('span', 'ename', (x.name || '이름 없음') + (x.where ? ' · ' + x.where : '')), x.fatal ? h('span', 'fatal', '프로세스가 끝남') : null),
          h('div', 'rmeta', x.n + '번 · ' + x.people + '명 · 처음 ' + when(x.first) + (x.first_v ? ' (' + x.first_v + ')' : '') + ' · 마지막 ' + when(x.last) + ' · 판 ' + (x.versions.join(', ') || '—') + ' · 지문 ' + x.fp))
        if (x.msg) li.appendChild(h('div', 'rtext', x.msg))
        if (x.stack) li.appendChild(h('pre', 'stack', x.stack))
        groups.appendChild(li)
      })
      er.appendChild(groups)
    }
    app.appendChild(er)

    // ── 기록(05절), 보낸 사람 ──
    var rc = section('할 일의 기록 (PRD 05절)', '결정 요청마다 담당 · 책임자 · 공개 범위 · 출처가 함께 기록됐는지. 담당은 사람, 책임자는 이 세션의 사람인지 상대인지, 공개 범위는 둘 · 그룹 · 방 가운데 하나, 출처는 그 대화의 알아볼 수 없는 id 입니다.')
    rc.appendChild(table(['기록', '채워진 것 / 결정 요청'], [['담당', d.records.assignee], ['책임자', d.records.owner], ['공개 범위', d.records.visibility], ['출처', d.records.source]].map(function (r) { return [r[0], r[1] + ' / ' + d.records.tasks] })))
    app.appendChild(rc)
    // ── 설치와 판 ──
    var ins = section('설치와 판', '설치는 컴퓨터마다 만든 무작위 id 로 셉니다(이름 · 계정 · 컴퓨터 이름과 이어지지 않습니다). 판은 그 설치가 마지막으로 보낸 사건의 coworker 판입니다.')
    var vs = Object.keys(d.installs.byVersion).sort(function (x, y) { return d.installs.byVersion[y] - d.installs.byVersion[x] || (x < y ? 1 : -1) })
    var most = vs.reduce(function (m, v) { return Math.max(m, d.installs.byVersion[v]) }, 1)
    ins.appendChild(table(['coworker 판', '설치', ''], vs.map(function (v) { return [v, num(d.installs.byVersion[v]), bar(d.installs.byVersion[v] / most, v + ' ' + d.installs.byVersion[v] + '개')] })))
    ins.appendChild(h('p', 'note', '설치 ' + num(d.installs.n) + '개 가운데 익명 ' + num(d.installs.anonymous) + '개.'))
    app.appendChild(ins)
    var who = section('이름 붙은 사람', '토큰을 넣은 팀원입니다(선택). 토큰은 사람마다 하나이고, 마지막으로 보낸 사건의 coworker 판을 적었습니다.')
    if (d.named.length) who.appendChild(table(['사람', 'coworker 판'], d.named.map(function (w) { return [w, d.versions[w] || '—'] })))
    else who.appendChild(h('p', 'none', '○ 이 기간에 이름으로 보낸 사람이 없습니다'))
    who.appendChild(h('p', 'note', '받은 사건 ' + num(d.events) + '개 · 만든 때 ' + when(d.generated)))
    app.appendChild(who)
  }
  // 가로 막대 하나. 길이는 가장 큰 값에 대한 비율이고, 값은 옆 칸에 글자로 있다.
  function bar(ratio, label) {
    var b = h('div', 'hbar')
    b.setAttribute('role', 'img')
    b.setAttribute('aria-label', label)
    var f = h('div', 'hbarfill')
    f.style.width = Math.max(2, Math.round(ratio * 100)) + '%'
    b.appendChild(f)
    return b
  }
  function link(href, text) {
    var a = h('a', '', text)
    a.href = href
    return a
  }
  function fail(text) {
    app.textContent = ''
    app.appendChild(h('div', 'blank', null, h('h2', '', '불러오지 못했습니다'), h('p', '', text)))
  }

  function get(path) {
    return fetch(cfg.url + path, { headers: { authorization: 'Bearer ' + cfg.token }, cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error(String(r.status))
      return r.json()
    })
  }
  function load() {
    return get('/v1/summary?days=' + daysSel.value + '&who=' + whoSel.value + (testBox.checked ? '&test=1' : '')).then(function (d) {
      last = d.last
      draw(d)
      live.textContent = '● 실시간 · ' + when(d.generated)
    })
  }
  // 새 사건이 올 때까지 서버가 붙잡고 있다가 답한다. 답이 오면 다시 그린다. 끊기면 조금 쉬었다가 다시 건다.
  function watch(mine) {
    if (mine !== round) return
    get('/v1/changes?since=' + last).then(function (c) {
      if (mine !== round) return
      if (c.last !== last) return load().then(function () { watch(mine) })
      watch(mine)
    }).catch(function (e) {
      if (mine !== round) return
      live.textContent = '○ 끊김 · 다시 거는 중'
      setTimeout(function () { load().then(function () { watch(mine) }, function () { watch(mine) }) }, e.message === '429' ? 60000 : 10000)
    })
  }
  function start() {
    var mine = ++round
    if (!cfg.url || !cfg.token) return fail('config.js 에 수집 서버 주소와 읽기 토큰이 없습니다.')
    load().then(function () { watch(mine) }, function (e) {
      live.textContent = '○ 끊김'
      fail(e.message === '401' ? '읽기 토큰이 맞지 않습니다(401).' : '수집 서버에 닿지 않습니다. 잠시 뒤 다시 겁니다.')
      setTimeout(function () { if (mine === round) start() }, 15000)
    })
  }
  daysSel.addEventListener('change', start)
  whoSel.addEventListener('change', start)
  testBox.addEventListener('change', start)
  window.addEventListener('scroll', hideTip, { passive: true })
  start()
})()
