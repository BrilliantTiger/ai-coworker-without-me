import { MAX_REPORT } from './metrics-schema'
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
</script>
`

// 수집이 켜진 세션의 화면. </body> 바로 앞에 넣는다.
export const PAGE_WITH_REPORT = PAGE.replace('</body>', () => `${EXTRA}</body>`)
