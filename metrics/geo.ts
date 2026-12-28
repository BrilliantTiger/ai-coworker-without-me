import { createReadStream, readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { createGunzip } from 'node:zlib'

// 보낸 쪽 IP 주소로 국가와 지역(시 · 도 수준)을 찾는다. 수집 서버가 사건을 받을 때 메모리에서만 쓰고, 찾은 둘만 저장한다.
// IP 주소는 어디에도 적지 않고, 밖의 조회 서비스로 보내지 않는다: 자료가 이 서버 안에 있다.
// 자료는 DB-IP 의 「IP to City Lite」(CC BY 4.0, https://db-ip.com)다. 그 CSV 에서 범위의 처음과 국가 · 지역만 남기고
// (도시 · 좌표는 버린다), 이웃한 범위가 같은 곳이면 합쳐 작은 파일로 만든다(build). 서버는 그 파일만 읽는다(load).
// 못 찾으면 undefined 다. 사설 · 로컬 주소도 undefined 다. 추측하지 않는다.
//
// 파일 꼴: 'CWGEO1\n' · 머리글 길이(uint32 LE) · 머리글(JSON: places, v4, v6, source, built) ·
//   IPv4 범위의 처음(uint32 LE × v4) · 그 곳 번호(uint16 LE × v4) · IPv6 범위의 처음의 앞 64비트(uint64 LE × v6) · 그 곳 번호(uint16 LE × v6).
//   곳 번호 0 은 「모름」이다. IPv6 는 앞 64비트까지만 본다(그보다 잘게 나눈 범위는 그 /64 하나로 친다).

export type Place = { country: string; region?: string }
export type Geo = { lookup(ip: string): Place | undefined; ranges: number; places: number; source: string; built: string }

const MAGIC = 'CWGEO1\n'
const MAX_REGION = 60

export function ipv4(ip: string): number | undefined {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip)
  if (!m) return undefined
  const p = m.slice(1).map(Number)
  if (p.some(x => x > 255)) return undefined
  return ((p[0]! << 24) | (p[1]! << 16) | (p[2]! << 8) | p[3]!) >>> 0
}
// IPv6 주소를 16비트 여덟 묶음으로. 끝이 IPv4 꼴(::ffff:1.2.3.4)이면 그것도 푼다.
function groups(ip: string): number[] | undefined {
  let s = ip.replace(/%.*$/, '')
  const dot = s.lastIndexOf(':')
  if (s.includes('.')) {
    const v4 = ipv4(s.slice(dot + 1))
    if (v4 === undefined) return undefined
    s = s.slice(0, dot + 1) + (v4 >>> 16).toString(16) + ':' + (v4 & 0xffff).toString(16)
  }
  const halves = s.split('::')
  if (halves.length > 2) return undefined
  const part = (t: string) => (t === '' ? [] : t.split(':'))
  const head = part(halves[0]!), tail = halves.length === 2 ? part(halves[1]!) : []
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return undefined
  const all = [...head, ...Array<string>(fill).fill('0'), ...tail]
  if (all.length !== 8 || all.some(g => !/^[0-9a-fA-F]{1,4}$/.test(g))) return undefined
  return all.map(g => parseInt(g, 16))
}
export function ipv6(ip: string): { hi: bigint; v4?: number } | undefined {
  if (!ip.includes(':')) return undefined
  const g = groups(ip)
  if (!g) return undefined
  // IPv4 를 실은 주소(::ffff:a.b.c.d)는 IPv4 로 찾는다.
  if (g.slice(0, 5).every(x => x === 0) && g[5] === 0xffff) return { hi: 0n, v4: ((g[6]! << 16) | g[7]!) >>> 0 }
  return { hi: (BigInt(g[0]!) << 48n) | (BigInt(g[1]!) << 32n) | (BigInt(g[2]!) << 16n) | BigInt(g[3]!) }
}
// 밖에서 올 수 없는 주소: 사설, 로컬, 링크 로컬, 통신사 안쪽(100.64/10), 0/8.
const inner4 = (n: number) => {
  const a = n >>> 24, b = (n >>> 16) & 255
  return a === 0 || a === 10 || a === 127 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b < 128) || a >= 224
}
const inner6 = (hi: bigint) => hi === 0n || hi >> 57n === 0x7en || hi >> 54n === 0x3fan || hi >> 56n === 0xffn

