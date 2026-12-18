#!/usr/bin/env bun
// 소개 사이트를 진짜 브라우저(머리 없는 Chromium)로 열어 검사한다.
//   bun tools/check.ts              검사 전부. 로컬 미리보기(http://127.0.0.1:8787/)를 본다
//   bun tools/check.ts <주소>       다른 주소(예: 올라간 사이트)를 본다
//   bun tools/check.ts --webkit     WebKit(Safari의 엔진)으로 크기별 검사만 돌린다
// 브라우저는 처음 한 번 받는다: bunx playwright-core install chromium (WebKit은 webkit)
// 실패한 것만 한 줄씩 찍고, 끝에 통과와 실패의 수를 찍는다. VERBOSE=1이면 통과한 것도 찍는다.
// ONLY=sizes|buttons|sweep|look|fallbacks|tilt|frames 이면 그 묶음만 돌린다(고치는 동안 쓴다. 끝낼 때는 전부 돌린다).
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
// 무대가 붙고, 글꼴을 다 받고(무대의 높이는 글꼴이 온 뒤에 다시 잰다), 두 프레임이 지난 뒤에 잰다.
// 창마다 글꼴을 새로 받으므로 CI처럼 느린 곳에서는 무대가 붙은 직후에 재면 높이를 다시 재기 전의 모습을 본다.
const ready = async (page: Page) => {
  await page.waitForFunction(() => document.getElementById('stage')?.classList.contains('is-ready') && document.fonts.status === 'loaded', undefined, { timeout: 15000 })
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(null)))))
}
const wait = (page: Page, ms: number) => page.waitForTimeout(ms)
/** 두 창의 자리가 멈출 때까지(0.25초 간격으로 두 번 같을 때, 길어야 5초) 기다린다.
    느린 곳(CI의 WebKit)에서는 무대가 크기를 다시 잰 뒤 다음 프레임을 그리기 전에 재면, 앞 배치의 자리를 본다.
    자리가 계속 틀려 있으면 그대로 실패한다. */
