// AI Co-worker Without Me · 소개 페이지의 움직임과 단추.
// 이 브라우저에 기억하는 것: 모션을 켰는지(cw-motion), 고른 도구(cw-tool), 언어 제안을 닫았는지(cw-lang-hint).
// 방문 통계(GA4)는 index.html의 머리에서 붙이고, 여기서는 누른 것만 이름을 붙여 알린다. 통계가 없으면 아무 일도 없다.
// 3D 무대(src/stage)는 첫 화면이 그려진 뒤에 따로 받아 온다.

const root = document.documentElement
const $ = <T extends HTMLElement = HTMLElement>(selector: string, from: ParentNode = document) => from.querySelector<T>(selector)
const $$ = <T extends HTMLElement = HTMLElement>(selector: string, from: ParentNode = document) => [...from.querySelectorAll<T>(selector)]
const store = {
  get(key: string) {
    try {
      return localStorage.getItem(key)
    } catch {
      return null
    }
  },
  set(key: string, value: string) {
    try {
      localStorage.setItem(key, value)
    } catch {}
  },
}
// 이 스크립트가 왔다는 표시. 오지 않으면 index.html이 숨겨 둔 것을 스스로 푼다.
;(window as any).cwReady = true

// ── 방문 통계에 남길 일 ──
function track(name: string, params: Record<string, unknown> = {}) {
  const gtag = (window as any).gtag
  if (typeof gtag === 'function') gtag('event', name, { lang: root.lang, ...params })
}
document.addEventListener('click', event => {
  const el = (event.target as Element).closest<HTMLElement>('[data-ev]')
  if (!el) return
  const params: Record<string, string> = {}
  for (const [key, value] of Object.entries(el.dataset)) if (key.startsWith('ev') && key !== 'ev' && value) params[key.slice(2).toLowerCase()] = value
  track(el.dataset.ev!, params)
})

// ── 모션 켬/끔 ──
// <html class="on">이면 켠 것이다. 헤더의 단추가 바꾼다. 꺼도 레이아웃은 그대로다.
const watchers = new Set<() => void>()
const motion = {
  get on() {
    return root.classList.contains('on')
  },
  set(on: boolean, keep = true) {
    root.classList.toggle('on', on)
    if (keep) store.set('cw-motion', on ? 'on' : 'off')
    label()
    for (const tell of watchers) tell()
  },
}
function label() {
  for (const button of $$('[data-motion]')) {
    const text = motion.on ? button.dataset.off! : button.dataset.on!
    button.setAttribute('aria-pressed', String(motion.on))
    button.setAttribute('aria-label', text)
    button.title = text
  }
}
label()
document.addEventListener('click', event => {
  if (!(event.target as Element).closest('[data-motion]')) return
  motion.set(!motion.on)
  track('motion_toggle', { on: motion.on })
})
// 고른 적이 없으면 운영체제의 「동작 줄이기」가 바뀔 때 따라간다
const calm = matchMedia('(prefers-reduced-motion: reduce)')
calm.addEventListener('change', () => {
  if (!store.get('cw-motion')) motion.set(!calm.matches, false)
})

// ── 헤더: 내리면 아래 금이 생긴다. 접힌 메뉴에서 구역을 고르면 닫는다 ──
const header = $('.site-header')!
const menu = $('#site-menu')!
const onScroll = () => header.classList.toggle('is-scrolled', scrollY > 8)
addEventListener('scroll', onScroll, { passive: true })
onScroll()
menu.addEventListener('click', event => {
  if ((event.target as Element).closest('a') && menu.matches(':popover-open')) (menu as any).hidePopover()
})

// ── 언어 제안: 브라우저 언어가 이 페이지와 다르면 맨 위에 한 줄만 띄운다. 옮겨 보내지는 않는다 ──
const hint = $('#lang-hint')
if (hint && !store.get('cw-lang-hint')) {
  const wants = (navigator.language || '').toLowerCase().startsWith('ko') ? 'ko' : 'en'
  if (wants !== root.lang) hint.hidden = false
  $('[data-hint-close]', hint)!.addEventListener('click', () => {
    hint.hidden = true
    store.set('cw-lang-hint', 'closed')
  })
}

// ── 아래 구역은 화면에 들어올 때 한 번 나타난다 ──
// 나란히 있는 것들은 순서대로 조금씩 늦게 나타난다(--i).
if ('IntersectionObserver' in window) {
  const reveals = $$('.reveal')
  for (const el of reveals) {
    if (el.style.getPropertyValue('--i')) continue
    const mates = [...el.parentElement!.children].filter(mate => mate.classList.contains('reveal'))
    const index = mates.indexOf(el)
    if (index > 0) el.style.setProperty('--i', String(Math.min(index, 7)))
  }
  const watch = new IntersectionObserver(
    entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        entry.target.classList.add('in')
        watch.unobserve(entry.target)
      }
    },
    { rootMargin: '0px 0px -7% 0px', threshold: 0.06 },
  )
  for (const el of reveals) watch.observe(el)
  // 어느 구역까지 봤는지(통계)
  const seen = new IntersectionObserver(
    entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        track('section_view', { section: entry.target.id })
        seen.unobserve(entry.target)
      }
    },
    { rootMargin: '-45% 0px -45% 0px' },
  )
  for (const section of $$('main > section[id]')) seen.observe(section)
} else {
  for (const el of $$('.reveal')) el.classList.add('in')
}

