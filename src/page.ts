// 사람이 브라우저로 보는 대화 화면. viewer.ts 가 이 글을 그대로 내려 준다.
// 화면은 차분하고 읽기 쉽게 짜고, 움직임은 과하지도 모자라지도 않게 넣는다(2026-11-17, 사람이 정함:
// 「모던하고 심플하되 가독성 높은 상태에서 모션이 과하지 않고 이질감없이 자연스럽게」, 「과하지 않은 적절한 모션」).
// 왼쪽에 대화 목록을, 오른쪽에 고른 대화 하나를 둔다(2026-11-17, 사람이 정함: 「대화의 묶음 리스트를 … 클릭하면 볼 수 있게」, 「오른쪽이 아니라 왼쪽이다」).
// 넓은 화면에서는 머리와 틀이 그대로 있고 대화 목록과 채팅 내용이 따로 구른다. 채팅은 맨 아래가 가장 새 글이고, 새 글이 오면 맨 아래에 붙는다.
// 넣는 움직임: 글이 오가면 연결선을 따라 점이 건너간다. 고른 대화와 새 글이 부드럽게 들어온다. 차례가 바뀌면 목록의 줄이 미끄러져 간다.
// 상태가 바뀌면 이름표가 넘어가고 체크가 그려진다. 기다리는 곳에서는 점이 조용히 뛴다.
// 넣지 않는 것: 얼굴 캐릭터, 배경에 떠다니는 것, 색종이, 번쩍이며 도는 테두리, 글자가 써 내려가는 것, 카드가 기우는 것.
//
// 지키는 것:
// - 상대가 보낸 글과 이름은 textContent 로만 넣는다. HTML 로 해석하지 않는다.
// - 밖에서 아무것도 받아 오지 않는다. 글꼴·그림·스크립트 모두 이 글 안에 있다(CSP: default-src 'none').
// - 움직임은 <html class="on"> 일 때만 건다. 「동작 줄이기」를 켠 PC에서는 처음부터 꺼져 있고,
//   화면의 「모션 끄기」 단추로 언제든 멈춘다. 멈춰도 내용은 모두 그대로 보인다. 빛깔이나 투명도만 바뀌는 것은 그대로 둔다.
// - 움직임은 자리 옮김, 크기, 투명도, 그리고 선이 그어지거나 흐르는 것으로만 만든다. 1초에 세 번 넘게 깜빡이는 것은 없다.
// - 이 글은 템플릿 글 안에 있다. 그래서 화면 스크립트에는 백틱, 달러-중괄호, 역슬래시를 쓰지 않는다.
//   달러-중괄호는 아래 QUIET_AFTER_MS 를 넣는 한 곳에만 있다.
//   (String.raw 로 감싸면 안 된다. Bun 이 한글을 \\uXXXX 로 바꿔 묶어서, 화면에 그 글자가 그대로 찍힌다.)

// 답 없이 이만큼 지난 질문은 화면과 채팅창 위 띠가 조용히 둔다. 답이 필요 없는 알림도 질문으로 오기 때문이다.
export const QUIET_AFTER_MS = 5 * 60_000

export const PAGE = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>Coworker 대화</title>
<style>
:root {
  color-scheme: light dark;
  --bg: #f4f4f7; --card: #ffffff; --soft: #f0f0f4; --line: #e1e1e8; --text: #17171c; --muted: #5f606b;
  --in: #edf0fd; --in-b: #3350c9; --out: #e7f5ec; --out-b: #1b7340; --note: #fbf1d8; --note-b: #8a5a0c; --agree: #f1ebfe; --agree-b: #6a3fc0; --hand: #e3f4f4; --hand-b: #0f6e70;
  --accent: #4353d6; --accent2: #7a4fd8; --warn: #b3261e; --ok: #1b8a4b;
  --t1: #3350c9; --t2: #1b7340; --t3: #8a5a0c; --t4: #6a3fc0; --t5: #0e7490; --t6: #b4325f;
  --shadow: 0 1px 2px rgba(16, 20, 40, .05), 0 6px 20px rgba(16, 20, 40, .06);
  --pop: 0 4px 12px rgba(16, 20, 40, .08), 0 18px 44px rgba(16, 20, 40, .16);
  --glow: 9%;
  --ease: cubic-bezier(.22, 1, .36, 1);
  --font: -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Malgun Gothic", "Segoe UI", sans-serif;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0c0d11; --card: #15161c; --soft: #1d1f27; --line: #282a33; --text: #ededf1; --muted: #9c9eaa;
    --in: #161f38; --in-b: #8eaaff; --out: #122a1e; --out-b: #6fd49b; --note: #2a2311; --note-b: #e8b85a; --agree: #221b3a; --agree-b: #b9a2ff; --hand: #0f2a2b; --hand-b: #5fd0d2;
    --accent: #8b9dff; --accent2: #b08cff; --warn: #ff8f85; --ok: #5fd08f;
    --t1: #8eaaff; --t2: #6fd49b; --t3: #e8b85a; --t4: #b9a2ff; --t5: #5cc8de; --t6: #ff8fb1;
    --shadow: 0 1px 2px rgba(0, 0, 0, .35), 0 8px 24px rgba(0, 0, 0, .22);
    --pop: 0 4px 14px rgba(0, 0, 0, .4), 0 20px 50px rgba(0, 0, 0, .5);
    --glow: 14%;
  }
}
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; color: var(--text); font: 15px/1.55 var(--font); background: radial-gradient(1000px 440px at 50% -180px, color-mix(in srgb, var(--accent) var(--glow), transparent), transparent 72%) fixed no-repeat, var(--bg); }
button { font: inherit; color: inherit; }
:where(button, summary, [tabindex]):focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
/* 화면에는 안 보이고 읽어 주는 프로그램에만 잡히는 글 */
.plain { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }

