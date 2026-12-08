#!/usr/bin/env bun
// 소개 사이트를 진짜 브라우저(머리 없는 Chromium)로 열어 검사한다.
//   bun tools/check.ts              검사 전부. 로컬 미리보기(http://127.0.0.1:8787/)를 본다
//   bun tools/check.ts <주소>       다른 주소(예: 올라간 사이트)를 본다
//   bun tools/check.ts --webkit     WebKit(Safari의 엔진)으로 크기별 검사만 돌린다
// 브라우저는 처음 한 번 받는다: bunx playwright-core install chromium (WebKit은 webkit)
// 실패한 것만 한 줄씩 찍고, 끝에 통과와 실패의 수를 찍는다. VERBOSE=1이면 통과한 것도 찍는다.
import { chromium, webkit, type Browser, type BrowserContextOptions, type Page } from 'playwright-core'

const args = process.argv.slice(2)
const base = (args.find(arg => arg.startsWith('http')) ?? 'http://127.0.0.1:8787/').replace(/\/?$/, '/')
const useWebkit = args.includes('--webkit')
// 넓은 모니터부터 좁은 휴대폰까지. iPhone Duo의 Safari 화면 다섯(951×585, 669×867, 594×368, 385×571, 382×580)이 들어 있다.
// 휴대폰은 기기의 크기가 아니라 Safari가 주소 줄을 보일 때의 화면 크기로 본다(iPhone 14는 390×664, SE는 375×553, Pro Max는 430×752).
// 1366×650은 흔한 노트북의 브라우저 창, 844×390은 눕힌 휴대폰이다.
const SIZES: [number, number][] = [[1920, 1080], [1440, 900], [1366, 650], [1280, 720], [1024, 768], [951, 585], [844, 390], [669, 867], [594, 368], [430, 752], [390, 844], [390, 664], [385, 571], [382, 580], [375, 553], [360, 740], [320, 640]]
const LAYOUT: Record<string, string> = { '1440x900': 'wide', '1366x650': 'low', '951x585': 'low', '844x390': 'row', '594x368': 'row', '390x664': 'compact', '382x580': 'compact' }
/** 제목을 한 줄로 쓰는 크기(접어서 눕힌 iPhone Duo). 그 밖에는 두 줄이다. */
const ONE_LINE = new Set(['594x368'])

