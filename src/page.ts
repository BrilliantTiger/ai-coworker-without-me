// 소개 페이지의 HTML을 만든다. 한국어(/)와 영어(/en/)가 같은 틀을 쓰고 문구만 다르다(src/i18n).
// 모습은 제품에서 가져온다: 제품 아이콘의 남색 · 흰색 · 산호색과, 제품 대화 화면의 차가운 회백 바탕 · 흰 카드 · 둥근 네모 단추.
// 회사(빛나는 범)의 색과 줄무늬는 쓰지 않는다. 이 페이지는 제품의 것이다.
// 무대(3D) 안의 글도 여기서 진짜 DOM으로 만든다. 그래서 번역되고, 스크립트가 없어도 본문은 다 읽힌다.
import { INSTALL, SITE } from './config'
import type { Dict } from './i18n/ko'

export type Assets = { css: string; js: string; fonts: string; base: string }

const icon = (name: string, cls = '') => `<svg class="i${cls ? ' ' + cls : ''}" aria-hidden="true"><use href="#i-${name}"/></svg>`
const attr = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#39;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

const SPRITE = `<svg class="sprite" aria-hidden="true" focusable="false">
  <symbol id="i-check" viewBox="0 0 24 24"><path d="m5 12.5 4.5 4.5L19 7.5"/></symbol>
  <symbol id="i-x" viewBox="0 0 24 24"><path d="m6.5 6.5 11 11M17.5 6.5l-11 11"/></symbol>
  <symbol id="i-arrow" viewBox="0 0 24 24"><path d="M5 12h14M13 6l6 6-6 6"/></symbol>
  <symbol id="i-down" viewBox="0 0 24 24"><path d="M12 5v14M6 13l6 6 6-6"/></symbol>
  <symbol id="i-out" viewBox="0 0 24 24"><path d="M9 7h8v8M17 7 7 17"/></symbol>
  <symbol id="i-menu" viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16"/></symbol>
  <symbol id="i-copy" viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M5.5 15H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v.5"/></symbol>
  <symbol id="i-sun" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6"/></symbol>
  <symbol id="i-moon" viewBox="0 0 24 24"><path d="M20 14.2A8.2 8.2 0 0 1 9.8 4a8.2 8.2 0 1 0 10.2 10.2z"/></symbol>
  <symbol id="i-pause" viewBox="0 0 24 24"><path d="M8.5 5.5v13M15.5 5.5v13"/></symbol>
  <symbol id="i-play" viewBox="0 0 24 24"><path d="M8.5 5.8v12.4l10-6.2z"/></symbol>
  <symbol id="i-globe" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.5 3.9 5.5 3.9 9s-1.3 6.5-3.9 9c-2.6-2.5-3.9-5.5-3.9-9S9.4 5.5 12 3z"/></symbol>
  <symbol id="i-tilt" viewBox="0 0 24 24"><rect x="8" y="4" width="8" height="16" rx="2" transform="rotate(16 12 12)"/><path d="M3.6 10c.6-1.9 1.7-3.4 3.2-4.4M20.4 14c-.6 1.9-1.7 3.4-3.2 4.4"/></symbol>
  <symbol id="i-github" viewBox="0 0 24 24"><path d="M9 19c-4.3 1.4-4.3-2.5-6-3m12 5v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12.3 12.3 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21"/></symbol>
</svg>`

/** 제품의 표식: 제품 아이콘(plugin/.claude-plugin/icon.png)을 선으로 다시 그린 것이다.
    남색 바탕에 흰 말풍선(남색 점 셋)과 산호색 말풍선(흰 점 셋). 색은 테마와 상관없이 같다. */