/* 맨 위: 이름, 실시간 표시, 단추. 화면을 내리면 아래 금이 나타난다. */
.top { position: sticky; top: 0; z-index: 10; display: flex; align-items: center; gap: 8px 12px; flex-wrap: wrap; padding: 12px max(16px, calc((100vw - 1680px) / 2 + 16px)); background: color-mix(in srgb, var(--bg) 80%, transparent); -webkit-backdrop-filter: blur(14px) saturate(1.3); backdrop-filter: blur(14px) saturate(1.3); border-bottom: 1px solid var(--line); }
@supports (animation-timeline: scroll()) {
  .top { border-bottom-color: transparent; animation: edge linear both; animation-timeline: scroll(root); animation-range: 0px 72px; }
  @keyframes edge { to { border-bottom-color: var(--line); } }
}
.brand { display: flex; align-items: center; gap: 10px; margin-right: auto; }
.logo { width: 26px; height: 26px; flex: none; }
.logo path { stroke: var(--muted); stroke-width: 2; stroke-linecap: round; opacity: .55; }
.logo .l1 { fill: var(--accent); } .logo .l2 { fill: var(--accent2); }
h1 { font-size: 18px; font-weight: 700; margin: 0; letter-spacing: -.015em; white-space: nowrap; }
h1 span { background: linear-gradient(90deg, var(--accent), var(--accent2)); -webkit-background-clip: text; background-clip: text; color: transparent; }
.chips { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.chip { display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; line-height: 1; padding: 8px 12px; border-radius: 9px; border: 1px solid var(--line); background: var(--card); white-space: nowrap; }
button.chip { cursor: pointer; transition: background-color .15s, border-color .15s, color .15s, scale .2s var(--ease); }
button.chip:hover { background: var(--soft); border-color: color-mix(in srgb, var(--muted) 45%, var(--line)); }
.on button.chip:active { scale: .96; }
button.chip:disabled { opacity: .5; cursor: not-allowed; }
.chip b { font-weight: 600; color: var(--muted); font-variant-numeric: tabular-nums; }
.chip.sel { border-color: color-mix(in srgb, var(--accent) 55%, var(--line)); background: color-mix(in srgb, var(--accent) 12%, var(--card)); color: var(--accent); font-weight: 600; }
.chip.sel b { color: inherit; opacity: .8; }
.chip.main { background: linear-gradient(135deg, var(--accent), var(--accent2)); border-color: transparent; color: var(--card); font-weight: 600; }
button.chip.main:hover { background: linear-gradient(135deg, var(--accent), var(--accent2)); filter: brightness(1.08); }
/* 살아 있음을 알리는 점. 둘레로 고리가 천천히 퍼진다. */
.live { display: inline-flex; align-items: center; gap: 8px; font-size: 12.5px; color: var(--muted); padding: 0 8px 0 2px; white-space: nowrap; }
.beacon { position: relative; width: 7px; height: 7px; border-radius: 50%; background: var(--ok); flex: none; }
.beacon::after, .sdot::after { content: ''; position: absolute; inset: 0; border-radius: 50%; background: inherit; opacity: 0; }
.on .beacon::after, .on .act .sdot::after { animation: ping 2.4s var(--ease) infinite; }
@keyframes ping { 0% { opacity: .5; scale: 1; } 70%, 100% { opacity: 0; scale: 2.9; } }
.live.off { color: var(--warn); font-weight: 600; }
.live.off .beacon { background: var(--warn); }
.on .live.off .beacon::after { animation: none; }

main { max-width: 1680px; margin: 0 auto; padding: 18px 16px 90px; transition: opacity .3s; }
.offline main { opacity: .55; }
.on.boot .panel, .on.boot .info { animation: enter .6s var(--ease) both; }
.on.boot .info { animation-delay: .08s; }
@keyframes enter { from { opacity: 0; translate: 0 10px; } }

/* 연결 그림: 왼쪽이 이 세션, 오른쪽이 연결된 세션. 선이 둘을 잇고, 글이 오가면 선을 따라 점이 건너간다. */
.panel { background: var(--card); border: 1px solid var(--line); border-radius: 16px; box-shadow: var(--shadow); margin-bottom: 10px; overflow: hidden; container: panel / inline-size; }
.net { position: relative; display: grid; grid-template-columns: minmax(0, max-content) minmax(56px, 1fr) minmax(0, 1.6fr); align-items: center; padding: 20px 20px 18px; background: linear-gradient(180deg, color-mix(in srgb, var(--accent) 5%, transparent), transparent 70%); }
#wires { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; overflow: visible; }
.wire { fill: none; stroke: color-mix(in srgb, var(--muted) 28%, var(--line)); stroke-width: 1.5; transition: stroke .3s; }
/* 기다리는 일이 있는 선은 점선이 되어, 답할 쪽으로 천천히 흐른다 */
.wire.fwd, .wire.back { stroke: color-mix(in srgb, var(--accent) 55%, var(--line)); stroke-dasharray: 3 7; }
.on .wire.fwd { animation: flow 1.8s linear infinite; }
.on .wire.back { animation: flow 1.8s linear infinite reverse; }
@keyframes flow { to { stroke-dashoffset: -10; } }
.wire.ghost { stroke-dasharray: 2 6; }
.wire.sel { stroke: color-mix(in srgb, var(--accent) 80%, var(--line)); }
.wire.down, .on .wire.down { stroke: var(--warn); stroke-dasharray: 4 6; animation: none; }
/* AI 꺼짐: PC는 닿지만 읽고 답할 AI가 없다. 끊김(주황 점선)과 다르게 흐린 짧은 점선이다. */
.wire.off, .on .wire.off { stroke: var(--muted); stroke-dasharray: 2 5; animation: none; }
.spark { fill: var(--c, var(--accent)); filter: drop-shadow(0 0 5px var(--c, var(--accent))); }
.peers { grid-column: 3; display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.peers:empty { display: none; }
.nopeer { grid-column: 2 / 4; margin: 0; padding-left: 24px; font-size: 13px; color: var(--muted); text-wrap: pretty; }
.nopeer[hidden] { display: none; }
#keycode[hidden], #keycopy[hidden], #keyagain[hidden], #keyremake[hidden] { display: none; }
.sess { position: relative; display: flex; align-items: center; gap: 11px; min-width: 0; padding: 7px 10px; border-radius: 12px; border: 1px solid transparent; background: none; text-align: left; }
.sess.me { grid-column: 1; padding: 0; gap: 13px; max-width: 280px; }
button.sess { width: 100%; cursor: pointer; }
.on .sess { transition: opacity .4s ease-out, background-color .15s, border-color .2s; }
button.sess:hover { background: var(--soft); }
.sess[aria-pressed=true] { border-color: color-mix(in srgb, var(--accent) 50%, var(--line)); background: color-mix(in srgb, var(--accent) 9%, transparent); }
.avatar { position: relative; display: grid; place-items: center; width: 36px; height: 36px; border-radius: 50%; flex: none; font-size: 14px; font-weight: 650; color: var(--tone, var(--muted)); background: color-mix(in srgb, var(--tone, var(--muted)) 14%, var(--card)); box-shadow: inset 0 0 0 1.5px color-mix(in srgb, var(--tone, var(--muted)) 36%, transparent); }
.sess.me .avatar { width: 46px; height: 46px; font-size: 17px; color: var(--card); background: linear-gradient(135deg, var(--accent), var(--accent2)); box-shadow: 0 0 0 4px color-mix(in srgb, var(--accent) 16%, transparent); }
.sess.ghost .avatar { box-shadow: none; outline: 1.5px dashed color-mix(in srgb, var(--tone, var(--muted)) 55%, transparent); outline-offset: -1.5px; }
.sess.down .avatar, .sess.closed .avatar { filter: grayscale(1); opacity: .7; }
.ring { position: absolute; inset: 0; border-radius: 50%; box-shadow: 0 0 0 2px var(--c, var(--accent)); opacity: 0; pointer-events: none; }
.st { position: absolute; right: -1px; bottom: -1px; width: 10px; height: 10px; border-radius: 50%; background: var(--ok); box-shadow: 0 0 0 2px var(--card); }
.sess.down .st { background: var(--warn); }
.sess.off .avatar { filter: grayscale(.8); opacity: .75; }
.sess.off .st { background: var(--muted); }
.sess.ghost .st, .sess.closed .st { background: var(--muted); }
.sinfo { display: flex; flex-direction: column; flex: 1 1 auto; min-width: 0; }
.sname { font-size: 13.5px; font-weight: 600; line-height: 1.4; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sess.me .sname { font-size: 15px; font-weight: 650; }
.ssub { font-size: 12px; line-height: 1.45; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ssub:empty { display: none; }
/* 답할 차례인 쪽에는 점 세 개가, 사람에게 확인 중인 쪽에는 이름표가 붙는다. */
.stag { display: none; flex: none; align-items: center; gap: 6px; font-size: 11.5px; font-weight: 600; line-height: 1; padding: 5px 9px; border-radius: 99px; white-space: nowrap; }
.sinfo .stag { align-self: flex-start; margin-top: 5px; }
.sess.think .stag { display: inline-flex; color: var(--in-b); background: color-mix(in srgb, var(--in-b) 12%, transparent); }
.sess.human .stag { display: inline-flex; color: var(--note-b); background: color-mix(in srgb, var(--note-b) 14%, transparent); }
.sess.human .stag .dots { display: none; }
@container panel (max-width: 619px) {
  .net { grid-template-columns: minmax(0, 1fr); row-gap: 12px; padding: 16px; }
  .sess.me, .peers, .nopeer { grid-column: 1; }
  .sess.me { max-width: none; }
  .peers { padding-left: 34px; }
  .nopeer { padding-left: 2px; }
}
.dots { display: inline-flex; gap: 3px; align-items: center; }
.dots i { width: 5px; height: 5px; border-radius: 50%; background: currentColor; opacity: .4; }
.on .dots i { animation: wave 1.3s ease-in-out infinite; }
.on .dots i:nth-child(2) { animation-delay: .16s; }
.on .dots i:nth-child(3) { animation-delay: .32s; }
@keyframes wave { 0%, 60%, 100% { translate: 0 0; opacity: .35; } 30% { translate: 0 -3px; opacity: 1; } }
/* 닿지 않는 세션 */
.downs { display: flex; flex-direction: column; gap: 6px; padding: 0 14px 12px; }
.downs:empty { display: none; }
.downrow { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; font-size: 12.5px; color: var(--warn); padding: 7px 10px; border-radius: 10px; background: color-mix(in srgb, var(--warn) 9%, transparent); }
.downrow > span { flex: 1 1 220px; }
.downrow.off { color: var(--muted); background: var(--soft); }
/* 개인용으로 이어진 세션. 그룹에 넣을 수 있다. */
.privrow { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; font-size: 12.5px; color: var(--muted); padding: 7px 10px; border-radius: 10px; background: var(--soft); }
.privrow > span { flex: 1 1 220px; }
/* 연결 띠: 평소에는 연결 그림을 한 줄로 접는다(2026-12-04, 사람이 정함: 「위에 연결 세션을 좀 작게 해주던가」).
   세션은 작은 알약이 되고, 숫자는 대화 · 답 기다림 · 사람 결정 대기만 남는다. 「자세히」를 누르면 연결 그림 전체가 펼쳐진다. */
.panel { position: relative; }
.pextra { display: none; }
.sflag { display: none; }
.pmore { display: block; width: 100%; padding: 6px 0 7px; border: 0; border-top: 1px solid var(--line); background: none; color: var(--muted); font: inherit; font-size: 12px; cursor: pointer; transition: background-color .15s, color .15s; }
.pmore:hover { background: var(--soft); color: var(--text); }
.panel.slim { display: flex; align-items: center; gap: 8px 10px; padding: 5px 6px 5px 10px; margin-bottom: 12px; }
.panel.slim .net { flex: 1 1 auto; min-width: 0; display: flex; align-items: center; gap: 8px; padding: 2px 0; background: none; max-height: none; overflow-x: auto; overflow-y: hidden; scrollbar-width: none; }
.panel.slim #wires, .panel.slim .downs { display: none; }
.panel.slim .sess.me { flex: none; gap: 9px; max-width: 280px; padding: 0 12px 0 0; border-right: 1px solid var(--line); border-radius: 0; }
.panel.slim .sess.me .avatar { width: 30px; height: 30px; font-size: 13px; box-shadow: none; }
.panel.slim .sess.me .sname { font-size: 13.5px; }
.panel.slim .sess.me .ssub { font-size: 11.5px; }
.panel.slim .sess.me .ssub + .ssub, .panel.slim .sess.me .stag { display: none; }
.panel.slim .peers { flex: none; flex-direction: row; gap: 6px; padding: 0; }
.panel.slim .sess:not(.me) { flex: none; width: auto; gap: 7px; padding: 3px 10px 3px 3px; border: 1px solid var(--line); border-radius: 99px; }
.panel.slim .sess:not(.me) .avatar { width: 24px; height: 24px; font-size: 11px; }
.panel.slim .sess:not(.me) .st { width: 8px; height: 8px; }
.panel.slim .sess:not(.me) .ssub { display: none; }
.panel.slim .sess:not(.me) .sname { font-size: 12.5px; max-width: 240px; }
.panel.slim .sess:not(.me) .stag { padding: 3px 7px; font-size: 11px; }
.panel.slim .sess.think .stag > span:last-child { display: none; }
.panel.slim .sflag:not(:empty) { display: inline; flex: none; font-size: 11px; font-weight: 600; color: var(--muted); }
.panel.slim .sess.down .sflag { color: var(--warn); }
.panel.slim .nopeer { padding: 0; font-size: 12.5px; white-space: nowrap; }
.panel.slim .stats { display: flex; flex: none; gap: 2px; border: 0; overflow: visible; }
.panel.slim .stat { flex-direction: row; align-items: baseline; gap: 5px; padding: 4px 8px; margin: 0; border: 0; border-radius: 8px; font-size: 12px; white-space: nowrap; }
.panel.slim .stat .num { font-size: 14px; }
.panel.slim .stat.hot { background: color-mix(in srgb, var(--note-b) 12%, transparent); }
.panel.slim .stat[data-key=links], .panel.slim .stat[data-key=msgs] { display: none; }
.panel.slim .pextra { display: flex; flex: none; gap: 6px; }
.panel.slim .pextra:empty { display: none; }
.palert { font: inherit; font-size: 12px; font-weight: 600; line-height: 1; padding: 6px 10px; border-radius: 99px; border: 1px solid var(--line); background: var(--soft); color: var(--muted); cursor: pointer; white-space: nowrap; }
.palert.warn { color: var(--warn); border-color: color-mix(in srgb, var(--warn) 40%, var(--line)); background: color-mix(in srgb, var(--warn) 9%, transparent); }
.panel.slim .pmore { flex: none; width: auto; padding: 6px 11px; border: 1px solid var(--line); border-radius: 9px; }
@container panel (max-width: 719px) {
  .panel.slim .stat:not(.hot) { display: none; }
}
/* 숫자 띠. 칸 너비가 같아서 줄이 맞는다. */
.stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(108px, 1fr)); border-top: 1px solid var(--line); overflow: hidden; }
.stat { display: flex; flex-direction: column; gap: 1px; min-width: 0; padding: 11px 20px 12px; margin: -1px 0 0 -1px; border-left: 1px solid var(--line); border-top: 1px solid var(--line); font-size: 12px; line-height: 1.4; color: var(--muted); }
.num { display: block; font-weight: 650; font-size: 20px; line-height: 1.25; color: var(--text); font-variant-numeric: tabular-nums; }
.stat.hot, .stat.hot .num { color: var(--note-b); }
/* 포트와 중계 서버는 연결 띠에, 마지막 변경 시각은 「실시간」 표시의 풀이에 있다. 이 줄은 세션에 닿지 않을 때만 보인다. */
.info { display: none; flex-wrap: wrap; gap: 2px 14px; justify-content: space-between; margin: 0 4px 18px; color: var(--muted); font-size: 12.5px; }
.me, .refresh { margin: 0; }
.offline .info { display: flex; }
.offline .refresh { color: var(--warn); font-weight: 600; }

/* 세션이나 분류를 골라 그 대화만 본다. 왼쪽 열 「+ 새 대화」 밑의 두 단추를 누르면 그 자리에서 목록이 펼쳐진다
   (2026-12-04, 사람이 정함: 「필터를 왼쪽이나 오른쪽으로 빼주고」). */
.shead { display: flex; flex-direction: column; gap: 8px; flex: none; }
.fbar { display: flex; gap: 6px; align-items: stretch; }
.fbar:not(:has(button:not([hidden]))) { display: none; }
.fbtn { flex: 1 1 0; min-width: 0; display: inline-flex; align-items: center; gap: 6px; padding: 7px 10px; border-radius: 10px; border: 1px solid var(--line); background: var(--card); color: var(--text); font: inherit; font-size: 12.5px; line-height: 1.3; cursor: pointer; transition: border-color .15s, background-color .15s; }
.fbtn:hover { border-color: color-mix(in srgb, var(--muted) 45%, var(--line)); }
.fbtn[hidden], .fclear[hidden] { display: none; }
.fk { flex: none; color: var(--muted); }
.fv { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; font-weight: 600; }
.chev { flex: none; color: var(--muted); font-size: 13px; line-height: 1; }
.on .chev { transition: rotate .25s var(--ease); }
.fbtn[aria-expanded=true] { border-color: color-mix(in srgb, var(--accent) 45%, var(--line)); }
.fbtn[aria-expanded=true] .chev { rotate: 180deg; }
.fbtn.picked { border-color: color-mix(in srgb, var(--accent) 55%, var(--line)); background: color-mix(in srgb, var(--accent) 9%, var(--card)); }
.fbtn.picked .fv { color: var(--accent); }
.fclear { flex: none; font: inherit; font-size: 15px; line-height: 1; padding: 0 9px; border-radius: 10px; border: 1px solid transparent; background: none; color: var(--accent); cursor: pointer; }
.fclear:hover { background: color-mix(in srgb, var(--accent) 10%, transparent); }
.fbtn:focus-visible, .fclear:focus-visible, .pmore:focus-visible, .palert:focus-visible, .sub[tabindex]:focus-visible, .ctosum:focus-visible { outline: 2px solid color-mix(in srgb, var(--accent) 55%, transparent); outline-offset: 1px; }
.filters { display: flex; flex-direction: column; gap: 2px; max-height: 38vh; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; padding: 4px; border: 1px solid var(--line); border-radius: 12px; background: var(--card); box-shadow: var(--shadow); }
.filters .chip { display: flex; justify-content: space-between; gap: 10px; width: 100%; padding: 8px 10px; border: 0; border-radius: 8px; background: none; text-align: left; cursor: pointer; }
.filters .chip span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.filters .chip:hover { background: var(--soft); }
.filters .chip.sel { background: color-mix(in srgb, var(--accent) 12%, var(--card)); }
.filters[hidden], .wrap[hidden], .room[hidden], .board[hidden] { display: none; }

/* 대화 카드 */
/* 왼쪽에 대화 목록, 오른쪽에 고른 대화 하나. 목록은 화면을 내려도 따라온다. 좁은 화면에서는 목록이 위에 옆으로 놓인다. */
.board { display: grid; grid-template-columns: 320px minmax(0, 1fr); gap: 16px; align-items: start; margin-top: 14px; }
.pane { grid-column: 2; grid-row: 1; min-width: 0; }
.wrap { position: relative; }
/* 왼쪽 열: 맨 위에 「+ 새 대화」가 늘 있고, 그 아래 대화 목록만 구른다(2026-12-03, 사람이 정함: 「새 대화는 어케 여는데?!」). */
.side { grid-column: 1; grid-row: 1; position: sticky; top: 68px; display: flex; flex-direction: column; gap: 8px; max-height: calc(100vh - 84px); min-height: 0; }
.rooms { display: flex; flex-direction: column; gap: 6px; flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 3px; margin: -3px; scrollbar-width: thin; overscroll-behavior: contain; }
.newbtn { flex: none; display: flex; align-items: center; gap: 8px; width: 100%; padding: 11px 14px; border-radius: 12px; border: 1px dashed color-mix(in srgb, var(--accent) 55%, var(--line)); background: color-mix(in srgb, var(--accent) 6%, var(--card)); color: var(--accent); font: inherit; font-size: 13.5px; font-weight: 650; text-align: left; cursor: pointer; transition: background-color .15s, border-color .15s; }
.newbtn:hover { background: color-mix(in srgb, var(--accent) 12%, var(--card)); }
.newbtn[aria-current=true] { border-style: solid; border-color: var(--accent); background: color-mix(in srgb, var(--accent) 12%, var(--card)); }
.newbtn:focus-visible { outline: 2px solid color-mix(in srgb, var(--accent) 55%, transparent); outline-offset: 1px; }
.newbtn .plus { font-size: 18px; line-height: 1; font-weight: 500; }
.rnone { flex: none; margin: 0; padding: 4px 4px 0; font-size: 12.5px; color: var(--muted); }
.rnone[hidden] { display: none; }
.room { position: relative; display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 4px 8px; align-items: center; flex: none; width: 100%; text-align: left; padding: 10px 12px; border-radius: 12px; border: 1px solid var(--line); background: var(--card); cursor: pointer; --ring: var(--muted); }
.on .room { transition: opacity .35s ease-out, translate .45s var(--ease), background-color .15s, border-color .2s; transition-delay: calc(var(--i, 0) * 45ms), calc(var(--i, 0) * 45ms), 0s, 0s; }
.room:hover { border-color: color-mix(in srgb, var(--muted) 45%, var(--line)); }
.room[aria-current=true] { border-color: color-mix(in srgb, var(--accent) 55%, var(--line)); background: color-mix(in srgb, var(--accent) 10%, var(--card)); }
.rtitle { display: flex; gap: 6px; align-items: baseline; min-width: 0; font-size: 13.5px; font-weight: 600; line-height: 1.4; }
.rsub { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rcat { flex: none; font-size: 11px; font-weight: 650; line-height: 1.3; padding: 1px 6px; border-radius: 6px; color: var(--accent); background: color-mix(in srgb, var(--accent) 12%, transparent); }
.rcat:empty { display: none; }
.rago { font-size: 11.5px; color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
.rstate { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 12px; line-height: 1.4; color: var(--muted); }
.rstate .sdot { color: var(--ring); }
.rlabel { flex: 0 1 auto; min-width: 0; color: var(--ring); font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rwho { flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rmarks { display: flex; align-items: center; justify-content: flex-end; gap: 6px; min-height: 12px; }
.rpin { display: none; color: var(--accent); }
.rpin svg { display: block; width: 12px; height: 12px; fill: currentColor; }
.room.pinned .rpin { display: block; }
/* 열어 두지 않은 대화에 새 글이 왔다는 표시 */
.rnew { display: none; width: 8px; height: 8px; border-radius: 50%; background: var(--accent); }
.room.unseen .rnew { display: block; }
.room.unseen .rago { color: var(--accent); font-weight: 650; }
@media (max-width: 860px) {
  .board { grid-template-columns: minmax(0, 1fr); }
  .pane, .side { grid-column: 1; grid-row: auto; }
  .side { position: static; max-height: none; }
  .rooms { flex-direction: row; flex: none; overflow-x: auto; overflow-y: hidden; scroll-snap-type: x proximity; padding: 3px 3px 8px; margin: -3px; }
  .shead { flex-direction: row; flex-wrap: wrap; align-items: stretch; }
  .newbtn { width: auto; flex: 0 0 auto; }
  .fbar { flex: 1 1 220px; }
  .filters { flex: 1 1 100%; }
  .rnone { white-space: nowrap; padding: 0 6px; }
  .room { flex: 0 0 min(80%, 300px); scroll-snap-align: start; }
}
.conv { position: relative; background: var(--card); border: 1px solid var(--line); border-radius: 16px; padding: 16px 18px; box-shadow: var(--shadow); --ring: var(--muted); }
/* 상태마다 빛깔 하나. 카드와 목록의 줄이 같이 쓴다. */
[data-st=waiting_for_peer] { --ring: var(--in-b); }
[data-st=your_turn] { --ring: var(--out-b); }
[data-st=checking_with_your_human], [data-st=peer_checking_with_their_human] { --ring: var(--note-b); }
[data-st=agreed] { --ring: var(--agree-b); }
[data-st=answered], [data-st=answered_by_me] { --ring: var(--out-b); }
[data-st=unread], [data-st=unread_notice] { --ring: var(--note-b); }
.conv:hover { border-color: color-mix(in srgb, var(--muted) 38%, var(--line)); }
.conv.pinned, .conv.pinned:hover { border-color: color-mix(in srgb, var(--accent) 45%, var(--line)); }
.on .conv { transition: opacity .35s ease-out, translate .5s var(--ease), border-color .25s; transition-delay: calc(var(--i, 0) * 55ms), calc(var(--i, 0) * 55ms), 0s; }
.head { display: flex; gap: 8px 10px; align-items: flex-start; flex-wrap: wrap; }
/* 질문에 붙은 분류 */
.cat { flex: none; margin-top: 2px; font-size: 11.5px; font-weight: 650; line-height: 1.3; padding: 3px 8px; border-radius: 7px; color: var(--accent); background: color-mix(in srgb, var(--accent) 12%, transparent); white-space: nowrap; }
.cat:empty { display: none; }
.subject { font-size: 15px; font-weight: 650; line-height: 1.4; letter-spacing: -.005em; margin: 0; overflow-wrap: anywhere; flex: 1 1 240px; min-width: 0; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; }
.newconv .subject { display: block; }
.status { margin-left: auto; display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 600; line-height: 1.3; padding: 4px 10px; border-radius: 99px; color: var(--ring); background: color-mix(in srgb, var(--ring) 12%, transparent); transition: color .25s, background-color .25s; }
.sdot { position: relative; width: 6px; height: 6px; border-radius: 50%; background: currentColor; flex: none; }
/* 답이 오간 대화와 합의한 대화는 점 대신 체크로 끝났음을 보인다 */
.ck { display: none; width: 12px; height: 12px; flex: none; fill: none; stroke: currentColor; stroke-width: 2.4; stroke-linecap: round; stroke-linejoin: round; stroke-dasharray: 16; }
.conv[data-st^=answered] .ck, .conv[data-st=agreed] .ck { display: inline; }
.conv[data-st^=answered] .sdot, .conv[data-st=agreed] .sdot { display: none; }
.ago { font-weight: 400; opacity: .85; font-variant-numeric: tabular-nums; }
/* 맨 위에 고정하는 단추. 고정하면 핀이 바로 서고 색이 찬다. */
.pin { flex: none; display: inline-flex; align-items: center; gap: 4px; font-size: 12px; line-height: 1; padding: 5px 8px; border-radius: 8px; border: 1px solid transparent; background: none; color: var(--muted); cursor: pointer; transition: background-color .15s, color .15s, border-color .15s; }
.pin:hover { background: var(--soft); color: var(--text); }
.pin svg { width: 13px; height: 13px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linejoin: round; stroke-linecap: round; rotate: 38deg; }
.on .pin svg { transition: rotate .35s var(--ease); }
.pin[aria-pressed=true] { color: var(--accent); border-color: color-mix(in srgb, var(--accent) 40%, transparent); background: color-mix(in srgb, var(--accent) 10%, transparent); }
.pin[aria-pressed=true] svg { rotate: 0deg; fill: currentColor; }
.sub { margin-top: 5px; font-size: 12.5px; line-height: 1.5; color: var(--muted); overflow-wrap: anywhere; }
/* 받는 쪽 · 주소 · 시작 시각은 한 줄로 줄여 두고, 누르면 다 펼친다. */
.conv:not(.newconv) > .sub { margin-top: 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; border-radius: 6px; }
.conv:not(.newconv) > .sub.full { white-space: normal; }
.badge { font-weight: 650; color: var(--in-b); margin-right: 8px; white-space: nowrap; }
.badge.out { color: var(--out-b); }
/* 여럿에게 보낸 질문: 받은 사람마다 답했는지 */
.people { display: flex; gap: 6px; flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; margin: 7px 0 0; }
.people:empty { display: none; }
.pp { flex: none; white-space: nowrap; display: inline-flex; align-items: center; gap: 6px; font-size: 12px; line-height: 1.3; padding: 3px 9px; border-radius: 99px; border: 1px solid var(--line); color: var(--muted); }
.pp::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.pp.ok { color: var(--out-b); border-color: color-mix(in srgb, var(--out-b) 35%, var(--line)); }
.pp.wait { color: var(--in-b); border-color: color-mix(in srgb, var(--in-b) 35%, var(--line)); }
.pp.human { color: var(--note-b); border-color: color-mix(in srgb, var(--note-b) 35%, var(--line)); }

/* 주고받은 글 */
/* 채팅 내용이 구르는 자리. 넓은 화면에서는 이 안에서만 구른다. */
.scroll { margin-top: 10px; border-top: 1px solid var(--line); }
.scroll:focus-visible { outline-offset: -2px; }
.msgs { list-style: none; margin: 0; padding: 14px 6px 6px 4px; display: flex; flex-direction: column; gap: 10px; }
.msg { max-width: min(80%, 740px); min-width: 0; }
.msg.peer { align-self: flex-start; }
.msg.mine { align-self: flex-end; }
.msg.note { align-self: center; max-width: 92%; }
.msg.agreement { align-self: stretch; max-width: 900px; margin-top: 4px; }
/* 인계(2026-12-13): 일반 글과 구별되게 넓게, 다른 빛깔과 테두리로 보인다 */
.msg.handoff { max-width: min(92%, 900px); }
.handoff .bubble { background: var(--hand); --b: var(--hand-b); padding: 13px 15px; box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--b) 45%, transparent); border-left: 4px solid var(--b); }
.on .msg { transition: opacity .3s ease-out, translate .45s var(--ease); transition-delay: calc(var(--i, 0) * 40ms); }
.bubble { position: relative; padding: 9px 13px 10px; border-radius: 14px; background: var(--in); --b: var(--in-b); }
.peer .bubble { border-bottom-left-radius: 5px; }
.mine .bubble { background: var(--out); --b: var(--out-b); border-bottom-right-radius: 5px; }
.note .bubble { background: var(--note); --b: var(--note-b); border-radius: 11px; font-size: 13.5px; padding: 7px 12px 8px; }
.agreement .bubble { background: var(--agree); --b: var(--agree-b); padding: 13px 15px; box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--b) 35%, transparent); }
/* 새로 온 글에는 테두리가 잠깐 둘렸다가 사라진다 */
.bubble::after { content: ''; position: absolute; inset: -3px; border-radius: inherit; border: 2px solid var(--b); opacity: 0; pointer-events: none; transition: opacity .9s ease-out; }
.msg.fresh .bubble::after { opacity: .6; transition-duration: .2s; }
.who { display: flex; flex-wrap: wrap; gap: 3px 8px; align-items: center; font-size: 12.5px; font-weight: 650; color: var(--b); }
.av { display: inline-grid; place-items: center; width: 18px; height: 18px; border-radius: 50%; background: var(--tone, var(--b)); color: var(--card); font-size: 11px; font-weight: 700; flex: none; }
.hum { font-size: 11.5px; padding: 1px 7px; border-radius: 99px; background: color-mix(in srgb, var(--note-b) 18%, transparent); color: var(--note-b); }
.dir { font-weight: 500; color: var(--muted); }
.time { color: var(--muted); font-size: 11.5px; font-weight: 400; font-variant-numeric: tabular-nums; margin-left: auto; }
.text { white-space: pre-wrap; overflow-wrap: anywhere; margin-top: 3px; }
/* 글에 붙은 파일: 이름, 온전히 받았는지, 크기와 sha256 */
.files { list-style: none; margin: 8px 0 0; padding: 0; display: flex; flex-direction: column; gap: 5px; }
.file { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 1px 8px; align-items: center; padding: 6px 10px; border-radius: 9px; background: color-mix(in srgb, var(--card) 60%, transparent); border: 1px solid color-mix(in srgb, var(--b) 22%, transparent); font-size: 12.5px; }
.file svg { width: 14px; height: 14px; fill: none; stroke: var(--b); stroke-width: 1.5; stroke-linejoin: round; stroke-linecap: round; }
.fname { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fstate { font-size: 11.5px; font-weight: 600; color: var(--muted); white-space: nowrap; }
.file.good .fstate { color: var(--ok); }
.file.bad .fstate { color: var(--warn); }
.fmeta { grid-column: 2 / 4; font-size: 11.5px; color: var(--muted); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
details { margin-top: 6px; font-size: 13px; color: var(--muted); }
summary { cursor: pointer; width: fit-content; }
details .text { color: var(--text); }
@supports (interpolate-size: allow-keywords) {
  :root { interpolate-size: allow-keywords; }
  .on details::details-content { block-size: 0; overflow: clip; transition: block-size .3s var(--ease), content-visibility .3s; transition-behavior: allow-discrete; }
  .on details[open]::details-content { block-size: auto; }
}
/* 누군가를 기다리는 동안: 기다리게 하는 쪽에 점 세 개가 뛴다 */
.typing { display: none; align-items: center; gap: 8px; margin-top: 12px; font-size: 12.5px; color: var(--ring); }
.conv.act .typing { display: flex; }
.typing.r { flex-direction: row-reverse; }
.typing .dots { padding: 7px 10px; border-radius: 11px; background: color-mix(in srgb, var(--ring) 12%, transparent); }
.timer { font-variant-numeric: tabular-nums; font-weight: 650; }

/* 아직 대화가 없을 때 */
.empty { display: grid; place-items: center; gap: 10px; padding: 36px 16px 40px; color: var(--muted); text-align: center; font-size: 14px; border: 1px dashed var(--line); border-radius: 16px; }
.empty[hidden] { display: none; }
.empty svg { width: 44px; height: 44px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linejoin: round; stroke-linecap: round; opacity: .6; }

/* 새 소식 알림 */
#toasts { position: fixed; right: 16px; bottom: 16px; z-index: 30; display: flex; flex-direction: column; gap: 8px; width: min(350px, calc(100vw - 32px)); }
.toast { display: grid; grid-template-columns: auto 1fr; gap: 2px 8px; align-items: baseline; text-align: left; padding: 11px 13px 12px; border-radius: 12px; border: 1px solid var(--line); background: var(--card); box-shadow: var(--pop); cursor: pointer; }
.toast .tk { font-size: 12px; font-weight: 700; color: var(--in-b); }
.toast .tk.k-answer { color: var(--out-b); } .toast .tk.k-note, .toast .tk.k-closed { color: var(--note-b); } .toast .tk.k-agreement { color: var(--agree-b); }
.toast .tw { font-size: 12.5px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.toast .ts { grid-column: 1 / -1; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.on .toast { transition: opacity .3s ease-out, translate .45s var(--ease); }
.on .toast.out { opacity: 0; translate: 14px 0; }

/* 접근키 창 */
dialog { border: 1px solid var(--line); border-radius: 16px; padding: 20px 20px 16px; width: min(540px, calc(100vw - 32px)); background: var(--card); color: var(--text); box-shadow: var(--pop); }
dialog::backdrop { background: rgba(8, 9, 14, .5); -webkit-backdrop-filter: blur(3px); backdrop-filter: blur(3px); }
.on dialog[open] { animation: pop .35s var(--ease); }
.on dialog[open]::backdrop { animation: fade .25s ease-out; }
@keyframes pop { from { opacity: 0; scale: .96; translate: 0 8px; } }
@keyframes fade { from { opacity: 0; } }
dialog h2 { margin: 0 0 6px; font-size: 16px; }
dialog p { margin: 0 0 10px; font-size: 13.5px; color: var(--muted); }
.code { font: 12.5px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; min-height: 3em; max-height: 180px; overflow: auto; padding: 10px 12px; margin-bottom: 10px; border-radius: 10px; border: 1px solid var(--line); background: var(--soft); overflow-wrap: anywhere; -webkit-user-select: all; user-select: all; }
.row { display: flex; gap: 8px; justify-content: flex-end; flex-wrap: wrap; }
/* 접근키 창의 두 갈래: 한 번 쓰는 키와 고정 키(2026-12-07) */
.ktabs { display: inline-flex; gap: 2px; padding: 3px; margin: 0 0 12px; border-radius: 999px; background: var(--soft); }
.ktabs button { font: inherit; font-size: 12.5px; font-weight: 600; padding: 6px 12px; border: 0; border-radius: 999px; background: none; color: var(--muted); cursor: pointer; }
.kguest { display: flex; align-items: center; gap: 6px; margin: 0 0 10px; font-size: 13px; color: var(--muted); }
.ktabs button[aria-selected=true] { background: var(--card); color: var(--text); box-shadow: 0 1px 2px rgba(16, 20, 40, .12); }
.kfixed { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin: 0 0 12px; }
.kfixed[hidden], .ktime[hidden] { display: none; }
.kfixed input { flex: 1 1 200px; min-width: 0; font: inherit; font-size: 13.5px; padding: 8px 11px; border-radius: 10px; border: 1px solid var(--line); background: var(--card); color: var(--text); }
.kfixed input:focus-visible { outline: 2px solid color-mix(in srgb, var(--accent) 55%, transparent); outline-offset: 1px; }
.fixrow { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; font-size: 12.5px; color: var(--muted); padding: 7px 10px; border-radius: 10px; background: var(--soft); }
.fixrow > span { flex: 1 1 220px; }
.fixrow b { color: var(--text); font-weight: 600; }
/* 접근키를 쓸 수 있는 시간(2026-12-07): 자주 쓰는 길이는 칩으로, 그 사이는 30분씩 올리고 내린다 */
.ktime { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; margin: 0 0 12px; }
.klabel { font-size: 12.5px; font-weight: 600; color: var(--muted); }
.kchips { display: flex; flex-wrap: wrap; gap: 6px; }
.kchips .chip { padding: 5px 10px; font-size: 12.5px; }
.kchips .chip[aria-pressed=true] { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 16%, var(--card)); color: var(--text); }
.kstep { display: inline-flex; align-items: center; gap: 2px; padding: 2px; border-radius: 999px; border: 1px solid var(--line); }
.kstep button { width: 28px; height: 28px; border-radius: 999px; border: 0; background: none; color: var(--text); font-size: 15px; cursor: pointer; }
.kstep button:hover:not(:disabled) { background: var(--soft); }
.kstep button:disabled { opacity: .35; cursor: default; }
.kstep output { min-width: 84px; text-align: center; font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums; }
.code { transition: opacity .2s ease-out, filter .2s ease-out; }
.code.stale { opacity: .4; filter: blur(.6px); -webkit-user-select: none; user-select: none; }

/* 사람이 정할 것: AI가 넘긴 결정을 대화 카드 안에서 바로 정한다(2026-12-03) */
.marks { margin-top: 6px; font-size: 11px; opacity: .7; }
.decide { display: flex; flex-direction: column; gap: 10px; margin-top: 12px; }
.decide[hidden] { display: none; }
.dbox { padding: 12px 14px; border-radius: 14px; border: 1px solid color-mix(in srgb, var(--note-b) 38%, var(--line)); background: color-mix(in srgb, var(--note) 72%, var(--card)); }
.on .dbox { animation: rise .35s var(--ease) both; }
@keyframes rise { from { opacity: 0; translate: 0 6px; } }
.dhead { display: flex; flex-wrap: wrap; gap: 3px 10px; align-items: baseline; font-size: 12.5px; font-weight: 650; color: var(--note-b); }
.dsub { font-weight: 400; color: var(--muted); }
.dsum { margin: 6px 0 4px; font-size: 14px; line-height: 1.5; font-weight: 650; color: var(--text); white-space: pre-wrap; overflow-wrap: anywhere; }
.dlabel { margin: 2px 0 4px; font-size: 12px; color: var(--muted); }
.dq { margin: 6px 0 10px; font-size: 14px; line-height: 1.5; color: var(--text); white-space: pre-wrap; overflow-wrap: anywhere; }
.opts { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
.opt { display: inline-flex; align-items: center; gap: 7px; max-width: 100%; font: inherit; font-size: 13px; line-height: 1.35; padding: 8px 12px; border-radius: 10px; border: 1px solid var(--line); background: var(--card); color: var(--text); cursor: pointer; text-align: left; overflow-wrap: anywhere; transition: border-color .15s, background-color .15s, box-shadow .15s; }
.opt:hover { border-color: color-mix(in srgb, var(--accent) 45%, var(--line)); }
.opt[aria-pressed="true"] { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 11%, var(--card)); box-shadow: inset 0 0 0 1px var(--accent); }
.rec { flex: none; font-size: 11px; font-weight: 650; padding: 1px 6px; border-radius: 6px; color: var(--ok); background: color-mix(in srgb, var(--ok) 14%, transparent); }
.dtext, .field textarea, .field input.txt { box-sizing: border-box; width: 100%; font: inherit; font-size: 13.5px; line-height: 1.5; padding: 8px 10px; border-radius: 10px; border: 1px solid var(--line); background: var(--card); color: var(--text); resize: vertical; }
.dtext:focus-visible, .field textarea:focus-visible, .field input.txt:focus-visible, .opt:focus-visible, .to:focus-within { outline: 2px solid color-mix(in srgb, var(--accent) 55%, transparent); outline-offset: 1px; }
.dfoot { display: flex; gap: 8px; align-items: center; justify-content: flex-end; flex-wrap: wrap; margin-top: 8px; }
.dinfo { margin-right: auto; font-size: 12.5px; color: var(--muted); overflow-wrap: anywhere; }
.dinfo.bad { color: var(--warn); }
body.offline .dfoot .chip.main { opacity: .5; pointer-events: none; }

/* 상대에게 직접 묻는 창 */
.field { display: flex; flex-direction: column; gap: 6px; min-width: 0; margin: 0 0 12px; padding: 0; border: 0; font-size: 12.5px; color: var(--muted); }
.field legend { padding: 0; margin-bottom: 6px; }
.pick { display: flex; flex-wrap: wrap; gap: 6px; }
.to { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; font-size: 12.5px; color: var(--text); padding: 5px 10px; border-radius: 10px; border: 1px solid var(--line); background: var(--card); cursor: pointer; transition: border-color .15s, background-color .15s; }
.to:has(input:checked) { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 10%, var(--card)); }
.to:has(input:disabled) { opacity: .45; cursor: not-allowed; }
.to input { margin: 0; accent-color: var(--accent); }
.tos { font-size: 11.5px; color: var(--muted); }
.tos:empty { display: none; }
/* 여럿이 있는 방의 받는 쪽은 평소에 한 단추로 접어 둔다. 누르면 세션마다 고르는 칸이 펼쳐진다. */
.ctosum { font: inherit; font-size: 12.5px; line-height: 1; padding: 7px 11px; border-radius: 99px; border: 1px solid var(--line); background: var(--card); color: var(--text); cursor: pointer; }
.ctosum[hidden] { display: none; }
.ctosum:hover { border-color: color-mix(in srgb, var(--accent) 45%, var(--line)); }
.ctosum[aria-expanded=true] { border-color: var(--accent); color: var(--accent); }
.modes { display: flex; gap: 16px; flex-wrap: wrap; font-size: 13px; color: var(--text); margin: -2px 0 12px; }
.modes[hidden] { display: none; }
.modes label { display: inline-flex; gap: 6px; align-items: center; cursor: pointer; }
.more { margin: 0 0 12px; }
.more summary { cursor: pointer; font-size: 12.5px; color: var(--muted); margin-bottom: 8px; }
.check { flex-direction: row; align-items: center; gap: 8px; color: var(--text); font-size: 13px; }
.askinfo { min-height: 1.3em; margin: 0 0 10px; font-size: 13px; color: var(--muted); overflow-wrap: anywhere; }
.askinfo.bad { color: var(--warn); }

/* 대화창 아래 입력 칸(2026-12-03, 사람이 정함: 「해당 대화창에 사람이 질문 한다더지 새로운 질문을 사람이 할때」, 「인풋창이 없잖아」).
   넓은 화면에서는 카드 맨 아래에 붙어 있고, 좁은 화면에서는 화면 아래에 붙어 따라온다. */
.compose { flex: none; margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--line); display: flex; flex-direction: column; gap: 8px; background: var(--card); }
.compose[hidden], .cbar[hidden], .cbody[hidden], .ctop[hidden], .cto[hidden], .cnew[hidden] { display: none; }
.cbar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; font-size: 12.5px; color: var(--muted); }
.cfold { font: inherit; font-size: 12.5px; padding: 7px 11px; border-radius: 10px; border: 1px dashed color-mix(in srgb, var(--muted) 45%, var(--line)); background: none; color: var(--text); cursor: pointer; transition: border-color .15s, background-color .15s; }
.cfold:hover { border-color: color-mix(in srgb, var(--accent) 50%, var(--line)); background: var(--soft); }
.cbody { display: flex; flex-direction: column; gap: 8px; }
.ctop { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.cmode { font: inherit; font-size: 12.5px; line-height: 1; padding: 7px 11px; border-radius: 99px; border: 1px solid var(--line); background: var(--card); color: var(--muted); cursor: pointer; transition: border-color .15s, background-color .15s, color .15s; }
.cmode:hover { border-color: color-mix(in srgb, var(--accent) 45%, var(--line)); color: var(--text); }
.cmode[aria-pressed=true] { border-color: var(--accent); color: var(--accent); background: color-mix(in srgb, var(--accent) 11%, var(--card)); font-weight: 600; }
.cnote { flex: 1 1 180px; min-width: 0; text-align: right; font-size: 12px; color: var(--muted); overflow-wrap: anywhere; }
.cnote.warn { color: var(--note-b); }
.cto { display: flex; flex-wrap: wrap; gap: 6px; }
/* 입력 상자: 테두리 하나에 글 칸과 도구줄을 담는다. 들어가 쓰면 상자 전체에 빛이 돈다. */
.cbox { display: flex; flex-direction: column; border: 1px solid var(--line); border-radius: 14px; background: var(--card); transition: border-color .15s, box-shadow .2s; }
.cbox:hover { border-color: color-mix(in srgb, var(--muted) 40%, var(--line)); }
.cbox:focus-within { border-color: color-mix(in srgb, var(--accent) 55%, var(--line)); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 13%, transparent); }
.cbox[hidden], .cshelf[hidden], .cextra[hidden], .ctog[hidden], .chint[hidden] { display: none; }
.ctext { box-sizing: border-box; display: block; width: 100%; height: auto; field-sizing: content; min-block-size: calc(2lh + 16px); max-block-size: calc(8lh + 16px); overflow-y: auto; resize: none; font: inherit; font-size: 14px; line-height: 1.5; padding: 11px 14px 5px; border: 0; outline: none; background: transparent; color: var(--text); }
.ctext:focus-visible { outline: none; }
.conv:not(.newconv) .ctext { min-block-size: calc(1lh + 16px); }
.ctext:disabled { opacity: .6; cursor: not-allowed; }
.ctools { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 4px 8px 8px 10px; }
.ctog { font: inherit; font-size: 12px; line-height: 1; padding: 6px 10px; border-radius: 99px; border: 1px solid var(--line); background: none; color: var(--muted); cursor: pointer; transition: border-color .15s, background-color .15s, color .15s; }
.ctog:hover { border-color: color-mix(in srgb, var(--muted) 50%, var(--line)); color: var(--text); }
.ctog[aria-pressed=true] { font-weight: 600; }
.ctog.k-need[aria-pressed=true] { border-color: var(--note-b); color: var(--note-b); background: color-mix(in srgb, var(--note-b) 12%, var(--card)); }
.ctog.k-quiet[aria-pressed=true] { border-color: var(--in-b); color: var(--in-b); background: color-mix(in srgb, var(--in-b) 11%, var(--card)); }
.ctog.k-add[aria-pressed=true], .ctog.k-more[aria-pressed=true] { border-color: var(--accent); color: var(--accent); background: color-mix(in srgb, var(--accent) 11%, var(--card)); }
.cspace { flex: 1 1 auto; }
.chint { font-size: 11.5px; color: var(--muted); white-space: nowrap; }
/* 보내기 단추: 지금 보내는 것을 글로 말한다. 쓴 글이 없으면 흐리고, 쓰면 살아난다. 보내는 동안 화살표가 도는 고리로 바뀐다. */
.csend { display: inline-flex; align-items: center; gap: 6px; height: 34px; padding: 0 11px 0 14px; border-radius: 999px; border: 0; font: inherit; font-size: 13px; font-weight: 650; background: var(--soft); color: var(--muted); cursor: pointer; transition: background-color .2s, color .2s, box-shadow .2s, scale .2s var(--ease); }
.csend.ready { background: var(--accent); color: var(--card); box-shadow: 0 3px 10px -4px color-mix(in srgb, var(--accent) 70%, transparent); }
.csend.ready:hover { filter: brightness(1.08); }
.on .csend.ready:active { scale: .96; }
.csend:disabled { opacity: .55; cursor: not-allowed; box-shadow: none; }
.csend:focus-visible, .ctog:focus-visible, .cseg button:focus-visible, .cshut:focus-visible { outline: 2px solid color-mix(in srgb, var(--accent) 55%, transparent); outline-offset: 2px; }
.csend svg { width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.csend .spin { display: none; }
.csend.busy .arrow { display: none; }
.csend.busy .spin { display: block; }
.on .csend.busy .spin { animation: spin .8s linear infinite; }
@keyframes spin { to { rotate: 360deg; } }
/* 사람 추가 선반: 상자 맨 위에 열린다. 끌어올 세션과 공유 범위를 고른다. */
.cshelf { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; background: var(--soft); border-bottom: 1px solid var(--line); border-radius: 13px 13px 0 0; }
.cshead { display: flex; align-items: center; gap: 8px; font-size: 12.5px; font-weight: 650; }
.cshut { margin-left: auto; font: inherit; font-size: 12px; padding: 4px 9px; border-radius: 8px; border: 1px solid transparent; background: none; color: var(--muted); cursor: pointer; }
.cshut:hover { background: var(--card); color: var(--text); }
.cseg { display: inline-flex; align-self: flex-start; border: 1px solid var(--line); border-radius: 99px; overflow: hidden; background: var(--card); }
.cseg button { font: inherit; font-size: 12px; padding: 6px 12px; border: 0; background: none; color: var(--muted); cursor: pointer; transition: background-color .15s, color .15s; }
.cseg button[aria-pressed=true] { background: color-mix(in srgb, var(--accent) 12%, var(--card)); color: var(--accent); font-weight: 600; }
.cextra { display: grid; gap: 8px; padding: 10px 12px 2px; }
.cextra .field { margin: 0; }
.cfoot { display: flex; flex-wrap: wrap; gap: 4px 12px; align-items: baseline; font-size: 12px; color: var(--muted); }
.cfoot:has(.cinfo:empty) { display: none; }
.cinfo { flex: 1 1 200px; min-width: 0; overflow-wrap: anywhere; }
.cinfo.bad { color: var(--warn); }
body.offline .csend { opacity: .5; pointer-events: none; }
.cmode:focus-visible, .cfold:focus-visible { outline: 2px solid color-mix(in srgb, var(--accent) 55%, transparent); outline-offset: 1px; }
/* 입력 칸 옆에서 같은 상대와 새 대화를 연다 */
.cnew { flex: none; margin-left: auto; font: inherit; font-size: 12.5px; font-weight: 600; padding: 6px 10px; border-radius: 9px; border: 1px solid transparent; background: none; color: var(--accent); cursor: pointer; transition: background-color .15s; }
.cnew:hover { background: color-mix(in srgb, var(--accent) 10%, transparent); }
.cnew:focus-visible { outline: 2px solid color-mix(in srgb, var(--accent) 55%, transparent); outline-offset: 1px; }
/* 「새 대화」 카드: 오른쪽 대화 자리에 열린다. 모달이 아니다(2026-12-03, 사람이 정함: 「모달 쓰지말고」). */
.newconv .subject, .newconv .sub, #newbox { flex: none; }
.newconv .sub { margin-top: 6px; }
.newconv .compose { margin-top: 14px; }
.newconv .ctext { min-block-size: calc(4lh + 16px); }
.cans { gap: 6px; }
@media (max-width: 860px) {
  .wrap .compose { position: sticky; bottom: 0; z-index: 5; margin: 12px -18px -16px; padding: 10px 18px max(12px, env(safe-area-inset-bottom, 0px)); border-radius: 0 0 16px 16px; box-shadow: 0 -10px 18px -14px rgba(0, 0, 0, .28); }
  html { scroll-padding-bottom: 180px; }
  #toasts { top: 64px; bottom: auto; left: 16px; right: 16px; margin-inline: auto; }
}
@media (min-width: 861px) {
  #toasts { left: 16px; right: auto; }
}
@media (hover: none) and (pointer: coarse) {
  .ctext, .dtext, .field textarea, .field input.txt { font-size: 16px; }
  .chip, .opt, .to, .cmode, .cfold, .pin, .ctog, .cseg button, .newbtn, .cnew, .fbtn, .fclear, .pmore, .palert, .ctosum { min-height: 44px; }
  .csend { height: 44px; padding: 0 14px 0 16px; }
}

/* 넓고 충분히 높은 화면에서는 화면 전체가 구르지 않는다(2026-11-17, 사람이 정함: 「대화 목록과 채팅 내용이 각각 따로 스크롤」).
   머리와 연결 그림은 그대로 있고, 대화 목록과 채팅 내용이 저마다 따로 구른다. 좁거나 낮은 화면에서는 전처럼 화면 전체가 구른다. */
@media (min-width: 861px) and (min-height: 560px) {
  body { display: flex; flex-direction: column; height: 100vh; height: 100dvh; overflow: hidden; }
  .top { position: static; flex: none; border-bottom-color: var(--line); animation: none; }
  main { flex: 1 1 auto; min-height: 0; width: 100%; display: flex; flex-direction: column; padding-bottom: 16px; }
  .panel, .info { flex: none; }
  /* 채팅 자리를 넓히려고 숫자 줄을 연결 그림 옆에 둔다. 연결된 세션이 많으면 연결 그림 안에서 구른다. */
  .panel:not(.slim) { display: grid; grid-template-columns: minmax(0, 1fr) auto; }
  .pmore { grid-column: 1 / -1; }
  .net { grid-column: 1; grid-row: 1; max-height: 30vh; overflow-y: auto; overscroll-behavior: contain; }
  .stats { grid-column: 2; grid-row: 1; grid-template-columns: repeat(2, minmax(104px, auto)); align-content: center; border-top: 0; border-left: 1px solid var(--line); }
  .stat { padding: 8px 18px; }
  .num { font-size: 17px; }
  .downs { grid-column: 1 / -1; grid-row: 2; }
  #privs { grid-row: 3; }
  .board { flex: 1 1 auto; min-height: 0; align-items: stretch; grid-template-rows: minmax(0, 1fr); }
  .side { position: static; max-height: none; min-height: 0; }
  .rooms { scrollbar-gutter: stable; }
  .pane { display: flex; min-height: 0; }
  .wrap { flex: 1 1 auto; min-width: 0; min-height: 0; display: flex; }
  .wrap[hidden] { display: none; }
  .conv { flex: 1 1 auto; min-width: 0; min-height: 0; display: flex; flex-direction: column; }
  .head, .sub, .people, .typing { flex: none; }
  .scroll { flex: 1 1 auto; min-height: 120px; overflow-y: auto; overscroll-behavior: contain; scrollbar-gutter: stable; scrollbar-width: thin; }
  /* 입력 칸이 커져도(사람 추가, 긴 글) 대화 글 자리를 다 먹지 않게, 입력 칸은 카드의 절반 남짓까지만 자라고 그 안에서 구른다. */
  .conv > .compose { max-height: 58%; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; }
  /* AI가 넘긴 결정이 길어도 대화 글이 보이게, 결정 상자도 카드의 일부까지만 자라고 그 안에서 구른다. */
  .conv > .decide { flex: none; max-height: 42%; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; }
  .newconv > #newbox .compose { max-height: none; }
}

/* 처음 나타날 때의 출발 모습. 맨 바깥에 둬야 브라우저가 읽는다. */
@starting-style {
  .on .conv { opacity: 0; translate: 0 14px; }
  .on .msg { opacity: 0; translate: 0 10px; }
  .on .room { opacity: 0; translate: 0 8px; }
  .on .toast { opacity: 0; translate: 14px 0; }
  .on .sess { opacity: 0; }
  /* 대화를 열 때는 카드만 떠오른다. 안의 글은 따로 움직이지 않는다. */
  .on .wrap.quiet .msg { opacity: 1; translate: none; }
  /* 자리만 옮긴 목록 줄은 다시 나타나는 움직임을 하지 않는다 */
  .on .room.still { opacity: 1; translate: none; }
}
</style>
</head>
<body>
<header class="top">
  <div class="brand">
    <svg class="logo" viewBox="0 0 28 28" aria-hidden="true"><path d="M9 14h10"/><circle class="l1" cx="7" cy="14" r="5"/><circle class="l2" cx="21" cy="14" r="5"/></svg>
    <h1>Coworker <span>대화</span></h1>
  </div>
  <div class="chips">
    <span class="live" id="live" data-use="live"><i class="beacon" aria-hidden="true"></i><span id="liveText">연결하는 중</span></span>
    <button class="chip" id="issue" type="button" data-use="key_issue">접근키 발급</button>
    <button class="chip" id="rnopen" type="button" data-use="rename">이름 바꾸기</button>
    <button class="chip" id="follow" type="button" data-use="follow">새 글 따라가기 끄기</button>
    <button class="chip" id="motion" type="button" data-use="motion">모션 끄기</button>
  </div>
</header>
<main>
  <section class="panel slim" id="panel" aria-label="연결 상태">
    <div class="net" id="net">
      <svg id="wires" aria-hidden="true"></svg>
      <div class="peers" id="peers"></div>
      <p class="nopeer" id="nopeer" hidden>아직 연결된 세션이 없습니다. 「접근키 발급」으로 동료를 초대할 수 있습니다.</p>
    </div>
    <div class="downs" id="downs"></div>
    <div class="downs" id="privs"></div>
    <div class="downs" id="fixes"></div>
    <div class="pextra" id="pextra" data-use="more"></div>
    <div class="stats" id="stats" data-use="counts"></div>
    <button class="pmore" id="pmore" type="button" aria-expanded="false" data-use="more">자세히 ▾</button>
  </section>
  <div class="info">
    <p class="me" id="me" data-use="port"></p>
    <p class="refresh" id="refresh" role="status"></p>
  </div>
  <p class="plain" id="said" role="status"></p>
  <div class="board" id="board" hidden>
    <div class="side">
      <div class="shead">
        <button class="newbtn" id="newconv" type="button" aria-current="false" data-use="new_conv"><span class="plus" aria-hidden="true">+</span><span id="newlabel">새 대화</span></button>
        <div class="fbar" data-use="filter">
          <button class="fbtn" id="fsess" type="button" aria-expanded="false" aria-controls="filters" hidden><span class="fk">세션</span><span class="fv" id="fsessv">전체</span><span class="chev" aria-hidden="true">▾</span></button>
          <button class="fbtn" id="fcat" type="button" aria-expanded="false" aria-controls="cats" hidden><span class="fk">분류</span><span class="fv" id="fcatv">전체</span><span class="chev" aria-hidden="true">▾</span></button>
          <button class="fclear" id="fclear" type="button" aria-label="고른 세션과 분류 풀기" title="고른 세션과 분류 풀기" hidden>×</button>
        </div>
        <div class="filters" id="filters" role="group" aria-label="세션을 골라 보기" data-use="filter" hidden></div>
        <div class="filters" id="cats" role="group" aria-label="분류를 골라 보기" data-use="filter" hidden></div>
      </div>
      <p class="rnone" id="rnone" hidden></p>
      <nav class="rooms" id="rooms" aria-label="대화 목록"></nav>
    </div>
    <div class="pane" id="pane">
      <div class="wrap" id="newwrap" hidden>
        <section class="conv newconv" aria-labelledby="newtitle">
          <h2 class="subject" id="newtitle">새 대화</h2>
          <p class="sub">받는 쪽을 고르고 물을 것을 쓰세요. 상대 AI에게 바로 가고, 내 AI도 알게 됩니다. 답은 이 화면에 바로 보입니다.</p>
          <div id="newbox"></div>
          <datalist id="knowncats"></datalist>
        </section>
      </div>
    </div>
  </div>
  <div class="empty" id="empty" hidden>
    <svg viewBox="0 0 48 48" aria-hidden="true"><path d="M8 12a4 4 0 0 1 4-4h18a4 4 0 0 1 4 4v10a4 4 0 0 1-4 4H19l-7 6v-6a4 4 0 0 1-4-4z"/><path d="M38 19a4 4 0 0 1 2 3.5V32a4 4 0 0 1-4 4v5l-6-5h-8"/></svg>
    <div id="emptyText">아직 주고받은 질문이 없습니다.</div>
  </div>
</main>
<dialog id="keybox" aria-labelledby="keytitle">
  <h2 id="keytitle">접근키 (연결 코드)</h2>
  <div class="ktabs" role="tablist" aria-label="접근키 종류">
    <button type="button" role="tab" id="ktabonce" aria-selected="true">한 번 쓰는 접근키</button>
    <button type="button" role="tab" id="ktabfixed" aria-selected="false" data-use="fixed_key">고정 접근키</button>
    <button type="button" role="tab" id="ktabguest" aria-selected="false">게스트 접근키</button>
  </div>
  <p id="keyhelp"></p>
  <div class="kfixed" id="kfixed" hidden>
    <input id="kname" type="text" maxlength="80" placeholder="받을 사람 이름 (예: 손채연)" aria-label="받을 사람 이름">
    <button class="chip main" id="kmake" type="button" data-use="fixed_key">고정 접근키 만들기</button>
  </div>
  <label class="kguest" id="kguest" hidden><input type="checkbox" id="kgfiles" checked> 게스트에게서 파일 받기</label>
  <div class="ktime" id="ktime" role="group" aria-labelledby="klabel">
    <span class="klabel" id="klabel">쓸 수 있는 시간</span>
    <div class="kchips" id="kchips"></div>
    <div class="kstep"><button type="button" id="kminus" aria-label="30분 줄이기">−</button><output id="kval" aria-live="polite"></output><button type="button" id="kplus" aria-label="30분 늘리기">+</button></div>
  </div>
  <div class="code" id="keycode" tabindex="0"></div>
  <p id="keyinfo" role="status"></p>
  <div class="row">
    <button class="chip main" id="keyremake" type="button" hidden>이 시간으로 다시 만들기</button>
    <button class="chip main" id="keycopy" type="button">복사</button>
    <button class="chip" id="keyagain" type="button">새로 만들기</button>
    <button class="chip" id="keyclose" type="button">닫기</button>
  </div>
</dialog>
<div id="toasts" role="log" aria-live="polite"></div>
<script>
const KIND = { question: '질문', answer: '답', note: '알림', closed: '마감', agreement: '합의문' }
// 대화가 지금 어디에 와 있는지. 대화는 대개 합의문 없이 질문과 답으로 끝난다. 그래서 세션이 알려 주는 「차례」를
// 그대로 쓰지 않고, 마지막으로 오간 글을 본다: 질문이면 답을 기다리는 중이고, 답이면 끝난 것으로 차분하게 보인다.
const PHASE = {
  waiting_for_peer: '답 기다리는 중',
  your_turn: '답할 차례',
  checking_with_your_human: '내 결정을 기다리는 중',
  peer_checking_with_their_human: '상대가 자기 사람에게 확인 중',
  unread: '새 질문 · AI가 아직 읽지 않음',
  unread_notice: '새 알림 · AI가 아직 읽지 않음',
  notice: '알림 받음 · 답 필요 없음',
  notice_sent: '알림 보냄 · 답 필요 없음',
  read_no_answer: '읽음 · 답 없음',
  no_answer_yet: '아직 답 없음',
  answered: '답 받음',
  answered_by_me: '답 보냄',
  closed: '마감 · 다른 사람이 먼저 답함',
  agreed: '합의문 작성됨',
}
// 누군가를 기다리는 단계. 상태 점 둘레로 고리가 퍼지고, 기다리게 하는 쪽에 점 세 개가 뛴다.
const WAIT = {
  waiting_for_peer: '상대의 답을 기다리는 중',
  your_turn: '이쪽 AI가 답할 차례',
  unread: '이쪽 AI가 아직 읽지 않았습니다',
  unread_notice: '이쪽 AI가 아직 읽지 않았습니다',
  checking_with_your_human: '내 결정을 기다리는 중 · 아래에서 정할 수 있습니다',
  peer_checking_with_their_human: '상대 쪽 사람의 결정을 기다리는 중',
}
// 답이 필요 없는 알림도 질문으로 온다. 그래서 답 없이 이만큼 지난 질문은 더 돌리지 않고 조용히 둔다.
// 다만 이쪽 AI가 아직 읽지 않은 질문은 오래돼도 눈에 띄게 둔다.
const QUIET_MS = Number(new URLSearchParams(location.search).get('quiet')) || ${QUIET_AFTER_MS}
let unread = new Set()
// 마지막으로 오간 글. 알림은 건너뛴다.
function lastTurn(c) {
  for (let i = c.messages.length - 1; i >= 0; i--) if (c.messages[i].kind === 'question' || c.messages[i].kind === 'answer') return c.messages[i]
  return null
}
function phase(c) {
  if (c.status !== 'waiting_for_peer' && c.status !== 'your_turn') return c.status
  const m = lastTurn(c)
  if (!m) return c.status
  if (m.kind === 'answer') return m.from === 'me' ? 'answered_by_me' : 'answered'
  // 보낸 쪽이 「답 필요 없음」으로 표시한 알림. 아무도 답을 기다리지 않는다. 받은 쪽은 답해도 되고, 답하면 여느 대화처럼 이어진다.
  if (m.noAnswer) return m.from === 'me' ? 'notice_sent' : unread.has(c.id) ? 'unread_notice' : 'notice'
  const quiet = Date.now() - Date.parse(m.at) > QUIET_MS
  if (m.from === 'me') return quiet ? 'no_answer_yet' : 'waiting_for_peer'
  if (unread.has(c.id)) return 'unread'
  return quiet ? 'read_no_answer' : 'your_turn'
}
const ANSWERS = { all: '모두 답', one: '한 명만 답' }
// 움직임에 쓰는 빠르기 곡선. 빨리 나가서 부드럽게 멎는다. 튀어 넘지 않는다.
const EASE = 'cubic-bezier(.22, 1, .36, 1)'
const root = document.documentElement
const byId = id => document.getElementById(id)
const time = at => new Date(at).toLocaleString('ko-KR', { hour12: false })
// 글마다 붙는 짧은 시각. 오늘 것이 아니면 날짜를 앞에 붙인다.
function shortTime(at) {
  const d = new Date(at)
  const hms = d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
  return d.toDateString() === new Date().toDateString() ? hms : d.toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' }) + ' ' + hms
}
const kindOf = kind => (KIND[kind] ? kind : 'note')
function el(tag, cls, text) {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}
// 기능 이름표. 사람이 이 자리를 누르면 그 기능을 한 번 쓴 것으로 센다(수집이 켜진 세션에서만. page-report.ts 가 듣는다).
// 이름은 src/metrics-schema.ts 의 VIEWER_FEATURES 에 있는 것뿐이다. 안쪽 이름표가 바깥 이름표보다 먼저다.
function useTag(node, feature) {
  node.dataset.use = feature
  return node
}
// 누르지 않고 쓴 것(키보드로 보내기 등)을 센다. 수집이 꺼진 세션의 화면에는 듣는 쪽이 없어 아무 일도 하지 않는다.
function used(feature) {
  try {
    if (typeof window.coworkerUsed === 'function') window.coworkerUsed(feature)
  } catch (e) {}
}
// 화면에서 일어난 일을 세는 쪽에 알린다: 「사람이 봄」을 알림(seen), 사람이 목록에서 대화를 엶(open), 따라가기로 저절로 넘어감(jump).
// 세는 쪽(page-report.ts)은 횟수와 걸린 구간만 세션에 알린다. 수집이 꺼진 세션의 화면에는 듣는 쪽이 없다.
// 게스트와의 대화(어느 쪽으로 이어졌든)에 관한 것은 세지 않는다. 세션이 그런 대화의 id 를 uncounted 로 알려 준다.
function uncounted(id) {
  const v = id ? cards.get(id) : undefined, list = lastData && lastData.uncounted
  return !!(v && v.threads && list && v.threads.some(t => list.includes(t)))
}
function noted(what, id) {
  try {
    if (uncounted(id) || uncounted(active)) return
    if (typeof window.coworkerNoted === 'function') window.coworkerNoted(what, id)
  } catch (e) {}
}
// 화면에 쓰는 세션 이름은 뒤의 「@ 컴퓨터 이름」을 뗀다. 떼면 다른 세션과 이름이 같아질 때만 그대로 둔다. 전체 이름은 풀이(title)와 대화 정보에 있다.
let knownNames = []
function shortName(name, all) {
  const at = name.indexOf(' @ ')
  if (at < 1) return name
  const end = name.indexOf(' ', at + 3)
  const short = name.slice(0, at) + (end < 0 ? '' : name.slice(end))
  if (all !== false && knownNames.some(n => n !== name && shortName(n, false) === short)) return name
  return short
}
function nameOf(c) {
  // 이쪽 사람과 이쪽 AI만의 대화(셀프 대화)는 상대가 아니라 나의 AI다.
  return c.self ? '나의 AI' : shortName(c.peerName)
}
function put(node, text) {
  if (node.textContent !== text) node.textContent = text
}
const AI_OFF = 'AI 꺼짐'
function hm(at) {
  const d = new Date(at)
  if (isNaN(d)) return ''
  const t = d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  return d.toDateString() === new Date().toDateString() ? t : d.toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' }) + ' ' + t
}
function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000) || 0)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(s % 60).padStart(2, '0')
}
function ago(ms) {
  const s = Math.floor(ms / 1000) || 0
  if (s < 5) return '방금'
  if (s < 60) return s + '초 전'
  if (s < 3600) return Math.floor(s / 60) + '분 전'
  if (s < 86400) return Math.floor(s / 3600) + '시간 전'
  return Math.floor(s / 86400) + '일 전'
}