let passed = 0
let failed = 0
function check(name: string, pass: boolean, detail = '') {
  if (pass) passed++
  else failed++
  if (!pass || process.env.VERBOSE) console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${!pass && detail ? '  → ' + detail : ''}`)
}

type Opened = { page: Page; errors: string[]; bad: string[]; close(): Promise<void> }
async function open(browser: Browser, path: string, width: number, height: number, extra: BrowserContextOptions = {}, before?: (page: Page) => Promise<void>): Promise<Opened> {
  const touch = width < 1000
  // 페이지의 말과 같은 말을 쓰는 브라우저로 연다. 말이 다를 때의 언어 제안은 따로 시험한다.
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, hasTouch: touch, isMobile: touch, colorScheme: 'light', locale: path.startsWith('en') ? 'en-US' : 'ko-KR', ...extra })
  const page = await context.newPage()
  const errors: string[] = []
  const bad: string[] = []
  page.on('pageerror', error => errors.push(String(error).slice(0, 200)))
  page.on('requestfailed', request => bad.push('failed ' + request.url()))
  page.on('response', response => {
    if (response.status() >= 400) bad.push(response.status() + ' ' + response.url())
  })
  if (before) await before(page)
  await page.goto(base + path, { waitUntil: 'load' })
  if (extra.javaScriptEnabled !== false) await ready(page)
  return { page, errors, bad, close: () => context.close() }
}
const ready = (page: Page) => page.waitForFunction(() => document.getElementById('stage')?.classList.contains('is-ready'), undefined, { timeout: 15000 })
const wait = (page: Page, ms: number) => page.waitForTimeout(ms)
/** 붙는 방식에서 장면 i가 시작하는 곳으로 스크롤한다. */
const toScene = (page: Page, index: number) =>
  page.evaluate(i => {
    const how = document.getElementById('how')!
    const pin = how.querySelector<HTMLElement>('.show-pin')!
    const start = scrollY + how.getBoundingClientRect().top - (parseFloat(getComputedStyle(pin).top) || 0)
    scrollTo({ top: start + i * innerHeight * 0.6 + (i ? 4 : 0), behavior: 'instant' as ScrollBehavior })
  }, index)
const world = (page: Page) => page.evaluate(() => document.querySelector<HTMLElement>('.world')!.style.transform)

// ── 1. 크기마다: 넘침, 방식과 배치, 장면 넷 ──
async function sizes(browser: Browser) {
  for (const lang of ['', 'en/'])
    for (const [w, h] of SIZES) {
      const key = `${w}x${h}`
      const tag = `[${lang ? 'en' : 'ko'} ${key}]`
      const { page, errors, bad, close } = await open(browser, lang, w, h)
      await wait(page, 500)
      const top = await page.evaluate(() => {
        const stage = document.getElementById('stage')!
        const title = document.querySelector('h1')!
        const box = (name: string) => document.querySelector(`[data-obj="${name}"]`)!.getBoundingClientRect()
        const me = box('me'), peer = box('peer')
        const bar = document.querySelector('.show-bar')!.getBoundingClientRect()
        return {
          sw: document.documentElement.scrollWidth,
          iw: innerWidth,
          mode: document.getElementById('how')!.dataset.mode,
          layout: stage.hasAttribute('data-row') ? 'row' : stage.dataset.layout,
          stageBottom: Math.round(Math.max(me.bottom, peer.bottom)),
          sideBySide: me.right <= peer.left + 2,
          bar: [Math.round(bar.top), Math.round(bar.bottom)],
          titleLines: Math.round(title.getBoundingClientRect().height / parseFloat(getComputedStyle(title).lineHeight)),
        }
      })
      check(`${tag} 가로 넘침 없음(맨 위)`, top.sw <= top.iw, `${top.sw} > ${top.iw}`)
      check(`${tag} 붙는 방식`, top.mode === (h >= 540 ? 'pin' : 'flow'), String(top.mode))
      if (LAYOUT[key]) check(`${tag} 무대 배치`, top.layout === LAYOUT[key], String(top.layout))
      if (top.layout !== 'compact') check(`${tag} 두 판이 좌우로 나란함`, top.sideBySide)
      check(`${tag} 제목 ${ONE_LINE.has(key) ? '한' : '두'} 줄`, top.titleLines === (ONE_LINE.has(key) ? 1 : 2), `${top.titleLines}줄`)
      check(`${tag} 첫 화면에 터미널 둘이 다 보임`, top.stageBottom <= h + 1, `판의 아래 끝 ${top.stageBottom} > ${h}`)
      check(`${tag} 탭 줄이 첫 화면 끝에 걸치지 않음`, top.bar[0] >= h - 2 || top.bar[1] <= h + 1, `탭 줄 ${top.bar.join('~')}, 화면 높이 ${h}`)
      for (let i = 0; i < 4; i++) {
        if (top.mode === 'pin') await toScene(page, i)
        else await page.click(`#show-tab-${i}`)
        await wait(page, 1500)
        const scene = await page.evaluate(() => {
          const cap = document.querySelector<HTMLElement>('.cap.is-active')!
          const bar = document.querySelector<HTMLElement>('.show-bar')!
          return {
            id: cap.id,
            bottom: Math.round(cap.getBoundingClientRect().bottom),
            ih: innerHeight,
            lines: [...document.querySelectorAll<HTMLElement>('[data-obj="me"] .ln.on')].map(line => line.dataset.ln!),
            sw: document.documentElement.scrollWidth,
            iw: innerWidth,
            barOver: bar.scrollWidth - bar.clientWidth,
          }
        })
        check(`${tag} 장면 ${i + 1}: 설명이 바뀜`, scene.id === `cap-${i}`, scene.id)
        if (top.mode === 'pin') check(`${tag} 장면 ${i + 1}: 설명이 화면 안`, scene.bottom <= scene.ih + 1, `아래 끝 ${scene.bottom} > ${scene.ih}`)
        check(`${tag} 장면 ${i + 1}: 터미널의 줄이 그 장면의 것`, scene.lines.length > 0 && scene.lines.every(line => line.startsWith('dgeh'[i] + '-')), scene.lines.join(',') || '없음')
        check(`${tag} 장면 ${i + 1}: 가로 넘침 없음`, scene.sw <= scene.iw, `${scene.sw} > ${scene.iw}`)
        if (i === 0) check(`${tag} 장면 단추 줄이 넘치지 않음`, scene.barOver <= 0, `${scene.barOver}px`)
      }
      await page.evaluate(() => scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' as ScrollBehavior }))
      await wait(page, 400)
      const end = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth }))
      check(`${tag} 가로 넘침 없음(맨 아래)`, end.sw <= end.iw, `${end.sw} > ${end.iw}`)
      check(`${tag} 페이지 오류 없음`, errors.length === 0, errors.join(' | '))
      check(`${tag} 실패한 요청 없음`, bad.length === 0, bad.join(' | '))
      await close()
    }
}

