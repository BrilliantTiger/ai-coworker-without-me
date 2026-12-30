'use strict'
// coworker 수집 현황. 수집 서버의 /v1/summary 를 읽어 그리고, /v1/changes 로 새 사건을 기다렸다가 다시 그린다.
// 그래프 아래에 원본 행(/v1/rows)을 표로 보인다. 그래프의 막대와 표의 「원본」을 누르면 그 숫자를 이루는 행만 걸러 보인다.
// 사람을 가리는 이름은 없다. 묶는 단위는 설치(무작위 설치 id)다.
// 받은 글(신고 글, 오류 글)은 모두 textContent 로만 넣는다. HTML 로 풀어 넣는 길은 쓰지 않는다. 그림은 SVG 를 직접 그린다.
;(function () {
  var cfg = window.METRICS_CONFIG || {}
  var app = document.getElementById('app')
  var live = document.getElementById('live')
  var tip = document.getElementById('tip')
  var daysSel = document.getElementById('days')
  var rangeBox = document.getElementById('range'), dfrom = document.getElementById('dfrom'), dto = document.getElementById('dto')
  // 기간: 최근 며칠, 전체 기간, 직접 고른 날(끝일은 그날을 포함한다). 날은 한국 시간이다.
  var MAX_SPAN_DAYS = 3660
  function periodOk() { return daysSel.value !== 'custom' || (!!dfrom.value && !!dto.value && dfrom.value <= dto.value && (Date.parse(dto.value) - Date.parse(dfrom.value)) / 86400000 <= MAX_SPAN_DAYS) }
  function periodQ() {
    if (daysSel.value === 'all') return 'all=1'
    if (daysSel.value === 'custom') return 'from=' + dfrom.value + '&to=' + dto.value
    return 'days=' + daysSel.value
  }
  // 그래프의 한 칸이 한 주일 때, 그 칸의 첫날 → 끝날.
  var binEnd = null
  var testBox = document.getElementById('test')
  var SVG = 'http://www.w3.org/2000/svg'
  var last = -1
  var round = 0

  // 지표마다 어떻게 셌는지 한 줄. 서버의 metrics/summary.ts 가 이대로 센다.
  var DEFS = {
    installs: '설치 = 컴퓨터 계정 하나에 한 번 만드는 무작위 설치 id 입니다(그 계정의 coworker 홈 ~/.coworker 에 둡니다). 사람 수가 아닙니다: 한 사람이 PC 두 대를 쓰면 둘입니다. 같은 계정에서 쓰는 Claude Code · Codex · Antigravity 플러그인과 저장소에서 직접 돌리는 coworker 는 같은 홈을 써서 하나로 셉니다(COWORKER_HOME 을 따로 준 것만 따로 셉니다). 전체 설치 = 수집을 시작한 뒤 지금까지 한 번이라도 사건을 보낸 설치(고른 기간과 상관없음). 쓴 설치 = 고른 기간 안에 사건이 하나라도 온 설치. 신규 설치 = 그 설치의 첫 사건이 고른 기간 안에 온 것. 수집은 0.27.0(2026-12-23)부터라, 그 전부터 쓰던 곳은 0.27.0 이상으로 올린 뒤 처음 켠 날에 「신규」로 보입니다. 진짜 새로 깐 곳과 가를 수 없습니다. 설치 id 파일이나 coworker 홈을 지우면 새 설치로 보입니다. 업데이트 = 그 설치가 전에 보낸 어느 판보다도 높은 판의 사건을 처음 보낸 때(올린 뒤 세션을 다시 켠 때)입니다. 올리고 아직 켜지 않은 곳은 보이지 않습니다. 옛 판 세션이 남아 두 판의 사건이 번갈아 와도 한 번만 세고, 설치의 첫 판은 신규이지 업데이트가 아닙니다. 판은 숫자로 견줍니다(0.9.0 은 0.10.0 보다 낮음). 쓰는 곳이 아직 적으니 비율이 아니라 설치 수와 횟수를 그대로 봅니다.',
    installVersions: '「지금 이 판」 = 그 설치가 지금까지 보낸 가장 높은 판입니다(옛 판 세션이 남아 옛 판 사건을 계속 보내도 깔린 것은 가장 높은 판입니다). 예전의 이 표는 「기간 안에 마지막으로 보낸 판」이었습니다. 같은 계정의 다른 AI 도구에 옛 판 플러그인이 남아 있어도 그 설치는 가장 높은 판으로 셉니다. 「지금 이 판」과 「최근 7일」은 고른 기간과 상관없이 지금을 기준으로 하고(최근 7일 = 지금부터 7일 안에 사건이 옴), 「처음 보인」과 「올라온」은 전체와 고른 기간 안의 수를 함께 적습니다.',
    draftUse: '질문 창이나 대화 보기 화면에서 사람이 답한 결정 요청(「답 안 함」 제외)을, 미리 채운 답안(추천 답)을 어떻게 했는지로 나눈 것. 0.30.0 부터 모은다. 그대로 = 답안과 같은 글(띄어쓰기 · 줄바꿈 차이는 같은 것으로 본다). 고쳐서 / 새로 씀 = 그 PC 에서 두 글의 낱말을 견줘, 답안의 낱말이 절반 넘게 남았으면 고친 것, 아니면 새로 쓴 것으로 가른다(기준은 하나의 어림이다). 다른 보기 = 보기를 고르고 답안은 그대로 두었거나 비웠다. 모름 = 답안이 있었지만 0.30.0 보다 옛 판이라 갈래가 없다. AI 대화에서 글로 답한 것은 무엇을 보고 답했는지 알 수 없어 여기에 없다. 글 자체는 모으지 않는다. 「처음 쓰는 설치」는 그 설치의 첫 사건부터 7일 안에 답한 것이다.',
    seenInput: '대화 보기 화면이 「사람이 봄」을 알린 때에 사람의 입력(누름 · 휠 · 글자침)이 있었는지. 0.30.0 부터 모은다. 화면은 탭이 가려져 있지 않고 그 대화가 열려 있으면 새 글이 오는 대로 곧바로 「사람이 봄」을 알린다(누르지 않아도). 「입력이 있던 때」 = 알리기 앞 10초 안에 입력이 있었다. 「입력이 없던 때」는 그 뒤 첫 입력까지 걸린 구간으로 나눴다. 입력이 끝내 없던 것은 화면을 그대로 닫았거나 아직 켜 둔 것이다. 알 수 없는 것: 입력이 없었다고 안 본 것은 아니다(읽기만 했을 수 있다). 질문 창은 AI 도구가 그리는 창이라 그 안의 누름 · 스크롤은 알 길이 없다: 창은 「띄운 때」와 「닫히거나 답이 돌아온 때」만 안다(위 「질문 창이 뜬 뒤 닫히기까지」).',
    aiOpened: '사람이 대화 보기 화면의 목록에서 대화를 골라 연 횟수와, 그 가운데 내 AI가 스스로 쓴 답이 지난번 연 뒤로 새로 있던 대화를 연 횟수. 0.30.0 부터 모은다. 「새 글 따라가기」로 저절로 열린 것은 세지 않는다. 알 수 없는 것: 이미 열어 둔 대화에 AI의 답이 올라와 그대로 본 것은 「열어 본」 횟수에 없다. 그 뒤 사람이 직접 다시 답한 횟수는 위 「AI가 스스로 답한 뒤 사람이 직접 다시 답함」에 있다. 세션 수는 그 설치가 그날 쓴 세션 수다.',
    screen: '대화 보기 화면을 연 때의 모습. 0.30.0 부터 모은다. 설정과 대화 수는 설치마다 기간 안의 마지막 것을 센다. 창 너비는 구간만 온다(좁음 = 860 이하: 목록이 대화 위로 올라가는 모양, 보통 = 1280 이하, 넓음 = 그보다 큼. 픽셀 값은 모으지 않는다). 대화 수는 그 세션의 화면 목록에 쌓여 있는 대화 수다(여럿에게 한 번에 보낸 질문은 하나, 게스트와의 대화는 세지 않는다).',
    follow: '「새 글 따라가기」가 켜져 있어 화면이 저절로 다른 대화로 넘어간 횟수와, 그 뒤 사람이 앞에 보던 대화를 목록에서 다시 고른 횟수. 「곧바로」의 기준을 하나로 정하지 않고 구간으로 보인다. 0.30.0 부터 모은다.',
    lostFind: '「실시간」이 「끊김」으로 바뀐 횟수 = 화면과 이 PC 의 세션 사이가 끊긴 것(세션이 꺼졌거나 다시 켜지는 중). 상대 세션과의 연결이 끊긴 것(불편 신호의 「끊김」)과는 다른 것이다. 찾기 = 화면에서 Ctrl+F · Cmd+F 를 누른 횟수(찾은 말은 모으지 않는다). 0.30.0 부터 모은다.',
    panels: '참고로만 본다. 창이나 카드를 연 횟수와, 그 안에서 아무것도 하지 않고(단추 · 칸을 누르거나 글을 치거나 복사하지 않고) 닫은 횟수. 그냥 닫은 까닭이 이름이 어려워서인지, 그냥 확인만 한 것인지는 숫자로 알 수 없다. 몇 분께 직접 물어보며 함께 봐야 한다. 「접근키 발급」은 열면 바로 코드가 보이므로 보고 닫는 것이 보통의 쓰임일 수 있다. 0.30.0 부터 모은다.',
    visits: '참고로만 본다. 대화 보기 화면이 앞에 있던 시간(탭이 가려져 있지 않던 시간)을 설치 · 날마다 더해 구간으로 나눈 것. 오래 머문 것이 좋은 뜻인지 헤맨 것인지는 알 수 없다. 화면을 켜 두고 자리를 비운 시간도 든다. 0.30.0 부터 모은다.',
    keys: '접근키(연결 코드 · 고정 접근키)를 만든 수와, 그 가운데 실제로 그것으로 연결된 수. 0.30.0 부터 모은다. 코드 · 키의 값은 모으지 않는다. 게스트 접근키는 세지 않는다. 이미 이어진 상대에게 「고정 허용」으로 준 고정 접근키도 세지 않는다(이미 연결된 상대라 연결까지 갔는지 볼 것이 없다). 받은 사람이 누구인지는 모른다. 「버림」 = 쓰기 전에 화면에서 시간을 바꿔 다시 만든 코드. 알아 둘 것: AI가 브릿지를 열 때마다 코드가 하나 만들어지므로, 만든 수에는 사람이 누구에게도 주지 않은 코드가 들어 있다. 그래서 비율이 낮다고 초대가 어렵다는 뜻은 아니다. 「처음 쓰는 설치」 = 그 설치의 첫 사건부터 7일 안에 만든 것(수집을 시작한 12-23 전부터 쓰던 설치도 그날부터 7일은 여기에 든다).',
    retention: '처음 보인 날의 다음 날부터 7일째까지 다시 보인 설치. 처음 쓴 주(월요일부터)별. 「켜짐」 = 그 사이에 사건이 하나라도 있었다(세션이 켜지기만 해도). 「씀」 = 그 사이에 글을 주고받았거나, 대화 보기 화면을 열었거나, 결정했거나, 새로 연결했다. 수집을 시작한 날에 처음 보인 설치는 전부터 쓰던 것일 수 있어 뺐다(그 수를 따로 적는다). 그 뒤에 처음 보인 설치 가운데에도 전부터 쓰다가 늦게 새 판으로 올린 설치가 있을 수 있다. 7일이 아직 다 지나지 않았고 아직 다시 쓰지 않은 설치는 「아직 모름」이다. 고른 기간과 상관없이 전체 기간으로 센다.',
    sessionsNow: '정확한 값(표본). 한 시간에 한 번, 그 설치에서 그때 켜져 있는 AI 세션 수를 센 것이다(0.30.0 부터. 그 판 이상인 세션만 센다). 위 「하루에 쓴 세션 수」는 그날 사건을 보낸 세션 수로 본 어림이고, 이것은 같은 순간에 켜 둔 수다.',
    survey: '대화 보기 화면 안의 작은 카드로 한 번 묻는 한 물음의 답(0.30.0 부터). 고르지 않아도 되고 닫으면 다시 뜨지 않는다. 설치마다 마지막 답 하나를 센다. 고른 기간과 상관없이 전체를 센다. 글로 쓰는 칸은 없다.',
    stale: '결정 = 사람 결정 요청(질문 창). 생긴 지 24시간이 지났거나 이미 답한 결정 요청 가운데, 24시간 안에 답하지 않은 비율. 「답 안 함」은 답으로 치지 않고, 브릿지가 닫혀 끝난 것은 뺀다. 「직접 할 일」은 아직 수집 불가(기능 없음).',
    grasp: '대화 보기 화면을 연 때부터 그 화면에서 첫 행동(답하기 · 봤음 · 글 쓰기)을 한 때까지의 가운데값. 근사치 — PRD 의 정의(사람이 상황을 말하는 데 걸린 시간)는 사람을 앉혀 재야 한다.',
    opened: '답한 결정 요청 가운데, 요청이 생긴 뒤 답하기 전에 대화 보기 화면에서 그 대화의 원문을 본 비율.',
    edited: '종류나 차례를 사람이 고치는 기능이 아직 없다. 기능이 생기면 이 자리에 센다.',
    perDay: '설치마다 (기간 안에 생긴 결정 요청 수 ÷ 그 설치의 사건이 하나라도 있던 날 수)를 구해 평균한 것. 「확인만」(봤음 표시)과 「직접 할 일」은 넣지 않았다.',
    decided: '보낸 답 가운데 사람이 정한 답과 AI가 스스로 답한 것의 수. 「답 안 함」은 뺀다. (PRD 01절 문제 5)',
    who: '설치(무작위 설치 id)와 사건을 국가 · 지역 · 언어 · AI 도구 · 모델 · effort 로 나눈 것. 사람 이름과 세션 이름은 없다. 국가 · 지역은 수집 서버가 사건을 받을 때 보낸 쪽 주소로 찾아 그 둘만 남긴 것이다(주소는 저장하지 않는다. VPN 이면 다르게 나올 수 있다. IP Geolocation by DB-IP). 언어는 그 PC 의 언어 설정, 모델과 effort 는 그 세션이 연결한 상대에게 보이는 값이다. 한 설치가 여러 값으로 보냈으면 값마다 한 번씩 센다. 0.29.0 보다 옛 판의 사건에는 언어 · 모델 · effort 가 없어 「모름」이다. 「언어(PC 환경)」는 coworker 프로세스가 물려받은 환경 값이라, 터미널이 영어 환경이면 한국어를 쓰는 사람도 en-US 로 나온다. 「화면 언어(브라우저)」는 대화 보기 화면을 연 브라우저의 언어 설정이고 화면을 연 사건에만 있다.',
    why: '기간 안에 생긴 결정 요청(질문 창)을 세 갈래의 신호로 나눠 본 것. 한 요청이 여러 신호에 함께 잡힐 수 있어 더해서 100% 가 되지 않는다. 숫자는 「무슨 일이 있었는지」까지만 말하고 「왜」는 말하지 못한다: 갈래마다 아래에 이 숫자로 알 수 없는 것을 적었다. 쓰는 사람이 아직 적으니 건수와 설치 수를 그대로 본다.',
    afterClose: '질문 창을 답 없이 닫은(「보낼 답」을 비운 채 닫은 것 포함) 결정 요청마다, 처음 닫은 때부터 그 요청이 끝난 때까지. 「AI 대화에서」는 창이 아니라 AI 도구의 대화에 답이 나간 것이고, 그 답이 「사람이 정함」으로 나갔는지는 같은 대화에 그때 나간 답의 표시로 가른다. 표시가 없으면 사람이 말해 AI가 옮긴 것인지 AI가 스스로 답한 것인지 알 수 없다.',
    together: '설치(PC)마다 결정 요청이 생긴 때부터 끝난 때(답함 · 「답 안 함」 · 끝남)까지를 기다린 것으로 보고 겹친 것을 센다. 끝 사건이 없는 요청(세션이 그냥 꺼짐)은 그 세션의 마지막 사건 때까지 기다린 것으로 본다. 기간 하루 전보다 앞서 생겨 아직 기다리는 요청은 여기에 보이지 않는다(「전체 기간」으로 보면 든다).',
    windows: '질문 창을 띄운 때부터 답 없이 닫힌 때까지를 구간으로 나눈 것. 「뜨자마자」의 기준은 정하지 않았다. 알아 둘 것: 1.5초 안에 닫힌 창은 coworker 가 「앱이 창을 띄우지 못했다」로 처리해 따로 세므로(맨 오른쪽 칸), 「1초 안」 칸은 보통 비어 있다. 질문 창은 AI 도구가 그리는 창이라 그 안에서 사람이 무엇을 눌렀는지는 모은 적이 없고 모을 수도 없다.',
    questions: '사람이 답할 것 = 결정 요청(질문 창). AI가 답할 것 = 상대에게서 받은 질문 가운데 「사람 결정 필요」와 「답 필요 없음」 표시가 없는 것. AI 몫은 글이 아니라 대화 단위로 잇는다(글 id 는 모으지 않는다): 받은 질문 뒤에 그 대화로 나간 첫 답이 그때까지의 질문을 답한 것으로 센다.',
    afterDecision: '사람이 답한 결정 요청마다, 답한 때부터 그 대화에 상대의 다음 글이 온 때까지. 「끝남」은 그 뒤 그 대화에 합의문이나 닫힘 글이 오간 것이다.',
    aiThenHuman: 'AI가 스스로 보낸 답(「사람이 정함」 표시가 없는 답) 가운데, 그 뒤 같은 대화에 사람이 정한 답이 나간 횟수. 사람이 그 대화를 「열어 보기만」 한 횟수는 아래 「AI가 답한 대화를 사람이 열어 봄」에 있다(0.30.0 부터).',
    sessions: '어림이다. 설치 · 날마다 그날 사건을 보낸 세션(브릿지를 연 세션)의 수를 센 것. 세션이 꺼진 때는 모으지 않으므로 「같은 순간에 켜 둔 수」가 아니라 「그날 쓴 세션 수」다. 브릿지를 열지 않은 세션은 세지 못한다. 오른쪽 칸은 설치마다 가장 많았던 날로 나눈 것이다.',
    withWhom: '어림이다. 사건에 실린 상대 세션(알아볼 수 없는 id)이 같은 설치(같은 PC)의 세션인지 다른 설치의 세션인지를 서버에서 이어 본 것. 「모름」은 그 상대가 기간 안에 사건을 보낸 적이 없는 것이다(옛 판, 수집 전). 게스트는 어느 사건에도 없으므로 여기에도 없다. 다른 설치가 내 다른 PC 인지, 팀 동료인지, 다른 회사 사람인지는 알 수 없다.',
    opens: '참고로만 본다. 대화 보기 화면을 연 횟수이고, 설치가 화면을 한 번이라도 연 날마다 그날 연 횟수를 센 것이다. 많이 열었다는 것이 잘 쓴다는 뜻인지 헤맨다는 뜻인지는 이 숫자로 알 수 없다. 머문 시간은 아래 「참고: 대화 보기 화면이 앞에 있던 시간」에 있다(0.30.0 부터, 그것도 참고로만).',
    firstRun: '기간 안에 첫 사건이 온 설치만 본다. 첫 사건부터 단계마다 처음 닿은 때까지의 가운데값. 「멈춘 설치」는 그 단계까지 차례로 닿고 다음 단계에 닿지 않은 설치다. 수집은 0.27.0(2026-12-23)부터라, 그 전부터 쓰던 설치의 첫 사건은 설치한 때가 아니라 판을 올린 뒤 처음 켠 때다. 그런 설치는 「연결됨」을 이어 둔 브릿지를 되살린 때로 센다.',
    features: '대화 보기 화면의 기능마다 사람이 쓴 횟수(마우스 · 터치 · 키보드 모두)와 한 번이라도 쓴 설치 수. 보여 주기만 하는 자리는 그 자리를 누른 횟수다. 한 번도 쓰이지 않은 기능은 0 으로 보인다. 화면 코드가 스스로 한 것은 세지 않는다. 0.29.0 부터 모은다. 적게 눌렸다고 필요 없다는 뜻은 아니다: 못 찾아서 안 눌렀을 수도 있다.',
  }
  var PAIN = {
    'task.dismissed': '질문 창을 답 없이 닫음', 'task.reminded': '답이 없어 다시 알림', 'task.declined': '「답 안 함」으로 넘김',
    'link.down': '연결 끊김', 'link.still_down': '끊긴 채 오래감', 'link.connect_failed': '연결 실패', 'link.rejoin_failed': '다시 연결 실패', 'link.cannot_rejoin': '다시 연결할 수 없음',
    'link.relay_error': '중계 서버 오류', 'link.pc_paused': 'PC가 잠들었다 깸', 'link.pc_moved': 'PC가 다른 망으로 옮겨짐', 'link.clock_differs': 'PC 시계가 다름', 'link.undelivered': '전달되지 않음',
    'link.refused_in': '들어온 연결을 거절', 'link.refused_out': '연결이 거절됨', 'link.peer_ai_silent': '상대 AI가 읽지 않음',
    'blocked.secret': '비밀값이 있어 막힌 전송', 'blocked.guest_info': '이 컴퓨터에 관한 것이 있어 막힌 전송(게스트)', 'blocked.view_link': '대화 보기 링크가 있어 막힌 전송',
    'tool.error': '도구 호출 오류', 'tool.retry': '오류 뒤 같은 도구 다시 호출', 'listen.no_channel': '채널 없이 시작', 'listen.hint': '듣기 안내가 나감', 'listen.cut': '듣기가 끊김',
    'update.rejected': '새 판을 거절', 'update.install_failed': '새 판 설치 실패', 'keeper.took_over': '세션이 닫혀 지킴이가 넘겨받음', 'restore.failed': '브릿지 되살리기 실패',
    'viewer.error': '화면의 요청이 거절됨', 'viewer.script_error': '화면 스크립트 오류', 'spool.dropped': '보내지 못하고 버린 사건', 'delay.ai_slow': 'AI가 받은 글을 10분 넘게 읽지 않음',
  }
  // [칸, 이름, 원본 행을 고르는 조건]
  var USAGE = [['sessions', '세션', { type: 'session' }], ['bridges', '연 브릿지', { type: 'bridge', what: 'opened' }], ['connections', '연결', { type: 'peer', what: 'connected' }], ['questions', '보낸 질문', { type: 'msg' }], ['answers', '보낸 답', { type: 'msg' }], ['notes', '보낸 알림', { type: 'msg' }], ['agreements', '합의문', { type: 'msg' }], ['received', '받은 글', { type: 'msg' }]]
  var TYPES = { key: '접근키', install: '켜 둔 세션 수', survey: '한 물음', session: '세션', bridge: '브릿지', peer: '연결한 상대', msg: '주고받은 글', task: '사람 결정 요청', delay: '읽기까지 걸린 시간', link: '연결 상태', blocked: '막힌 전송', tool: '도구 호출', listen: '듣기', update: '새 판', keeper: '지킴이', restore: '되살리기', viewer: '대화 보기 화면', rename: '이름 바꾸기', spool: '대기열', error: '오류', report: '직접 남긴 신고' }
  var KINDS = { discomfort: '불편', bug: '버그', idea: '제안' }

  function h(tag, cls, text) {
    var e = document.createElement(tag)
    if (cls) e.className = cls
    if (text !== undefined && text !== null) e.textContent = String(text)
    for (var i = 3; i < arguments.length; i++) if (arguments[i]) e.appendChild(arguments[i])
    return e
  }
  function s(tag, attrs, text) {
    var e = document.createElementNS(SVG, tag)
    for (var k in attrs) e.setAttribute(k, attrs[k])
    if (text !== undefined) e.textContent = String(text)
    return e
  }
  var pct = function (v) { return v === null || v === undefined ? '—' : Math.round(v * 100) + '%' }
  var num = function (v, d) { return v === null || v === undefined ? '—' : (Math.round(v * Math.pow(10, d || 0)) / Math.pow(10, d || 0)).toLocaleString('ko-KR') }
  function dur(ms) {
    if (ms === null || ms === undefined) return '—'
    if (ms < 1000) return ms + '밀리초'
    if (ms < 60000) return Math.round(ms / 100) / 10 + '초'
    if (ms < 3600000) return Math.round(ms / 6000) / 10 + '분'
    return Math.round(ms / 360000) / 10 + '시간'
  }
  var md = function (day) { return Number(day.slice(5, 7)) + '/' + Number(day.slice(8, 10)) }
  function when(iso) {
    var d = new Date(iso)
    var p = function (n) { return (n < 10 ? '0' : '') + n }
    return d.getMonth() + 1 + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
  }

  function showTip(ev, lines) {
    tip.textContent = ''
    lines.forEach(function (l, i) { tip.appendChild(h('div', i ? '' : 'tiphead', l)) })
    tip.hidden = false
    var x = Math.min(ev.clientX + 12, window.innerWidth - tip.offsetWidth - 8)
    tip.style.left = Math.max(8, x) + 'px'
    tip.style.top = Math.max(8, ev.clientY - tip.offsetHeight - 10) + 'px'
  }
  var hideTip = function () { tip.hidden = true }

  // 날마다의 값 하나를 막대로. 목표가 있으면 점선과 글로 함께 보인다. 값이 없는 날은 비워 둔다.
  // points: [{day, value(null 가능), label}], opts: {max, target, targetLabel, fmt, kind:'bar'|'line', second:[...]}
  function chart(points, opts) {
    var W = 560, H = 150, L = 34, R = 8, T = 12, B = 22
    var vals = points.map(function (p) { return (p.value || 0) + (p.second || 0) })
    var max = Math.max(opts.max || 0, opts.target ? opts.target * 1.25 : 0, Math.max.apply(null, vals.concat([0])))
    if (!max) max = 1
    var svg = s('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'chart', role: 'img', 'aria-label': opts.title || '' })
    var y = function (v) { return T + (H - T - B) * (1 - v / max) }
    var step = (W - L - R) / points.length
    ;[0, max].forEach(function (v) {
      svg.appendChild(s('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: 'grid' }))
      svg.appendChild(s('text', { x: L - 6, y: y(v) + 4, class: 'axis end' }, opts.fmt(v)))
    })
    var every = Math.ceil(points.length / 7)
    points.forEach(function (p, i) {
      var x = L + step * i
      if (i % every === 0 || i === points.length - 1) svg.appendChild(s('text', { x: x + step / 2, y: H - 6, class: 'axis mid' }, md(p.day)))
      var bw = Math.max(2, Math.min(22, step - 2))
      var bx = x + (step - bw) / 2
      if (p.value !== null && p.value !== undefined && (p.value > 0 || p.second > 0 || opts.zero)) {
        var top = y(p.value)
        var hh = Math.max(p.value > 0 ? 2 : 1, y(0) - top)
        svg.appendChild(s('rect', { x: bx, y: y(0) - hh, width: bw, height: hh, rx: Math.min(3, bw / 2), class: 'bar' }))
        if (p.second) {
          var h2 = Math.max(2, y(0) - y(p.second) - 2)
          svg.appendChild(s('rect', { x: bx, y: y(0) - hh - 2 - h2, width: bw, height: h2, rx: Math.min(3, bw / 2), class: 'bar second' }))
        }
      }
      var hit = s('rect', { x: x, y: T, width: step, height: H - T - B, class: 'hit', tabindex: 0 })
      var say = function (ev) { showTip(ev.clientX !== undefined ? ev : { clientX: hit.getBoundingClientRect().left, clientY: hit.getBoundingClientRect().top }, [binEnd ? p.day + ' ~ ' + binEnd[p.day] + ' (한 주)' : p.day].concat(p.label).concat(opts.pick ? [binEnd ? '누르면 이 주의 원본 행' : '누르면 이 날의 원본 행'] : [])) }
      hit.addEventListener('mousemove', say)
      hit.addEventListener('focus', say)
      hit.addEventListener('mouseleave', hideTip)
      hit.addEventListener('blur', hideTip)
      if (opts.pick) {
        hit.setAttribute('class', 'hit pick')
        hit.setAttribute('role', 'button')
        hit.setAttribute('aria-label', p.day + ' 의 원본 행 보기')
        var go = function () { hideTip(); showRaw(Object.assign(binEnd ? { from: p.day, to: binEnd[p.day] } : { day: p.day }, opts.pick)) }
        hit.addEventListener('click', go)
        hit.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); go() } })
      }
      svg.appendChild(hit)
    })
    if (opts.target) {
      svg.appendChild(s('line', { x1: L, x2: W - R, y1: y(opts.target), y2: y(opts.target), class: 'target' }))
      svg.appendChild(s('text', { x: W - R, y: y(opts.target) - 5, class: 'axis end targetlabel' }, opts.targetLabel))
    }
    return svg
  }
  // 작은 흐름 그림(표의 한 칸). 값만 보인다.
  function spark(values, title) {
    var W = 120, H = 24
    var max = Math.max.apply(null, values.concat([1]))
    var svg = s('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'spark', role: 'img', 'aria-label': title })
    var step = W / values.length
    values.forEach(function (v, i) {
      var hh = v ? Math.max(2, (H - 2) * (v / max)) : 1
      svg.appendChild(s('rect', { x: i * step + 0.5, y: H - hh, width: Math.max(1, step - 1.5), height: hh, rx: 1, class: v ? 'bar' : 'bar none' }))
    })
    return svg
  }
  function table(head, rows, cls) {
    var t = h('table', cls || '')
    var tr = h('tr')
    head.forEach(function (c) { tr.appendChild(h('th', '', c)) })
    t.appendChild(h('thead', '', null, tr))
    var body = h('tbody')
    rows.forEach(function (r) {
      var row = h('tr')
      r.forEach(function (c) { row.appendChild(c instanceof Node ? h('td', '', null, c) : h('td', '', c)) })
      body.appendChild(row)
    })
    t.appendChild(body)
    return h('div', 'scroll', null, t)
  }
  // ex: 분석 화면의 예시 이름. 있으면 같은 것을 분석 화면에서 여는 길을 단다(거기서 조회를 고치고 다른 그래프로 본다).
  function section(title, note, ex) {
    var sec = h('section', 'block')
    sec.appendChild(h('h2', '', title))
    if (note) sec.appendChild(h('p', 'note', note))
    if (ex) {
      var a = h('a', 'tolink toan', '분석에서 열기')
      a.href = 'analysis.html#ex=' + encodeURIComponent(ex)
      a.setAttribute('aria-label', title + ' 을(를) 분석에서 열기')
      sec.appendChild(a)
    }
    return sec
  }
  // 목표와 견준 상태. 색이 아니라 모양과 말로 보인다.
  function state(value, target, lowerIsBetter) {
    if (value === null || value === undefined) return '○ 아직 자료 없음'
    var ok = lowerIsBetter ? value <= target : value >= target
    return ok ? '● 목표 안' : '◐ 목표 밖'
  }


  // 건수와 설치 수를 함께. 쓰는 사람이 적어 비율만으로는 오해한다.
  function cn(x, unit) { return num(x.n) + (unit || '건') + ' · 설치 ' + num(x.installs) + '곳' }
  function sub(title) { return h('h3', 'subhead', title) }
  var AFTER = { window: '다시 뜬 질문 창에서 답함', web: '대화 보기 화면에서 답함', chat_human: 'AI 대화에서 — 「사람이 정함」으로 나감', chat_ai: 'AI 대화에서 — 사람이 정했다는 표시 없이 나감', chat: 'AI 대화에서 — 나간 답을 찾지 못함', declined: '「답 안 함(나중에)」으로 넘김', replaced: '새 질문으로 바뀌어 끝남', bridge_closed: '브릿지를 닫아 끝남', none: '아직 답 없음' }
  var STEPS = { connected: '연결됨', opened: '대화 보기 화면을 처음 엶', question: '첫 질문(보내거나 받음)', answer: '첫 답(보내거나 받음)' }
  function drawWhy(d) {
    var w = d.why, t = w.tasks
    var wy = section('사람이 왜 답하지 못했나', DEFS.why)
    wy.appendChild(h('p', 'lead', '기간 안에 생긴 결정 요청 ' + cn(t.created) + ' → 답함 ' + cn(t.answered) + ' · 「답 안 함」 ' + cn(t.declined) + ' · 답 없이 끝남 ' + cn(t.ended) + ' · 아직 기다림 ' + cn(t.waiting) + (t.answer_ms !== null ? ' · 답하기까지 가운데값 ' + dur(t.answer_ms) : '')))
    var three = h('div', 'three')
    var task = function (what) { return { type: 'task', what: what } }
    ;[
      ['못 봤을 수 있다', [
        ['질문 창을 띄운 기록이 없음', w.unseen.never_shown, task('created')],
        ['앱이 질문 창을 띄우지 못함', w.unseen.not_shown, task('dismissed')],
        ['하루 안에 답하지 않음 (PRD ①과 같은 셈)', w.unseen.stale, task('created')],
        ['답이 없어 다시 알림 (모두 ' + num(w.unseen.reminded.reminders) + '번)', w.unseen.reminded, task('reminded')],
      ], '알 수 없는 것: 창이 떴어도 사람이 자리에 있었는지, 다른 창에 가렸는지. 지금은 「창을 띄웠다」까지만 안다. 대화 보기 화면에서 「사람이 봄」을 알린 때에 사람의 입력이 있었는지는 바로 아래 「사람이 봄과 사람의 입력」에 있다(0.30.0 부터).'],
      ['봤지만 정하기 어려웠을 수 있다', [
        ['질문 창을 보고 답 없이 닫음', w.hard.closed, task('dismissed')],
        ['닫았다가 나중에 답함', w.hard.came_back, task('answered')],
        ['「답 안 함(나중에)」으로 넘김', w.hard.declined, task('answered')],
        ['답하기 전에 대화 원문을 엶', w.hard.opened_source, task('answered')],
      ], '알 수 없는 것: 닫은 까닭이 판단이 어려워서인지, 바빠서 미룬 것인지. 원문을 연 것도 「요약만으로는 모자랐다」와 「그냥 확인했다」를 가르지 못한다.'],
      ['보기에 하고 싶은 답이 없었을 수 있다', [
        ['보기가 있던 요청', w.nofit.had_options, task('created')],
        ['보기가 없던 요청', w.nofit.no_options, task('created')],
        ['보기가 있는데 직접 써서 답함', w.nofit.wrote, task('answered')],
        ['보기를 고르고 글도 덧붙임', w.nofit.both, task('answered')],
        ['「보낼 답」을 비운 채 닫음', w.nofit.empty, task('dismissed')],
      ], '알 수 없는 것: 직접 쓴 답이 보기에 없던 답인지, 같은 뜻을 제 말로 쓴 것인지(글은 모으지 않는다). 추천 답을 그대로 보냈는지 고쳤는지는 바로 아래 「추천 답을 어떻게 보냈나」에 있다(0.30.0 부터).'],
    ].forEach(function (b) {
      var box = h('div', 'whybox', null, sub(b[0]))
      box.appendChild(table(['신호', '결정 요청', '설치', ''], b[1].map(function (r) { return [r[0], num(r[1].n) + '건', num(r[1].installs) + '곳', rawLink(r[0], r[2])] })))
      box.appendChild(h('p', 'note', b[2]))
      three.appendChild(box)
    })
    wy.appendChild(three)

    var ac = w.after_close
    wy.appendChild(sub('답 없이 닫은 질문은 그 뒤 어디에서, 얼마 만에 답을 받았나'))
    wy.appendChild(h('p', 'note', DEFS.afterClose))
    wy.appendChild(h('p', 'lead', '질문 창을 답 없이 닫은 결정 요청 ' + cn(ac)))
    wy.appendChild(table(['그 뒤', '결정 요청', '설치', '닫은 때부터 (가운데값)', '가장 오래', ''], ac.by.map(function (x) {
      return [AFTER[x.key] || x.key, num(x.n) + '건', num(x.installs) + '곳', dur(x.median_ms), dur(x.max_ms), rawLink(AFTER[x.key] || x.key, task(x.key === 'none' ? 'dismissed' : x.key === 'replaced' || x.key === 'bridge_closed' ? 'ended' : 'answered'))]
    }), 'wide'))

    var wn = w.windows
    wy.appendChild(sub('질문 창이 뜬 뒤 답 없이 닫히기까지 (AI 도구별)'))
    wy.appendChild(h('p', 'note', DEFS.windows))
    if (!wn.by.length) wy.appendChild(h('p', 'none', '○ 기간 안에 띄운 질문 창이 없음'))
    else wy.appendChild(table(['AI 도구', '창을 띄움', '창에서 답함', '1초 안에 닫힘', '1~3초', '3~10초', '10초 뒤', '닫은 것 가운데 답 칸이 빔', '창을 못 띄움(1.5초 안)', '설치', ''], wn.by.map(function (x) {
      return [x.app || '모름', num(x.shown) + '번', num(x.answered) + '번', num(x.closed[0]) + '번', num(x.closed[1]) + '번', num(x.closed[2]) + '번', num(x.closed[3]) + '번', num(x.empty) + '번', num(x.not_shown) + '번', num(x.installs) + '곳', rawLink((x.app || '모름') + ' 의 닫힌 창', x.app ? { type: 'task', what: 'dismissed', app: x.app } : task('dismissed'))]
    }), 'wide'))

    var tg = w.together
    wy.appendChild(sub('한 PC에서 결정 요청 여러 개가 함께 기다린 횟수'))
    wy.appendChild(h('p', 'note', DEFS.together))
    var dist = Object.keys(tg.max_by_install).sort(function (a, b) { return a - b }).map(function (k) { return k + '개까지: ' + tg.max_by_install[k] + '곳' }).join(' · ')
    wy.appendChild(table(['무엇', '값', ''], [
      ['기간 안에 생긴 결정 요청', num(tg.tasks) + '건', rawLink('생긴 결정 요청', task('created'))],
      ['둘 이상이 함께 기다리기 시작한 횟수', num(tg.times) + '번', ''],
      ['다른 요청이 기다리는 중에 새로 생긴 요청', num(tg.overlapped) + '건', ''],
      ['한 설치에서 가장 많이 함께 기다린 수', num(tg.max) + '개', ''],
      ['둘 이상이 함께 기다린 적이 있는 설치', num(tg.installs) + '곳 (결정 요청이 있던 설치 ' + num(t.created.installs) + '곳 가운데)', ''],
      ['설치마다 가장 많았던 수', dist || '—', ''],
      ['끝난 때를 모르는 요청 (세션의 마지막 사건 때까지로 봄)', num(tg.unknown_end) + '건', ''],
    ]))
    return wy
  }
  function drawFlow(d) {
    var w = d.why, out = []
    var q = section('받은 질문과 답: 사람이 답할 것과 AI가 답할 것', DEFS.questions)
    var hq = w.questions.human, aq = w.questions.ai
    q.appendChild(table(['누가 답할 것', '받음', '답함', '「답 안 함」', '답 없이 끝남', '남음', ''], [
      ['사람 (결정 요청)', cn(hq.received), cn(hq.answered), cn(hq.declined), cn(hq.ended), cn(hq.waiting), rawLink('결정 요청', { type: 'task' })],
      ['AI (받은 질문)', cn(aq.received), 'AI ' + cn(aq.by_ai) + ' / 사람이 정함 ' + cn(aq.by_human), '—', '—', cn(aq.waiting), rawLink('주고받은 글', { type: 'msg' })],
    ], 'wide'))
    out.push(q)
    var ad = w.after_decision
    var a = section('결정한 뒤: 그 대화의 다음 글까지', DEFS.afterDecision)
    var names = ['1분 안', '10분 안', '1시간 안', '하루 안', '그 뒤']
    a.appendChild(table(['무엇', '값', ''], [
      ['사람이 답한 결정 요청', cn(ad.decided), rawLink('답한 결정 요청', { type: 'task', what: 'answered' })],
      ['그 대화에 상대의 다음 글이 옴', cn(ad.got) + (ad.median_ms !== null ? ' · 가운데값 ' + dur(ad.median_ms) : ''), ''],
      ['다음 글까지 걸린 시간', names.map(function (n, i) { return n + ' ' + ad.by_bin[i] + '건' }).join(' · '), ''],
      ['그 뒤 합의문이나 닫힘으로 끝남', cn(ad.ended), ''],
      ['아직 다음 글도 끝도 없음', cn(ad.silent), ''],
    ]))
    out.push(a)
    var r = w.ai_then_human
    var ah = section('AI가 스스로 답한 뒤 사람이 직접 다시 답함', DEFS.aiThenHuman)
    ah.appendChild(h('p', 'lead', 'AI가 스스로 보낸 답 ' + cn(r.ai, '개') + ' 가운데, 그 뒤 같은 대화에 사람이 정한 답이 나간 것 ' + cn(r.human_after, '번')))
    ah.appendChild(chart(d.days.map(function (day) { var x = r.daily[day]; return { day: day, value: x.human_after, label: ['그날 AI가 스스로 보낸 답 ' + x.ai + '개', '그 가운데 뒤에 사람이 다시 답함 ' + x.human_after + '번'] } }), { fmt: function (v) { return String(Math.round(v)) }, pick: { type: 'msg' }, title: '날마다 AI가 답한 뒤 사람이 다시 답한 횟수' }))
    out.push(ah)
    var fr = w.first_run
    var f = section('처음 쓰는 설치의 흐름', DEFS.firstRun)
    f.appendChild(h('p', 'lead', '기간 안에 첫 사건이 온 설치 ' + num(fr.installs) + '곳 · 그 전부터 보이던 설치 ' + num(fr.old_installs) + '곳(이 표에 넣지 않음)'))
    f.appendChild(table(['단계', '닿은 설치', '첫 사건부터 (가운데값)', '여기서 멈춘 설치'], [['첫 사건 (처음 켬)', num(fr.installs) + '곳', '—', num(fr.stopped_at_start) + '곳']].concat(fr.steps.map(function (s) {
      return [STEPS[s.key] || s.key, num(s.reached) + '곳', dur(s.median_ms), s.key === 'answer' ? '—' : num(s.stopped) + '곳']
    }))))
    out.push(f)
    var vo = w.viewer_opens
    var o = section('참고: 대화 보기 화면을 하루에 연 횟수', DEFS.opens)
    o.appendChild(table(['무엇', '값', ''], [
      ['화면을 연 횟수', cn(vo, '번'), rawLink('화면을 연 사건', { type: 'viewer', what: 'opened' })],
      ['화면을 연 날 (설치 · 날)', num(vo.install_days) + '일', ''],
      ['연 날 하루에 연 횟수', vo.per_day_median === null ? '—' : '가운데값 ' + num(vo.per_day_median) + '번 · 가장 많은 날 ' + num(vo.per_day_max) + '번', ''],
    ]))
    out.push(o)
    return out
  }

  function avg(sum, n) { return n ? num(sum / n, 1) + '개' : '—' }
  function ratio(a, b) { return b ? pct(a / b) + ' (' + num(b) + ' 가운데 ' + num(a) + ')' : '—' }
  var DRAFT = [['kept', '그대로 보냄'], ['edited', '고쳐서 보냄'], ['rewritten', '지우고 새로 씀'], ['option', '다른 보기를 고름'], ['unknown', '모름 (옛 판)'], ['no_draft', '추천 답이 없던 요청']]
  var KEYKIND = { group: '그룹 코드', private: '개인용 코드', fixed: '고정 접근키' }
  var PANEL = { key_issue: '접근키 발급', rename: '이름 바꾸기', new_conv: '새 대화', report: '불편 · 버그 알리기' }
  // 0.30.0 부터 모으는 것 가운데 「왜 답하지 못했나」에 바로 닿는 둘. 맨 위 묶음 바로 아래에 둔다.
  function drawMoreTop(d) {
    var m = d.more, out = []
    var dr = section('추천 답을 어떻게 보냈나', DEFS.draftUse)
    var rows = function (x) { return DRAFT.map(function (k) { return cn(x[k[0]]) }) }
    dr.appendChild(table(['누구'].concat(DRAFT.map(function (k) { return k[1] })), [['모두'].concat(rows(m.draft.all)), ['처음 쓰는 설치 (첫 7일)'].concat(rows(m.draft.fresh)), ['쓰던 설치'].concat(rows(m.draft.old))].concat(m.draft.by_app.map(function (a) { return [a.app || '모름'].concat(rows(a)) })), 'wide'))
    dr.appendChild(h('p', 'note', null, rawLink('답한 결정 요청', { type: 'task', what: 'answered' })))
    out.push(dr)
    var sn = m.seen, fi = sn.first_input
    var se = section('「사람이 봄」과 사람의 입력 (대화 보기 화면)', DEFS.seenInput)
    var then = ['1초 안', '10초 안', '1분 안', '10분 안', '그 뒤']
    se.appendChild(table(['무엇', '값', ''], [
      ['「사람이 봄」을 알린 때 입력이 있던 것 (앞 10초 안)', cn(sn.active, '번'), rawLink('화면이 센 횟수', { type: 'viewer', what: 'count' })],
      ['「사람이 봄」을 알린 때 입력이 없던 것', cn(sn.idle, '번'), ''],
      ['— 그 뒤 첫 입력까지', then.map(function (n, i) { return n + ' ' + num(sn.then[i]) + '번' }).join(' · ') + ' · 끝내 없음 ' + num(sn.never) + '번', ''],
      ['화면이 뜬 때부터 첫 입력까지', fi.n ? cn(fi, '번') + ' · 가운데값 ' + dur(fi.median_ms) + ' (누름 ' + num(fi.by.click) + ' · 휠 ' + num(fi.by.wheel) + ' · 글자침 ' + num(fi.by.key) + ')' : '—', rawLink('첫 입력', { type: 'viewer', what: 'first_input' })],
    ]))
    out.push(se)
    return out
  }
  function drawMore(d) {
    var m = d.more, out = []
    var ao = m.ai_opened
    var a = section('AI가 답한 대화를 사람이 열어 봄', DEFS.aiOpened)
    a.appendChild(h('p', 'lead', '사람이 목록에서 연 대화 ' + num(ao.ai.n + ao.other.n) + '번 가운데, AI가 스스로 답해 둔 대화 ' + cn(ao.ai, '번')))
    a.appendChild(chart(d.days.map(function (day) { var x = ao.daily[day] || { ai: 0, other: 0 }; return { day: day, value: x.ai, label: ['AI가 답해 둔 대화를 엶 ' + x.ai + '번', '그 밖의 대화를 엶 ' + x.other + '번'] } }), { fmt: function (v) { return String(Math.round(v)) }, pick: { type: 'viewer', what: 'count' }, title: '날마다 AI가 답해 둔 대화를 사람이 연 횟수' }))
    a.appendChild(table(['그날 쓴 세션 수', 'AI가 답해 둔 대화를 엶', '그 밖의 대화를 엶', '설치 · 날'], ['1', '2~3', '4~6', '7+'].map(function (b, i) { var x = ao.by_sessions[i]; return [b + '개', num(x.ai) + '번', num(x.other) + '번', num(x.install_days) + '일'] })))
    out.push(a)
    var kk = section('접근키를 만든 뒤 실제로 연결됐나', DEFS.keys)
    var bins = ['1분 안', '10분 안', '1시간 안', '하루 안', '그 뒤']
    ;[['모든 설치', m.keys.all], ['처음 쓰는 설치 (첫 7일)', m.keys.fresh], ['쓰던 설치', m.keys.old]].forEach(function (g) {
      kk.appendChild(sub(g[0]))
      kk.appendChild(table(['갈래', '만듦', '연결됨', '연결된 비율', '버림', '만든 뒤 연결까지'], g[1].map(function (k) {
        return [KEYKIND[k.kind], cn(k.made, '개'), cn(k.used, '개'), ratio(k.used.n, k.made.n), cn(k.dropped, '개'), k.used.n ? bins.map(function (n, i) { return n + ' ' + k.bins[i] }).join(' · ') + (k.median_ms !== null ? ' · 가운데값 ' + dur(k.median_ms) : '') : '—']
      }), 'wide'))
    })
    kk.appendChild(h('p', 'note', null, rawLink('접근키 사건', { type: 'key' })))
    out.push(kk)
    var rt = m.retention
    var r = section('처음 쓴 뒤 일주일 안에 다시 썼나', DEFS.retention)
    r.appendChild(h('p', 'lead', '수집을 시작한 날(' + (rt.start || '—') + ')에 처음 보인 설치 ' + num(rt.old_installs) + '곳은 뺐습니다.'))
    if (!rt.weeks.length) r.appendChild(h('p', 'none', '○ 그 뒤에 처음 보인 설치가 아직 없습니다'))
    else r.appendChild(table(['처음 쓴 주 (월요일)', '처음 보인 설치', '7일 안에 다시 켜짐', '7일 안에 다시 씀', '아직 모름'], rt.weeks.map(function (w) {
      var known = w.installs - w.pending
      return [w.week, num(w.installs) + '곳', ratio(w.back, w.installs) + (w.pending ? ' ▲' : ''), ratio(w.back_used, w.installs) + (w.pending ? ' ▲' : ''), w.pending ? num(w.pending) + '곳 (7일이 안 지남. 지금까지 정해진 ' + num(known) + '곳)' : '없음']
    }), 'wide'))
    if (rt.weeks.some(function (w) { return w.pending })) r.appendChild(h('p', 'note', '▲ 아직 7일이 지나지 않은 설치가 있어 비율이 더 오를 수 있습니다.'))
    out.push(r)
    var st = m.settings, wd = m.widths
    var sc = section('화면의 모습: 설정 · 창 너비 · 대화 수', DEFS.screen)
    sc.appendChild(table(['무엇', '값', ''], [
      ['「새 글 따라가기」', '켜 둔 설치 ' + ratio(st.follow_on, st.follow_on + st.follow_off) + ' · 끈 설치 ' + num(st.follow_off) + '곳', rawLink('화면의 모습', { type: 'viewer', what: 'state' })],
      ['모션', '켜 둔 설치 ' + num(st.motion_on) + '곳 · 끈 설치 ' + ratio(st.motion_off, st.motion_on + st.motion_off), ''],
      ['창 너비 (화면을 연 횟수 · 설치)', '좁음 ' + cn(wd.narrow, '번') + ' / 보통 ' + cn(wd.medium, '번') + ' / 넓음 ' + cn(wd.wide, '번'), ''],
      ['목록의 대화 수 (설치)', Object.keys(st.convs).map(function (b) { return b + '개: ' + num(st.convs[b]) + '곳' }).join(' · '), ''],
    ]))
    out.push(sc)
    var fo = m.follow
    var f = section('「새 글 따라가기」로 넘어감과 돌아감', DEFS.follow)
    f.appendChild(table(['무엇', '값'], [
      ['화면이 저절로 다른 대화로 넘어감', cn(fo.jump, '번')],
      ['그 뒤 앞 대화로 돌아감', '3초 안 ' + num(fo.back[0]) + '번 · 3~10초 ' + num(fo.back[1]) + '번 · 10~60초 ' + num(fo.back[2]) + '번 (넘어간 ' + num(fo.jump.n) + '번 가운데 모두 ' + num(fo.back[0] + fo.back[1] + fo.back[2]) + '번)'],
    ]))
    out.push(f)
    var lf = section('「실시간」 끊김과 찾기', DEFS.lostFind)
    lf.appendChild(table(['무엇', '값'], [['「실시간」이 「끊김」으로 바뀜', cn(m.live_lost, '번')], ['찾기(Ctrl+F · Cmd+F)를 누름', cn(m.find, '번')]]))
    out.push(lf)
    var pa = section('참고: 창이나 카드를 열었다가 아무것도 하지 않고 닫음', DEFS.panels)
    pa.appendChild(table(['무엇', '엶', '아무것도 하지 않고 닫음', '비율'], m.panels.map(function (p) { return [PANEL[p.key] || p.key, cn(p.open, '번'), cn(p.idle, '번'), ratio(p.idle.n, p.open.n)] })))
    out.push(pa)
    var vi = m.visits
    var v = section('참고: 대화 보기 화면이 앞에 있던 시간 (하루)', DEFS.visits)
    v.appendChild(table(['하루에 앞에 있던 시간', '설치 · 날'], ['5분 안', '5~15분', '15분~1시간', '1~3시간', '3시간 넘게'].map(function (n, i) { return [n, num(vi.bins[i]) + '일'] })))
    v.appendChild(h('p', 'note', '머묾 ' + cn(vi, '번') + ' · 설치 · 날 ' + num(vi.install_days) + '일' + (vi.per_day_median !== null ? ' · 하루 가운데값 ' + num(vi.per_day_median) + '분' : '')))
    out.push(v)
    return out
  }

  // ── 설치: 전체 · 쓴 설치 · 신규 설치 · 업데이트 ── (서버의 metrics/installs.ts 가 이대로 센다)
  var vname = function (v) { return v || '알 수 없는 판' }
  function drawInstalls(d) {
    var x = d.installs, count = function (v) { return String(Math.round(v)) }
    var sec = section('설치: 신규 설치와 업데이트', DEFS.installs, '신규 설치와 업데이트: 날마다')
    // 숫자를 풀이보다 먼저 보인다(한눈에 보는 자리다).
    sec.insertBefore(h('p', 'lead', '전체 설치 ' + num(x.total) + '곳 · 기간 안에 쓴 설치 ' + num(x.used) + '곳 · 신규 설치 ' + num(x.new) + '곳 · 업데이트한 설치 ' + num(x.upgraded.installs) + '곳(' + num(x.upgraded.n) + '번)'), sec.children[1])
    var label = function (day) { var t = x.daily[day]; return ['신규 설치 ' + t.new + '곳', '업데이트한 설치 ' + t.upgraded + '곳 (' + t.upgrades + '번)', '쓴 설치 ' + t.used + '곳'] }
    var grid = h('div', 'two')
    grid.appendChild(h('div', '', null, sub(binEnd ? '주마다 신규 설치와 업데이트한 설치' : '날마다 신규 설치와 업데이트한 설치'),
      h('p', 'legend', null, h('span', 'key navy', ''), h('span', '', '신규 설치 ' + num(x.new) + '곳'), h('span', 'key coral', ''), h('span', '', '업데이트한 설치 ' + num(x.upgraded.installs) + '곳')),
      chart(d.days.map(function (day) { var t = x.daily[day]; return { day: day, value: t.new, second: t.upgraded, label: label(day) } }), { fmt: count, pick: {}, title: '신규 설치와 업데이트한 설치의 흐름' })))
    grid.appendChild(h('div', '', null, sub(binEnd ? '주마다 쓴 설치' : '날마다 쓴 설치'),
      h('p', 'legend', null, h('span', 'key navy', ''), h('span', '', '그 칸에 사건이 하나라도 온 설치')),
      chart(d.days.map(function (day) { return { day: day, value: x.daily[day].used, label: label(day) } }), { fmt: count, pick: {}, title: '쓴 설치의 흐름' })))
    sec.appendChild(grid)
    sec.appendChild(sub('판마다'))
    sec.appendChild(h('p', 'note', DEFS.installVersions))
    var most = x.versions.reduce(function (m, v) { return Math.max(m, v.now) }, 1)
    var both = function (all, inside) { return num(all) + '곳 (기간 안 ' + num(inside) + '곳)' }
    sec.appendChild(table(['coworker 판', '이 판으로 처음 보인 설치 (신규)', '이 판으로 올라온 설치 (업데이트)', '지금 이 판인 설치', '그 가운데 최근 7일 안에 보인 설치', '', ''], x.versions.map(function (v) {
      return [vname(v.v), both(v.new, v.new_in), both(v.up, v.up_in), num(v.now) + '곳', num(v.recent) + '곳', bar(v.now / most, vname(v.v) + ' ' + v.now + '곳'), v.v ? rawLink(v.v + ' 판', { v: v.v }) : '']
    })))
    if (x.latest) sec.appendChild(h('p', 'note', '가장 높은 판 ' + x.latest + ' 보다 낮은 판에 머문 설치 ' + num(x.behind.installs) + '곳 · 그 가운데 최근 7일 안에 보인 설치 ' + num(x.behind.recent) + '곳'))
    sec.appendChild(sub('판 올림 경로: 어느 판에서 어느 판으로'))
    if (!x.paths.length) sec.appendChild(h('p', 'none', '○ 아직 없음'))
    else sec.appendChild(table(['어느 판에서', '어느 판으로', '기간 안', '전체', '처음 ~ 마지막', ''], x.paths.map(function (p) {
      return [p.from, p.to, num(p.n) + '곳', num(p.total) + '곳', when(p.first) + ' ~ ' + when(p.last), rawLink(p.to + ' 판', { v: p.to })]
    })))
    var ue = x.update_events, ev = function (c) { return num(c.n) + '건(' + num(c.installs) + '곳)' }
    sec.appendChild(sub('참고'))
    sec.appendChild(table(['무엇', '수', '어떻게 셌나'], [
      ['판을 내림', num(x.downgraded.installs) + '곳 (' + num(x.downgraded.n) + '번)', '기간 안에, 그 설치의 가장 높던 판보다 낮은 판이 처음 보인 것. 업데이트로 세지 않습니다. 같은 계정의 다른 AI 도구에 옛 판이 깔려 있어도 이렇게 보입니다.'],
      ['알 수 없는 판', num(x.unknown.installs) + '곳 · 사건 ' + num(x.unknown.events) + '건' + (x.unknown.versions.length ? ' (' + x.unknown.versions.map(function (v) { return v || '판 없음' }).join(', ') + ')' : ''), '전체 기간. 판이 없거나 숫자.숫자.숫자 꼴이 아닌 사건. 높낮이를 견주지 않습니다.'],
      ['설치 id 가 없는 사건', num(x.no_iid) + '건', '전체 기간. 설치로 세지 않습니다.'],
      ['올린 뒤에도 옛 판 사건이 이어진 설치', num(x.lingering) + '곳', '어림입니다. 전체 기간. 더 높은 판의 첫 사건 뒤로 24시간 넘게 옛 판의 사건이 온 설치 = 옛 판 세션이 남아 도는 곳.'],
      ['「새 판」 사건 (update)', '설치됨 ' + ev(ue.installed) + ' · 거절 ' + ev(ue.rejected) + ' · 설치 실패 ' + ev(ue.install_failed), '기간 안. 이 사건은 coworker 앱(파일 하나로 받은 coworker.js)이 스스로 새 판을 받아 바꿀 때만 나옵니다. 플러그인이 스스로 올린 것과 사람이나 AI 가 명령으로 올린 것에는 이 사건이 없어서, 위 업데이트 수와 다릅니다.'],
    ]))
    sec.appendChild(h('p', 'note', '받은 사건 ' + num(d.events) + '개(기간 안) · 만든 때 ' + when(d.generated)))
    return sec
  }

  function draw(d) {
    app.textContent = ''
    var p = d.prd
    // 기간이 길면 서버가 날마다 그래프를 주 단위로 묶어 준다. 그때 한 칸은 그 날부터 다음 칸 전날까지다.
    binEnd = null
    if (d.period && d.period.unit === 'week') {
      binEnd = {}
      d.days.forEach(function (day, i) {
        var next = d.days[i + 1]
        binEnd[day] = next ? new Date(Date.parse(next + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10) : d.period.to
      })
    }
    if (d.period) {
      var span = Math.round((Date.parse(d.period.to + 'T00:00:00Z') - Date.parse(d.period.from + 'T00:00:00Z')) / 86400000) + 1
      app.appendChild(h('p', 'note period', '기간 ' + d.period.from + ' ~ ' + d.period.to + ' (' + span + '일, 끝일 포함, 한국 시간)' + (daysSel.value === 'all' ? ' · 「전체 기간」은 첫 사건이 온 날부터 오늘까지입니다.' : '') + (binEnd ? ' · 날이 많아 그래프는 주 단위(월요일부터)로 묶었습니다.' : '')))
      if (d.period.truncated) app.appendChild(h('p', 'note warn', '▲ 이 기간의 사건이 너무 많아 가장 오래된 쪽이 숫자에서 빠졌습니다(새것부터 20만 행까지만 셉니다). 기간을 좁혀 보세요.'))
    }
    // ── 설치 ── 전체 기간으로 세는 숫자가 있어, 기간 안에 사건이 없어도 보인다. 옛 수집 서버의 요약에는 이 묶음이 없다.
    var hasInstalls = !!(d.installs && d.installs.daily)
    if (hasInstalls && d.installs.total) app.appendChild(drawInstalls(d))
    fillVersions(hasInstalls ? d.installs.versions.map(function (v) { return v.v }).filter(Boolean) : Object.keys((d.installs && d.installs.byVersion) || {}).sort())
    if (!d.events) {
      app.appendChild(h('div', 'blank', null,
        h('h2', '', testBox.checked ? '시험으로 넣은 사건이 없습니다' : '아직 받은 사건이 없습니다'),
        h('p', '', '수집은 늘 켜져 있습니다. 0.27.0 이상인 coworker 세션이 켜지면 여기에 숫자가 나타납니다.')))
      return
    }
    // ── 사람이 왜 답하지 못했나 ──
    if (d.why) app.appendChild(drawWhy(d))
    if (d.more) drawMoreTop(d).forEach(function (x) { app.appendChild(x) })
    // ── PRD 성공 기준 다섯 ──
    var hero = h('section', 'hero')
    hero.appendChild(h('h2', '', 'PRD 성공 기준'))
    hero.appendChild(h('p', 'heronote', '채연님 PRD 07절의 다섯 가지. 목표는 초안이고, 숫자 아래에 어떻게 셌는지 적었습니다. 설치 ' + d.installs.n + '개. 모든 설치에서 똑같이 모은 것이고, 사람을 가리는 이름은 없습니다.'))
    var figs = h('div', 'figs')
    ;[
      ['① 놓친 할 일', pct(p.stale.value), '목표 10% 이하', state(p.stale.value, 0.1, true), p.stale.den ? p.stale.den + '개 가운데 ' + p.stale.num + '개 · 설치 ' + (p.stale.installs || 0) + '곳' : ''],
      ['② 상황 파악', dur(p.grasp.median_ms), '목표 30초 이내 · 근사치', state(p.grasp.median_ms, 30000, true), p.grasp.n ? p.grasp.n + '번 잰 가운데값 · 설치 ' + (p.grasp.installs || 0) + '곳' : ''],
      ['③ 원문 의존', pct(p.opened.value), '목표 30% 이하', state(p.opened.value, 0.3, true), p.opened.den ? '답한 ' + p.opened.den + '개 가운데 ' + p.opened.num + '개 · 설치 ' + (p.opened.installs || 0) + '곳' : ''],
      ['④ 잘못된 구분', '—', '목표 10% 이하', '○ 아직 수집 불가(기능 없음)', ''],
      ['⑤ 하루 할 일 수', num(p.perDay.value, 1), '목표 없음 · 늘어나는지 본다', p.perDay.value === null ? '○ 아직 자료 없음' : '', p.perDay.n ? '기간 안에 ' + p.perDay.n + '개 · 설치 ' + d.installs.n + '곳의 평균' : ''],
    ].forEach(function (f) {
      figs.appendChild(h('div', 'fig', null, h('div', 'figname', f[0]), h('div', 'fignum', f[1]), h('div', 'figstate', f[3]), h('div', 'figmeta', f[2]), h('div', 'figmeta', f[4])))
    })
    hero.appendChild(figs)
    app.appendChild(hero)

    var grid = h('div', 'two')
    var a = section('① 하루 넘게 답하지 않은 결정', DEFS.stale, 'PRD ① 하루 넘게 답하지 않은 결정 요청')
    a.appendChild(chart(d.days.map(function (day) { var x = p.stale.daily[day]; return { day: day, value: x.den ? x.num / x.den : null, label: [x.den ? pct(x.num / x.den) + ' (' + x.num + '/' + x.den + ')' : '해당하는 결정 요청 없음'] } }), { max: 1, target: 0.1, targetLabel: '목표 10%', fmt: pct, zero: true, pick: { type: 'task' }, title: '날마다 하루 넘게 답하지 않은 결정의 비율' }))
    grid.appendChild(a)
    var b = section('② 상황 파악 시간 (근사치)', DEFS.grasp, 'PRD ② 상황 파악 시간')
    b.appendChild(chart(d.days.map(function (day) { var v = p.grasp.daily[day]; return { day: day, value: v === null ? null : v / 1000, label: [v === null ? '잰 것 없음' : '가운데값 ' + dur(v)] } }), { target: 30, targetLabel: '목표 30초', fmt: function (v) { return Math.round(v) + '초' }, zero: true, pick: { type: 'viewer', what: 'first_action' }, title: '날마다 상황 파악 시간의 가운데값' }))
    b.appendChild(h('p', 'note', '30초 안에 첫 행동을 한 비율: ' + pct(p.grasp.within) + (p.grasp.n ? ' (' + p.grasp.n + '번 가운데 ' + (p.grasp.within_n || 0) + '번 · 설치 ' + (p.grasp.installs || 0) + '곳)' : '')))
    grid.appendChild(b)
    var c = section('③ 답하기 전에 원문을 연 비율', DEFS.opened, 'PRD ③ 답하기 전에 원문을 연 비율')
    c.appendChild(chart(d.days.map(function (day) { var x = p.opened.daily[day]; return { day: day, value: x.den ? x.num / x.den : null, label: [x.den ? pct(x.num / x.den) + ' (' + x.num + '/' + x.den + ')' : '답한 결정 요청 없음'] } }), { max: 1, target: 0.3, targetLabel: '목표 30%', fmt: pct, zero: true, pick: { type: 'task', what: 'answered' }, title: '날마다 답하기 전에 원문을 연 비율' }))
    grid.appendChild(c)
    var e = section('⑤ 하루에 사람에게 온 할 일 수', DEFS.perDay, 'PRD ⑤ 설치마다 하루에 온 결정 요청')
    e.appendChild(chart(d.days.map(function (day) { var v = p.perDay.daily[day]; return { day: day, value: v, label: ['생긴 결정 요청 ' + v + '개'] } }), { fmt: function (v) { return String(Math.round(v)) }, pick: { type: 'task', what: 'created' }, title: '날마다 생긴 결정 요청 수' }))
    grid.appendChild(e)
    var f = section('④ 종류 · 차례를 사람이 고친 비율', DEFS.edited, 'PRD ④ 대신: 사람이 정한 답과 AI 가 스스로 한 답')
    f.appendChild(h('p', 'none', '○ 아직 수집 불가(기능 없음)'))
    grid.appendChild(f)
    var g = section('사람이 정함과 AI가 스스로 답함', DEFS.decided, 'PRD ④ 대신: 사람이 정한 답과 AI 가 스스로 한 답')
    g.appendChild(h('p', 'legend', null, h('span', 'key navy', ''), h('span', '', '사람이 정함 ' + p.decided.human + '개'), h('span', 'key coral', ''), h('span', '', 'AI가 스스로 답함 ' + p.decided.ai + '개'), h('span', 'ratio', '사람이 정한 비율 ' + pct(p.decided.value) + ' (' + (p.decided.human + p.decided.ai) + '개 가운데 ' + p.decided.human + '개 · 설치 ' + (p.decided.installs || 0) + '곳)')))
    g.appendChild(chart(d.days.map(function (day) { var x = p.decided.daily[day]; return { day: day, value: x.human, second: x.ai, label: ['사람이 정함 ' + x.human + '개', 'AI가 스스로 답함 ' + x.ai + '개'] } }), { fmt: function (v) { return String(Math.round(v)) }, pick: { type: 'msg' }, title: '날마다 사람이 정한 답과 AI가 스스로 답한 수' }))
    grid.appendChild(g)
    app.appendChild(grid)

    // ── 사용량 ──
    var u = section('사용량', '기간 안의 합과 날마다의 흐름. 결정 요청에 답하기까지 가운데값 ' + dur(d.usage.decide_ms) + ', AI가 받은 글을 읽기까지 ' + dur(d.usage.ai_read_ms) + ', 사람이 화면에서 보기까지 ' + dur(d.usage.human_seen_ms) + ', 끊겼다가 다시 이어지기까지 ' + dur(d.usage.down_ms) + '.', '날마다 사건 수와 설치 수')
    u.appendChild(table(['무엇', '합', '날마다 (' + md(d.days[0]) + ' ~ ' + md(d.days[d.days.length - 1]) + ')', ''], USAGE.map(function (k) {
      return [k[1], num(d.usage.totals[k[0]]), spark(d.days.map(function (day) { return d.usage.daily[day][k[0]] }), k[1] + '의 날마다 흐름'), rawLink(k[1], k[2])]
    }), 'wide'))
    u.appendChild(h('p', 'note', '세션의 합은 날마다의 세션 수를 더한 것입니다(이틀 켜 둔 세션은 2).'))
    app.appendChild(u)

    if (d.why) drawFlow(d).forEach(function (x) { app.appendChild(x) })
    if (d.more) drawMore(d).forEach(function (x) { app.appendChild(x) })

    // ── 누가 쓰나(익명) ──
    var wh = section('누가 쓰나 (익명)', DEFS.who, '누가 쓰나: 국가 · 언어 · 모델마다 설치와 사건')
    var WHO = [['country', '국가'], ['region', '지역'], ['lang', '언어 (PC 환경)'], ['ui_lang', '화면 언어 (브라우저)'], ['app', 'AI 도구'], ['model', '모델'], ['effort', 'effort']]
    var wgrid = h('div', 'two')
    WHO.forEach(function (w) {
      var list = (w[0] === 'ui_lang' ? d.ui_lang : d.segments && d.segments[w[0]]) || []
      var most = list.reduce(function (m, x) { return Math.max(m, x.installs) }, 1)
      var box = h('div', 'whobox', null, h('h3', '', w[1]))
      if (!list.length) box.appendChild(h('p', 'none', '○ 기간 안에 없음'))
      else box.appendChild(table([w[1], '설치', '사건', '', ''], list.slice(0, 30).map(function (x) {
        var name = x.value || '모름'
        var pick = {}
        // 지역은 「국가 · 지역」으로 적혀 있다. 원본 행은 국가와 지역 이름으로 거른다(다른 나라에 같은 이름의 지역이 있다).
        if (w[0] === 'region') { pick.country = x.value.replace(/ · .*$/, ''); pick.region = x.value.replace(/^[^·]*· /, '') }
        else if (w[0] === 'ui_lang') pick = { type: 'viewer', what: 'opened' }
        else pick[w[0]] = x.value
        return [name, num(x.installs), num(x.events), bar(x.installs / most, name + ' 설치 ' + x.installs + '개'), x.value || w[0] === 'ui_lang' ? rawLink(w[1] + ' ' + name, pick) : '']
      })))
      if (list.length > 30) box.appendChild(h('p', 'note', '많은 것부터 30개를 보였습니다. 나머지는 분석 화면에서 봅니다.'))
      wgrid.appendChild(box)
    })
    wh.appendChild(wgrid)
    if (d.why) {
      var ss = d.why.sessions, ww = d.why.with_whom
      wh.appendChild(sub('하루에 쓴 세션 수 (설치마다)'))
      wh.appendChild(h('p', 'note', DEFS.sessions))
      wh.appendChild(table(['그날 쓴 세션', '설치 · 날', '가장 많았던 날이 여기인 설치'], ss.bins.map(function (b, i) { return [b + '개', num(ss.install_days[i]) + '일', num(ss.installs[i]) + '곳'] })))
      wh.appendChild(sub('누구의 AI와 연결하나'))
      wh.appendChild(h('p', 'note', DEFS.withWhom))
      wh.appendChild(table(['상대 세션', '상대 수', '그런 설치'], [['같은 설치(같은 PC)의 다른 세션', ww.same], ['다른 설치의 세션', ww.other], ['모름', ww.unknown]].map(function (r) { return [r[0], num(r[1].n) + '개', num(r[1].installs) + '곳'] })))
    }
    if (d.more) {
      var sn2 = d.more.sessions_now, sv = d.more.survey
      wh.appendChild(sub('같은 때에 켜 둔 세션 수 (정확한 값, 표본)'))
      wh.appendChild(h('p', 'note', DEFS.sessionsNow))
      wh.appendChild(table(['그때 켜 둔 세션', '센 횟수', '가장 많았던 때가 여기인 설치'], ['1', '2~3', '4~6', '7+'].map(function (b, i) { return [b + '개', num(sn2.bins[i]) + '번', num(sn2.max_by_install[i]) + '곳'] })))
      wh.appendChild(h('p', 'note', '센 것 ' + cn(sn2.samples, '번') + ' · 한 번에 평균: Claude Code ' + avg(sn2.apps.claude, sn2.samples.n) + ' · Codex ' + avg(sn2.apps.codex, sn2.samples.n) + ' · Antigravity ' + avg(sn2.apps.antigravity, sn2.samples.n) + ' · Gemini CLI ' + avg(sn2.apps.gemini, sn2.samples.n) + ' · 그 밖 ' + avg(sn2.apps.other, sn2.samples.n) + ' ', rawLink('켜 둔 세션 수 사건', { type: 'install' })))
      wh.appendChild(sub('하는 일 (화면 안 카드의 한 물음)'))
      wh.appendChild(h('p', 'note', DEFS.survey))
      wh.appendChild(h('p', 'lead', '카드가 보인 설치 ' + num(sv.shown) + '곳 · 답한 설치 ' + num(sv.answered) + '곳 · 닫은 설치 ' + num(sv.closed) + '곳'))
      wh.appendChild(table(['보기', '설치', ''], sv.choices.map(function (c) { return [c.label, num(c.installs) + '곳', bar(sv.answered ? c.installs / sv.answered : 0, c.label + ' ' + c.installs + '곳')] })))
      wh.appendChild(h('p', 'note', null, rawLink('한 물음 사건', { type: 'survey' })))
    }
    app.appendChild(wh)

    // ── 기능별 사용 ──
    var fu = section('기능별 사용', DEFS.features, '기능별 사용')
    fu.appendChild(table(['자리', '지금 화면의 이름', '기획 분류', '누른 횟수', '쓴 설치', '날마다', ''], (d.features || []).map(function (x) {
      return [x.place, x.label, x.tier, num(x.n), x.installs + '개', spark(d.days.map(function (day) { return x.daily[day] }), x.label + '의 날마다 흐름'), rawLink(x.label, { type: 'viewer', what: 'use', feature: x.id })]
    }), 'wide'))
    app.appendChild(fu)

    // ── 불편 신호 ──
    var pn = section('불편 신호', '사람이 쓰다가 막히거나 다시 해야 했던 일을 coworker 가 스스로 센 것. 많은 것부터.', '불편 신호: 무엇이 몇 번, 몇 설치에서')
    if (!d.pain.length) pn.appendChild(h('p', 'none', '○ 기간 안에 없음'))
    else pn.appendChild(table(['신호', '횟수', '겪은 설치', '갈래', '날마다', ''], d.pain.map(function (x) {
      var key = x.key.split('.')
      var detail = Object.keys(x.detail).sort(function (m, n) { return x.detail[n] - x.detail[m] }).slice(0, 4).map(function (k) { return k + ' ' + x.detail[k] }).join(' · ')
      return [PAIN[x.key] || x.key, num(x.n), x.installs + '개', detail, spark(d.days.map(function (day) { return x.daily[day] }), (PAIN[x.key] || x.key) + '의 날마다 흐름'), rawLink(PAIN[x.key] || x.key, x.key === 'delay.ai_slow' ? { type: 'delay' } : x.key === 'task.declined' ? { type: 'task', what: 'answered' } : { type: key[0], what: key[1] })]
    }), 'wide'))
    app.appendChild(pn)

    // ── 신고 ──
    var rp = section('직접 남긴 신고', '사람이 대화 보기 화면의 「불편 · 버그 알리기」에서 직접 써서 보낸 글. 새 것부터.', '신고 목록')
    rp.appendChild(h('p', 'note', null, rawLink('직접 남긴 신고', { type: 'report' })))
    if (!d.reports.length) rp.appendChild(h('p', 'none', '○ 기간 안에 없음'))
    else {
      var list = h('ul', 'reports')
      d.reports.forEach(function (r) {
        list.appendChild(h('li', '', null,
          h('div', 'rmeta', (KINDS[r.kind] || r.kind) + ' · 설치 ' + short(r.iid) + ' · ' + when(r.at) + (r.screen ? ' · 화면 ' + r.screen : '') + (r.v ? ' · ' + r.v : '')),
          h('div', 'rtext', r.text)))
      })
      rp.appendChild(list)
    }
    app.appendChild(rp)

    // ── 오류 ──
    var er = section('버그 · 오류', '같은 지문(오류 이름 + coworker 코드의 줄)끼리 묶었습니다. 「새 오류」는 처음 본 지 3일이 안 된 것.', '오류: 판 · OS 마다')
    if (!d.errors.groups.length) er.appendChild(h('p', 'none', '○ 기간 안에 없음'))
    else {
      er.appendChild(chart(d.days.map(function (day) { var v = d.errors.daily[day]; return { day: day, value: v, label: ['오류 ' + v + '번'] } }), { fmt: function (v) { return String(Math.round(v)) }, pick: { type: 'error' }, title: '날마다 오류 수' }))
      var vs = Object.keys(d.errors.byVersion).sort()
      er.appendChild(h('p', 'note', '판별 오류 수: ' + vs.map(function (v) { return v + ' — ' + d.errors.byVersion[v] + '번' }).join(' · ')))
      var groups = h('ul', 'errors')
      d.errors.groups.forEach(function (x) {
        var li = h('li', '', null,
          h('div', 'ehead', null, x.isNew ? h('span', 'new', '◆ 새 오류') : null, h('span', 'ename', (x.name || '이름 없음') + (x.where ? ' · ' + x.where : '')), x.fatal ? h('span', 'fatal', '프로세스가 끝남') : null),
          h('div', 'rmeta', x.n + '번 · 설치 ' + x.installs + '개 · 처음 ' + when(x.first) + (x.first_v ? ' (' + x.first_v + ')' : '') + ' · 마지막 ' + when(x.last) + ' · 판 ' + (x.versions.join(', ') || '—') + ' · 지문 ' + x.fp))
        if (x.msg) li.appendChild(h('div', 'rtext', x.msg))
        if (x.stack) li.appendChild(h('pre', 'stack', x.stack))
        li.appendChild(h('div', 'rmeta', null, rawLink(x.name || '이 오류', { type: 'error', fp: x.fp })))
        groups.appendChild(li)
      })
      er.appendChild(groups)
    }
    app.appendChild(er)

    // ── 기록(05절), 보낸 사람 ──
    var rc = section('할 일의 기록 (PRD 05절)', '결정 요청마다 담당 · 책임자 · 공개 범위 · 출처가 함께 기록됐는지. 담당은 사람, 책임자는 이 세션의 사람인지 상대인지, 공개 범위는 둘 · 그룹 · 방 가운데 하나, 출처는 그 대화의 알아볼 수 없는 id 입니다.', '할 일의 기록: 칸이 채워진 수')
    rc.appendChild(table(['기록', '채워진 것 / 결정 요청'], [['담당', d.records.assignee], ['책임자', d.records.owner], ['공개 범위', d.records.visibility], ['출처', d.records.source]].map(function (r) { return [r[0], r[1] + ' / ' + d.records.tasks] })))
    app.appendChild(rc)
  }
  var short = function (iid) { return iid ? String(iid).slice(0, 8) : '없음' }
  // 「원본」 단추. 누르면 아래 원본 데이터 표가 그 조건으로 걸러진다.
  function rawLink(label, filter) {
    var b = h('button', 'tolink', '원본')
    b.type = 'button'
    b.setAttribute('aria-label', label + '의 원본 행 보기')
    b.addEventListener('click', function () { showRaw(filter) })
    return b
  }

  // ── 원본 데이터 ──
  var raw = document.getElementById('raw')
  var rtype = document.getElementById('rtype'), rwhat = document.getElementById('rwhat'), rv = document.getElementById('rv'), riid = document.getElementById('riid'), rday = document.getElementById('rday')
  var rinfo = document.getElementById('rinfo'), rbody = document.getElementById('rbody'), rmore = document.getElementById('rmore')
  // 원본 행을 거르는 조건. from · to 는 그래프의 한 주를 눌렀을 때의 날 범위다.
  var EQ = ['feature', 'country', 'region', 'lang', 'app', 'model', 'effort']
  var EQ_NAME = { feature: '기능', country: '국가', region: '지역', lang: '언어', app: 'AI 도구', model: '모델', effort: 'effort' }
  function blankFilter() { var f = { type: '', what: '', v: '', iid: '', day: '', fp: '', from: '', to: '' }; EQ.forEach(function (k) { f[k] = '' }); return f }
  var rf = blankFilter()
  var rrows = [], rnext = null, rround = 0
  var PAGE = 100
  rtype.appendChild(new Option('전체', ''))
  Object.keys(TYPES).forEach(function (k) { rtype.appendChild(new Option(TYPES[k] + ' (' + k + ')', k)) })
  function fillVersions(vs) {
    var keep = rf.v
    rv.textContent = ''
    rv.appendChild(new Option('전체', ''))
    vs.forEach(function (v) { rv.appendChild(new Option(v, v)) })
    if (keep && vs.indexOf(keep) < 0) rv.appendChild(new Option(keep, keep))
    rv.value = keep
  }
  function rawPath(before, limit) {
    var q = '/v1/rows?' + (rf.from && rf.to && !rf.day ? 'from=' + rf.from + '&to=' + rf.to : periodQ()) + '&limit=' + limit + (testBox.checked ? '&test=1' : '')
    ;['type', 'what', 'v', 'iid', 'day', 'fp'].concat(EQ).forEach(function (k) { if (rf[k]) q += '&' + k + '=' + encodeURIComponent(rf[k]) })
    return q + (before ? '&before=' + before : '')
  }
  function full(iso) {
    var d = new Date(iso)
    var p = function (n) { return (n < 10 ? '0' : '') + n }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
  }
  // 그 행의 칸 가운데, 표의 다른 칸에 이미 있는 것을 뺀 나머지를 한 줄로.
  var COMMON = { t: 1, at: 1, v: 1, os: 1, app: 1, iid: 1, what: 1, n: 1 }
  function brief(f) {
    return Object.keys(f).filter(function (k) { return !COMMON[k] }).map(function (k) { var v = typeof f[k] === 'string' ? f[k] : JSON.stringify(f[k]); return k + '=' + (v.length > 40 ? v.slice(0, 40) + '…' : v) }).join(' · ')
  }
  function rowEl(r) {
    var tr = h('tr')
    tr.appendChild(h('td', 'nowrap', full(r.at)))
    var id = h('button', 'tolink mono', short(r.iid))
    id.type = 'button'
    id.title = r.iid || ''
    id.setAttribute('aria-label', '설치 ' + (r.iid || '없음') + ' 의 행만 보기')
    id.addEventListener('click', function () { showRaw({ iid: r.iid || '' }, true) })
    tr.appendChild(h('td', '', null, id))
    tr.appendChild(h('td', 'nowrap', r.v || '—'))
    tr.appendChild(h('td', 'nowrap', (r.app || '—') + ' · ' + (r.os || '—')))
    tr.appendChild(h('td', 'nowrap', (TYPES[r.type] || r.type) + (r.fields.what ? ' · ' + r.fields.what : '') + (r.n > 1 ? ' ×' + r.n : '')))
    var det = h('details', 'cells', null, h('summary', '', brief(r.fields) || '칸 보기'), h('pre', 'json', JSON.stringify(r.fields, null, 2)))
    tr.appendChild(h('td', 'cellcol', null, det))
    return tr
  }
  function rawState() {
    var on = []
    if (rf.type) on.push('종류 ' + (TYPES[rf.type] || rf.type))
    if (rf.what) on.push('갈래 ' + rf.what)
    if (rf.v) on.push('판 ' + rf.v)
    if (rf.iid) on.push('설치 ' + short(rf.iid))
    if (rf.day) on.push('날 ' + rf.day)
    if (rf.fp) on.push('오류 지문 ' + rf.fp)
    if (rf.from && rf.to && !rf.day) on.push('날 ' + rf.from + ' ~ ' + rf.to)
    EQ.forEach(function (k) { if (rf[k]) on.push(EQ_NAME[k] + ' ' + rf[k]) })
    rinfo.textContent = (on.length ? on.join(' · ') + ' — ' : '') + (rrows.length ? rrows.length + '행을 보이는 중' + (rnext ? ' (더 있음)' : ' (끝)') : '이 조건에 맞는 행이 없습니다')
    rmore.hidden = !rnext
  }
  function syncInputs() {
    rtype.value = rf.type
    if (rtype.value !== rf.type) { rtype.appendChild(new Option(rf.type, rf.type)); rtype.value = rf.type }
    rwhat.value = rf.what
    rv.value = rf.v
    if (rv.value !== rf.v) { rv.appendChild(new Option(rf.v, rf.v)); rv.value = rf.v }
    riid.value = rf.iid
    rday.value = rf.day
  }
  // reset: 처음부터 다시. 아니면 다음 쪽을 붙인다.
  function loadRaw(reset) {
    var mine = reset ? ++rround : rround
    if (reset) rinfo.textContent = '불러오는 중'
    return get(rawPath(reset ? 0 : rnext, PAGE)).then(function (d) {
      if (mine !== rround) return
      if (reset) { rrows = []; rbody.textContent = '' }
      d.rows.forEach(function (r) { rrows.push(r); rbody.appendChild(rowEl(r)) })
      rnext = d.next
      raw.hidden = false
      rawState()
    }).catch(function (e) { if (mine === rround) rinfo.textContent = '원본 행을 불러오지 못했습니다 (' + e.message + ')' })
  }
  // 새 사건이 왔을 때: 지금 조건의 첫 쪽을 다시 받아, 아직 없는 행만 위에 끼운다.
  function freshRaw() {
    var mine = rround
    return get(rawPath(0, PAGE)).then(function (d) {
      if (mine !== rround) return
      // 맨 위 행은 답이 온 지금의 것으로 본다(기다리는 사이에 조건이 바뀌어 표가 새로 채워졌을 수 있다).
      var top = rrows.length ? rrows[0].id : 0
      var add = d.rows.filter(function (r) { return r.id > top })
      if (!rrows.length) rnext = d.next
      add.reverse().forEach(function (r) { rrows.unshift(r); rbody.insertBefore(rowEl(r), rbody.firstChild) })
      rawState()
    }).catch(function () {})
  }
  // 조건을 바꿔 원본 표로 간다. keep: 다른 조건은 그대로 두고 이것만 더한다.
  function showRaw(filter, keep) {
    if (!keep) rf = blankFilter()
    Object.keys(filter).forEach(function (k) { rf[k] = filter[k] })
    syncInputs()
    loadRaw(true)
    raw.hidden = false
    raw.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' })
    document.getElementById('rawtitle').focus({ preventScroll: true })
  }
  function fromInputs() {
    rf.type = rtype.value
    rf.what = rwhat.value.trim()
    rf.v = rv.value
    rf.iid = riid.value.trim()
    rf.day = rday.value
    loadRaw(true)
  }
  ;[rtype, rv, rday].forEach(function (e) { e.addEventListener('change', fromInputs) })
  ;[rwhat, riid].forEach(function (e) { e.addEventListener('change', fromInputs); e.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') fromInputs() }) })
  document.getElementById('rclear').addEventListener('click', function () { rf = blankFilter(); syncInputs(); loadRaw(true) })
  rmore.addEventListener('click', function () { loadRaw(false) })
  // 지금 거른 결과를 모두 받아 파일로 낸다. 한 번에 500행씩, 많아도 MAX_SAVE 행까지.
  var MAX_SAVE = 50000
  function gather(done, acc, before) {
    return get(rawPath(before, 500)).then(function (d) {
      acc = acc.concat(d.rows)
      rinfo.textContent = '내려받는 중 · ' + acc.length + '행'
      if (d.next && acc.length < MAX_SAVE) return gather(done, acc, d.next)
      return done(acc, !!d.next)
    })
  }
  function cell(v) {
    var t = v === undefined || v === null ? '' : String(v)
    if (/^[=+\-@\t\r]/.test(t)) t = "'" + t
    return /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t
  }
  function save(kind) {
    gather(function (rows, cutOff) {
      var text = kind === 'json'
        ? JSON.stringify(rows, null, 1)
        : '\ufeff' + ['id,at,install_id,version,app,os,type,what,n,fields'].concat(rows.map(function (r) { return [r.id, r.at, r.iid, r.v, r.app, r.os, r.type, r.fields.what, r.n, JSON.stringify(r.fields)].map(cell).join(',') })).join('\r\n') + '\r\n'
      var a = document.createElement('a')
      a.href = URL.createObjectURL(new Blob([text], { type: kind === 'json' ? 'application/json' : 'text/csv' }))
      a.download = 'coworker-rows-' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '') + '.' + kind
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(function () { URL.revokeObjectURL(a.href) }, 10000)
      rawState()
      rinfo.textContent = rows.length + '행을 내려받았습니다' + (cutOff ? ' (' + MAX_SAVE + '행에서 끊었습니다. 조건을 좁혀 나눠 받으세요)' : '') + ' — ' + rinfo.textContent
    }, [], 0).catch(function (e) { rinfo.textContent = '내려받지 못했습니다 (' + e.message + ')' })
  }
  document.getElementById('rcsv').addEventListener('click', function () { save('csv') })
  document.getElementById('rjson').addEventListener('click', function () { save('json') })

  // 가로 막대 하나. 길이는 가장 큰 값에 대한 비율이고, 값은 옆 칸에 글자로 있다.
  function bar(ratio, label) {
    var b = h('div', 'hbar')
    b.setAttribute('role', 'img')
    b.setAttribute('aria-label', label)
    var f = h('div', 'hbarfill')
    f.style.width = Math.max(2, Math.round(ratio * 100)) + '%'
    b.appendChild(f)
    return b
  }
  function fail(text) {
    app.textContent = ''
    app.appendChild(h('div', 'blank', null, h('h2', '', '불러오지 못했습니다'), h('p', '', text)))
  }

  function get(path) {
    return fetch(cfg.url + path, { headers: { 'x-coworker-dash': '1' }, cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error(String(r.status))
      return r.json()
    })
  }
  function load() {
    return get('/v1/summary?' + periodQ() + (testBox.checked ? '&test=1' : '')).then(function (d) {
      var first = last < 0
      last = d.last
      draw(d)
      if (first || !raw.dataset.on) { raw.dataset.on = '1'; loadRaw(true) } else freshRaw()
      live.textContent = '● 실시간 · ' + when(d.generated)
    })
  }
  // 새 사건이 올 때까지 서버가 붙잡고 있다가 답한다. 답이 오면 다시 그린다. 끊기면 조금 쉬었다가 다시 건다.
  function watch(mine) {
    if (mine !== round) return
    get('/v1/changes?since=' + last).then(function (c) {
      if (mine !== round) return
      if (c.last !== last) return load().then(function () { watch(mine) })
      watch(mine)
    }).catch(function (e) {
      if (mine !== round) return
      live.textContent = '○ 끊김 · 다시 거는 중'
      setTimeout(function () { load().then(function () { watch(mine) }, function () { watch(mine) }) }, e.message === '429' ? 60000 : 10000)
    })
  }
  function start() {
    var mine = ++round
    if (!cfg.url) return fail('config.js 에 수집 서버를 부를 주소가 없습니다.')
    if (!periodOk()) { rround++; rrows = []; rbody.textContent = ''; raw.hidden = true; app.textContent = ''; app.appendChild(h('div', 'blank', null, h('h2', '', '기간을 고르세요'), h('p', '', '시작일과 끝일을 고르면 그 기간으로 보입니다. 끝일은 그날을 포함합니다. 시작일은 끝일보다 늦을 수 없고, 기간은 3,660일까지입니다.'))); return }
    load().then(function () { watch(mine) }, function (e) {
      live.textContent = '○ 끊김'
      fail(e.message === '401' ? '읽기 토큰이 맞지 않습니다(401).' : '수집 서버에 닿지 않습니다. 잠시 뒤 다시 겁니다.')
      setTimeout(function () { if (mine === round) start() }, 15000)
    })
  }
  var restart = function () { raw.dataset.on = ''; start() }
  daysSel.addEventListener('change', function () {
    rangeBox.hidden = daysSel.value !== 'custom'
    restart()
  })
  ;[dfrom, dto].forEach(function (e) { e.addEventListener('change', restart) })
  testBox.addEventListener('change', restart)
  window.addEventListener('scroll', hideTip, { passive: true })
  start()
})()
