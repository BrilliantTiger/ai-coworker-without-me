// 무대가 쓰는 작은 수학. 행렬은 WebGL과 CSS matrix3d()가 함께 쓰는 열 우선(column-major) 16칸이다.
export type V3 = [number, number, number]
export type M4 = Float32Array

export const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x))
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t
/** a에서 0, b에서 1이 되는 매끄러운 계단. a > b면 거꾸로 간다. */
export const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}
/** [a, b] 동안 켜지는 창. 양 끝에서 fade 초만큼 서서히 뜨고 진다. */
export const win = (t: number, a: number, b: number, fade = 0.3) => smooth(a, a + fade, t) * (1 - smooth(b - fade, b, t))
export const easeOut = (t: number) => 1 - Math.pow(1 - clamp(t), 3)
export const easeInOut = (t: number) => {
  t = clamp(t)
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
}

export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s]
export const mix3 = (a: V3, b: V3, t: number): V3 => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]
export const length = (a: V3) => Math.hypot(a[0], a[1], a[2])
export const normalize = (a: V3): V3 => {
  const l = length(a) || 1
  return [a[0] / l, a[1] / l, a[2] / l]
}
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

/** 2차 베지어 곡선 위의 점. */
export const bezier = (p0: V3, p1: V3, p2: V3, t: number): V3 => {
  const u = 1 - t
  return [u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1], u * u * p0[2] + 2 * u * t * p1[2] + t * t * p2[2]]
}

export const identity = (): M4 => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])

/** 원근 투영. f는 초점 거리(= 1 / tan(세로 시야각 / 2)). */
export function perspective(f: number, aspect: number, near: number, far: number): M4 {
  const m = new Float32Array(16)
  m[0] = f / aspect
  m[5] = f
  m[10] = (far + near) / (near - far)
  m[11] = -1
  m[14] = (2 * far * near) / (near - far)
  return m
}

export function lookAt(eye: V3, target: V3, up: V3 = [0, 1, 0]): M4 {
  const z = normalize(sub(eye, target))
  const x = normalize(cross(up, z))
  const y = cross(z, x)
  const m = new Float32Array(16)
  m[0] = x[0]
  m[1] = y[0]
  m[2] = z[0]
  m[4] = x[1]
  m[5] = y[1]
  m[6] = z[1]
  m[8] = x[2]
  m[9] = y[2]
  m[10] = z[2]
  m[12] = -(x[0] * eye[0] + x[1] * eye[1] + x[2] * eye[2])
  m[13] = -(y[0] * eye[0] + y[1] * eye[1] + y[2] * eye[2])
  m[14] = -(z[0] * eye[0] + z[1] * eye[1] + z[2] * eye[2])
  m[15] = 1
  return m
}

export function multiply(a: M4, b: M4): M4 {
  const m = new Float32Array(16)
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) m[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3]
  return m
}

/** 물체의 자리: 옮기기 · Y축 돌리기(yaw) · X축 돌리기(pitch) · Z축 돌리기(roll) · 크기. 각도는 라디안. */
export function model(pos: V3, yaw = 0, pitch = 0, roll = 0, s = 1): M4 {
  const cy = Math.cos(yaw), sy = Math.sin(yaw)
  const cx = Math.cos(pitch), sx = Math.sin(pitch)
  const cz = Math.cos(roll), sz = Math.sin(roll)
  // R = Ry · Rx · Rz
  const m = new Float32Array(16)
  m[0] = (cy * cz + sy * sx * sz) * s
  m[1] = cx * sz * s
  m[2] = (-sy * cz + cy * sx * sz) * s
  m[4] = (-cy * sz + sy * sx * cz) * s
  m[5] = cx * cz * s
  m[6] = (sy * sz + cy * sx * cz) * s
  m[8] = sy * cx * s
  m[9] = -sx * s
  m[10] = cy * cx * s
  m[12] = pos[0]
  m[13] = pos[1]
  m[14] = pos[2]
  m[15] = 1
  return m
}

/** 행렬로 점을 옮긴다(w로 나누지 않는다). */
export const transform = (m: M4, p: V3): V3 => [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]]

/** CSS matrix3d() 글자. 아주 작은 수는 0으로 적는다(지수 표기를 받지 않는 브라우저가 있다). */
export function css(m: M4): string {
  let out = 'matrix3d('
  for (let i = 0; i < 16; i++) {
    const v = Math.abs(m[i]) < 1e-6 ? 0 : m[i]
    out += (i ? ',' : '') + (Number.isInteger(v) ? v : v.toFixed(6))
  }
  return out + ')'
}
