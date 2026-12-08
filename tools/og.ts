#!/usr/bin/env bun
// 공유할 때 보이는 그림(assets/og.png, assets/og-en.png, 1200×630)을 진짜 페이지에서 찍어 만든다.
// 탭에 보이는 아이콘(assets/icon.svg, assets/icon.png)도 제품 표식에서 만든다.
//   bun tools/og.ts [주소]
// 밝은 테마의 첫 화면에서 제목과 무대만 남기고(① 장면, 질문이 건너가는 순간) 한 장에 담는다.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { MARK } from '../src/page'

const base = (process.argv[2] ?? 'http://127.0.0.1:8787/').replace(/\/?$/, '/')
const root = join(import.meta.dir, '..')
const CSS = `
  html { overflow: hidden; }
  .nav-links, .nav-tools, .hero-side, .hero-bg, .show-bar, .caps { display: none !important; }
  .nav { position: absolute; inset: 0 0 auto 0; background: none; -webkit-backdrop-filter: none; backdrop-filter: none; border: 0; height: 96px; }
  .brand { font-size: 26px; gap: 14px; }
  .mark { width: 46px; height: 46px; }
  .wrap { width: 1080px; }
  .hero { padding: 112px 0 0; }
  .hero-grid { display: block; }
  .hero .eyebrow { font-size: 16px; }
  .hero h1 { margin-top: 18px; font-size: 74px; }
  .show, .show-pin { position: static !important; block-size: auto !important; overflow: visible !important; }
  .show-inner { display: block !important; padding: 0 !important; }
  .stage { inline-size: 1104px !important; block-size: 318px !important; margin: -8px 0 0 -12px; opacity: 1 !important; }
  .og-url { position: fixed; right: 60px; top: 38px; font: 500 16px/1 var(--mono); color: var(--ink-3); }
`
const browser = await chromium.launch()

// 아이콘: 어두운 둥근 네모 위에 표식. SVG는 그대로 쓰고, PNG(256)는 그것을 찍어 만든다.
const inner = MARK.replace(/^<svg[^>]*>|<\/svg>$/g, '').replace(/class="mark-wire"/g, 'fill="none" stroke="#ff7a2b" stroke-width="2.6" stroke-linecap="round"').replace(/class="mark-box"/g, 'fill="#f6efe4"')
const iconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#17120e"/><g transform="translate(10 10) scale(1.375)">${inner}</g></svg>\n`
writeFileSync(join(root, 'assets/icon.svg'), iconSvg)
{
  const page = await browser.newPage({ viewport: { width: 256, height: 256 }, deviceScaleFactor: 1 })
  await page.setContent(`<body style="margin:0;background:transparent">${iconSvg.replace('<svg ', '<svg width="256" height="256" ')}`)
  await page.screenshot({ path: join(root, 'assets/icon.png'), omitBackground: true })
  await page.close()
  console.log('assets/icon.svg, assets/icon.png')
}

for (const [path, file] of [['', 'assets/og.png'], ['en/', 'assets/og-en.png']]) {
  const context = await browser.newContext({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1, colorScheme: 'light', locale: path ? 'en-US' : 'ko-KR', reducedMotion: 'no-preference' })
  const page = await context.newPage()
  await page.goto(base + path, { waitUntil: 'load' })
  await page.waitForFunction(() => document.getElementById('stage')?.classList.contains('is-ready'), undefined, { timeout: 15000 })
  await page.evaluate(() => document.fonts.ready)
  await page.addStyleTag({ content: CSS })
  await page.evaluate(() => {
    const url = document.createElement('div')
    url.className = 'og-url'
    url.textContent = 'brillianttigercorp.com/ai-coworker-without-me'
    document.body.appendChild(url)
    // ① 장면에서 질문이 케이블 가운데를 지나는 순간
    const stage = document.getElementById('stage')!
    stage.dataset.chapter = '0'
    stage.dataset.still = '1.52'
  })
  await page.waitForTimeout(900)
  await page.screenshot({ path: join(root, file), clip: { x: 0, y: 0, width: 1200, height: 630 } })
  console.log(file)
  await context.close()
}
await browser.close()
