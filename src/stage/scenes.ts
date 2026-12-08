// 두 무대의 대본. 시간(초)과 스크롤 진행도를 받아 물체의 자리, 빛, 물체 안의 글 상태를 정한다.
// 모두 시간의 함수라서 어느 시각이든 바로 그릴 수 있다(모션을 끄면 장면마다 고른 한 시각을 그린다).
// 움직임의 말은 제품의 대화 화면과 같다: 글이 오가면 선을 따라 빛이 건너가고, 닿은 쪽에 고리가 한 번 퍼지고,
// 기다리는 선은 답할 쪽으로 점선이 천천히 흐른다.
import { bezier, clamp, easeInOut, easeOut, lerp, mix3, smooth, win, type V3 } from './math'
import type { Frame, Pose, Scene } from './stage'

const ASK: V3 = [0.557, 0.667, 1.0]
const ANSWER: V3 = [0.435, 0.831, 0.608]
const DECIDE: V3 = [0.91, 0.72, 0.353]
const AGREE: V3 = [0.725, 0.635, 1.0]
const WARN: V3 = [1.0, 0.5, 0.46]
const LINE: V3 = [0.5, 0.56, 0.92]
const GREY: V3 = [0.72, 0.75, 0.82]
const FLAT = -Math.PI / 2

type Path = { p0: V3; p1: V3; p2: V3 }
/** 두 점을 잇는 휜 길. lift는 가운데를 들어 올리는 만큼. */
const arc = (a: V3, b: V3, lift: V3 = [0, 0, 0]): Path => ({ p0: a, p1: [(a[0] + b[0]) / 2 + lift[0], (a[1] + b[1]) / 2 + lift[1], (a[2] + b[2]) / 2 + lift[2]], p2: b })
const reverse = (path: Path): Path => ({ p0: path.p2, p1: path.p1, p2: path.p0 })

/** 빛 패킷 하나가 길을 건너간다. 닿으면 꼬리가 머리를 따라잡으며 사라진다. */
function fly(f: Frame, path: Path, t: number, start: number, duration: number, color: V3, power = 1, cipher = 0, stop = 1) {
  const u = (t - start) / duration
  if (u <= 0 || u >= 1.3 || power <= 0.01) return
  const head = easeInOut(Math.min(u, 1)) * stop
  const fade = u > 1 ? 1 - (u - 1) / 0.3 : Math.min(1, u * 8)
  const tail = Math.max(0.02, (u > 1 ? 0.42 * (1 - (u - 1) / 0.3) : Math.min(0.42, head)) * (stop < 1 ? 0.6 : 1))
  f.packet({ ...path, color, alpha: power * fade, head, tail, cipher, width: 19 })
  let glow = color
  if (cipher > 0) glow = mix3(color, GREY, smooth(0.5 - cipher, 0.5 - cipher * 0.7, head) * smooth(0.5 + cipher, 0.5 + cipher * 0.7, head))
  f.glow({ pos: bezier(path.p0, path.p1, path.p2, head), size: 22, color: glow, alpha: 0.8 * power * fade })
}

/** 닿은 자리가 한 번 환해진다. 고리는 창의 테두리(DOM)에서 퍼진다. */
function ripple(f: Frame, at: V3, t: number, start: number, color: V3, power = 1) {
  const u = (t - start) / 0.7
  if (u <= 0 || u >= 1 || power <= 0.01) return
  f.glow({ pos: at, size: 26 + 26 * easeOut(u), color, alpha: (1 - u) * (1 - u) * 0.55 * power })
}

/** 물체의 상태 줄 가운데 하나만 켠다. */
function status(f: Frame, name: string, keys: readonly string[], now: string) {
  for (const key of keys) f.set(`[data-obj="${name}"] [data-st="${key}"]`, 'on', key === now)
}
const during = (t: number, from: number, length = 0.8) => t >= from && t < from + length

function floor(f: Frame, y: number, shades: [string, V3, number][]) {
  f.place('floor', { pos: [0, y, -20], pitch: FLAT })
  for (const [name, at, alpha] of shades) f.place(name, { pos: [at[0], y + 1, at[2]], pitch: FLAT, alpha })
}