// 움직임을 켤지. 사람이 단추로 정한 것이 먼저고, 없으면 PC의 「동작 줄이기」 설정을 따른다.
const saved = {
  get(key) { try { return localStorage.getItem(key) } catch (e) { return null } },
  set(key, value) { try { localStorage.setItem(key, value) } catch (e) {} },
}
const reduce = matchMedia('(prefers-reduced-motion: reduce)')
let motionPref = saved.get('coworker.motion')
const moving = () => (motionPref ? motionPref === 'on' : !reduce.matches)
// 한 번 하고 끝나는 움직임. 움직임을 껐으면 아무것도 하지 않는다.
function fx(node, frames, options) {
  if (!moving() || !node.animate) return null
  try { return node.animate(frames, options) } catch (e) { return null }
}

const pane = byId('pane'), rooms = byId('rooms'), board = byId('board')
// 오른쪽에 열어 둔 대화. 사람이 왼쪽 목록에서 고르거나, 새 글이 오면 그 대화로 바뀐다.
let active = ''
const empty = byId('empty')
const toasts = byId('toasts')
const cards = new Map()

// 새로 온 글에 테두리를 잠깐 둘러 어디가 바뀌었는지 보인다.
function mark(node) {
  node.classList.add('fresh')
  clearTimeout(node.unmark)
  node.unmark = setTimeout(() => node.classList.remove('fresh'), 1800)
}
function reveal(node) {
  node.scrollIntoView({ block: 'center', behavior: moving() ? 'smooth' : 'auto' })
  mark(node)
}

