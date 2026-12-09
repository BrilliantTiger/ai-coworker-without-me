// 무대. DOM으로 만든 물체(세션 창, 질문 창, 합의문)를 CSS 3D 공간에 세우고, 같은 카메라로 선 층(SVG)을 겹쳐 그린다.
// 세계의 단위는 "초점 거리에서의 CSS px"다. 카메라에서 초점 거리만큼 떨어진 물체는 제 크기로 보인다.
// 글자는 모두 진짜 DOM이라 선명하고, 번역되고, 읽어 주는 프로그램이 읽는다.
import { Ink, type Cable, type Capsule, type Tag } from './ink'
import { css, lookAt, model, multiply, perspective, transform, type M4, type V3 } from './math'

export type Pose = { pos: V3; yaw?: number; pitch?: number; roll?: number; scale?: number; alpha?: number }
export type Camera = { target: V3; yaw: number; pitch: number; zoom: number }
/** 무대의 배치. wide: 넓고 높은 무대(창 400px). low: 넓지만 낮은 무대(창 300px). compact: 좁은 무대(작은 창을 위아래로 엇갈려).
    row: 아주 낮은 무대(눕힌 휴대폰). 작은 창을 좌우로 나란히 둔다. 창의 모양(CSS)은 compact와 같다. */
export type Layout = 'wide' | 'low' | 'compact' | 'row'

/** 장면이 한 프레임에 쓰는 도구. 물체를 놓고, 선과 캡슐을 더하고, 물체 안의 상태(class)를 바꾼다. */
export interface Frame {
  /** 장면마다 흐르는 시간(초). 지금 장면의 것만 흐르고, 떠난 장면의 것은 잠깐 멈췄다가 0으로 돌아간다. */
  times: readonly number[]
  /** 장면마다의 켜짐(0..1). 지금 장면은 1로, 떠난 장면은 0으로 간다. 그 장면에만 있는 물체가 이 값으로 사라진다. */
  live: readonly number[]
  /** 지금 장면의 번호. */
  now: number
  /** 무대가 처음 나타나는 정도(0..1). */
  intro: number
  layout: Layout
  /** 무대의 크기(세계 px). 카메라가 제자리(zoom 1)일 때 보이는 넓이다. */
  room: { w: number; h: number }
  /** 움직임을 그리는 중인지. 꺼져 있으면 장면은 정지 화면을 그린다. */
  moving: boolean
  camera(camera: Camera): void
  place(name: string, pose: Pose): void
  /** 물체의 크기(세계 px). 놓인 크기(scale)는 곱하지 않은 값이다. */
  size(name: string): { w: number; h: number }
  /** 놓인 물체 위의 한 점(세계 좌표). x, y는 -1..1(가운데가 0, 오른쪽과 위가 +). out은 겉으로 띄우는 거리. */
  point(name: string, x: number, y: number, out?: number): V3
  cable(cable: Cable): void
  capsule(capsule: Capsule): void
  tag(tag: Tag): void
  /** 꼬리표에 쓰는 낱말(번역된 것). */
  word(key: string): string
  /** 물체나 그 안의 요소에 class를 켜고 끈다. 바뀔 때만 DOM을 건드린다. */
  set(selector: string, name: string, on: boolean): void
}

export type Scene = (frame: Frame, progress: number) => void

/** 초점 거리 = 무대 높이의 몇 배인지. 넓은 무대는 2배(세로 시야각 약 28도): 과하게 휘지 않는 원근이다.
    휴대폰의 무대(compact, row)는 1.5배(약 37도): 원근이 또렷해서, 기기를 기울였을 때 앞뒤의 물체가 눈에 보이게 어긋난다. */
const FOCAL = 2.0
const FOCAL_PHONE = 1.5

