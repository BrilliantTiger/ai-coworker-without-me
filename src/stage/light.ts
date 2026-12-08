// 빛 레이어. 슬랩 사이의 광선, 건너가는 빛 패킷과 꼬리, 닿았을 때 번지는 빛을 그린다. 배경은 움직이지 않는다(CSS가 그린다).
// 라이브러리 없이 WebGL2로 그린다. 캔버스는 투명하고 모든 빛은 더해지기만 한다(알파는 0으로 둔다).
// 카메라 행렬은 무대(stage.ts)가 계산해서 CSS 3D 세계와 똑같은 것을 넘겨준다.
import type { M4, V3 } from './math'

const SEGMENTS = 40
const MAX_RIBBONS = 48
const MAX_SPRITES = 64

const RIBBON_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aTS;      // 곡선 위의 자리(0..1), 옆(-1/+1)
layout(location=1) in vec4 iP0W;     // 시작점, 굵기(px)
layout(location=2) in vec4 iP1A;     // 조절점, 밝기
layout(location=3) in vec4 iP2M;     // 끝점, 종류(0 광선, 1 패킷)
layout(location=4) in vec4 iColH;    // 색, 패킷 머리의 자리
layout(location=5) in vec4 iPar;     // 꼬리 길이, 점선 수, 흐름 빠르기, 그려진 만큼(0..1)
uniform mat4 uVP;
uniform vec2 uRes;
uniform vec2 uScale;   // 초점 거리(기기 px), 화면 배율
out float vT; out float vU; out float vSide;
out vec4 vCol; out vec4 vPar; out float vMode; out float vHead;
vec3 bez(float t){ float u = 1.0 - t; return u*u*iP0W.xyz + 2.0*u*t*iP1A.xyz + t*t*iP2M.xyz; }
void main(){
  float mode = iP2M.w;
  float t = aTS.x;
  if (mode > 0.5) t = clamp(mix(iColH.w - iPar.x, iColH.w, aTS.x), 0.0, 1.0);
  vec4 c0 = uVP * vec4(bez(t), 1.0);
  vec4 ca = uVP * vec4(bez(max(t - 0.012, 0.0)), 1.0);
  vec4 cb = uVP * vec4(bez(min(t + 0.012, 1.0)), 1.0);
  vec2 d = (cb.xy / cb.w - ca.xy / ca.w) * uRes;
  float dl = length(d);
  vec2 dir = dl > 1e-5 ? d / dl : vec2(1.0, 0.0);
  vec2 nrm = vec2(-dir.y, dir.x);
  // 굵기는 거리에 따라 조금만 달라진다(가까우면 굵게). 초점 거리에서 1배다.
  float persp = clamp(uScale.x / max(c0.w, 1.0), 0.35, 2.2);
  vec2 off = nrm * aTS.y * iP0W.w * uScale.y * persp / uRes * 2.0;
  gl_Position = vec4(c0.xy + off * c0.w, c0.z, c0.w);
  vT = t; vU = aTS.x; vSide = aTS.y; vCol = vec4(iColH.rgb, iP1A.w); vPar = iPar; vMode = mode; vHead = iColH.w;
}`

const RIBBON_FS = `#version 300 es
precision highp float;
in float vT; in float vU; in float vSide;
in vec4 vCol; in vec4 vPar; in float vMode; in float vHead;
uniform float uTime;
out vec4 o;
void main(){
  float x = abs(vSide);
  float core = exp(-x * x * 26.0);
  float halo = exp(-x * x * 3.6);
  float a;
  vec3 col = vCol.rgb;
  if (vMode < 0.5) {
    // 광선: 가는 심지와 옅은 번짐. 양 끝은 슬랩에 닿으며 사라진다.
    float ends = smoothstep(0.0, 0.07, vT) * smoothstep(1.0, 0.93, vT);
    float grown = 1.0 - smoothstep(vPar.w - 0.04, vPar.w + 0.001, vT);
    float dash = 1.0;
    if (vPar.y > 0.5) {
      float f = fract(vT * vPar.y - uTime * vPar.z);
      dash = 0.3 + 0.7 * smoothstep(0.0, 0.12, f) * smoothstep(0.62, 0.48, f);
    }
    a = (core * 0.85 + halo * 0.16) * ends * grown * dash;
  } else {
    // 패킷: 머리가 밝고 꼬리로 갈수록 가늘고 흐려진다.
    float k = pow(vU, 2.2);
    float thin = mix(0.35, 1.0, vU);
    float c2 = exp(-x * x * 26.0 / (thin * thin));
    a = (c2 * 1.25 + halo * 0.42 * vU) * k;
    // 암호 구간(양 끝 암호화 장면): 가운데를 지나는 동안 색이 빠진다.
    if (vPar.y > 0.001) {
      float z = smoothstep(0.5 - vPar.y, 0.5 - vPar.y * 0.7, vT) * smoothstep(0.5 + vPar.y, 0.5 + vPar.y * 0.7, vT);
      col = mix(col, vec3(0.72, 0.75, 0.82), z);
    }
    col = mix(col, vec3(1.0), c2 * vU * 0.55);
  }
  o = vec4(col * a * vCol.a, 0.0);
}`

const SPRITE_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aCorner;
layout(location=1) in vec4 iPosS;    // 자리, 크기(세계 px)
layout(location=2) in vec4 iCol;     // 색, 밝기
layout(location=3) in vec4 iShape;   // 종류(0 점, 1 고리), 고리 반지름(0..1), 고리 굵기, 가로로 늘림
uniform mat4 uView; uniform mat4 uProj;
out vec2 vUv; out vec4 vCol; out vec4 vShape;
void main(){
  vec4 vc = uView * vec4(iPosS.xyz, 1.0);
  vc.xy += aCorner * iPosS.w * vec2(iShape.w, 1.0);
  gl_Position = uProj * vc;
  vUv = aCorner; vCol = iCol; vShape = iShape;
}`