// 자리는 아이콘(1024px)의 픽셀을 재서 64로 줄인 값이다: 말풍선의 몸, 꼬리의 뿌리와 끝, 점의 가운데와 반지름.
// 산호색 말풍선의 둘레에는 남색 띠(0.75)가 있다. 그래서 같은 모양을 남색 선으로 먼저 그리고 그 위에 산호색을 채운다.
const MARK_CORAL = 'M28.625 30H48.19A6.75 6.75 0 0 1 54.94 36.75V45.69A6.75 6.75 0 0 1 50.95 51.85L53 58.6L45.44 52.44H28.625A6.75 6.75 0 0 1 21.875 45.69V36.75A6.75 6.75 0 0 1 28.625 30Z'
export const MARK_ART = `<rect width="64" height="64" rx="14" fill="#24295c"/><path fill="#fff" d="M16.125 11.875H36.31A6.75 6.75 0 0 1 43.06 18.625V27.31A6.75 6.75 0 0 1 36.31 34.06H20.5L12.56 40.5L14.31 33.81A6.75 6.75 0 0 1 9.375 27.31V18.625A6.75 6.75 0 0 1 16.125 11.875Z"/><path fill="#24295c" stroke="#24295c" stroke-width="1.5" stroke-linejoin="round" d="${MARK_CORAL}"/><path fill="#f2845c" d="${MARK_CORAL}"/><g fill="#24295c"><circle cx="19.06" cy="23.13" r="2.19"/><circle cx="26.25" cy="23.13" r="2.19"/><circle cx="33.44" cy="23.13" r="2.19"/></g><g fill="#fff"><circle cx="31.25" cy="41.06" r="2.19"/><circle cx="38.44" cy="41.06" r="2.19"/><circle cx="45.63" cy="41.06" r="2.19"/></g>`
export const MARK = `<svg class="mark" viewBox="0 0 64 64" aria-hidden="true">${MARK_ART}</svg>`

/** 명령의 글. 줄마다 한 덩이(.cl), 낱말마다 한 덩이(.tk)로 싼다. 그래서 낱말 사이에서만 줄이 바뀌고(「--marketplace」가 「--」 뒤에서 갈라지지 않는다),
    이어진 줄은 들여 써서 새 명령과 가려진다. 글자는 그대로라 복사한 글은 달라지지 않는다. */
const codeHtml = (code: string) => {
  const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const lines = code.split('\n')
  return lines.map((line, index) => `<span class="cl">${line.split(' ').map(word => (word ? `<span class="tk">${escape(word)}</span>` : '')).join(' ')}${index < lines.length - 1 ? '\n' : ''}</span>`).join('')
}
/** 명령 한 칸. 위 줄에 어디에 치는지와 복사 단추가 있고, 그 아래에 명령이 있다(단추가 명령을 가리지 않는다). */
const cmd = (t: Dict, id: string, code: string, where: string, label: string, file = false) =>
  `<div class="cmd${file ? ' cmd--file' : ''}"><div class="cmd-top"><span class="cmd-where">${where}</span><span class="copy"><span class="tip" role="status"></span><button type="button" class="copy-button" data-copy="${id}" aria-label="${label} ${t.setup.copyOf}">${icon('copy', 'i-copy')}${icon('check', 'i-done')}<span>${t.setup.copy}</span></button></span></div><pre><code id="${id}">${codeHtml(code)}</code></pre></div>`

// ── 무대 ──
// 세션 창 하나. 머리줄(상태 점, 누구인지, AI의 이름, 폴더)과 쌓이는 줄. 줄은 장면이 하나씩 켠다(data-ln).
// 터미널 흉내(명령 제목, 프롬프트 기호)는 내지 않는다: MCP를 쓰는 AI는 터미널만이 아니다.
const ln = (key: string, html: string, cls = '') => `<p class="ln${cls ? ' ' + cls : ''}" data-ln="${key}">${html}</p>`
const said = (key: string, html: string) => ln(key, `<span class="tx">${html}</span>`, 'pr')

