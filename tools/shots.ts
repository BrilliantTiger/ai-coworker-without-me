#!/usr/bin/env bun
// 사이트의 장면을 찍어 몇 장의 모음 그림으로 만든다. 고친 뒤 눈으로 볼 때 쓴다.
//   bun tools/shots.ts <나갈 폴더> [주소] [모음 이름의 일부]
// 장면의 어느 순간을 찍을지는 #stage의 data-still(그 장면의 시각, 초)로 정한다.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium, type Browser } from 'playwright-core'

const out = resolve(process.argv[2] ?? 'shots')
const base = (process.argv[3] ?? 'http://127.0.0.1:8787/').replace(/\/?$/, '/')
const only = process.argv[4] ?? ''
mkdirSync(out, { recursive: true })

/** tilt: 기기를 좌우로 기울인 채 찍는다(도). lean: 앞뒤로 기울인다(도, 기준은 40). ask: 기울기 허락이 필요한 기기(iOS)처럼 군다. */
type Shot = { name: string; path?: string; w: number; h: number; dark?: boolean; scene?: number; at?: number; part?: string; show: number; tilt?: number; lean?: number; ask?: boolean }
const desk = { w: 1440, h: 900, show: 600 }
const fold = { w: 382, h: 580, show: 240 }
const sheets: Record<string, Shot[]> = {
  'a-desktop-light': [
    { name: '1 직접 · 질문이 가는 중', ...desk, scene: 0, at: 1.5 },
    { name: '2 여럿 · 답이 돌아오는 중', ...desk, scene: 1, at: 3.5 },
    { name: '3 암호화 · 가운데 구간', ...desk, scene: 2, at: 1.6 },
    { name: '3 암호화 · 비밀값 차단', ...desk, scene: 2, at: 5.6 },
    { name: '4 결정 · 질문 창', ...desk, scene: 3, at: 2.8 },
    { name: '4 결정 · 합의문', ...desk, scene: 3, at: 8.4 },
  ],
  'b-dark-and-english': [
    { name: '어두움 · 1 직접', ...desk, dark: true, scene: 0, at: 4 },
    { name: '어두움 · 2 여럿', ...desk, dark: true, scene: 1, at: 3.5 },
    { name: '어두움 · 4 합의문', ...desk, dark: true, scene: 3, at: 8.4 },
    { name: 'EN · 1', ...desk, path: 'en/', scene: 0, at: 4.9 },
    { name: 'EN · 3', ...desk, path: 'en/', scene: 2, at: 5.9 },
    { name: 'EN · 4', ...desk, path: 'en/', scene: 3, at: 2.8 },
  ],
  'c-duo-folded-382x580': [
    { name: '첫 화면', ...fold, scene: 0, at: 4.9 },
    { name: '2 여럿', ...fold, scene: 1, at: 3.5 },
    { name: '3 암호화', ...fold, scene: 2, at: 1.6 },
    { name: '4 질문 창', ...fold, scene: 3, at: 2.8 },
    { name: '4 합의문', ...fold, scene: 3, at: 8.4 },
    { name: 'EN 첫 화면', ...fold, path: 'en/', scene: 0, at: 4.9 },
    { name: 'EN 2', ...fold, path: 'en/', scene: 1, at: 7.6 },
    { name: '어두움 첫 화면', ...fold, dark: true, scene: 0, at: 1.5 },
  ],
  'd-other-sizes': [
    { name: 'Duo 펼침 951×585 · 첫 화면', w: 951, h: 585, show: 470, scene: 0, at: 4.9 },
    { name: 'Duo 펼침 951×585 · 2', w: 951, h: 585, show: 470, scene: 1, at: 7.6 },
    { name: 'Duo 펼쳐 세움 669×867', w: 669, h: 867, show: 300, scene: 0, at: 4.9 },
    { name: 'Duo 접어 눕힘 594×368', w: 594, h: 368, show: 380, scene: 0, at: 4.9 },
    { name: '1280×720 · 첫 화면', w: 1280, h: 720, show: 470, scene: 0, at: 4.9 },
    { name: '1920×1080 · 2', w: 1920, h: 1080, show: 470, scene: 1, at: 7.6 },
    { name: '320×640 EN', w: 320, h: 640, show: 200, path: 'en/', scene: 0, at: 4.9 },
    { name: '390×844 · 3', w: 390, h: 844, show: 200, scene: 2, at: 5.6 },
  ],
  'e-sections-light': [
    { name: '대화 화면', ...desk, part: '#viewer', show: 600 },
    { name: '설치', ...desk, part: '#install', show: 600 },
    { name: '더', ...desk, part: '#more', show: 600 },
    { name: '마무리와 꼬리말', ...desk, part: '.finale', show: 600 },
  ],
  'f-sections-dark-and-phone': [
    { name: '어두움 · 설치', ...desk, dark: true, part: '#install', show: 520 },
    { name: '어두움 · 더', ...desk, dark: true, part: '#more', show: 520 },
    { name: '382 · 설치', ...fold, part: '#install', show: 200 },
    { name: '382 · 더', ...fold, part: '#more', show: 200 },
    { name: '382 · 대화 화면', ...fold, part: '#viewer', show: 200 },
  ],
  // 기울기(자이로): 허락 전의 단추, 좌우로 기울였을 때, 앞뒤로 기울였을 때. 가상 센서에 자세를 넣어 브라우저가 보내는 값으로 찍는다.
  'h-tilt': [
    { name: '허락 전(iOS): 「기울여 보기」', ...fold, ask: true, scene: 0, at: 4.9 },
    { name: '왼쪽으로 24도', ...fold, tilt: -24 },
    { name: '가운데(기울이지 않음)', ...fold, tilt: 0 },
    { name: '오른쪽으로 24도', ...fold, tilt: 24 },
    { name: '오른쪽 24도 · 2 여럿', ...fold, tilt: 24, scene: 1 },
    { name: '앞으로 20도(윗변이 멀어짐)', ...fold, tilt: 0, lean: 20 },
    { name: 'iPhone 390×664 · 왼쪽 24도', w: 390, h: 664, show: 240, tilt: -24 },
    { name: 'iPhone 390×664 · 오른쪽 24도 · 4', w: 390, h: 664, show: 240, tilt: 24, scene: 3 },
  ],
  // 눕힌 휴대폰과 진짜 iPhone Safari의 화면(주소 줄이 보일 때)
  'g-landscape-and-iphone': [
    { name: '눕힘 594×368 · 첫 화면', w: 594, h: 368, show: 400, scene: 0, at: 4.9 },
    { name: '눕힘 594×368 · 2', w: 594, h: 368, show: 400, scene: 1, at: 3.5 },
    { name: '눕힘 594×368 · 4 합의문', w: 594, h: 368, show: 400, scene: 3, at: 8.4 },
    { name: '눕힘 844×390 · 3', w: 844, h: 390, show: 400, scene: 2, at: 1.6 },
    { name: 'iPhone 390×664 · 첫 화면', w: 390, h: 664, show: 200, scene: 0, at: 4.9 },
    { name: 'iPhone 390×664 · 2', w: 390, h: 664, show: 200, scene: 1, at: 3.5 },
    { name: 'iPhone SE 375×553 EN', w: 375, h: 553, show: 200, path: 'en/', scene: 0, at: 4.9 },
    { name: '430×752 · 4 질문 창', w: 430, h: 752, show: 200, scene: 3, at: 2.8 },
  ],
}