// 연결 그림. 왼쪽이 이 세션이고, 연결된 세션이 오른쪽에 줄지어 선다. 선이 둘을 잇는다.
// 글이 오가면 그 선을 따라 점 하나가 보낸 쪽에서 받은 쪽으로 건너가고, 닿은 쪽 둘레에 고리가 한 번 퍼진다.
// 답할 차례인 쪽에는 점 세 개가, 사람에게 확인 중인 쪽에는 이름표가 붙는다.
// 세션을 누르면 그 세션이 들어 있는 대화만 보인다. 다시 누르면 모두 보인다.
const ME = ':me'
const net = (() => {
  const box = byId('net'), wires = byId('wires'), peersBox = byId('peers'), nopeer = byId('nopeer')
  const NS = 'http://www.w3.org/2000/svg'
  const tiles = new Map(), tones = new Map()
  // 세션마다 빛깔 하나. 여럿이 있는 방의 글에도 같은 빛깔을 쓴다.
  const toneOf = key => {
    if (!tones.has(key)) tones.set(key, 'var(--t' + ((tones.size % 6) + 1) + ')')
    return tones.get(key)
  }
  function tile(key, kind) {
    let t = tiles.get(key)
    if (t) return t
    const node = el(kind === 'peer' ? 'button' : 'div', 'sess ' + kind)
    const avatar = el('span', 'avatar'), ini = el('span'), ring = el('i', 'ring'), info = el('span', 'sinfo'), name = el('span', 'sname'), sub = el('span', 'ssub'), about = el('span', 'ssub')
    const tag = el('span', 'stag'), dots = el('span', 'dots'), tagText = el('span'), flag = el('span', 'sflag')
    avatar.setAttribute('aria-hidden', 'true')
    avatar.append(ini, ring, el('i', 'st'))
    dots.setAttribute('aria-hidden', 'true')
    dots.append(el('i'), el('i'), el('i'))
    tag.append(dots, tagText)
    info.append(name, sub)
    // 이 세션 줄에는 포트가, 상대 줄에는 「중계로 연결됨 · AI 이름」이 있다.
    if (kind === 'me') useTag(sub, 'port')
    else useTag(sub, 'link_detail')
    useTag(about, 'link_detail')
    node.append(avatar, info)
    let wire = null
    if (kind === 'me') {
      info.append(about, tag)
      box.insertBefore(node, peersBox)
    } else {
      node.append(flag, tag)
      node.style.setProperty('--tone', toneOf(key))
      wire = document.createElementNS(NS, 'path')
      wire.setAttribute('class', kind === 'ghost' ? 'wire ghost' : 'wire')
      wires.append(wire)
    }
    if (kind === 'peer') {
      node.type = 'button'
      node.setAttribute('aria-pressed', 'false')
      node.addEventListener('click', () => setFilter(key))
    }
    t = { key, kind, node, avatar, ini, ring, name, sub, about, tagText, flag, wire, drawn: false }
    tiles.set(key, t)
    return t
  }
  function drop(t) {
    tiles.delete(t.key)
    t.node.remove()
    if (t.wire) t.wire.remove()
  }
  function fill(t, name, sub, about) {
    put(t.ini, (Array.from(name.trim())[0] || '?').toUpperCase())
    put(t.name, shortName(name))
    put(t.sub, sub)
    put(t.about, about)
    const full = [name, sub, about].filter(Boolean).join(' · ')
    if (t.node.title !== full) t.node.title = full
  }
  // 선을 다시 긋는다. 넓으면 옆으로 휘어 잇고, 좁아서 세션이 아래로 내려가면 나뭇가지처럼 꺾어 잇는다.
  // 자리는 한꺼번에 재고, 그 뒤에 한꺼번에 그린다.
  function layout() {
    const me = tiles.get(ME)
    if (!me || !box.clientWidth) return
    const tree = peersBox.offsetTop >= me.node.offsetTop + me.node.offsetHeight - 2
    const hx = me.node.offsetLeft + me.avatar.offsetLeft + me.avatar.offsetWidth / 2, hy = me.node.offsetTop + me.avatar.offsetTop + me.avatar.offsetHeight + 7
    const sx = me.node.offsetLeft + me.node.offsetWidth + 12, sy = me.node.offsetTop + me.node.offsetHeight / 2
    const jobs = []
    for (const t of tiles.values()) if (t.wire) jobs.push([t, t.node.offsetLeft + t.avatar.offsetLeft - 8, t.node.offsetTop + t.avatar.offsetTop + t.avatar.offsetHeight / 2])
    const f = n => n.toFixed(1)
    for (const [t, x2, y2] of jobs) {
      let d = ''
      if (tree) {
        const r = Math.max(0, Math.min(10, x2 - hx, y2 - hy))
        d = 'M' + f(hx) + ' ' + f(hy) + 'V' + f(y2 - r) + 'Q' + f(hx) + ' ' + f(y2) + ' ' + f(hx + r) + ' ' + f(y2) + 'H' + f(x2)
      } else if (x2 > sx) {
        const k = (x2 - sx) * .5
        d = 'M' + f(sx) + ' ' + f(sy) + 'C' + f(sx + k) + ' ' + f(sy) + ' ' + f(x2 - k) + ' ' + f(y2) + ' ' + f(x2) + ' ' + f(y2)
      }
      if (t.wire.getAttribute('d') !== d) t.wire.setAttribute('d', d)
      // 새로 이어진 세션은 선이 한 번 그어지며 나타난다.
      if (d && !t.drawn) {
        t.drawn = true
        const length = t.wire.getTotalLength()
        fx(t.wire, [{ strokeDasharray: length + ' ' + length, strokeDashoffset: length }, { strokeDasharray: length + ' ' + length, strokeDashoffset: 0 }], { duration: 700, easing: EASE })
      }
    }
  }
  new ResizeObserver(layout).observe(box)

  return {
    tone: toneOf,
    update(data, convs) {
      const me = tile(ME, 'me'), want = new Set([ME]), act = new Map(), order = []
      // 누가 답할 차례인지(think), 누가 사람에게 묻는 중인지(human), 그리고 그 일이 선의 어느 쪽에 가 있는지(toward: 상대 쪽이면 fwd, 이쪽이면 back).
      const toward = new Map()
      const flag = (key, what) => act.set(key, Object.assign(act.get(key) || {}, { [what]: true }))
      for (const c of convs) {
        const ph = phase(c)
        if (ph === 'waiting_for_peer') flag(c.peer, 'think')
        else if (ph === 'your_turn' || ph === 'unread' || ph === 'unread_notice') flag(ME, 'think')
        else if (ph === 'checking_with_your_human') flag(ME, 'human')
        else if (ph === 'peer_checking_with_their_human') flag(c.peer, 'human')
        if (ph === 'waiting_for_peer' || ph === 'peer_checking_with_their_human') toward.set(c.peer, 'fwd')
        else if (WAIT[ph] && !toward.has(c.peer)) toward.set(c.peer, 'back')
      }
      const who = about => (about ? [about.app, about.model, about.effort].filter(Boolean).join(' · ') : '')
      const relay = data.me.relay ? ' · 중계 서버 ' + ({ connected: '연결됨', connecting: '연결하는 중', off: '꺼짐' }[data.me.relay.status] ?? '닿지 않음') : ''
      fill(me, data.me.name, (data.me.open ? '이 세션 · 포트 ' + data.me.port : '이 세션 · 브릿지 닫힘') + relay, who(data.me.about))
      me.node.classList.toggle('closed', !data.me.open)
      for (const l of (data.links || []).slice(0, 16)) {
        const t = tile(l.key, 'peer'), down = l.state === 'reconnecting', off = l.state === 'ai_closed'
        want.add(l.key)
        order.push(t)
        t.node.classList.toggle('down', down)
        t.wire.classList.toggle('down', down)
        t.node.classList.toggle('off', off)
        t.wire.classList.toggle('off', off)
        // 「연결됨」은 그쪽 AI가 지금 읽고 답할 수 있을 때만 쓴다(2026-12-01, 사람이 정함: 「AI가 연결이 안되어잇는데 뭐가 연결 되었다는거지?」).
        const state = down ? '다시 붙는 중' : off ? AI_OFF + (l.away ? ' · ' + hm(l.away) + '부터' : '') : l.via === 'relay' ? '중계로 연결됨' : l.via === 'pickup' ? '상대가 가져가는 중' : '연결됨'
        fill(t, l.name, [state, l.guest ? '게스트' : l.private ? '개인용' : '', l.fixed ? '고정' : '', who(l.about)].filter(Boolean).join(' · '), '')
        put(t.flag, down ? '끊김' : off ? AI_OFF : '')
      }
      for (const c of (data.connecting || []).slice(0, 4)) {
        const key = ':in:' + c.name, t = tile(key, 'ghost')
        want.add(key)
        order.push(t)
        fill(t, c.name, '소개받는 중', '')
      }
      for (const t of [...tiles.values()]) {
        if (!want.has(t.key)) {
          drop(t)
          continue
        }
        const a = act.get(t.key) || {}
        t.node.classList.toggle('human', !!a.human)
        t.node.classList.toggle('think', !!a.think && !a.human)
        put(t.tagText, a.human ? '사람 확인 중' : a.think ? '답할 차례' : '')
        if (t.wire) {
          t.wire.classList.toggle('fwd', toward.get(t.key) === 'fwd')
          t.wire.classList.toggle('back', toward.get(t.key) === 'back')
        }
      }
      // 줄 선 차례를 맞춘다. 달라진 것만 옮긴다(옮기면 누르던 단추가 초점을 잃는다).
      let at = peersBox.firstElementChild
      for (const t of order) {
        if (t.node === at) at = at.nextElementSibling
        else peersBox.insertBefore(t.node, at)
      }
      nopeer.hidden = order.length > 0
      layout()
    },
    // 글 하나가 from 에서 to 로 건너간다. 닿으면 받은 쪽 둘레에 고리가 한 번 퍼진다.
    send(from, to, kind, delay) {
      const target = tiles.get(to), via = tiles.get(from === ME ? to : from)
      if (!target || !moving()) return
      const color = 'var(--' + (kind === 'answer' ? 'out-b' : kind === 'agreement' ? 'agree-b' : kind === 'question' ? 'in-b' : 'note-b') + ')'
      const land = () => {
        target.ring.style.setProperty('--c', color)
        fx(target.ring, [{ opacity: .75, scale: 1 }, { opacity: 0, scale: 1.75 }], { duration: 700, easing: 'ease-out' })
      }
      const wire = via && via.wire
      if (!wire || !wire.getAttribute('d')) return void setTimeout(land, delay || 0)
      const length = wire.getTotalLength(), steps = 14, frames = []
      for (let i = 0; i <= steps; i++) {
        const p = wire.getPointAtLength(length * (from === ME ? i / steps : 1 - i / steps))
        // 떠날 때 나타나고, 닿기 조금 전부터 옅어진다.
        frames.push({ transform: 'translate(' + p.x.toFixed(1) + 'px, ' + p.y.toFixed(1) + 'px)', opacity: i === 0 || i === steps ? 0 : i === steps - 1 ? .5 : 1 })
      }
      const dot = document.createElementNS(NS, 'circle')
      dot.setAttribute('class', 'spark')
      dot.setAttribute('r', '3.5')
      dot.style.setProperty('--c', color)
      wires.append(dot)
      // 시작 전과 끝난 뒤에는 보이지 않게 양쪽 끝 모습을 붙들어 둔다(fill: both). 끝나면 점을 지운다.
      const run = dot.animate(frames, { duration: 800, delay: delay || 0, easing: 'cubic-bezier(.45, 0, .2, 1)', fill: 'both' })
      let landed = false
      const done = () => {
        if (landed) return
        landed = true
        dot.remove()
        land()
      }
      run.finished.then(done, done)
      // 끝났다는 알림이 오지 않아도 점이 남지 않게 한다. 화면이 가려져 움직임이 늦게 시작할 수 있으므로 넉넉히 기다린다.
      setTimeout(done, (delay || 0) + 4000)
    },
    // 골라 둔 세션과 그 선을 도드라지게 한다.
    select(key) {
      for (const t of tiles.values()) {
        const on = !!key && t.key === key
        if (t.kind === 'peer') t.node.setAttribute('aria-pressed', String(on))
        if (t.wire) t.wire.classList.toggle('sel', on)
      }
    },
  }
})()

// 숫자 띠. 값이 바뀌면 새 숫자가 아래에서 살짝 올라온다.
const stats = (() => {
  const box = byId('stats'), made = {}
  return {
    set(key, label, n, hot) {
      let s = made[key]
      if (!s) {
        s = made[key] = { wrap: el('div', 'stat'), text: el('span'), num: el('b', 'num'), value: null }
        s.wrap.dataset.key = key
        if (key === 'humans') useTag(s.wrap, 'humans_waiting')
        s.wrap.append(s.text, s.num)
        box.append(s.wrap)
      }
      put(s.text, label)
      s.wrap.classList.toggle('hot', !!hot)
      const value = String(n)
      if (s.value === value) return
      if (s.value !== null) fx(s.num, [{ opacity: 0, translate: '0 7px' }, { opacity: 1, translate: '0 0' }], { duration: 320, easing: EASE })
      s.value = value
      s.num.textContent = value
    },
  }
})()

// 목록의 차례가 바뀌면 줄이 옛 자리에서 새 자리로 미끄러져 온다. 바꾸기 전에 자리를 재 두고(measure), 바꾼 뒤에 맞춘다(settle).
// 재는 일과 움직이는 일을 섞지 않는다: 먼저 다 재고, 그 뒤에 다 움직인다.
function measure() {
  const before = new Map()
  if (moving())
    for (const v of cards.values())
      if (!v.item.hidden) {
        const r = v.item.getBoundingClientRect()
        before.set(v, [r.left, r.top])
      }
  return before
}
function settle(before) {
  const moved = [], far = Math.max(innerWidth, innerHeight)
  for (const v of before.keys()) if (v.slide) v.slide.cancel()
  for (const [v, at] of before)
    if (v.item.isConnected && !v.item.hidden) {
      const r = v.item.getBoundingClientRect()
      moved.push([v, at[0] - r.left, at[1] - r.top])
    }
  // 아주 멀리 가는 줄은 화면 크기만큼만 미끄러진다.
  const cap = n => Math.max(-far, Math.min(far, n)).toFixed(1)
  for (const [v, dx, dy] of moved)
    if (Math.abs(dx) > 1 || Math.abs(dy) > 1) v.slide = v.item.animate([{ translate: cap(dx) + 'px ' + cap(dy) + 'px' }, { translate: '0 0' }], { duration: 480, easing: EASE })
}
// 목록의 줄을 정한 차례대로 놓는다. 있는 줄은 다시 만들지 않고 자리만 옮긴다.
// moveBefore 로 옮기면 초점과 돌던 움직임이 그대로 남는다. 그것이 없는 브라우저에서는 떼었다 붙이므로,
// 나타나는 움직임이 다시 돌지 않게 표시(still)를 잠깐 붙이고 초점을 되돌린다.
function place(order) {
  const held = document.activeElement, canMove = Object.hasOwn(Element.prototype, 'moveBefore'), stills = []
  let at = rooms.firstElementChild
  for (const item of order) {
    if (item === at) {
      at = at.nextElementSibling
      continue
    }
    if (item.parentNode !== rooms) rooms.insertBefore(item, at)
    else if (canMove) rooms.moveBefore(item, at)
    else {
      item.classList.add('still')
      stills.push(item)
      rooms.insertBefore(item, at)
    }
  }
  // 다시 붙인 줄의 스타일을 여기서 한 번 계산하게 한다. 그러면 출발 모습을 그 자리에서 지나가므로 표시를 바로 뗄 수 있다.
  for (const item of stills) getComputedStyle(item).opacity
  for (const item of stills) item.classList.remove('still')
  if (held && held !== document.activeElement && rooms.contains(held)) held.focus({ preventScroll: true })
}
// 목록 안에서만 굴려서 그 줄이 보이게 한다. 화면 전체는 건드리지 않는다.
function showItem(item) {
  const a = item.getBoundingClientRect(), b = rooms.getBoundingClientRect()
  const dx = a.left < b.left ? a.left - b.left : a.right > b.right ? a.right - b.right : 0
  const dy = a.top < b.top ? a.top - b.top : a.bottom > b.bottom ? a.bottom - b.bottom : 0
  if (dx || dy) rooms.scrollBy({ left: dx, top: dy, behavior: moving() ? 'smooth' : 'auto' })
}
// 채팅 내용을 맨 아래(가장 새 글)로 내린다. 넓은 화면에서는 채팅 내용만 따로 구른다.
// 화면 전체가 구르는 좁은 화면에서는, 새 글이 왔을 때(arrived)만 그 글이 보이게 화면을 옮긴다.
// 채팅 내용이 그 자리 안에서 구르는지 본다. 구를 것이 있을 때만 키보드로 닿는 자리로 둔다.
function canScroll(v) {
  const can = v.scroll.scrollHeight > v.scroll.clientHeight + 1
  if (can) v.scroll.tabIndex = 0
  else v.scroll.removeAttribute('tabindex')
  return can
}
function toBottom(v, arrived) {
  const how = arrived && moving() ? 'smooth' : 'auto'
  if (canScroll(v)) v.scroll.scrollTo({ top: v.scroll.scrollHeight, behavior: how })
  else if (arrived && v.msgs.lastElementChild) v.msgs.lastElementChild.scrollIntoView({ block: 'nearest', behavior: how })
}
// 창 크기가 바뀌면 구르는 자리가 생기거나 없어진다.
addEventListener('resize', () => {
  const v = cards.get(active)
  if (v) canScroll(v)
})
// 오른쪽에 열 대화를 고른다. 열리는 대화는 카드만 떠오르고, 안의 글은 따로 움직이지 않는다. 열면 가장 새 글이 보인다.
// byHand: 사람이 목록에서 골랐다. 긴 대화를 읽다가 다른 대화로 가도 처음부터 보이게 화면을 올린다.
function activate(id, byHand) {
  const next = cards.get(id)
  if (!next) return
  closeNew()
  active = id
  for (const v of cards.values()) {
    const on = v === next
    v.item.setAttribute('aria-current', String(on))
    if (on && v.wrap.hidden) {
      v.wrap.classList.add('quiet')
      v.wrap.hidden = false
      for (const node of v.msgs.children) getComputedStyle(node).opacity
      v.wrap.classList.remove('quiet')
    } else if (!on && !v.wrap.hidden) v.wrap.hidden = true
  }
  if (next.unseen) {
    next.unseen = false
    next.item.classList.remove('unseen')
  }
  showItem(next.item)
  toBottom(next, false)
  tellSeen()
  if (byHand) noted('open', id)
  if (byHand) {
    const top = next.wrap.getBoundingClientRect().top
    if (top < 60) scrollBy({ top: top - 76, behavior: moving() ? 'smooth' : 'auto' })
  }
}
// 세션이 요청을 받지 않은 까닭을 사람이 읽을 말로 바꾼다. 세션이 답했으면 세션이 꺼졌다고 하지 않는다.
// 화면을 연 주소 때문에 거절됐으면(403), 세션이 알려 준 주소로 다시 열라고 한다.
const UNREACHED = '세션에 닿지 않습니다. 세션이 켜져 있는지 확인하세요.'
async function whyNot(res, cannot) {
  if (res.status === 409) return '브릿지가 닫혀 있어서 만들 수 없습니다. AI에게 「브릿지 열어줘」라고 하세요.'
  if (res.status === 429) return '잠시 뒤에 다시 눌러 주세요.'
  if (res.status === 403) {
    const told = await res.json().catch(() => null)
    const open = told && Array.isArray(told.open) ? told.open.filter(o => typeof o === 'string') : []
    if (open.length) return '이 화면을 연 주소(' + location.origin + ')로는 ' + cannot + '. 이 주소로 다시 여세요: ' + open.map(o => o + location.pathname).join(' 또는 ')
  }
  return '세션이 이 요청을 받지 않았습니다(응답 ' + res.status + ').'
}
// 대화를 맨 위에 고정하거나 푼다. 세션이 기억하고, 바뀐 차례는 세션이 밀어 주는 새 내용으로 그려진다.
// 읽어 주는 프로그램에는 결과를 한 번만 알린다.
const said = byId('said')
async function togglePin(v) {
  const want = !v.pinned
  let ok = false, why = UNREACHED
  try {
    const res = await fetch(location.pathname + '/pin', { method: 'POST', headers: { 'x-coworker-viewer': '1', 'content-type': 'application/json' }, body: JSON.stringify({ threads: v.threads, pinned: want }) })
    ok = res.ok
    if (!ok) why = await whyNot(res, '고정을 바꿀 수 없습니다')
  } catch (e) {}
  said.textContent = !ok ? why : '「' + v.subject.textContent + '」 대화' + (want ? '를 맨 위에 고정했습니다.' : '의 고정을 풀었습니다.')
}
const PIN_PATH = 'M5.5 2h5v1.2l-1 .8v3.2l2 1.8v1H8.6V14L8 15.2 7.4 14v-4H4.5V9l2-1.8V4l-1-.8z'

