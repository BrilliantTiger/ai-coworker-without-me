import { MAX_REPORT } from './metrics-schema'
import { PAGE } from './page'

// 수집이 켜진 세션의 대화 보기 화면에만 더하는 것: 「불편 · 버그 알리기」 단추와 창, 그리고 화면 스크립트 오류 알림.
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
<button class="chip" id="rpopen" type="button">불편 · 버그 알리기</button>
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
  var kind = 'discomfort', fromAi = false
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
  document.getElementById('rpopen').addEventListener('click', function () { if (!fromAi) { where = screenNow(); say('', false) } sync(); box.showModal(); text.focus() })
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
  // AI가 쓴 신고 글은 여기에 와서 기다린다. 사람이 읽고 「팀에 보내기」를 눌러야 나간다.
  var seenDraft = ''
  function loadDraft() {
    fetch(location.pathname + '/draft', { headers: { 'x-coworker-viewer': '1' } })
      .then(function (res) { return res.ok ? res.json() : {} })
      .then(function (d) {
        if (!d || typeof d.text !== 'string' || !d.text || d.text === seenDraft || box.open) return
        seenDraft = d.text
        fromAi = true
        press(d.kind === 'bug' || d.kind === 'idea' ? d.kind : 'discomfort')
        text.value = d.text
        where = 'ai_session'
        sync()
        say('AI가 쓴 글입니다. 읽어 보고, 보내려면 「팀에 보내기」를 누르세요. 고쳐도 되고, 보내지 않으려면 닫으면 됩니다.', false)
        box.showModal()
      })
      .catch(function () {})
  }
  loadDraft()
  setInterval(loadDraft, 15000)
  send.addEventListener('click', function () {
    var body = text.value.trim()
    if (!body) return say(WHY.empty, true)
    send.disabled = true
    say('보내는 중…', false)
    fetch(location.pathname + '/report', { method: 'POST', headers: { 'x-coworker-viewer': '1', 'content-type': 'application/json' }, body: JSON.stringify({ kind: kind, text: body, screen: where, ai: fromAi }) })
      .then(function (res) { return res.json().catch(function () { return {} }).then(function (j) { return { ok: res.ok, j: j } }) })
      .then(function (r) {
        send.disabled = false
        if (!r.ok) return say(WHY[r.j.error] || '보내지 못했습니다. 잠시 뒤 다시 해 보세요.', true)
        text.value = ''
        fromAi = false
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
})()
</script>
`

// 수집이 켜진 세션의 화면. </body> 바로 앞에 넣는다.
export const PAGE_WITH_REPORT = PAGE.replace('</body>', () => `${EXTRA}</body>`)
