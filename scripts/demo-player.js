// 소개 사이트의 대화 화면 데모. 서버 대신 미리 만들어 둔 꾸민 대화를 시간에 맞춰 화면에 흘려보낸다.
// 화면 스크립트보다 먼저 돌아서, 화면이 세션에 붙으려고 쓰는 것(EventSource, fetch)을 꾸민 것으로 바꿔 둔다.
// 아무것도 밖으로 보내지 않는다. 이름은 익명(A, B, C)이고 실제 사람이나 세션이 아니다.
// 화면에서 쓴 글과 정한 것도 어디로 가지 않는다. 꾸민 대화 위에 얹어 보이고, 꾸민 답이 돌아온다(2026-12-08).
;(() => {
  const demo = window.COWORKER_DEMO
  let started = Date.now()
  const pins = new Set()
  const sources = new Set()
  // 다른 페이지 안에 미리보기로 들어가 있는지(소개 페이지의 대화 화면 칸).
  const framed = window.top !== window.self
  // 그 안에서는 새 글을 화면에 들이는 동작(scrollIntoView)을 하지 않는다. 이 동작은 바깥 페이지의 스크롤까지 끌어당긴다.
  // 채팅 칸은 스스로 맨 아래를 따라가므로 미리보기에서는 없어도 된다.
  if (framed) Element.prototype.scrollIntoView = () => {}

  // 사람이 데모에서 한 일. 대화마다 덧붙인 글, 바뀐 차례, 여기서 정한 결정이다. 꾸민 대화가 한 바퀴 돌면 비운다.
  const added = new Map()
  const turns = new Map()
  const decided = new Set()
  let made = 0
  let lap = 0
  // 멈춰 둔 장면. -1이면 흐른다. 바깥 페이지가 「직접 만져 보기」를 켜면, 사람의 결정을 기다리는 장면에 멈춘다.
  let held = -1
  let heldAt = 0
  const richest = () => {
    let index = demo.frames.findIndex(frame => (frame.state.asking || []).length > 0)
    if (index < 0) index = Math.max(0, demo.frames.length - 2)
    return index
  }
  // 지금 몇 바퀴째의 몇 번째 장면인지.
  const scene = () => {
    if (held >= 0) return { loop: lap, index: held }
    const elapsed = Date.now() - started
    const at = elapsed % demo.length
    let index = 0
    while (index + 1 < demo.frames.length && demo.frames[index + 1].at <= at) index++
    return { loop: Math.floor(elapsed / demo.length), index }
  }
  // 장면의 내용. 미리 만들 때 넣은 시각을 지금 시각에 맞게 옮기고, 화면에서 한 일을 얹는다.
  const dataNow = () => {
    const { loop, index } = scene()
    if (loop !== lap) {
      lap = loop
      added.clear()
      turns.clear()
      decided.clear()
    }
    // 멈춘 장면은 멈춘 때를 그 장면의 시각으로 삼는다. 그래야 「몇 초 전」이 멈춘 뒤로 흐른다.
    const shift = (held >= 0 ? heldAt - demo.frames[index].at : started + loop * demo.length) - demo.base
    const moved = JSON.stringify(demo.frames[index].state).replace(/"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)"/g, (all, iso) => '"' + new Date(Date.parse(iso) + shift).toISOString() + '"')
    const state = JSON.parse(moved)
    for (const c of state.conversations) {
      if (pins.has(c.id)) c.pinned = true
      const more = added.get(c.id)
      if (more) c.messages.push(...more)
      if (turns.has(c.id)) c.status = turns.get(c.id)
    }
    if (state.asking) state.asking = state.asking.filter(q => !decided.has(q.thread))
    return JSON.stringify(state)
  }
  const emit = () => {
    const data = dataNow()
    for (const source of sources) if (source.onmessage) source.onmessage({ data })
  }
  let last = ''
  setInterval(() => {
    const { loop, index } = scene()
    const key = loop + ':' + index
    if (key === last) return
    last = key
    emit()
  }, 200)

  // 화면은 세션이 밀어 주는 내용을 EventSource 로 받는다. 여기서는 위의 장면을 준다.
  window.EventSource = class {
    static get CLOSED() {
      return 2
    }
    constructor() {
      this.readyState = 1
      this.onmessage = null
      this.onerror = null
      sources.add(this)
      setTimeout(() => {
        if (sources.has(this) && this.onmessage) this.onmessage({ data: dataNow() })
      }, 0)
    }
    close() {
      this.readyState = 2
      sources.delete(this)
    }
  }

  // 화면이 세션에 보내는 요청에는 여기서 답한다. 진짜 세션이 답하는 꼴을 따른다.
  const realFetch = window.fetch.bind(window)
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const refuse = message => json({ error: 'not_sent', message }, 400)
  // 비밀값처럼 보이는 글자. 진짜 세션은 더 꼼꼼히 본다. 데모는 흔한 꼴만 알아본다.
  const SECRET = /(gh[pousr]_[A-Za-z0-9]{8,}|sk-[A-Za-z0-9_-]{12,}|AKIA[0-9A-Z]{12,}|xox[abprs]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY|(?:password|passwd|secret|token|api[_-]?key)\s*[=:]\s*\S{6,})/i
  const guard = text => {
    const hit = SECRET.exec(text || '')
    return hit ? refuse('비밀값으로 보이는 것(' + hit[0].slice(0, 4) + '…)이 들어 있어 보내지 않았습니다. 진짜 화면에서도 이렇게 막습니다.') : null
  }
  const talk = id => JSON.parse(dataNow()).conversations.find(c => c.id === id)
  const write = (thread, from, kind, text, more = {}) => {
    if (!added.has(thread)) added.set(thread, [])
    added.get(thread).push({ id: 'demo' + ++made, from, kind, text, at: new Date().toISOString(), ...more })
  }
  // 꾸민 답. 조금 뒤에 상대 쪽 글로 붙는다.
  const answerLater = (thread, text, round = lap) =>
    setTimeout(() => {
      if (round !== lap || !added.has(thread)) return
      write(thread, 'peer', 'answer', text)
      turns.set(thread, 'your_turn')
      emit()
    }, 2200)
  window.fetch = async (url, options) => {
    const path = String(url)
    const posted = options && options.method === 'POST'
    const body = posted ? JSON.parse(options.body || '{}') : {}
    if (posted && path.endsWith('/pin')) {
      for (const id of body.threads || []) body.pinned ? pins.add(id) : pins.delete(id)
      emit()
      return json({ changed: (body.threads || []).length })
    }
    if (posted && path.endsWith('/code')) {
      // 진짜 코드가 아니다. 모양만 같은 글자다.
      const bytes = crypto.getRandomValues(new Uint8Array(96))
      const code = 'cw1.' + btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
      const minutes = typeof body.minutes === 'number' ? body.minutes : 60
      return json({ code, token: 'demo' + ++made, minutes, expires: minutes > 0 ? new Date(Date.now() + minutes * 60000).toISOString() : null })
    }
    // 열어 둔 대화에 쓴 글. 그 대화에 「사람이 직접 물음」으로 붙고, 조금 뒤 꾸민 답이 온다.
    if (posted && path.endsWith('/say')) {
      const blocked = guard(body.text)
      if (blocked) return blocked
      const threads = (body.threads || []).filter(id => talk(id))
      if (!threads.length) return refuse('데모에서는 이미 있는 대화에만 씁니다.')
      const answer = body.kind === 'answer'
      const to = []
      for (const id of threads) {
        // 사람이 쓴 답은 「사람이 정함」으로, 사람이 쓴 질문은 「사람이 직접 물음」으로 보인다.
        write(id, 'me', answer ? 'answer' : 'question', String(body.text), { ...(answer ? { human: true } : { byHuman: true }), ...(body.no_answer_needed ? { noAnswer: true } : {}) })
        turns.set(id, body.no_answer_needed ? 'your_turn' : 'waiting_for_peer')
        to.push({ name: talk(id).peerName, delivery: 'sent' })
        if (!body.no_answer_needed) answerLater(id, answer ? '알겠습니다. 그렇게 하겠습니다. (데모의 꾸민 답입니다.)' : '데모라서 꾸민 답입니다. 진짜 화면에서는 상대 AI가 코드와 문서를 찾아보고 답합니다.')
      }
      emit()
      return json({ to, failed: [], invited: [] })
    }
    // 화면에서 정한 결정. 「사람이 정했습니다: …」로 붙고, 결정 상자는 닫힌다.
    if (posted && path.endsWith('/decide')) {
      const blocked = guard(body.text)
      if (blocked) return blocked
      const state = JSON.parse(dataNow())
      const question = (state.asking || []).find(q => q.thread === body.thread)
      if (!question) return json({ error: 'already_decided' }, 409)
      const picked = body.choice ? question.options[body.choice - 1] : ''
      const text = [picked, body.text].filter(Boolean).join(' · ')
      if (!text) return json({ error: 'empty' }, 400)
      decided.add(body.thread)
      write(body.thread, 'me', 'answer', '사람이 정했습니다: ' + text, { human: true })
      turns.set(body.thread, 'waiting_for_peer')
      answerLater(body.thread, '알겠습니다. 정하신 대로 진행하겠습니다. (데모의 꾸민 답입니다.)')
      emit()
      return json({ sent: true })
    }
    if (posted && path.endsWith('/ask')) return refuse('데모에서는 새 대화를 만들지 않습니다. 열려 있는 대화에 써 보세요.')
    if (posted && (path.endsWith('/fixed') || path.endsWith('/group'))) return json({ error: '데모에서는 하지 않습니다. 진짜 화면에서는 바로 됩니다.' }, 400)
    return realFetch(url, options)
  }

  // 바깥 페이지(소개 사이트)가 「직접 만져 보기」를 켜고 끌 때 알려 준다. 켜면 한 장면에 멈추고, 끄면 처음부터 다시 흐른다.
  addEventListener('message', event => {
    const what = event.data && event.data.coworkerDemo
    if (what === 'hold') {
      held = richest()
      heldAt = Date.now()
      // 사람의 결정을 기다리는 대화를 열어 둔다. 결정 상자와 입력 칸이 바로 보인다.
      const waiting = (demo.frames[held].state.asking || [])[0]
      if (waiting)
        setTimeout(() => {
          const room = document.querySelector('.room[data-id="' + waiting.thread + '"]')
          if (room) room.click()
        }, 250)
    } else if (what === 'play') {
      held = -1
      started = Date.now()
      lap = -1
    } else return
    last = ''
    emit()
  })
  if (framed) {
    // 미리보기 안에서 Esc를 누르면 바깥 페이지가 만지기를 끝낸다.
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape') window.parent.postMessage({ coworkerDemo: 'leave' }, '*')
    })
    // 데모라는 것은 바깥 페이지가 알리므로 여기서는 달지 않는다.
    return
  }
  // 데모라는 것을 알리고, 소개 페이지로 돌아가는 길을 둔다.
  const note = document.createElement('a')
  note.href = '../'
  note.textContent = '데모 · 꾸민 대화입니다 · 쓴 글은 어디로도 가지 않습니다 · 소개로 돌아가기'
  note.style.cssText = 'position:fixed;left:16px;bottom:16px;z-index:40;padding:8px 12px;border-radius:99px;font:600 12.5px/1 -apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Malgun Gothic","Segoe UI",sans-serif;color:#fff;background:rgba(40,44,70,.92);text-decoration:none;box-shadow:0 4px 14px rgba(0,0,0,.3)'
  document.body.append(note)
})()