function find<T extends number | bigint>(starts: { length: number; [i: number]: T }, x: T): number {
  let lo = 0, hi = starts.length - 1, at = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (starts[mid]! <= x) (at = mid), (lo = mid + 1)
    else hi = mid - 1
  }
  return at
}

export function loadGeo(file: string): Geo {
  const buf = readFileSync(file)
  if (buf.subarray(0, MAGIC.length).toString('latin1') !== MAGIC) throw new Error('not a coworker geo file')
  const hlen = buf.readUInt32LE(MAGIC.length)
  let off = MAGIC.length + 4
  const head = JSON.parse(buf.subarray(off, off + hlen).toString('utf8')) as { places: string[]; v4: number; v6: number; source: string; built: string }
  off += hlen
  const whole = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n >= 0
  if (!whole(head.v4) || !whole(head.v6) || !Array.isArray(head.places) || off + head.v4 * 6 + head.v6 * 10 !== buf.length) throw new Error('the geo file is cut short or has extra bytes')
  // 줄 맞춘 새 배열로 옮긴다(파일 안의 자리는 4 · 8의 배수가 아닐 수 있다).
  const take = (bytes: number) => {
    const part = new Uint8Array(bytes)
    part.set(buf.subarray(off, off + bytes))
    off += bytes
    return part.buffer
  }
  const s4 = new Uint32Array(take(head.v4 * 4)), p4 = new Uint16Array(take(head.v4 * 2))
  const s6 = new BigUint64Array(take(head.v6 * 8)), p6 = new Uint16Array(take(head.v6 * 2))
  if (off !== buf.length) throw new Error('the geo file is cut short or has extra bytes')
  const places = head.places.map(p => {
    const [country, region] = p.split('\t')
    return country ? { country, ...(region ? { region } : {}) } : undefined
  })
  const of4 = (n: number) => (inner4(n) ? undefined : places[p4[find(s4, n)] ?? 0])
  return {
    ranges: head.v4 + head.v6,
    places: places.length - 1,
    source: head.source,
    built: head.built,
    lookup(ip: string) {
      try {
        const n = ipv4(ip)
        if (n !== undefined) return of4(n)
        const six = ipv6(ip)
        if (!six) return undefined
        if (six.v4 !== undefined) return of4(six.v4)
        return inner6(six.hi) ? undefined : places[p6[find(s6, six.hi)] ?? 0]
      } catch {
        return undefined
      }
    },
  }
}

// CSV 한 줄을 칸으로. 큰따옴표로 싼 칸(쉼표가 든 이름)을 푼다.
export function csvLine(line: string): string[] {
  const out: string[] = []
  let cur = '', quoted = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') (cur += '"'), i++
      else if (c === '"') quoted = false
      else cur += c
    } else if (c === '"') quoted = true
    else if (c === ',') (out.push(cur), (cur = ''))
    else cur += c
  }
  out.push(cur)
  return out
}