async function take(browser: Browser, shot: Shot, file: string) {
  const touch = shot.w < 1000
  const context = await browser.newContext({ viewport: { width: shot.w, height: shot.h }, deviceScaleFactor: touch ? 2 : 1, hasTouch: touch, isMobile: touch, colorScheme: shot.dark ? 'dark' : 'light', locale: shot.path ? 'en-US' : 'ko-KR' })
  const page = await context.newPage()
  // 이 도구의 evaluate는 브라우저에게 사람의 손짓처럼 보인다. 페이지는 손짓 직후에는 허락을 알아보지 않으므로, 손짓이 없는 것으로 해 둔다.
  if (shot.ask)
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'userActivation', { configurable: true, get: () => ({ isActive: false, hasBeenActive: true }) })
      ;(DeviceOrientationEvent as any).requestPermission = () => Promise.reject(new DOMException('needs a user gesture', 'NotAllowedError'))
    })
  /** 가상 센서에 자세를 넣는다. 브라우저가 스스로 deviceorientation을 보낸다. */
  let turn = async (_gamma: number, _beta: number) => {}
  if (shot.tilt !== undefined) {
    // 센서 권한과 가상 센서는 페이지를 열기 전에 켠다. 페이지가 센서를 듣기 시작한 뒤에 켜면 값이 오기도 하고 안 오기도 한다.
    await page.addInitScript(() => void delete (DeviceOrientationEvent as any).requestPermission)
    await context.grantPermissions(['accelerometer', 'gyroscope', 'magnetometer'] as any, { origin: new URL(base).origin })
    const cdp = await context.newCDPSession(page)
    for (const type of ['relative-orientation', 'absolute-orientation', 'accelerometer', 'gyroscope']) await cdp.send('Emulation.setSensorOverrideEnabled' as any, { enabled: true, type, metadata: { available: true, minimumFrequency: 1, maximumFrequency: 60 } })
    turn = async (gamma, beta) => {
      const b = (beta * Math.PI) / 360, g = (gamma * Math.PI) / 360
      const quaternion = { x: Math.sin(b) * Math.cos(g), y: Math.cos(b) * Math.sin(g), z: Math.sin(b) * Math.sin(g), w: Math.cos(b) * Math.cos(g) }
      for (const type of ['relative-orientation', 'absolute-orientation']) await cdp.send('Emulation.setSensorOverrideReadings' as any, { type, reading: { quaternion } })
    }
    await turn(0, 40)
  }
  await page.goto(base + (shot.path ?? ''), { waitUntil: 'load' })
  await page.waitForFunction(() => document.getElementById('stage')?.classList.contains('is-ready'), undefined, { timeout: 15000 })
  await page.evaluate(() => document.fonts.ready)
  if (shot.tilt !== undefined) {
    await turn(0.2, 40)
    await page.waitForTimeout(500)
  }
  if (shot.part) {
    // 구역 하나를 통째로 찍는다. 떠오르는 움직임이 끝난 모습으로.
    await page.evaluate(() => document.documentElement.classList.remove('on'))
    const part = page.locator(shot.part).first()
    await part.scrollIntoViewIfNeeded()
    if (shot.part === '#viewer') await page.waitForFunction(() => document.getElementById('shot')!.classList.contains('has-frame'), undefined, { timeout: 20000 }).then(() => page.waitForTimeout(2500))
    await page.waitForTimeout(300)
    await part.screenshot({ path: file })
  } else {
    const scene = shot.scene ?? 0
    const pinned = await page.evaluate(() => document.getElementById('how')!.dataset.mode === 'pin')
    if (pinned)
      await page.evaluate(i => {
        const how = document.getElementById('how')!
        const pin = how.querySelector<HTMLElement>('.show-pin')!
        const start = scrollY + how.getBoundingClientRect().top - (parseFloat(getComputedStyle(pin).top) || 0)
        scrollTo({ top: i ? start + i * innerHeight * 0.6 + 4 : 0, behavior: 'instant' as ScrollBehavior })
      }, scene)
    else if (scene) {
      await page.click(`#show-tab-${scene}`)
      await page.evaluate(() => document.getElementById('stage')!.scrollIntoView({ block: 'start', behavior: 'instant' as ScrollBehavior }))
    }
    await page.waitForTimeout(900)
    if (shot.tilt !== undefined) {
      // 기울인 채로 찍는다. 정지 화면(data-still)에서는 카메라가 돌지 않으므로 움직이는 채로 찍는다.
      // 값이 바뀔 때만 이벤트가 오므로 조금씩 흔들며 1.6초 들고 있는다.
      for (let i = 0; i < 16; i++) {
        await turn(shot.tilt + (i % 2) * 0.2, 40 - (shot.lean ?? 0))
        await page.waitForTimeout(100)
      }
    } else {
      await page.evaluate(at => void (document.getElementById('stage')!.dataset.still = String(at)), shot.at ?? 5)
      await page.waitForTimeout(500)
    }
    await page.screenshot({ path: file })
  }
  await context.close()
}