/** 빛 레이어가 없을 때 두 점 사이에 놓는 CSS 선. */
function wire(f: Frame, a: V3, b: V3, show: boolean) {
  if (!show) return
  const dx = b[0] - a[0], dy = b[1] - a[1]
  f.css('[data-obj="wire"]', '--len', Math.hypot(dx, dy).toFixed(1) + 'px')
  f.place('wire', { pos: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], roll: Math.atan2(dy, dx) })
}

// ───── 첫 화면: 질문 → 답 → 사람 결정 → 합의문 ─────
export const HERO = {
  loop: 12.5,
  /** 박자가 시작하는 시각. */
  beats: [0, 3.3, 5.6, 9.25],
  /** 박자를 눌러 멈췄을 때 보여 주는 시각. */
  holds: [2.7, 5.1, 7.65, 11.2],
  /** 모션을 껐을 때 그리는 시각. */
  still: 7.65,
}
const ME_HERO = ['prompt', 'idle', 'sent', 'got', 'ask', 'decided', 'saved'] as const
const PEER_HERO = ['idle', 'got', 'sent', 'wait', 'decided', 'saved'] as const

export const hero: Scene = (f, away) => {
  const t = f.time
  const wide = f.layout === 'wide'
  const bob = (phase: number) => (f.moving ? Math.sin(f.clock * 0.9 + phase) * 2.5 : 0)
  const deciding = win(t, 5.6, 8.4, 0.45)
  // 카메라는 이야기를 따라 조금만 움직인다: 결정 카드가 뜨면 위를, 합의문이 놓이면 아래를 본다.
  const docs = smooth(9.9, 10.4, t) * (1 - smooth(12.0, 12.45, t))
  // 첫 화면을 내려 보내는 동안(away 0→1)에는 카메라가 위로 올라가며 내려다본다. 무대가 평면이 아니라는 것이 여기서 드러난다.
  const lift = f.moving ? away : 0
  f.camera(
    wide
      ? { target: [0, -6 + deciding * 62 - docs * 34, 0], yaw: -0.02 + deciding * 0.05 - lift * 0.1, pitch: 0.08 + lift * 0.34, zoom: 1.05 - lift * 0.1 }
      : { target: [0, 2, 0], yaw: -lift * 0.08, pitch: 0.06 + lift * 0.3, zoom: 1 - lift * 0.08 },
  )

  const me: Pose = wide ? { pos: [-198, 4 + bob(0), 0], yaw: 0.3 } : { pos: [-58, 62 + bob(0), 20], yaw: 0.13, alpha: 1 - deciding * 0.45 }
  const peer: Pose = wide ? { pos: [198, 4 + bob(2.1), 0], yaw: -0.3 } : { pos: [58, -58 + bob(2.1), -30], yaw: -0.13, alpha: 1 - deciding * 0.45 }
  f.place('me', me)
  f.place('peer', peer)
  floor(f, wide ? -178 : -150, [
    ['shade-me', me.pos, 0.9],
    ['shade-peer', peer.pos, 0.9],
  ])

  // 글 상태
  const life = t < 12.1
  f.set('[data-obj="me"] [data-pr="ask"]', 'on', true)
  status(f, 'me', ME_HERO, !life ? 'saved' : t < 0.9 ? (wide ? 'idle' : 'prompt') : t < 4.3 ? 'sent' : t < 5.6 ? 'got' : t < 7.9 ? 'ask' : t < 10.2 ? 'decided' : 'saved')
  status(f, 'peer', PEER_HERO, t < 1.9 ? 'idle' : t < 3.3 ? 'got' : t < 5.6 ? 'sent' : t < 9.0 ? 'wait' : t < 10.2 ? 'decided' : 'saved')
  f.set('[data-obj="peer"]', 'hit-ask', during(t, 1.9))
  f.set('[data-obj="me"]', 'hit-answer', during(t, 4.3))
  f.set('[data-obj="peer"]', 'hit-decide', during(t, 9.0))
  f.set('[data-obj="peer"]', 'hit-agree', during(t, 10.05))
  f.set('[data-obj="me"]', 'hit-agree', during(t, 10.05))

  // 광선과 패킷
  const a = wide ? f.point('me', 1, 0.08) : f.point('me', 1, -0.1)
  const b = wide ? f.point('peer', -1, 0.08) : f.point('peer', 0.1, 1)
  const path: Path = wide ? arc(a, b, [0, 30, 30]) : { p0: a, p1: [b[0] + 6, a[1] + 4, (a[2] + b[2]) / 2 + 26], p2: b }
  const waitingPeer = t >= 1.9 && t < 3.3
  const waitingMe = t >= 5.6 && t < 8.0
  // 좁은 무대에서는 결정 카드가 광선 위에 온다. 그동안 광선을 낮춘다.
  f.beam({ ...path, color: LINE, alpha: 0.55 * (wide ? 1 : 1 - deciding * 0.9), dashes: waitingPeer || waitingMe ? 9 : 0, flow: waitingPeer ? 0.55 : -0.55 })
  wire(f, a, b, !f.light)
  fly(f, path, t, 0.9, 1.0, ASK)
  ripple(f, b, t, 1.9, ASK)
  fly(f, reverse(path), t, 3.3, 1.0, ANSWER)
  ripple(f, a, t, 4.3, ANSWER)
  fly(f, path, t, 8.0, 1.0, DECIDE)
  ripple(f, b, t, 9.0, DECIDE)
  fly(f, path, t, 9.25, 0.8, AGREE)
  ripple(f, b, t, 10.05, AGREE)

  // 결정 카드: 내 창 위로 떠오르고, ①이 골라지면 내려간다
  const rise = easeOut((t - 5.6) / 0.6)
  const sink = smooth(7.9, 8.4, t)
  f.place('decide', {
    pos: wide ? [lerp(-190, -136, rise), lerp(100, 170, rise) - sink * 26, lerp(40, 120, rise)] : [lerp(-30, 4, rise), lerp(40, 8, rise) - sink * 14, lerp(60, 130, rise)],
    yaw: wide ? 0.16 : 0.04,
    pitch: -0.04,
    scale: lerp(0.86, 1, rise),
    alpha: deciding,
  })
  f.set('[data-obj="decide"] [data-opt="1"]', 'pick', t >= 7.4 && t < 8.6)

  // 합의문: 두 창 아래에 하나씩 내려앉는다
  const drop = (1 - easeOut((t - 9.9) / 0.6)) * 14
  if (wide) {
    f.place('doc-me', { pos: [-176, -104 + drop, 46], yaw: 0.16, alpha: docs })
    f.place('doc-peer', { pos: [176, -104 + drop, 46], yaw: -0.16, alpha: docs })
  } else {
    f.place('doc-me', { pos: [-86, 8 + drop, 50], yaw: 0.13, alpha: docs })
    f.place('doc-peer', { pos: [86, -112 + drop, 0], yaw: -0.13, alpha: docs })
  }
}

