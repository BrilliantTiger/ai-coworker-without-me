// 무대. DOM으로 만든 물체(세션 창, 카드)를 CSS 3D 공간에 세우고, 같은 카메라로 빛 레이어(WebGL2)를 겹쳐 그린다.
// 세계의 단위는 "초점 거리에서의 CSS px"다. 카메라에서 초점 거리만큼 떨어진 물체는 제 크기로 보인다.
// 글자는 모두 진짜 DOM이라 선명하고, 번역되고, WebGL이 없어도 남는다.
import { Light, type Beam, type Glow, type Packet } from './light'
import { css, lookAt, model, multiply, perspective, transform, type M4, type V3 } from './math'

export type Pose = { pos: V3; yaw?: number; pitch?: number; roll?: number; scale?: number; alpha?: number; blur?: number }
export type Camera = { target: V3; yaw: number; pitch: number; zoom: number }
export type Layout = 'wide' | 'compact'

/** 장면이 한 프레임에 쓰는 도구. 물체를 놓고, 빛을 더하고, 물체 안의 상태(class)를 바꾼다. */
export interface Frame {
  /** 장면 안에서 흐르는 시간(초). 모션을 끄면 장면이 고른 정지 시각이다. */
  time: number
  /** 멈추지 않고 흐르는 시계(초). 장면을 멈춰 둔 동안에도 숨 쉬듯 흔들리는 데 쓴다. */
  clock: number
  layout: Layout
  /** 움직임을 그리는 중인지. 꺼져 있으면 장면은 정지 화면을 그린다. */
  moving: boolean
  camera(camera: Camera): void
  place(name: string, pose: Pose): void
  /** 물체의 크기(세계 px). 놓인 크기(scale)는 곱하지 않은 값이다. */
  size(name: string): { w: number; h: number }
  /** 놓인 물체 위의 한 점(세계 좌표). x, y는 -1..1(가운데가 0, 오른쪽과 위가 +). out은 겉으로 띄우는 거리. */
  point(name: string, x: number, y: number, out?: number): V3
  beam(beam: Beam): void
  packet(packet: Packet): void
  glow(glow: Glow): void
  /** 물체나 그 안의 요소에 class를 켜고 끈다. 바뀔 때만 DOM을 건드린다. */
  set(selector: string, name: string, on: boolean): void
  /** 요소의 글을 바꾼다. 바뀔 때만. */
  text(selector: string, value: string): void
  /** 요소의 CSS 값을 바꾼다. 바뀔 때만. */
  css(selector: string, property: string, value: string): void
  /** 빛 레이어가 켜져 있는지. 꺼져 있으면 장면이 CSS 선을 대신 놓는다. */
  light: boolean
}

export type Scene = (frame: Frame, progress: number) => void

const FOCAL = 2.0 // 초점 거리 = 무대 높이의 2배(세로 시야각 약 28도). 과하게 휘지 않는 원근이다.

export class Stage {
  private world: HTMLElement
  private view: HTMLElement
  private objects = new Map<string, { el: HTMLElement; w: number; h: number; pose: Pose | null; matrix: M4 | null; shown: boolean; alpha: number; blur: number }>()
  private queried = new Map<string, HTMLElement[]>()
  private flags = new Map<string, boolean>()
  private texts = new Map<string, string>()
  private light: Light | null = null
  private width = 0
  private height = 0
  private ratio = 1
  private cam: Camera = { target: [0, 0, 0], yaw: 0, pitch: 0, zoom: 1 }
  private sway: [number, number] = [0, 0]
  private pointer: [number, number] = [0, 0]
  private placed = new Set<string>()
  layout: Layout = 'wide'
  fit = 1
  /** 화면에 보이는지. 보이지 않으면 그리지 않는다. */
  visible = false
  /** 빛 레이어가 느려서 껐는지. */
  dimmed = false