const SPRITE_FS = `#version 300 es
precision highp float;
in vec2 vUv; in vec4 vCol; in vec4 vShape;
out vec4 o;
void main(){
  float r = length(vUv);
  float a;
  if (vShape.x < 0.5) {
    a = exp(-r * r * 5.5) - 0.004;
  } else {
    float d = (r - vShape.y) / max(vShape.z, 0.001);
    a = exp(-d * d) * smoothstep(1.0, 0.92, r);
  }
  a = max(a, 0.0);
  o = vec4(vCol.rgb * a * vCol.a, 0.0);
}`

function compile(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
  const make = (type: number, source: string) => {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) || 'shader')
    return shader
  }
  const program = gl.createProgram()!
  gl.attachShader(program, make(gl.VERTEX_SHADER, vs))
  gl.attachShader(program, make(gl.FRAGMENT_SHADER, fs))
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || 'link')
  return program
}

/** 한 번에 여러 개를 그리는 묶음. 꼭짓점은 함께 쓰고, 물체마다의 값은 프레임마다 다시 올린다. */
class Batch {
  data: Float32Array
  count = 0
  private vao: WebGLVertexArrayObject
  private buffer: WebGLBuffer
  constructor(
    private gl: WebGL2RenderingContext,
    vertices: Float32Array,
    private vertexCount: number,
    private stride: number,
    private max: number,
  ) {
    this.data = new Float32Array(stride * max)
    this.vao = gl.createVertexArray()!
    gl.bindVertexArray(this.vao)
    const shared = gl.createBuffer()!
    gl.bindBuffer(gl.ARRAY_BUFFER, shared)
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    this.buffer = gl.createBuffer()!
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer)
    gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW)
    for (let i = 0; i < stride / 4; i++) {
      gl.enableVertexAttribArray(1 + i)
      gl.vertexAttribPointer(1 + i, 4, gl.FLOAT, false, stride * 4, i * 16)
      gl.vertexAttribDivisor(1 + i, 1)
    }
    gl.bindVertexArray(null)
  }
  push(values: number[]) {
    if (this.count >= this.max) return
    this.data.set(values, this.count * this.stride)
    this.count++
  }
  draw() {
    if (!this.count) return
    const gl = this.gl
    gl.bindVertexArray(this.vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer)
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data, 0, this.count * this.stride)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, this.vertexCount, this.count)
    this.count = 0
  }
}

