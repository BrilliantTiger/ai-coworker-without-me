#!/usr/bin/env bun
// 화면 크기마다 첫 화면의 치수를 잰다. 고칠 때 숫자를 보는 데 쓴다.
//   bun tools/measure.ts [주소] [너비x높이 ...] [--webkit]
import { chromium, webkit } from 'playwright-core'

const args = process.argv.slice(2)
const base = (args.find(arg => arg.startsWith('http')) ?? 'http://127.0.0.1:8787/').replace(/\/?$/, '/')
const picked = args.filter(arg => /^\d+x\d+$/.test(arg)).map(arg => arg.split('x').map(Number) as [number, number])
const SIZES: [number, number][] = picked.length ? picked : [[1920, 1080], [1440, 900], [1280, 720], [1024, 768], [951, 585], [844, 390], [669, 867], [594, 368], [390, 844], [385, 571], [382, 580], [360, 740], [320, 640], [320, 568]]

// tools/check.ts와 같게 글꼴 힌팅을 끈다(Linux에서도 Mac, Windows, Android처럼 소수 폭으로 잰다)
const browser = args.includes('--webkit') ? await webkit.launch() : await chromium.launch({ args: ['--font-render-hinting=none'] })
for (const lang of ['', 'en/'])
  for (const [width, height] of SIZES) {
    const touch = width < 1000
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, hasTouch: touch, isMobile: touch, locale: lang ? 'en-US' : 'ko-KR' })
    const page = await context.newPage()
    await page.goto(base + lang, { waitUntil: 'load' })
    await page.waitForFunction(() => document.getElementById('stage')?.classList.contains('is-ready'))
    await page.waitForTimeout(1800)
    const m = await page.evaluate(() => {
      const r = (selector: string) => {
        const box = document.querySelector(selector)?.getBoundingClientRect()
        return box ? [Math.round(box.top), Math.round(box.bottom), Math.round(box.left), Math.round(box.right)] : null
      }
      const stage = document.getElementById('stage')!
      const caps = [...document.querySelectorAll<HTMLElement>('.cap')].map(cap => Math.round(cap.getBoundingClientRect().height))
      const me = document.querySelector('[data-obj="me"]')!.getBoundingClientRect()
      const text = getComputedStyle(document.querySelector('[data-obj="me"] .face')!).fontSize
      return {
        mode: document.getElementById('how')!.dataset.mode,
        layout: stage.dataset.layout + (stage.hasAttribute('data-row') ? '/row' : ''),
        stage: [Math.round(stage.clientWidth), Math.round(stage.clientHeight)],
        scale: +(me.width / (document.querySelector<HTMLElement>('[data-obj="me"]')!.offsetWidth || 1)).toFixed(2),
        font: text,
        hero: r('.hero'), stageBox: r('#stage'), me: r('[data-obj="me"]'), peer: r('[data-obj="peer"]'), bar: r('.show-bar'), caps,
        pin: r('.show-pin'), doc: [document.documentElement.scrollWidth, innerWidth, innerHeight],
      }
    })
    const cut = m.bar && m.bar[0] < height && m.bar[1] > height ? ' TABS-CUT' : ''
    const low = Math.max(m.me?.[1] ?? 0, m.peer?.[1] ?? 0) > height ? ' TERM-CUT' : ''
    console.log(`${lang || 'ko/'} ${width}x${height} ${m.mode}/${m.layout} stage ${m.stage.join('x')} x${m.scale} hero ${m.hero?.slice(0, 2)} stage ${m.stageBox?.slice(0, 2)} me ${m.me} peer ${m.peer} bar ${m.bar?.slice(0, 2)} caps ${m.caps}${cut}${low}${m.doc[0] > m.doc[1] ? ' WIDE-PAGE' : ''}`)
    await context.close()
  }
await browser.close()