// ── 2. 단추와 기억: 장면, 모션, 테마, 데모, 설치, 복사, FAQ, 메뉴 ──
async function buttons(browser: Browser) {
  const { page, errors, close } = await open(browser, '', 1440, 900)
  await page.click('#show-tab-2')
  await wait(page, 1700)
  check('장면 단추 03: 그 장면으로 내려감', (await page.evaluate(() => document.querySelector('.cap.is-active')?.id)) === 'cap-2' && (await page.evaluate(() => scrollY)) > 600)
  check('장면 단추 03: 단추가 골라짐', (await page.evaluate(() => [...document.querySelectorAll('[data-tab]')].map(tab => tab.getAttribute('aria-selected')).join())) === 'false,false,true,false')

  await page.click('[data-motion]')
  await wait(page, 400)
  check('모션 끔: <html>의 on이 빠짐', !(await page.evaluate(() => document.documentElement.classList.contains('on'))))
  check('모션 끔: 기억함', (await page.evaluate(() => localStorage.getItem('cw-motion'))) === 'off')
  check('모션 끔: 단추의 글이 「켜기」로', /켜기/.test(await page.evaluate(() => document.querySelector('[data-motion-text]')!.textContent!)))
  await page.click('#show-tab-3')
  await wait(page, 800)
  check('모션 끔: ④는 정지 장면(합의문 네 줄)', (await page.evaluate(() => document.querySelectorAll('[data-obj="paper"] .paper-rows > div.on').length)) === 4)
  const still = await world(page)
  await wait(page, 600)
  check('모션 끔: 무대가 움직이지 않음', still === (await world(page)))
  await page.reload({ waitUntil: 'load' })
  await ready(page)
  check('모션 끔: 다시 열어도 꺼져 있음', !(await page.evaluate(() => document.documentElement.classList.contains('on'))))
  await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior }))
  await page.locator('[data-motion]').click()
  check('모션 켬: 기억함', (await page.evaluate(() => localStorage.getItem('cw-motion'))) === 'on' && (await page.evaluate(() => document.documentElement.classList.contains('on'))))

  await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior }))
  await page.click('[data-theme-toggle]')
  await wait(page, 300)
  const dark = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, saved: localStorage.getItem('bt-theme'), bg: getComputedStyle(document.body).backgroundColor }))
  check('테마: 어둡게', dark.theme === 'dark' && dark.saved === 'dark' && dark.bg === 'rgb(14, 11, 8)', JSON.stringify(dark))
  await page.locator('#shot').scrollIntoViewIfNeeded()
  await page.waitForFunction(() => document.getElementById('shot')!.classList.contains('has-frame'), undefined, { timeout: 20000 })
  const frameSrc = () => page.evaluate(() => document.querySelector('#shotView iframe')!.getAttribute('src')!)
  check('데모: 어두운 테마에는 어두운 사본', (await frameSrc()).endsWith('demo/embed.html'), await frameSrc())
  await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior }))
  await page.click('[data-theme-toggle]')
  await wait(page, 900)
  check('테마: 다시 밝게', (await page.evaluate(() => document.documentElement.dataset.theme)) === 'light')
  check('데모: 밝은 테마에는 밝은 사본', (await frameSrc()).endsWith('demo/embed-light.html'), await frameSrc())
  await page.click('[data-shot-try]')
  await wait(page, 600)
  const live = await page.evaluate(() => ({ live: document.getElementById('shot')!.classList.contains('is-live'), inert: (document.querySelector('#shotView iframe') as HTMLIFrameElement).inert, leave: (document.querySelector('[data-shot-leave]') as HTMLElement).hidden }))
  check('데모: 만져 보기를 누르면 살아남', live.live && !live.inert && !live.leave, JSON.stringify(live))
  await page.keyboard.press('Escape')
  await wait(page, 400)
  const left = await page.evaluate(() => ({ live: document.getElementById('shot')!.classList.contains('is-live'), inert: (document.querySelector('#shotView iframe') as HTMLIFrameElement).inert }))
  check('데모: Esc로 미리보기로 돌아감', !left.live && left.inert, JSON.stringify(left))

  await page.click('[data-tool-pick="codex"]')
  await page.click('[data-os-pick="win"]')
  const lists = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.todo')].filter(list => getComputedStyle(list).display !== 'none').map(list => `${list.dataset.tool}-${list.dataset.os}:${list.children.length}`))
  check('설치: Codex + Windows는 3단계 목록 하나', lists.join() === 'codex-win:3', lists.join())
  check('설치: 고른 도구를 기억함', (await page.evaluate(() => localStorage.getItem('cw-tool'))) === 'codex')
  await page.click('[data-tool-pick="claude"]')
  await page.click('[data-os-pick="mac"]')
  // 클립보드는 읽지 않는다(권한 창이 뜬다). 쓰는 함수를 감싸서 받은 글을 본다.
  await page.evaluate(() => {
    ;(window as any).copied = null
    navigator.clipboard.writeText = (text: string) => {
      ;(window as any).copied = text
      return Promise.resolve()
    }
  })
  await page.click('[data-copy="c-claude-mac-plugin"]')
  await wait(page, 300)
  const copy = await page.evaluate(() => {
    const button = document.querySelector<HTMLElement>('[data-copy="c-claude-mac-plugin"]')!
    return { done: button.hasAttribute('data-copied'), tip: button.parentElement!.querySelector('.tip')!.textContent, same: (window as any).copied === 'claude plugin install coworker --marketplace BrilliantTiger/ai-coworker-without-me@release', text: String((window as any).copied).slice(0, 40) }
  })
  check('복사: 명령 그대로 복사되고 「복사됨」이 뜸', copy.done && copy.same && /복사됨/.test(copy.tip ?? ''), JSON.stringify(copy))

  await page.click('.faq details:nth-of-type(2) summary')
  check('FAQ: 눌러서 열림', (await page.evaluate(() => document.querySelectorAll('.faq details[open]').length)) === 1)
  check('상단 바: 넓은 화면에는 글 링크 「설치」가 없음(바로 옆 주황 단추가 한다)', await page.evaluate(() => document.querySelector<HTMLElement>('.site-menu a[href="#install"]')!.getBoundingClientRect().height === 0))
  await page.click('.nav-cta')
  await wait(page, 1300)
  const top = await page.evaluate(() => Math.round(document.getElementById('install')!.getBoundingClientRect().top))
  check('상단의 설치 단추: 그 구역으로 감', top >= 0 && top <= 140, `위에서 ${top}px`)
  check('단추 시험 동안 페이지 오류 없음', errors.length === 0, errors.join(' | '))
  await close()

  // 언어 제안: 브라우저의 말이 페이지와 다르면 상단의 언어 단추가 그 말의 이름으로 바뀐다. 줄을 따로 띄우지 않아서 첫 화면이 밀리지 않는다.
  const hinted = await open(browser, 'en/', 382, 580, { locale: 'ko-KR' })
  await wait(hinted.page, 500)
  const hint = await hinted.page.evaluate(() => {
    const link = document.querySelector<HTMLElement>('[data-lang-link]')!
    return {
      suggest: link.hasAttribute('data-suggest'),
      text: link.innerText.trim(),
      bottom: Math.round(Math.max(...['me', 'peer'].map(name => document.querySelector(`[data-obj="${name}"]`)!.getBoundingClientRect().bottom))),
      sw: document.documentElement.scrollWidth,
      iw: innerWidth,
      navRight: Math.round(document.querySelector('.nav-inner')!.getBoundingClientRect().right),
      menuRight: Math.round(document.querySelector('.nav-menu')!.getBoundingClientRect().right),
    }
  })
  check('언어 제안: 말이 다르면 언어 단추가 그 말의 이름으로 바뀜', hint.suggest && hint.text === '한국어', JSON.stringify(hint))
  check('언어 제안: 접은 화면에서도 터미널 둘이 다 보이고 상단 바가 넘치지 않음', hint.bottom <= 581 && hint.sw <= hint.iw && hint.menuRight <= hint.navRight + 1, JSON.stringify(hint))
  await hinted.close()
  const same = await open(browser, 'en/', 382, 580)
  const plainLink = await same.page.evaluate(() => {
    const link = document.querySelector<HTMLElement>('[data-lang-link]')!
    return { suggest: link.hasAttribute('data-suggest'), text: link.innerText.trim() }
  })
  check('언어 제안: 말이 같으면 바뀌지 않음', !plainLink.suggest && plainLink.text === 'KO', JSON.stringify(plainLink))
  await same.close()
  const tiny = await open(browser, 'en/', 320, 640, { locale: 'ko-KR' })
  const tinyNav = await tiny.page.evaluate(() => ({ suggest: document.querySelector('[data-lang-link]')!.hasAttribute('data-suggest'), sw: document.documentElement.scrollWidth, iw: innerWidth, navRight: Math.round(document.querySelector('.nav-inner')!.getBoundingClientRect().right), menuRight: Math.round(document.querySelector('.nav-menu')!.getBoundingClientRect().right) }))
  check('언어 제안: 320px에서도 상단 바가 넘치지 않음', tinyNav.suggest && tinyNav.sw <= tinyNav.iw && tinyNav.menuRight <= tinyNav.navRight + 1, JSON.stringify(tinyNav))
  await tiny.close()
  // 두 줄짜리 명령(Codex)은 줄바꿈 하나로 복사된다(보이는 모양이 아니라 글자 그대로)
  const codex = await open(browser, '', 1440, 900)
  await codex.page.evaluate(() => {
    ;(window as any).copied = null
    navigator.clipboard.writeText = (text: string) => {
      ;(window as any).copied = text
      return Promise.resolve()
    }
  })
  await codex.page.click('[data-tool-pick="codex"]')
  await codex.page.click('[data-copy="c-codex-mac-plugin"]')
  await wait(codex.page, 300)
  check('복사: 두 줄짜리 명령은 줄바꿈 하나로 복사됨', (await codex.page.evaluate(() => (window as any).copied)) === 'codex plugin marketplace add BrilliantTiger/ai-coworker-without-me@release\ncodex plugin add coworker@ai-coworker-without-me')
  await codex.close()

  // 좁은 화면의 메뉴
  const narrow = await open(browser, '', 382, 580)
  check('좁은 화면: 상단에 설치 단추가 없음(첫 화면에 같은 단추가 있다)', await narrow.page.evaluate(() => getComputedStyle(document.querySelector('.nav-cta')!).display === 'none'))
  const commands = await narrow.page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.todo')]
      .filter(list => getComputedStyle(list).display !== 'none')
      .flatMap(list => [...list.querySelectorAll<HTMLElement>('.cmd .tk')])
      .map(word => ({ text: word.textContent!.slice(0, 24), rows: word.getClientRects().length })),
  )
  check('좁은 화면: 설치 명령의 낱말이 줄 사이에서 갈라지지 않음', commands.length > 5 && commands.every(command => command.rows === 1), JSON.stringify(commands.filter(command => command.rows !== 1)))
  await narrow.page.click('.nav-menu')
  check('좁은 화면: 메뉴 단추가 목록을 엶', await narrow.page.evaluate(() => document.getElementById('site-menu')!.matches(':popover-open')))
  check('좁은 화면: 메뉴에는 「설치」가 있음', await narrow.page.evaluate(() => document.querySelector<HTMLElement>('#site-menu a[href="#install"]')!.getBoundingClientRect().height > 0))
  await narrow.page.click('#site-menu a[href="#viewer"]')
  await wait(narrow.page, 1200)
  const after = await narrow.page.evaluate(() => ({ open: document.getElementById('site-menu')!.matches(':popover-open'), top: Math.round(document.getElementById('viewer')!.getBoundingClientRect().top) }))
  check('좁은 화면: 고르면 닫히고 그 구역으로 감', !after.open && after.top >= 0 && after.top <= 140, JSON.stringify(after))
  await narrow.close()

  // 붙지 않는 방식(접어서 눕힌 화면): 단추가 스크롤 없이 장면을 바꾼다
  const flow = await open(browser, '', 594, 368)
  await flow.page.locator('#show-tab-2').scrollIntoViewIfNeeded()
  const y0 = await flow.page.evaluate(() => scrollY)
  await flow.page.click('#show-tab-2')
  await wait(flow.page, 700)
  const y1 = await flow.page.evaluate(() => ({ y: scrollY, id: document.querySelector('.cap.is-active')?.id, shown: [...document.querySelectorAll<HTMLElement>('.cap')].filter(cap => getComputedStyle(cap).display !== 'none').length }))
  check('붙지 않는 방식: 단추가 제자리에서 장면을 바꿈', y1.id === 'cap-2' && Math.abs(y1.y - y0) < 4 && y1.shown === 1, JSON.stringify({ y0, ...y1 }))
  await flow.close()
}