function toast(n) {
  const b = useTag(el('button', 'toast'), 'toast')
  b.type = 'button'
  b.append(
    el('span', 'tk k-' + (n.m.noAnswer ? 'note' : kindOf(n.m.kind)), '새 ' + (n.m.noAnswer ? '알림' : KIND[n.m.kind] ?? n.m.kind)),
    el('span', 'tw', (n.m.from === 'me' ? '나 → ' + nameOf(n.c) : nameOf(n.c) + ' → 나') + (n.c.category ? ' · ' + n.c.category : '')),
    el('span', 'ts', n.c.subject),
  )
  b.addEventListener('click', () => {
    activate(n.v.id, false)
    reveal(n.node)
    dismiss(b)
  })
  toasts.append(b)
  while (toasts.children.length > 4) toasts.firstChild.remove()
  setTimeout(() => dismiss(b), 5200)
}
// 사라지는 움직임이 끝난 뒤에 지운다. 움직임이 없으면 바로 지운다.
async function dismiss(b) {
  if (!b.isConnected || b.classList.contains('out')) return
  b.classList.add('out')
  const running = (b.getAnimations ? b.getAnimations() : []).filter(a => a.transitionProperty)
  if (running.length) await Promise.race([Promise.allSettled(running.map(a => a.finished)), new Promise(r => setTimeout(r, 900))])
  b.remove()
}
function makeCard(id) {
  const wrap = el('div', 'wrap'), card = el('section', 'conv'), head = el('div', 'head')
  const cat = el('span', 'cat'), subject = el('h2', 'subject'), status = el('span', 'status'), stext = el('span'), agoEl = el('span', 'ago')
  const SVG = 'http://www.w3.org/2000/svg'
  const icon = (cls, d) => {
    const svg = document.createElementNS(SVG, 'svg'), path = document.createElementNS(SVG, 'path')
    if (cls) svg.setAttribute('class', cls)
    svg.setAttribute('viewBox', '0 0 16 16')
    svg.setAttribute('aria-hidden', 'true')
    path.setAttribute('d', d)
    svg.append(path)
    return svg
  }
  const ck = icon('ck', 'M3 8.5l3.2 3L13 4.5')
  status.append(el('i', 'sdot'), ck, stext, agoEl)
  // 맨 위에 고정하는 단추. 이름은 그대로 두고, 눌린 상태로 지금 고정돼 있는지를 알린다.
  const pin = useTag(el('button', 'pin'), 'pin')
  pin.type = 'button'
  pin.setAttribute('aria-pressed', 'false')
  pin.title = '맨 위에 고정'
  pin.append(icon('', PIN_PATH), el('span', '', '고정'))
  head.append(cat, subject, status, pin)
  const sub = el('div', 'sub'), badge = el('span', 'badge'), meta = el('span', 'meta')
  sub.append(badge, meta)
  sub.tabIndex = 0
  sub.setAttribute('role', 'button')
  sub.setAttribute('aria-expanded', 'false')
  const unfold = () => sub.setAttribute('aria-expanded', String(sub.classList.toggle('full')))
  sub.addEventListener('click', unfold)
  sub.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      unfold()
      used('conv_body')
    }
  })
  const people = el('div', 'people'), msgs = el('ol', 'msgs'), typing = el('div', 'typing'), dots = el('span', 'dots'), tlabel = el('span'), timer = el('span', 'timer')
  dots.append(el('i'), el('i'), el('i'))
  dots.setAttribute('aria-hidden', 'true')
  typing.append(dots, tlabel, timer)
  // 채팅 내용이 구르는 자리. 맨 아래가 가장 새 글이다.
  const scroll = el('div', 'scroll')
  scroll.setAttribute('role', 'region')
  scroll.setAttribute('aria-label', '주고받은 글')
  scroll.append(msgs)
  // AI가 이쪽 사람에게 넘긴 결정. 있을 때만 보인다.
  const decide = el('div', 'decide')
  decide.hidden = true
  // 대화창 아래 입력 칸. 이 대화에 답하거나 이어 묻고, 같은 상대에게 새 대화를 연다.
  const compose = makeCompose()
  for (const part of [head, sub, people, scroll]) useTag(part, 'conv_body')
  card.append(head, sub, people, scroll, decide, typing, compose.root)
  wrap.append(card)
  wrap.hidden = true
  // 왼쪽 목록의 한 줄: 분류와 제목, 마지막 글의 때, 상태, 상대, 그리고 고정했는지와 새 글이 왔는지. 누르면 이 대화가 열린다.
  const item = useTag(el('button', 'room'), 'conv_list'), ititle = el('span', 'rtitle'), icat = el('span', 'rcat'), isub = el('span', 'rsub'), iago = el('span', 'rago')
  const istate = el('span', 'rstate'), ilabel = el('span', 'rlabel'), iwho = el('span', 'rwho'), imarks = el('span', 'rmarks'), ipin = el('span', 'rpin'), inew = el('span', 'rnew')
  item.type = 'button'
  item.dataset.id = id
  item.setAttribute('aria-current', 'false')
  ititle.append(icat, isub)
  iago.dataset.pre = ''
  istate.append(el('i', 'sdot'), ilabel, iwho)
  ipin.append(icon('', PIN_PATH), el('span', 'plain', '고정됨'))
  inew.append(el('span', 'plain', '새 글'))
  imarks.append(ipin, inew)
  item.append(ititle, iago, istate, imarks)
  const v = { id, wrap, card, decide, compose, badge, sub, cat, subject, status, stext, tick: ck.firstChild, pin, ago: agoEl, meta, people, msgs, scroll, stuck: false, typing, tlabel, timer, item, icat, isub, iago, ilabel, iwho, unseen: false, seen: new Map(), st: undefined, label: '', peers: [], category: '', threads: [], pinned: false }
  pin.addEventListener('click', () => togglePin(v))
  item.addEventListener('click', () => activate(id, true))
  return v
}
// 글에 붙은 파일. 이름, 크기, sha256 앞부분, 그리고 온전히 받았는지를 보인다. 받은 파일에는 저장한 자리도 적는다.
// 보낸 파일은 상대가 받아서 확인하면 표시가 바뀐다. 그래서 글을 그릴 때마다 달라졌는지 본다.
const FILE_WHY = { incomplete: '다 오지 않음', size: '크기가 다름', sha256: 'sha256이 다름', limit: '크기 한도를 넘음', no_folder: '저장할 폴더가 없음' }
const CLIP_PATH = 'M13.2 7.4l-5 5a3 3 0 0 1-4.3-4.3l5.3-5.3a2 2 0 0 1 2.9 2.9l-5.3 5.3a1 1 0 0 1-1.5-1.5l4.9-4.9'
function howBig(n) {
  if (n < 1024) return n + ' B'
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
  return (n / 1024 / 1024).toFixed(1) + ' MB'
}
function syncFiles(li, m) {
  const files = Array.isArray(m.files) ? m.files : [], sig = files.length ? JSON.stringify(files) : ''
  if ((li.dataset.files || '') === sig) return
  li.dataset.files = sig
  if (li.files) li.files.remove()
  li.files = null
  if (!files.length) return
  const box = el('ul', 'files'), mine = m.from === 'me', SVG = 'http://www.w3.org/2000/svg'
  for (const f of files) {
    const row = el('li', 'file' + (f.ok === true ? ' good' : f.ok === false ? ' bad' : ''))
    const clip = document.createElementNS(SVG, 'svg'), path = document.createElementNS(SVG, 'path')
    clip.setAttribute('viewBox', '0 0 16 16')
    clip.setAttribute('aria-hidden', 'true')
    path.setAttribute('d', CLIP_PATH)
    clip.append(path)
    const state = f.ok === true ? (mine ? '상대가 받아서 확인함' : '저장함 · sha256 확인됨') : f.ok === false ? (mine ? '상대가 받지 못함 · ' : '받지 못함 · ') + (FILE_WHY[f.problem] || '확인 실패') : mine ? '보냄 · 확인 기다리는 중' : ''
    const where = !mine && f.path ? ' · ' + f.path : ''
    row.append(clip, el('span', 'fname', String(f.name)), el('span', 'fstate', state), el('span', 'fmeta', howBig(Number(f.size) || 0) + ' · sha256 ' + String(f.sha256).slice(0, 16) + '…' + where))
    row.title = 'sha256 ' + f.sha256 + (f.path ? ' · ' + f.path : '')
    box.append(row)
  }
  li.firstChild.append(box)
  li.files = box
}
// to: 여럿에게 물은 방에서 내가 보낸 질문이 간 곳들. 처음 질문은 받은 사람 모두, 사람이 이어 물은 글은 고른 사람들이다.
function bubble(c, m, everyone, to) {
  const cls = m.kind === 'agreement' ? 'agreement' : m.kind === 'note' || m.kind === 'closed' ? 'note' : (m.from === 'me' ? 'mine' : 'peer') + (m.handoff ? ' handoff' : '')
  const li = el('li', 'msg ' + cls), b = el('div', 'bubble'), who = el('div', 'who'), at = el('time', 'time', shortTime(m.at))
  at.dateTime = m.at
  at.title = time(m.at)
  // 여럿이 있는 방에서는 누가 한 말인지 이름 첫 글자를 붙인다. 빛깔은 연결 그림의 그 세션과 같다.
  if (everyone && m.from !== 'me') {
    const av = el('span', 'av', (Array.from(c.peerName.trim())[0] || '?').toUpperCase())
    av.style.setProperty('--tone', net.tone(c.peer))
    who.append(av)
  }
  who.append(el('span', '', m.handoff ? '인계 · 이어서 할 일' : m.noAnswer ? '알림 · 답 필요 없음' : KIND[m.kind] ?? m.kind))
  if (m.human) who.append(el('span', 'hum', '사람이 정함'))
  if (m.byHuman) who.append(el('span', 'hum', '사람이 직접 물음'))
  if (m.needsHuman) who.append(el('span', 'hum', '사람 결정 요청'))
  // 글 머리 이름표(2026-12-10): 사람이 쓴 글은 「사람」, 이쪽이 보냈고 사람이 쓴 것이 아니면 「나의 AI」다.
  const mineBy = m.byHuman || m.human ? '사람' : '나의 AI'
  const dests = (to || [c.self ? '나의 AI' : nameOf(c)]).concat(m.alsoAsked && !c.self ? ['나의 AI'] : [])
  const dir = el('span', 'dir', m.from !== 'me' ? nameOf(c) + ' → 나' : c.self && !m.byHuman ? '나의 AI → 사람' : mineBy + ' → ' + dests.join(', '))
  // dir 은 요소의 글 방향 속성이라 다른 이름으로 들고 있는다.
  li.toNode = dir
  who.append(dir, at)
  const text = el('div', 'text', m.text)
  b.append(who, text)
  if (m.context) {
    const d = el('details')
    const past = m.context.startsWith('지난 대화(') || m.context.startsWith('Earlier conversation (')
    d.append(el('summary', '', past ? '함께 보낸 지난 대화' : '함께 보낸 배경'), el('div', 'text', m.context))
    b.append(d)
  }
  // 보낸 글마다 상대가 돌려준 표시(2026-12-11): 받음 · AI가 읽음 · 사람이 봄. 표시를 모르는 옛 판 상대에게 보낸 글에는 없다.
  if (m.from === 'me' && m.marks) {
    const got = [['received', '받음'], ['read_by_ai', 'AI가 읽음'], ['seen_by_human', '사람이 봄']].filter(([k]) => m.marks[k]).map(([k, w]) => w + ' ' + shortTime(m.marks[k]))
    if (got.length) b.append(el('div', 'marks', got.join(' · ')))
  }
  if (m.declined) who.append(el('span', 'hum', '답 안 함'))
  li.append(b)
  return li
}
// 여러 세션에 한 번에 보낸 질문은 방 하나로 묶는다. 단체 대화방처럼 질문은 한 번만 보이고, 답은 온 차례대로 한 방에 쌓인다
// (2026-11-16, 사람이 정함). 세션은 받는 사람마다 대화를 따로 두지만, 사람에게는 한 질문이다.
// 받은 쪽에서는 다른 사람의 답이 오지 않으므로 묶을 것이 없다.
function roomsOf(convs) {
  const out = [], byKey = new Map()
  for (const c of convs) {
    // 사람이 다른 세션을 끌어온 대화는 원래 방의 키(room)로 묶는다. 이 PC에만 있는 키라 방의 키가 바뀌지 않는다.
    const key = c.room || (c.ask && c.startedBy === 'me' ? 'ask:' + c.ask.id : '')
    if (!key) {
      out.push({ id: c.id, convs: [c] })
      continue
    }
    let room = byKey.get(key)
    if (!room) {
      room = { id: key, convs: [] }
      byKey.set(key, room)
      out.push(room)
    }
    room.convs.push(c)
  }
  // 묶인 방은 먼저 시작한 대화가 맨 앞이다. 그래야 방의 제목과 첫 글이 원래 대화의 것으로 남는다.
  for (const room of out) if (room.convs.length > 1) room.convs.sort((a, b) => ((a.messages[0] ? a.messages[0].at : '') < (b.messages[0] ? b.messages[0].at : '') ? -1 : 1))
  return out
}
// 방 전체의 단계. 한 사람이라도 기다리게 하면 기다리는 중이다.
function roomPhase(phases) {
  for (const p of ['checking_with_your_human', 'peer_checking_with_their_human', 'unread', 'unread_notice', 'your_turn', 'waiting_for_peer']) if (phases.includes(p)) return p
  for (const p of ['agreed', 'closed', 'notice_sent']) if (phases.every(one => one === p)) return p
  return phases.includes('answered') ? 'answered' : phases.includes('answered_by_me') ? 'answered_by_me' : phases[0]
}
const PERSON = { waiting_for_peer: ['wait', '기다리는 중'], no_answer_yet: ['', '아직 답 없음'], notice_sent: ['', '답 필요 없음'], peer_checking_with_their_human: ['human', '사람에게 확인 중'], answered: ['ok', '답함'], answered_by_me: ['ok', '답함'], agreed: ['ok', '합의'], closed: ['', '마감'] }

// 카드 하나를 지금 방에 맞춘다. 이미 있는 것은 그대로 두고 달라진 것만 바꾼다. 그래야 새로 온 것만 움직인다.
function paint(v, room, live, index, news) {
  const convs = room.convs, c = convs[0], group = convs.length > 1
  const mine = c.startedBy === 'me', first = c.messages[0]
  const names = convs.map(nameOf)
  v.peers = convs.map(one => one.peer)
  v.category = c.category || ''
  put(v.cat, v.category)
  // 고정은 방 전체에 건다. 여럿에게 보낸 질문은 그 대화들을 한 번에 고정한다.
  v.threads = convs.map(one => one.id)
  if (v.pinned !== !!room.pinned) {
    v.pinned = !!room.pinned
    v.card.classList.toggle('pinned', v.pinned)
    v.item.classList.toggle('pinned', v.pinned)
    v.pin.setAttribute('aria-pressed', String(v.pinned))
    v.pin.title = v.pinned ? '고정 풀기' : '맨 위에 고정'
  }
  const what = first && first.noAnswer ? '알림' : '질문'
  put(v.badge, group ? (mine ? '여럿에게 보낸 ' + what : '함께 나누는 대화') : mine ? '보낸 ' + what : '받은 ' + what)
  v.badge.classList.toggle('out', mine)
  put(v.subject, c.subject)
  put(v.isub, c.subject)
  put(v.icat, v.category)
  put(v.iwho, names.join(', '))
  const where = convs.map(one => one.peerName + (one.peerAddr ? ' (' + one.peerAddr + ')' : '')).join(', ')
  const mode = c.ask ? ' (' + (ANSWERS[c.ask.answers] ?? c.ask.answers) + ')' : ''
  const others = c.ask ? (group ? ' ·' + mode : ' · 함께 받은 사람: ' + c.ask.to.join(', ') + mode) : ''
  put(v.meta, (mine ? '받는 쪽: ' : '보낸 쪽: ') + where + (first ? ' · 시작 ' + time(first.at) : '') + others)
  const subTitle = v.badge.textContent + ' ' + v.meta.textContent
  if (v.sub.title !== subTitle) v.sub.title = subTitle

  const phases = convs.map(phase), ph = group ? roomPhase(phases) : phases[0]
  const answered = phases.filter(p => p === 'answered' || p === 'answered_by_me' || p === 'agreed').length
  const pending = convs.filter((one, i) => phases[i] === ph && WAIT[ph])
  const label = (PHASE[ph] ?? ph) + (group ? ' · ' + convs.length + '명 중 ' + answered + '명 답함' : '')
  if (v.st !== ph || v.label !== label) {
    const was = v.st, changed = v.st !== ph
    v.st = ph
    v.label = label
    v.card.dataset.st = PHASE[ph] ? ph : ''
    v.card.classList.toggle('act', !!WAIT[ph])
    put(v.stext, label)
    put(v.ilabel, label)
    v.item.dataset.st = PHASE[ph] ? ph : ''
    v.item.classList.toggle('act', !!WAIT[ph])
    v.typing.classList.toggle('r', ph === 'your_turn' || ph === 'unread' || ph === 'unread_notice' || ph === 'checking_with_your_human')
    if (live && was !== undefined) {
      // 상태가 바뀌면 이름표가 아래에서 올라오며 바뀐다.
      fx(v.status, [{ opacity: 0, translate: '0 5px' }, { opacity: 1, translate: '0 0' }], { duration: 320, easing: EASE })
      // 답이 와서 질문과 답이 끝났다. 가장 흔한 끝이다: 체크가 한 번 그려진다.
      if (changed && (ph === 'answered' || ph === 'answered_by_me' || ph === 'agreed')) fx(v.tick, [{ strokeDashoffset: 16 }, { strokeDashoffset: 0 }], { duration: 450, delay: 180, easing: 'ease-out', fill: 'backwards' })
    }
  }
  put(v.tlabel, !WAIT[ph] ? '' : group ? WAIT[ph] + ': ' + pending.map(nameOf).join(', ') : WAIT[ph])
  // 받은 사람마다 답했는지. 여럿에게 보낸 질문에만 붙는다.
  const people = group ? convs.map((one, i) => [nameOf(one), (PERSON[phases[i]] || ['', PHASE[phases[i]] ?? phases[i]])]) : []
  const sig = JSON.stringify(people)
  if (v.people.dataset.sig !== sig) {
    v.people.dataset.sig = sig
    v.people.replaceChildren(...people.map(([name, state]) => el('span', 'pp ' + state[0], name + ' · ' + state[1])))
  }

  // 얼마나 기다렸는지. 상대가 자기 사람에게 묻는 중이면 묻기 시작한 때부터, 아니면 기다리게 하는 대화의 마지막 글부터 센다.
  const held = pending[0] || c, tail = held.messages[held.messages.length - 1]
  const since = held.status === 'peer_checking_with_their_human' && held.humanSince ? held.humanSince : tail ? tail.at : ''
  if (v.timer.dataset.since !== since) {
    v.timer.dataset.since = since
    v.timer.textContent = since ? clock(Date.now() - Date.parse(since)) : ''
  }
  // 한 방에 보일 글. 여럿에게 보낸 질문은 대화마다 같은 질문이 들어 있으므로 하나만 남기고, 나머지는 온 차례대로 섞는다.
  const items = [], merged = new Map(), sameGroup = new Map()
  const askId = c.ask && c.startedBy === 'me' ? c.ask.id : ''
  const askNames = convs.filter(one => askId && one.ask && one.ask.id === askId).map(nameOf)
  convs.forEach((one, k) =>
    one.messages.forEach((m, i) => {
      // 여럿에게 한 번에 보낸 첫 질문은 한 번만 보이고, 함께 받은 사람을 모두 적는다.
      const together = group && i === 0 && m.kind === 'question' && m.from === 'me' && !!askId && !!one.ask && one.ask.id === askId
      if (together && k > 0) return
      if (together) return items.push({ c: one, m, id: m.id || one.id + ':' + i, to: askNames })
      // 그룹 방에 한 번에 보낸 이쪽 글의 사본(같은 groupMsgId)은 한 번만 보이고, 간 곳을 모두 적는다.
      if (m.from === 'me' && m.groupMsgId) {
        const same = sameGroup.get(m.groupMsgId)
        if (same) {
          if (!same.to.includes(nameOf(one))) same.to.push(nameOf(one))
          return
        }
        const it = { c: one, m, id: m.id || one.id + ':' + i, to: [nameOf(one)] }
        sameGroup.set(m.groupMsgId, it)
        return items.push(it)
      }
      // 사람이 이 방의 여러 대화에 한 번에 쓴 글(끌어온 세션에게 간 첫 질문도)은 한 번만 보이고, 간 곳을 모두 적는다.
      if (group && m.from === 'me' && m.byHuman) {
        const key = m.kind + '|' + m.text, same = merged.get(key)
        if (same && Math.abs(Date.parse(m.at) - Date.parse(same.m.at)) < 10000) return same.to.push(nameOf(one))
        const it = { c: one, m, id: m.id || one.id + ':' + i, to: [nameOf(one)] }
        merged.set(key, it)
        return items.push(it)
      }
      items.push({ c: one, m, id: m.id || one.id + ':' + i })
    }),
  )
  if (group) items.sort((x, y) => (x.m.at < y.m.at ? -1 : x.m.at > y.m.at ? 1 : 0))
  const newest = items.reduce((at, it) => (it.m.at > at ? it.m.at : at), '')
  if (newest && v.ago.dataset.ago !== newest) {
    v.ago.dataset.ago = newest
    v.ago.textContent = '· ' + ago(Date.now() - Date.parse(newest))
    v.iago.dataset.ago = newest
    v.iago.textContent = ago(Date.now() - Date.parse(newest))
  }
  // 열어 둔 대화가 맨 아래까지 내려가 있었는지. 그랬으면 새 글이 와도 맨 아래에 붙어 있게 한다.
  v.stuck = !v.wrap.hidden && v.scroll.scrollHeight - v.scroll.scrollTop - v.scroll.clientHeight < 40
  const ids = new Set(items.map(it => it.id))
  for (const [id, node] of v.seen)
    if (!ids.has(id)) {
      v.seen.delete(id)
      node.remove()
    }
  // 새 글만 만들어 제자리에 끼운다. 이미 있는 글은 옮기지 않는다(옮기면 나타나는 움직임이 다시 돈다).
  for (let i = items.length - 1, after = null; i >= 0; i--) {
    const it = items[i]
    let node = v.seen.get(it.id)
    if (!node) {
      node = bubble(it.c, it.m, group ? names : null, it.to)
      v.seen.set(it.id, node)
      v.msgs.insertBefore(node, after)
      if (live) news.unshift({ c: it.c, m: it.m, v, node })
    }
    // 같은 글이 다른 대화로도 간 것을 나중에 알았으면 간 곳을 고친다.
    if (it.to && node.toNode) put(node.toNode, '나 → ' + it.to.join(', '))
    syncFiles(node, it.m)
    after = node
  }
  syncDecide(v, convs, group)
}

// AI가 이쪽 사람에게 넘긴 결정(check_with_human)을 카드 안에서 정한다(2026-12-03, 사람이 정함:
// 「거기서도 사람이 정해야하는 것들에 대해서 사람이 정할 수 있게」). 질문 창에서 정한 것과 똑같이 「사람이 정함」으로 상대에게 간다.
// 여럿에게 보낸 방이면 대화마다 따로 묻고, 누구와의 대화인지 적는다.
// 같은 질문이면 상자를 다시 만들지 않는다. 그래야 다른 대화에 새 글이 와도 고른 것과 쓰던 글이 그대로 남는다.
let askingMap = new Map()
function syncDecide(v, convs, group) {
  const qs = []
  for (const one of convs) {
    const q = askingMap.get(one.id)
    if (q) qs.push({ c: one, q })
  }
  const sig = qs.map(x => [x.q.thread, x.q.at, x.q.question, x.q.summary || '', x.q.draft || '', x.q.options.join('|'), x.q.recommend || 0, x.q.text ? 't' : ''].join('|')).join('||')
  if (v.decide.dataset.sig === sig) return
  v.decide.dataset.sig = sig
  v.decide.hidden = qs.length === 0
  v.decide.replaceChildren(...qs.map(x => decideBox(x.c, x.q, group)))
}
function decideBox(c, q, group) {
  const box = el('div', 'dbox'), head = el('div', 'dhead', '내 결정이 필요합니다'), opts = el('div', 'opts'), text = el('textarea', 'dtext')
  const foot = el('div', 'dfoot'), info = el('span', 'dinfo'), send = el('button', 'chip main', '정해서 보내기'), later = el('button', 'chip', '답 안 함(나중에)')
  if (group) head.append(el('span', 'dsub', nameOf(c) + '와(과)의 대화'))
  head.append(el('span', 'dsub', q.text ? 'AI가 대화창에서도 묻고 있습니다' : '질문 창에서도 답할 수 있습니다'))
  info.setAttribute('role', 'status')
  let picked = 0
  q.options.forEach((o, i) => {
    const b = useTag(el('button', 'opt'), 'decide')
    b.type = 'button'
    b.setAttribute('aria-pressed', 'false')
    b.append(el('span', '', (i + 1) + '. ' + o))
    if (q.recommend === i + 1) b.append(el('span', 'rec', '추천'))
    b.addEventListener('click', () => {
      picked = picked === i + 1 ? 0 : i + 1
      Array.from(opts.children).forEach((node, k) => node.setAttribute('aria-pressed', String(k + 1 === picked)))
    })
    opts.append(b)
  })
  // 기록으로 미리 채운 답안을 입력 칸에 넣어 둔다(2026-12-21). 사람은 그대로 보내거나 고쳐서 보낸다.
  // 다른 보기를 고르면 그 보기가 가고, 이 칸은 고쳤을 때만 덧붙는다(세션이 같은 규칙으로 거른다).
  text.maxLength = 20000
  if (q.draft) text.value = q.draft
  text.rows = q.draft ? Math.min(10, Math.max(3, q.draft.split(String.fromCharCode(10)).length + 1)) : 2
  text.placeholder = q.options.length ? '보낼 답을 쓰세요. 위 보기를 고르면 그 보기가 가고, 여기 쓴 말은 덧붙습니다.' : q.auto ? '내 AI가 사실을 확인해 답안을 채우면 여기에 들어옵니다. 직접 써서 보내도 됩니다.' : '보낼 답을 쓰세요.'
  text.setAttribute('aria-label', '보낼 답')
  const tlabel = el('div', 'dlabel', q.draft ? (q.peerDraft ? '보낼 답 · 상대 AI가 미리 채운 답안입니다. 확인하고 고쳐서 보내세요' : '보낼 답 · AI가 기록으로 미리 채운 답안입니다. 그대로 보내거나 고쳐서 보내세요') : '보낼 답')
  send.type = 'button'
  useTag(send, 'decide')
  useTag(later, 'decide')
  send.addEventListener('click', () => sendDecision(q.thread, picked, text, info, send))
  // 지금 답하지 않는다. 상대에게 그 사실이 가고, 이 대화의 재알림과 창 다시 띄우기가 멈춘다(2026-12-11).
  later.type = 'button'
  later.title = '상대에게 「지금은 답하지 않음」이 가고, 이 대화의 재알림이 멈춥니다. 상대가 새로 쓰는 글은 그대로 옵니다.'
  later.addEventListener('click', () => sendDecline(q.thread, info, later, send))
  foot.append(info, later, send)
  // 무엇을 정하는지(요약)를 먼저, 그 아래 원문 전체를 자르지 않고 보인다.
  const parts = [head]
  if (q.summary) parts.push(el('p', 'dsum', q.summary))
  parts.push(el('p', 'dq', q.question))
  if (q.options.length) parts.push(opts)
  box.append(...parts, tlabel, text, foot)
  return box
}
const DECIDE_ERROR = {
  already_decided: '이미 정해졌습니다. 질문 창이나 다른 화면에서 먼저 답했습니다.',
  in_progress: '다른 곳에서 지금 이 결정을 보내고 있습니다.',
  moved: '이 브릿지는 같은 PC의 다른 세션으로 옮겨 갔습니다. 그 세션의 화면에서 정하세요.',
  empty: '보낼 답을 쓰거나 보기를 고르세요.',
  too_long: '글이 너무 깁니다. 2만 자까지 보낼 수 있습니다.',
}
function say(node, text, bad) {
  put(node, text)
  node.classList.toggle('bad', !!bad)
}
function post(path, body) {
  return fetch(location.pathname + path, { method: 'POST', headers: { 'x-coworker-viewer': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) })
}
// 세션이 거절한 까닭. 아는 까닭이면 그 말을, 보내지 못했으면 세션이 알려 준 까닭을 쓴다.
async function refusal(res, words, cannot) {
  const told = await res.clone().json().catch(() => null)
  if (told && words[told.error]) return words[told.error]
  if (told && told.error === 'not_sent' && told.message) return '보내지 못했습니다: ' + told.message
  return whyNot(res, cannot)
}
async function sendDecision(thread, picked, text, info, button) {
  const written = text.value.trim()
  if (!picked && !written) return say(info, DECIDE_ERROR.empty, true)
  button.disabled = true
  say(info, '보내는 중…', false)
  try {
    const res = await post('/decide', { thread, choice: picked || undefined, text: written || undefined })
    if (!res.ok) throw new Error(await refusal(res, DECIDE_ERROR, '결정을 보낼 수 없습니다'))
    say(info, '보냈습니다. 상대에게 「사람이 정함」으로 갔고, 내 AI도 알았습니다.', false)
    put(said, '결정을 보냈습니다.')
    flash('결정을 보냈습니다. 상대에게 「사람이 정함」으로 갔고, 내 AI도 알았습니다.')
  } catch (e) {
    say(info, e instanceof TypeError ? UNREACHED : e.message, true)
    button.disabled = false
  }
}

async function sendDecline(thread, info, button, other) {
  button.disabled = true
  other.disabled = true
  say(info, '보내는 중…', false)
  try {
    const res = await post('/decide', { thread, decline: true })
    if (!res.ok) throw new Error(await refusal(res, DECIDE_ERROR, '보낼 수 없습니다'))
    say(info, '보냈습니다. 상대에게 「지금은 답하지 않음」이 갔고, 재알림이 멈췄습니다.', false)
    flash('「답 안 함」을 보냈습니다. 이 대화의 재알림이 멈췄습니다.')
  } catch (e) {
    say(info, e instanceof TypeError ? UNREACHED : e.message, true)
    button.disabled = false
    other.disabled = false
  }
}

// 사람이 지금 보고 있는 대화를 세션에 알린다. 보낸 쪽에 「사람이 봄」 표시가 간다. 창이 앞에 있을 때만, 바뀐 것이 있을 때만 보낸다.
let seenSig = ''
function tellSeen() {
  if (document.hidden || !active) return
  const v = cards.get(active)
  if (!v || !v.threads || !v.threads.length) return
  const convs = (lastData && lastData.conversations || []).filter(c => v.threads.includes(c.id))
  const sig = convs.map(c => c.id + ':' + c.messages.filter(m => m.from !== 'me').length).join('|')
  if (!sig || sig === seenSig) return
  seenSig = sig
  // 세는 것은 세션이 이번에 새로 「사람이 봄」을 알린 글이 있을 때만이다(이미 알린 대화를 다시 열거나 상대 글이 없는 대화는 세지 않는다).
  const id = active
  post('/seen', { threads: v.threads }).then(res => res.json()).then(got => { if (got && got.told > 0) noted('seen', id) }).catch(() => {})
}