export type Beam = { p0: V3; p1: V3; p2: V3; color: V3; alpha: number; width?: number; dashes?: number; flow?: number; grown?: number }
export type Packet = { p0: V3; p1: V3; p2: V3; color: V3; alpha: number; head: number; tail?: number; width?: number; cipher?: number }
export type Glow = { pos: V3; size: number; color: V3; alpha: number; ring?: number; thick?: number; stretch?: number }

export class Light {
  private gl: WebGL2RenderingContext
  private ribbonProgram: WebGLProgram
  private spriteProgram: WebGLProgram
  private ribbons: Batch
  private sprites: Batch
  private uniforms: Record<string, WebGLUniformLocation | null> = {}
  lost = false

  constructor(public canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { alpha: true, antialias: true, premultipliedAlpha: true, powerPreference: 'high-performance', depth: false, stencil: false })
    if (!gl) throw new Error('webgl2')
    this.gl = gl
    this.ribbonProgram = compile(gl, RIBBON_VS, RIBBON_FS)
    this.spriteProgram = compile(gl, SPRITE_VS, SPRITE_FS)
    const strip = new Float32Array((SEGMENTS + 1) * 4)
    for (let i = 0; i <= SEGMENTS; i++) strip.set([i / SEGMENTS, -1, i / SEGMENTS, 1], i * 4)
    const corners = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1])
    this.ribbons = new Batch(gl, strip, (SEGMENTS + 1) * 2, 20, MAX_RIBBONS)
    this.sprites = new Batch(gl, corners, 4, 12, MAX_SPRITES)
    const names: [WebGLProgram, string[]][] = [
      [this.ribbonProgram, ['uVP', 'uRes', 'uTime', 'uScale']],
      [this.spriteProgram, ['uView', 'uProj']],
    ]
    for (const [program, list] of names) for (const name of list) this.uniforms[name + (program === this.spriteProgram ? '@s' : '@r')] = gl.getUniformLocation(program, name)
    canvas.addEventListener('webglcontextlost', event => {
      event.preventDefault()
      this.lost = true
    })
    gl.disable(gl.DEPTH_TEST)
    gl.enable(gl.BLEND)
    // 빛은 더하기만 한다. 캔버스의 알파는 건드리지 않아서 아래 페이지에 그대로 더해진다.
    gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE)
  }

  resize(width: number, height: number, ratio: number) {
    const w = Math.max(1, Math.round(width * ratio))
    const h = Math.max(1, Math.round(height * ratio))
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w
      this.canvas.height = h
    }
  }

  beam(b: Beam) {
    this.ribbons.push([...b.p0, b.width ?? 9, ...b.p1, b.alpha, ...b.p2, 0, ...b.color, 0, 0, b.dashes ?? 0, b.flow ?? 0, b.grown ?? 1])
  }
  packet(p: Packet) {
    this.ribbons.push([...p.p0, p.width ?? 16, ...p.p1, p.alpha, ...p.p2, 1, ...p.color, p.head, p.tail ?? 0.3, p.cipher ?? 0, 0, 1])
  }
  glow(g: Glow) {
    this.sprites.push([...g.pos, g.size, ...g.color, g.alpha, g.ring === undefined ? 0 : 1, g.ring ?? 0, g.thick ?? 0.05, g.stretch ?? 1])
  }

  /** 쌓아 둔 것을 한 번에 그린다. focal은 초점 거리(CSS px), ratio는 화면 배율이다. */
  render(view: M4, proj: M4, viewProj: M4, time: number, focal: number, ratio: number) {
    const gl = this.gl
    if (this.lost) {
      this.ribbons.count = this.sprites.count = 0
      return
    }
    const w = this.canvas.width, h = this.canvas.height
    gl.viewport(0, 0, w, h)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    const u = this.uniforms
    gl.useProgram(this.spriteProgram)
    gl.uniformMatrix4fv(u['uView@s'], false, view)
    gl.uniformMatrix4fv(u['uProj@s'], false, proj)
    this.sprites.draw()
    gl.useProgram(this.ribbonProgram)
    gl.uniformMatrix4fv(u['uVP@r'], false, viewProj)
    gl.uniform2f(u['uRes@r'], w, h)
    gl.uniform2f(u['uScale@r'], focal * ratio, ratio)
    gl.uniform1f(u['uTime@r'], time)
    this.ribbons.draw()
  }
}