// ── 3. 스크립트 없음, 동작 줄이기 ──
async function fallbacks(browser: Browser) {
  const plain = await open(browser, '', 1280, 800, { javaScriptEnabled: false })
  const seen = await plain.page.evaluate(() => ({
    caps: [...document.querySelectorAll<HTMLElement>('.cap')].filter(cap => getComputedStyle(cap).display !== 'none' && getComputedStyle(cap).visibility === 'visible').length,
    stage: getComputedStyle(document.getElementById('stage')!).display,
    bar: getComputedStyle(document.querySelector('.show-bar')!).display,
    title: document.querySelector('h1')!.textContent!.length > 5,
    hidden: [...document.querySelectorAll<HTMLElement>('[data-reveal], .rise')].filter(el => getComputedStyle(el).opacity === '0').length,
  }))
  check('스크립트 없음: 설명 네 장이 다 보이고 무대와 단추 줄은 숨음', seen.caps === 4 && seen.stage === 'none' && seen.bar === 'none' && seen.title, JSON.stringify(seen))
  check('스크립트 없음: 숨은 채 남는 글이 없음', seen.hidden === 0, `${seen.hidden}개`)
  await plain.close()

  // 방문 통계: 측정 코드는 페이지에 들어 있지만, 로컬 미리보기와 자동화된 브라우저(이 검사)에서는 불러오지 않는다
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const counted = await context.newPage()
  const asked: string[] = []
  counted.on('request', request => asked.push(request.url()))
  await counted.goto(base, { waitUntil: 'load' })
  await ready(counted)
  await wait(counted, 800)
  const html = await counted.content()
  check('방문 통계: 측정 코드와 측정 ID가 페이지에 들어 있음', /googletagmanager\.com\/gtag\/js\?id=G-[A-Z0-9]{6,}/.test(html))
  check('방문 통계: 이 검사에서는 불러오지 않음', !asked.some(url => /googletagmanager|google-analytics/.test(url)) && (await counted.evaluate(() => typeof (window as any).gtag)) === 'undefined', asked.filter(url => /google/.test(url)).join(' | '))
  await context.close()

  const calm = await open(browser, '', 1280, 800, { reducedMotion: 'reduce' })
  await wait(calm.page, 600)
  const quiet = await calm.page.evaluate(() => ({ on: document.documentElement.classList.contains('on'), lines: [...document.querySelectorAll<HTMLElement>('[data-obj="me"] .ln.on')].map(line => line.dataset.ln).join() }))
  const first = await world(calm.page)
  await wait(calm.page, 700)
  check('동작 줄이기: 모션이 꺼진 채 열리고 정지 장면을 그림', !quiet.on && quiet.lines === 'd-prompt,d-sent,d-got' && first === (await world(calm.page)), JSON.stringify(quiet))
  await calm.close()

  // 모션을 끈 채 휴대폰을 눕히면 무대가 새 크기의 배치로 다시 그려진다(앞 배치로 남지 않는다)
  const turned = await open(browser, '', 382, 580, { reducedMotion: 'reduce' })
  await wait(turned.page, 500)
  await turned.page.setViewportSize({ width: 594, height: 368 })
  await wait(turned.page, 900)
  const lying = await turned.page.evaluate(() => {
    const stage = document.getElementById('stage')!
    const box = (name: string) => document.querySelector(`[data-obj="${name}"]`)!.getBoundingClientRect()
    const me = box('me'), peer = box('peer'), room = stage.getBoundingClientRect()
    return { row: stage.hasAttribute('data-row'), side: me.right <= peer.left + 2, inside: me.left >= room.left - 2 && peer.right <= room.right + 2, sw: document.documentElement.scrollWidth, iw: innerWidth }
  })
  check('동작 줄이기: 눕히면 새 배치로 다시 그림(두 판이 좌우로, 무대 안에)', lying.row && lying.side && lying.inside && lying.sw <= lying.iw, JSON.stringify(lying))
  await turned.close()
}