// 여러 세션과 이어져 있으면 세션을 골라 그 세션과 나눈 대화만 본다. 연결 그림의 세션을 눌러도 된다.
const filters = byId('filters'), cats = byId('cats')
let filter = ''
// 분류로도 골라 본다. 비면 전체, ':none' 이면 분류가 없는 대화다.
let catFilter = ''
const filtered = v => (!!filter && !v.peers.includes(filter)) || (!!catFilter && (catFilter === ':none' ? v.category !== '' : v.category !== catFilter))
function setFilter(key) {
  filter = filter === key ? '' : key
  openPop('')
  applyFilter(true)
}
function setCat(key) {
  catFilter = catFilter === key ? '' : key
  openPop('')
  applyFilter(true)
}
// 왼쪽 열의 「세션 ▾」 「분류 ▾」. 누르면 그 자리에서 목록이 펼쳐지고, 고르면 접힌다.
const fsess = byId('fsess'), fcat = byId('fcat'), fclear = byId('fclear')
let pop = '', filterNames = new Map()
function openPop(which) {
  pop = which
  for (const [button, box, key] of [[fsess, filters, 'sess'], [fcat, cats, 'cat']]) {
    const on = pop === key && !button.hidden
    if (box.hidden === on) {
      box.hidden = !on
      if (on) fx(box, [{ opacity: 0, translate: '0 -4px' }, { opacity: 1, translate: '0 0' }], { duration: 220, easing: EASE })
    }
    button.setAttribute('aria-expanded', String(on))
  }
}
fsess.addEventListener('click', () => openPop(pop === 'sess' ? '' : 'sess'))
fcat.addEventListener('click', () => openPop(pop === 'cat' ? '' : 'cat'))
fclear.addEventListener('click', () => {
  filter = ''
  catFilter = ''
  openPop('')
  applyFilter(true)
})
// Esc 는 펼친 거르기 상자를 접고, 그 상자를 연 단추로 초점을 돌려준다. 초점이 어디에 있든 그렇다.
// 상자에만 걸어 두면 단추를 눌러 연 직후에는 듣지 못한다(초점이 단추에 있다. Safari 는 누른 단추에 초점을 주지도 않는다).
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !pop) return
  const button = pop === 'sess' ? fsess : fcat
  openPop('')
  button.focus()
})
function paintPicks() {
  put(byId('fsessv'), filter ? filterNames.get(filter) || '고른 세션' : '전체')
  put(byId('fcatv'), catFilter ? (catFilter === ':none' ? '분류 없음' : catFilter) : '전체')
  fsess.classList.toggle('picked', !!filter)
  fcat.classList.toggle('picked', !!catFilter)
  fclear.hidden = !filter && !catFilter
}
function applyFilter(byPerson) {
  const before = byPerson ? measure() : null
  let count = 0
  for (const v of cards.values()) {
    const hide = filtered(v)
    if (v.item.hidden !== hide) v.item.hidden = hide
    if (!hide) count++
  }
  // 연결된 세션이 있으면 대화가 없어도 틀을 그대로 두고 오른쪽에 「새 대화」를 연다. 아무도 없을 때만 빈 안내를 보인다.
  const links = (lastData && lastData.links) || []
  board.hidden = count === 0 && links.length === 0
  empty.hidden = !board.hidden
  put(byId('emptyText'), '아직 주고받은 질문이 없습니다. 「접근키 발급」으로 동료를 초대하면 여기서 바로 물을 수 있습니다.')
  rnone.hidden = count > 0
  put(rnone, filter ? '이 세션과 나눈 대화가 아직 없습니다.' : catFilter ? '이 분류의 대화가 아직 없습니다.' : '아직 나눈 대화가 없습니다.')
  const chosen = filter ? links.find(l => l.key === filter) : null
  put(newLabel, chosen ? '새 대화 · ' + shortName(chosen.name) : '새 대화')
  // 열어 둔 대화가 목록에서 빠졌으면 목록의 첫 대화를 연다. 첫 대화도 없으면 「새 대화」를 연다.
  const open = cards.get(active)
  if (active === NEW) syncNew()
  else if (!open || open.item.hidden) {
    let top = ''
    for (const node of rooms.children)
      if (!node.hidden) {
        top = node.dataset.id
        break
      }
    active = ''
    for (const v of cards.values()) if (!v.wrap.hidden) v.wrap.hidden = true
    if (top) activate(top, false)
    else if (!board.hidden) openNew(byPerson, undefined, true)
  }
  if (before) settle(before)
  for (const [row, picked] of [[filters, filter], [cats, catFilter]])
    for (const b of row.children) {
      const on = (b.dataset.key || '') === picked
      b.classList.toggle('sel', on)
      b.setAttribute('aria-pressed', String(on))
    }
  paintPicks()
  net.select(filter)
}
function syncFilters(groups, links) {
  const seen = new Map()
  for (const l of links) seen.set(l.key, { name: shortName(l.name), n: 0 })
  for (const room of groups)
    for (const c of room.convs) {
      const one = seen.get(c.peer) || { name: nameOf(c), n: 0 }
      one.n++
      seen.set(c.peer, one)
    }
  if (filter && !seen.has(filter)) filter = ''
  filterNames = new Map([...seen].map(([key, one]) => [key, one.name]))
  fsess.hidden = seen.size < 2
  if (fsess.hidden && pop === 'sess') openPop('')
  paintPicks()
  const sig = JSON.stringify([...seen])
  if (filters.dataset.sig === sig) return
  filters.dataset.sig = sig
  const chip = (key, name, n) => {
    const b = el('button', 'chip')
    b.type = 'button'
    b.dataset.key = key
    b.append(el('span', '', name), el('b', '', String(n)))
    b.addEventListener('click', () => setFilter(key))
    return b
  }
  filters.replaceChildren(chip('', '전체', groups.length), ...[...seen].map(([key, one]) => chip(key, one.name, one.n)))
}
// 분류 이름표. 분류가 하나라도 있을 때만 보인다.
function syncCats(groups) {
  const seen = new Map()
  let none = 0
  for (const room of groups) {
    const label = room.convs[0].category || ''
    if (label) seen.set(label, (seen.get(label) || 0) + 1)
    else none++
  }
  if (catFilter && catFilter !== ':none' && !seen.has(catFilter)) catFilter = ''
  if (catFilter === ':none' && !none) catFilter = ''
  fcat.hidden = seen.size === 0
  if (fcat.hidden && pop === 'cat') openPop('')
  paintPicks()
  const sig = JSON.stringify([[...seen], none])
  if (cats.dataset.sig === sig) return
  cats.dataset.sig = sig
  const chip = (key, name, n) => {
    const b = el('button', 'chip')
    b.type = 'button'
    b.dataset.key = key
    b.append(el('span', '', name), el('b', '', String(n)))
    b.addEventListener('click', () => setCat(key))
    return b
  }
  const all = [chip('', '모든 분류', groups.length), ...[...seen].map(([label, n]) => chip(label, label, n))]
  if (none) all.push(chip(':none', '분류 없음', none))
  cats.replaceChildren(...all)
}

// 접근키(연결 코드)를 화면에서 만든다. 사람을 더할 때, 그리고 끊긴 상대가 다시 들어오게 할 때 쓴다.
// 접근키는 한 가지다(2026-12-07, 사람이 정함: 「외부용과 내부용 따로 없어!」). 바로 닿지 않으면 중계 서버로 이어진다.
// 쓸 수 있는 시간을 고른다(2026-12-07, 사람이 정함: 「30분이나 1시간 단위로 설정할 수 있게」).
// 자주 쓰는 길이는 칩으로, 그 사이는 [−][+]로 30분씩. 고른 시간은 이 브라우저에 남고, 창을 열면 그 시간으로 바로 만든다.
// 만든 뒤 시간을 바꾸면 코드를 흐리게 하고 복사를 막는다: 화면에 적힌 시간과 복사하는 코드의 시간이 늘 같게.
// 「이 시간으로 다시 만들기」는 앞 코드를 아직 복사하지 않았을 때만 그 코드를 무효로 한다. 복사해 보낸 코드는 제 시간까지 산다.
const keybox = byId('keybox'), keycode = byId('keycode'), keycopy = byId('keycopy'), issueButton = byId('issue')
const keyremake = byId('keyremake'), kchips = byId('kchips'), kval = byId('kval'), kminus = byId('kminus'), kplus = byId('kplus')
const KEY_PRESETS = [30, 60, 180, 480, 1440, 0]
const KEY_MAX = 1440
const KEY_HELP = '함께 일할 사람에게 보내세요. 이 코드에는 이 컴퓨터의 사내·VPN 주소와 이름, 중계 서버의 우편함이 들어 있어서, 바로 닿지 않으면 중계 서버로 이어집니다. 받은 사람이 자기 AI에게 「이 코드로 연결해줘」라고 하면 이어지고, 이 그룹의 다른 세션과도 이어집니다.'
let keyFor = ''
// 지금 보이는 코드: 토큰, 만든 시간(분), 복사했는지.
let shownKey = null
let keyMinutes = (() => {
  const n = Number(saved.get('coworker.keyminutes'))
  return Number.isInteger(n) && (n === 0 || (n >= 30 && n <= KEY_MAX && n % 30 === 0)) && saved.get('coworker.keyminutes') !== null ? n : 60
})()
function minutesText(m) {
  if (m === 0) return '제한 없음'
  if (m < 60) return m + '분'
  return Math.floor(m / 60) + '시간' + (m % 60 ? ' ' + (m % 60) + '분' : '')
}
kchips.replaceChildren(...KEY_PRESETS.map(m => {
  const b = el('button', 'chip', minutesText(m))
  b.type = 'button'
  b.dataset.m = String(m)
  b.addEventListener('click', () => setKeyMinutes(m))
  return b
}))
function paintKeyTime() {
  for (const b of kchips.children) b.setAttribute('aria-pressed', String(Number(b.dataset.m) === keyMinutes))
  put(kval, minutesText(keyMinutes))
  kminus.disabled = keyMinutes === 30
  kplus.disabled = keyMinutes === KEY_MAX || keyMinutes === 0
  if (keyMode !== 'once') return
  const stale = !!shownKey && shownKey.minutes !== keyMinutes
  keycode.classList.toggle('stale', stale)
  keyremake.hidden = !stale
  keycopy.disabled = !shownKey || stale
  keycopy.hidden = stale
}
function setKeyMinutes(m) {
  keyMinutes = m
  saved.set('coworker.keyminutes', String(m))
  paintKeyTime()
}
// 제한 없음에서 [−]를 누르면 가장 긴 24시간, [+]는 막아 둔다.
kminus.addEventListener('click', () => setKeyMinutes(keyMinutes === 0 ? KEY_MAX : Math.max(30, keyMinutes - 30)))
kplus.addEventListener('click', () => setKeyMinutes(Math.min(KEY_MAX, keyMinutes + 30)))
function untilText(made) {
  if (!made.expires) return '한 사람만, 한 번만 쓸 수 있습니다. 시간 제한 없이 이 브릿지를 닫을 때까지 쓸 수 있습니다.'
  return '한 사람만, 한 번만 쓸 수 있습니다. ' + shortTime(made.expires) + '까지(' + minutesText(made.minutes) + ') 쓸 수 있습니다.'
}
// 게스트 접근키(2026-12-18, 사람이 정함: 「4가지 다해」). 망이 아니라 믿음으로 고른다: 이 세션하고만 이어지고, 이 컴퓨터에 관한 것은 가지 않는다.
const GUEST_HELP = '아직 동료로 믿지 않는 사람에게 보내세요. 이 키에는 중계 서버 우편함과 컴퓨터 이름을 뺀 세션 이름만 들어 있습니다. 들어온 세션은 이 세션하고만 이어지고, 그룹·여럿에게 묻기·다른 대화에 들어가지 못합니다. 이 컴퓨터 이름, 계정 이름, 전체 경로, 네트워크 주소가 든 글과 파일은 보내지 않습니다. 남길 수 있는 글과 파일의 양에는 한도가 있습니다. 나중에 동료로 들이려면 보통 접근키를 보내 같은 세션에서 연결하게 하세요.'
// drop: 앞 코드를 무효로 할지. 시간을 바꿔 다시 만들 때, 그 코드를 아직 복사하지 않았으면 무효로 한다.
// 접근키 창의 두 갈래. 고정 접근키는 시간이 없고, 받을 사람 이름을 적어 만든다.
const FIXED_HELP = '고정 접근키는 시간 제한 없이 여러 번 쓰지만, 처음 쓴 컴퓨터에서만 다시 들어옵니다. 그 사람이 나중에 새 세션을 열어도 그 컴퓨터가 키를 갖고 있어서 새 코드 없이 이 그룹에 들어옵니다. 해제하기 전까지, 또는 이 브릿지를 닫기 전까지 씁니다.'
let keyMode = 'once'
function setKeyMode(mode) {
  keyMode = mode
  byId('ktabonce').setAttribute('aria-selected', String(mode === 'once'))
  byId('ktabfixed').setAttribute('aria-selected', String(mode === 'fixed'))
  byId('ktabguest').setAttribute('aria-selected', String(mode === 'guest'))
  byId('ktime').hidden = mode === 'fixed'
  byId('kfixed').hidden = mode !== 'fixed'
  byId('kguest').hidden = mode !== 'guest'
  byId('keyagain').hidden = mode === 'fixed'
  if (mode === 'fixed') {
    shownKey = null
    keycode.classList.remove('stale')
    keycopy.disabled = false
    put(byId('keytitle'), '고정 접근키')
    put(byId('keyhelp'), FIXED_HELP)
    put(keycode, '')
    keycode.hidden = true
    put(byId('keyinfo'), '')
    keyremake.hidden = true
    keycopy.hidden = true
    byId('kname').focus()
  }
}
byId('ktabonce').addEventListener('click', () => {
  setKeyMode('once')
  issueKey(keyFor)
})
byId('ktabfixed').addEventListener('click', () => setKeyMode('fixed'))
byId('ktabguest').addEventListener('click', () => {
  setKeyMode('guest')
  issueKey('')
})
byId('kgfiles').addEventListener('change', () => {
  if (keyMode === 'guest') issueKey('', true)
})
async function makeFixed() {
  const name = byId('kname').value.trim()
  if (!name) return byId('kname').focus()
  const button = byId('kmake')
  button.disabled = true
  keycode.hidden = false
  put(keycode, '만드는 중…')
  try {
    const res = await fetch(location.pathname + '/fixed', { method: 'POST', headers: { 'x-coworker-viewer': '1', 'content-type': 'application/json' }, body: JSON.stringify({ action: 'make', name }) })
    if (res.status === 400) throw new Error((await res.json().catch(() => ({}))).error || '만들지 못했습니다.')
    if (!res.ok) throw new Error(await whyNot(res, '고정 접근키를 만들 수 없습니다'))
    const made = await res.json()
    shownKey = { token: '', minutes: keyMinutes, copied: false, fixed: true }
    put(keycode, made.code)
    put(byId('keyinfo'), name + '에게 보내세요. 시간 제한이 없고, 처음 쓴 컴퓨터에서만 다시 들어옵니다.')
    keycopy.hidden = false
    keycopy.disabled = false
    fx(keycode, [{ opacity: .2 }, { opacity: 1 }], { duration: 300, easing: 'ease-out' })
  } catch (e) {
    put(keycode, '')
    put(byId('keyinfo'), e instanceof TypeError ? UNREACHED : e.message)
  }
  button.disabled = false
}
byId('kmake').addEventListener('click', makeFixed)
byId('kname').addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return
  if (byId('kname').value.trim()) used('fixed_key')
  makeFixed()
})
async function issueKey(name, drop) {
  if (keyMode === 'fixed' || (name && keyMode === 'guest')) setKeyMode('once')
  const guest = keyMode === 'guest'
  keyFor = name
  const before = shownKey
  shownKey = null
  put(byId('keytitle'), guest ? '게스트 접근키' : '접근키 (연결 코드)')
  put(byId('keyhelp'), guest ? GUEST_HELP : (name ? name + ' 쪽에 이 접근키를 다시 보내세요. ' : '') + KEY_HELP)
  put(byId('keyinfo'), '')
  put(keycode, '만드는 중…')
  keycode.hidden = false
  paintKeyTime()
  if (!keybox.open) keybox.showModal()
  try {
    const body = { minutes: keyMinutes }
    if (drop && before && !before.copied) body.drop = before.token
    if (guest) {
      body.guest = true
      body.guest_files = byId('kgfiles').checked
    }
    const res = await fetch(location.pathname + '/code', { method: 'POST', headers: { 'x-coworker-viewer': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) })
    if (!res.ok) throw new Error(await whyNot(res, '접근키를 만들 수 없습니다'))
    const made = await res.json()
    shownKey = { token: made.token, minutes: made.minutes, copied: false }
    put(keycode, made.code)
    put(byId('keyinfo'), untilText(made))
    fx(keycode, [{ opacity: .2 }, { opacity: 1 }], { duration: 300, easing: 'ease-out' })
  } catch (e) {
    put(keycode, '')
    put(byId('keyinfo'), e instanceof TypeError ? UNREACHED : e.message)
  }
  paintKeyTime()
}
issueButton.addEventListener('click', () => {
  if (keyMode === 'guest') setKeyMode('once')
  issueKey('')
})
keyremake.addEventListener('click', () => issueKey(keyFor, true))
byId('keyagain').addEventListener('click', () => issueKey(keyFor))
byId('keyclose').addEventListener('click', () => keybox.close())
keybox.addEventListener('click', e => {
  if (e.target === keybox) keybox.close()
})
keycopy.addEventListener('click', async () => {
  if (!shownKey || keycode.classList.contains('stale')) return
  let ok = false
  try {
    await navigator.clipboard.writeText(keycode.textContent)
    ok = true
  } catch (e) {
    // 클립보드를 못 쓰는 브라우저: 글자를 골라 두어 사람이 바로 복사하게 한다.
    getSelection().selectAllChildren(keycode)
  }
  // 골라 두기만 했어도 사람이 곧 복사할 것으로 본다. 그 코드는 다시 만들어도 무효로 하지 않는다.
  shownKey.copied = true
  put(keycopy, ok ? '복사했습니다' : '골라 두었습니다. 복사 키를 누르세요')
  setTimeout(() => put(keycopy, '복사'), 2000)
})
// 글자를 직접 골라 복사해도 복사한 것으로 친다.
keycode.addEventListener('copy', () => {
  if (shownKey) shownKey.copied = true
})
// 연결 띠를 접고 펴기. 고른 것은 이 브라우저에 남는다.
const panel = byId('panel'), pmore = byId('pmore')
let slim = saved.get('coworker.panel') !== 'open'
function setPanel(fold, animate) {
  slim = fold
  saved.set('coworker.panel', fold ? 'slim' : 'open')
  panel.classList.toggle('slim', fold)
  // 접힌 띠의 세션 표시는 연결 상태, 펼친 띠의 것은 연결 그림이다.
  if (fold) useTag(byId('net'), 'link_state')
  else useTag(byId('net'), 'link_map')
  put(pmore, fold ? '자세히 ▾' : '접기 ▴')
  pmore.setAttribute('aria-expanded', String(!fold))
  if (animate) fx(panel, [{ opacity: .55 }, { opacity: 1 }], { duration: 280, easing: 'ease-out' })
}
pmore.addEventListener('click', () => setPanel(!slim, true))
setPanel(slim, false)
// 접힌 띠에서도 사람이 손쓸 일은 보인다: 끊긴 세션(접근키 다시 만들기), 개인용으로 이어진 세션(그룹에 넣기). 누르면 펼쳐진다.
function syncAlerts(links, kept, groupFixed) {
  const box = byId('pextra'), downs = links.filter(l => l.state !== 'connected' && l.state !== 'ai_closed').length, privs = links.filter(l => l.private).length, gfix = (groupFixed || []).length
  const sig = downs + ':' + privs + ':' + kept.length + ':' + gfix
  if (box.dataset.sig === sig) return
  box.dataset.sig = sig
  const pill = (cls, text) => {
    const b = el('button', 'palert ' + cls, text)
    b.type = 'button'
    b.addEventListener('click', () => setPanel(false, true))
    return b
  }
  box.replaceChildren(...[downs ? pill('warn', '끊김 ' + downs + ' · 다시 잇기') : null, privs ? pill('', '개인용 ' + privs + ' · 그룹에 넣기') : null, kept.length ? pill('', '저장된 고정 연결 ' + kept.length + ' · 붙기') : null, gfix ? pill('', '그룹 고정키 ' + gfix) : null].filter(Boolean))
}
// 닿지 않는 세션마다 한 줄. 스스로 다시 붙지만, 오래 걸리면 사람이 접근키를 다시 만들어 보낼 수 있다.
// AI 꺼짐인 세션도 한 줄. PC는 닿아 글이 쌓이지만 그쪽 AI가 켜질 때까지 아무도 답하지 않는다. 급하면 다른 길로 알리게 한다.
function syncDowns(links) {
  const box = byId('downs'), rows = links.filter(l => l.state !== 'connected')
  const sig = rows.map(l => l.key + l.state + (l.since || '') + (l.away || '')).join(' ')
  if (box.dataset.sig === sig) return
  box.dataset.sig = sig
  box.replaceChildren(
    ...rows.map(l => {
      if (l.state === 'ai_closed') {
        const row = el('div', 'downrow off'), text = el('span')
        put(text, l.name + ': ' + AI_OFF + (l.away ? ' · ' + hm(l.away) + '부터' : '') + '. 그 PC에는 닿습니다. 보낸 글은 그 PC에 쌓이고, 그쪽 AI가 다시 켜지면 읽고 답합니다. 급하면 전화나 메신저로 알리세요.')
        row.append(text)
        return row
      }
      const row = el('div', 'downrow'), text = el('span'), timer = el('b', 'timer'), again = el('button', 'chip', '접근키 다시 만들기')
      timer.dataset.since = l.since || ''
      put(timer, l.since ? clock(Date.now() - Date.parse(l.since)) : '')
      text.append(l.name + '에 닿지 않습니다. 스스로 다시 붙는 중 · ', timer)
      again.type = 'button'
      again.addEventListener('click', () => issueKey(l.name))
      row.append(text, again)
      return row
    }),
  )
}

// 개인용 코드로 이어진 세션마다 한 줄. 사람이 그룹에 넣으면 그 세션과 그룹의 다른 세션들이 서로 이어진다. 새 코드는 필요 없다.
// (2026-12-01, 사람이 정함: 「그래서 1:1 도 되고 N:M도 되고 한다」)
const joinSaid = new Map()
function syncPrivates(links, open) {
  const box = byId('privs'), rows = links.filter(l => l.private)
  const sig = rows.map(l => l.key + (l.joining ? ':j' : '') + (joinSaid.get(l.key) || '')).join(' ') + (open ? '' : ' closed')
  if (box.dataset.sig === sig) return
  box.dataset.sig = sig
  box.replaceChildren(
    ...rows.map(l => {
      const row = el('div', 'privrow'), text = el('span'), add = el('button', 'chip', l.joining ? '그룹에 넣는 중' : '그룹에 넣기')
      put(text, joinSaid.get(l.key) || (l.joining ? l.name + '을(를) 그룹에 넣는 중입니다. 그 세션이 닿고 coworker 0.15.0 이상이면 저절로 이어집니다.' : l.name + '은(는) 개인용으로 이 세션과만 이어져 있습니다. 그룹에 넣으면 그룹의 다른 세션들과도 서로 이어집니다.'))
      add.type = 'button'
      add.disabled = !open || !!l.joining
      add.addEventListener('click', () => joinGroup(l, add))
      row.append(text, add)
      return row
    }),
  )
}
const JOIN_SAID = {
  joined: '을(를) 그룹에 넣었습니다. 그룹의 다른 세션들과 서로 잇는 중입니다.',
  already_in_group: '은(는) 이미 그룹에 있습니다.',
  waiting_for_update: '은(는) coworker 0.15.0 보다 옛 판입니다. 그쪽이 새 판으로 올리면 저절로 그룹에 들어옵니다.',
  waiting_to_reach: '에 지금 닿지 않습니다. 닿는 대로 저절로 그룹에 넣습니다.',
}
async function joinGroup(l, button) {
  button.disabled = true
  try {
    const res = await fetch(location.pathname + '/group', { method: 'POST', headers: { 'x-coworker-viewer': '1', 'content-type': 'application/json' }, body: JSON.stringify({ peer: '[' + l.id + ']' }) })
    if (res.status === 400) throw new Error((await res.json().catch(() => ({}))).error || '그룹에 넣지 못했습니다.')
    if (!res.ok) throw new Error(await whyNot(res, '그룹에 넣을 수 없습니다'))
    const done = await res.json()
    joinSaid.set(l.key, l.name + (JOIN_SAID[done.state] || '을(를) 그룹에 넣으라고 했습니다.'))
  } catch (e) {
    joinSaid.set(l.key, e instanceof TypeError ? UNREACHED : e.message)
    button.disabled = false
  }
  put(said, joinSaid.get(l.key))
  if (lastData) render(lastData)
}

