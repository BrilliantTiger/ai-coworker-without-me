// 두 무대(첫 화면, 원리)를 켜고 돌린다. 이 파일은 첫 화면이 그려진 뒤에 따로 받아 온다.
// 보이는 무대만 그리고, 탭이 가려지면 멈춘다. 모션을 끄면 장면이 바뀔 때만 한 번 그린다.
import { clamp } from './math'
import { HERO, STORY, hero, story } from './scenes'
import { Stage } from './stage'

export type Host = {
  /** 움직임을 켰는지. */
  motion(): boolean
  /** 움직임 설정이 바뀌면 부른다. */
  onMotion(tell: () => void): void
  /** 방문 통계에 남길 일. */
  track(name: string, params?: Record<string, unknown>): void
}

export function boot(host: Host) {
  const heroEl = document.getElementById('hero-stage')
  const storyEl = document.getElementById('story-stage')
  if (!heroEl || !storyEl) return

  const heroStage = new Stage(heroEl, hero, { wide: [668, 520], compact: [388, 300] })
  const storyStage = new Stage(storyEl, story, { wide: [700, 600], compact: [388, 330] })
  const stages = [heroStage, storyStage]
  for (const stage of stages) stage.el.classList.add('is-ready')
  document.fonts?.ready.then(() => {
    for (const stage of stages) stage.measure()
    wake()
  })

  // ── 첫 화면: 박자 단추로 장면을 골라 멈춰 볼 수 있다 ──
  const beats = [...document.querySelectorAll<HTMLButtonElement>('.beat')]
  const note = document.querySelector<HTMLElement>('[data-note]')
  let heroTime = 0
  let heroAway = 0
  let pinned = -1
  const beatAt = (time: number) => {
    let index = 0
    for (let i = 0; i < HERO.beats.length; i++) if (time >= HERO.beats[i]) index = i
    return index
  }
  const paintBeats = () => {
    const moving = host.motion() && pinned < 0
    const current = pinned >= 0 ? pinned : beatAt(heroTime)
    beats.forEach((button, index) => {
      const end = HERO.beats[index + 1] ?? HERO.loop
      const fill = pinned >= 0 || !moving ? (index === current ? 1 : 0) : clamp((heroTime - HERO.beats[index]) / (end - HERO.beats[index]))
      button.style.setProperty('--p', (index < current && moving ? 1 : fill).toFixed(3))
      button.classList.toggle('is-current', index === current)
      button.setAttribute('aria-pressed', String(pinned === index))
    })
    if (note) note.textContent = pinned >= 0 ? note.dataset.paused! : note.dataset.live!
  }
  beats.forEach((button, index) =>
    button.addEventListener('click', () => {
      if (pinned === index) {
        pinned = -1
        heroTime = HERO.holds[index]
      } else {
        pinned = index
        heroTime = HERO.holds[index]
        host.track('beat_pick', { beat: index + 1 })
      }
      // 모션을 끈 화면에서는 고른 장면이 그대로 남는다
      if (!host.motion() && pinned < 0) pinned = index
      wake()
    }),
  )

  // ── 원리: 넓은 화면은 스크롤로, 좁거나 낮은 화면은 탭으로 장을 고른다 ──
  const storyBox = document.getElementById('story')!
  const steps = [...storyBox.querySelectorAll<HTMLElement>('.step')]
  const tabs = [...storyBox.querySelectorAll<HTMLButtonElement>('[data-step-tab]')]
  const pinnedLayout = matchMedia('(min-width: 900px) and (min-height: 540px)')
  let mode: 'scroll' | 'tabs' = 'tabs'
  let target = 0
  let shown = 0
  let picked = 0
  const setMode = () => {
    mode = pinnedLayout.matches ? 'scroll' : 'tabs'
    storyBox.dataset.mode = mode
    if (mode === 'tabs') target = picked
    else readScroll()
    shown = target
    paintSteps()
    for (const stage of stages) stage.measure()
    wake()
  }
  const paintSteps = () => {
    const current = clamp(Math.round(target), 0, steps.length - 1)
    steps.forEach((step, index) => step.classList.toggle('is-active', index === current))
    tabs.forEach((tab, index) => {
      tab.setAttribute('aria-selected', String(index === current))
      tab.tabIndex = index === current || mode === 'scroll' ? 0 : -1
    })
  }
  /** 화면 가운데가 어느 단계에 와 있는지(0..2, 소수). */
  function readScroll() {
    const middle = innerHeight * 0.52
    const centers = steps.map(step => {
      const box = step.getBoundingClientRect()
      return box.top + box.height / 2
    })
    let value = 0
    if (middle <= centers[0]) value = 0
    else if (middle >= centers[centers.length - 1]) value = centers.length - 1
    else
      for (let i = 0; i < centers.length - 1; i++)
        if (middle >= centers[i] && middle < centers[i + 1]) {
          value = i + (middle - centers[i]) / (centers[i + 1] - centers[i])
          break
        }
    target = value
  }
  let seenStep = -1
  const noteStep = () => {
    const current = Math.round(target)
    if (current === seenStep || !storyStage.visible) return
    seenStep = current
    host.track('story_step', { step: current + 1, mode })
  }
  addEventListener(
    'scroll',
    () => {
      if (mode !== 'scroll') return
      readScroll()
      paintSteps()
      noteStep()
      wake()
    },
    { passive: true },
  )
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => {
      if (mode === 'scroll') {
        steps[index].scrollIntoView({ block: 'center' })
        return
      }
      picked = index
      target = index
      paintSteps()
      noteStep()
      wake()
    })
    tab.addEventListener('keydown', event => {
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
      const next = (index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length
      tabs[next].focus()
      tabs[next].click()
      event.preventDefault()
    })
  })
  pinnedLayout.addEventListener('change', setMode)

  // ── 그리기 ──
  let running = false
  let last = 0
  let clock = 0
  let frames = 0
  let slow = 0
  let measured = false
  let swapTimer = 0
  let staticStep = -1
  const watch = new IntersectionObserver(
    entries => {
      for (const entry of entries) {
        const stage = stages.find(item => item.el === entry.target)
        if (stage) stage.visible = entry.isIntersecting
      }
      wake()
    },
    { rootMargin: '80px 0px' },
  )
  for (const stage of stages) watch.observe(stage.el)

  function frame(now: number) {
    running = false
    const dt = Math.min(0.1, last ? (now - last) / 1000 : 0.016)
    last = now
    const moving = host.motion() && !document.hidden
    let again = false
    if (moving) clock += dt

    if (heroStage.visible) {
      if (moving && pinned < 0) {
        heroTime = (heroTime + dt) % HERO.loop
        again = true
      } else if (moving) again = true
      // 박자를 골라 멈춘 장면에서도 카메라는 숨 쉬듯 움직인다. 그래서 계속 그린다.
      // data-still: 정지 화면의 시각을 따로 정한다(공유 그림을 뽑을 때 쓴다).
      const time = moving ? (pinned >= 0 ? HERO.holds[pinned] : heroTime) : Number(heroEl.dataset.still) || HERO.holds[pinned >= 0 ? pinned : 2]
      // 무대가 화면 위로 밀려 나간 만큼(0..1). 카메라가 그만큼 올라가며 내려다본다.
      const box = heroEl.getBoundingClientRect()
      const away = clamp((innerHeight * 0.5 - (box.top + box.height / 2)) / (innerHeight * 0.75))
      heroAway += (away - heroAway) * (1 - Math.exp(-dt * 9))
      heroStage.draw(time, heroAway, moving, clock)
      paintBeats()
    }
    if (storyStage.visible) {
      if (moving) {
        const k = 1 - Math.exp(-dt * (mode === 'tabs' ? 4.2 : 7))
        shown += (target - shown) * k
        if (Math.abs(target - shown) < 0.0005) shown = target
        storyStage.draw(clock, shown, true, clock)
        again = true
      } else {
        // 모션을 껐으면 스크롤을 따라 움직이지 않는다. 장이 바뀔 때 한 번 서서히 바꾼다.
        const step = clamp(Math.round(target), 0, 2)
        const still = Number(storyEl.dataset.still) || STORY.stills[step]
        if (step !== staticStep) {
          const first = staticStep < 0
          staticStep = step
          shown = step
          if (first) storyStage.draw(still, step, false)
          else {
            storyStage.el.classList.add('is-swapping')
            clearTimeout(swapTimer)
            swapTimer = window.setTimeout(() => {
              storyStage.draw(Number(storyEl.dataset.still) || STORY.stills[staticStep], staticStep, false)
              storyStage.el.classList.remove('is-swapping')
            }, 140)
          }
        } else storyStage.draw(still, step, false)
      }
    }

    // 느린 기기: 처음 몇 초의 프레임 시간을 재서, 느리면 빛 레이어를 끈다(DOM 세계는 남는다).
    if (moving && again && !measured) {
      frames++
      if (frames > 20 && dt > 0.034) slow++
      if (frames >= 110) {
        measured = true
        if (slow > 45) {
          for (const stage of stages) stage.dim()
          host.track('light_off', { reason: 'slow' })
        }
      }
    }
    if (again) wake()
    else last = 0
  }
  function wake() {
    if (running) return
    running = true
    requestAnimationFrame(frame)
  }
  host.onMotion(() => {
    staticStep = -1
    if (!host.motion() && pinned < 0) pinned = -1
    wake()
  })
  document.addEventListener('visibilitychange', wake)
  addEventListener('resize', () => {
    if (mode === 'scroll') readScroll()
    wake()
  })
  setMode()
  paintBeats()
  wake()
}