export class Stage {
  private world: HTMLElement
  private view: HTMLElement
  private objects = new Map<string, { el: HTMLElement; w: number; h: number; matrix: M4 | null; shown: boolean; alpha: number }>()
  private queried = new Map<string, HTMLElement[]>()
  private flags = new Map<string, boolean>()
  private words: Record<string, string> = {}
  private ink: Ink
  private width = 0
  private height = 0
  private cam: Camera = { target: [0, 0, 0], yaw: 0, pitch: 0, zoom: 1 }
  private sway: [number, number] = [0, 0]
  private pointer: [number, number] = [0, 0]
  private placed = new Set<string>()
  private tiltBase: [number, number] | null = null
  private tiltAt = 0
  private tiltHeard = false
  private tiltWanted = false
  private helloAt = 0
  /** 기기의 기울기(자이로)를 쓰는지.
      none: 쓰지 않는 기기다(마우스). new: 아직 알아보지 않았다. probing: 알아보는 중.
      ask: 사람의 허락이 필요하다(iOS). 단추가 enableTilt()를 불러야 한다. on: 켜져 있다.
      paused: 사람이 단추로 껐다. denied: 브라우저가 허락하지 않았다. */
  tilt: 'none' | 'new' | 'probing' | 'ask' | 'on' | 'paused' | 'denied' = 'none'
  /** 기울기가 실제로 되는 기기인지: 센서 값이 한 번이라도 들어왔거나, 사람이 방금 허락했다. 값이 안 오는 기기에서는 단추를 보이지 않는다. */
  tiltLive = false
  /** tilt나 tiltLive가 바뀌면 부른다(단추를 바꾸는 데 쓴다). live: 센서 값이 처음 들어온 때다. */
  onTilt: (what?: 'live') => void = () => {}
  /** 무대의 크기가 바뀌어 다시 쟀으면 부른다. 정지 화면(모션 끔)은 이때 다시 그려야 한다: 그러지 않으면 앞 크기의 배치로 남는다. */
  onResize: () => void = () => {}
  layout: Layout = 'wide'
  fit = 1
  /** 화면에 보이는지. 보이지 않으면 그리지 않는다. */
  visible = false

  constructor(
    public el: HTMLElement,
    private scene: Scene,
    private design: Record<Layout, [number, number]>,
  ) {
    this.view = el.querySelector<HTMLElement>('.stage-view')!
    this.world = el.querySelector<HTMLElement>('.world')!
    for (const node of el.querySelectorAll<HTMLElement>('[data-obj]')) {
      this.objects.set(node.dataset.obj!, { el: node, w: 0, h: 0, matrix: null, shown: false, alpha: -1 })
    }
    try {
      this.words = JSON.parse(el.dataset.words || '{}')
    } catch {}
    this.ink = new Ink(el, this.view)
    new ResizeObserver(() => {
      this.measure()
      this.onResize()
    }).observe(el)
    this.measure()
    if (matchMedia('(hover: hover) and (pointer: fine)').matches) {
      addEventListener(
        'pointermove',
        event => {
          const box = el.getBoundingClientRect()
          // 무대 밖의 포인터는 가장자리로 친다. 그러지 않으면 포인터가 멀리 있을 때 카메라가 크게 기운다.
          const edge = (value: number) => Math.max(-1, Math.min(1, value))
          this.pointer = [edge(((event.clientX - box.left) / Math.max(box.width, 1)) * 2 - 1), edge(((event.clientY - box.top) / Math.max(box.height, 1)) * 2 - 1)]
        },
        { passive: true },
      )
    } else if ('DeviceOrientationEvent' in window && matchMedia('(hover: none) and (pointer: coarse)').matches) {
      // 손가락으로 쓰는 기기: 포인터 대신 기기의 기울기가 카메라를 돌린다(좌우 11도, 위아래 6도까지).
      // 센서는 무대가 움직이는 동안에만 듣는다(useTilt). 모션을 껐거나 무대가 안 보이면 듣지 않는다.
      this.tilt = 'new'
      screen.orientation?.addEventListener('change', () => this.levelTilt())
    }
  }

  /** 기울기를 지금 쓸지 알린다. 무대가 보이고 움직이는 동안에만 true로 부른다(프레임마다 불러도 된다). 그때만 센서를 듣는다. */
  useTilt(on: boolean) {
    if (this.tilt === 'none') return
    this.tiltWanted = on
    if (this.tilt === 'on') return this.hearTilt(on)
    if (!on || this.tilt !== 'new') return
    const ask = (DeviceOrientationEvent as any).requestPermission
    if (typeof ask !== 'function') return this.setTilt('on')
    // 허락을 묻는 함수가 있는 브라우저다(iOS Safari, 요즘의 Chrome). 손짓 없이 한 번 불러 본다.
    // 물을 필요가 없거나 이미 허락했으면 바로 켜진다.
    // 그 밖의 답(거절하며 끝남, 「denied」)은 모두 「손짓이 있어야 한다」로 친다. 그때는 무대의 단추가 enableTilt()를 부른다.
    // 손짓 없이 물었을 때의 답은 브라우저마다 다르다. 여기서 「denied」를 막힌 것으로 치면 단추를 눌러 볼 기회가 없어진다.
    // 사람이 방금 무엇을 누른 참이면 알아보지 않는다: 그 손짓 덕에 허락 창이 느닷없이 뜬다. 다음 프레임에 다시 본다.
    if ((navigator as any).userActivation?.isActive) return
    this.tilt = 'probing'
    Promise.resolve()
      .then(() => ask.call(DeviceOrientationEvent))
      .then(
        (answer: string) => {
          if (answer === 'granted') this.tiltLive = true
          this.setTilt(answer === 'granted' ? 'on' : 'ask')
        },
        () => this.setTilt('ask'),
      )
  }

