'use strict'
// 「켜는 방법」 화면. 사람마다의 한 줄을 만든다. 토큰은 people.js(저장소에 없다, NAS 에만 있다)에서 온다.
;(function () {
  var url = (window.METRICS_CONFIG || {}).url || 'https://metrics.15-164-19-34.sslip.io'
  var people = window.METRICS_PEOPLE || []
  function el(tag, cls, text) {
    var e = document.createElement(tag)
    if (cls) e.className = cls
    if (text !== undefined) e.textContent = text
    return e
  }
  // relay.env 에 두 줄을 넣는다. 이미 있던 수집 줄은 지우고 넣어서 여러 번 붙여도 같다.
  function mac(token) {
    return "mkdir -p ~/.coworker && touch ~/.coworker/relay.env && grep -v '^COWORKER_METRICS_' ~/.coworker/relay.env > ~/.coworker/relay.env.new; printf 'COWORKER_METRICS_URL=%s\\nCOWORKER_METRICS_TOKEN=%s\\n' '" + url + "' '" + token + "' >> ~/.coworker/relay.env.new && mv ~/.coworker/relay.env.new ~/.coworker/relay.env && chmod 600 ~/.coworker/relay.env"
  }
  function win(token) {
    return "$d=\"$HOME\\.coworker\"; $f=\"$d\\relay.env\"; New-Item -ItemType Directory -Force $d | Out-Null; $l=@(); if (Test-Path $f) { $l=@(Get-Content $f | Where-Object { $_ -notmatch '^COWORKER_METRICS_' }) }; $l+='COWORKER_METRICS_URL=" + url + "'; $l+='COWORKER_METRICS_TOKEN=" + token + "'; Set-Content -Path $f -Value $l -Encoding ascii"
  }
  function block(title, text) {
    var wrap = el('div', 'cmdwrap')
    wrap.appendChild(el('div', 'cmdhead', title))
    var pre = el('pre', 'cmd', text)
    var btn = el('button', 'copy', '복사')
    btn.type = 'button'
    btn.addEventListener('click', function () {
      navigator.clipboard.writeText(text).then(function () {
        btn.textContent = '복사함'
        setTimeout(function () { btn.textContent = '복사' }, 1500)
      })
    })
    wrap.appendChild(btn)
    wrap.appendChild(pre)
    return wrap
  }
  var box = document.getElementById('people')
  if (people.length) {
    box.textContent = ''
    people.forEach(function (p) {
      var d = el('details', 'person')
      d.appendChild(el('summary', '', p.name))
      d.appendChild(block('Mac (터미널)', mac(p.token)))
      d.appendChild(block('Windows (PowerShell)', win(p.token)))
      box.appendChild(d)
    })
  }
  document.getElementById('status').textContent = "Mac:      grep -c '^COWORKER_METRICS_' ~/.coworker/relay.env      (2 가 나오면 켜짐)\nWindows:  (Select-String '^COWORKER_METRICS_' \"$HOME\\.coworker\\relay.env\").Count"
  document.getElementById('off').textContent = "Mac:      grep -v '^COWORKER_METRICS_' ~/.coworker/relay.env > ~/.coworker/relay.env.new; mv ~/.coworker/relay.env.new ~/.coworker/relay.env; chmod 600 ~/.coworker/relay.env\nWindows:  $f=\"$HOME\\.coworker\\relay.env\"; Set-Content $f (Get-Content $f | Where-Object { $_ -notmatch '^COWORKER_METRICS_' }) -Encoding ascii"
})()