// ───── 원리: 그룹 → 양 끝 암호화 → 결정과 합의문 ─────
export const STORY = {
  loops: [9.5, 11, 13],
  stills: [6.4, 8.2, 9.6],
}
const ME_STORY = ['idle', 'g-prompt', 'g-sent', 'g-some', 'g-all', 'e-sent', 'e-draft', 'e-blocked', 'd-ask', 'd-decided', 'd-saved'] as const
const PEER_STORY = ['idle', 'read', 'done', 'e-got', 'd-wait', 'd-decided', 'd-saved'] as const
const MINI = ['idle', 'read', 'done'] as const
const CIPHERS = ['9f3a c17e 04bd e2a8 51c0', '6b0d 2e91 f7a4 138c d05e', 'c44f 80a3 5d1b e96c 27f8']

type Cast = Record<string, Pose>
type Chapter = { camera: { target: V3; yaw: number; pitch: number; zoom: number }; cast: Cast; floor: number }

function chapters(wide: boolean): Chapter[] {
  if (wide)
    return [
      {
        camera: { target: [0, 6, -30], yaw: 0, pitch: 0.17, zoom: 0.9 },
        floor: -206,
        cast: {
          me: { pos: [-196, -84, 110], yaw: 0.3 },
          peer: { pos: [196, -84, 110], yaw: -0.3 },
          m1: { pos: [-196, 100, -130], yaw: 0.2 },
          m2: { pos: [0, 162, -240], yaw: 0 },
          m3: { pos: [196, 100, -130], yaw: -0.2 },
        },
      },
      {
        camera: { target: [0, 8, 0], yaw: -0.07, pitch: 0.05, zoom: 1 },
        floor: -170,
        cast: {
          me: { pos: [-232, 8, 0], yaw: 0.4 },
          peer: { pos: [232, 8, 0], yaw: -0.4 },
          m1: { pos: [-300, 190, -330], yaw: 0.2, alpha: 0 },
          m2: { pos: [0, 250, -420], yaw: 0, alpha: 0 },
          m3: { pos: [300, 190, -330], yaw: -0.2, alpha: 0 },
        },
      },
      {
        camera: { target: [0, 14, 0], yaw: 0.03, pitch: 0.09, zoom: 0.97 },
        floor: -214,
        cast: {
          me: { pos: [-226, -110, -30], yaw: 0.34 },
          peer: { pos: [226, -110, -30], yaw: -0.34 },
          m1: { pos: [-300, 190, -330], yaw: 0.2, alpha: 0 },
          m2: { pos: [0, 250, -420], yaw: 0, alpha: 0 },
          m3: { pos: [300, 190, -330], yaw: -0.2, alpha: 0 },
        },
      },
    ]
  return [
    {
      camera: { target: [0, 4, -20], yaw: 0, pitch: 0.15, zoom: 0.98 },
      floor: -150,
      cast: {
        me: { pos: [-97, -84, 60], yaw: 0.18, scale: 0.9 },
        peer: { pos: [97, -84, 60], yaw: -0.18, scale: 0.9 },
        m1: { pos: [-118, 34, -90], yaw: 0.16 },
        m2: { pos: [0, 94, -170], yaw: 0 },
        m3: { pos: [118, 34, -90], yaw: -0.16 },
      },
    },
    {
      camera: { target: [0, 0, 0], yaw: -0.04, pitch: 0.05, zoom: 1 },
      floor: -150,
      cast: {
        me: { pos: [-84, 84, 0], yaw: 0.14 },
        peer: { pos: [84, -86, 0], yaw: -0.14 },
        m1: { pos: [-150, 120, -260], yaw: 0.16, alpha: 0 },
        m2: { pos: [0, 170, -320], yaw: 0, alpha: 0 },
        m3: { pos: [150, 120, -260], yaw: -0.16, alpha: 0 },
      },
    },
    {
      camera: { target: [0, 0, 0], yaw: 0.02, pitch: 0.07, zoom: 1 },
      floor: -152,
      cast: {
        me: { pos: [-96, -98, -20], yaw: 0.16 },
        peer: { pos: [96, -98, -20], yaw: -0.16 },
        m1: { pos: [-150, 120, -260], yaw: 0.16, alpha: 0 },
        m2: { pos: [0, 170, -320], yaw: 0, alpha: 0 },
        m3: { pos: [150, 120, -260], yaw: -0.16, alpha: 0 },
      },
    },
  ]
}

