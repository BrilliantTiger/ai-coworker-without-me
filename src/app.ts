// AI Co-worker Without Me · 소개 페이지의 움직임과 단추.
// 이 브라우저에 기억하는 것: 모션을 켰는지(cw-motion), 밝게 볼지 어둡게 볼지(cw-theme), 고른 도구(cw-tool).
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

// ── 밝음/어두움 ──
// 고른 적이 없으면 운영체제를 따른다. 단추를 누르면 <html data-theme>에 적고 기억한다.
const darkScheme = matchMedia('(prefers-color-scheme: dark)')
const themeWatchers = new Set<() => void>()
const theme = {
  get now(): 'light' | 'dark' {
    const set = root.dataset.theme
    return set === 'light' || set === 'dark' ? set : darkScheme.matches ? 'dark' : 'light'
  },
}
function labelTheme() {
  for (const button of $$('[data-theme-toggle]')) {
    const text = theme.now === 'dark' ? button.dataset.light! : button.dataset.dark!
    button.setAttribute('aria-label', text)
    button.title = text
  }
}
labelTheme()
document.addEventListener('click', event => {
  if (!(event.target as Element).closest('[data-theme-toggle]')) return
  const next = theme.now === 'dark' ? 'light' : 'dark'
  root.dataset.theme = next
  store.set('cw-theme', next)
  labelTheme()
  for (const tell of themeWatchers) tell()
  track('theme_toggle', { theme: next })
})
darkScheme.addEventListener('change', () => {
  labelTheme()
  for (const tell of themeWatchers) tell()
})

// ── 모션 켬/끔 ──
// <html class="on">이면 켠 것이다. 무대 윗줄의 단추가 바꾼다. 꺼도 배치는 그대로다.
const watchers = new Set<() => void>()
const motion = {
  get on() {
    return root.classList.contains('on')
  },
  set(on: boolean, keep = true) {
    root.classList.toggle('on', on)
    if (keep) store.set('cw-motion', on ? 'on' : 'off')
    labelMotion()
    for (const tell of watchers) tell()
  },
}
function labelMotion() {
  for (const button of $$('[data-motion]')) {
    const text = motion.on ? button.dataset.off! : button.dataset.on!
    button.setAttribute('aria-pressed', String(motion.on))
    button.title = text
    button.setAttribute('aria-label', text)
    const word = $('[data-motion-text]', button)
    if (word) word.textContent = text
  }
}
labelMotion()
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

// ── 상단 바: 내리면 아래 금이 생긴다. 접힌 메뉴에서 구역을 고르면 닫는다 ──
const nav = $('[data-nav]')!
const menu = $('#site-menu')!
const onScroll = () => nav.toggleAttribute('data-scrolled', scrollY > 8)
addEventListener('scroll', onScroll, { passive: true })
onScroll()
menu.addEventListener('click', event => {
  if ((event.target as Element).closest('a') && menu.matches(':popover-open')) (menu as any).hidePopover()
})

// ── 언어 제안: 브라우저 언어가 이 페이지와 다르면 상단의 언어 단추가 그 말의 이름으로 바뀌고 주황 테를 두른다.
//    줄을 따로 띄우지 않는다(첫 화면이 밀려 내려가지 않는다). 옮겨 보내지도 않는다 ──
const wants = (navigator.language || '').toLowerCase().startsWith('ko') ? 'ko' : 'en'
if (wants !== root.lang) $('[data-lang-link]')?.setAttribute('data-suggest', '')