  /** 기울기를 쓰게 허락을 받는다(iOS). 단추를 누른 그 손짓 안에서 불러야 한다.
      허락되면 카메라를 한 번 좌우로 흔들어 무엇이 움직이는지 보여 준다. */
  async enableTilt(): Promise<boolean> {
    const ask = (DeviceOrientationEvent as any).requestPermission
    let allowed = typeof ask !== 'function'
    if (!allowed) {
      try {
        allowed = (await ask.call(DeviceOrientationEvent)) === 'granted'
      } catch {}
    }
    if (allowed) this.tiltLive = true
    this.setTilt(allowed ? 'on' : 'denied')
    if (allowed) this.hello()
    return allowed
  }
  /** 사람이 단추로 기울기를 끈다. */
  pauseTilt() {
    if (this.tilt === 'on') this.setTilt('paused')
  }
  /** 사람이 단추로 기울기를 다시 켠다. */
  resumeTilt() {
    if (this.tilt !== 'paused') return
    this.setTilt('on')
    this.hello()
  }
  /** 카메라를 한 번 좌우로 흔든다(1.3초). 허락 창이 닫히는 틈(0.25초)을 두고 시작한다. */
  private hello() {
    this.helloAt = performance.now() + 250
  }

  private setTilt(state: 'ask' | 'on' | 'paused' | 'denied') {
    this.tilt = state
    this.hearTilt(state === 'on' && this.tiltWanted)
    this.onTilt()
  }

  private levelTilt() {
    this.tiltBase = null
    if (this.tilt !== 'none') this.pointer = [0, 0]
  }

  private hearTilt(on: boolean) {
    if (on === this.tiltHeard) return
    this.tiltHeard = on
    this.levelTilt()
    if (on) addEventListener('deviceorientation', this.onOrientation, { passive: true })
    else removeEventListener('deviceorientation', this.onOrientation)
  }

  private onOrientation = (event: DeviceOrientationEvent) => {
    if (event.gamma == null || event.beta == null) return
    // 화면이 돌아가 있으면 좌우와 앞뒤가 바뀐다
    const angle = screen.orientation?.angle ?? 0
    let x = event.gamma, y = event.beta
    if (angle === 90) [x, y] = [event.beta, -event.gamma]
    else if (angle === 270) [x, y] = [-event.beta, event.gamma]
    else if (angle === 180) [x, y] = [-event.gamma, -event.beta]
    const now = event.timeStamp || performance.now()
    const dt = Math.min(0.25, Math.max(0, (now - this.tiltAt) / 1000))
    this.tiltAt = now
    if (!this.tiltLive) {
      this.tiltLive = true
      this.onTilt('live')
    }
    // 누워서 보는 자세처럼 값이 끝에서 뒤집히는 곳에서는 쓰지 않고 기준을 새로 잡는다
    if (Math.abs(x) > 75 || !this.tiltBase) {
      this.tiltBase = [x, y]
      this.pointer = [0, 0]
      return
    }
    // 기준(가운데로 치는 자세)은 지금 든 자세 쪽으로 아주 천천히 따라간다(약 7초). 기울인 채 들고 있어도 몇 초는 기울어져 보인다.
    // 1.4초로 두었더니 기울여도 곧 가운데로 돌아가서, 사람이 「뭐가 움직이는데?」라고 했다.
    // 자세를 크게 바꿨으면(32도 넘게) 1초 안에 기준을 새로 잡는다.
    const far = Math.max(Math.abs(x - this.tiltBase[0]), Math.abs(y - this.tiltBase[1])) > 32
    const follow = 1 - Math.exp(-dt / (far ? 0.8 : 7))
    this.tiltBase[0] += (x - this.tiltBase[0]) * follow
    this.tiltBase[1] += (y - this.tiltBase[1]) * follow
    // 손떨림(0.8도 안쪽)은 부드럽게 죽이고, 그 너머 20도까지를 쓴다. 딱 끊지 않아서 움직임이 걸리지 않는다.
    const lean = (value: number) => {
      const size = Math.abs(value)
      return Math.sign(value) * Math.min(1, (size - 0.8 * Math.tanh(size / 0.8)) / 19.2)
    }
    this.pointer = [lean(x - this.tiltBase[0]), lean(y - this.tiltBase[1])]
  }

