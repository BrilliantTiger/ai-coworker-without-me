// 무대를 켜고 돌린다. 이 파일은 첫 화면이 그려진 뒤에 따로 받아 온다.
// 무대는 하나다. 첫 화면에서는 ① 장면이 돌고, 내려가면 화면에 붙은 채로 ② ③ ④ 장면으로 넘어간다.
// 화면이 아주 낮으면(접어서 눕힌 휴대폰) 붙이지 않고, 무대 아래의 단추로 장면을 고른다.
// 보일 때만 그리고, 탭이 가려지면 멈춘다. 모션을 끄면 장면이 바뀔 때만 한 번 그린다.
import { clamp } from './math'
import { SHOW, show } from './scenes'
import { Stage } from './stage'

export type Host = {
  /** 움직임을 켰는지. */
  motion(): boolean
  /** 움직임 설정이 바뀌면 부른다. */
  onMotion(tell: () => void): void
  /** 방문 통계에 남길 일. */
  track(name: string, params?: Record<string, unknown>): void
}

const LAST = SHOW.loops.length - 1
/** 장면 하나를 넘기는 데 드는 스크롤(화면 높이의 배수)과, 마지막 장면에 머무는 여유. */
const STEP = 0.6
const TAIL = 0.4

export function boot(host: Host) {
  const el = document.getElementById('stage')
  const box = document.getElementById('how')
  if (!el || !box) return
  const pin = box.querySelector<HTMLElement>('.show-pin')!
  const inner = box.querySelector<HTMLElement>('.show-inner')!
  const bar = box.querySelector<HTMLElement>('.show-bar')!
  const capsBox = box.querySelector<HTMLElement>('.caps')!
  const hero = document.getElementById('hero')
  const tabs = [...box.querySelectorAll<HTMLButtonElement>('[data-tab]')]
  const caps = [...box.querySelectorAll<HTMLElement>('[data-cap]')]
  // 100svh(주소 줄이 다 보일 때의 화면 높이)를 px로 읽는 자
  const ruler = document.createElement('div')
  ruler.style.cssText = 'position:fixed;inset-block-start:0;inline-size:0;block-size:100svh;visibility:hidden;pointer-events:none'
  document.body.append(ruler)
  const stage = new Stage(el, show, { wide: [1180, 450], low: [880, 330], compact: [400, 330], row: [740, 250] })
  el.classList.add('is-ready')
  document.fonts?.ready.then(() => {
    fitScreen()
    stage.measure()
    wake()
  })


  // ── 장면 고르기 ──
  // target: 가야 할 장면(0..3, 소수). shown: 지금 그리는 장면(target을 부드럽게 따라간다).
  const tall = matchMedia('(min-height: 540px)')
  let mode: 'pin' | 'flow' = 'flow'
  let target = 0
  let shown = 0
  let picked = 0
  let active = -1
  // 장면마다의 시각과 켜짐. 지금 장면의 시각만 흐른다. 떠난 장면은 잠깐 멈춰 있다가 사라지고 0으로 돌아간다.
  const times: number[] = SHOW.loops.map(() => 0)
  const live: number[] = SHOW.loops.map((_, index) => (index === 0 ? 1 : 0))
  let born = 0

  // ── 기울기 켜기: 허락이 필요한 기기(iOS)에서만 단추를 보인다. 모션이 켜져 있고 첫 장면일 때만이다 ──
  // 단추는 무대의 오른쪽 위 구석에 있다. 첫 장면에서는 그 자리가 비어 있고, ② 장면에서는 작은 판이 그 자리에 온다.
  const tiltButton = box.querySelector<HTMLButtonElement>('[data-tilt]')
  const showTilt = () => {
    if (tiltButton) tiltButton.hidden = !(stage.tilt === 'ask' && host.motion() && active <= 0)
  }
  stage.onTilt = showTilt
  tiltButton?.addEventListener('click', async () => {
    const allowed = await stage.enableTilt()
    host.track('tilt', { allowed })
  })

  const forced = () => {
    const value = Number(el.dataset.chapter)
    return el.dataset.chapter !== undefined && value >= 0 && value <= LAST ? value : -1
  }
  /** 붙어 있는 동안 스크롤한 거리로 장면을 정한다. */
  function readScroll() {
    const top = parseFloat(getComputedStyle(pin).top) || 0
    const scrolled = Math.max(0, top - box!.getBoundingClientRect().top)
    target = clamp(scrolled / (innerHeight * STEP), 0, LAST)
  }
  const paint = () => {
    const current = clamp(Math.round(target), 0, LAST)
    caps.forEach((cap, index) => cap.classList.toggle('is-active', index === current))
    tabs.forEach((tab, index) => {
      tab.setAttribute('aria-selected', String(index === current))
      tab.tabIndex = index === current ? 0 : -1
    })
    if (current !== active) {
      const first = active < 0
      active = current
      showTilt()
      if (!first && stage.visible) host.track('story_step', { step: current + 1, mode })
    }
  }
  /** 무대의 높이를 첫 화면에 맞춘다(--stage-h).
      첫 화면에 터미널 판 둘이 다 보여야 하고, 그 아래의 탭 줄이 화면 끝에 반쯤 걸치면 안 된다.
      글의 길이(언어), 화면 크기, 주소 줄의 높이에 따라 달라서 CSS만으로는 정할 수 없다. */
  function fitScreen() {
    if (!hero) return
    const svh = ruler.offsetHeight || innerHeight
    const style = getComputedStyle(inner)
    const padTop = parseFloat(style.paddingTop) || 0
    const padBottom = parseFloat(style.paddingBottom) || 0
    const gap = parseFloat(style.rowGap) || 0
    const barH = bar.offsetHeight
    // 무대의 위(스크롤하지 않았을 때의 화면 좌표)
    const top = hero.offsetTop + hero.offsetHeight + padTop
    // 좁은 화면과 낮은 화면의 무대는 상자가 곧 내용이다(판이 상자를 채운다). 넓은 화면의 무대는 판이 상자의 가운데쯤에 있다.
    const tight = innerWidth <= 760 || mode === 'flow'
    const most = tight ? 420 : Math.min(660, innerWidth * 0.84)
    const least = mode === 'flow' ? 190 : 224
    // 붙은 화면 안에는 무대 · 탭 줄 · 설명이 다 들어가야 한다
    const pinned = mode === 'pin' ? svh - (parseFloat(getComputedStyle(pin).top) || 0) - padTop - padBottom - 2 * gap - barH - capsBox.offsetHeight : Infinity
    const room = tight ? svh - top - 6 : (svh - top) / 0.82
    let height = Math.max(least, Math.min(most, pinned, room))
    // 탭 줄이 첫 화면의 아래 끝에 걸치면 반쯤 잘려 보인다. 무대를 조금 줄여 탭 줄을 다 넣는다.
    const barTop = top + height + gap
    if (barTop < svh - 2 && barTop + barH > svh) height = Math.max(least, svh - top - gap - barH - 4)
    box!.style.setProperty('--stage-h', height.toFixed(1) + 'px')
  }
  const setMode = () => {
    mode = tall.matches && CSS.supports('position', 'sticky') ? 'pin' : 'flow'
    box.dataset.mode = mode
    fitScreen()
    // 구역의 길이: 붙은 화면 하나 + 장면을 넘길 만큼의 스크롤
    box.style.blockSize = mode === 'pin' ? `calc(100svh - var(--nav-h) + ${((LAST * STEP + TAIL) * 100).toFixed(0)}svh)` : ''
    if (mode === 'pin') readScroll()
    else target = picked
    shown = target
    paint()
    stage.measure()
    wake()
  }
  const go = (index: number) => {
    picked = index
    if (mode === 'pin') {
      const top = parseFloat(getComputedStyle(pin).top) || 0
      const start = scrollY + box.getBoundingClientRect().top - top
      scrollTo({ top: start + index * innerHeight * STEP + (index ? 2 : 0), behavior: host.motion() ? 'smooth' : 'auto' })
      return
    }
    target = index
    paint()
    wake()
  }
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => go(index))
    tab.addEventListener('keydown', event => {
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
      const next = (index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length
      tabs[next].focus()
      go(next)
      event.preventDefault()
    })
  })
  addEventListener(
    'scroll',
    () => {
      if (mode !== 'pin') return
      readScroll()
      paint()
      wake()
    },
    { passive: true },
  )
  tall.addEventListener('change', setMode)

  // ── 그리기 ──
  let running = false
  let last = 0
  let swapTimer = 0
  let stillStep = -1
  new IntersectionObserver(
    entries => {
      stage.visible = entries[entries.length - 1].isIntersecting
      wake()
    },
    { rootMargin: '80px 0px' },
  ).observe(el)

  function frame(now: number) {
    running = false
    const dt = Math.min(0.1, last ? (now - last) / 1000 : 0.016)
    last = now
    const moving = host.motion() && !document.hidden
    // 기기의 기울기는 무대가 보이고 움직이는 동안에만 듣는다
    stage.useTilt(moving && stage.visible)
    const fixed = forced()
    if (fixed >= 0) {
      target = fixed
      shown = fixed
      paint()
    }
    if (!stage.visible) {
      last = 0
      return
    }
    const step = clamp(Math.round(target), 0, LAST)
    // data-still: 정지 화면의 시각을 따로 정한다(공유 그림을 뽑을 때 쓴다).
    const pose = el!.dataset.still ? Number(el!.dataset.still) : -1
    if (moving && pose < 0) {
      const k = 1 - Math.exp(-dt * (mode === 'pin' ? 7 : 4.4))
      shown += (target - shown) * k
      if (Math.abs(target - shown) < 0.0005) shown = target
      const at = clamp(Math.round(shown), 0, LAST)
      for (let i = 0; i <= LAST; i++) {
        if (i === at) {
          live[i] = Math.min(1, live[i] + dt / 0.25)
          times[i] = (times[i] + dt) % SHOW.loops[i]
        } else if (live[i] > 0) {
          live[i] = Math.max(0, live[i] - dt / 0.35)
          if (live[i] === 0) times[i] = 0
        }
      }
      if (!born) born = now
      stillStep = -1
      stage.draw({ times, live, now: at, intro: clamp((now - born) / 1300) }, shown, true)
      tabs.forEach((tab, index) => tab.style.setProperty('--p', index === at ? (times[at] / SHOW.loops[at]).toFixed(3) : '0'))
      wake()
      return
    }
    // 모션을 껐으면 스크롤을 따라 움직이지 않는다. 장면이 바뀔 때 한 번 서서히 바꾼다.
    const still = () =>
      stage.draw({ times: SHOW.stills.map((value, index) => (index === step && pose >= 0 ? pose : value)), live: SHOW.loops.map((_, index) => (index === step ? 1 : 0)), now: step, intro: 1 }, step, false)
    shown = step
    if (step !== stillStep) {
      const first = stillStep < 0
      stillStep = step
      tabs.forEach((tab, index) => tab.style.setProperty('--p', index === step ? '1' : '0'))
      if (first) still()
      else {
        el!.classList.add('is-swapping')
        clearTimeout(swapTimer)
        swapTimer = window.setTimeout(() => {
          still()
          el!.classList.remove('is-swapping')
        }, 150)
      }
    } else still()
    last = 0
  }
  function wake() {
    if (running) return
    running = true
    requestAnimationFrame(frame)
  }
  host.onMotion(() => {
    stillStep = -1
    showTilt()
    wake()
  })
  // 무대의 크기가 바뀌면 다시 그린다. 모션을 끈 채 화면을 돌리거나 창을 줄이면, 그리는 일이 재는 일보다 먼저 일어나 앞 크기의 배치로 남는다.
  stage.onResize = wake
  document.addEventListener('visibilitychange', () => {
    // 가려진 탭에서는 프레임이 돌지 않는다. 센서는 여기서 바로 놓는다.
    if (document.hidden) stage.useTilt(false)
    wake()
  })
  addEventListener('resize', () => {
    fitScreen()
    if (mode === 'pin') readScroll()
    paint()
    wake()
  })
  setMode()
  wake()
}