const settle = async (page: Page) => {
  const spot = () => page.evaluate(() => ['me', 'peer'].map(name => { const box = document.querySelector(`[data-obj="${name}"]`)!.getBoundingClientRect(); return [box.left, box.top, box.right, box.bottom].map(Math.round).join(',') }).join(' '))
  let last = await spot()
  for (let tries = 0; tries < 20; tries++) {
    await wait(page, 250)
    const now = await spot()
    if (now === last) return
    last = now
  }
}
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
      await settle(page)
      const top = await page.evaluate(() => {
        const stage = document.getElementById('stage')!
        const title = document.querySelector('h1')!
        const box = (name: string) => document.querySelector(`[data-obj="${name}"]`)!.getBoundingClientRect()
        const me = box('me'), peer = box('peer')
        const bar = document.querySelector('.show-bar')!.getBoundingClientRect()
        const field = stage.getBoundingClientRect()
        const meEl = document.querySelector<HTMLElement>('[data-obj="me"]')!
        // 무대 윗줄의 단추(멈춤, 보이면 기울기)가 창과 겹치는지
        const hit = (box: DOMRect) =>
          [...document.querySelectorAll<HTMLElement>('.stage-bar .sbtn')].some(button => {
            const tools = button.getBoundingClientRect()
            return tools.width > 0 && tools.left < box.right && tools.right > box.left && tools.top < box.bottom && tools.bottom > box.top
          })
        return {
          // 두 창이 남색 판 안에 있는지(판의 둥근 모서리에서 잘린다). 가장자리에서 가장 가까운 거리(px)
          edge: Math.round(Math.min(me.left - field.left, field.right - peer.right, me.top - field.top, peer.top - field.top, field.bottom - me.bottom, field.bottom - peer.bottom)),
          // 실패했을 때 어느 가장자리인지 보려고 남긴다
          edges: { meLeft: me.left - field.left, peerRight: field.right - peer.right, meTop: me.top - field.top, peerTop: peer.top - field.top, meBottom: field.bottom - me.bottom, peerBottom: field.bottom - peer.bottom, field: [field.top, field.height], scrollY, stageH: getComputedStyle(document.getElementById('how')!).getPropertyValue('--stage-h'), fonts: document.fonts.status },
          // 창 안의 글자가 화면에서 몇 px로 보이는지(창의 글자 크기 × 창이 줄어든 비율)
          textPx: Math.round(((parseFloat(getComputedStyle(meEl.querySelector('.face')!).fontSize) * me.width) / meEl.offsetWidth) * 10) / 10,
          toolsOver: hit(me) || hit(peer),
          fieldColor: getComputedStyle(stage).backgroundColor,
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
      check(`${tag} 두 창이 남색 판 안에 있음(가장자리에서 4px 넘게)`, top.edge >= 4, `${top.edge}px ${JSON.stringify(top.edges, (_, v) => (typeof v === 'number' ? Math.round(v) : v))}`)
      check(`${tag} 무대 윗줄의 단추가 창을 가리지 않음`, !top.toolsOver)
      // 창 안의 글자: 12px 이상. 높이가 560 아래인 화면(눕힌 휴대폰, iPhone SE)에서는 무대가 낮아서 10px 이상으로 본다.
      check(`${tag} 창 안의 글자가 읽힘(${h < 560 ? 10 : 12}px 이상)`, top.textPx >= (h < 560 ? 10 : 12), `${top.textPx}px`)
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
  check('모션 끔: 단추의 이름이 「켜기」로', /켜기/.test(await page.evaluate(() => document.querySelector('[data-motion]')!.getAttribute('aria-label')!)))
  check('모션 단추: 무대 윗줄에 있음', await page.evaluate(() => !!document.querySelector('.stage-bar [data-motion]') && document.querySelectorAll('[data-motion]').length === 1))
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
  const dark = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, saved: localStorage.getItem('cw-theme'), bg: getComputedStyle(document.body).backgroundColor, field: getComputedStyle(document.getElementById('stage')!).backgroundColor }))
  check('테마: 어둡게(바탕은 먹색, 무대 판은 남색 그대로)', dark.theme === 'dark' && dark.saved === 'dark' && dark.bg === 'rgb(13, 14, 19)' && dark.field === 'rgb(30, 34, 80)', JSON.stringify(dark))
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
  // 플러그인이 없는 AI: 파일을 받고 MCP 설정에 넣는 길
  await page.click('[data-tool-pick="other"]')
  await page.click('[data-os-pick="mac"]')
  const otherLists = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.todo')].filter(list => getComputedStyle(list).display !== 'none').map(list => `${list.dataset.tool}-${list.dataset.os}:${list.children.length}`))
  check('설치: 「다른 AI」 + Mac은 4단계 목록 하나', otherLists.join() === 'other-mac:4', otherLists.join())
  const config = await page.evaluate(() => {
    try {
      const parsed = JSON.parse(document.getElementById('c-other-mac-json')!.textContent!)
      const server = parsed.mcpServers.coworker
      const rows = [...document.querySelectorAll<HTMLElement>('#c-other-mac-json .cl')].map(row => Math.round(row.getBoundingClientRect().left))
      return { command: server.command, args: server.args.join(' '), indented: new Set(rows).size === 1 }
    } catch (error) {
      return { command: String(error), args: '', indented: false }
    }
  })
  check('설치: 「다른 AI」의 설정 조각은 그대로 붙여 넣을 수 있는 JSON(bun, --no-install, 절대 경로)', config.command === 'bun' && /^--no-install \/.*\/\.coworker\/coworker\.js$/.test(config.args) && config.indented, JSON.stringify(config))
  check('설치: 「다른 AI」의 받는 명령은 릴리스의 파일을 가리킴', /releases\/latest\/download\/coworker\.js -o ~\/\.coworker\/coworker\.js$/.test(await page.evaluate(() => document.getElementById('c-other-mac-get')!.textContent!.trim())))
  const arr = await page.evaluate(() => {
    try {
      const parsed = JSON.parse(document.getElementById('c-other-mac-arr')!.textContent!)
      return parsed.mcp.coworker.command.join(' ')
    } catch (error) {
      return String(error)
    }
  })
  check('설치: 「다른 AI」의 배열 모양 설정 조각도 그대로 붙여 넣을 수 있는 JSON', /^bun --no-install \/.*\/\.coworker\/coworker\.js$/.test(arr), arr)
  // Antigravity: 플러그인 설치 한 줄
  await page.click('[data-tool-pick="antigravity"]')
  const agyLists = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.todo')].filter(list => getComputedStyle(list).display !== 'none').map(list => `${list.dataset.tool}-${list.dataset.os}:${list.children.length}`))
  check('설치: Antigravity + Mac은 3단계 목록 하나', agyLists.join() === 'antigravity-mac:3', agyLists.join())
  check('설치: Antigravity는 agy plugin install', /^agy plugin install https:\/\/github\.com\/BrilliantTiger\/ai-coworker-without-me\/tree\/release\/plugin$/.test(await page.evaluate(() => document.getElementById('c-antigravity-mac-plugin')!.textContent!.trim())))
  await page.click('[data-tool-pick="claude"]')
  // Claude Code: 별칭 없이 claude로 켠다(v0.23.0, 채널 허용 목록). 개발용 옵션은 「안 될 때」에만 있다.
  const claude = await page.evaluate(() => ({ steps: document.querySelector('.todo[data-tool="claude"][data-os="mac"]')!.children.length, run: document.getElementById('c-claude-mac-run')!.textContent!.trim(), alias: /claude-cw/.test(document.querySelector('.todo[data-tool="claude"][data-os="mac"]')!.textContent!) }))
  check('설치: Claude Code는 4단계, 켜는 명령은 claude, claude-cw 별칭 없음', claude.steps === 4 && claude.run === 'claude' && !claude.alias, JSON.stringify(claude))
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
  check('상단 바: 넓은 화면에는 글 링크 「설치」가 없음(바로 옆 단추가 한다)', await page.evaluate(() => document.querySelector<HTMLElement>('.site-menu a[href="#install"]')!.getBoundingClientRect().height === 0))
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