  /** 무대와 물체의 크기를 다시 잰다. */
  measure() {
    this.width = this.el.clientWidth
    const full = this.el.clientHeight
    this.height = full
    if (!this.width || !full) return
    // data-force-layout: 넓이와 상관없이 배치를 정한다(공유 그림을 뽑을 때 쓴다).
    // 넓고 높으면 wide, 넓고 웬만큼 높으면 low. 그보다 낮은데 옆으로 길면 row, 그 밖에는 위아래로 쌓는다(compact).
    const w = this.width, h = full
    this.layout = (this.el.dataset.forceLayout as Layout) || (w >= 980 && h >= 400 ? 'wide' : w >= 760 && h >= 280 && w >= h * 1.25 ? 'low' : w >= h * 1.9 ? 'row' : 'compact')
    // 창의 모양(CSS)은 row와 compact가 같다
    this.el.dataset.layout = this.layout === 'row' ? 'compact' : this.layout
    this.el.toggleAttribute('data-row', this.layout === 'row')
    // 위아래로 쌓는 배치는 창이 무대를 꽉 채운다. 무대의 윗줄(단추가 있는 줄)만큼 3D 층을 아래로 내리고 그만큼 낮게 쓴다.
    // 배치는 무대 전체의 크기로 정하고, 그 뒤에 높이를 줄인다. 그래서 줄인 높이 때문에 배치가 다시 바뀌는 일이 없다.
    const inset = this.layout === 'compact' && !this.el.hasAttribute('data-no-bar') ? parseFloat(getComputedStyle(this.el).getPropertyValue('--stage-inset')) || 0 : 0
    this.el.toggleAttribute('data-inset', inset > 0)
    this.height = full - inset
    const [dw, dh] = this.design[this.layout]
    // 큰 화면에서도 물체가 제 크기의 1.3배를 넘지 않게 한다(글자가 흐려지고 무대가 넘친다).
    this.fit = Math.min(this.width / dw, this.height / dh, Number(this.el.dataset.maxFit) || 1.3)
    for (const item of this.objects.values()) {
      item.w = item.el.offsetWidth
      item.h = item.el.offsetHeight
    }
    this.ink.resize(this.width, this.height)
  }

