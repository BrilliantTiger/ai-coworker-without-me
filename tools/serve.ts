#!/usr/bin/env bun
// 이 폴더를 로컬 미리보기로 띄운다(GitHub Pages처럼 폴더 주소는 index.html을 준다).
//   bun tools/serve.ts            http://127.0.0.1:8787/
//   PORT=8788 bun tools/serve.ts  다른 포트
// python3 -m http.server는 연결 대기열이 5라서, 검사(tools/check.ts)가 여러 창을 한꺼번에 열면
// 글꼴과 무대 파일 요청이 가끔 떨어진다(「실패한 요청 없음」, 무대 준비 기다림 시간 초과). 그래서 이것을 쓴다.
import { resolve, sep } from 'node:path'

const root = resolve(import.meta.dir, '..')
const port = Number(process.env.PORT ?? 8787)

const server = Bun.serve({
  hostname: '127.0.0.1',
  port,
  async fetch(request) {
    let path = decodeURIComponent(new URL(request.url).pathname)
    if (path.endsWith('/')) path += 'index.html'
    const full = resolve(root, '.' + path)
    if (full !== root && !full.startsWith(root + sep)) return new Response('Forbidden', { status: 403 })
    let file = Bun.file(full)
    if (!(await file.exists())) {
      // 끝에 /가 없는 폴더 주소(/en)는 /en/로 보낸다
      if (await Bun.file(full + '/index.html').exists()) return Response.redirect(path + '/', 301)
      return new Response('Not found', { status: 404 })
    }
    return new Response(file, { headers: { 'cache-control': 'no-store' } })
  },
})
console.log(`http://${server.hostname}:${server.port}/`)
