#!/usr/bin/env bun
import { SQL } from 'bun'
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, writeFileSync } from 'node:fs'

// 읽기 토큰(대시보드가 읽는 데 쓴다)을 내고, 거두고, 본다. 쓰는 쪽에는 토큰이 없다: 모든 설치가 똑같이 익명으로 보낸다.
// DB 에는 해시만 들어가고, 토큰 자체는 낼 때 한 번 파일로만 나온다(화면에 찍지 않는다). 이름은 쓰는 곳의 이름이다(사람 이름이 아니다).
//   bun metrics/token.ts issue <이름> --out <파일>
//   bun metrics/token.ts revoke <이름>
//   bun metrics/token.ts list
// 접속: METRICS_DB_ADMIN_URL (스키마 주인 역할). 인증서 확인: METRICS_DB_CA (PEM 경로).

export const newToken = () => randomBytes(32).toString('base64url')
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')

if (import.meta.main) {
  const [cmd, name, ...rest] = process.argv.slice(2)
  const url = process.env.METRICS_DB_ADMIN_URL
  if (!url) throw new Error('METRICS_DB_ADMIN_URL is not set')
  const ca = process.env.METRICS_DB_CA ? await Bun.file(process.env.METRICS_DB_CA).text() : undefined
  const sql = new SQL({ url, max: 1, tls: ca ? { rejectUnauthorized: true, ca } : { rejectUnauthorized: false } })
  try {
    if (cmd === 'issue' && name) {
      if (rest[0] === 'write') throw new Error('there are no write tokens any more: every install sends without one')
      const kind = 'read'
      const out = rest[rest.indexOf('--out') + 1]
      if (!rest.includes('--out') || !out) throw new Error('give --out <file>: the token is written there once and never shown')
      if (existsSync(out)) throw new Error(`${out} already exists`)
      const live = (await sql`select 1 from coworker_metrics.tokens where name = ${name} and kind = ${kind} and revoked_at is null`) as unknown[]
      if (live.length) throw new Error(`${name} already has a ${kind} token: revoke it first`)
      const token = newToken()
      await sql`insert into coworker_metrics.tokens (name, kind, hash) values (${name}, ${kind}, ${hashToken(token)})`
      writeFileSync(out, `${token}\n`, { mode: 0o600 })
      chmodSync(out, 0o600)
      console.log(`issued a ${kind} token for ${name} → ${out}`)
    } else if (cmd === 'revoke' && name) {
      const done = (await sql`update coworker_metrics.tokens set revoked_at = now() where name = ${name} and revoked_at is null returning id`) as unknown[]
      console.log(`revoked ${done.length} token(s) of ${name}`)
    } else if (cmd === 'list') {
      const rows = (await sql`select name, kind, created_at, revoked_at from coworker_metrics.tokens order by id`) as { name: string; kind: string; created_at: Date; revoked_at: Date | null }[]
      for (const r of rows) console.log(`${r.name}\t${r.kind}\t${new Date(r.created_at).toISOString()}\t${r.revoked_at ? `revoked ${new Date(r.revoked_at).toISOString()}` : 'live'}`)
    } else {
      console.error('usage: bun metrics/token.ts issue <name> --out <file> | revoke <name> | list')
      process.exitCode = 1
    }
  } finally {
    await sql.close()
  }
}