// ── 도구(Claude Code / Codex)와 운영체제 고르기 ──
// 첫 화면의 한 줄 설치와 설치 구역이 같은 선택을 쓴다.
const setup = $('#setup')
const quick = $('#quick')
function pickTool(tool: string, keep = true) {
  for (const box of [setup, quick]) if (box) box.dataset.tool = tool
  for (const button of $$('[data-tool-pick]')) button.setAttribute('aria-pressed', String(button.dataset.toolPick === tool))
  if (keep) store.set('cw-tool', tool)
}
function pickOs(os: string) {
  if (setup) setup.dataset.os = os
  for (const button of $$('[data-os-pick]')) button.setAttribute('aria-pressed', String(button.dataset.osPick === os))
}
pickTool(store.get('cw-tool') === 'codex' ? 'codex' : 'claude', false)
const platform = ((navigator as any).userAgentData && (navigator as any).userAgentData.platform) || navigator.platform || ''
pickOs(/win/i.test(platform) ? 'win' : 'mac')
document.addEventListener('click', event => {
  const tool = (event.target as Element).closest<HTMLElement>('[data-tool-pick]')
  if (tool) {
    pickTool(tool.dataset.toolPick!)
    track('tool_pick', { tool: tool.dataset.toolPick })
  }
  const os = (event.target as Element).closest<HTMLElement>('[data-os-pick]')
  if (os) {
    pickOs(os.dataset.osPick!)
    track('os_pick', { os: os.dataset.osPick })
  }
})

// ── 접근키의 종류(탭) ──
const keyTabs = $$('[data-key-tab]')
const keyPanels = $$('[data-key-panel]')
const keyArt = $('[data-key-art]')
function pickKey(index: number) {
  keyTabs.forEach((tab, i) => {
    tab.setAttribute('aria-selected', String(i === index))
    tab.tabIndex = i === index ? 0 : -1
  })
  keyPanels.forEach((panel, i) => panel.classList.toggle('is-active', i === index))
  if (keyArt) keyArt.dataset.keyArt = String(index)
}
keyTabs.forEach((tab, index) => {
  tab.addEventListener('click', () => {
    pickKey(index)
    track('key_tab', { key: index })
  })
  tab.addEventListener('keydown', event => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
    const next = (index + (event.key === 'ArrowRight' ? 1 : keyTabs.length - 1)) % keyTabs.length
    keyTabs[next].focus()
    pickKey(next)
    event.preventDefault()
  })
})
if (keyTabs.length) pickKey(0)

// ── 명령 복사 ──
// 단추의 data-copy가 가리키는 글을 복사하고, 결과를 단추 옆 말풍선에 적는다(읽어 주는 프로그램도 읽는다).
const copyWords = { ko: ['복사됨', '복사하지 못했습니다'], en: ['Copied', 'Could not copy'] }[root.lang === 'ko' ? 'ko' : 'en']
const timers = new WeakMap<HTMLElement, number>()
let lastMessage = ''
function report(button: HTMLElement, ok: boolean) {
  const tip = button.nextElementSibling as HTMLElement
  clearTimeout(timers.get(button))
  button.removeAttribute('data-copied')
  button.removeAttribute('data-failed')
  let message = ok ? copyWords[0] : copyWords[1]
  // 같은 말이 이어지면 읽어 주지 않는 프로그램이 있어, 보이지 않는 빈칸을 붙여 다른 말로 만든다
  if (message === lastMessage) message += String.fromCharCode(160)
  lastMessage = message
  tip.textContent = ''
  void button.offsetWidth
  button.setAttribute(ok ? 'data-copied' : 'data-failed', '')
  requestAnimationFrame(() => (tip.textContent = message))
  timers.set(
    button,
    window.setTimeout(() => {
      button.removeAttribute('data-copied')
      button.removeAttribute('data-failed')
      tip.textContent = ''
    }, 2000),
  )
}
document.addEventListener('click', async event => {
  const button = (event.target as Element).closest<HTMLElement>('[data-copy]')
  if (!button) return
  const target = document.getElementById(button.dataset.copy!)
  const text = target?.innerText.trim()
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    report(button, true)
    track('copy_command', { command: button.dataset.copy })
  } catch {
    report(button, false)
  }
})