// ── 2-0. 단추 전수: 페이지의 누를 수 있는 것을 하나도 빼지 않고 한 번씩 누른다 ──
// 단추와 페이지 안의 링크는 눌러서 오류가 없는지 보고, 밖으로 나가는 링크는 누르지 않고 주소가 살아 있는지 본다.
async function sweep(browser: Browser) {
  for (const lang of ['', 'en/'])
    for (const [w, h] of [[1440, 900], [390, 844]] as const) {
      const tag = `[${lang ? 'en' : 'ko'} ${w}x${h}]`
      const { page, errors, close } = await open(browser, lang, w, h)
      await wait(page, 600)
      // 접힌 것(설치의 탭마다 다른 목록, 접힌 메뉴)까지 보려고 한 바퀴 돌 때마다 다시 센다
      const pressed = new Set<string>()
      let crashed = 0
      for (let round = 0; round < 6; round++) {
        const labels = await page.evaluate(() => {
          const name = (el: Element) => (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 28)
          return [...document.querySelectorAll<HTMLElement>('button, summary, a[href^="#"]')]
            .filter(el => el.checkVisibility() && !(el as HTMLButtonElement).disabled && !el.closest('[inert]'))
            .map((el, index) => {
              const key = `${el.tagName}:${el.id || ''}:${el.getAttribute('data-copy') || el.getAttribute('data-tab') || el.getAttribute('data-tool-pick') || el.getAttribute('data-os-pick') || el.getAttribute('href') || ''}:${name(el)}`
              el.dataset.sweep = String(index)
              return [String(index), key] as const
            })
        })
        const fresh = labels.filter(([, key]) => !pressed.has(key))
        if (!fresh.length) break
        for (const [index, key] of fresh) {
          pressed.add(key)
          const target = page.locator(`[data-sweep="${index}"]`).first()
          if (!(await target.count()) || !(await target.isVisible().catch(() => false))) continue
          const before = errors.length
          await target.click({ timeout: 2500 }).catch(() => {})
          await wait(page, 120)
          // 데모를 살렸으면 다시 미리보기로 돌린다(살아 있는 동안에는 밖을 누르면 꺼진다)
          await page.keyboard.press('Escape').catch(() => {})
          if (errors.length > before) {
            crashed++
            check(`${tag} 단추 전수: 「${key.split(':').pop()}」를 눌러도 오류 없음`, false, errors.slice(before).join(' | '))
          }
        }
      }
      // 25개보다 적으면 단추를 찾지 못한 것이다(지금은 넓은 화면 40개쯤, 휴대폰 36개쯤이다)
      check(`${tag} 단추 전수: 누를 수 있는 것 ${pressed.size}개를 모두 눌러도 페이지 오류 없음`, crashed === 0 && pressed.size >= 25, `${pressed.size}개, 오류 ${crashed}`)
      const sw = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth }))
      check(`${tag} 단추 전수: 다 누른 뒤에도 가로 넘침 없음`, sw.sw <= sw.iw, `${sw.sw} > ${sw.iw}`)
      // 밖으로 나가는 링크와 다른 페이지로 가는 링크
      const links = await page.evaluate(() => [...new Set([...document.querySelectorAll<HTMLAnchorElement>('a[href]')].map(a => a.href).filter(href => !href.includes('#') || !href.startsWith(location.origin + location.pathname)))])
      const dead: string[] = []
      for (const href of links) {
        if (!/^https?:/.test(href)) {
          dead.push(href)
          continue
        }
        // 같은 사이트의 페이지는 실제로 받아 본다. 다른 사이트는 주소의 꼴만 본다(이 검사가 남의 서버를 두드리지 않게).
        if (href.startsWith(new URL(page.url()).origin)) {
          const status = await page.request.get(href).then(response => response.status(), () => 0)
          if (status !== 200) dead.push(`${status} ${href}`)
        }
      }
      check(`${tag} 링크 ${links.length}개: 꼴이 바르고, 이 사이트 안의 것은 열림`, dead.length === 0 && links.length >= 8, dead.join(' | ') || String(links.length))
      await close()
    }
}

