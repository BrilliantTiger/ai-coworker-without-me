// 선을 그리는 층. 3D 곡선(2차 베지어)을 같은 카메라로 화면에 투영해 SVG 선으로 그린다.
// 케이블과 그 그림자는 DOM 세계 아래의 SVG에 그린다. 그래서 판 뒤로 들어가는 것처럼 보인다.
// 케이블을 타고 가는 캡슐은 DOM 세계 위의 SVG에, 꼬리표는 그 위의 DOM 층에 그린다.
// SVG라서 어느 배율에서도 선명하고, 색은 CSS 값(밝음/어두움)을 그대로 따른다.
import { bezier, type M4, type V3 } from './math'

const NS = 'http://www.w3.org/2000/svg'
const STEPS = 26

export type Curve = { p0: V3; p1: V3; p2: V3 }
/** 케이블. castY를 주면 그 높이의 바닥에 그림자를 떨군다. zone은 곡선 위의 한 구간(0..1)을 점선으로 바꾼다. */
export type Cable = Curve & { kind?: 'main' | 'faint'; alpha?: number; width?: number; castY?: number; zone?: [number, number]; zoneAlpha?: number; /** 곡선의 어디까지 그릴지(0..1). 처음 나타날 때 선이 자라는 데 쓴다. */ to?: number }
/** 케이블을 타고 가는 캡슐. head는 머리의 자리(0..1), tail은 길이. */
export type Capsule = Curve & { head: number; tail: number; alpha?: number; kind?: 'plain' | 'cipher' | 'warn' }
/** 꼬리표. 세계의 한 점 위에 화면 크기 그대로(12px) 놓는다. dx, dy는 화면에서 옮기는 px.
    side를 주면 점의 위가 아니라 옆에(같은 높이에) 놓는다. 그때 dx는 점에서 꼬리표의 가까운 끝까지다. */
export type Tag = { at: V3; text: string; alpha?: number; kind?: 'plain' | 'cipher' | 'warn' | 'note'; dx?: number; dy?: number; side?: 'left' | 'right' }

/** 쓰는 만큼만 만들어 두고 돌려 쓰는 path 묶음. */
class Paths {
  private items: SVGPathElement[] = []
  private used = 0
  constructor(private parent: SVGElement) {}
  begin() {
    this.used = 0
  }
  next(cls: string, d: string, width: number, alpha: number, dash = ''): SVGPathElement {
    let el = this.items[this.used]
    if (!el) {
      el = document.createElementNS(NS, 'path')
      this.parent.appendChild(el)
      this.items.push(el)
    }
    this.used++
    if (el.getAttribute('class') !== cls) el.setAttribute('class', cls)
    el.setAttribute('d', d)
    el.setAttribute('stroke-width', width.toFixed(2))
    el.setAttribute('opacity', alpha.toFixed(3))
    if ((el.getAttribute('stroke-dasharray') ?? '') !== dash) el.setAttribute('stroke-dasharray', dash)
    if (el.hasAttribute('transform')) el.removeAttribute('transform')
    // 끝 모양은 CSS(.ink path)가 둥글게 정한다. 속성으로는 못 이긴다. 바꿀 때는 style로 바꾼다(flat).
    if (el.style.strokeLinecap) el.style.strokeLinecap = ''
    if (el.style.display === 'none') el.style.display = ''
    return el
  }
  end() {
    for (let i = this.used; i < this.items.length; i++) if (this.items[i].style.display !== 'none') this.items[i].style.display = 'none'
  }
}

export class Ink {
  private back: SVGSVGElement
  private front: SVGSVGElement
  private tagBox: HTMLElement
  private backPaths: Paths
  private frontPaths: Paths
  private tagEls: { el: HTMLElement; text: string; kind: string; alpha: number }[] = []
  private cables: Cable[] = []
  private capsules: Capsule[] = []
  private tags: Tag[] = []
  private w = 0
  private h = 0

  constructor(stage: HTMLElement, view: HTMLElement) {
    const make = (cls: string) => {
      const svg = document.createElementNS(NS, 'svg')
      svg.setAttribute('class', 'ink ' + cls)
      svg.setAttribute('aria-hidden', 'true')
      return svg
    }
    this.back = make('ink-back')
    this.front = make('ink-front')
    stage.insertBefore(this.back, view)
    view.after(this.front)
    this.tagBox = document.createElement('div')
    this.tagBox.className = 'stage-tags'
    this.front.after(this.tagBox)
    this.backPaths = new Paths(this.back)
    this.frontPaths = new Paths(this.front)
  }

  resize(w: number, h: number) {
    this.w = w
    this.h = h
    for (const svg of [this.back, this.front]) svg.setAttribute('viewBox', `0 0 ${w} ${h}`)
  }

  begin() {
    this.cables.length = 0
    this.capsules.length = 0
    this.tags.length = 0
  }
  cable(cable: Cable) {
    this.cables.push(cable)
  }
  capsule(capsule: Capsule) {
    this.capsules.push(capsule)
  }
  tag(tag: Tag) {
    this.tags.push(tag)
  }