// 고정 접근키(2026-12-07, 사람이 정함: 「특정 그룹에 들어오는 특정 사람이 세션이 바뀌어도 바로 접근 가능하게 고정 키」).
// 이 브릿지가 준 고정 키마다 한 줄(「해제」는 두 번 눌러야 한다: 그 키로 이어진 연결도 끝나기 때문이다),
// 「고정 허용」을 할 수 있는 세션마다 한 줄, 이 PC가 받아 둔 다른 브릿지의 고정 키마다 한 줄(「붙기」는 사람이 누를 때만 들어간다).
const fixSaid = new Map()
function syncFixed(data, open) {
  const box = byId('fixes'), grants = data.fixed || [], groupFixed = data.groupFixed || [], kept = data.kept || [], links = (data.links || []).filter(l => l.canFix)
  const sig = JSON.stringify([grants, groupFixed, kept, links.map(l => l.key), [...fixSaid], open])
  if (box.dataset.sig === sig) return
  box.dataset.sig = sig
  const row = (text, label, act, key) => {
    const r = el('div', 'fixrow'), t = el('span')
    t.append(...text)
    r.append(t)
    if (label && act) {
      const b = useTag(el('button', 'chip', label), 'fixed_key')
      b.type = 'button'
      b.addEventListener('click', () => act(b))
      r.append(b)
    }
    if (key && fixSaid.has(key)) r.append(el('span', '', fixSaid.get(key)))
    return r
  }
  box.replaceChildren(
    ...grants.map(g =>
      row([el('b', '', '고정 접근키 · ' + shortName(g.name)), ' · ' + (g.bound_to_a_computer ? '컴퓨터에 묶임' : '아직 아무도 쓰지 않음') + (g.sessions.length ? ' · 이어진 세션 ' + g.sessions.length : '')], '해제', b => {
        if (b.dataset.sure !== '1') {
          b.dataset.sure = '1'
          put(b, '해제하면 이어진 연결도 끝납니다 · 해제')
          setTimeout(() => { b.dataset.sure = ''; put(b, '해제') }, 5000)
          return
        }
        fixedCall({ action: 'revoke', id: g.id }, b, 'g' + g.id, done => shortName(g.name) + '의 고정 접근키를 거뒀습니다.' + (done.ended && done.ended.length ? ' 끝난 연결: ' + done.ended.join(', ') : ''))
      }, 'g' + g.id),
    ),
    ...groupFixed.map(g => {
      const sess = g.sessions && g.sessions.length ? ' · 이어진 세션: ' + g.sessions.map(s => shortName(s)).join(', ') : ''
      return row([el('b', '', '그룹 고정 접근키 · ' + shortName(g.name)), ' · 발급: ' + shortName(g.issuedBy) + ' · ' + (g.bound ? '묶임' : '대기 중') + sess], '', null, '')
    }),
    ...(open ? links : []).map(l =>
      row([el('b', '', shortName(l.name)), '에게 고정 허용을 하면, 그 컴퓨터의 새 세션도 코드 없이 이 그룹에 들어옵니다.'], '고정 허용', b =>
        fixedCall({ action: 'allow', peer: '[' + l.id + ']' }, b, 'l' + l.key, done => done.sent ? shortName(l.name) + '의 컴퓨터가 고정 접근키를 받아 두었습니다.' : '그 세션이 지금 받지 못했습니다. 접근키 창에서 이 키를 보내세요: ' + done.code), 'l' + l.key),
    ),
    ...kept.map(k =>
      row([el('b', '', shortName(k.name)), '의 고정 접근키를 이 컴퓨터가 갖고 있습니다. 이 세션을 그 그룹에 넣으려면 누르세요.'], '붙기', b =>
        fixedCall({ action: 'join', id: k.id }, b, 'k' + k.id, done => done.joined + '에 붙었습니다.'), 'k' + k.id),
    ),
  )
}
async function fixedCall(body, button, key, said) {
  button.disabled = true
  try {
    const res = await fetch(location.pathname + '/fixed', { method: 'POST', headers: { 'x-coworker-viewer': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) })
    if (res.status === 400) throw new Error((await res.json().catch(() => ({}))).error || '하지 못했습니다.')
    if (!res.ok) throw new Error(await whyNot(res, '고정 접근키를 다룰 수 없습니다'))
    fixSaid.set(key, said(await res.json()))
  } catch (e) {
    fixSaid.set(key, e instanceof TypeError ? UNREACHED : e.message)
    button.disabled = false
  }
  if (lastData) render(lastData)
}

let follow = saved.get('coworker.follow') !== 'off'
// 새로 온 글을 알린다: 연결선을 따라 점이 건너가고, 새 글에 테두리가 잠깐 둘린다.
// 「새 글 따라가기」를 켰으면 그 글이 온 대화를 언제나 연다(2026-11-17, 사람이 정함: 「신규 질답이 오면 그 창이 활성화 되게」).
// 껐으면 열어 둔 대화를 그대로 둔다. 열어 두지 않은 대화에 온 글은 목록에 표시하고 알림으로 띄운다.
// 사람이 결정 상자나 입력 칸에 쓰고 있거나 「새 대화」를 열어 두었으면 열어 둔 대화를 바꾸지 않는다. 쓰던 것을 잃지 않게 한다.
// 사람이 화면에서 막 보낸 질문은 그 사람이 쓴 것이라 새 글로 알리지 않는다.
function busyHere() {
  const a = document.activeElement
  return active === NEW || !!(a && a.closest && (a.closest('.decide') || a.closest('.compose')))
}
function announce(news) {
  // 세션이나 분류로 골라 보는 중이면 가려진 대화로 건너가지 않는다.
  const newest = news[news.length - 1], jump = follow && !busyHere() && !filtered(newest.v)
  if (jump) {
    const was = active
    activate(newest.v.id, false)
    if (was && was !== NEW && was !== active) noted('jump', was)
  }
  news.forEach((n, i) => {
    const recent = i >= news.length - 3
    if (i < 6) net.send(n.m.from === 'me' ? ME : n.c.peer, n.m.from === 'me' ? n.c.peer : ME, n.m.kind, i * 180)
    if (recent) mark(n.node)
    if (n.v.id === active) return
    if (n.m.from === 'me' && Date.now() < quietSelfUntil) return
    if (!n.v.unseen) {
      n.v.unseen = true
      n.v.item.classList.add('unseen')
    }
    if (recent) toast(n)
  })
  // 열어 둔 대화에 새 글이 왔으면 맨 아래(새 글)로 내린다. 따라가기를 껐어도, 맨 아래에 있었으면 붙어 있는다.
  const open = cards.get(active)
  if (open && news.some(n => n.v === open) && (follow || open.stuck)) toBottom(open, true)
}