function stage(t: Dict) {
  const s = t.stage
  const log = (key: string, html: string, cls = '') => ln(key, `<span class="lg">${s.log}</span><span class="tx">${html}</span>`, cls)
  // 좁은 무대에서는 사람이 한 말 줄을 보이지 않는다. 그 줄 대신 무엇을 물었는지를 적은 짧은 글을 쓴다.
  const both = (wide: string, small: string) => `<span class="w-wide">${wide}</span><span class="w-small">${small}</span>`
  const term = (name: string, who: { who: string; app: string; title: string }, lines: string[]) =>
    `<div class="obj term" data-obj="${name}"><div class="face"><div class="term-bar"><i class="dot"></i><b class="who">${who.who}</b><span class="app">${who.app}</span><span class="ttl">${who.title}</span></div><div class="term-body">${lines.join('')}</div></div></div>`
  // 작은 창의 이름은 "앱 · Claude Code" 꼴이다. 좁은 무대에서는 앞의 이름만 보인다.
  const mini = (name: string, title: string) =>
    `<div class="obj term mini" data-obj="${name}"><div class="face"><i class="dot"></i><span class="ttl">${title.replace(/ · (.*)$/, '<span class="via"> · $1</span>')}</span><span class="st"><span class="ln" data-ln="read">${s.reading}</span><span class="ln" data-ln="done">${s.answered}</span></span></div></div>`
  return `<div class="stage" id="stage" aria-hidden="true" data-words='${attr(JSON.stringify(s.words))}'>
      <div class="stage-view"><div class="world">
        <div class="obj ghost ghost-a" data-obj="ghost-a"></div>
        <div class="obj ghost ghost-b" data-obj="ghost-b"></div>
        <div class="obj shade" data-obj="shade-me"></div>
        <div class="obj shade" data-obj="shade-peer"></div>
        ${mini('m1', s.members[0])}
        ${mini('m2', s.members[1])}
        ${mini('m3', s.members[2])}
        ${term('me', s.me, [
          said('d-prompt', s.prompt),
          log('d-sent', both(s.meSent, s.meSentShort)),
          log('d-got', s.meGot),
          said('g-prompt', s.groupPrompt),
          log('g-sent', both(s.groupSent, s.groupSentShort)),
          log('g-some', s.groupSome),
          log('g-all', s.groupAll),
          log('e-sent', s.e2eSent),
          said('e-draft', s.draft),
          log('e-blocked', s.blocked, 'warn'),
          log('h-ask', s.meAsk),
          log('h-decided', s.meDecided),
          log('h-saved', s.saved),
        ])}
        ${term('peer', s.peer, [
          log('idle', s.idle, 'idle'),
          log('d-got', s.peerGot),
          log('d-sent', s.peerSent),
          log('g-got', s.groupGot),
          log('g-sent', s.groupAnswered),
          log('e-got', s.e2eGot),
          log('h-wait', s.peerWait),
          log('h-decided', s.peerDecided),
          log('h-saved', s.saved),
        ])}
        <div class="obj askw" data-obj="ask"><div class="face">
          <p class="askw-k">${s.decideTitle}</p>
          <p class="askw-q">${s.decideAsk}</p>
          <ul class="askw-opts"><li data-opt="1"><b>1</b><span>${s.opt1}</span><em>${s.recommend}</em></li><li data-opt="2"><b>2</b><span>${s.opt2}</span></li></ul>
          <p class="askw-sent">${icon('check')}${s.decideSent}</p>
        </div></div>
        <div class="obj paper" data-obj="paper"><div class="face">
          <p class="paper-k">${s.agreeTitle}</p>
          <dl class="paper-rows">${s.agreeRows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
          <p class="paper-foot">${s.agreeFoot}</p>
        </div></div>
      </div></div>
    </div>`
}

