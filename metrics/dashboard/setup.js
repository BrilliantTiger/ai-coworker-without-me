'use strict'
// 「이름으로 보이게 하기」 화면. 사람마다의 한 줄을 만든다. 토큰은 people.js(저장소에 없다, NAS 에만 있다)에서 온다.
;(function () {
  var people = window.METRICS_PEOPLE || []
  function el(tag, cls, text) {
    var e = document.createElement(tag)
    if (cls) e.className = cls
    if (text !== undefined) e.textContent = text
    return e
  }
  // relay.env 에 토큰 한 줄을 넣는다. 이미 있던 토큰 줄은 지우고 넣어서 여러 번 붙여도 같다.
  var MAC_DROP = "mkdir -p ~/.coworker && touch ~/.coworker/relay.env && grep -v '^COWORKER_METRICS_TOKEN=' ~/.coworker/relay.env > ~/.coworker/relay.env.new; "
  var MAC_KEEP = "mv ~/.coworker/relay.env.new ~/.coworker/relay.env && chmod 600 ~/.coworker/relay.env"
  var WIN_READ = "$d=\"$HOME\\.coworker\"; $f=\"$d\\relay.env\"; New-Item -ItemType Directory -Force $d | Out-Null; $l=@(); if (Test-Path $f) { $l=@(Get-Content $f | Where-Object { $_ -notmatch 'PATTERN' }) }; "
  function mac(token) {
    return MAC_DROP + "printf 'COWORKER_METRICS_TOKEN=%s\\n' '" + token + "' >> ~/.coworker/relay.env.new && " + MAC_KEEP
  }
  function win(token) {
    return WIN_READ.replace('PATTERN', '^COWORKER_METRICS_TOKEN=') + "$l+='COWORKER_METRICS_TOKEN=" + token + "'; Set-Content $f $l"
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
  document.getElementById('status').textContent = "Mac:      grep -c '^COWORKER_METRICS_TOKEN=' ~/.coworker/relay.env      (1 이 나오면 이름으로 보냄)\nWindows:  (Select-String '^COWORKER_METRICS_TOKEN=' \"$HOME\\.coworker\\relay.env\").Count"
  document.getElementById('noname').textContent = 'Mac:      ' + MAC_DROP + MAC_KEEP + '\nWindows:  ' + WIN_READ.replace('PATTERN', '^COWORKER_METRICS_TOKEN=') + 'Set-Content $f $l'
})()
