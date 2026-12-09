// 무대의 대본. 무대는 하나고 장면은 넷이다: ① 직접 묻고 답함 → ② 여럿 → ③ 양 끝 암호화와 비밀값 차단 → ④ 사람 결정과 합의문.
// progress(0..3)가 카메라와 판의 자리를 정하고, 장면마다의 시각(times)이 그 장면 안의 일을 정한다.
// 모두 시간의 함수라서 어느 시각이든 바로 그릴 수 있다(모션을 끄면 장면마다 고른 한 시각을 그린다).
// 물체는 세션 창 둘(나, 동료)과 작은 창 셋, 그 둘을 잇는 가는 선이다. 글이 가면 선을 타고 말풍선 하나가 건너간다.
// 내 AI의 말풍선은 희고, 상대 AI의 말풍선은 산호색이다(제품 아이콘의 두 말풍선).
// 물체마다 깊이가 다르다: 바닥의 큰 말풍선 외곽선(-120), 창 뒤의 그림자(-55), 동료 창(-16), 내 창(+16), 선의 가운데(+50쯤), 질문 창과 합의문(+110).
// 그래서 카메라가 돌면(포인터, 기기의 기울기) 서로 어긋나 보인다.
// 배치는 넷이다. wide · low: 두 창이 좌우로 마주 본다. row: 작은 창 둘이 좌우로 마주 본다(눕힌 휴대폰).
// compact: 작은 창 둘을 위아래로 쌓는다(세운 휴대폰). 이때만 선이 세로다.
import type { Curve } from './ink'
import { bezier, clamp, easeInOut, easeOut, lerp, mix3, smooth, win, type V3 } from './math'
import type { Camera, Frame, Layout, Pose, Scene } from './stage'


export const SHOW = {
  /** 장면마다 한 바퀴의 길이(초). */
  loops: [8, 10, 11, 13],
  /** 모션을 껐을 때 그리는 시각. 캡슐이 떠 있지 않은 때를 골랐다. */
  stills: [6.2, 8.4, 7.6, 10],
}

/** 두 점을 잇는 휜 길. lift는 가운데를 옮기는 만큼. */
const arc = (a: V3, b: V3, lift: V3 = [0, 0, 0]): Curve => ({ p0: a, p1: [(a[0] + b[0]) / 2 + lift[0], (a[1] + b[1]) / 2 + lift[1], (a[2] + b[2]) / 2 + lift[2]], p2: b })
const reverse = (curve: Curve): Curve => ({ p0: curve.p2, p1: curve.p1, p2: curve.p0 })
const during = (t: number, from: number, length = 0.6) => t >= from && t < from + length

/** 누구의 글인지. plain: 내 AI의 것(흰 말풍선). peer: 상대 AI의 것(산호색 말풍선). cipher: 암호문. warn: 막힌 글. */
type Kind = 'plain' | 'peer' | 'cipher' | 'warn'
/** 말풍선을 놓는 자리. 선이 가로면 선 위의 점 바로 위에 놓는다. 선이 세로면(위아래로 쌓은 배치) 점의 옆에 놓는다: 내 글은 오른쪽, 상대의 글은 왼쪽. */
const beside = (f: Frame, kind: Kind) => (f.layout === 'compact' ? (kind === 'peer' ? ({ side: 'left', dx: -11 } as const) : ({ side: 'right', dx: 11 } as const)) : {})
/** 글 하나가 선을 건너간다. 양 끝에서는 흐려진다(창 가장자리에서 툭 튀어나오지 않게). label을 주면 말풍선이 함께 간다. */
function fly(f: Frame, curve: Curve, t: number, start: number, duration: number, power = 1, label = '', kind: Kind = 'plain') {
  const u = (t - start) / duration
  if (u <= 0 || u >= 1 || power <= 0.01) return
  const head = easeInOut(u)
  const alpha = power * clamp(Math.min(u / 0.08, (1 - u) / 0.08))
  f.capsule({ ...curve, head, alpha, kind })
  if (label) f.tag({ at: bezier(curve.p0, curve.p1, curve.p2, head), text: label, alpha, kind, ...beside(f, kind) })
}

