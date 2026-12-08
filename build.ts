#!/usr/bin/env bun
// 소개 사이트를 만든다. src/를 고친 뒤 `bun build.ts`를 돌리고, 나온 파일(index.html, en/, assets/)을 함께 올린다.
//   bun build.ts           페이지, 스크립트, 스타일, 글꼴 선언을 만든다
//   bun build.ts --fonts   Pretendard 조각 글꼴을 assets/fonts 로 복사한다(처음 한 번, 또는 글꼴 판을 올렸을 때)
// 데모(demo/index.html)는 제품 저장소(main)에서 만든다: `bun scripts/demo-static.ts <이 폴더>/demo/index.html`
// 이 스크립트가 그것을 읽어 소개 페이지에 넣는 어두운 사본(demo/embed.html)을 만든다.
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { en } from './src/i18n/en'
import { ko } from './src/i18n/ko'
import { render } from './src/page'

const root = import.meta.dir
const out = (...parts: string[]) => join(root, ...parts)
const hash = (data: string | Uint8Array) => createHash('sha1').update(data).digest('hex').slice(0, 8)
const FONT_SOURCE = out('node_modules/pretendard/dist/web/variable')

mkdirSync(out('assets/fonts'), { recursive: true })
mkdirSync(out('en'), { recursive: true })

if (process.argv.includes('--fonts')) {
  const dir = join(FONT_SOURCE, 'woff2-dynamic-subset')
  for (const file of readdirSync(dir)) copyFileSync(join(dir, file), out('assets/fonts', file))
  // 글꼴의 라이선스(SIL OFL 1.1)는 CSS 머리의 주석에 통째로 들어 있다. 그것을 글꼴 옆에 둔다.
  const notice = /\/\*([\s\S]*?)\*\//.exec(readFileSync(join(FONT_SOURCE, 'pretendardvariable-dynamic-subset.css'), 'utf8'))
  writeFileSync(out('assets/fonts/LICENSE.txt'), (notice ? notice[1].trim() : 'Pretendard — SIL Open Font License 1.1 — https://github.com/orioncactus/pretendard') + '\n')
  console.log('fonts copied')
}

// 1) 스크립트. 3D 무대는 따로 받아 오는 조각으로 나뉜다.
for (const file of readdirSync(out('assets'))) if (/^(app|stage)-[a-z0-9]+\.js$/.test(file) || file === 'app.js') unlinkSync(out('assets', file))
const built = await Bun.build({
  entrypoints: [out('src/app.ts')],
  outdir: out('assets'),
  target: 'browser',
  format: 'esm',
  splitting: true,
  minify: true,
  naming: { entry: 'app-[hash].js', chunk: 'stage-[hash].js' },
})
if (!built.success) {
  for (const log of built.logs) console.error(log)
  process.exit(1)
}
const entry = built.outputs.find(item => item.kind === 'entry-point')!
const js = 'assets/' + entry.path.split('/').pop()

// 2) 스타일. 그대로 옮기고 이름에 내용의 지문을 붙인다.
for (const file of readdirSync(out('assets'))) if (/^app-[a-z0-9]+\.css$/.test(file)) unlinkSync(out('assets', file))
const cssText = readFileSync(out('src/app.css'), 'utf8')
const css = `assets/app-${hash(cssText)}.css`
writeFileSync(out(css), cssText)

// 3) 글꼴 선언. Pretendard는 글자 범위마다 조각이 나뉘어 있다. 페이지에 실제로 나오는 글자가 든 조각만 선언한다.
//    (영어 페이지는 라틴 조각 몇 개만, 한국어 페이지는 쓰인 한글이 든 조각만 받는다.)
const fontCss = readFileSync(join(FONT_SOURCE, 'pretendardvariable-dynamic-subset.css'), 'utf8')
const faces = [...fontCss.matchAll(/@font-face\s*{[^}]*}/g)].map(match => {
  const block = match[0]
  const file = /url\(\.\/woff2-dynamic-subset\/([^)]+)\)/.exec(block)![1]
  const ranges = /unicode-range:\s*([^;]+);/.exec(block)![1].split(',').map(part => {
    const [from, to] = part.trim().replace(/^U\+/i, '').split('-')
    return [parseInt(from, 16), parseInt(to ?? from, 16)] as [number, number]
  })
  return { file, ranges, range: /unicode-range:\s*([^;]+);/.exec(block)![1].replace(/\s+/g, '') }
})
function fontsFor(text: string, base: string) {
  const used = new Set<number>()
  for (const char of text) used.add(char.codePointAt(0)!)
  const need = faces.filter(face => face.ranges.some(([from, to]) => [...used].some(code => code >= from && code <= to)))
  return need.map(face => `@font-face{font-family:"Pretendard Variable";font-style:normal;font-display:swap;font-weight:45 920;src:url(${base}assets/fonts/${face.file}) format("woff2-variations");unicode-range:${face.range}}`).join('')
}

// 4) 데모의 사본 둘. 소개 페이지에 넣는 미리보기는 운영체제가 아니라 이 페이지의 밝음/어두움을 따라야 한다.
//    그래서 늘 어두운 사본(embed.html)과 늘 밝은 사본(embed-light.html)을 만들어 두고, 페이지가 골라서 넣는다.
if (existsSync(out('demo/index.html'))) {
  const demo = readFileSync(out('demo/index.html'), 'utf8')
  if (!demo.includes('(prefers-color-scheme: dark)')) throw new Error('the demo page no longer has a dark scheme query')
  writeFileSync(out('demo/embed.html'), demo.replaceAll('(prefers-color-scheme: dark)', 'all').replace('content="light dark"', 'content="dark"'))
  writeFileSync(out('demo/embed-light.html'), demo.replaceAll('(prefers-color-scheme: dark)', 'not all').replace('content="light dark"', 'content="light"'))
} else console.warn('demo/index.html is missing: make it from the product repository (bun scripts/demo-static.ts)')

// 5) 페이지
const pages: [typeof ko, string, string][] = [
  [ko, 'index.html', ''],
  [en, 'en/index.html', '../'],
]
for (const [dict, file, base] of pages) {
  const draft = render(dict, { css, js, fonts: '', base })
  const html = render(dict, { css, js, fonts: fontsFor(draft + JSON.stringify(dict), base), base })
  writeFileSync(out(file), html)
  console.log(`${file}  ${(html.length / 1024).toFixed(1)} KiB`)
}
for (const item of built.outputs) console.log(`assets/${item.path.split('/').pop()}  ${(item.size / 1024).toFixed(1)} KiB`)
console.log(`${css}  ${(cssText.length / 1024).toFixed(1)} KiB`)
