// 소개 페이지의 HTML을 만든다. 한국어(/)와 영어(/en/)가 같은 틀을 쓰고 문구만 다르다(src/i18n).
// 무대(3D) 안의 글도 여기서 진짜 DOM으로 만든다. 그래서 번역되고, 스크립트가 없어도 본문은 다 읽힌다.
import { INSTALL, SITE } from './config'
import type { Dict } from './i18n/ko'

export type Assets = { css: string; js: string; fonts: string; base: string }

const icon = (name: string, cls = '') => `<svg class="i${cls ? ' ' + cls : ''}" aria-hidden="true"><use href="#i-${name}"/></svg>`

const SPRITE = `<svg class="sprite" aria-hidden="true" focusable="false">
  <symbol id="i-check" viewBox="0 0 24 24"><path d="m5 12.5 4.5 4.5L19 7.5"/></symbol>
  <symbol id="i-x" viewBox="0 0 24 24"><path d="m6.5 6.5 11 11M17.5 6.5l-11 11"/></symbol>
  <symbol id="i-arrow" viewBox="0 0 24 24"><path d="M5 12h14M13 6l6 6-6 6"/></symbol>
  <symbol id="i-down" viewBox="0 0 24 24"><path d="M12 5v14M6 13l6 6 6-6"/></symbol>
  <symbol id="i-out" viewBox="0 0 24 24"><path d="M9 7h8v8M17 7 7 17"/></symbol>
  <symbol id="i-menu" viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16"/></symbol>
  <symbol id="i-copy" viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M5.5 15H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v.5"/></symbol>
  <symbol id="i-eye" viewBox="0 0 24 24"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/></symbol>
  <symbol id="i-bolt" viewBox="0 0 24 24"><path d="M13 2.5 5 13.5h6l-1 8 8-11h-6z"/></symbol>
  <symbol id="i-group" viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.2"/><path d="M3 19.5a6 6 0 0 1 12 0M15.5 5.2a3.2 3.2 0 0 1 0 5.6M17.5 14.3a6 6 0 0 1 3.5 5.2"/></symbol>
  <symbol id="i-clip" viewBox="0 0 24 24"><path d="m20 11.5-8.2 8.2a5 5 0 0 1-7.1-7.1l8.6-8.6a3.4 3.4 0 0 1 4.8 4.8l-8.3 8.3a1.8 1.8 0 0 1-2.5-2.5l7.2-7.2"/></symbol>
  <symbol id="i-bell" viewBox="0 0 24 24"><path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15zM10 21a2.2 2.2 0 0 0 4 0"/></symbol>
  <symbol id="i-decide" viewBox="0 0 24 24"><circle cx="10" cy="7.5" r="3.5"/><path d="M3.5 20a6.5 6.5 0 0 1 9.6-5.7M14.5 18l2.3 2.3 4.2-4.6"/></symbol>
  <symbol id="i-doc" viewBox="0 0 24 24"><path d="M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM14 3v5h5M9 13h6M9 17h4"/></symbol>
  <symbol id="i-shield" viewBox="0 0 24 24"><path d="M12 3 5 6v5c0 4.4 2.9 8.2 7 10 4.1-1.8 7-5.6 7-10V6zM9.5 9.8l5 5M14.5 9.8l-5 5"/></symbol>
  <symbol id="i-lock" viewBox="0 0 24 24"><rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5M12 14.5v2"/></symbol>
  <symbol id="i-loop" viewBox="0 0 24 24"><path d="M19.5 12a7.5 7.5 0 0 1-12.9 5.2M4.5 12a7.5 7.5 0 0 1 12.9-5.2M17.5 3v4h-4M6.5 21v-4h4"/></symbol>
  <symbol id="i-keep" viewBox="0 0 24 24"><path d="M4 7.5 12 4l8 3.5v9L12 20l-8-3.5zM4 7.5l8 3.5 8-3.5M12 11v9"/></symbol>
  <symbol id="i-move" viewBox="0 0 24 24"><rect x="3" y="5" width="8" height="14" rx="2"/><rect x="13" y="5" width="8" height="14" rx="2"/><path d="M8.5 12h7M13.5 9.5 16 12l-2.5 2.5"/></symbol>
  <symbol id="i-key" viewBox="0 0 24 24"><circle cx="8" cy="15" r="4"/><path d="m11 12 8.5-8.5M16 6.5l2.5 2.5M13.5 9l2 2"/></symbol>
  <symbol id="i-play" viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z"/></symbol>
  <symbol id="i-pause" viewBox="0 0 24 24"><path d="M8 5.5v13M16 5.5v13"/></symbol>
  <symbol id="i-motion" viewBox="0 0 24 24"><path d="M3 12c2.5-5 5-5 7.5 0s5 5 7.5 0c1-2 2-3.2 3-3.6"/></symbol>
  <symbol id="i-hand" viewBox="0 0 24 24"><path d="M8.5 12V5.5a1.5 1.5 0 0 1 3 0V11M11.5 11V4.5a1.5 1.5 0 0 1 3 0V11M14.5 11V6.5a1.5 1.5 0 0 1 3 0V14c0 4-2.5 7-6 7s-5-2-6.5-5l-1.2-2.6a1.5 1.5 0 0 1 2.6-1.4l1.6 2.5"/></symbol>
  <symbol id="i-github" viewBox="0 0 24 24"><path d="M9 19c-4.3 1.4-4.3-2.5-6-3m12 5v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12.3 12.3 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21"/></symbol>
</svg>`