let first = true
let lastData = null
let nextFlip = 0
// 방에서 가장 새 글의 시각.
function newestAt(room) {
  let at = ''
  for (const c of room.convs) for (const m of c.messages) if (m.at > at) at = m.at
  return at
}
function render(data) {
  const live = !first
  first = false
  lastData = data
  unread = new Set(data.unread || [])
  const me = data.me
  const relay = me.relay ? ' · 중계 서버 ' + ({ connected: '연결됨', connecting: '연결하는 중', off: '꺼짐' }[me.relay.status] ?? '닿지 않음') : ''
  put(byId('me'), me.name + (me.open ? ' · 포트 ' + me.port + ' 열림' : ' · 브릿지 닫힘') + relay)
  const convs = [...data.conversations].sort((a, b) => (b.messages[0]?.at ?? '').localeCompare(a.messages[0]?.at ?? ''))
  const links = data.links || []
  knownNames = links.map(l => l.name)
  const up = links.filter(l => l.state === 'connected').length
  askingMap = new Map((data.asking || []).map(q => [q.thread, q]))
  // 이쪽 사람의 결정은 AI가 넘긴 질문 수로 센다(합의문을 쓴 뒤 넘긴 결정도 센다). 상대 쪽 사람의 결정 대기도 더한다.
  const asking = askingMap.size + convs.filter(c => c.status === 'peer_checking_with_their_human').length
  const unanswered = convs.filter(c => ['waiting_for_peer', 'your_turn', 'unread'].includes(phase(c))).length
  // 답이 필요 없는 알림은 「답 기다림」에 세지 않는다.
  // 답 없이 시간이 지나 조용해질 대화가 있으면, 그때 화면을 한 번 다시 맞춘다.
  nextFlip = 0
  for (const c of convs) {
    const ph = phase(c), asked = lastTurn(c)
    if ((ph !== 'waiting_for_peer' && ph !== 'your_turn') || !asked) continue
    const at = Date.parse(asked.at) + QUIET_MS + 500
    if (!nextFlip || at < nextFlip) nextFlip = at
  }
  // 차례는 대화방 목록처럼 한다(2026-11-17, 사람이 정함: 「고정, 최신 질답, 순」).
  // 고정한 대화가 먼저고, 그 안에서는 마지막 글이 새로운 대화가 먼저다.
  const groups = roomsOf(convs).map(room => Object.assign(room, { pinned: room.convs.some(c => c.pinned), at: newestAt(room) }))
  groups.sort((a, b) => (a.pinned !== b.pinned ? (a.pinned ? -1 : 1) : a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
  const offs = links.filter(l => l.state === 'ai_closed').length, downs = links.length - up - offs
  const apart = [offs ? AI_OFF + ' ' + offs : '', downs ? '끊김 ' + downs : ''].filter(Boolean).join(' · ')
  stats.set('links', apart ? '연결 (' + apart + ')' : '연결', up, false)
  stats.set('convs', '대화', groups.length, false)
  stats.set('msgs', '글', convs.reduce((n, c) => n + c.messages.length, 0), false)
  stats.set('open', '답 기다림', unanswered, false)
  stats.set('humans', '사람 결정 대기', asking, asking > 0)
  net.update(data, convs)
  issueButton.disabled = !me.open
  syncDowns(links)
  syncPrivates(links, me.open)
  syncFixed(data, me.open)
  syncAlerts(links, data.kept || [], data.groupFixed || [])

  // 목록의 차례가 바뀌는 것을 부드럽게 잇는다: 바꾸기 전 자리를 재 두고, 바꾼 뒤 그 차이만큼 미끄러져 오게 한다.
  const before = live ? measure() : new Map()
  const news = [], keep = new Set(), order = []
  groups.forEach((room, i) => {
    keep.add(room.id)
    let v = cards.get(room.id)
    if (!v) {
      v = makeCard(room.id)
      cards.set(room.id, v)
      pane.append(v.wrap)
      // 처음 열 때는 목록이 위에서부터 차례로 들어온다.
      if (!live) {
        v.item.style.setProperty('--i', Math.min(i, 8))
        setTimeout(() => v.item.style.removeProperty('--i'), 1500)
      }
    }
    paint(v, room, live, i, news)
    syncRoomCompose(v, room, links, me)
    order.push(v.item)
  })
  for (const [id, v] of [...cards])
    if (!keep.has(id)) {
      cards.delete(id)
      v.wrap.remove()
      v.item.remove()
    }
  place(order)
  syncFilters(groups, links)
  syncCats(groups)
  applyFilter(false)
  settle(before)
  if (news.length) announce(news)
  if (openRoom && cards.has(openRoom)) showRoom(openRoom)
  tellSeen()
}

// 사람이 보낸 질문의 대화를 여는 데 쓴다. 사람이 막 보낸 글은 새 글로 알리지 않는다.
let quietSelfUntil = 0
let openRoom = ''
const LINK_STATE = { connected: '연결됨', ai_closed: AI_OFF, reconnecting: '다시 붙는 중' }
// 보낸 질문의 대화를 연다. 아직 화면에 오지 않았으면 오는 대로 연다. 고른 세션이나 분류가 그 대화를 가리면 풀고 연다.
function showRoom(id) {
  const v = cards.get(id)
  if (!v) {
    openRoom = id
    return
  }
  openRoom = ''
  if (filtered(v)) {
    filter = ''
    catFilter = ''
    applyFilter(true)
  }
  activate(id, true)
}

// 대화창 아래 입력 칸과 「새 대화」 카드(2026-12-03, 사람이 정함: 「해당 대화창에 사람이 질문 한다더지 새로운 질문을 사람이 할때」,
// 「인풋창이 없잖아」, 「새 대화는 어케 여는데?!」, 「모달 쓰지말고」, 「보내기 버튼 ui좀,,, 어케 해봐 ..」).
// 입력 칸은 테두리 하나로 묶인 상자다. 위는 글 칸, 아래 도구줄의 왼쪽에 토글들, 오른쪽 끝에 보내기 단추가 있다.
// 보내기 단추의 글은 지금 보내는 것을 말한다(보내기, 답 보내기, 결정 요청, 알림 보내기, 함께 보내기). 쓴 글이 없으면 흐리고, 쓰면 살아난다.
// 열린 대화의 입력 칸은 그 대화 안의 일만 한다. 상대가 물은 것이 답을 기다리면 「답하기」(상대에게 「사람이 정함」)가 먼저고 「되묻기」가 옆에 있다.
// 그 밖의 열린 대화는 이 대화에 이어 묻는다(상대 화면에 「사람이 직접 물음」). 끝난 대화(마감, 합의)에는 쓰지 않는다.
// 「+ 사람 추가」로 이 대화에 다른 세션을 끌어온다(2026-12-03, 사람이 정함: 「기존 대화에서도 사람이 질문할때 다른 사람의 ai를 끌어와서
// 지난 대화까지 공유 혹은 지금 대화부터 공유 하는 식으로」). 같은 질문이 그 세션과의 새 대화로 가고, 그 대화는 이 방에 묶인다.
// 끝난 대화에도 끌어올 수 있다(그때는 새 세션에게만 간다).
// 「답 필요 없음」과 「사람 결정 필요」(2026-12-03, 사람이 정함: 「답이 필요 없는 알림으로 보내기가 잇으면 사람 결정이 필요함으로 보내기 가 있어야겟지?」)는
// 질문에만 붙고 함께 고르지 않는다.
// 새 대화는 한 가지 카드로 연다: 대화 목록 맨 위의 「+ 새 대화」, 또는 입력 칸 위의 「+ 이 상대와 새 대화」. 둘 다 오른쪽 대화 자리에 연다.
// 내 AI가 넘긴 결정이 떠 있으면 입력 칸을 한 줄로 접어 둔다. 답은 그 결정 상자로 보내고, 펼치면 되묻기만 된다.
// 상대 AI가 꺼졌거나 다시 붙는 중이어도 보낸다(그 PC가 받아 두거나, 붙는 대로 간다). 막는 것은 브릿지가 닫혔을 때와 상대와의 연결이 끝났을 때뿐이다.
// 한글을 조합하는 중의 Enter 는 보내지 않는다. 손가락으로만 쓰는 기기에서는 Enter 가 줄바꿈이고 단추로 보낸다. Ctrl/Cmd+Enter 는 어디서나 보낸다.
const NEW = ':new'
const MODE_LABEL = { answer: '답하기', ask: '이 대화에 이어서', back: '되묻기', fresh: '새 대화' }
const ANSWER_LABEL = { all: '모두에게 답 받기', one: '한 명만 답하면 끝' }
const SHARE_LABEL = { history: '지난 대화까지 공유', from_now: '지금부터' }
const touchOnly = matchMedia('(hover: none) and (pointer: coarse)')
const growsBySelf = !!(window.CSS && CSS.supports && CSS.supports('field-sizing', 'content'))
const SAY_ERROR = {
  closed: '브릿지가 닫혀 있어서 보낼 수 없습니다. AI에게 「브릿지 열어줘」라고 하세요.',
  moved: '이 브릿지는 같은 PC의 다른 세션으로 옮겨 갔습니다. 그 세션의 화면에서 보내세요.',
  empty: '보낼 글을 쓰세요.',
  too_long: '글이 너무 깁니다. 2만 자까지 보낼 수 있습니다.',
  too_many_requests: '방금 보냈습니다. 잠시 뒤에 다시 보내세요.',
  finished: '이 대화는 끝났습니다. 「+ 사람 추가」나 「+ 이 상대와 새 대화」로 이어 가세요.',
  gone: '이 대화가 세션에 없습니다.',
  decide_pending: '답은 위 「내 결정이 필요합니다」 상자에서 보냅니다.',
  bad_request: '받는 쪽을 고르세요.',
}
const DONE_LABEL = { closed: '마감됐습니다', agreed: '합의로 끝났습니다' }
const BRIDGE_SHUT = '브릿지가 닫혀 있어서 보낼 수 없습니다. AI에게 「브릿지 열어줘」라고 하세요.'
const ARROW_PATH = 'M8 13V3.5M3.8 7.6L8 3.4l4.2 4.2'
const SPIN_PATH = 'M8 2.5a5.5 5.5 0 1 1-5.5 5.5'
function svgIcon(cls, d) {
  const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg'), path = document.createElementNS(NS, 'path')
  svg.setAttribute('class', cls)
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('aria-hidden', 'true')
  path.setAttribute('d', d)
  svg.append(path)
  return svg
}
function grow(t) {
  if (growsBySelf) return
  t.style.height = 'auto'
  t.style.height = Math.min(t.scrollHeight + 2, 240) + 'px'
}
function toggle(cls, label) {
  const b = el('button', 'ctog ' + cls, label)
  b.type = 'button'
  b.setAttribute('aria-pressed', 'false')
  return b
}
// fresh: 「새 대화」 카드의 칸이다. 받는 쪽, 답 방식, 배경 · 분류가 있다.
function makeCompose(fresh) {
  const root = el('div', 'compose'), bar = el('div', 'cbar'), fold = el('button', 'cfold', '결정 전에 상대에게 먼저 묻기')
  fold.type = 'button'
  bar.append(fold, el('span', '', '답은 위 결정 상자에서 보냅니다.'))
  const body = el('div', 'cbody'), top = el('div', 'ctop'), modes = el('div', 'ctop'), note = el('span', 'cnote'), newBtn = useTag(el('button', 'cnew'), 'new_with_peer'), to = useTag(el('div', 'cto'), 'to')
  newBtn.type = 'button'
  const toSum = useTag(el('button', 'ctosum'), 'to')
  toSum.type = 'button'
  toSum.hidden = true
  modes.setAttribute('role', 'group')
  modes.setAttribute('aria-label', '보내는 방식')
  top.append(toSum, modes, note, newBtn)
  to.setAttribute('role', 'group')
  to.setAttribute('aria-label', '받는 쪽')
  const ans = useTag(el('div', 'ctop cans'), 'answer_mode')
  ans.setAttribute('role', 'group')
  ans.setAttribute('aria-label', '여럿에게 물을 때')
  // 입력 상자: 끌어오기 선반, 배경 · 분류 칸, 글 칸, 도구줄.
  const box = el('div', 'cbox')
  const shelf = el('div', 'cshelf'), shead = el('div', 'cshead'), shut = el('button', 'cshut', '닫기'), guests = el('div', 'cto'), seg = el('div', 'cseg')
  shut.type = 'button'
  shut.setAttribute('aria-label', '사람 추가 닫기')
  shead.append(el('span', '', '이 대화에 함께할 세션'), shut)
  guests.setAttribute('role', 'group')
  guests.setAttribute('aria-label', '끌어올 세션')
  seg.setAttribute('role', 'group')
  seg.setAttribute('aria-label', '공유 범위')
  shelf.append(shead, guests, seg)
  shelf.hidden = true
  const extra = el('div', 'cextra')
  const ctxField = el('label', 'field'), ctx = el('textarea')
  ctx.rows = 2
  ctx.maxLength = 20000
  ctxField.append(el('span', '', '배경 (상대 AI가 함께 읽음)'), ctx)
  const catField = el('label', 'field'), cat = el('input', 'txt')
  cat.maxLength = 30
  cat.autocomplete = 'off'
  cat.setAttribute('list', 'knowncats')
  catField.append(el('span', '', '분류 (예: 배포 · 보안)'), cat)
  extra.append(ctxField, catField)
  extra.hidden = true
  const text = el('textarea', 'ctext')
  text.rows = 2
  text.maxLength = 20000
  const tools = el('div', 'ctools'), quiet = useTag(toggle('k-quiet', '답 필요 없음'), 'no_answer'), need = useTag(toggle('k-need', '사람 결정 필요'), 'need_human'), add = useTag(toggle('k-add', '+ 사람 추가'), 'add_person'), more = useTag(toggle('k-more', '배경 · 분류'), 'context')
  const hint = el('span', 'chint', 'Enter ↵'), send = el('button', 'csend'), sendLabel = el('span', '', '보내기')
  hint.title = 'Enter 보내기 · Shift+Enter 줄바꿈'
  send.type = 'button'
  send.append(sendLabel, svgIcon('arrow', ARROW_PATH), svgIcon('spin', SPIN_PATH))
  tools.append(quiet, need, add, more, el('span', 'cspace'), hint, send)
  box.append(shelf, extra, text, tools)
  const foot = el('div', 'cfoot'), info = el('span', 'cinfo')
  info.setAttribute('role', 'status')
  foot.append(info)
  body.append(top, to, ans, box, foot)
  root.append(bar, body)
  const c = { root, bar, fold, body, top, modes, note, newBtn, to, toSum, toOpen: false, ans, box, shelf, guests, seg, extra, text, tools, quiet, need, add, more, hint, send, sendLabel, ctx, cat, info, fresh, mode: fresh ? 'fresh' : '', options: fresh ? ['fresh'] : [], answers: 'all', unfolded: false, picked: new Set(), touched: false, again: null, onNew: null, target: null, fixedCat: '', lastFilter: '', noAnswer: false, needsHuman: false, inviting: false, guestKeys: new Set(), share: 'history', extraOpen: false }
  const redraw = () => {
    if (c.again) c.again()
  }
  for (const key of ['all', 'one']) {
    const b = el('button', 'cmode', ANSWER_LABEL[key])
    b.type = 'button'
    b.dataset.key = key
    b.addEventListener('click', () => {
      c.answers = key
      redraw()
    })
    ans.append(b)
  }
  for (const key of ['history', 'from_now']) {
    const b = el('button', '', SHARE_LABEL[key])
    b.type = 'button'
    b.dataset.key = key
    b.addEventListener('click', () => {
      c.share = key
      redraw()
    })
    seg.append(b)
  }
  toSum.addEventListener('click', () => {
    c.toOpen = !c.toOpen
    redraw()
  })
  quiet.addEventListener('click', () => {
    c.noAnswer = !c.noAnswer
    if (c.noAnswer) c.needsHuman = false
    redraw()
  })
  need.addEventListener('click', () => {
    c.needsHuman = !c.needsHuman
    if (c.needsHuman) c.noAnswer = false
    redraw()
  })
  add.addEventListener('click', () => {
    c.inviting = !c.inviting
    redraw()
    text.focus()
  })
  shut.addEventListener('click', () => {
    c.inviting = false
    redraw()
  })
  more.addEventListener('click', () => {
    c.extraOpen = !c.extraOpen
    redraw()
  })
  fold.addEventListener('click', () => {
    c.unfolded = true
    redraw()
    text.focus()
  })
  newBtn.addEventListener('click', () => {
    if (c.onNew) c.onNew()
  })
  text.addEventListener('input', () => {
    grow(text)
    paintSend(c)
  })
  text.addEventListener('keydown', e => {
    if (e.key !== 'Enter' || e.shiftKey || e.altKey) return
    if (e.isComposing || e.keyCode === 229) return
    const anywhere = e.metaKey || e.ctrlKey
    if (touchOnly.matches && !anywhere) return
    e.preventDefault()
    sendCompose(c)
  })
  send.addEventListener('click', () => sendCompose(c))
  return c
}
// 상대가 물은 것이 아직 답을 기다리는지. 알림은 건너뛴다.
function peerAsked(c) {
  const m = lastTurn(c)
  return !!m && m.from === 'peer' && m.kind === 'question' && !m.noAnswer
}
// 방식 단추들. 바뀔 때만 다시 만든다. 하나뿐이면 보이지 않는다.
function syncModes(c) {
  const sig = c.options.join('|') + '#' + c.mode
  if (c.modes.dataset.sig === sig) return
  c.modes.dataset.sig = sig
  c.modes.hidden = c.options.length < 2
  c.modes.replaceChildren(
    ...c.options.map(key => {
      const b = el('button', 'cmode', MODE_LABEL[key])
      b.type = 'button'
      b.setAttribute('aria-pressed', String(key === c.mode))
      b.addEventListener('click', () => {
        c.mode = key
        if (c.again) c.again()
        c.text.focus()
      })
      return b
    }),
  )
}
// 고르는 칩들. 「모두」는 혼자만 고른다. picked 는 고른 키의 모음이다.
function syncPick(holder, picked, choices, onChange) {
  holder.hidden = choices.length === 0
  for (const k of [...picked]) if (!choices.some(x => x.key === k && !x.disabled)) picked.delete(k)
  const sig = JSON.stringify(choices)
  if (holder.dataset.sig !== sig) {
    holder.dataset.sig = sig
    holder.replaceChildren(
      ...choices.map(x => {
        const label = el('label', 'to'), input = el('input')
        input.type = 'checkbox'
        input.value = x.key
        input.disabled = x.disabled
        input.addEventListener('change', () => {
          if (input.checked) {
            for (const y of choices) if (y.key !== x.key && (!!y.all || !!x.all)) picked.delete(y.key)
            // 게스트는 혼자만 고른다(나의 AI 는 함께 둘 수 있다). 다른 세션과 함께 묻지 않는다.
            for (const y of choices) if (y.key !== x.key && y.key !== ':self' && x.key !== ':self' && (!!y.guest || !!x.guest)) picked.delete(y.key)
            picked.add(x.key)
          } else picked.delete(x.key)
          onChange()
        })
        label.append(input, el('span', '', x.name), el('span', 'tos', x.sub === LINK_STATE.connected ? '' : x.sub))
        label.title = x.full || x.name
        return label
      }),
    )
  }
  for (const input of holder.querySelectorAll('input')) input.checked = picked.has(input.value)
}
function syncChoices(c, choices, defaults) {
  if (!c.picked.size && !c.touched) for (const k of defaults) c.picked.add(k)
  // 방에 새로 들어온 대화(끌어온 세션)는 처음부터 받는 쪽에 넣는다.
  if (c.known) for (const k of defaults) if (!c.known.has(k)) c.picked.add(k)
  c.known = new Set(choices.map(x => x.key))
  syncPick(c.to, c.picked, choices, () => {
    c.touched = true
    if (c.again) c.again()
  })
}
// 연결 상태 안내. 막지는 않고, 보내면 어떻게 되는지만 알린다.
function linkNote(ls) {
  if (ls.some(l => l.state === 'ai_closed')) return { text: '상대 AI가 꺼져 있습니다. 보내면 그 PC가 받아 두고, AI가 켜지면 읽습니다.', warn: true }
  if (ls.some(l => l.state !== 'connected')) return { text: '다시 붙는 중입니다. 보내면 붙는 대로 갑니다.', warn: true }
  return { text: '', warn: false }
}
// 보내기 단추: 지금 보내는 것을 글로 말하고, 쓴 글이 있을 때만 살아난다.
function paintSend(c) {
  const inviting = c.inviting && c.guestKeys.size > 0
  const label = c.mode === 'answer' ? '답 보내기' : inviting ? '함께 보내기' : c.needsHuman ? '결정 요청' : c.noAnswer ? '알림 보내기' : '보내기'
  put(c.sendLabel, label)
  c.send.setAttribute('aria-label', label)
  c.send.classList.toggle('ready', !!c.text.value.trim() && !c.text.disabled)
}
function drawCompose(c, o) {
  syncModes(c)
  const locked = o.locked || ''
  c.bar.hidden = !(o.pending && !c.unfolded) || !!locked
  c.body.hidden = !c.bar.hidden
  // 끝난 대화는 사람을 끌어오는 동안만 글 칸이 열린다.
  c.box.hidden = !!o.finished && !c.inviting
  c.text.disabled = !!locked
  c.send.disabled = !!locked
  c.newBtn.hidden = !o.newLabel
  put(c.newBtn, o.newLabel || '')
  c.ans.hidden = !o.many
  for (const b of c.ans.children) b.setAttribute('aria-pressed', String(b.dataset.key === c.answers))
  // 질문에만 붙는 토글. 답할 때는 숨긴다.
  const asking = c.mode !== 'answer'
  if (!asking) {
    c.noAnswer = false
    c.needsHuman = false
  }
  c.quiet.hidden = !asking
  c.need.hidden = !asking
  c.quiet.setAttribute('aria-pressed', String(c.noAnswer))
  c.need.setAttribute('aria-pressed', String(c.needsHuman))
  c.add.hidden = !o.canInvite
  c.add.setAttribute('aria-pressed', String(c.inviting))
  c.shelf.hidden = !c.inviting
  for (const b of c.seg.children) b.setAttribute('aria-pressed', String(b.dataset.key === c.share))
  c.more.hidden = !c.fresh
  c.more.setAttribute('aria-pressed', String(c.extraOpen))
  c.extra.hidden = !c.fresh || !c.extraOpen
  if (c.fresh && o.category && c.fixedCat !== o.category && !c.cat.value) c.cat.value = o.category
  c.fixedCat = o.category || ''
  const n = o.note || { text: '', warn: false }
  put(c.note, locked ? locked : n.text)
  c.note.classList.toggle('warn', !!n.warn || !!locked)
  c.top.hidden = c.modes.hidden && !c.note.textContent && c.newBtn.hidden && c.toSum.hidden
  const who = o.who || '상대'
  const place = locked ? locked
    : c.mode === 'answer' ? who + '에게 답하기 · 상대에게 「사람이 정함」으로 갑니다'
    : c.needsHuman ? who + '에게 사람 결정 요청하기 · 받는 쪽 사람이 정해서 답합니다'
    : c.noAnswer ? who + '에게 알림 보내기 · 답이 필요 없습니다'
    : c.mode === 'back' ? who + '에게 이 대화로 되묻기'
    : c.mode === 'ask' ? who + '에게 이 대화로 이어 묻기'
    : who + '에게 물을 것을 쓰세요'
  if (c.text.placeholder !== place) c.text.placeholder = place
  c.text.setAttribute('aria-label', place)
  c.hint.hidden = touchOnly.matches || !!locked
  paintSend(c)
}
function syncRoomCompose(v, room, links, me) {
  // 셀프 대화(나의 AI)는 받는 쪽 목록에서 따로 「나의 AI」로 고른다.
  const c = v.compose, convs = room.convs.filter(one => !one.self), group = convs.length > 1
  // 나의 AI와만 나눈 방. 글은 이 PC 안에서만 오간다.
  if (!convs.length) {
    c.options = ['ask']
    c.mode = 'ask'
    syncChoices(c, [], [])
    c.toSum.hidden = true
    c.target = { threads: [], self: true, room: room.id }
    c.onNew = () => openNew(true)
    c.again = () => syncRoomCompose(v, room, (lastData && lastData.links) || links, (lastData && lastData.me) || me)
    drawCompose(c, { locked: !me.open ? BRIDGE_SHUT : '', pending: false, who: '나의 AI', note: { text: '나의 AI와만 나누는 대화입니다. 상대에게는 가지 않습니다.', warn: false }, finished: false, canInvite: false, newLabel: '' })
    return
  }
  const linkOf = key => links.find(l => l.key === key)
  const done = one => one.status === 'closed' || one.status === 'agreed'
  const live = convs.filter(one => !done(one) && linkOf(one.peer))
  const peers = [...new Set(convs.map(one => one.peer))].filter(k => linkOf(k))
  const pending = convs.some(one => askingMap.has(one.id))
  const asked = !group && live.length === 1 && peerAsked(convs[0])
  // 끌어올 수 있는 세션: 이 방에 없는 세션.
  // 게스트는 끌어오지 않고, 게스트와의 대화에는 아무도 끌어오지 않는다(2026-12-18, 게스트 접근키).
  const candidates = links.filter(l => !l.guest && !convs.some(one => one.peer === l.key))
  const canInvite = !!me.open && candidates.length > 0 && !convs.some(one => one.guest)
  if (!canInvite) c.inviting = false
  c.options = []
  if (asked && !pending && !c.inviting) c.options.push('answer')
  if (live.length) c.options.push(asked || pending ? 'back' : 'ask')
  else if (c.inviting) c.options.push('ask')
  if (!c.options.includes(c.mode)) c.mode = c.options[0] || ''
  const locked = !me.open ? BRIDGE_SHUT : !peers.length && !c.inviting ? '이 상대와의 연결이 끝났습니다. 다시 이으려면 새 접근키가 있어야 합니다.' : ''
  // 받는 쪽: 여럿이 있는 방, 또는 사람을 끌어오는 중이면 이 방의 대화마다 고른다(끌어온 세션에게만 물을 수도 있다).
  // 질문할 때는 「나의 AI」도 받는 쪽으로 고를 수 있다(2026-12-10). 나의 AI만 고르면 상대에게 가지 않는다.
  const asking = c.mode !== 'answer' && !c.inviting && !!me.open
  if (asking || ((group || c.inviting) && live.length)) {
    const choices = (asking ? [{ key: ':self', name: '나의 AI', sub: '이 PC 안에서만', disabled: false }] : []).concat(
      convs.map(one => {
        const l = linkOf(one.peer)
        return { key: one.id, name: nameOf(one), full: one.peerName, sub: done(one) ? (one.status === 'agreed' ? '합의됨' : '마감됨') : !l ? '연결 끝남' : c.inviting ? '이 대화 상대' : LINK_STATE[l.state] || l.state, disabled: done(one) || !l, outside: !!one.outside }
      }),
    )
    // 기본은 모두(이 방의 살아 있는 대화와 나의 AI)다.
    syncChoices(c, choices, choices.filter(x => !x.disabled).map(x => x.key))
    // 여럿이 있는 방은 받는 쪽을 한 단추로 접어 둔다. 사람을 끌어오는 동안은 펼친다.
    const open = choices.filter(x => !x.disabled).length
    c.toSum.hidden = c.inviting
    if (!c.toSum.hidden) {
      put(c.toSum, '받는 쪽 · ' + (c.picked.size === open ? '모두' : [...c.picked].map(k => (k === ':self' ? '나의 AI' : nameOf(convs.find(one => one.id === k) || { peerName: '?' }))).join(', ') || '고르세요') + (c.toOpen ? ' ▴' : ' ▾'))
      c.toSum.setAttribute('aria-expanded', String(!!c.toOpen))
      c.to.hidden = !c.toOpen
    }
  } else {
    syncChoices(c, [], [])
    c.toSum.hidden = true
  }
  syncPick(c.guests, c.guestKeys, c.inviting ? candidates.map(l => ({ key: l.key, name: shortName(l.name), full: l.name, sub: LINK_STATE[l.state] || l.state, disabled: false })) : [], () => {
    if (c.again) c.again()
  })
  const chosen = asking || ((group || c.inviting) && live.length) ? [...c.picked] : live.map(one => one.id)
  const self = chosen.includes(':self'), picked = chosen.filter(k => k !== ':self')
  const guestKeys = c.inviting ? [...c.guestKeys] : []
  c.target = { threads: picked, self, room: room.id, invite: guestKeys.length ? { room: room.id, peers: guestKeys, share: c.share } : undefined }
  const targetLinks = picked.map(id => linkOf((convs.find(one => one.id === id) || {}).peer)).concat(guestKeys.map(linkOf)).filter(Boolean)
  const whoList = (self ? ['나의 AI'] : []).concat(convs.filter(one => picked.includes(one.id)).map(nameOf), guestKeys.map(k => (linkOf(k) || {}).name).filter(Boolean))
  const who = whoList.length ? whoList.join(', ') : group || c.inviting ? '고른 쪽' : nameOf(convs[0])
  const finished = !live.length && !locked
  const note = finished && !c.inviting
    ? { text: group ? '이 방의 대화는 모두 끝났습니다. 더 물으려면 사람을 추가하거나 새 대화를 여세요.' : '이 대화는 ' + (DONE_LABEL[convs[0].status] || '끝났습니다') + '. 더 물으려면 사람을 추가하거나 새 대화를 여세요.', warn: false }
    : linkNote(targetLinks)
  c.onNew = () => openNew(true, { peers, category: convs[0].category || '' })
  c.again = () => syncRoomCompose(v, room, (lastData && lastData.links) || links, (lastData && lastData.me) || me)
  drawCompose(c, { locked, pending, who, note, finished, canInvite, newLabel: peers.length && me.open ? (group ? '+ 이 사람들과 새 대화' : '+ 이 상대와 새 대화') : '' })
}
// 「새 대화」 카드. 오른쪽 대화 자리에 열린다. 세션 이름표나 연결 그림으로 고른 세션이 미리 골라져 있다.
const newButton = byId('newconv'), newWrap = byId('newwrap'), newLabel = byId('newlabel'), rnone = byId('rnone')
let newCompose = null
// auto: 사람이 「새 대화」를 누른 것이 아니라 보여 줄 대화가 없어 화면이 스스로 연 것. 창을 연 횟수에 세지 않는다.
function openNew(focus, preset, auto) {
  if (!newCompose) {
    newCompose = makeCompose(true)
    byId('newbox').append(newCompose.root)
  }
  const c = newCompose
  // 앞서 보낸 결과 문구는 새로 열 때 지운다.
  if (newWrap.hidden) say(c.info, '', false)
  if (preset) {
    c.picked = new Set(preset.peers)
    c.touched = true
    c.lastFilter = filter
    c.cat.value = preset.category || ''
  }
  active = NEW
  for (const v of cards.values()) {
    v.item.setAttribute('aria-current', 'false')
    if (!v.wrap.hidden) v.wrap.hidden = true
  }
  if (newWrap.hidden) newWrap.dataset.by = auto ? 'auto' : 'hand'
  newWrap.hidden = false
  newButton.setAttribute('aria-current', 'true')
  syncNew()
  if (focus) {
    c.text.focus()
    const top = newWrap.getBoundingClientRect().top
    if (top < 60 || top > innerHeight - 160) scrollBy({ top: top - 76, behavior: moving() ? 'smooth' : 'auto' })
  }
}
function closeNew() {
  if (newWrap.hidden) return
  newWrap.hidden = true
  newButton.setAttribute('aria-current', 'false')
}
function syncNew() {
  const c = newCompose
  if (!c || newWrap.hidden) return
  const links = (lastData && lastData.links) || [], me = (lastData && lastData.me) || { open: false }
  // 받는 쪽(2026-12-10, 사람이 정함: 「사람이 나, 다른 사람의 AI, 모두 에게 보낼 수 잇는 기능」, 「나는 나의 AI를 말하는거임」).
  // 나의 AI: 이 PC 안에서만 내 AI에게 묻는다. 모두: 그룹 세션 모두와 나의 AI. 개인용(1:1) 세션은 이름을 골라야만 간다.
  const groupLinks = links.filter(l => !l.private && !l.outside && !l.guest)
  const choices = [
    { key: ':self', name: '나의 AI', sub: '이 PC 안에서만', disabled: false },
    { key: ':all', name: '모두', sub: groupLinks.length ? '나의 AI + ' + groupLinks.length + '명' : '그룹 세션 없음', disabled: groupLinks.length === 0, all: true },
  ].concat(links.map(l => ({ key: l.key, name: shortName(l.name), full: l.name, sub: (l.guest ? '게스트 · ' : '') + (LINK_STATE[l.state] || l.state), disabled: false, guest: !!l.guest })))
  // 세션을 골라 보는 중이면 그 세션을 받는 쪽으로 미리 고른다.
  if (filter !== c.lastFilter) {
    c.lastFilter = filter
    if (filter && links.some(l => l.key === filter)) {
      c.picked = new Set([filter])
      c.touched = true
    }
  }
  // 기본은 그룹 세션이 있으면 「모두」, 없으면 「나의 AI」다.
  syncChoices(c, choices, groupLinks.length ? [':all'] : [':self'])
  const picked = [...c.picked], everyone = picked.includes(':all'), self = everyone || picked.includes(':self')
  const peers = picked.filter(k => k !== ':all' && k !== ':self'), targetLinks = everyone ? groupLinks : peers.map(k => links.find(l => l.key === k)).filter(Boolean)
  c.target = { peers, everyone, self }
  c.again = () => syncNew()
  const whoNames = (self ? ['나의 AI'] : []).concat(targetLinks.map(l => shortName(l.name)))
  drawCompose(c, {
    locked: !me.open ? BRIDGE_SHUT : '',
    who: everyone ? '모두' : whoNames.length ? whoNames.join(', ') : '고른 쪽',
    note: !links.length && !self ? { text: '연결된 세션이 없습니다. 「나의 AI」에게 묻거나 「접근키 발급」으로 동료를 초대하세요.', warn: true } : linkNote(targetLinks),
    many: everyone || peers.length > 1,
    category: catFilter && catFilter !== ':none' ? catFilter : '',
  })
  // 분류 칸에 이미 쓴 분류를 고를 수 있게 한다.
  const known = [...new Set(((lastData && lastData.conversations) || []).map(one => one.category).filter(Boolean))]
  const list = byId('knowncats'), sig = known.join('|')
  if (list.dataset.sig !== sig) {
    list.dataset.sig = sig
    list.replaceChildren(
      ...known.map(k => {
        const o = el('option')
        o.value = k
        return o
      }),
    )
  }
}
newButton.addEventListener('click', () => openNew(true))
async function sendCompose(c) {
  if (c.send.disabled || c.send.classList.contains('busy')) return
  const text = c.text.value.trim()
  if (!text) return say(c.info, SAY_ERROR.empty, true)
  // 보내는 동안 화면이 다시 그려져 방식이 바뀌어도, 보낸 때의 방식으로 알린다.
  const t = c.target || {}, mode = c.mode, fresh = mode === 'fresh'
  if (fresh ? !(t.everyone || t.self || (t.peers && t.peers.length)) : !((t.threads && t.threads.length) || t.invite || t.self)) return say(c.info, SAY_ERROR.bad_request, true)
  const flags = { no_answer_needed: (mode !== 'answer' && c.noAnswer) || undefined, needs_human_decision: (mode !== 'answer' && c.needsHuman) || undefined }
  // 보던 대화에서 보낸 글. 단추로 보내든 키보드로 보내든 여기를 지난다.
  if (!fresh) used('reply')
  c.send.classList.add('busy')
  say(c.info, '보내는 중…', false)
  quietSelfUntil = Date.now() + 8000
  try {
    const res = fresh
      ? await post('/ask', { everyone: t.everyone || undefined, self: t.self || undefined, peers: t.everyone || !t.peers.length ? undefined : t.peers, question: text, context: c.ctx.value.trim() || undefined, category: c.cat.value.trim() || undefined, answers: c.answers, ...flags })
      : await post('/say', { threads: t.threads || [], kind: mode === 'answer' ? 'answer' : 'question', text, invite: t.invite, self: (mode !== 'answer' && t.self) || undefined, room: t.room, ...flags })
    if (!res.ok) throw new Error(await refusal(res, SAY_ERROR, '보낼 수 없습니다'))
    const done = await res.json(), failed = done.failed || [], invited = done.invited || []
    c.text.value = ''
    grow(c.text)
    c.ctx.value = ''
    c.noAnswer = false
    c.needsHuman = false
    if (invited.length) {
      c.inviting = false
      c.guestKeys.clear()
    }
    const name = x => (x.id === 'self' ? '나의 AI' : x.name) + (x.delivery === 'queued' ? ' (붙는 대로 감)' : '')
    const went = done.to.map(name).concat(invited.map(x => name(x) + ' (새로 함께)')).join(', ')
    const what = mode === 'answer' ? '답을' : flags.needs_human_decision ? '결정 요청을' : flags.no_answer_needed ? '알림을' : '질문을'
    const lost = failed.length ? ' 보내지 못한 곳: ' + failed.map(f => f.name + ' (' + f.error + ')').join(', ') : ''
    const toSelf = done.to.some(x => x.id === 'self')
    say(c.info, went + '에게 ' + what + ' 보냈습니다.' + (toSelf ? '' : t.self ? ' 나의 AI도 같은 방에서 함께 답합니다.' : ' 내 AI도 알았습니다.') + lost, failed.length > 0)
    put(said, went + '에게 ' + what + ' 보냈습니다.')
    if (fresh || failed.length) flash(went + '에게 ' + what + ' 보냈습니다.' + lost)
    if (fresh) showRoom(done.room)
  } catch (e) {
    say(c.info, e instanceof TypeError ? UNREACHED : e.message, true)
    quietSelfUntil = 0
  } finally {
    c.send.classList.remove('busy')
    if (c.again) c.again()
  }
}
// 화면에서 한 일의 결과를 잠깐 알린다(누를 곳이 없는 알림).
function flash(text) {
  const b = el('div', 'toast')
  b.setAttribute('role', 'status')
  b.append(el('span', 'tk k-answer', '보냄'), el('span', 'ts', text))
  toasts.append(b)
  while (toasts.children.length > 4) toasts.firstChild.remove()
  setTimeout(() => dismiss(b), 4200)
}

// 기다린 시간과 「몇 초 전」을 1초마다 새로 쓴다.
setInterval(() => {
  if (document.hidden) return
  const now = Date.now()
  for (const n of document.querySelectorAll('[data-since]')) {
    const from = Date.parse(n.dataset.since)
    if (!isNaN(from)) put(n, (n.dataset.pre || '') + clock(now - from))
  }
  for (const n of document.querySelectorAll('[data-ago]')) put(n, (n.dataset.pre ?? '· ') + ago(now - Date.parse(n.dataset.ago)))
  if (nextFlip && now >= nextFlip && lastData) render(lastData)
}, 1000)


const motionButton = byId('motion'), followButton = byId('follow')
function applyMotion() {
  root.classList.toggle('on', moving())
  put(motionButton, moving() ? '모션 끄기' : '모션 켜기')
}
motionButton.addEventListener('click', () => {
  motionPref = moving() ? 'off' : 'on'
  saved.set('coworker.motion', motionPref)
  applyMotion()
})
reduce.addEventListener('change', applyMotion)
function applyFollow() {
  put(followButton, follow ? '새 글 따라가기 끄기' : '새 글 따라가기 켜기')
}
followButton.addEventListener('click', () => {
  follow = !follow
  saved.set('coworker.follow', follow ? 'on' : 'off')
  applyFollow()
})
// 처음 열릴 때 한 번, 위쪽 칸이 떠오르며 나타난다.
root.classList.add('boot')
setTimeout(() => root.classList.remove('boot'), 1500)
applyMotion()
applyFollow()

// 세션이 바뀐 것을 그때그때 밀어 준다. 세션을 다시 켜면 같은 주소로 돌아오므로, 끊겨도 스스로 다시 붙는다.
// 브라우저는 한 주소에 연결을 6개까지만 열어 둔다. 화면마다 연결 하나를 쥐고 있으면 탭을 여럿 연 뒤 새 탭이 뜨지 않으므로,
// 보이지 않는 탭은 연결을 놓았다가 다시 보일 때 붙는다. 붙을 때마다 대화 전체를 다시 받는다.
const refresh = byId('refresh'), liveChip = byId('live'), liveText = byId('liveText')
let changedAt = ''
let shown = ''
let events
let retry
function status(text, offline) {
  put(refresh, text)
  if (liveChip.title !== text) liveChip.title = text
  document.body.classList.toggle('offline', !!offline)
  liveChip.classList.toggle('off', !!offline)
  put(liveText, offline ? '끊김' : '실시간')
}
function connect() {
  clearTimeout(retry)
  if (events) events.close()
  const source = new EventSource(location.pathname + '/events')
  events = source
  source.onmessage = e => {
    if (e.data !== shown) {
      shown = e.data
      render(JSON.parse(e.data))
      changedAt = time(new Date().toISOString())
    }
    status('바뀌면 바로 보여 줍니다 · 마지막 변경 ' + changedAt)
  }
  source.onerror = () => {
    status('세션에 닿지 않습니다. 세션이 다시 켜지면 이 화면이 스스로 이어서 보여 줍니다.', true)
    // 브라우저가 다시 붙기를 그만두었으면(그 포트에 다른 것이 떴을 때) 잠시 뒤 직접 다시 붙는다.
    if (source.readyState === EventSource.CLOSED && events === source) retry = setTimeout(connect, 5000)
  }
}
function release() {
  clearTimeout(retry)
  if (events) events.close()
  events = undefined
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) release()
  else {
    connect()
    seenSig = ''
    tellSeen()
  }
})
if (!document.hidden) connect()
// 이름 바로 바꾸기(2026-12-23). 이 세션의 이름과, 같은 그룹 세션의 이름을 이 화면에서 바꾼다. 세션(이 PC)에만 요청한다.
(function () {
  var box = document.getElementById('rnbox'), rows = document.getElementById('rnrows'), info = document.getElementById('rninfo')
  function tell(text, bad) { info.textContent = text; info.className = bad ? 'bad' : '' }
  function make(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e }
  function row(who, name, peer) {
    var r = make('div', 'rnrow'), input = make('input'), go = make('button', 'chip main', '바꾸기')
    input.type = 'text'
    input.maxLength = 200
    input.value = name
    input.setAttribute('aria-label', who + ' 이름')
    go.type = 'button'
    function send() {
      var next = input.value.trim()
      if (!next) return tell('이름을 비울 수 없습니다.', true)
      if (next === name) return tell('지금 이름과 같습니다.', false)
      go.disabled = true
      fetch(location.pathname + '/rename', { method: 'POST', headers: { 'x-coworker-viewer': '1', 'content-type': 'application/json' }, body: JSON.stringify(peer ? { name: next, peer: peer } : { name: next }) })
        .then(function (res) { return res.json().catch(function () { return {} }).then(function (d) { return { ok: res.ok, d: d } }) })
        .then(function (r) {
          go.disabled = false
          if (!r.ok) return tell(r.d.error || '이름을 바꾸지 못했습니다.', true)
          name = r.d.name
          input.value = name
          var waiting = (r.d.told || []).filter(function (t) { return t.delivery === 'queued' }).length, old = (r.d.told || []).filter(function (t) { return t.delivery === 'older_version' }).length
          tell('「' + r.d.was + '」을(를) 「' + r.d.name + '」(으)로 바꿨습니다.' + (waiting ? ' 지금 닿지 않는 세션 ' + waiting + '개는 돌아오면 새 이름을 받습니다.' : '') + (old ? ' coworker 0.26 이하인 세션 ' + old + '개에서는 예전 이름으로 계속 보입니다.' : ''), false)
        })
        .catch(function () { go.disabled = false; tell('이 세션에 닿지 않습니다. 잠시 뒤 다시 해 주세요.', true) })
    }
    go.addEventListener('click', send)
    input.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); send() } })
    r.append(make('span', 'rnwho', who), input, go)
    return r
  }
  function open() {
    tell('', false)
    rows.replaceChildren(make('p', 'rnno', '불러오는 중입니다.'))
    box.showModal()
    fetch(location.pathname + '/data', { headers: { 'x-coworker-viewer': '1' } })
      .then(function (res) { if (!res.ok) throw new Error('no'); return res.json() })
      .then(function (d) {
        var list = [row('이 세션', d.me.name)]
        ;(d.links || []).forEach(function (l) {
          if (l.guest) list.push(make('p', 'rnno', l.name + ' · 게스트로 이어진 세션의 이름은 그 세션만 바꿀 수 있습니다.'))
          else if (l.private) list.push(make('p', 'rnno', l.name + ' · 개인용(1:1)으로 이어진 세션입니다. 그룹에 넣으면 여기서 이름을 바꿀 수 있습니다.'))
          else list.push(row('그룹의 세션 [' + l.id + ']', l.name, '[' + l.id + ']'))
        })
        rows.replaceChildren.apply(rows, list)
      })
      .catch(function () { rows.replaceChildren(make('p', 'rnno', '이 세션에 닿지 않습니다.')) })
  }
  document.getElementById('rnopen').addEventListener('click', open)
  document.getElementById('rnclose').addEventListener('click', function () { box.close() })
})()
</script>
<dialog id="rnbox" aria-labelledby="rntitle">
  <h2 id="rntitle">이름 바꾸기</h2>
  <p>브릿지를 닫거나 다시 연결하지 않아도 됩니다. 바꾼 이름은 이어진 모든 세션에 바로 갑니다. 같은 그룹의 세션이면 남의 세션 이름도 바꿀 수 있습니다. 대화, 방, 그룹, 고정 접근키는 그대로입니다.</p>
  <div id="rnrows"></div>
  <p id="rninfo" role="status"></p>
  <div class="row"><button class="chip" id="rnclose" type="button">닫기</button></div>
</dialog>
<style>
#rnrows { display: grid; gap: 10px; margin: 12px 0; }
#rnrows .rnrow { display: grid; grid-template-columns: 1fr auto; gap: 6px 8px; align-items: center; }
#rnrows .rnwho { grid-column: 1 / -1; font-size: 13px; color: var(--muted); }
#rnrows input { min-width: 0; padding: 8px 10px; border-radius: 10px; border: 1px solid var(--line); background: var(--soft); color: var(--text); font: inherit; }
#rnrows .rnno { font-size: 13px; color: var(--muted); }
#rninfo.bad { color: var(--warn); }
</style>
</body>
</html>
`