const blend = (a: Pose, b: Pose, s: number): Pose => ({
  pos: mix3(a.pos, b.pos, s),
  yaw: lerp(a.yaw ?? 0, b.yaw ?? 0, s),
  pitch: lerp(a.pitch ?? 0, b.pitch ?? 0, s),
  scale: lerp(a.scale ?? 1, b.scale ?? 1, s),
  alpha: lerp(a.alpha ?? 1, b.alpha ?? 1, s),
})

export const story: Scene = (f, progress) => {
  const wide = f.layout === 'wide'
  const all = chapters(wide)
  const p = clamp(progress, 0, 2)
  const index = Math.min(1, Math.floor(p))
  const s = smooth(0.18, 0.82, p - index)
  const from = all[index], to = all[index + 1]
  // 장마다의 세기. 그 장에만 있는 것(카드, 패킷)은 이 값으로 나타나고 사라진다.
  const w = [0, 1, 2].map(i => 1 - smooth(0.22, 0.6, Math.abs(p - i)))
  const now = w.indexOf(Math.max(...w))
  // 모션을 껐으면 지금 장은 받은 시각(정지 화면의 시각)을, 다른 장은 제 정지 시각을 쓴다.
  const time = (i: number) => (f.moving ? f.time % STORY.loops[i] : i === now ? f.time : STORY.stills[i])
  const bob = (phase: number) => (f.moving ? Math.sin(f.time * 0.9 + phase) * 2.5 : 0)

  f.camera({
    target: mix3(from.camera.target, to.camera.target, s),
    yaw: lerp(from.camera.yaw, to.camera.yaw, s),
    pitch: lerp(from.camera.pitch, to.camera.pitch, s),
    zoom: lerp(from.camera.zoom, to.camera.zoom, s),
  })
  const cast: Cast = {}
  let phase = 0
  for (const name of ['me', 'peer', 'm1', 'm2', 'm3']) {
    const pose = blend(from.cast[name], to.cast[name], s)
    pose.pos = [pose.pos[0], pose.pos[1] + bob(phase), pose.pos[2]]
    phase += 1.7
    cast[name] = pose
  }
  // 큰 카드가 앞에 있는 동안 창은 한 걸음 물러난다
  const t2 = time(2)
  const cardUp = Math.max(win(t2, 0.4, 4.8, 0.5), win(t2, 6.2, 12.4, 0.6)) * w[2]
  cast.me.alpha = (cast.me.alpha ?? 1) * (1 - cardUp * (wide ? 0.25 : 0.5))
  cast.peer.alpha = (cast.peer.alpha ?? 1) * (1 - cardUp * (wide ? 0.25 : 0.5))
  for (const name of ['m1', 'm2', 'm3', 'me', 'peer']) f.place(name, cast[name])
  floor(f, lerp(from.floor, to.floor, s), [
    ['shade-me', cast.me.pos, 0.9],
    ['shade-peer', cast.peer.pos, 0.9],
  ])

  // ── 1장: 한 명, 몇 명, 전체 ──
  const t0 = time(0)
  const others = ['peer', 'm1', 'm3', 'm2']
  const answersAt = [3.0, 3.9, 5.0, 7.0]
  const meTop = (x: number) => f.point('me', x, 1)
  const links: Path[] = [
    arc(f.point('me', 1, 0.1), f.point('peer', -1, 0.1), [0, 22, 30]),
    arc(meTop(-0.5), f.point('m1', -0.2, -1), [-26, 0, 0]),
    arc(meTop(0.72), f.point('m3', -0.6, -1), [-10, 30, 0]),
    arc(meTop(0.2), f.point('m2', -0.3, -1), [-30, 10, 0]),
  ]
  if (w[0] > 0.01) {
    const k = w[0]
    for (let i = 0; i < 4; i++) {
      const waiting = t0 >= 1.9 && t0 < answersAt[i]
      f.beam({ ...links[i], color: LINE, alpha: 0.5 * k * (i === 0 ? 1 : 0.9), dashes: waiting ? 8 : 0, flow: 0.5 })
      fly(f, links[i], t0, 0.8 + i * 0.1, 1.05, ASK, k)
      ripple(f, links[i].p2, t0, 1.85 + i * 0.1, ASK, k * 0.8)
      fly(f, reverse(links[i]), t0, answersAt[i], 0.9, ANSWER, k)
    }
    // 그룹 안의 다른 연결(서로 다 이어져 있다): 옅은 선으로만
    const mesh: [string, string, V3][] = [
      ['peer', 'm3', [20, 0, 0]],
      ['m1', 'm2', [-10, 14, 0]],
      ['m2', 'm3', [10, 14, 0]],
    ]
    for (const [x, y, lift] of mesh) {
      const pa = x === 'peer' ? f.point('peer', 0.5, 1) : f.point(x, x === 'm1' ? 0.6 : 1, x === 'm1' ? 1 : 0)
      const pb = y === 'm3' && x === 'peer' ? f.point('m3', 0.5, -1) : y === 'm2' ? f.point('m2', -1, 0) : f.point('m3', -0.6, 1)
      f.beam({ ...arc(pa, pb, lift), color: LINE, alpha: 0.2 * k, width: 7 })
    }
    for (let i = 0; i < 4; i++) ripple(f, f.point('me', [1, -0.5, 0.72, 0.2][i], i === 0 ? 0.1 : 1), t0, answersAt[i] + 0.9, ANSWER, k * 0.7)
  }
  // ── 2장: 양 끝에서만 읽는다 ──
  const t1 = time(1)
  const direct: Path = wide
    ? arc(f.point('me', 1, 0.05), f.point('peer', -1, 0.05), [0, 6, 34])
    : (() => {
        const a = f.point('me', 0.4, -1), b = f.point('peer', -0.4, 1)
        return arc(a, b, [0, 0, 30])
      })()
  if (w[1] > 0.01) {
    const k = w[1]
    f.beam({ ...direct, color: LINE, alpha: 0.6 * k })
    fly(f, direct, t1, 0.7, 1.9, ASK, k, 0.2)
    ripple(f, direct.p2, t1, 2.6, ASK, k)
    fly(f, reverse(direct), t1, 3.2, 1.9, ANSWER, k, 0.2)
    ripple(f, direct.p0, t1, 5.1, ANSWER, k)
    // 비밀값이 든 글은 떠나지 못한다: 조금 가다 멈추고 사라진다
    fly(f, direct, t1, 7.0, 0.7, WARN, k, 0, 0.16)
  }
  const mid = bezier(direct.p0, direct.p1, direct.p2, 0.5)
  const cipherOn = w[1] * (wide ? 1 : 1 - win(t1, 6.6, 10.6, 0.4))
  const strip: V3 = wide ? [mid[0], mid[1] + 112, mid[2] + 10] : [mid[0], mid[1], mid[2] + 50]
  f.place('cipher', { pos: strip, alpha: cipherOn, scale: lerp(0.92, 1, w[1]) })
  // 띠가 가리키는 자리: 광선의 한가운데
  if (wide && w[1] > 0.01) {
    f.beam({ p0: [strip[0], strip[1] - 34, strip[2]], p1: [mid[0], mid[1] + 40, mid[2]], p2: mid, color: GREY, alpha: 0.32 * w[1], width: 6 })
    f.glow({ pos: mid, size: 9, color: GREY, alpha: 0.5 * w[1] })
  }
  f.text('[data-cipher]', CIPHERS[Math.floor(((f.moving ? f.time : 0) + 0.3) / 2.6) % CIPHERS.length])
  f.set('[data-obj="me"]', 'deny', now === 1 && during(t1, 7.4, 0.9))

  // ── 3장: 결정은 사람이, 끝나면 합의문 ──
  if (w[2] > 0.01) {
    const k = w[2]
    const line: Path = arc(f.point('me', 1, 0.1), f.point('peer', -1, 0.1), [0, 20, 30])
    const waiting = t2 >= 0.4 && t2 < 4.2
    f.beam({ ...line, color: LINE, alpha: 0.5 * k, dashes: waiting ? 9 : 0, flow: -0.55 })
    fly(f, line, t2, 4.2, 1.0, DECIDE, k)
    ripple(f, line.p2, t2, 5.2, DECIDE, k)
    fly(f, line, t2, 5.9, 0.9, AGREE, k)
    ripple(f, line.p2, t2, 6.8, AGREE, k)
  }
  const cardIn = easeOut((t2 - 0.4) / 0.6)
  const cardOut = smooth(4.3, 4.85, t2)
  f.place('decide', {
    pos: wide ? [-70, lerp(40, 104, cardIn) - cardOut * 30, lerp(60, 150, cardIn)] : [0, lerp(-10, 44, cardIn) - cardOut * 20, lerp(40, 110, cardIn)],
    yaw: wide ? 0.1 : 0.02,
    pitch: -0.03,
    scale: lerp(0.88, 1, cardIn),
    alpha: win(t2, 0.4, 4.85, 0.45) * w[2],
  })
  f.set('[data-obj="decide"] [data-opt="1"]', 'pick', t2 >= 2.6)
  f.set('[data-obj="decide"]', 'sent', t2 >= 3.4)
  const docIn = easeOut((t2 - 6.2) / 0.7)
  f.place('agreement', {
    pos: wide ? [36, lerp(30, 84, docIn), lerp(50, 140, docIn)] : [0, lerp(-10, 44, docIn), lerp(40, 110, docIn)],
    yaw: wide ? -0.07 : -0.02,
    pitch: -0.03,
    scale: lerp(0.9, 1, docIn),
    alpha: win(t2, 6.2, 12.4, 0.5) * w[2],
  })
  for (let row = 0; row < 4; row++) f.set(`[data-obj="agreement"] .doc-rows > div:nth-child(${row + 1})`, 'on', t2 >= 6.7 + row * 0.45)
  const saved = smooth(8.8, 9.3, t2) * (1 - smooth(12.2, 12.8, t2)) * w[2]
  const drop = (1 - easeOut((t2 - 8.8) / 0.6)) * 12
  f.place('doc-me', { pos: [cast.me.pos[0], cast.me.pos[1] - (wide ? 104 : 70) + drop, cast.me.pos[2] + 40], yaw: cast.me.yaw, alpha: saved })
  f.place('doc-peer', { pos: [cast.peer.pos[0], cast.peer.pos[1] - (wide ? 104 : 70) + drop, cast.peer.pos[2] + 40], yaw: cast.peer.yaw, alpha: saved })

  // ── 창 안의 글: 지금 장의 것만 ──
  f.set('[data-obj="me"] [data-pr="group"]', 'on', wide && now === 0)
  f.set('[data-obj="me"] [data-pr="draft"]', 'on', wide && now === 1 && t1 >= 5.9)
  f.set('[data-obj="me"]', 'bare', wide && (now === 2 || (now === 1 && t1 < 5.9)))
  let meNow = 'idle', peerNow = 'idle'
  if (now === 0) {
    meNow = t0 < 0.8 ? (wide ? 'idle' : 'g-prompt') : t0 < 5.9 ? 'g-sent' : t0 < 7.9 ? 'g-some' : 'g-all'
    peerNow = t0 < 1.9 ? 'idle' : t0 < 3.0 ? 'read' : 'done'
  } else if (now === 1) {
    meNow = t1 < 0.7 ? 'idle' : t1 < 5.9 ? 'e-sent' : t1 < 7.45 ? (wide ? 'idle' : 'e-draft') : 'e-blocked'
    peerNow = t1 < 2.6 ? 'idle' : 'e-got'
  } else {
    meNow = t2 < 0.4 ? 'idle' : t2 < 4.2 ? 'd-ask' : t2 < 8.8 ? 'd-decided' : 'd-saved'
    peerNow = t2 < 0.4 ? 'idle' : t2 < 5.2 ? 'd-wait' : t2 < 8.8 ? 'd-decided' : 'd-saved'
  }
  status(f, 'me', ME_STORY, meNow)
  status(f, 'peer', PEER_STORY, peerNow)
  const minis = ['m1', 'm3', 'm2']
  for (let i = 0; i < 3; i++) status(f, minis[i], MINI, t0 < 1.95 + i * 0.1 ? 'idle' : t0 < answersAt[i + 1] ? 'read' : 'done')
  f.set('[data-obj="peer"]', 'hit-ask', (now === 0 && during(t0, 1.85)) || (now === 1 && during(t1, 2.6)))
  f.set('[data-obj="me"]', 'hit-answer', (now === 0 && (during(t0, 3.9) || during(t0, 4.8) || during(t0, 5.9) || during(t0, 7.9))) || (now === 1 && during(t1, 5.1)))
  f.set('[data-obj="peer"]', 'hit-decide', now === 2 && during(t2, 5.2))
  f.set('[data-obj="peer"]', 'hit-agree', now === 2 && during(t2, 6.8))
  wire(f, direct.p0, direct.p2, !f.light)
  void others
}