// ── 4. 휴대폰의 기울기(자이로) ──
// 이 도구의 evaluate는 브라우저에게 사람의 손짓처럼 보인다. 그래서 「방금 누른 참인지」(navigator.userActivation)는 시험이 정해 준다.
const quietHands = () => {
  ;(window as any).handsBusy = false
  Object.defineProperty(navigator, 'userActivation', { configurable: true, get: () => ({ isActive: !!(window as any).handsBusy, hasBeenActive: true }) })
}
/** 센서를 듣고 있는지 센다(붙인 수에서 뗀 수를 뺀다). */
const countListeners = () => {
  let on = 0
  const add = window.addEventListener.bind(window)
  const remove = window.removeEventListener.bind(window)
  window.addEventListener = ((type: string, ...rest: any[]) => {
    if (type === 'deviceorientation') on++
    return (add as any)(type, ...rest)
  }) as typeof window.addEventListener
  window.removeEventListener = ((type: string, ...rest: any[]) => {
    if (type === 'deviceorientation') on--
    return (remove as any)(type, ...rest)
  }) as typeof window.removeEventListener
  Object.defineProperty(window, 'tiltListeners', { get: () => on })
}

async function tilt(browser: Browser) {
  const send = (page: Page, gamma: number, beta: number) => page.evaluate(([g, b]) => void dispatchEvent(new DeviceOrientationEvent('deviceorientation', { alpha: 0, beta: b, gamma: g })), [gamma, beta])
  const lean = async (page: Page, gamma: number) => {
    for (let i = 0; i < 6; i++) await send(page, gamma, 40)
  }
  const hidden = (page: Page) => page.evaluate(() => (document.querySelector('[data-tilt]') as HTMLElement).hidden)
  const listeners = (page: Page) => page.evaluate(() => (window as any).tiltListeners as number)

  // 허락을 묻는 함수가 없는 기기(예전 Android): 단추 없이 켜진다
  const phone = await open(browser, '', 382, 580, {}, async page => {
    await page.addInitScript(countListeners)
    await page.addInitScript(() => void delete (DeviceOrientationEvent as any).requestPermission)
  })
  await wait(phone.page, 300)
  check('기울기: 허락이 필요 없는 기기에서는 단추가 숨어 있음', await hidden(phone.page))
  check('기울기: 무대가 보이고 움직이는 동안 센서를 들음', (await listeners(phone.page)) === 1, String(await listeners(phone.page)))
  await send(phone.page, 0, 40)
  await wait(phone.page, 500)
  const level = await world(phone.page)
  await lean(phone.page, 1.2)
  await wait(phone.page, 500)
  check('기울기: 손떨림만큼(1.2도)은 돌지 않음', level === (await world(phone.page)))
  await lean(phone.page, 14)
  await wait(phone.page, 700)
  check('기울기: 기울이면 카메라가 돎', level !== (await world(phone.page)))
  await phone.page.evaluate(() => scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' as ScrollBehavior }))
  await wait(phone.page, 600)
  check('기울기: 무대가 화면 밖이면 센서를 놓음', (await listeners(phone.page)) === 0, String(await listeners(phone.page)))
  await phone.page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior }))
  await wait(phone.page, 600)
  check('기울기: 무대가 돌아오면 다시 들음', (await listeners(phone.page)) === 1, String(await listeners(phone.page)))
  await phone.page.click('[data-motion]')
  await wait(phone.page, 400)
  check('기울기: 모션을 끄면 센서를 놓음', (await listeners(phone.page)) === 0, String(await listeners(phone.page)))
  const off = await world(phone.page)
  await lean(phone.page, -14)
  await wait(phone.page, 500)
  check('기울기: 모션을 끄면 돌지 않음', off === (await world(phone.page)))
  await phone.close()

  // 묻는 함수는 있지만 손짓 없이도 허락하는 기기(요즘 Android Chrome): 단추 없이 켜진다
  const open2 = await open(browser, '', 382, 580, {}, async page => {
    await page.addInitScript(quietHands)
    await page.addInitScript(() => void ((DeviceOrientationEvent as any).requestPermission = () => Promise.resolve('granted')))
  })
  await wait(open2.page, 300)
  await send(open2.page, 0, 40)
  await wait(open2.page, 400)
  const flat = await world(open2.page)
  await lean(open2.page, 14)
  await wait(open2.page, 700)
  check('기울기: 손짓 없이 허락하는 기기에서는 단추 없이 돎', (await hidden(open2.page)) && flat !== (await world(open2.page)))
  await open2.close()

  // 손짓 안에서만 허락을 물을 수 있는 기기(iOS): 단추를 눌러야 켜진다. 손짓은 진짜 누름으로만 친다.
  const asked = await open(browser, '', 382, 580, {}, async page => {
    await page.addInitScript(quietHands)
    await page.addInitScript(() => {
      let pressed = false
      addEventListener('click', event => void (pressed = event.isTrusted), true)
      ;(DeviceOrientationEvent as any).requestPermission = () => {
        if (!pressed) return Promise.reject(new DOMException('needs a user gesture', 'NotAllowedError'))
        ;(window as any).asked = ((window as any).asked ?? 0) + 1
        return Promise.resolve('granted')
      }
    })
  })
  await asked.page.waitForFunction(() => !(document.querySelector('[data-tilt]') as HTMLElement).hidden, undefined, { timeout: 5000 }).catch(() => {})
  check('기울기: 허락이 필요한 기기에서는 단추가 보임', !(await hidden(asked.page)))
  check('기울기: 누르기 전에는 허락 창을 띄우지 않음', (await asked.page.evaluate(() => (window as any).asked ?? 0)) === 0)
  const place = await asked.page.evaluate(() => {
    const chip = document.querySelector('[data-tilt]')!.getBoundingClientRect()
    const hit = (name: string) => {
      const box = document.querySelector(`[data-obj="${name}"]`)!.getBoundingClientRect()
      return chip.left < box.right && chip.right > box.left && chip.top < box.bottom && chip.bottom > box.top
    }
    return { me: hit('me'), peer: hit('peer'), size: [Math.round(chip.width), Math.round(chip.height)], right: Math.round(chip.right), iw: innerWidth }
  })
  check('기울기: 단추가 터미널 판을 가리지 않고, 누를 만큼 큼(40px)', !place.me && !place.peer && place.size[0] >= 40 && place.size[1] >= 40 && place.right <= place.iw, JSON.stringify(place))
  await send(asked.page, 0, 40)
  await wait(asked.page, 300)
  const before = await world(asked.page)
  await lean(asked.page, 14)
  await wait(asked.page, 500)
  check('기울기: 허락 전에는 돌지 않음', before === (await world(asked.page)))
  await toScene(asked.page, 1)
  await wait(asked.page, 700)
  check('기울기: 둘째 장면에서는 단추가 숨음(그 자리에 작은 판이 온다)', await hidden(asked.page))
  await asked.page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior }))
  await wait(asked.page, 700)
  check('기울기: 첫 장면으로 돌아오면 단추가 다시 보임', !(await hidden(asked.page)))
  await asked.page.click('[data-tilt]')
  await wait(asked.page, 300)
  check('기울기: 누르면 한 번 묻고 단추가 숨음', (await asked.page.evaluate(() => (window as any).asked)) === 1 && (await hidden(asked.page)))
  await send(asked.page, 0, 40)
  await wait(asked.page, 300)
  const base2 = await world(asked.page)
  await lean(asked.page, 14)
  await wait(asked.page, 700)
  check('기울기: 허락 뒤에는 돎', base2 !== (await world(asked.page)))
  await asked.close()

  // 사람이 방금 무엇을 누른 참에는 허락을 알아보지 않는다(그 손짓 덕에 허락 창이 느닷없이 뜬다)
  const busy = await open(browser, '', 382, 580, {}, async page => {
    await page.addInitScript(quietHands)
    await page.addInitScript(() => {
      ;(window as any).handsBusy = true
      ;(window as any).probes = 0
      ;(DeviceOrientationEvent as any).requestPermission = () => {
        ;(window as any).probes++
        return Promise.reject(new DOMException('needs a user gesture', 'NotAllowedError'))
      }
    })
  })
  await wait(busy.page, 600)
  check('기울기: 사람이 방금 누른 참이면 허락을 알아보지 않음', (await busy.page.evaluate(() => (window as any).probes)) === 0 && (await hidden(busy.page)))
  await busy.page.evaluate(() => void ((window as any).handsBusy = false))
  await busy.page.waitForFunction(() => !(document.querySelector('[data-tilt]') as HTMLElement).hidden, undefined, { timeout: 5000 }).catch(() => {})
  check('기울기: 손짓이 지나가면 한 번 알아보고 단추를 보임', (await busy.page.evaluate(() => (window as any).probes)) === 1 && !(await hidden(busy.page)))
  await busy.close()
}