/** 판 안의 줄을 켜고 끈다. on에 없는 줄은 끈다. */
function lines(f: Frame, name: string, keys: readonly string[], on: Record<string, boolean>) {
  for (const key of keys) f.set(`[data-obj="${name}"] [data-ln="${key}"]`, 'on', !!on[key])
}
const ME = ['d-prompt', 'd-sent', 'd-got', 'g-prompt', 'g-sent', 'g-some', 'g-all', 'e-sent', 'e-draft', 'e-blocked', 'h-ask', 'h-decided', 'h-saved'] as const
const PEER = ['idle', 'd-got', 'd-sent', 'g-got', 'g-sent', 'e-got', 'h-wait', 'h-decided', 'h-saved'] as const
const MINI = ['read', 'done'] as const
const CIPHERS = ['9f3a c17e 04bd', '6b0d 2e91 f7a4', 'c44f 80a3 5d1b']

type Chapter = { camera: Camera; cast: Record<string, Pose> }
const NAMES = ['m1', 'm2', 'm3', 'me', 'peer'] as const
/** 두 창의 깊이. 내 창은 조금 앞에, 동료 창은 조금 뒤에 둔다. 크기 차이는 5% 안쪽이다(대등한 두 세션으로 보여야 한다). */
const NEAR = 16

/** 장면마다 카메라와 창의 자리. 창의 크기는 CSS가 정하고(배치마다 다르다), 자리는 그 크기에서 셈한다.
    sw, sh: 세션 창의 크기. mh: 작은 창의 높이. roomW, roomH: 무대의 크기(세계 px). */