export function render(t: Dict, assets: Assets): string {
  const base = assets.base
  const url = SITE.origin + SITE.path + t.dir
  const ga = SITE.gaId
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: 'AI Co-worker Without Me',
    alternateName: 'coworker',
    applicationCategory: 'DeveloperApplication',
    operatingSystem: 'macOS, Windows',
    softwareVersion: SITE.version,
    url,
    description: t.meta.description,
    license: 'https://opensource.org/license/mit',
    codeRepository: SITE.repo,
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    publisher: { '@type': 'Organization', name: 'Brilliant Tiger', url: SITE.company },
  }
  const faqItems = t.faq.items.filter((_, index) => ga || index !== t.faq.items.length - 1)
  // 플러그인이 있는 셋(Claude Code, Codex, Antigravity)과, MCP 서버로 직접 등록하는 그 밖의 AI
  const tools = [
    ['claude', 'Claude Code'],
    ['codex', 'Codex'],
    ['antigravity', 'Antigravity'],
    ['other', t.setup.otherTab],
  ]
  const two = (n: number) => String(n).padStart(2, '0')

  type Tool = 'claude' | 'codex' | 'antigravity' | 'other'
  const installSteps = (tool: Tool, os: 'mac' | 'win') => {
    const st = t.setup.steps
    const id = (name: string) => `c-${tool}-${os}-${name}`
    const where = os === 'mac' ? 'Terminal' : 'PowerShell'
    const mac = os === 'mac'
    const paras = (list: string[]) => list.map(text => `<p>${text}</p>`).join('')
    const steps: string[] = []
    steps.push(`<li><h3>${mac ? st.bun : st.bunWin}</h3>${cmd(t, id('bun'), mac ? INSTALL.bunMac : INSTALL.bunWin, where, 'Bun')}<p>${mac ? st.bunNoteMac : st.bunNoteWin}</p></li>`)
    if (tool === 'other') {
      // 플러그인이 없는 AI: 파일 하나를 받고, 그 AI의 MCP 설정에 실행 명령을 넣는다
      steps.push(`<li><h3>${st.otherGet}</h3>${cmd(t, id('get'), mac ? INSTALL.otherGetMac : INSTALL.otherGetWin, where, 'coworker.js')}<p>${st.otherGetNote}</p></li>`)
      steps.push(`<li><h3>${st.otherAdd}</h3>${cmd(t, id('json'), mac ? INSTALL.otherJsonMac : INSTALL.otherJsonWin, st.otherWhere, st.otherWhere, true)}${paras(mac ? st.otherAddNoteMac : st.otherAddNoteWin)}<p>${st.otherArrNote}</p>${cmd(t, id('arr'), mac ? INSTALL.otherArrMac : INSTALL.otherArrWin, st.otherArrWhere, st.otherArrWhere, true)}</li>`)
      steps.push(`<li><h3>${st.run}</h3><p>${st.otherRun}</p><p>${st.otherHttp}</p></li>`)
      return `<ol class="todo" data-tool="${tool}" data-os="${os}">${steps.join('')}</ol>`
    }
    const plugin = { claude: [INSTALL.claude, 'Claude Code'], codex: [INSTALL.codex, 'Codex'], antigravity: [INSTALL.antigravity, 'Antigravity'] }[tool]
    steps.push(`<li><h3>${st.plugin}</h3>${cmd(t, id('plugin'), plugin[0], where, plugin[1])}${tool === 'antigravity' ? `<p>${st.agyNote}</p>` : ''}</li>`)
    if (tool === 'claude') {
      // 처음 켤 때 채널 허용 목록에 넣고, 그 뒤로는 claude만 쳐도 채널로 켜진다. 안 되면 그 PC에서 칠 명령을 안내한다.
      steps.push(`<li><h3>${st.run}</h3>${cmd(t, id('run'), INSTALL.run, where, 'claude')}${paras(mac ? st.runNoteMac : st.runNoteWin)}</li>`)
      steps.push(`<li><h3>${st.fix}</h3>${paras(mac ? st.fixNoteMac : st.fixNoteWin)}${cmd(t, id('setup'), mac ? INSTALL.setupMac : INSTALL.setupWin, where, 'setup-channel')}<p>${st.fixDev}</p>${cmd(t, id('dev'), INSTALL.runDev, where, st.fixDevLabel)}<p>${st.fixTeam}</p></li>`)
    } else if (tool === 'codex') {
      steps.push(`<li><h3>${st.run}</h3>${cmd(t, id('run'), INSTALL.runCodex, where, 'codex')}<p>${mac ? st.runCodex : st.runCodexWin}</p></li>`)
    } else {
      steps.push(`<li><h3>${st.run}</h3>${paras(mac ? st.runAgy : st.runAgyWin)}</li>`)
    }
    return `<ol class="todo" data-tool="${tool}" data-os="${os}">${steps.join('')}</ol>`
  }

  return `<!doctype html>
<html lang="${t.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>${t.meta.title}</title>
<meta name="description" content="${t.meta.description}">
<meta name="theme-color" content="#F4F4F7" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0D0E13" media="(prefers-color-scheme: dark)">
<link rel="canonical" href="${url}">
<link rel="alternate" hreflang="ko" href="${SITE.origin + SITE.path}">
<link rel="alternate" hreflang="en" href="${SITE.origin + SITE.path}en/">
<link rel="alternate" hreflang="x-default" href="${SITE.origin + SITE.path}en/">
<link rel="icon" type="image/svg+xml" href="${base}assets/icon.svg">
<link rel="icon" type="image/png" sizes="256x256" href="${base}assets/icon.png">
<link rel="apple-touch-icon" href="${base}assets/icon.png">
<meta property="og:type" content="website">
<meta property="og:site_name" content="AI Co-worker Without Me">
<meta property="og:title" content="${t.meta.ogTitle}">
<meta property="og:description" content="${t.meta.ogDescription}">
<meta property="og:image" content="${SITE.origin + SITE.path + t.meta.ogImage}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:url" content="${url}">
<meta property="og:locale" content="${t.locale}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${t.meta.ogTitle}">
<meta name="twitter:description" content="${t.meta.ogDescription}">
<meta name="twitter:image" content="${SITE.origin + SITE.path + t.meta.ogImage}">
<style>${assets.fonts}</style>
<link rel="stylesheet" href="${base}${assets.css}">
<script>
// 그리기 전에 정한다: 스크립트가 도는지(js), 움직임을 켤지(on), 밝게 볼지 어둡게 볼지(data-theme).
// 테마는 이 페이지의 자리(cw-theme)에 기억한다.
// 움직임은 이 브라우저에 기억해 둔 선택이 있으면 그것을, 없으면 운영체제의 「동작 줄이기」를 따른다.
(function () {
  var root = document.documentElement, motion = null, theme = null
  root.classList.add('js')
  try { motion = localStorage.getItem('cw-motion'); theme = localStorage.getItem('cw-theme') } catch (e) {}
  if (theme === 'light' || theme === 'dark') root.setAttribute('data-theme', theme)
  if (motion ? motion === 'on' : !matchMedia('(prefers-reduced-motion: reduce)').matches) root.classList.add('on')
  // 나머지 스크립트를 받지 못하면 숨겨 둔 것을 그대로 보여 준다
  setTimeout(function () { if (!window.cwReady) root.classList.remove('js') }, 4000)
})()
</script>${
    ga
      ? `
