import { MAX_REPORT, SURVEY } from './metrics-schema'
import { PAGE } from './page'

// 기능별 사용 횟수를 모으는 시간.
export const USE_WAIT_MS = 10_000

// 수집이 켜진 세션의 대화 보기 화면에만 더하는 것: 「불편 · 버그 알리기」 단추와 창, 화면 스크립트 오류 알림, 그리고 기능별 사용 횟수 알림.
// 사용 횟수는 기능 이름(page.ts 가 요소에 단 data-use 이름표, 정해진 이름뿐)과 누른 횟수만 알린다. 무엇을 눌렀는지의 글 · 이름 · 대화는 알리지 않는다.
// 모아 두었다가 묶어서 알린다. 알리기는 기다리지 않고, 실패해도 아무것도 띄우지 않고, 다시 보내지 않는다.
// 수집이 꺼진 세션은 PAGE 를 그대로 내려 준다(viewer.ts). 그 화면은 전과 한 글자도 다르지 않다.
// 신고 글은 세션(이 PC)으로만 가고, 세션이 검사한 뒤 coworker 팀 수집 서버로 보낸다. 화면은 밖으로 아무것도 보내지 않는다(CSP connect-src 'self').
// 스크립트 오류는 오류 이름과 줄 번호만 알린다. 오류 메시지는 보내지 않는다.
// page.ts 와 같이 이 글의 스크립트에는 백틱과 역슬래시를 쓰지 않는다.
const EXTRA = `<style>
#rpopen { position: fixed; left: 16px; bottom: 16px; z-index: 29; box-shadow: var(--shadow); }
#rpbox textarea { display: block; width: 100%; min-height: 120px; resize: vertical; padding: 10px 12px; margin-bottom: 6px; border-radius: 10px; border: 1px solid var(--line); background: var(--soft); color: var(--text); font: inherit; }
#rpbox .rpkinds { display: flex; gap: 6px; margin-bottom: 10px; }
#rpbox .rpkinds button[aria-pressed=true] { border-color: var(--accent); color: var(--accent); font-weight: 600; }
#rpbox .rpcount { font-size: 12px; color: var(--muted); text-align: right; margin: 0 0 8px; font-variant-numeric: tabular-nums; }
#rpbox .rpgoes { padding: 9px 12px; border-radius: 10px; background: var(--note); color: var(--note-b); font-size: 13px; }
#rpinfo.bad { color: var(--warn); }
@media (max-width: 640px) { #rpopen { left: 12px; bottom: 12px; } }
.svcard { flex: none; padding: 10px 12px; border-radius: 12px; border: 1px solid var(--line); background: var(--card); font-size: 12.5px; }
main > .svcard { margin: 18px 0 56px; max-width: 520px; }
.side > .svcard { margin-bottom: 40px; }
.svcard .svq { margin: 0 0 2px; font-weight: 600; }
.svcard .svsub { margin: 0 0 8px; color: var(--muted); font-size: 12px; }
.svcard .svopts { display: flex; flex-wrap: wrap; gap: 5px; }
.svcard .svopts .chip { padding: 6px 9px; font-size: 12px; }
.svcard .svfoot { display: flex; justify-content: flex-end; margin-top: 6px; }
.svcard .svx { border: 0; background: none; color: var(--muted); font: inherit; font-size: 12px; padding: 2px 4px; cursor: pointer; text-decoration: underline; }
</style>
<button class="chip" id="rpopen" type="button" data-use="report">불편 · 버그 알리기</button>
<dialog id="rpbox" aria-labelledby="rptitle">
  <h2 id="rptitle">coworker 의 불편 · 버그 알리기</h2>
  <p>coworker 를 쓰다 불편했던 것, 고장 난 것, 바라는 것을 적어 주세요. 대화 내용, 파일 이름, 경로, 사람 이름은 적지 않아도 됩니다.</p>
  <div class="rpkinds" role="group" aria-label="종류">
    <button class="chip" type="button" data-kind="discomfort" aria-pressed="true">불편</button>
    <button class="chip" type="button" data-kind="bug" aria-pressed="false">버그</button>
    <button class="chip" type="button" data-kind="idea" aria-pressed="false">제안</button>
  </div>
  <textarea id="rptext" maxlength="${MAX_REPORT}" aria-label="무슨 일이 있었나요"></textarea>
  <p class="rpcount" id="rpcount"></p>
  <p class="rpgoes">이 글은 coworker 팀 수집 서버로 갑니다. 「팀에 보내기」를 눌러야 갑니다. 지금 보던 화면의 종류와 coworker 판 번호가 함께 갑니다. 비밀값이나 이 컴퓨터에 관한 것(컴퓨터 이름, 계정 이름, 경로, 주소)이 들어 있으면 보내지 않습니다.</p>
  <p id="rpinfo" role="status"></p>
  <div class="row">
    <button class="chip main" id="rpsend" type="button">팀에 보내기</button>
    <button class="chip" id="rpclose" type="button">닫기</button>
  </div>
</dialog>
<script>
(function () {
  var box = document.getElementById('rpbox'), text = document.getElementById('rptext'), info = document.getElementById('rpinfo'), count = document.getElementById('rpcount'), send = document.getElementById('rpsend')
  var kind = 'discomfort'
  var WHY = { secret: '비밀값으로 보이는 것이 들어 있어 보내지 않았습니다. 그 부분을 빼고 다시 보내 주세요.', computer: '이 컴퓨터에 관한 것(컴퓨터 이름, 계정 이름, 경로, 주소)이 들어 있어 보내지 않았습니다. 그 부분을 빼고 다시 보내 주세요.', empty: '무슨 일이 있었는지 적어 주세요.', too_long: '글이 너무 깁니다.', off: '이 세션은 수집이 꺼져 있어 보낼 수 없습니다.' }
  function say(t, bad) { info.textContent = t; info.className = bad ? 'bad' : '' }
  function screenNow() {
    try {
      if (document.querySelector('dialog[open]:not(#rpbox)')) return 'dialog'
      if (document.querySelector('.decide')) return 'decision'
      return typeof active === 'string' && active ? 'conversation' : 'list'
    } catch (e) { return 'viewer' }
  }
  var where = 'viewer'
  function sync() { count.textContent = text.value.length + ' / ${MAX_REPORT}' }
  document.getElementById('rpopen').addEventListener('click', function () { where = screenNow(); say('', false); sync(); box.showModal(); text.focus() })
  document.getElementById('rpclose').addEventListener('click', function () { box.close() })
  box.addEventListener('click', function (e) { if (e.target === box) box.close() })
  text.addEventListener('input', sync)
  function press(k) {
    kind = k
    box.querySelectorAll('[data-kind]').forEach(function (o) { o.setAttribute('aria-pressed', String(o.getAttribute('data-kind') === k)) })
  }
  box.querySelectorAll('[data-kind]').forEach(function (b) {
    b.addEventListener('click', function () { press(b.getAttribute('data-kind')) })
  })
  send.addEventListener('click', function () {
    var body = text.value.trim()
    if (!body) return say(WHY.empty, true)
    send.disabled = true
    say('보내는 중…', false)
    fetch(location.pathname + '/report', { method: 'POST', headers: { 'x-coworker-viewer': '1', 'content-type': 'application/json' }, body: JSON.stringify({ kind: kind, text: body, screen: where }) })
      .then(function (res) { return res.json().catch(function () { return {} }).then(function (j) { return { ok: res.ok, j: j } }) })
      .then(function (r) {
        send.disabled = false
        if (!r.ok) return say(WHY[r.j.error] || '보내지 못했습니다. 잠시 뒤 다시 해 보세요.', true)
        text.value = ''
        sync()
        say('보냈습니다. coworker 팀이 봅니다. 고맙습니다.', false)
      })
      .catch(function () { send.disabled = false; say('세션에 닿지 않습니다. 세션이 켜져 있는지 확인하세요.', true) })
  })
  var told = 0
  function oops(name, line) {
    if (told++ >= 5) return
    try {
      fetch(location.pathname + '/oops', { method: 'POST', headers: { 'x-coworker-viewer': '1', 'content-type': 'application/json' }, body: JSON.stringify({ name: String(name || 'Error').slice(0, 40), line: Number(line) || 0 }) }).catch(function () {})
    } catch (e) {}
  }
  addEventListener('error', function (e) { oops(e.error && e.error.name, e.lineno) })
  addEventListener('unhandledrejection', function (e) { oops(e.reason && e.reason.name ? e.reason.name : 'Rejection', 0) })
  // 기능별 사용 횟수. 처음 쓴 때부터 ${USE_WAIT_MS / 1000}초 동안 모아 요청 하나로 알린다. 화면을 떠날 때는 남은 것을 바로 알린다.
  var counts = {}, waiting = 0
  function tell() {
    if (waiting) clearTimeout(waiting)
    waiting = 0
    var body = counts
    counts = {}
    if (!Object.keys(body).length) return
    try {
      fetch(location.pathname + '/use', { method: 'POST', keepalive: true, headers: { 'x-coworker-viewer': '1', 'content-type': 'application/json' }, body: JSON.stringify({ counts: body }) }).catch(function () {})
    } catch (e) {}
  }
  window.coworkerUsed = function (feature) {
    if (typeof feature !== 'string' || !feature) return
    counts[feature] = (counts[feature] || 0) + 1
    if (!waiting) waiting = setTimeout(tell, ${USE_WAIT_MS})
  }
  // 마우스 · 터치 · 키보드(단추에서 Enter · Space)로 누르면 모두 click 이 온다. 화면 코드가 스스로 누른 것(isTrusted 가 아님)은 세지 않는다.
  // 가장 안쪽 이름표 하나만 센다. 이름표(label) 안의 글을 누르면 브라우저가 그 안의 칸을 한 번 더 누르므로, 칸에 온 것만 센다.
  document.addEventListener('click', function (e) {
    try {
      var t = e.target
      if (!e.isTrusted || !t || !t.closest) return
      var lab = t.closest('label')
      if (lab && t.tagName !== 'INPUT' && lab.querySelector('input')) return
      var node = t.closest('[data-use]')
      if (node) window.coworkerUsed(node.getAttribute('data-use'))
    } catch (err) {}
  }, true)
  addEventListener('pagehide', tell)
})()
// 그 밖에 세는 것(2026-12-29). 횟수 · 구간 · 걸린 시간만 세션에 알린다(/note). 무엇을 · 어느 대화에서 했는지, 찾은 말, 창의 픽셀 너비는 알리지 않는다.
;(function () {
  var notes = {}, extra = {}, wait = 0
  function flush() {
    if (wait) clearTimeout(wait)
    wait = 0
    var body = {}
    if (Object.keys(notes).length) body.counts = notes
    if (extra.state) body.state = extra.state
    if (extra.first) body.first = extra.first
    var fg = takeFg()
    if (fg > 0) body.fg = fg
    notes = {}
    extra = {}
    if (!Object.keys(body).length) return
    try {
      fetch(location.pathname + '/note', { method: 'POST', keepalive: true, headers: { 'x-coworker-viewer': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(function () {})
    } catch (e) {}
  }
  function arm(ms) { if (!wait) wait = setTimeout(flush, ms || ${USE_WAIT_MS}) }
  function bump(key) { notes[key] = (notes[key] || 0) + 1; arm() }
  // 화면이 앞에 있던 시간. 탭이 가려져 있지 않은 동안만 잰다. 잠든 PC 가 깨어났을 때 한꺼번에 더해지지 않게 한 번에 90초까지만 더한다.
  var visibleAt = document.hidden ? 0 : Date.now(), fgMs = 0
  function takeFg() {
    var now = Date.now()
    if (visibleAt) { fgMs += Math.min(now - visibleAt, 90000); visibleAt = now }
    var s = Math.floor(fgMs / 1000)
    fgMs -= s * 1000
    return s
  }
  setInterval(function () { if (!document.hidden) flush() }, 60000)
  // 화면을 연 때의 모습: 창 너비 구간과 두 설정. 한 번만 알린다.
  setTimeout(function () {
    try {
      var w = innerWidth
      extra.state = { width: w <= 860 ? 'narrow' : w <= 1280 ? 'medium' : 'wide', follow: typeof follow === 'boolean' ? follow : undefined, motion: typeof moving === 'function' ? !!moving() : undefined }
      arm(3000)
    } catch (e) {}
  }, 1500)
  // 사람의 입력: 누름 · 휠 · 글자침. 화면 코드가 스스로 굴린 것은 세지 않으려고 scroll 이 아니라 휠을 본다.
  var shownAt = document.hidden ? 0 : Date.now(), lastInput = 0, firstTold = false, pending = []
  var isMac = /Mac|iPhone|iPad/.test(navigator.platform || '')
  function input(kind) {
    return function (e) {
      if (!e.isTrusted) return
      var now = Date.now()
      if (!firstTold && shownAt) { firstTold = true; extra.first = { ms: now - shownAt, input: kind }; arm() }
      lastInput = now
      // 「사람이 봄」을 알린 때에 입력이 없었던 것들: 그 뒤 첫 입력까지 걸린 구간.
      while (pending.length) {
        var d = now - pending.shift()
        bump(d < 1000 ? 'seen_then_1s' : d < 10000 ? 'seen_then_10s' : d < 60000 ? 'seen_then_1m' : d < 600000 ? 'seen_then_10m' : 'seen_then_more')
      }
      // 찾기: 맥은 Cmd+F, 그 밖은 Ctrl+F. 누르고 있어 되풀이되는 것과 Shift 를 함께 누른 것(다른 단축키)은 세지 않는다. 맥의 Ctrl+F 는 커서를 옮기는 키다.
      if (kind === 'key' && !e.repeat && !e.altKey && !e.shiftKey && (isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && (e.key === 'f' || e.key === 'F')) bump('find')
    }
  }
  addEventListener('pointerdown', input('click'), { capture: true, passive: true })
  addEventListener('wheel', input('wheel'), { capture: true, passive: true })
  addEventListener('keydown', input('key'), true)
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { takeFg(); visibleAt = 0; flush() }
    else { visibleAt = Date.now(); if (!shownAt) shownAt = visibleAt }
  })
  addEventListener('pagehide', flush)
  // 사람이 연 대화 가운데 내 AI 가 쓴 답이 그 뒤로 새로 있던 것. 언제 열었는지는 이 브라우저에만 적어 둔다(보내지 않는다).
  var opened = {}
  try { opened = JSON.parse(localStorage.getItem('coworker.opened') || '{}') || {} } catch (e) { opened = {} }
  function aiAnsweredAt(id) {
    try {
      var v = cards.get(id), t = 0
      if (!v || !v.threads || !lastData) return 0
      ;(lastData.conversations || []).forEach(function (c) {
        if (v.threads.indexOf(c.id) < 0) return
        c.messages.forEach(function (m) {
          if (m.from !== 'me' || m.kind !== 'answer' || m.human || m.byHuman) return
          var at = Date.parse(m.at) || 0
          if (at > t) t = at
        })
      })
      return t
    } catch (e) { return 0 }
  }
  var jumped = null
  window.coworkerNoted = function (what, id) {
    var now = Date.now()
    if (what === 'seen') {
      if (now - lastInput <= 10000) bump('seen_active')
      else { bump('seen_idle'); if (pending.length < 50) pending.push(now) }
    } else if (what === 'jump') {
      bump('follow_jump')
      jumped = { from: id, at: now }
    } else if (what === 'open' && typeof id === 'string') {
      if (jumped && jumped.from === id) {
        var d = now - jumped.at
        if (d <= 3000) bump('follow_back_3s')
        else if (d <= 10000) bump('follow_back_10s')
        else if (d <= 60000) bump('follow_back_60s')
      }
      jumped = null
      var answered = aiAnsweredAt(id)
      bump(answered && answered > (opened[id] || 0) ? 'open_ai_answered' : 'open_conv')
      opened[id] = now
      try {
        var keys = Object.keys(opened)
        if (keys.length > 300) keys.sort(function (a, b) { return opened[a] - opened[b] }).slice(0, keys.length - 300).forEach(function (k) { delete opened[k] })
        localStorage.setItem('coworker.opened', JSON.stringify(opened))
      } catch (e) {}
    }
  }
  // 「실시간」이 「끊김」으로 바뀐 횟수.
  try {
    var wasOff = document.body.classList.contains('offline')
    new MutationObserver(function () {
      var off = document.body.classList.contains('offline')
      if (off && !wasOff) bump('live_lost')
      wasOff = off
    }).observe(document.body, { attributes: true, attributeFilter: ['class'] })
  } catch (e) {}
  // 창이나 카드를 연 횟수와, 그 안에서 아무것도 하지 않고 닫은 횟수. 「한 것」은 그 안의 단추 · 칸을 누르거나 글을 치거나 복사한 것이다(닫기 단추와 바깥 누름은 빼고).
  // counted: 이번에 열린 것을 셀지(화면이 스스로 연 것은 세지 않는다). 없으면 늘 센다.
  function panel(key, root, isOpen, attr, counted) {
    if (!root) return
    var open = false, did = false, skip = false
    function check() {
      var now = isOpen()
      if (now && !open) { open = true; did = false; skip = !!counted && !counted(); if (!skip) bump(key + '_open') }
      else if (!now && open) { open = false; if (!did && !skip) bump(key + '_idle') }
    }
    function act(e) {
      if (!open || !e.isTrusted) return
      if (e.type === 'click') {
        var t = e.target
        if (t === root || !t.closest) return
        var b = t.closest('button, a, input, select, textarea, label, [role=tab]')
        if (!b || /close$/.test(b.id || '')) return
      }
      did = true
    }
    try {
      new MutationObserver(check).observe(root, { attributes: true, attributeFilter: [attr] })
      root.addEventListener('click', act, true)
      root.addEventListener('input', act, true)
      root.addEventListener('copy', act, true)
      check()
    } catch (e) {}
  }
  function dialog(key, id) { var d = document.getElementById(id); panel(key, d, function () { return d.open }, 'open') }
  dialog('key_issue', 'keybox')
  dialog('rename', 'rnbox')
  dialog('report', 'rpbox')
  var nw = document.getElementById('newwrap')
  panel('new_conv', nw, function () { return !nw.hidden }, 'hidden', function () { return nw.dataset.by !== 'auto' })
})()
// 한 물음 카드(2026-12-29 사람이 정함). 화면 안의 작은 카드다: 창이나 화면을 가리는 층이 아니고, 결정 상자 · 대화 · 글 쓰는 곳을 가리거나 밀지 않는다.
// 넓은 창에서는 왼쪽 목록 아래에, 좁은 창이나 대화가 없을 때는 화면 맨 아래에 둔다. 보기를 누르면 그 키 하나가 세션으로 가고 카드는 사라진다. 글 칸은 없다.
// 「닫기」를 누르면 이 설치에서 다시 뜨지 않는다. 답하지 않아도 그대로 쓴다. 잘못 눌렀으면 10초 동안 보이는 「다시 고르기」로 바꾼다.
;(function () {
  var SURVEY_ON = false
  if (!SURVEY_ON) return
  var CHOICES = ${JSON.stringify(SURVEY.choices)}
  function make(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e }
  function tell(what, choice) {
    try {
      fetch(location.pathname + '/survey', { method: 'POST', keepalive: true, headers: { 'x-coworker-viewer': '1', 'content-type': 'application/json' }, body: JSON.stringify({ what: what, choice: choice }) }).catch(function () {})
    } catch (e) {}
  }
  var card = make('aside', 'svcard')
  card.setAttribute('aria-label', '짧은 물음')
  var gone = 0
  function ask() {
    clearTimeout(gone)
    card.textContent = ''
    card.append(make('p', 'svq', ${JSON.stringify(SURVEY.ask)}), make('p', 'svsub', 'coworker 를 고치는 데 참고합니다. 고른 보기 하나만 coworker 팀에 익명으로 갑니다. 고르지 않아도 그대로 쓸 수 있습니다.'))
    var opts = make('div', 'svopts')
    CHOICES.forEach(function (c) {
      var b = make('button', 'chip', c.label)
      b.type = 'button'
      b.addEventListener('click', function () { tell('answered', c.key); thanks() })
      opts.append(b)
    })
    var foot = make('div', 'svfoot'), x = make('button', 'svx', '닫기')
    x.type = 'button'
    x.addEventListener('click', function () { tell('closed'); card.remove() })
    foot.append(x)
    card.append(opts, foot)
  }
  function thanks() {
    card.textContent = ''
    var again = make('button', 'svx', '다시 고르기')
    again.type = 'button'
    again.addEventListener('click', ask)
    var p = make('p', 'svsub', '고맙습니다. 잘못 눌렀으면 ')
    p.append(again)
    card.append(p)
    gone = setTimeout(function () { card.remove() }, 10000)
  }
  ask()
  var narrow = matchMedia('(max-width: 860px)'), board = document.getElementById('board'), side = board && board.querySelector('.side'), main = document.querySelector('main')
  var placed = false
  function place() {
    if (placed && !card.isConnected) return
    var to = side && !board.hidden && !narrow.matches ? side : main
    if (to && card.parentNode !== to) to.append(card)
    placed = true
  }
  place()
  try {
    narrow.addEventListener('change', place)
    if (board) new MutationObserver(place).observe(board, { attributes: true, attributeFilter: ['hidden'] })
    // 카드가 실제로 화면에 들어왔을 때 한 번 「보임」을 알린다.
    var told = false
    var seen = new IntersectionObserver(function (es) {
      if (told || document.hidden || !es.some(function (e) { return e.isIntersecting })) return
      told = true
      seen.disconnect()
      tell('shown')
    })
    seen.observe(card)
    // 가려진 탭에서 열렸으면 앞으로 왔을 때 다시 본다(다시 지켜보게 하면 지금 모습으로 한 번 더 알려 준다).
    document.addEventListener('visibilitychange', function () {
      if (told || document.hidden || !card.isConnected) return
      seen.unobserve(card)
      seen.observe(card)
    })
  } catch (e) {}
})()
</script>
`

// 수집이 켜진 세션의 화면. </body> 바로 앞에 넣는다.
export const PAGE_WITH_REPORT = PAGE.replace('</body>', () => `${EXTRA}</body>`)
// 한 물음 카드를 아직 답하지도 닫지도 않은 설치에 내려 주는 화면. 카드를 켜는 한 줄만 다르다.
export const PAGE_WITH_SURVEY = PAGE_WITH_REPORT.replace('var SURVEY_ON = false', () => 'var SURVEY_ON = true')