  /** viewProj로 투영해 그린다. focal은 초점 거리(px): 그 거리의 물체가 제 크기로 보인다. */
  render(vp: M4, focal: number) {
    const W = this.w, H = this.h
    const project = (p: V3): [number, number, number] => {
      const x = vp[0] * p[0] + vp[4] * p[1] + vp[8] * p[2] + vp[12]
      const y = vp[1] * p[0] + vp[5] * p[1] + vp[9] * p[2] + vp[13]
      const w = vp[3] * p[0] + vp[7] * p[1] + vp[11] * p[2] + vp[15]
      return [((x / w) * 0.5 + 0.5) * W, (0.5 - (y / w) * 0.5) * H, w]
    }
    let scale = 1
    /** 곡선의 a..b 구간을 path 글자로 만든다. flatY를 주면 그 높이에 눌러 그린다(바닥 그림자). */
    const trace = (c: Curve, a = 0, b = 1, flatY?: number) => {
      let d = ''
      const n = Math.max(2, Math.ceil(STEPS * (b - a)))
      for (let i = 0; i <= n; i++) {
        const p = bezier(c.p0, c.p1, c.p2, a + ((b - a) * i) / n)
        if (flatY !== undefined) p[1] = flatY
        const [x, y, w] = project(p)
        if (i === n >> 1) scale = focal / w
        d += (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1)
      }
      return d
    }

    this.backPaths.begin()
    // 그림자를 먼저 모두 그린다. 그래야 케이블이 다른 케이블의 그림자에 덮이지 않는다.
    for (const c of this.cables) {
      const alpha = c.alpha ?? 1
      if (c.kind === 'faint' || c.castY === undefined || alpha < 0.01 || (c.to ?? 1) < 0.02) continue
      const d = trace(c, 0, c.to ?? 1, c.castY)
      this.backPaths.next('c-cast', d, 7 * scale, alpha)
    }
    for (const c of this.cables) {
      const alpha = c.alpha ?? 1
      if (alpha < 0.01 || (c.to ?? 1) < 0.02) continue
      const d = trace(c, 0, c.to ?? 1)
      if (c.kind === 'faint') {
        this.backPaths.next('c-faint', d, Math.max(1, 1.3 * scale), alpha)
        continue
      }
      const width = (c.width ?? 4.6) * scale
      this.backPaths.next('c-core', d, width, alpha)
      // 위쪽 가장자리의 밝은 줄: 무광 케이블의 둥근 느낌
      this.backPaths.next('c-hi', d, Math.max(0.8, width * 0.26), alpha * 0.75).setAttribute('transform', `translate(0 ${(-width * 0.24).toFixed(2)})`)
      const zoneAlpha = c.zoneAlpha ?? 1
      if (c.zone && zoneAlpha > 0.01) {
        const zone = trace(c, c.zone[0], c.zone[1])
        this.backPaths.next('c-gap', zone, width + 2.5, alpha * zoneAlpha).style.strokeLinecap = 'butt'
        this.backPaths.next('c-zone', zone, Math.max(1.2, width * 0.34), alpha * zoneAlpha, `${(2.2 * scale).toFixed(1)} ${(5.5 * scale).toFixed(1)}`)
      }
    }
    this.backPaths.end()

    this.frontPaths.begin()
    for (const k of this.capsules) {
      const alpha = k.alpha ?? 1
      if (alpha < 0.01) continue
      const d = trace(k, Math.max(0, k.head - k.tail), Math.max(0.002, k.head))
      this.frontPaths.next('k-rim', d, 14 * scale, alpha)
      // 암호문: 글자를 가린 막대처럼 잘게 끊는다(점 셋은 「불러오는 중」으로 읽힌다)
      if (k.kind === 'cipher') this.frontPaths.next('k-core', d, 8.5 * scale, alpha, `${(3.4 * scale).toFixed(1)} ${(2.4 * scale).toFixed(1)}`).style.strokeLinecap = 'butt'
      else this.frontPaths.next(k.kind === 'warn' ? 'k-warn' : 'k-core', d, 9.5 * scale, alpha)
    }
    this.frontPaths.end()

    for (let i = 0; i < Math.max(this.tags.length, this.tagEls.length); i++) {
      const tag = this.tags[i]
      let slot = this.tagEls[i]
      if (!tag) {
        if (slot.alpha !== 0) {
          slot.el.style.opacity = '0'
          slot.alpha = 0
        }
        continue
      }
      if (!slot) {
        const el = document.createElement('span')
        el.className = 'mtag'
        this.tagBox.appendChild(el)
        slot = { el, text: '', kind: '', alpha: 0 }
        this.tagEls.push(slot)
      }
      const kind = tag.kind ?? 'plain'
      if (slot.text !== tag.text) {
        slot.el.textContent = tag.text
        slot.text = tag.text
      }
      if (slot.kind !== kind) {
        slot.el.className = 'mtag' + (kind === 'plain' ? '' : ' is-' + kind)
        slot.kind = kind
      }
      const [x, y] = project(tag.at)
      const anchor = tag.side === 'right' ? 'translate(0, -50%)' : tag.side === 'left' ? 'translate(-100%, -50%)' : 'translate(-50%, -100%)'
      slot.el.style.transform = `translate(${(x + (tag.dx ?? 0)).toFixed(1)}px, ${(y + (tag.dy ?? (tag.side ? 0 : -15))).toFixed(1)}px) ${anchor}`
      const alpha = Math.round((tag.alpha ?? 1) * 100) / 100
      if (slot.alpha !== alpha) {
        slot.el.style.opacity = String(alpha)
        slot.alpha = alpha
      }
    }
  }
}