// DB-IP 「IP to City Lite」 CSV(.csv 또는 .csv.gz)에서 파일을 만든다. 칸: 처음 주소, 끝 주소, 대륙, 국가, 시 · 도, 도시, 위도, 경도.
// 도시 · 위도 · 경도는 읽지 않는다.
export async function buildGeo(csv: string, out: string, source: string): Promise<{ v4: number; v6: number; places: number; bytes: number }> {
  const placeNo = new Map<string, number>([['', 0]])
  const places = ['']
  const place = (country: string, region: string) => {
    if (!/^[A-Z]{2}$/.test(country) || country === 'ZZ') return 0
    const key = country + '\t' + region.replace(/[\u0000-\u001f\t]/g, ' ').trim().slice(0, MAX_REGION)
    let n = placeNo.get(key)
    if (n === undefined) {
      n = places.length
      if (n > 65535) throw new Error('more than 65535 places')
      placeNo.set(key, n)
      places.push(key)
    }
    return n
  }
  const r4: [bigint, bigint, number][] = []
  const r6: [bigint, bigint, number][] = []
  const input = createReadStream(csv)
  const lines = createInterface({ input: csv.endsWith('.gz') ? input.pipe(createGunzip()) : input, crlfDelay: Infinity })
  let seen = 0
  for await (const line of lines) {
    if (!line) continue
    const c = csvLine(line)
    if (c.length < 5) throw new Error(`line ${seen + 1} has ${c.length} columns; expected first address, last address, continent, country, region`)
    seen++
    const p = place(c[3]!, c[4]!)
    const a = ipv4(c[0]!), b = ipv4(c[1]!)
    if (a !== undefined && b !== undefined) r4.push([BigInt(a), BigInt(b), p])
    else {
      const x = ipv6(c[0]!), y = ipv6(c[1]!)
      if (!x || !y) throw new Error(`line ${seen} is not an address range`)
      // IPv4 를 실은 주소(::ffff:a.b.c.d)의 줄은 IPv4 줄과 겹친다. 그런 주소는 IPv4 로 찾으므로 건너뛴다.
      if (x.v4 !== undefined || y.v4 !== undefined) continue
      r6.push([x.hi, y.hi, p])
    }
  }
  if (!seen) throw new Error('the file has no rows')
  // 처음 주소 차례로 놓고, 이웃한 범위가 같은 곳이면 합친다. 범위 사이가 비면 「모름」을 끼운다.
  const pack = (rows: [bigint, bigint, number][], top: bigint) => {
    rows.sort((m, n) => (m[0] < n[0] ? -1 : m[0] > n[0] ? 1 : 0))
    const starts: bigint[] = [], idx: number[] = []
    let end: bigint | undefined
    const push = (s: bigint, p: number) => {
      const last = starts.length - 1
      if (last >= 0 && starts[last]! >= s) idx[last] = p
      else if (last < 0 || idx[last] !== p) (starts.push(s), idx.push(p))
    }
    for (const [s, e, p] of rows) {
      if (end !== undefined && s > end + 1n) push(end + 1n, 0)
      push(s, p)
      if (end === undefined || e > end) end = e
    }
    // 마지막 범위 뒤도 「모름」이다.
    if (end !== undefined && end < top) push(end + 1n, 0)
    return { starts, idx }
  }
  const four = pack(r4, 0xffffffffn), six = pack(r6, 0xffffffffffffffffn)
  const head = Buffer.from(JSON.stringify({ places, v4: four.starts.length, v6: six.starts.length, source, built: new Date().toISOString() }), 'utf8')
  const len = Buffer.alloc(4)
  len.writeUInt32LE(head.length)
  const bytes = (a: ArrayBufferView) => Buffer.from(a.buffer, a.byteOffset, a.byteLength)
  const file = Buffer.concat([Buffer.from(MAGIC, 'latin1'), len, head, bytes(Uint32Array.from(four.starts, Number)), bytes(Uint16Array.from(four.idx)), bytes(BigUint64Array.from(six.starts)), bytes(Uint16Array.from(six.idx))])
  writeFileSync(out, file, { mode: 0o644 })
  return { v4: four.starts.length, v6: six.starts.length, places: places.length - 1, bytes: file.length }
}

// bun metrics/geo.ts build <DB-IP CSV(.gz)> <만들 파일> [출처 표기]
// bun metrics/geo.ts info <파일>
if (import.meta.main) {
  const [cmd, a, b, c] = process.argv.slice(2)
  if (cmd === 'build' && a && b) console.log(JSON.stringify(await buildGeo(a, b, c ?? 'IP Geolocation by DB-IP (https://db-ip.com), CC BY 4.0')))
  else if (cmd === 'info' && a) {
    const g = loadGeo(a)
    console.log(JSON.stringify({ ranges: g.ranges, places: g.places, source: g.source, built: g.built }))
  } else {
    console.error('usage: bun metrics/geo.ts build <csv or csv.gz> <out file> [source] | info <file>')
    process.exit(2)
  }
}