// ── 아래 구역은 화면에 들어올 때 한 번 떠오른다(홈과 같은 움직임) ──
// 나란히 있는 것들은 순서대로 조금씩 늦게 나타난다(--i).
if ('IntersectionObserver' in window) {
  const reveals = $$('[data-reveal]')
  for (const el of reveals) {
    const mates = [...el.parentElement!.children].filter(mate => mate.hasAttribute('data-reveal'))
    const index = mates.indexOf(el)
    if (index > 0) el.style.setProperty('--i', String(Math.min(index, 5)))
  }
  const watch = new IntersectionObserver(
    entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        entry.target.classList.add('is-in')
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
  for (const el of $$('[data-reveal]')) el.classList.add('is-in')
}

// ── 도구(Claude Code / Codex / Antigravity / 다른 AI)와 운영체제 고르기 ──
const setup = $('#setup')
function pickTool(tool: string, keep = true) {
  if (setup) setup.dataset.tool = tool
  for (const button of $$('[data-tool-pick]')) button.setAttribute('aria-pressed', String(button.dataset.toolPick === tool))
  if (keep) store.set('cw-tool', tool)
}
function pickOs(os: string) {
  if (setup) setup.dataset.os = os
  for (const button of $$('[data-os-pick]')) button.setAttribute('aria-pressed', String(button.dataset.osPick === os))
}
const kept = store.get('cw-tool')
pickTool(kept === 'codex' || kept === 'antigravity' || kept === 'other' ? kept : 'claude', false)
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

// ── 명령 복사 ──
// 단추의 data-copy가 가리키는 글을 복사하고, 결과를 단추 옆에 적는다(읽어 주는 프로그램도 읽는다).
const copyWords = root.lang === 'ko' ? ['복사됨', '복사하지 못했습니다'] : ['Copied', 'Could not copy']
const timers = new WeakMap<HTMLElement, number>()
let lastMessage = ''
function report(button: HTMLElement, ok: boolean) {
  const tip = $('.tip', button.parentElement!)!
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
  // 보이는 모양(줄바꿈)이 아니라 글자 그대로를 복사한다
  const text = target?.textContent?.trim()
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
// 진짜 대화 화면(demo/embed*.html)을 정해진 크기로 그려 칸의 너비에 맞게 줄여 보여 준다. 페이지의 밝음/어두움을 따른다.
// 처음에는 누를 수 없는 미리보기다(꾸민 대화가 흐른다). 「눌러서 직접 만져 보기」를 누르면 그 자리에서 눌리고 써진다.
// 손가락으로 누르는 화면에서는 그 자리에서 살리지 않고 데모를 따로 연다(키보드가 올라오면 화면이 흔들린다).
const shot = $('#shot')
const view = $('#shotView')
if (shot && view) {
  let frame: HTMLIFrameElement | null = null
  let loaded: string | null = null
  // 넓은 칸에는 데스크톱 너비(1180)의 화면을, 좁은 칸에는 휴대폰 너비(430)의 화면을 그려서 줄인다.
  const fit = () => {
    const width = view.clientWidth < 560 ? 430 : 1180
    view.style.setProperty('--w', width + 'px')
    view.style.setProperty('--k', String(view.clientWidth / width))
  }
  new ResizeObserver(fit).observe(view)
  fit()
  const source = () => (theme.now === 'dark' ? view.dataset.srcDark! : view.dataset.srcLight!)
  const load = () => {
    if (!frame) {
      const made = document.createElement('iframe')
      made.title = view.dataset.title!
      made.setAttribute('scrolling', 'no')
      made.tabIndex = -1
      made.inert = true
      made.addEventListener('load', () => shot.classList.add('has-frame'))
      frame = made
      view.prepend(made)
    }
    const src = source()
    if (loaded === src) return
    loaded = src
    frame.src = src
  }
  let near = false
  new IntersectionObserver(
    (entries, watch) => {
      if (!entries.some(entry => entry.isIntersecting)) return
      near = true
      load()
      watch.disconnect()
    },
    { rootMargin: '600px 0px' },
  ).observe(shot)
  const tryButton = $('[data-shot-try]')!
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
  // 테마가 바뀌면 그 테마의 화면으로 다시 불러온다
  themeWatchers.add(() => {
    if (!near) return
    if (shot.classList.contains('is-live')) live(false)
    load()
  })
  tryButton.addEventListener('click', () => {
    load()
    live(true)
    shot.scrollIntoView({ block: 'nearest' })
  })
  leaveButton.addEventListener('click', () => live(false))
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && shot.classList.contains('is-live')) live(false)
  })
  document.addEventListener('pointerdown', event => {
    const target = event.target as Node
    if (shot.classList.contains('is-live') && !shot.contains(target) && !tryButton.contains(target)) live(false)
  })
  // 데모 안에서 Esc를 누르면 데모가 바깥에 알려 준다
  addEventListener('message', event => {
    if (event.source === frame?.contentWindow && event.data && event.data.coworkerDemo === 'leave') live(false)
  })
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
