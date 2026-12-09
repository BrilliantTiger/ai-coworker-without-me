// 선을 그리는 층. 3D 곡선(2차 베지어)을 같은 카메라로 화면에 투영해 SVG 선으로 그린다.
// 두 세션을 잇는 선은 DOM 세계 아래의 SVG에 그린다. 그래서 창 뒤로 들어가는 것처럼 보인다.
// 선을 타고 가는 점은 DOM 세계 위의 SVG에, 말풍선은 그 위의 DOM 층에 그린다.
// SVG라서 어느 배율에서도 선명하고, 색은 CSS 값을 그대로 따른다.
import { bezier, type M4, type V3 } from './math'

const NS = 'http://www.w3.org/2000/svg'
const STEPS = 26

export type Curve = { p0: V3; p1: V3; p2: V3 }
/** 선. zone은 곡선 위의 한 구간(0..1)을 점선으로 바꾼다(암호문만 지나가는 구간). */
export type Cable = Curve & { kind?: 'main' | 'faint'; alpha?: number; width?: number; zone?: [number, number]; zoneAlpha?: number; /** 곡선의 어디까지 그릴지(0..1). 처음 나타날 때 선이 자라는 데 쓴다. */ to?: number }
/** 선을 타고 가는 글의 자리. head는 지금 자리(0..1). 떠난 곳부터 head까지의 선이 밝아지고, head에 점이 찍힌다.
    skip은 밝히지 않을 구간이다(점선 구간을 덮지 않는다). kind는 누구의 글인지다: plain은 내 것(흰색), peer는 상대의 것(산호색). */
export type Capsule = Curve & { head: number; alpha?: number; kind?: 'plain' | 'peer' | 'cipher' | 'warn'; skip?: [number, number] }
/** 말풍선. 세계의 한 점에 화면 크기 그대로 놓는다. dx, dy는 화면에서 옮기는 px.
    side를 주면 점의 위가 아니라 옆에(같은 높이에) 놓는다. 그때 dx는 점에서 풍선의 가까운 끝까지다.
    kind: plain 내 글(흰 풍선), peer 상대의 글(산호색 풍선), cipher 암호문, warn 막힌 글, note 풍선 없는 설명 한 줄, typing 쓰는 중(점 셋). */
export type Tag = { at: V3; text: string; alpha?: number; kind?: 'plain' | 'peer' | 'cipher' | 'warn' | 'note' | 'typing'; dx?: number; dy?: number; side?: 'left' | 'right' }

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
    /** 곡선의 a..b 구간을 path 글자로 만든다. */
    const trace = (c: Curve, a = 0, b = 1) => {
      let d = ''
      const n = Math.max(2, Math.ceil(STEPS * (b - a)))
      for (let i = 0; i <= n; i++) {
        const [x, y, w] = project(bezier(c.p0, c.p1, c.p2, a + ((b - a) * i) / n))
        if (i === n >> 1) scale = focal / w
        d += (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1)
      }
      return d
    }

    this.backPaths.begin()
    for (const c of this.cables) {
      const alpha = c.alpha ?? 1
      if (alpha < 0.01 || (c.to ?? 1) < 0.02) continue
      const d = trace(c, 0, c.to ?? 1)
      if (c.kind === 'faint') {
        this.backPaths.next('c-faint', d, Math.max(1, 1.2 * scale), alpha)
        continue
      }
      const width = Math.max(1.5, (c.width ?? 2.2) * scale)
      this.backPaths.next('c-core', d, width, alpha)
      const zoneAlpha = c.zoneAlpha ?? 1
      if (c.zone && zoneAlpha > 0.01) {
        // 점선 구간: 아래의 선을 판의 색으로 지우고 그 위에 점선을 긋는다
        const zone = trace(c, c.zone[0], c.zone[1])
        this.backPaths.next('c-gap', zone, width + 2.5, alpha * zoneAlpha).style.strokeLinecap = 'butt'
        this.backPaths.next('c-zone', zone, Math.max(1.4, width * 0.8), alpha * zoneAlpha, `${(1.6 * scale).toFixed(1)} ${(6 * scale).toFixed(1)}`)
      }
    }
    // 글이 지나간 구간은 밝아진다. 같은 층에 그려서 창 뒤로 들어간다.
    for (const k of this.capsules) {
      const alpha = k.alpha ?? 1
      if (alpha < 0.01 || k.kind === 'warn') continue
      const cls = k.kind === 'peer' ? 'c-trail is-peer' : 'c-trail'
      const width = Math.max(1.8, 2.6 * scale)
      const head = Math.max(0.002, k.head)
      if (!k.skip || head <= k.skip[0]) this.backPaths.next(cls, trace(k, 0, head), width, alpha * 0.92)
      else {
        this.backPaths.next(cls, trace(k, 0, k.skip[0]), width, alpha * 0.92)
        if (head > k.skip[1]) this.backPaths.next(cls, trace(k, k.skip[1], head), width, alpha * 0.92)
      }
    }
    this.backPaths.end()

    // 글이 지금 있는 자리의 점
    this.frontPaths.begin()
    for (const k of this.capsules) {
      const alpha = k.alpha ?? 1
      if (alpha < 0.01) continue
      const [x, y, w] = project(bezier(k.p0, k.p1, k.p2, Math.max(0.002, k.head)))
      const size = Math.max(4.5, (6 * focal) / w)
      this.frontPaths.next('k-dot' + (k.kind && k.kind !== 'plain' ? ' is-' + k.kind : ''), `M${x.toFixed(1)} ${y.toFixed(1)}l0.01 0`, size, alpha)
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
      // 풍선의 각진 모서리가 선 위의 점을 가리킨다. 내 글은 점의 오른쪽 위에, 상대의 글은 왼쪽 위에 놓는다.
      let anchor: string
      let dx = tag.dx ?? 0
      let dy = tag.dy
      if (tag.side === 'right') anchor = 'translate(0, -50%)'
      else if (tag.side === 'left') anchor = 'translate(-100%, -50%)'
      else if (kind === 'note') anchor = 'translate(-50%, -100%)'
      else if (kind === 'peer' || kind === 'typing') {
        anchor = 'translate(-100%, -100%)'
        dx += 6
      } else {
        anchor = 'translate(0, -100%)'
        dx -= 6
      }
      dy ??= tag.side ? 0 : kind === 'note' ? -15 : -9
      slot.el.style.transform = `translate(${(x + dx).toFixed(1)}px, ${(y + dy).toFixed(1)}px) ${anchor}`
      const alpha = Math.round((tag.alpha ?? 1) * 100) / 100
      if (slot.alpha !== alpha) {
        slot.el.style.opacity = String(alpha)
        slot.alpha = alpha
      }
    }
  }
}