// ── 대화 화면 데모 ──
// 진짜 대화 화면(demo/embed.html)을 정해진 크기로 그려 칸의 너비에 맞게 줄여 보여 준다.
// 처음에는 누를 수 없는 미리보기다. 「눌러서 직접 만져 보기」를 누르면 그 자리에서 눌리고 써진다.
// 손가락으로 누르는 화면에서는 그 자리에서 살리지 않고 데모를 따로 연다(키보드가 올라오면 화면이 흔들린다).
const shot = $('#shot')
const view = $('#shotView')
if (shot && view) {
  let frame: HTMLIFrameElement | null = null
  // 넓은 칸에는 데스크톱 너비(1180)의 화면을, 좁은 칸에는 휴대폰 너비(430)의 화면을 그려서 줄인다.
  const fit = () => {
    const width = view.clientWidth < 560 ? 430 : 1180
    view.style.setProperty('--w', width + 'px')
    view.style.setProperty('--k', String(view.clientWidth / width))
  }
  new ResizeObserver(fit).observe(view)
  fit()
  const load = () => {
    if (frame) return
    const made = document.createElement('iframe')
    made.title = view.dataset.title!
    made.setAttribute('scrolling', 'no')
    made.tabIndex = -1
    made.inert = true
    made.addEventListener('load', () => shot.classList.add('has-frame'))
    made.src = view.dataset.src!
    frame = made
    view.prepend(made)
  }
  new IntersectionObserver(
    (entries, watch) => {
      if (!entries.some(entry => entry.isIntersecting)) return
      load()
      watch.disconnect()
    },
    { rootMargin: '600px 0px' },
  ).observe(shot)
  const leaveButton = $('[data-shot-leave]', shot)!
  const live = (on: boolean) => {
    if (!frame) return
    shot.classList.toggle('is-live', on)
    frame.inert = !on
    frame.tabIndex = on ? 0 : -1
    leaveButton.hidden = !on
    if (on) frame.focus()
    try {
      frame.contentWindow?.postMessage({ coworkerDemo: on ? 'hold' : 'play' }, '*')
    } catch {}
  }
  $('[data-shot-try]', shot)!.addEventListener('click', () => live(true))
  leaveButton.addEventListener('click', () => live(false))
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && shot.classList.contains('is-live')) live(false)
  })
  document.addEventListener('pointerdown', event => {
    if (shot.classList.contains('is-live') && !shot.contains(event.target as Node)) live(false)
  })
  // 데모 안에서 Esc를 누르면 데모가 바깥에 알려 준다
  addEventListener('message', event => {
    if (event.source === frame?.contentWindow && event.data && event.data.coworkerDemo === 'leave') live(false)
  })
}

// ── "지금" 카드: 사람이 옮기는 네 번이 차례로 켜진다 ──
const hops = $$('#way-now .hops li')
if (hops.length) {
  let at = -1
  let timer = 0
  let seen = false
  const step = () => {
    at = (at + 1) % (hops.length + 2)
    hops.forEach((hop, index) => hop.classList.toggle('is-on', index === at))
    timer = window.setTimeout(step, at >= hops.length ? 500 : 900)
  }
  const sync = () => {
    clearTimeout(timer)
    if (motion.on && seen && !document.hidden) step()
    else hops.forEach(hop => hop.classList.remove('is-on'))
  }
  new IntersectionObserver(entries => {
    seen = entries[entries.length - 1].isIntersecting
    sync()
  }).observe(hops[0].parentElement!)
  watchers.add(sync)
  document.addEventListener('visibilitychange', sync)
}

// ── 카드 위의 빛: 포인터가 지나가는 자리를 은은하게 밝힌다(마우스가 있는 화면만) ──
if (matchMedia('(hover: hover) and (pointer: fine)').matches) {
  document.addEventListener(
    'pointermove',
    event => {
      const card = (event.target as Element).closest?.<HTMLElement>('.tile, .ustep, .way')
      if (!card) return
      const box = card.getBoundingClientRect()
      card.style.setProperty('--mx', (event.clientX - box.left).toFixed(0) + 'px')
      card.style.setProperty('--my', (event.clientY - box.top).toFixed(0) + 'px')
    },
    { passive: true },
  )
}

// ── 3D 무대 ──
// 첫 화면이 그려진 뒤, 쉬는 틈에 받아 온다. 받지 못해도 본문은 그대로 읽힌다.
const startStage = () =>
  import('./stage/index')
    .then(stage =>
      stage.boot({
        motion: () => motion.on,
        onMotion: tell => void watchers.add(tell),
        track,
      }),
    )
    .catch(() => root.classList.add('no-stage'))
if ('requestIdleCallback' in window) (window as any).requestIdleCallback(startStage, { timeout: 1200 })
else setTimeout(startStage, 200)