const LOGO = `<svg class="logo" viewBox="0 0 28 28" aria-hidden="true"><path d="M9 14h10"/><circle class="l1" cx="7" cy="14" r="5"/><circle class="l2" cx="21" cy="14" r="5"/></svg>`

/** 복사 단추가 붙은 명령 한 칸. */
const cmd = (t: Dict, id: string, code: string, label: string) =>
  `<div class="cmd"><pre><code id="${id}">${code.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</code></pre><span class="copy"><button type="button" class="copy-button" data-copy="${id}" aria-label="${label} ${t.install.copyOf}">${icon('copy', 'i-copy')}${icon('check', 'i-done')}</button><span class="tip" role="status"></span></span></div>`

/** 세션 창(슬랩). 머리줄(원 아바타, 이름, 폴더, 상태 점) + 사람이 시킨 한 줄 + 지금 상태 한 줄. */
function slab(name: string, who: { av: string; name: string; path: string }, kind: 'me' | 'peer', prompts: [string, string][], states: [string, string][]) {
  return `<div class="obj slab ${kind}" data-obj="${name}"><div class="face">
    <div class="bar"><span class="av">${who.av}</span><b class="nm">${who.name}</b><span class="path">${who.path}</span><i class="dot"></i></div>
    ${prompts.map(([key, html]) => `<p class="prompt" data-pr="${key}"><span class="car">›</span><span>${html}</span></p>`).join('')}
    <div class="status">${states.map(([key, html]) => `<p class="st" data-st="${key}">${html}</p>`).join('')}</div>
  </div></div>`
}
const tag = (kind: string, text: string) => `<span class="tg ${kind}">${text}</span>`
const tx = (html: string) => `<span class="tx">${html}</span>`

function decideCard(t: Dict, big: boolean) {
  const s = t.stage
  return `<div class="obj card decide${big ? ' big' : ''}" data-obj="decide"><div class="face">
    <p class="card-k">${icon('decide')}${s.decideTitle}</p>
    <p class="card-q">${s.decideAsk}</p>
    <div class="opts"><span class="opt" data-opt="1"><b>①</b>${s.opt1}<em>${s.recommend}</em></span><span class="opt" data-opt="2"><b>②</b>${s.opt2}</span></div>
    ${big ? `<p class="card-send"><span class="send">${s.decideSend}</span><span class="stamp">${icon('check')}${s.humanDecided}</span></p>` : `<p class="card-foot">${s.decideFoot}</p>`}
  </div></div>`
}
const docChip = (name: string, text: string) => `<div class="obj doc" data-obj="${name}"><div class="face">${icon('doc')}<span>${text}</span></div></div>`

function heroStage(t: Dict) {
  const s = t.stage
  return `<div class="stage" id="hero-stage" data-stage="hero" aria-hidden="true">
    <div class="stage-view"><div class="world">
      <div class="obj pool" data-obj="floor"></div>
      <div class="obj shade" data-obj="shade-me"></div>
      <div class="obj shade" data-obj="shade-peer"></div>
      <div class="obj wire" data-obj="wire"></div>
      ${docChip('doc-me', s.docChip)}
      ${docChip('doc-peer', s.docChip)}
      ${slab('me', s.me, 'me', [['ask', s.prompt]], [
        ['prompt', `<span class="car">›</span>${tx(s.prompt)}`],
        ['idle', tag('listen', s.idle)],
        ['sent', tag('ask', s.tag.ask) + tx(s.meSent)],
        ['got', tag('answer', s.tag.answer) + tx(s.meGot)],
        ['ask', tag('decide', s.tag.decide) + tx(s.meAsk)],
        ['decided', tag('decide', s.tag.decide) + tx(s.meDecided)],
        ['saved', tag('agree', s.tag.agree) + tx(s.saved)],
      ])}
      ${slab('peer', s.peer, 'peer', [], [
        ['idle', tag('listen', s.idle)],
        ['got', tag('ask', s.tag.ask) + tx(s.peerGot)],
        ['sent', tag('answer', s.tag.answer) + tx(s.peerSent)],
        ['wait', tag('decide', s.tag.decide) + tx(s.peerWait)],
        ['decided', tag('decide', s.tag.decide) + tx(s.peerDecided)],
        ['saved', tag('agree', s.tag.agree) + tx(s.saved)],
      ])}
      ${decideCard(t, false)}
    </div></div>
    <canvas class="stage-light"></canvas>
  </div>`
}