// ── 5. 프레임 시간 ──
async function frames(browser: Browser) {
  const { page, close } = await open(browser, '', 1440, 900)
  await toScene(page, 1)
  await wait(page, 800)
  const result = await page.evaluate(
    () =>
      new Promise<{ avg: number; slow: number; count: number }>(resolve => {
        const gaps: number[] = []
        let last = performance.now()
        const end = last + 3000
        const tick = (now: number) => {
          gaps.push(now - last)
          last = now
          if (now < end) requestAnimationFrame(tick)
          else resolve({ avg: gaps.reduce((a, b) => a + b, 0) / gaps.length, slow: gaps.filter(gap => gap > 33).length, count: gaps.length })
        }
        requestAnimationFrame(tick)
      }),
  )
  console.log(`프레임(1440×900, 장면 2, 3초): 평균 ${result.avg.toFixed(1)}ms, 33ms 넘은 프레임 ${result.slow}/${result.count}`)
  check('프레임: 평균 20ms 이하', result.avg <= 20, `${result.avg.toFixed(1)}ms`)
  await close()
}

const browser = await (useWebkit ? webkit : chromium).launch()
console.log(`${useWebkit ? 'WebKit' : 'Chromium'} ${browser.version()} · ${base}`)
await sizes(browser)
if (!useWebkit) {
  await buttons(browser)
  await fallbacks(browser)
  await tilt(browser)
  await frames(browser)
}
await browser.close()
console.log(`\n통과 ${passed} · 실패 ${failed}`)
process.exit(failed ? 1 : 0)