  /** 한 프레임을 그린다. clock은 장면들의 시각과 켜짐, progress는 장면의 진행도(0..3)다. */
  draw(clock: { times: readonly number[]; live: readonly number[]; now: number; intro: number }, progress: number, moving: boolean) {
    if (!this.width || !this.height) return
    const focal = this.height * (this.layout === 'compact' || this.layout === 'row' ? FOCAL_PHONE : FOCAL)
    this.placed.clear()
    this.ink.begin()
    const frame: Frame = {
      ...clock,
      layout: this.layout,
      room: { w: this.width / this.fit, h: this.height / this.fit },
      moving,
      camera: camera => void (this.cam = camera),
      place: (name, pose) => this.place(name, pose),
      size: name => {
        const item = this.objects.get(name)
        return { w: item?.w ?? 0, h: item?.h ?? 0 }
      },
      point: (name, x, y, out = 0) => {
        const item = this.objects.get(name)
        if (!item || !item.matrix) return [0, 0, 0]
        return transform(item.matrix, [(x * item.w) / 2, (y * item.h) / 2, out])
      },
      cable: cable => this.ink.cable(cable),
      capsule: capsule => this.ink.capsule(capsule),
      tag: tag => this.ink.tag(tag),
      word: key => this.words[key] ?? key,
      set: (selector, name, on) => this.flag(selector, name, on),
    }
    this.scene(frame, progress)
    // 놓이지 않은 물체는 감춘다
    for (const [name, item] of this.objects) {
      if (this.placed.has(name)) continue
      if (item.shown) {
        item.el.style.visibility = 'hidden'
        item.shown = false
      }
      item.matrix = null
    }

    // 카메라. 마우스가 있는 화면에서는 포인터를 따라, 휴대폰에서는 기기의 기울기를 따라 돈다. 멈추면 카메라도 멈춘다.
    // 가만히 있을 때 흔들지 않는다: 기울어진 작은 글자가 매 프레임 다시 그려지며 떨리기 때문이다.
    const cam = this.cam
    // 기울기를 막 켰을 때의 인사: 좌우로 한 번 흔들고 가라앉는다
    let hello = 0
    if (this.helloAt) {
      const u = (performance.now() - this.helloAt) / 1300
      if (u >= 1) this.helloAt = 0
      else if (u > 0) hello = Math.sin(u * Math.PI * 2) * (1 - u) * 0.9
    }
    const aim: [number, number] = [Math.max(-1, Math.min(1, this.pointer[0] + hello)), this.pointer[1]]
    if (moving) {
      this.sway[0] += (aim[0] - this.sway[0]) * 0.07
      this.sway[1] += (aim[1] - this.sway[1]) * 0.07
      if (Math.abs(aim[0] - this.sway[0]) < 0.002) this.sway[0] = aim[0]
      if (Math.abs(aim[1] - this.sway[1]) < 0.002) this.sway[1] = aim[1]
    } else this.sway = [0, 0]
    // 기울기로는 좌우 11도, 위아래 6도까지 돈다. 포인터로는 좌우 4도, 위아래 2도까지다.
    // 물체마다 깊이가 달라서(장면이 정한다) 이만큼 돌면 서로 어긋나는 것이 보인다.
    // 2.2도였을 때는 아무것도 보이지 않았고, 7도였을 때는 정지 그림 셋을 나란히 놓아도 차이가 약했다.
    const tilting = this.tilt === 'on' || this.tilt === 'paused'
    const yaw = cam.yaw + this.sway[0] * (tilting ? 0.192 : 0.07)
    const pitch = cam.pitch + this.sway[1] * (tilting ? 0.105 : 0.035)
    const distance = focal / (this.fit * cam.zoom)
    const eye: V3 = [cam.target[0] + Math.sin(yaw) * Math.cos(pitch) * distance, cam.target[1] + Math.sin(pitch) * distance, cam.target[2] + Math.cos(yaw) * Math.cos(pitch) * distance]
    const view = lookAt(eye, cam.target)
    // CSS의 y축은 아래로 간다. 카메라 행렬의 y 행을 뒤집어 준다.
    const flipped = new Float32Array(view)
    flipped[1] = -flipped[1]
    flipped[5] = -flipped[5]
    flipped[9] = -flipped[9]
    flipped[13] = -flipped[13]
    this.view.style.perspective = focal.toFixed(2) + 'px'
    this.world.style.transform = 'translateZ(' + focal.toFixed(2) + 'px) ' + css(flipped)

    const proj = perspective((2 * focal) / this.height, this.width / this.height, focal * 0.05, focal * 12)
    this.ink.render(multiply(proj, view), focal)
  }

  private place(name: string, pose: Pose) {
    const item = this.objects.get(name)
    if (!item) return
    this.placed.add(name)
    const alpha = pose.alpha ?? 1
    if (alpha < 0.004) {
      if (item.shown) {
        item.el.style.visibility = 'hidden'
        item.shown = false
      }
      item.matrix = null
      return
    }
    if (!item.shown) {
      item.el.style.visibility = 'visible'
      item.shown = true
    }
    const matrix = model(pose.pos, pose.yaw ?? 0, pose.pitch ?? 0, pose.roll ?? 0, pose.scale ?? 1)
    item.matrix = matrix
    // DOM의 y는 아래로 간다. 물체의 y 축을 뒤집어 글이 바로 서게 한다.
    const flipped = new Float32Array(matrix)
    flipped[4] = -flipped[4]
    flipped[5] = -flipped[5]
    flipped[6] = -flipped[6]
    item.el.style.transform = 'translate(-50%,-50%) ' + css(flipped)
    if (Math.abs(alpha - item.alpha) > 0.004) {
      item.el.style.setProperty('--o', alpha.toFixed(3))
      item.alpha = alpha
    }
  }

  private flag(selector: string, name: string, on: boolean) {
    const key = selector + '|' + name
    if (this.flags.get(key) === on) return
    this.flags.set(key, on)
    let found = this.queried.get(selector)
    if (!found) {
      found = [...this.el.querySelectorAll<HTMLElement>(selector)]
      this.queried.set(selector, found)
    }
    for (const node of found) node.classList.toggle(name, on)
  }
}