<script>
// 방문 통계(Google Analytics 4). 브라우저가 추적 거부(GPC, Do Not Track)를 알리면 불러오지 않는다.
// 올라간 사이트(${new URL(SITE.origin).hostname})에서만 불러온다. 로컬 미리보기와 자동화된 브라우저(검사 도구)는 세지 않는다.
// 광고용 신호는 끈다. 플러그인과는 상관없다. 플러그인은 아무 통계도 보내지 않는다.
(function () {
  var n = navigator
  if (location.hostname !== '${new URL(SITE.origin).hostname}' || n.webdriver) return
  if (n.globalPrivacyControl || n.doNotTrack === '1' || window.doNotTrack === '1') return
  window.dataLayer = window.dataLayer || []
  window.gtag = function () { dataLayer.push(arguments) }
  gtag('js', new Date())
  gtag('config', '${ga}', { allow_google_signals: false, allow_ad_personalization_signals: false })
  var s = document.createElement('script')
  s.async = true
  s.src = 'https://www.googletagmanager.com/gtag/js?id=${ga}'
  document.head.appendChild(s)
})()
</script>`
      : ''
  }
<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>
</head>
<body id="top">
${SPRITE}
<a class="skip" href="#main">${t.skip}</a>


<header class="nav" data-nav>
  <div class="wrap nav-inner">
    <a class="brand" href="#top">${MARK}<span>coworker</span></a>
    <nav class="nav-links" aria-label="${t.nav.label}">
      <button class="iconbtn nav-menu" type="button" popovertarget="site-menu" aria-label="${t.nav.menu}">${icon('menu')}</button>
      <ul id="site-menu" class="site-menu" popover>
        <li><a href="#how" data-jump>${t.nav.how}</a></li>
        <li><a href="#viewer" data-jump>${t.nav.demo}</a></li>
        <li class="menu-only"><a href="#install" data-jump>${t.nav.install}</a></li>
        <li><a href="#more" data-jump>${t.nav.more}</a></li>
      </ul>
    </nav>
    <div class="nav-tools">
      <a class="nav-lang" href="${t.other.href}" hreflang="${t.other.lang}" lang="${t.other.lang}" title="${t.other.go}" aria-label="${t.other.go}" data-ev="lang_switch" data-ev-to="${t.other.lang}" data-lang-link>${icon('globe')}<span class="lang-code">${t.other.short}</span><span class="lang-name">${t.other.label}</span></a>
      <button class="iconbtn theme-toggle" type="button" data-theme-toggle data-dark="${t.nav.toDark}" data-light="${t.nav.toLight}" aria-label="${t.nav.toDark}" title="${t.nav.toDark}">${icon('moon', 'i-moon')}${icon('sun', 'i-sun')}</button>
      <a class="iconbtn nav-github" href="${SITE.repo}" aria-label="${t.nav.github}" title="${t.nav.github}" data-ev="github_click" data-ev-at="header">${icon('github')}</a>
      <a class="btn btn--small btn--primary nav-cta" href="#install" data-jump data-ev="cta_click" data-ev-at="header">${t.nav.install}</a>
    </div>
  </div>
</header>

<main id="main" tabindex="-1">

<section class="hero" id="hero" aria-labelledby="hero-title">
  <div class="wrap hero-grid">
    <div class="hero-head">
      <p class="eyebrow rise" style="--i:0">${t.hero.eyebrow}</p>
      <h1 id="hero-title" class="rise" style="--i:1">${t.hero.title.map(line => `<span class="line">${line}</span>`).join(' ')}</h1>
    </div>
    <div class="hero-side rise" style="--i:2">
      <p class="lede lede-long">${t.hero.lede}</p>
      <p class="lede lede-short">${t.hero.ledeShort}</p>
      <p class="lede lede-tiny">${t.hero.ledeTiny}</p>
      <div class="cta">
        <a class="btn btn--primary btn--lg" href="#install" data-jump data-ev="cta_click" data-ev-at="hero">${t.hero.install}${icon('down')}</a>
        <a class="btn btn--ghost btn--lg" href="#viewer" data-jump data-ev="demo_click" data-ev-at="hero">${t.hero.demo}</a>
      </div>
      <ul class="facts">${t.hero.facts.map(text => `<li>${text}</li>`).join('')}</ul>
    </div>
  </div>
</section>

<section class="show" id="how" tabindex="-1" aria-labelledby="show-title">
  <div class="show-pin">
    <div class="wrap show-inner">
      <h2 class="sr" id="show-title">${t.show.kicker}: ${t.show.title}</h2>
      ${stage(t)}
      <div class="stage-bar">
        <div class="stage-left">
          <button type="button" class="sbtn sbtn-icon" data-motion aria-pressed="true" data-on="${t.nav.motionOn}" data-off="${t.nav.motionOff}">${icon('pause', 'i-pause')}${icon('play', 'i-play')}</button>
          <span class="stage-note">${t.show.note}</span>
        </div>
        <div class="stage-tools">
          <button type="button" class="sbtn" data-tilt hidden data-state="ask" aria-pressed="false" data-ask="${t.tilt.ask}" data-hello="${t.tilt.hello}" data-on="${t.tilt.on}" data-off="${t.tilt.off}" data-denied="${t.tilt.denied}">${icon('tilt')}<i class="led"></i><span data-tilt-text>${t.tilt.ask}</span></button>
        </div>
      </div>
      <div class="show-bar">
        <p class="eyebrow">${t.show.kicker}</p>
        <div class="show-tabs" role="tablist" aria-label="${t.show.tabsLabel}">
          ${t.show.steps.map((step, index) => `<button type="button" role="tab" id="show-tab-${index}" aria-controls="cap-${index}" aria-selected="${index === 0}" data-tab="${index}"><b>${two(index + 1)}</b><span>${step.tab}</span><i></i></button>`).join('')}
        </div>
        <div class="show-tools">
          <a class="tool show-skip" href="#viewer" data-jump>${t.show.skip}${icon('down')}</a>
        </div>
      </div>
      <div class="caps">
        ${t.show.steps
          .map(
            (step, index) => `<article class="cap${index === 0 ? ' is-active' : ''}" id="cap-${index}" role="tabpanel" aria-labelledby="show-tab-${index}" data-cap="${index}">
          <h3><span class="cap-no">${two(index + 1)}</span>${step.title}</h3>
          <p class="cap-body">${step.body}</p>
          <ul class="cap-points">${step.points.map(point => `<li>${point}</li>`).join('')}</ul>
        </article>`,
          )
          .join('\n        ')}
      </div>
    </div>
  </div>
</section>

<section class="section viewer" id="viewer" tabindex="-1" aria-labelledby="viewer-title">
  <div class="wrap">
    <header class="section-head" data-reveal>
      <p class="eyebrow">${t.viewer.kicker}</p>
      <h2 id="viewer-title">${t.viewer.title}</h2>
      <p class="lede">${t.viewer.sub}${t.viewer.koOnly ? ' ' + t.viewer.koOnly : ''}</p>
    </header>
    <div class="shot" id="shot" data-reveal>
      <div class="shot-bar"><span class="shot-url" aria-hidden="true">${t.viewer.url}</span><button type="button" class="tool shot-leave" data-shot-leave hidden>${t.viewer.leave}<kbd>${t.viewer.leaveKey}</kbd></button></div>
      <div class="shot-view" id="shotView" data-src-light="${base}demo/embed-light.html" data-src-dark="${base}demo/embed.html" data-title="${t.viewer.frameTitle}">
        <p class="shot-still">${t.viewer.loading}</p>
      </div>
    </div>
    <div class="shot-foot" data-reveal>
      <p class="shot-note">${t.viewer.note}</p>
      <div class="cta">
        <button type="button" class="btn btn--primary shot-try" data-shot-try data-ev="demo_try">${t.viewer.touch}</button>
        <a class="btn btn--primary shot-open" href="${base}demo/" data-ev="demo_open" data-ev-at="touch">${t.viewer.open}${icon('arrow')}</a>
        <a class="btn btn--ghost shot-new" href="${base}demo/" target="_blank" rel="noopener" data-ev="demo_open" data-ev-at="foot">${t.viewer.openNew}${icon('out')}</a>
      </div>
    </div>
    <ul class="points">${t.viewer.points.map(([head, text]) => `<li data-reveal><h3>${head}</h3><p>${text}</p></li>`).join('')}</ul>
  </div>
</section>

<section class="section section--tint setup-sec" id="install" tabindex="-1" aria-labelledby="install-title">
  <div class="wrap">
    <header class="section-head" data-reveal>
      <p class="eyebrow">${t.setup.kicker}</p>
      <h2 id="install-title">${t.setup.title}</h2>
      <p class="lede">${t.setup.sub}</p>
    </header>
    <ul class="before" data-reveal>${t.setup.before.map(text => `<li>${text}</li>`).join('')}</ul>
    <div class="setup-grid">
      <div class="setup" id="setup" data-tool="claude" data-os="mac" data-reveal>
        <div class="setup-top">
          <div class="seg seg--tools" role="group" aria-label="${t.setup.toolLabel}">${tools.map(([key, name], index) => `<button type="button" data-tool-pick="${key}" aria-pressed="${index === 0}">${name}</button>`).join('')}</div>
          <div class="seg" role="group" aria-label="${t.setup.osLabel}"><button type="button" data-os-pick="mac" aria-pressed="true">Mac</button><button type="button" data-os-pick="win" aria-pressed="false">Windows</button></div>
        </div>
        ${installSteps('claude', 'mac')}
        ${installSteps('claude', 'win')}
        ${installSteps('codex', 'mac')}
        ${installSteps('codex', 'win')}
        ${installSteps('antigravity', 'mac')}
        ${installSteps('antigravity', 'win')}
        ${installSteps('other', 'mac')}
        ${installSteps('other', 'win')}
        <p class="setup-more">${t.setup.more}</p>
      </div>
      <aside class="after" id="use" data-reveal>
        <h3 class="after-h">${t.setup.sayTitle}</h3>
        <ol class="say">${t.setup.say.map(([words, text]) => `<li><q>${words}</q><p>${text}</p></li>`).join('')}</ol>
        <h3 class="after-h">${t.setup.keysTitle}</h3>
        <dl class="keys">${t.setup.keys.map(([name, badge, text]) => `<div><dt>${name}${badge ? `<span class="chip">${badge}</span>` : ''}</dt><dd>${text}</dd></div>`).join('')}</dl>
        <h3 class="after-h">${t.setup.envTitle}</h3>
        <dl class="env">${t.setup.env
          .map(
            ([title, items]) => `<div><dt>${title}</dt><dd><ul>${items
              .map(([state, name, note]) => `<li${state === 'no' ? ' class="no"' : ''}>${icon(state === 'no' ? 'x' : 'check')}<span><span class="sr">${state === 'no' ? t.setup.noWord : t.setup.okWord}: </span>${name}${note ? `<small>${note}</small>` : ''}</span></li>`)
              .join('')}</ul></dd></div>`,
          )
          .join('')}</dl>
      </aside>
    </div>
  </div>
</section>

<section class="section more" id="more" tabindex="-1" aria-labelledby="more-title">
  <div class="wrap">
    <header class="section-head" data-reveal>
      <p class="eyebrow">${t.more.kicker}</p>
      <h2 id="more-title">${t.more.title}</h2>
    </header>
    <ul class="feats" id="features">${t.more.features.map(([title, text]) => `<li data-reveal><h3>${title}</h3><p>${text}</p></li>`).join('')}</ul>

    <article class="versus" id="why" aria-labelledby="versus-title" data-reveal>
      <header class="versus-head">
        <h3 id="versus-title">${t.more.versusTitle}</h3>
        <p>${t.more.versusLede}</p>
      </header>
      <div class="versus-table">
        <table>
          <caption class="sr">${t.more.versusCaption}</caption>
          <thead><tr><td></td><th scope="col">${t.more.versusA}</th><th scope="col">${t.more.versusB}</th></tr></thead>
          <tbody>${t.more.versusRows.map(([head, a, b]) => `<tr><th scope="row">${head}</th><td data-label="${t.more.versusA}">${a}</td><td data-label="${t.more.versusB}">${b}</td></tr>`).join('')}</tbody>
        </table>
      </div>
      <p class="versus-foot">${t.more.versusFoot}</p>
      <p class="versus-src">${t.more.versusSrc}</p>
    </article>

    <div class="faq" id="faq" data-reveal>
      <h3 class="faq-h">${t.faq.title}</h3>
      <div class="faq-list">
        ${faqItems.map(([question, answer]) => `<details><summary>${question}</summary><div class="faq-a"><p>${answer}</p></div></details>`).join('\n        ')}
      </div>
    </div>
  </div>
</section>

<section class="finale" aria-labelledby="finale-title">
  <div class="wrap">
    <div class="finale-card" data-reveal>
      ${MARK}
      <div class="finale-words">
        <h2 id="finale-title">${t.finale.title.join(' ')}</h2>
        <p class="finale-text">${t.finale.text} ${t.finale.eyebrow}.</p>
      </div>
      <div class="cta">
        <a class="btn btn--on-field btn--lg" href="#install" data-jump data-ev="cta_click" data-ev-at="finale">${t.finale.install}</a>
        <a class="btn btn--ghost-field btn--lg" href="${SITE.repo}" data-ev="github_click" data-ev-at="finale">${icon('github')}${t.finale.github}</a>
      </div>
    </div>
  </div>
</section>

</main>

<footer class="footer">
  <div class="wrap footer-grid">
    <div>
      <a class="foot-brand" href="#top">${MARK}<span>AI Co-worker Without Me</span></a>
      <p class="foot-by">v${SITE.version} · MIT · © <a href="${SITE.company}">Brilliant Tiger</a></p>
      <p class="foot-fine">${t.footer.fine}${ga ? ' ' + t.footer.stats : ''}</p>
    </div>
    <ul class="foot-links">
      ${t.footer.links.map(([text, href]) => `<li><a href="${href}">${text}</a></li>`).join('')}
      <li><a href="${t.other.href}" hreflang="${t.other.lang}" lang="${t.other.lang}" data-ev="lang_switch" data-ev-to="${t.other.lang}">${t.other.label}</a></li>
    </ul>
  </div>
</footer>

<script type="module" src="${base}${assets.js}"></script>
</body>
</html>
`
}