function storyStage(t: Dict) {
  const s = t.stage
  const mini = (name: string, who: { av: string; name: string }) =>
    `<div class="obj slab mini" data-obj="${name}"><div class="face"><div class="bar"><span class="av">${who.av}</span><b class="nm">${who.name}</b><i class="dot"></i></div><div class="status"><p class="st" data-st="idle">${tag('listen', s.idle)}</p><p class="st" data-st="read"><span class="dots"><i></i><i></i><i></i></span>${s.reading}</p><p class="st" data-st="done">${icon('check')}${s.answered}</p></div></div></div>`
  return `<div class="stage" id="story-stage" data-stage="story" aria-hidden="true">
    <div class="stage-view"><div class="world">
      <div class="obj pool" data-obj="floor"></div>
      <div class="obj shade" data-obj="shade-me"></div>
      <div class="obj shade" data-obj="shade-peer"></div>
      <div class="obj wire" data-obj="wire"></div>
      ${mini('m1', s.members[0])}
      ${mini('m2', s.members[1])}
      ${mini('m3', s.members[2])}
      ${docChip('doc-me', s.docChip)}
      ${docChip('doc-peer', s.docChip)}
      ${slab('me', s.me, 'me', [['group', s.groupPrompt], ['draft', s.draft]], [
        ['idle', tag('listen', s.idle)],
        ['g-prompt', `<span class="car">›</span>${tx(s.groupPrompt)}`],
        ['g-sent', tag('ask', s.tag.ask) + tx(s.groupSent)],
        ['g-some', tag('answer', s.tag.answer) + tx(s.groupSome)],
        ['g-all', tag('answer', s.tag.answer) + tx(s.groupAll)],
        ['e-sent', tag('ask', s.tag.ask) + tx(s.e2eSent)],
        ['e-draft', `<span class="car">›</span>${tx(s.draft)}`],
        ['e-blocked', tag('blocked', s.tag.blocked) + tx(s.blocked)],
        ['d-ask', tag('decide', s.tag.decide) + tx(s.meAsk)],
        ['d-decided', tag('decide', s.tag.decide) + tx(s.meDecided)],
        ['d-saved', tag('agree', s.tag.agree) + tx(s.saved)],
      ])}
      ${slab('peer', s.peer, 'peer', [], [
        ['idle', tag('listen', s.idle)],
        ['read', `<span class="dots"><i></i><i></i><i></i></span>${tx(s.reading)}`],
        ['done', `${icon('check')}${tx(s.answered)}`],
        ['e-got', tag('ask', s.tag.ask) + tx(s.e2eGot)],
        ['d-wait', tag('decide', s.tag.decide) + tx(s.peerWait)],
        ['d-decided', tag('decide', s.tag.decide) + tx(s.peerDecided)],
        ['d-saved', tag('agree', s.tag.agree) + tx(s.saved)],
      ])}
      <div class="obj cipher" data-obj="cipher"><div class="face">${icon('lock')}<code data-cipher>9f3a c17e 04bd e2a8 51c0</code><span>${s.cipherNote}</span></div></div>
      ${decideCard(t, true)}
      <div class="obj card agreement" data-obj="agreement"><div class="face">
        <p class="card-k">${icon('doc')}${s.agreeTitle}</p>
        <dl class="doc-rows">${s.agreeRows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
        <p class="card-foot">${s.agreeFoot}</p>
      </div></div>
    </div></div>
    <canvas class="stage-light"></canvas>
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
  const tools = [
    ['claude', 'Claude Code'],
    ['codex', 'Codex'],
  ]

  const installSteps = (tool: 'claude' | 'codex', os: 'mac' | 'win') => {
    const st = t.install.steps
    const id = (name: string) => `c-${tool}-${os}-${name}`
    const steps: string[] = []
    steps.push(`<li><h3>${os === 'mac' ? st.bun : st.bunWin}</h3>${cmd(t, id('bun'), os === 'mac' ? INSTALL.bunMac : INSTALL.bunWin, 'Bun')}<p>${os === 'mac' ? st.bunNoteMac : st.bunNoteWin}</p></li>`)
    steps.push(`<li><h3>${st.plugin}</h3>${cmd(t, id('plugin'), tool === 'claude' ? INSTALL.claude : INSTALL.codex, tool === 'claude' ? 'Claude Code' : 'Codex')}</li>`)
    if (tool === 'claude') {
      steps.push(`<li><h3>${st.alias}</h3>${cmd(t, id('alias'), os === 'mac' ? INSTALL.aliasMac : INSTALL.aliasWin, 'claude-cw')}<p>${os === 'mac' ? st.aliasNoteMac : st.aliasNoteWin}</p></li>`)
      steps.push(`<li><h3>${st.run}</h3>${cmd(t, id('run'), INSTALL.run, 'claude-cw')}<p>${os === 'mac' ? st.runNoteMac : st.runNoteWin}</p></li>`)
    } else {
      steps.push(`<li><h3>${st.run}</h3>${cmd(t, id('run'), INSTALL.runCodex, 'codex')}<p>${os === 'mac' ? st.runCodex : st.runCodexWin}</p></li>`)
    }
    return `<ol class="todo" data-tool="${tool}" data-os="${os}">${steps.join('')}</ol>`
  }

  return `<!doctype html>
<html lang="${t.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark">
<title>${t.meta.title}</title>
<meta name="description" content="${t.meta.description}">
<meta name="theme-color" content="#07080d">
<link rel="canonical" href="${url}">
<link rel="alternate" hreflang="ko" href="${SITE.origin + SITE.path}">
<link rel="alternate" hreflang="en" href="${SITE.origin + SITE.path}en/">
<link rel="alternate" hreflang="x-default" href="${SITE.origin + SITE.path}en/">
<link rel="icon" type="image/png" href="${base}assets/icon.png">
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
// 그리기 전에 정한다: 스크립트가 도는지(js), 움직임을 켤지(on).
// 움직임은 이 브라우저에 기억해 둔 선택이 있으면 그것을, 없으면 운영체제의 「동작 줄이기」를 따른다.
(function () {
  var root = document.documentElement, saved = null
  root.classList.add('js')
  try { saved = localStorage.getItem('cw-motion') } catch (e) {}
  if (saved ? saved === 'on' : !matchMedia('(prefers-reduced-motion: reduce)').matches) root.classList.add('on')
  // 나머지 스크립트를 받지 못하면 숨겨 둔 것을 그대로 보여 준다
  setTimeout(function () { if (!window.cwReady) root.classList.remove('js') }, 4000)
})()
</script>${
    ga
      ? `
<script>
// 방문 통계(Google Analytics 4). 브라우저가 추적 거부(GPC, Do Not Track)를 알리면 불러오지 않는다.
// 광고용 신호는 끈다. 플러그인과는 상관없다. 플러그인은 아무 통계도 보내지 않는다.
(function () {
  var n = navigator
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

<div class="lang-hint" id="lang-hint" lang="${t.other.lang}" hidden>
  <span>${t.other.hint}</span>
  <a href="${t.other.href}" hreflang="${t.other.lang}" data-ev="lang_switch" data-ev-to="${t.other.lang}">${t.other.go}${icon('arrow')}</a>
  <button type="button" data-hint-close aria-label="Close">${icon('x')}</button>
</div>

<header class="site-header">
  <div class="header-inner">
    <a class="brand" href="#top">${LOGO}<span>AI Co-worker<span class="brand-tail"> Without Me</span></span></a>
    <nav class="site-nav" aria-label="${t.nav.label}">
      <button class="icon-button menu-button" type="button" popovertarget="site-menu" aria-label="${t.nav.menu}">${icon('menu')}</button>
      <ul id="site-menu" class="site-menu" popover>
        <li><a href="#why" data-jump>${t.nav.why}</a></li>
        <li><a href="#how" data-jump>${t.nav.how}</a></li>
        <li><a href="#viewer" data-jump>${t.nav.demo}</a></li>
        <li><a href="#features" data-jump>${t.nav.features}</a></li>
        <li><a href="#install" data-jump>${t.nav.install}</a></li>
      </ul>
    </nav>
    <div class="header-tools">
      <a class="lang-switch" href="${t.other.href}" hreflang="${t.other.lang}" lang="${t.other.lang}" title="${t.other.go}" aria-label="${t.other.go}" data-ev="lang_switch" data-ev-to="${t.other.lang}"><b>${t.self.short}</b><span>${t.other.short}</span></a>
      <button class="icon-button" type="button" data-motion aria-pressed="true" data-on="${t.nav.motionOn}" data-off="${t.nav.motionOff}" title="${t.nav.motionOff}" aria-label="${t.nav.motionOff}">${icon('motion')}</button>
      <a class="icon-button" href="${SITE.repo}" aria-label="${t.nav.github}" title="${t.nav.github}" data-ev="github_click" data-ev-at="header">${icon('github')}</a>
      <a class="btn btn-primary btn-sm" href="#install" data-jump data-ev="cta_click" data-ev-at="header">${t.nav.install}</a>
    </div>
  </div>
</header>

<main id="main" tabindex="-1">

<section class="hero" id="hero" aria-labelledby="hero-title">
  <div class="wrap hero-grid">
    <div class="hero-copy">
      <p class="badges rise" style="--i:0"><a class="badge ver" href="${SITE.repo}/releases">v${SITE.version}</a>${t.hero.badges.map(text => `<span class="badge">${text}</span>`).join('')}</p>
      <h1 id="hero-title" class="rise" style="--i:1">${t.hero.title}</h1>
      <p class="lede rise" style="--i:2">${t.hero.lede}</p>
      <div class="cta rise" style="--i:3">
        <a class="btn btn-primary btn-lg" href="#install" data-jump data-ev="cta_click" data-ev-at="hero">${t.hero.install}</a>
        <a class="btn btn-lg" href="#viewer" data-jump data-ev="demo_click" data-ev-at="hero">${t.hero.demo}${icon('arrow')}</a>
      </div>
    </div>
    <div class="hero-visual rise" style="--i:2">
      ${heroStage(t)}
      <div class="beats" role="group" aria-label="${t.hero.beatsLabel}">
        ${t.hero.beats.map((text, index) => `<button type="button" class="beat" data-beat="${index}" aria-pressed="false"><i></i><span><b>${index + 1}</b>${text}</span></button>`).join('')}
      </div>
      <p class="stage-note"><i class="beacon" aria-hidden="true"></i><span data-note data-live="${t.hero.stageNote}" data-paused="${t.hero.stageNote} · ${t.hero.pause}">${t.hero.stageNote}</span></p>
    </div>
    <div class="hero-more">
      <div class="quick rise" style="--i:4" id="quick">
        <div class="quick-top">
          <span class="quick-label">${t.hero.quickLabel}</span>
          <div class="seg seg-sm" role="group" aria-label="${t.install.toolLabel}">${tools.map(([key, name], index) => `<button type="button" data-tool-pick="${key}" aria-pressed="${index === 0}">${name}</button>`).join('')}</div>
        </div>
        <div data-tool="claude">${cmd(t, 'q-claude', INSTALL.claude, 'Claude Code')}</div>
        <div data-tool="codex">${cmd(t, 'q-codex', INSTALL.codex, 'Codex')}</div>
        <p class="quick-note">${t.hero.quickNote}</p>
      </div>
      <ul class="facts rise" style="--i:5">${t.hero.facts.map(text => `<li>${icon('check')}${text}</li>`).join('')}</ul>
    </div>
  </div>
</section>

<section class="section why" id="why" tabindex="-1" aria-labelledby="why-title">
  <div class="wrap">
    <header class="sec-head reveal">
      <p class="kicker">${t.why.kicker}</p>
      <h2 id="why-title">${t.why.title}</h2>
    </header>
    <div class="ways">
      <article class="way card reveal" id="way-now">
        <p class="tag">${t.why.nowTag}</p>
        <ol class="hops">${t.why.hops.map(([key, text]) => `<li><kbd>${key}</kbd>${text}</li>`).join('')}</ol>
        <p class="count"><b>${t.why.nowCount}</b>${t.why.nowCountNote}</p>
        <p class="tell">${t.why.nowTell}</p>
      </article>
      <article class="way after card reveal" style="--i:1">
        <p class="tag good">${t.why.afterTag}</p>
        <div class="direct" id="direct">
          <span class="node me"><span class="av" aria-hidden="true">${t.stage.me.av}</span>${t.why.myAi}</span>
          <span class="wire" aria-hidden="true"><i class="spark"></i></span>
          <span class="node peer"><span class="av" aria-hidden="true">${t.stage.peer.av}</span>${t.why.peerAi}</span>
        </div>
        <ul class="roles" aria-label="${t.why.rolesLabel}">
          <li>${icon('eye')}${t.why.roles[0]}</li>
          <li>${icon('decide')}${t.why.roles[1]}</li>
          <li>${icon('doc')}${t.why.roles[2]}</li>
        </ul>
        <p class="count"><b>${t.why.afterCount}</b>${t.why.afterCountNote}</p>
        <p class="tell">${t.why.afterTell}</p>
      </article>
    </div>
    <article class="versus card reveal" aria-labelledby="versus-title">
      <header class="versus-head">
        <h3 id="versus-title">${t.why.versusTitle}</h3>
        <p>${t.why.versusLede}</p>
      </header>
      <div class="versus-table">
        <table>
          <caption class="sr">${t.why.versusCaption}</caption>
          <thead><tr><td></td><th scope="col"><span class="tag">${t.why.versusA}</span></th><th scope="col"><span class="tag good">${t.why.versusB}</span></th></tr></thead>
          <tbody>${t.why.versusRows.map(([head, a, b]) => `<tr><th scope="row">${head}</th><td data-label="${t.why.versusA}">${a}</td><td data-label="${t.why.versusB}">${b}</td></tr>`).join('')}</tbody>
        </table>
      </div>
      <p class="versus-foot">${t.why.versusFoot}</p>
      <p class="versus-src">${t.why.versusSrc}</p>
    </article>
  </div>
</section>

<section class="section how" id="how" tabindex="-1" aria-labelledby="how-title">
  <div class="wrap">
    <header class="sec-head reveal">
      <p class="kicker">${t.how.kicker}</p>
      <h2 id="how-title">${t.how.title}</h2>
      <p class="sec-sub">${t.how.sub}</p>
    </header>
    <div class="story" id="story">
      <div class="story-side">
        <div class="story-stage">${storyStage(t)}</div>
        <div class="story-tabs" role="tablist" aria-label="${t.how.tabsLabel}">
          ${t.how.steps.map((step, index) => `<button type="button" role="tab" id="how-tab-${index}" aria-controls="how-step-${index}" aria-selected="${index === 0}" data-step-tab="${index}"><b>${index + 1}</b>${step.tab}</button>`).join('')}
        </div>
      </div>
      <div class="story-steps">
        ${t.how.steps
          .map(
            (step, index) => `<article class="step" id="how-step-${index}" data-step="${index}" role="tabpanel" aria-labelledby="how-tab-${index}">
          <p class="step-no">0${index + 1}</p>
          <h3>${step.title}</h3>
          <p class="step-text">${step.body}</p>
          <ul class="step-points">${step.points.map(point => `<li>${point}</li>`).join('')}</ul>
        </article>`,
          )
          .join('')}
      </div>
    </div>
    <p class="story-skip"><a href="#viewer" data-jump>${t.how.skip}${icon('down')}</a></p>
  </div>
</section>

<section class="section viewer" id="viewer" tabindex="-1" aria-labelledby="viewer-title">
  <div class="wrap">
    <header class="sec-head reveal">
      <p class="kicker">${t.viewer.kicker}</p>
      <h2 id="viewer-title">${t.viewer.title}</h2>
      <p class="sec-sub">${t.viewer.sub}${t.viewer.koOnly ? ' ' + t.viewer.koOnly : ''}</p>
    </header>
    <div class="shot-wrap reveal">
      <div class="shot card" id="shot">
        <div class="shot-bar"><span class="lights" aria-hidden="true"><i></i><i></i><i></i></span><span class="shot-url" aria-hidden="true">${t.viewer.url}</span><button type="button" class="chip shot-leave" data-shot-leave hidden>${t.viewer.leave}<kbd>${t.viewer.leaveKey}</kbd></button></div>
        <div class="shot-view" id="shotView" data-src="${base}demo/embed.html" data-title="${t.viewer.frameTitle}">
          <div class="shot-still">${LOGO}<p>${t.viewer.loading}</p></div>
          <div class="shot-cover">
            <button type="button" class="btn btn-primary btn-lg shot-try" data-shot-try data-ev="demo_try">${icon('hand')}${t.viewer.touch}</button>
            <a class="btn btn-primary btn-lg shot-open" href="${base}demo/" data-ev="demo_open" data-ev-at="cover">${t.viewer.open}${icon('arrow')}</a>
            <p>${t.viewer.touchSub}</p>
          </div>
        </div>
        <div class="shot-foot">
          <span class="live"><i class="beacon" aria-hidden="true"></i>${t.viewer.note}</span>
          <a class="btn btn-sm" href="${base}demo/" target="_blank" rel="noopener" data-ev="demo_open" data-ev-at="foot">${t.viewer.openNew}${icon('out')}</a>
        </div>
      </div>
    </div>
    <ul class="points">${t.viewer.points.map(([head, text]) => `<li class="reveal"><b>${head}</b>${text}</li>`).join('')}</ul>
  </div>
</section>

<section class="section use" id="use" tabindex="-1" aria-labelledby="use-title">
  <div class="wrap">
    <header class="sec-head reveal">
      <p class="kicker">${t.use.kicker}</p>
      <h2 id="use-title">${t.use.title}</h2>
    </header>
    <ol class="steps">
      <li class="ustep card reveal">
        <div class="art" aria-hidden="true"><p class="say"><span class="car">›</span>${t.use.say}</p><p class="codechip">cw1.eyJ2IjoxLCJuYW1l…Q3x9mK2a</p><p class="hint">${t.use.keyHint}</p></div>
        <p class="step-no">01</p><h3>${t.use.steps[0].title}</h3><p class="step-text">${t.use.steps[0].text}</p>
      </li>
      <li class="ustep card reveal">
        <div class="art" aria-hidden="true"><p class="b r">${t.use.chatSend}<br><span class="codechip">cw1.eyJ2…mK2a</span></p><p class="b l">${t.use.chatOk}</p></div>
        <p class="step-no">02</p><h3>${t.use.steps[1].title}</h3><p class="step-text">${t.use.steps[1].text}</p>
      </li>
      <li class="ustep card reveal">
        <div class="art" aria-hidden="true"><p class="b r q"><b>${t.use.askTagQ}</b>${t.use.askQ}</p><p class="b l a"><b>${t.use.askTagA}</b>${t.use.askA}</p></div>
        <p class="step-no">03</p><h3>${t.use.steps[2].title}</h3><p class="step-text">${t.use.steps[2].text}</p>
      </li>
      <li class="ustep card reveal">
        <div class="art" aria-hidden="true"><div class="opts"><span class="opt pick"><b>①</b>${t.stage.opt1}<em>${t.stage.recommend}</em></span><span class="opt"><b>②</b>${t.stage.opt2}</span></div><p class="paper">${icon('doc')}${t.stage.docChip}</p></div>
        <p class="step-no">04</p><h3>${t.use.steps[3].title}</h3><p class="step-text">${t.use.steps[3].text}</p>
      </li>
    </ol>
    <div class="keys card reveal" id="keys">
      <div class="keys-top">
        <h3>${icon('key')}${t.use.keysLabel}</h3>
        <div class="seg" role="tablist" aria-label="${t.use.keysLabel}">${t.use.keys.map((key, index) => `<button type="button" role="tab" id="key-tab-${index}" aria-controls="key-panel-${index}" aria-selected="${index === 0}" data-key-tab="${index}">${key.name}</button>`).join('')}</div>
      </div>
      <div class="keys-body">
        ${t.use.keys
          .map(
            (key, index) => `<div class="key-panel" id="key-panel-${index}" role="tabpanel" aria-labelledby="key-tab-${index}" data-key-panel="${index}">
          <p class="key-name"><b>${key.name}</b>${key.badge ? `<span class="tag good">${key.badge}</span>` : ''}</p>
          <p class="key-text">${key.text}</p>
        </div>`,
          )
          .join('')}
        <div class="key-art" aria-hidden="true" data-key-art="0">
          <p class="codechip big">cw1.eyJ2IjoxLCJuYW1lIjoi…Q3x9mK2a</p>
          <p class="times">${t.use.times.map((time, index) => `<span${index === 1 ? ' class="on"' : ''}>${time}</span>`).join('')}</p>
          <div class="key-map"><span class="kn me">${t.stage.me.av}</span><span class="kw"></span><span class="kn peer">${t.stage.peer.av}</span><span class="kw g"></span><span class="kn g">${t.stage.members[0].av}</span><span class="kn g g2">${t.stage.members[1].av}</span></div>
        </div>
      </div>
    </div>
  </div>
</section>

<section class="section features" id="features" tabindex="-1" aria-labelledby="features-title">
  <div class="wrap">
    <header class="sec-head reveal">
      <p class="kicker">${t.features.kicker}</p>
      <h2 id="features-title">${t.features.title}</h2>
    </header>
    <div class="bento" id="bento">
      <article class="tile tile-band card reveal">
        <div class="term" aria-hidden="true" id="band-art">
          <div class="term-bar"><span class="lights"><i></i><i></i><i></i></span><span>claude-cw — ~/api-server</span></div>
          <div class="term-body">
            <div class="band">
              <p class="band-1"><b>coworker</b><i class="okdot"></i>${t.features.band.line1} <span class="dim">${t.features.band.line1b}</span><span class="band-link">${t.features.band.view}</span></p>
              <p class="band-2 dim">${t.features.band.line2}</p>
              <div class="band-new"><p class="band-3">↳ ${t.features.band.line3}</p><p class="band-4">${t.features.band.line3b}</p></div>
            </div>
            <p class="term-prompt"><span class="car">›</span><span class="dim">${t.features.band.prompt}</span><i class="caret"></i></p>
          </div>
        </div>
        <h3>${t.features.band.title}</h3>
        <p>${t.features.band.text}</p>
      </article>
      ${t.features.items.map((item, index) => `<article class="tile card reveal${index === 6 ? ' tile-wide' : ''}"><span class="ico">${icon(item.icon)}</span><h3>${item.title}</h3><p>${item.text}</p></article>`).join('')}
    </div>
  </div>
</section>

<section class="section install" id="install" tabindex="-1" aria-labelledby="install-title">
  <div class="wrap">
    <header class="sec-head reveal">
      <p class="kicker">${t.install.kicker}</p>
      <h2 id="install-title">${t.install.title}</h2>
      <p class="sec-sub">${t.install.sub}</p>
    </header>
    <dl class="specs card reveal" aria-label="${t.install.envLabel}">
      ${t.install.env
        .map(
          group => `<div><dt>${group.title}</dt><dd><ul>${group.items
            .map(([state, name, note]) => `<li${state === 'no' ? ' class="no"' : ''}>${icon(state === 'no' ? 'x' : 'check')}<span><span class="sr">${state === 'no' ? t.install.noWord : t.install.okWord}: </span>${name}${note ? `<small>${note}</small>` : ''}</span></li>`)
            .join('')}</ul></dd></div>`,
        )
        .join('')}
    </dl>
    <div class="setup card reveal" id="setup" data-tool="claude" data-os="mac">
      <div class="setup-top">
        <div class="seg" role="group" aria-label="${t.install.toolLabel}">${tools.map(([key, name], index) => `<button type="button" data-tool-pick="${key}" aria-pressed="${index === 0}">${name}</button>`).join('')}</div>
        <div class="seg" role="group" aria-label="${t.install.osLabel}"><button type="button" data-os-pick="mac" aria-pressed="true">Mac</button><button type="button" data-os-pick="win" aria-pressed="false">Windows</button></div>
      </div>
      ${installSteps('claude', 'mac')}
      ${installSteps('claude', 'win')}
      ${installSteps('codex', 'mac')}
      ${installSteps('codex', 'win')}
      <p class="training">${t.install.training}</p>
      <p class="more">${t.install.more}</p>
    </div>
  </div>
</section>

<section class="section faq" id="faq" tabindex="-1" aria-labelledby="faq-title">
  <div class="wrap">
    <header class="sec-head reveal">
      <p class="kicker">${t.faq.kicker}</p>
      <h2 id="faq-title">${t.faq.title}</h2>
    </header>
    <div class="faq-list reveal">
      ${faqItems.map(([question, answer]) => `<details><summary>${question}</summary><div class="faq-a"><p>${answer}</p></div></details>`).join('\n      ')}
    </div>
  </div>
</section>

<section class="finale" aria-labelledby="finale-title">
  <div class="wrap">
    <div class="finale-card reveal">
      ${LOGO}
      <h2 id="finale-title">${t.finale.title}</h2>
      <p>${t.finale.text}</p>
      <div class="cta">
        <a class="btn btn-primary btn-lg" href="#install" data-jump data-ev="cta_click" data-ev-at="finale">${t.finale.install}</a>
        <a class="btn btn-lg" href="${SITE.repo}" data-ev="github_click" data-ev-at="finale">${icon('github')}${t.finale.github}</a>
      </div>
    </div>
  </div>
</section>

</main>

<footer class="site-footer">
  <div class="wrap foot-inner">
    <a class="brand" href="#top">${LOGO}<span>AI Co-worker Without Me</span></a>
    <ul class="foot-links">
      ${t.footer.links.map(([text, href]) => `<li><a href="${href}">${text}</a></li>`).join('')}
      <li><a href="${t.other.href}" hreflang="${t.other.lang}" lang="${t.other.lang}" data-ev="lang_switch" data-ev-to="${t.other.lang}">${t.other.label}</a></li>
    </ul>
    <p class="fine">${t.footer.fine}${ga ? ' ' + t.footer.stats : ''} © <a href="${SITE.company}">Brilliant Tiger</a></p>
  </div>
</footer>

<script type="module" src="${base}${assets.js}"></script>
</body>
</html>
`
}