const browser = await chromium.launch()
for (const [sheet, shots] of Object.entries(sheets)) {
  if (!sheet.includes(only)) continue
  const cells: string[] = []
  for (const [index, shot] of shots.entries()) {
    const file = join(out, `${sheet}-${index + 1}.png`)
    await take(browser, shot, file)
    cells.push(`<figure style="width:${shot.show}px"><img src="file://${file}" style="width:${shot.show}px"><figcaption>${shot.name}</figcaption></figure>`)
  }
  const html = `<!doctype html><meta charset="utf-8"><body style="margin:0;padding:14px;background:#8a8f98;font:600 13px/1.4 -apple-system,sans-serif;color:#fff"><div style="display:flex;flex-wrap:wrap;gap:14px;align-items:flex-start">${cells.join('')}</div><style>figure{margin:0}img{display:block;border-radius:4px}figcaption{padding:4px 2px 0}</style>`
  const sheetFile = join(out, `${sheet}.html`)
  writeFileSync(sheetFile, html)
  const page = await browser.newPage({ viewport: { width: 1270, height: 800 } })
  await page.goto('file://' + sheetFile)
  await page.waitForTimeout(300)
  await page.screenshot({ path: join(out, `sheet-${sheet}.png`), fullPage: true })
  await page.close()
  console.log(`sheet-${sheet}.png  (${shots.length}장)`)
}
await browser.close()