function chapters(layout: Layout, sw: number, sh: number, mh: number, roomW: number, roomH: number): Chapter[] {
  if (layout === 'compact') {
    // 좁은 무대: 두 판을 위아래로 엇갈려 쌓는다. 케이블은 세로로 내려간다.
    // 무대가 높으면(긴 휴대폰) 그만큼 두 판을 벌려 케이블을 길게 둔다.
    const dy = clamp((roomH - sh) / 2 - 12, sh / 2 + 34, sh / 2 + 92)
    // ② 여럿: 작은 판 셋 · 나 · 동료를 세 층으로 쌓는다. 무대가 낮으면 카메라를 조금 물리고, 높으면 층 사이를 벌린다.
    // 작은 판은 뒤로 물리지 않는다: 그만큼 글자가 작아져서 읽히지 않는다.
    const tier = mh + 12
    const zoom = clamp(roomH / (2 * sh + tier + 108), 0.86, 1)
    const gap = clamp((roomH / zoom - 2 * sh - tier - 16) / 2, 22, 64)
    const meY = (sh - tier) / 2
    const miniY = meY + sh / 2 + gap + tier / 2
    // 두 창은 좌우로 엇갈린다. 무대가 넓으면 38까지, 좁으면(320px 휴대폰) 6까지. 창은 판의 가장자리에서 7px 넘게 떨어진다.
    // 내 창은 앞에 있어서 5%쯤 크게 보인다. 그만큼을 미리 빼고, 두 창을 오른쪽으로 4만큼 옮겨 좌우 여백을 맞춘다.
    const sx = clamp((roomW - sw * 1.07 - 28) / 2, 6, 38)
    const ox = 4
    const mx = Math.min(112, (roomW - 96) / 2 - 8)
    const minis = { m1: { pos: [-mx, miniY - 6, 0] as V3, yaw: 0.05 }, m2: { pos: [0, miniY + 6, -24] as V3 }, m3: { pos: [mx, miniY - 6, 0] as V3, yaw: -0.05 } }
    const gone = (x: number): Pose => ({ pos: [x, miniY + 44, -260], alpha: 0 })
    const away = { m1: gone(-mx), m2: gone(0), m3: gone(mx) }
    return [
      { camera: { target: [0, 0, 0], yaw: 0, pitch: 0.05, zoom: 1 }, cast: { me: { pos: [ox - sx, dy, NEAR], yaw: 0.07 }, peer: { pos: [ox + sx, -dy, -NEAR], yaw: -0.07 }, ...away } },
      { camera: { target: [0, 0, 0], yaw: 0, pitch: 0.06, zoom }, cast: { me: { pos: [ox - sx, meY, NEAR], yaw: 0.06 }, peer: { pos: [ox + sx, meY - sh - gap, -NEAR], yaw: -0.06 }, ...minis } },
      { camera: { target: [0, 6, 0], yaw: -0.03, pitch: 0.05, zoom: 1 }, cast: { me: { pos: [ox - sx, dy, NEAR], yaw: 0.08 }, peer: { pos: [ox + sx, -dy, -NEAR], yaw: -0.07 }, ...away } },
      { camera: { target: [0, 0, 0], yaw: 0.02, pitch: 0.06, zoom: 0.94 }, cast: { me: { pos: [ox - sx, dy + 26, -50 + NEAR], yaw: 0.07 }, peer: { pos: [ox + sx, -dy - 26, -50 - NEAR], yaw: -0.07 }, ...away } },
    ]
  }
  // 두 창이 좌우로 마주 본다. 크기는 창 너비(400, 300, 292)에 맞춰 줄인다.
  const k = sw / 400
  const near = NEAR * k
  const dx = sw / 2 + (layout === 'wide' ? 125 : layout === 'low' ? 92 : 40)
  // 눕힌 휴대폰(row)은 무대가 아주 낮다. 카메라를 덜 내려 본다.
  const look = layout === 'row' ? -22 : -40
  // 창이 안쪽으로 돌아선 각. 눕힌 휴대폰에서는 덜 돌린다: 바깥 모서리가 앞으로 나와 커지면서 판 밖으로 나간다.
  const turn = layout === 'row' ? 0.09 : 0.15
  // ② 작은 판 셋은 두 판의 위쪽에 놓는다. 가운데 것이 조금 더 높고 멀다.
  const lift = -58 * k + sh / 2 + 34 * k + mh / 2
  const m1: Pose = { pos: [-dx * 0.86, lift, -70 * k], yaw: 0.08 }
  const m2: Pose = { pos: [0, lift + 34 * k, -130 * k] }
  const m3: Pose = { pos: [dx * 0.86, lift, -70 * k], yaw: -0.08 }
  const gone = (pose: Pose): Pose => ({ pos: [pose.pos[0], pose.pos[1] + 50 * k, pose.pos[2] - 220 * k], yaw: pose.yaw, alpha: 0 })
  const away = { m1: gone(m1), m2: gone(m2), m3: gone(m3) }
  return [
    { camera: { target: [0, look * k, 0], yaw: 0, pitch: 0.09, zoom: 1 }, cast: { me: { pos: [-dx, 0, near], yaw: turn }, peer: { pos: [dx, 0, -near], yaw: -turn }, ...away } },
    { camera: { target: [0, 26 * k, -20 * k], yaw: 0, pitch: 0.13, zoom: 0.88 }, cast: { me: { pos: [-dx, -58 * k, 60 * k + near], yaw: turn }, peer: { pos: [dx, -58 * k, 60 * k - near], yaw: -turn }, m1, m2, m3 } },
    { camera: { target: [-dx * 0.12, -2 * k, 0], yaw: -0.04, pitch: 0.07, zoom: layout === 'row' ? 1 : 1.04 }, cast: { me: { pos: [-dx, 0, near], yaw: turn + 0.02 }, peer: { pos: [dx, 0, -near], yaw: -turn }, ...away } },
    { camera: { target: [0, 4 * k, 0], yaw: 0.02, pitch: 0.09, zoom: 0.97 }, cast: { me: { pos: [-dx - 14 * k, -6 * k, -30 * k + near], yaw: turn + 0.01 }, peer: { pos: [dx + 14 * k, -6 * k, -30 * k - near], yaw: -turn - 0.01 }, ...away } },
  ]
}

const blend = (a: Pose, b: Pose, s: number): Pose => ({
  pos: mix3(a.pos, b.pos, s),
  yaw: lerp(a.yaw ?? 0, b.yaw ?? 0, s),
  pitch: lerp(a.pitch ?? 0, b.pitch ?? 0, s),
  scale: lerp(a.scale ?? 1, b.scale ?? 1, s),
  alpha: lerp(a.alpha ?? 1, b.alpha ?? 1, s),
})