// ── 2-1. 모습과 말: 제품의 것인지(회사의 색 · 줄무늬가 아닌지), Claude Code와 Codex만 된다고 말하지 않는지 ──
async function look(browser: Browser) {
  for (const lang of ['', 'en/']) {
    const tag = `[${lang ? 'en' : 'ko'}]`
    const { page, close } = await open(browser, lang, 1440, 900)
    const seen = await page.evaluate(() => {
      const css = (selector: string, pseudo?: string) => {
        const el = document.querySelector(selector)
        return el ? getComputedStyle(el, pseudo) : null
      }
      const text = document.body.innerText
      return {
        bg: getComputedStyle(document.body).backgroundColor,
        field: css('#stage')!.backgroundColor,
        ink: getComputedStyle(document.body).color,
        primary: css('.hero .btn--primary')!.backgroundColor,
        radius: css('.hero .btn--primary')!.borderRadius,
        // 회사 홈의 줄무늬 장식이 남았는지: 눈썹 앞의 사선 세 줄, 제목 아래 기울인 띠, 배경의 사선 띠
        stripes: [css('.hero .eyebrow', '::before')!.content, css('.mk', '::after')!.content, css('.finale', '::before')!.content].filter(content => content !== 'none' && content !== 'normal').length + document.querySelectorAll('.hero-bg').length,
        skewed: [...document.querySelectorAll<HTMLElement>('body *')].filter(el => /skew/.test(el.style.transform) || /matrix\(1, 0, -?0\.[0-9]+, 1/.test(getComputedStyle(el).transform)).length,
        // 표식은 제품 아이콘이다: 남색 바탕, 흰 말풍선, 산호색 말풍선
        mark: !!document.querySelector('.brand .mark rect[fill="#24295c"]') && !!document.querySelector('.brand .mark path[fill="#f2845c"]') && !!document.querySelector('.brand .mark path[fill="#fff"]'),
        eyebrow: document.querySelector('.hero .eyebrow')!.textContent ?? '',
        onlyTwo: /MCP · Claude Code ⇄ Codex|Claude Code와 Codex 세션|Claude Code and Codex sessions|Claude 앱\(웹|Claude apps/.test(text),
        // 직접 돌려 보지 않은 AI의 이름은 쓰지 않는다
        unverified: (text.match(/Cursor|Gemini|Windsurf|Copilot/g) ?? []).join(','),
        tabs: [...document.querySelectorAll<HTMLElement>('[data-tool-pick]')].map(tab => tab.dataset.toolPick).join(),
        env: document.querySelector('.env')!.textContent ?? '',
        faq: [...document.querySelectorAll('.faq summary')].map(item => item.textContent).join(' | '),
        who: [...document.querySelectorAll<HTMLElement>('.term-bar .who')].slice(0, 2).map(chip => getComputedStyle(chip).backgroundColor).join(' / '),
      }
    })
    check(`${tag} 모습: 바탕은 차가운 회백, 글자는 남색 먹, 무대는 남색 판`, seen.bg === 'rgb(244, 244, 247)' && seen.ink === 'rgb(23, 26, 58)' && seen.field === 'rgb(36, 41, 92)', JSON.stringify([seen.bg, seen.ink, seen.field]))
    check(`${tag} 모습: 기본 단추는 남색 네모(알약이 아님)`, seen.primary === 'rgb(36, 41, 92)' && seen.radius === '12px', `${seen.primary} ${seen.radius}`)
    check(`${tag} 모습: 회사 홈의 줄무늬 장식이 없음`, seen.stripes === 0 && seen.skewed === 0, `장식 ${seen.stripes}, 기울인 것 ${seen.skewed}`)
    check(`${tag} 모습: 표식은 제품 아이콘(남색 · 흰 말풍선 · 산호색 말풍선)`, seen.mark)
    check(`${tag} 모습: 내 창의 딱지는 희고, 동료 창의 딱지는 산호색`, seen.who === 'rgb(255, 255, 255) / rgb(242, 132, 92)', seen.who)
    check(`${tag} 말: 눈썹 줄이 MCP를 말하고, Claude Code와 Codex만 된다고 하지 않음`, /MCP/.test(seen.eyebrow) && !/Codex/.test(seen.eyebrow) && !seen.onlyTwo, seen.eyebrow)
    check(`${tag} 말: 직접 돌려 보지 않은 AI의 이름을 쓰지 않음`, seen.unverified === '', seen.unverified)
    check(`${tag} 말: 설치에 「다른 AI」 탭이 있고, 쓸 수 있는 곳에 그 밖의 MCP AI가 있음`, seen.tabs === 'claude,codex,antigravity,other' && /그 밖의 MCP AI|Other MCP tools/.test(seen.env), seen.tabs)
    check(`${tag} 말: 자주 묻는 것에 「Claude Code와 Codex에서만 되나요」가 있음`, /Claude Code와 Codex에서만|only in Claude Code and Codex/.test(seen.faq))
    await close()
  }
  // 어두운 테마: 보랏빛 글자나 빛 번짐이 없다
  const night = await open(browser, '', 1440, 900, { colorScheme: 'dark' })
  const glow = await night.page.evaluate(() => {
    const all = [...document.querySelectorAll<HTMLElement>('body *')]
    return {
      bg: getComputedStyle(document.body).backgroundColor,
      gradients: all.filter(el => /gradient/.test(getComputedStyle(el).backgroundImage)).map(el => el.className).slice(0, 5).join(','),
      blurs: all.filter(el => /blur|drop-shadow/.test(getComputedStyle(el).filter)).length,
    }
  })
  check('모습(어두움): 바탕은 먹색이고, 그라데이션과 빛 번짐이 없음', glow.bg === 'rgb(13, 14, 19)' && glow.gradients === '' && glow.blurs === 0, JSON.stringify(glow))
  await night.close()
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
  /** 같은 기울기로 ms 동안 들고 있는다(센서는 0.1초마다 값을 준다). */
  const hold = async (page: Page, gamma: number, ms: number) => {
    for (let passed = 0; passed <= ms; passed += 100) {
      await send(page, gamma, 40)
      await wait(page, 100)
    }
  }
  const button = (page: Page) =>
    page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('[data-tilt]')!
      const word = el.querySelector<HTMLElement>('[data-tilt-text]')!
      return { hidden: el.hidden, state: el.dataset.state, text: word.textContent ?? '', seen: !el.hidden && word.getBoundingClientRect().width > 20, pressed: el.getAttribute('aria-pressed') }
    })
  const listeners = (page: Page) => page.evaluate(() => (window as any).tiltListeners as number)
  /** 내 창과 바닥의 외곽선(가장 뒤의 물체)이 화면에서 가로로 얼마나 떨어져 있는지(px). 카메라가 돌면 이 값이 달라진다. 그 차이가 사람 눈에 보이는 어긋남이다. */
  const spread = (page: Page) =>
    page.evaluate(() => {
      const x = (name: string) => {
        const box = document.querySelector(`[data-obj="${name}"]`)!.getBoundingClientRect()
        return box.left + box.width / 2
      }
      return x('me') - x('ghost-a')
    })
  /** 단추가 무대의 창을 가리는지, 얼마나 큰지, 위쪽으로도 눌리는지. */
  const place = (page: Page) =>
    page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('[data-tilt]')!
      const chip = el.getBoundingClientRect()
      const over = ['me', 'peer', 'm1', 'm2', 'm3'].filter(name => {
        const obj = document.querySelector<HTMLElement>(`[data-obj="${name}"]`)!
        if (getComputedStyle(obj).visibility === 'hidden') return false
        const box = obj.getBoundingClientRect()
        return chip.left < box.right && chip.right > box.left && chip.top < box.bottom && chip.bottom > box.top
      })
      const stage = document.getElementById('stage')!.getBoundingClientRect()
      return {
        over,
        size: [Math.round(chip.width), Math.round(chip.height)],
        inside: chip.left >= stage.left && chip.right <= stage.right && chip.top >= stage.top,
        reach: !!document.elementFromPoint(chip.left + chip.width / 2, chip.top - 6)?.closest('[data-tilt]') && !!document.elementFromPoint(chip.left + chip.width / 2, chip.bottom + 6)?.closest('[data-tilt]'),
      }
    })

  // ── 허락을 묻는 함수가 없는 기기(예전 Android): 센서 값이 들어오면 단추가 나타나고 바로 돈다 ──
  const phone = await open(browser, '', 382, 580, {}, async page => {
    await page.addInitScript(countListeners)
    await page.addInitScript(() => void delete (DeviceOrientationEvent as any).requestPermission)
  })
  await wait(phone.page, 300)
  check('기울기: 센서 값이 오기 전에는 단추가 숨어 있음', (await button(phone.page)).hidden)
  check('기울기: 무대가 보이고 움직이는 동안 센서를 들음', (await listeners(phone.page)) === 1, String(await listeners(phone.page)))
  await send(phone.page, 0, 40)
  await wait(phone.page, 300)
  const greeted = await button(phone.page)
  check('기울기: 센서 값이 처음 오면 단추가 글자와 함께 나타나 「폰을 기울여 보세요」라고 함', greeted.seen && greeted.state === 'hello' && /기울여/.test(greeted.text), JSON.stringify(greeted))
  await wait(phone.page, 500)
  const level = await spread(phone.page)
  await hold(phone.page, 0.5, 500)
  check('기울기: 손떨림만큼(0.5도)은 돌지 않음', Math.abs((await spread(phone.page)) - level) < 1, `${((await spread(phone.page)) - level).toFixed(2)}px`)
  // 다 기울인 채 들고 있는다. 처음 만든 것은 1.4초 만에 가운데로 돌아가서 사람 눈에 아무 일도 없었다.
  await hold(phone.page, 24, 1200)
  const leaned = (await spread(phone.page)) - level
  check('기울기: 다 기울이면 창과 바닥이 8px 넘게 어긋남(눈에 보임)', Math.abs(leaned) >= 8, `${leaned.toFixed(1)}px`)
  await hold(phone.page, 24, 3000)
  const kept = (await spread(phone.page)) - level
  check('기울기: 기울인 채 3초 뒤에도 절반 넘게 남아 있음', Math.abs(kept) >= Math.abs(leaned) * 0.5 && Math.sign(kept) === Math.sign(leaned), `${leaned.toFixed(1)}px → ${kept.toFixed(1)}px`)
  await hold(phone.page, -24, 1500)
  const other = (await spread(phone.page)) - level
  check('기울기: 반대로 기울이면 반대로 어긋남', Math.sign(other) === -Math.sign(leaned) && Math.abs(other) >= 6, `${other.toFixed(1)}px`)
  await wait(phone.page, 2200)
  const settled = await button(phone.page)
  check('기울기: 잠깐 뒤 단추가 「기울기 켜짐」으로 남음', settled.seen && settled.state === 'on' && settled.pressed === 'true' && /켜짐/.test(settled.text), JSON.stringify(settled))
  const edges = await phone.page.evaluate(() => {
    const stage = document.getElementById('stage')!.getBoundingClientRect()
    return ['me', 'peer'].map(name => {
      const box = document.querySelector(`[data-obj="${name}"]`)!.getBoundingClientRect()
      return Math.round(Math.min(box.left - stage.left, stage.right - box.right))
    })
  })
  check('기울기: 다 기울여도 창의 글이 판 밖으로 잘리지 않음(가장자리에서 -6px 안쪽)', Math.min(...edges) >= -6, edges.join(', '))
  // 왼쪽으로 다 기울이면 내 창의 왼쪽 위 모서리가 윗줄의 멈춤 단추 쪽으로 올라온다. 닿지 않아야 한다.
  await hold(phone.page, -24, 1500)
  const clear = await phone.page.evaluate(() => {
    const pause = document.querySelector('[data-motion]')!.getBoundingClientRect()
    const me = document.querySelector('[data-obj="me"]')!.getBoundingClientRect()
    return Math.round(me.top - pause.bottom)
  })
  check('기울기: 왼쪽으로 다 기울여도 내 창이 멈춤 단추에 닿지 않음(4px 넘게 떨어짐)', clear >= 4, `${clear}px`)
  await phone.page.evaluate(() => scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' as ScrollBehavior }))
  await wait(phone.page, 600)
  check('기울기: 무대가 화면 밖이면 센서를 놓음', (await listeners(phone.page)) === 0, String(await listeners(phone.page)))
  await phone.page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior }))
  await wait(phone.page, 600)
  check('기울기: 무대가 돌아오면 다시 들음', (await listeners(phone.page)) === 1, String(await listeners(phone.page)))
  // 단추로 끄고 켠다
  await phone.page.click('[data-tilt]')
  await wait(phone.page, 300)
  const paused = await button(phone.page)
  check('기울기: 단추를 누르면 꺼지고 「기울기 꺼짐」이 됨', paused.seen && paused.state === 'off' && paused.pressed === 'false' && (await listeners(phone.page)) === 0, JSON.stringify(paused))
  await wait(phone.page, 900)
  const calm = await spread(phone.page)
  await hold(phone.page, 24, 600)
  check('기울기: 끈 동안에는 돌지 않음', Math.abs((await spread(phone.page)) - calm) < 1)
  await phone.page.click('[data-tilt]')
  await wait(phone.page, 300)
  const again = await button(phone.page)
  check('기울기: 다시 누르면 켜짐', again.state === 'hello' && again.pressed === 'true' && (await listeners(phone.page)) === 1, JSON.stringify(again))
  await phone.page.click('[data-motion]')
  await wait(phone.page, 400)
  check('기울기: 모션을 끄면 센서를 놓고 단추가 숨음', (await listeners(phone.page)) === 0 && (await button(phone.page)).hidden, String(await listeners(phone.page)))
  const off = await world(phone.page)
  await hold(phone.page, -24, 500)
  check('기울기: 모션을 끄면 돌지 않음', off === (await world(phone.page)))
  await phone.close()

  // ── 진짜 센서 값의 길(브라우저가 보내는 이벤트)로도 돈다. 위의 시험은 페이지 안에서 만든 이벤트다 ──
  // 브라우저의 가상 센서(방향)에 자세를 넣는다. 그러면 브라우저가 스스로 deviceorientation을 보낸다(isTrusted).
  // 센서 권한을 주고 가상 센서를 켜야 값이 흐른다. 페이지가 센서를 듣기 시작하기 전에(페이지를 열기 전에) 해 둔다:
  // 듣기 시작한 뒤에 켜면 값이 오기도 하고 안 오기도 한다. 값이 바뀔 때만 이벤트가 온다.
  let cdp: Awaited<ReturnType<ReturnType<Page['context']>['newCDPSession']>> | undefined
  const turn = async (gamma: number, beta = 40) => {
    // 앞뒤로 beta도, 좌우로 gamma도 기울인 자세의 사원수
    const b = (beta * Math.PI) / 360, g = (gamma * Math.PI) / 360
    const quaternion = { x: Math.sin(b) * Math.cos(g), y: Math.cos(b) * Math.sin(g), z: Math.sin(b) * Math.sin(g), w: Math.cos(b) * Math.cos(g) }
    for (const type of ['relative-orientation', 'absolute-orientation']) await cdp!.send('Emulation.setSensorOverrideReadings' as any, { type, reading: { quaternion } })
  }
  const real = await open(browser, '', 382, 580, {}, async page => {
    await page.addInitScript(() => {
      delete (DeviceOrientationEvent as any).requestPermission
      ;(window as any).trusted = 0
      addEventListener('deviceorientation', event => void (event.isTrusted && event.gamma != null && (window as any).trusted++))
    })
    await page.context().grantPermissions(['accelerometer', 'gyroscope', 'magnetometer'] as any, { origin: new URL(base).origin })
    cdp = await page.context().newCDPSession(page)
    for (const type of ['relative-orientation', 'absolute-orientation', 'accelerometer', 'gyroscope']) await cdp.send('Emulation.setSensorOverrideEnabled' as any, { enabled: true, type, metadata: { available: true, minimumFrequency: 1, maximumFrequency: 60 } })
    await turn(0)
  })
  await turn(0.2)
  await wait(real.page, 900)
  const flat0 = await spread(real.page)
  for (let i = 0; i < 14; i++) {
    await turn(24 + (i % 2) * 0.2)
    await wait(real.page, 100)
  }
  const moved = (await spread(real.page)) - flat0
  const trusted = await real.page.evaluate(() => (window as any).trusted as number)
  check('기울기: 브라우저가 스스로 보낸 센서 값으로도 단추가 나타나고 창과 바닥이 8px 넘게 어긋남', trusted >= 5 && !(await button(real.page)).hidden && Math.abs(moved) >= 8, `브라우저가 보낸 값 ${trusted}번, ${moved.toFixed(1)}px`)
  await real.close()

  // ── 묻는 함수는 있지만 손짓 없이도 허락하는 기기: 단추를 누르지 않아도 돈다 ──
  const open2 = await open(browser, '', 382, 580, {}, async page => {
    await page.addInitScript(quietHands)
    await page.addInitScript(() => void ((DeviceOrientationEvent as any).requestPermission = () => Promise.resolve('granted')))
  })
  await wait(open2.page, 300)
  await send(open2.page, 0, 40)
  await wait(open2.page, 600)
  const flat = await spread(open2.page)
  await hold(open2.page, 24, 1200)
  const auto = await button(open2.page)
  check('기울기: 손짓 없이 허락하는 기기에서는 누르지 않아도 돌고, 단추가 켜짐으로 보임', Math.abs((await spread(open2.page)) - flat) >= 8 && auto.seen && (auto.state === 'hello' || auto.state === 'on'), JSON.stringify(auto))
  await open2.close()

  // ── 손짓 안에서만 허락을 물을 수 있는 기기(iOS): 단추를 눌러야 켜진다. 손짓은 진짜 누름으로만 친다 ──
  const asked = await open(browser, '', 382, 580, {}, async page => {
    await page.addInitScript(quietHands)
    await page.addInitScript(countListeners)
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
  const offer = await button(asked.page)
  check('기울기: 허락이 필요한 기기에서는 첫 화면에 「기울여 보기」 단추가 글자와 함께 보임', offer.seen && offer.state === 'ask' && /기울여 보기/.test(offer.text), JSON.stringify(offer))
  check('기울기: 누르기 전에는 허락 창을 띄우지 않음', (await asked.page.evaluate(() => (window as any).asked ?? 0)) === 0)
  const first = await place(asked.page)
  check('기울기: 단추가 창을 가리지 않고 무대 안에 있으며, 위아래로 넉넉히 눌림', first.over.length === 0 && first.inside && first.reach && first.size[1] >= 28, JSON.stringify(first))
  await send(asked.page, 0, 40)
  await wait(asked.page, 300)
  const before = await world(asked.page)
  await hold(asked.page, 24, 500)
  check('기울기: 허락 전에는 돌지 않음', before === (await world(asked.page)))
  // 처음 만든 단추는 첫 장면에서만 떴다. 이제는 모든 장면에서 보이고, 어느 장면에서도 창을 가리지 않는다.
  for (const scene of [1, 2, 3]) {
    await toScene(asked.page, scene)
    await wait(asked.page, 1500)
    const there = await place(asked.page)
    check(`기울기: 장면 ${scene + 1}에서도 단추가 보이고 창을 가리지 않음`, !(await button(asked.page)).hidden && there.over.length === 0, JSON.stringify(there))
  }
  await asked.page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior }))
  await wait(asked.page, 900)
  const still0 = await spread(asked.page)
  await asked.page.click('[data-tilt]')
  await wait(asked.page, 150)
  const hello = await button(asked.page)
  check('기울기: 누르면 한 번 묻고, 단추가 「폰을 기울여 보세요」로 바뀜', (await asked.page.evaluate(() => (window as any).asked)) === 1 && hello.seen && hello.state === 'hello', JSON.stringify(hello))
  // 허락하자마자 카메라가 스스로 한 번 흔들린다. 그래서 무엇이 움직이는지 바로 보인다.
  let swing = 0
  for (let i = 0; i < 12; i++) {
    await wait(asked.page, 100)
    swing = Math.max(swing, Math.abs((await spread(asked.page)) - still0))
  }
  check('기울기: 허락하면 카메라가 스스로 한 번 흔들림(4px 넘게)', swing >= 4, `${swing.toFixed(1)}px`)
  await wait(asked.page, 1700)
  const rested = await button(asked.page)
  check('기울기: 흔들림이 가라앉고 단추가 「기울기 켜짐」으로 남음', Math.abs((await spread(asked.page)) - still0) < 1.5 && rested.state === 'on' && rested.seen, `${((await spread(asked.page)) - still0).toFixed(2)}px ${JSON.stringify(rested)}`)
  await send(asked.page, 0, 40)
  await wait(asked.page, 300)
  const base2 = await spread(asked.page)
  await hold(asked.page, 24, 1200)
  check('기울기: 허락 뒤에는 기울이는 대로 돎', Math.abs((await spread(asked.page)) - base2) >= 8, `${((await spread(asked.page)) - base2).toFixed(1)}px`)
  await asked.close()

  // ── 사람이 허락 창에서 거절했거나 브라우저가 막은 기기: 단추가 남아서 까닭을 알린다 ──
  const denied = await open(browser, '', 382, 580, {}, async page => {
    await page.addInitScript(quietHands)
    await page.addInitScript(() => {
      let pressed = false
      addEventListener('click', event => void (pressed = event.isTrusted), true)
      ;(DeviceOrientationEvent as any).requestPermission = () => (pressed ? Promise.resolve('denied') : Promise.reject(new DOMException('needs a user gesture', 'NotAllowedError')))
    })
  })
  await denied.page.waitForFunction(() => !(document.querySelector('[data-tilt]') as HTMLElement).hidden, undefined, { timeout: 5000 }).catch(() => {})
  await denied.page.click('[data-tilt]')
  await wait(denied.page, 200)
  const told = await button(denied.page)
  check('기울기: 막혔으면 단추가 남아서 까닭을 말함', told.seen && told.state === 'denied' && /막음/.test(told.text), JSON.stringify(told))
  const fits = await denied.page.evaluate(() => {
    const bar = document.querySelector('.stage-bar')!.getBoundingClientRect()
    const tools = document.querySelector('.stage-tools')!.getBoundingClientRect()
    const pause = document.querySelector('[data-motion]')!.getBoundingClientRect()
    return { gap: Math.round(tools.left - pause.right), right: Math.round(bar.right - tools.right), sw: document.documentElement.scrollWidth, iw: innerWidth }
  })
  check('기울기: 가장 긴 말에서도 윗줄이 넘치지 않고, 멈춤 단추와 40px 넘게 떨어져 있음', fits.gap >= 40 && fits.right >= 0 && fits.sw <= fits.iw, JSON.stringify(fits))
  await wait(denied.page, 4200)
  const after = await button(denied.page)
  check('기울기: 잠깐 뒤에는 「기울기 꺼짐」으로 남음', after.seen && after.state === 'off' && /꺼짐/.test(after.text), JSON.stringify(after))
  await denied.close()

  // ── 손짓 없이 물으면 「denied」라고 답하는 브라우저: 막힌 것으로 치지 않고 단추를 내민다 ──
  const shy = await open(browser, '', 382, 580, {}, async page => {
    await page.addInitScript(quietHands)
    await page.addInitScript(() => void ((DeviceOrientationEvent as any).requestPermission = () => Promise.resolve('denied')))
  })
  await shy.page.waitForFunction(() => !(document.querySelector('[data-tilt]') as HTMLElement).hidden, undefined, { timeout: 5000 }).catch(() => {})
  check('기울기: 손짓 없이 물어 「denied」를 받아도 「기울여 보기」 단추를 보임', (await button(shy.page)).state === 'ask', JSON.stringify(await button(shy.page)))
  await shy.close()

  // ── 사람이 방금 무엇을 누른 참에는 허락을 알아보지 않는다(그 손짓 덕에 허락 창이 느닷없이 뜬다) ──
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
  check('기울기: 사람이 방금 누른 참이면 허락을 알아보지 않음', (await busy.page.evaluate(() => (window as any).probes)) === 0 && (await button(busy.page)).hidden)
  await busy.page.evaluate(() => void ((window as any).handsBusy = false))
  await busy.page.waitForFunction(() => !(document.querySelector('[data-tilt]') as HTMLElement).hidden, undefined, { timeout: 5000 }).catch(() => {})
  check('기울기: 손짓이 지나가면 한 번 알아보고 단추를 보임', (await busy.page.evaluate(() => (window as any).probes)) === 1 && !(await button(busy.page)).hidden)
  await busy.close()

  // ── 영어 페이지의 단추 말, 그리고 눕힌 휴대폰에서도 윗줄이 창을 가리지 않는지 ──
  const english = await open(browser, 'en/', 594, 368, {}, async page => {
    await page.addInitScript(quietHands)
    await page.addInitScript(() => void ((DeviceOrientationEvent as any).requestPermission = () => Promise.reject(new DOMException('needs a user gesture', 'NotAllowedError'))))
  })
  await english.page.waitForFunction(() => !(document.querySelector('[data-tilt]') as HTMLElement).hidden, undefined, { timeout: 5000 }).catch(() => {})
  const en = await button(english.page)
  const enPlace = await place(english.page)
  check('기울기: 영어 페이지의 단추는 「Try tilting」이고, 눕힌 휴대폰에서도 창을 가리지 않음', en.seen && en.text === 'Try tilting' && enPlace.over.length === 0, JSON.stringify({ en, enPlace }))
  await english.close()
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