  constructor(
    public el: HTMLElement,
    private scene: Scene,
    private design: Record<Layout, [number, number]>,
  ) {
    this.view = el.querySelector<HTMLElement>('.stage-view')!
    this.world = el.querySelector<HTMLElement>('.world')!
    for (const node of el.querySelectorAll<HTMLElement>('[data-obj]')) {
      this.objects.set(node.dataset.obj!, { el: node, w: 0, h: 0, pose: null, matrix: null, shown: false, alpha: -1, blur: -1 })
    }
    const canvas = el.querySelector<HTMLCanvasElement>('canvas.stage-light')
    if (canvas) {
      try {
        this.light = new Light(canvas)
        el.classList.add('has-light')
      } catch {
        this.light = null
      }
    }
    new ResizeObserver(() => this.measure()).observe(el)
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
    }
  }

  /** 무대와 물체의 크기를 다시 잰다. 글이 바뀌어 물체 크기가 달라졌을 때도 부른다. */
  measure() {
    this.width = this.el.clientWidth
    this.height = this.el.clientHeight
    if (!this.width || !this.height) return
    // data-force-layout: 넓이와 상관없이 배치를 정한다(공유 그림을 뽑을 때 쓴다).
    this.layout = (this.el.dataset.forceLayout as Layout) || (this.width < 560 ? 'compact' : 'wide')
    this.el.dataset.layout = this.layout
    const [dw, dh] = this.design[this.layout]
    // 큰 화면에서도 물체가 제 크기의 1.15배를 넘지 않게 한다(글자가 흐려지고 무대가 넘친다).
    this.fit = Math.min(this.width / dw, this.height / dh, Number(this.el.dataset.maxFit) || 1.15)
    for (const item of this.objects.values()) {
      item.w = item.el.offsetWidth
      item.h = item.el.offsetHeight
    }
    this.ratio = Math.min(devicePixelRatio || 1, this.dimmed ? 1 : 2)
    this.light?.resize(this.width, this.height, this.ratio)
  }

  /** 한 프레임을 그린다. time은 장면의 시각(초), progress는 스크롤 진행도, clock은 멈추지 않는 시계다. */
  draw(time: number, progress: number, moving: boolean, clock = time) {
    if (!this.width || !this.height) return
    const focal = this.height * FOCAL
    this.placed.clear()
    const beams: Beam[] = []
    const packets: Packet[] = []
    const glows: Glow[] = []
    const frame: Frame = {
      time,
      clock,
      layout: this.layout,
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
      beam: beam => void beams.push(beam),
      packet: packet => void packets.push(packet),
      glow: glow => void glows.push(glow),
      set: (selector, name, on) => this.flag(selector, name, on),
      text: (selector, value) => this.write(selector, value),
      css: (selector, property, value) => this.style(selector, property, value),
      light: this.hasLight,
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

    // 카메라. 포인터를 따라 아주 조금 돌고(넓은 화면), 가만히 있어도 숨 쉬듯 조금 흔들린다.
    const cam = this.cam
    if (moving) {
      const k = 1 - Math.exp(-0.08)
      this.sway[0] += (this.pointer[0] - this.sway[0]) * k
      this.sway[1] += (this.pointer[1] - this.sway[1]) * k
    } else {
      this.sway = [0, 0]
    }
    const drift = moving ? 1 : 0
    const yaw = cam.yaw + this.sway[0] * 0.05 + Math.sin(clock * 0.23) * 0.018 * drift
    const pitch = cam.pitch + this.sway[1] * 0.03 + Math.sin(clock * 0.31 + 1.3) * 0.01 * drift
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

    if (this.light && !this.dimmed) {
      const proj = perspective((2 * focal) / this.height, this.width / this.height, focal * 0.05, focal * 12)
      for (const beam of beams) this.light.beam(beam)
      for (const packet of packets) this.light.packet(packet)
      for (const glow of glows) this.light.glow(glow)
      this.light.render(view, proj, multiply(proj, view), clock, focal, this.ratio)
    }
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
    const blur = Math.round((pose.blur ?? 0) * 2) / 2
    if (blur !== item.blur) {
      item.el.style.setProperty('--blur', blur + 'px')
      item.blur = blur
    }
  }

  private nodes(selector: string): HTMLElement[] {
    let found = this.queried.get(selector)
    if (!found) {
      found = [...this.el.querySelectorAll<HTMLElement>(selector)]
      this.queried.set(selector, found)
    }
    return found
  }

  private flag(selector: string, name: string, on: boolean) {
    const key = selector + '|' + name
    if (this.flags.get(key) === on) return
    this.flags.set(key, on)
    for (const node of this.nodes(selector)) node.classList.toggle(name, on)
  }

  private write(selector: string, value: string) {
    if (this.texts.get(selector) === value) return
    this.texts.set(selector, value)
    for (const node of this.nodes(selector)) node.textContent = value
  }

  private style(selector: string, property: string, value: string) {
    const key = selector + '|' + property
    if (this.texts.get(key) === value) return
    this.texts.set(key, value)
    for (const node of this.nodes(selector)) node.style.setProperty(property, value)
  }

  /** 빛 레이어를 끈다(느린 기기). DOM 세계는 그대로 있다. */
  dim() {
    this.dimmed = true
    this.el.classList.remove('has-light')
    this.el.classList.add('no-light')
  }
  get hasLight() {
    return !!this.light && !this.dimmed
  }
}