export const show: Scene = (f, progress) => {
  // stacked: 두 판을 위아래로 쌓은 배치. small: 판이 작은 배치(쌓은 것과 눕힌 것). 질문 창과 합의문이 두 판을 덮는다.
  const stacked = f.layout === 'compact'
  const row = f.layout === 'row'
  const small = stacked || row
  const { w: sw, h: sh } = f.size('me')
  const k = stacked ? 1 : (sw || 400) / 400
  const all = chapters(f.layout, sw || 400, sh || 190, f.size('m1').h || 50, f.room.w, f.room.h)
  const p = clamp(progress, 0, 3)
  const index = Math.min(2, Math.floor(p))
  const s = smooth(0.16, 0.84, p - index)
  const from = all[index], to = all[index + 1]
  // 장면마다의 세기. 그 장면에만 있는 것(질문 창, 합의문, 캡슐)은 이 값으로 나타나고 사라진다.
  // 카메라가 그 장면에 얼마나 와 있는지(스크롤)와 그 장면이 켜져 있는지(시간)를 곱한다.
  const w = [0, 1, 2, 3].map(i => (1 - smooth(0.2, 0.62, Math.abs(p - i))) * f.live[i])
  const now = f.now
  const [t0, t1, t2, t3] = f.times
  // 무대가 처음 나타날 때: 판이 아래에서 올라오고, 그다음 케이블이 자란다
  const rise = easeOut(f.intro / 0.7)
  const rise2 = easeOut((f.intro - 0.12) / 0.7)
  const grown = easeInOut((f.intro - 0.45) / 0.55)

  f.camera({
    target: mix3(from.camera.target, to.camera.target, s),
    yaw: lerp(from.camera.yaw, to.camera.yaw, s),
    pitch: lerp(from.camera.pitch, to.camera.pitch, s),
    zoom: lerp(from.camera.zoom, to.camera.zoom, s),
  })
  const cast: Record<string, Pose> = {}
  for (const name of NAMES) cast[name] = blend(from.cast[name], to.cast[name], s)
  // ④ 질문 창과 합의문이 올라와 있는 동안
  const paperUp = win(t3, 5.5, 12.3, 0.5) * w[3]
  const askUp = win(t3, 0.4, 4.0, 0.4) * w[3]
  // 판이 작은 배치에서는 질문 창과 합의문이 두 판을 덮는다. 그동안 두 판과 케이블은 옅게 물러난다.
  // 어중간하게 흐리면 어두운 판이 탁한 회색이 된다. 그래서 확실히 옅게 한다.
  const back = 1 - Math.max(paperUp, askUp) * (small ? 0.84 : 0)
  // 넓은 배치에서는 물러나지 않는다. 합의문이 올라오면 두 판이 옆으로 한 걸음 비켜 자리를 내준다.
  const aside = small ? 0 : paperUp * (f.layout === 'wide' ? 56 : 40) * k
  cast.me.alpha = (cast.me.alpha ?? 1) * back * rise
  cast.peer.alpha = (cast.peer.alpha ?? 1) * back * rise2
  cast.me.pos = [cast.me.pos[0] - aside, cast.me.pos[1] - (1 - rise) * 22, cast.me.pos[2]]
  cast.peer.pos = [cast.peer.pos[0] + aside, cast.peer.pos[1] - (1 - rise2) * 22, cast.peer.pos[2]]
  for (const name of NAMES) f.place(name, cast[name])

  // 창 뒤의 그림자: 창보다 55 뒤에 떠 있다. 카메라가 돌면 창과 어긋난다.
  f.place('shade-me', { pos: [cast.me.pos[0] + 6 * k, cast.me.pos[1] - 9 * k, cast.me.pos[2] - 55 * k], yaw: cast.me.yaw, alpha: back * rise })
  f.place('shade-peer', { pos: [cast.peer.pos[0] + 6 * k, cast.peer.pos[1] - 9 * k, cast.peer.pos[2] - 55 * k], yaw: cast.peer.yaw, alpha: back * rise2 })
  // 바닥의 큰 말풍선 외곽선 둘(제품 아이콘의 모양). 장면이 바뀌어도 제자리에 있다. 가장 뒤에 있어서 가장 많이 어긋난다.
  const far = -120 * (stacked ? 1 : k)
  const ghost: [V3, V3] = stacked ? [[-52, 74, far], [52, -80, far]] : row ? [[-150, 16, far], [150, -22, far]] : [[-176 * k, 58 * k, far], [176 * k, -66 * k, far]]
  f.place('ghost-a', { pos: ghost[0], alpha: rise })
  f.place('ghost-b', { pos: ghost[1], alpha: rise2 })

  // ── 선: 두 창을 잇는 가는 선 하나. 양 끝은 창에 붙어 있고, 가운데는 앞으로 나와 있다 ──
  // 가운데를 100만큼 앞으로 당긴다(곡선의 가운데는 그 절반쯤 나온다). 말풍선이 창보다 앞에서 지나간다.
  const main: Curve = stacked ? arc(f.point('me', 0.42, -1), f.point('peer', -0.42, 1), [-26, 0, 100]) : arc(f.point('me', 1, -0.46), f.point('peer', -1, -0.46), [0, -50 * k, 100 * k])
  const ZONE: [number, number] = [0.3, 0.7]
  f.cable({ ...main, zone: ZONE, zoneAlpha: w[2], alpha: back, to: grown })

  // ── ① 직접: 질문이 가고 답이 온다 ──
  if (w[0] > 0.01) {
    fly(f, main, t0, 0.9, 1.15, w[0], f.word('ask'))
    fly(f, reverse(main), t0, 3.4, 1.15, w[0], f.word('answer'), 'peer')
  }

  // ── ② 여럿: 넷에게 묻고, 답이 하나씩 돌아온다 ──
  const answersAt = [3.0, 4.0, 6.4, 5.0] // 동료, m1, m2, m3
  if (w[1] > 0.01) {
    const g = w[1]
    const links: Curve[] = stacked
      ? [arc(f.point('me', -0.5, 1), f.point('m1', 0.1, -1), [-14, 0, 10]), arc(f.point('me', 0.1, 1), f.point('m2', -0.2, -1), [-10, 0, 0]), arc(f.point('me', 0.7, 1), f.point('m3', -0.3, -1), [6, 8, 0])]
      : [arc(f.point('me', -0.5, 1), f.point('m1', -0.1, -1), [-18 * k, 0, 10 * k]), arc(f.point('me', 0.5, 1), f.point('m2', -0.5, -1), [-12 * k, 24 * k, 0]), arc(f.point('me', 0.86, 1), f.point('m3', -0.7, -1), [0, 34 * k, 0])]
    for (const link of links) f.cable({ ...link, width: 1.8, alpha: 0.92 * g })
    // 그룹 안의 다른 연결(서로 다 이어져 있다): 옅은 선으로만
    if (!stacked) {
      f.cable({ ...arc(f.point('peer', 0.5, 1), f.point('m3', 0.3, -1), [16 * k, 0, 0]), kind: 'faint', alpha: 0.9 * g })
      f.cable({ ...arc(f.point('m1', 1, 0.1), f.point('m2', -1, -0.3), [0, 10 * k, 0]), kind: 'faint', alpha: 0.9 * g })
      f.cable({ ...arc(f.point('m2', 1, -0.3), f.point('m3', -1, 0.1), [0, 10 * k, 0]), kind: 'faint', alpha: 0.9 * g })
    }
    const paths = [main, ...links]
    for (let i = 0; i < 4; i++) {
      fly(f, paths[i], t1, 0.9, 1.2, g, i === 0 ? f.word('askAll') : '')
      fly(f, reverse(paths[i]), t1, answersAt[i], 0.95, g, f.word('answer'), 'peer')
    }
  }

  // ── ③ 암호화: 가운데 구간에서는 암호문만 보인다. 비밀값이 든 글은 떠나지 못한다 ──
  if (w[2] > 0.01) {
    const e = w[2]
    const u = (t2 - 0.5) / 2.2
    if (u > 0 && u < 1) {
      const head = easeInOut(u)
      const inside = head > ZONE[0] + 0.03 && head < ZONE[1] + 0.05
      const alpha = e * clamp(Math.min(u / 0.08, (1 - u) / 0.08))
      f.capsule({ ...main, head, alpha, kind: inside ? 'cipher' : 'plain', skip: ZONE })
      f.tag({ at: bezier(main.p0, main.p1, main.p2, head), text: inside ? CIPHERS[Math.floor(t2 * 2.4) % CIPHERS.length].slice(0, row ? 9 : 14) : f.word('ask'), alpha, kind: inside ? 'cipher' : 'plain', ...beside(f, 'plain') })
    }
    // 구간이 무엇인지 한 줄. 선이 가로면 가운데 아래에, 세로면 말풍선의 반대쪽(왼쪽)에 짧게 적는다.
    const middle = bezier(main.p0, main.p1, main.p2, 0.5)
    if (stacked) f.tag({ at: middle, text: f.word('noteShort'), alpha: e, kind: 'note', side: 'left', dx: -14 })
    else f.tag({ at: middle, text: f.word(row ? 'noteShort' : 'note'), alpha: e, kind: 'note', dy: 30 })
    // 비밀값: 선에 들어서자마자 멈추고 되돌아온다
    const v = (t2 - 5.2) / 1.0
    if (v > 0 && v < 1) {
      const head = 0.14 * (v < 0.5 ? easeOut(v / 0.5) : 1 - easeInOut((v - 0.5) / 0.5))
      const alpha = e * clamp(Math.min(v / 0.1, (1 - v) / 0.12))
      f.capsule({ ...main, head: Math.max(0.03, head), alpha, kind: 'warn' })
      f.tag({ at: bezier(main.p0, main.p1, main.p2, Math.max(0.03, head)), text: f.word('blocked'), alpha, kind: 'warn', ...beside(f, 'warn') })
    }
  }

  // ── ④ 결정과 합의문 ──
  if (w[3] > 0.01) fly(f, main, t3, 4.0, 1.15, w[3], f.word('decide'))
  const askIn = easeOut((t3 - 0.4) / 0.6)
  const askOut = smooth(3.6, 4.0, t3)
  f.place('ask', {
    pos: stacked
      ? [0, lerp(-24, 4, askIn) - askOut * 14, lerp(60, 120, askIn)]
      : row
        ? [cast.me.pos[0] + 56, lerp(-22, -8, askIn) - askOut * 10, lerp(40, 96, askIn)]
        : [cast.me.pos[0] + 96 * k, cast.me.pos[1] + lerp(-96, -70, askIn) * k - askOut * 16 * k, cast.me.pos[2] + lerp(40, 110, askIn) * k],
    yaw: stacked ? 0.02 : 0.1,
    pitch: -0.03,
    scale: lerp(0.9, 1, askIn),
    alpha: askUp,
  })
  // 사람이 고르고(1.9초), 확인 줄이 뜬다(2.4초). 창은 3.6초부터 닫힌다. 확인 줄을 읽을 틈이 1초 넘게 있다.
  f.set('[data-obj="ask"] [data-opt="1"]', 'pick', t3 >= 1.9)
  f.set('[data-obj="ask"]', 'sent', t3 >= 2.4)
  const paperIn = easeOut((t3 - 5.5) / 0.7)
  f.place('paper', {
    pos: stacked ? [0, lerp(-30, 0, paperIn), lerp(60, 130, paperIn)] : [0, lerp(-24, row ? 2 : 12, paperIn) * k, lerp(60, f.layout === 'wide' ? 110 : 84, paperIn) * k],
    yaw: -0.03,
    pitch: -0.03,
    scale: lerp(0.92, 1, paperIn),
    alpha: paperUp,
  })
  for (let line = 0; line < 4; line++) f.set(`[data-obj="paper"] .paper-rows > div:nth-child(${line + 1})`, 'on', t3 >= 6.4 + line * 0.45)

  // ── 판 안의 글: 지금 장면의 것만 ──
  const me: Record<string, boolean> = {}
  const peer: Record<string, boolean> = {}
  // 장면이 막 바뀌었으면 글을 잠깐 비웠다가 새 장면의 글을 쌓는다
  let wipe = f.live[now] < 0.5
  let meBusy = false, peerBusy = false
  if (now === 0) {
    me['d-prompt'] = t0 >= 0.25
    me['d-sent'] = t0 >= 0.9
    me['d-got'] = t0 >= 4.55
    peer['d-got'] = t0 >= 2.05
    peer['d-sent'] = t0 >= 3.4
    peerBusy = t0 >= 2.05 && t0 < 3.4
    wipe ||= t0 >= 7.4
  } else if (now === 1) {
    me['g-prompt'] = t1 >= 0.3
    me['g-sent'] = t1 >= 0.9
    me['g-some'] = t1 >= 5.95 && t1 < 7.35
    me['g-all'] = t1 >= 7.35
    peer['g-got'] = t1 >= 2.1
    peer['g-sent'] = t1 >= 3.0
    peerBusy = t1 >= 2.1 && t1 < 3.0
    wipe ||= t1 >= 9.4
  } else if (now === 2) {
    me['e-sent'] = t2 >= 0.5
    me['e-draft'] = t2 >= 4.2
    me['e-blocked'] = t2 >= 5.55
    peer['e-got'] = t2 >= 2.7
    wipe ||= t2 >= 10.4
  } else {
    me['h-ask'] = t3 >= 0.4
    me['h-decided'] = t3 >= 3.6
    me['h-saved'] = t3 >= 9.0
    peer['h-wait'] = t3 >= 0.9
    peer['h-decided'] = t3 >= 5.15
    peer['h-saved'] = t3 >= 9.0
    meBusy = t3 >= 0.4 && t3 < 3.6
    wipe ||= t3 >= 12.4
  }
  // 동료 쪽은 받은 것이 없을 때 「듣는 중」 한 줄을 보인다. 빈 창은 꺼진 화면처럼 보인다.
  peer.idle = !Object.values(peer).some(Boolean)
  // 동료의 AI가 답을 쓰는 동안: 동료 창 위에 산호색 말풍선에 점 셋(제품 아이콘의 그 풍선)
  if (peerBusy && f.moving) f.tag({ at: f.point('peer', stacked ? 0.7 : -0.52, 1), text: '•••', kind: 'typing', alpha: w[now] * back, dy: 5 })
  lines(f, 'me', ME, me)
  lines(f, 'peer', PEER, peer)
  const minis = ['m1', 'm2', 'm3']
  for (let i = 0; i < 3; i++) {
    const at = answersAt[i + 1]
    lines(f, minis[i], MINI, { read: now === 1 && t1 >= 2.1 && t1 < at, done: now === 1 && t1 >= at })
    f.set(`[data-obj="${minis[i]}"]`, 'is-busy', now === 1 && t1 >= 2.1 && t1 < at)
    f.set(`[data-obj="${minis[i]}"]`, 'is-done', now === 1 && t1 >= at)
  }
  f.set('[data-obj="me"]', 'wipe', f.moving && wipe)
  f.set('[data-obj="peer"]', 'wipe', f.moving && wipe)
  f.set('[data-obj="me"]', 'is-busy', meBusy)
  f.set('[data-obj="peer"]', 'is-busy', peerBusy)
  // 글이 닿으면 창의 테두리가 한 번 켜진다
  f.set('[data-obj="peer"]', 'hit', f.moving && ((now === 0 && during(t0, 2.05)) || (now === 1 && during(t1, 2.1)) || (now === 2 && during(t2, 2.7)) || (now === 3 && during(t3, 5.15))))
  f.set('[data-obj="me"]', 'hit', f.moving && ((now === 0 && during(t0, 4.55)) || (now === 1 && (during(t1, 3.95) || during(t1, 4.95) || during(t1, 5.95) || during(t1, 7.35)))))
  f.set('[data-obj="me"]', 'deny', f.moving && now === 2 && during(t2, 5.55, 0.45))
}