// Linux의 머리 없는 Chromium은 글꼴 힌팅을 켜서 글자 폭을 정수로 반올림한다. 그러면 영어 글이 넓어져 한 줄씩 더 접히고 무대가 작아진다.
// Mac, Windows, Android의 브라우저는 소수 폭으로 글을 놓으므로, 힌팅을 꺼서 그것과 같게 잰다(CI는 Linux에서 돈다).
const browser = useWebkit ? await webkit.launch() : await chromium.launch({ args: ['--font-render-hinting=none'] })
console.log(`${useWebkit ? 'WebKit' : 'Chromium'} ${browser.version()} · ${base}`)
const only = process.env.ONLY
const run = (name: string) => !only || only === name
if (run('sizes')) await sizes(browser)
// 단추 전수는 두 엔진에서 다 돈다(Safari는 누른 단추에 초점을 주지 않아서, 단추의 동작이 Chromium과 다를 수 있다)
if (run('sweep')) await sweep(browser)
if (!useWebkit) {
  if (run('buttons')) await buttons(browser)
  if (run('look')) await look(browser)
  if (run('fallbacks')) await fallbacks(browser)
  if (run('tilt')) await tilt(browser)
  if (run('frames')) await frames(browser)
}
await browser.close()
console.log(`\n통과 ${passed} · 실패 ${failed}`)
process.exit(failed ? 1 : 0)
