// 사이트 전체가 쓰는 값. 판 번호와 GA 측정 ID는 여기 한 곳만 고친다.
export const SITE = {
  origin: 'https://coworker.brillianttiger.io',
  path: '/',
  repo: 'https://github.com/BrilliantTiger/ai-coworker-without-me',
  company: 'https://brillianttiger.io/',
  version: '0.24.0',
  /** GA4 측정 ID(G-XXXXXXXXXX). 비어 있으면 방문 통계를 붙이지 않는다. */
  gaId: 'G-DZS3N92HS0',
}

export const INSTALL = {
  claude: 'claude plugin install coworker --marketplace BrilliantTiger/ai-coworker-without-me@release',
  codex: 'codex plugin marketplace add BrilliantTiger/ai-coworker-without-me@release\ncodex plugin add coworker@ai-coworker-without-me',
  bunMac: 'curl -fsSL https://bun.sh/install | bash',
  bunWin: 'powershell -c "irm bun.sh/install.ps1 | iex"',
  // v0.23.0부터: 처음 켠 Claude Code가 채널 허용 목록(allowedChannelPlugins)에 coworker를 넣고, 셸에 claude 감싸기 함수를 넣는다.
  // 그 뒤로는 그냥 claude로 켜도 --channels plugin:coworker@ai-coworker-without-me가 붙는다(INSTALL.md 「4. 켜기」).
  run: 'claude',
  // 허용 목록에 넣지 못했을 때: 다시 해 보기와 그동안 켜는 개발용 옵션
  setupMac: 'bun "$(ls -d ~/.claude/plugins/cache/ai-coworker-without-me/coworker/*/ | sort -t. -k1,1n -k2,2n -k3,3n | tail -1)coworker.js" setup-channel',
  setupWin: 'bun "$((Get-ChildItem "$HOME\\.claude\\plugins\\cache\\ai-coworker-without-me\\coworker" | Sort-Object { [version]$_.Name } | Select-Object -Last 1).FullName)\\coworker.js" setup-channel',
  runDev: 'claude --dangerously-load-development-channels plugin:coworker@ai-coworker-without-me',
  runCodex: 'codex',
  antigravity: 'agy plugin install https://github.com/BrilliantTiger/ai-coworker-without-me/tree/release/plugin',
  // 플러그인이 없는 AI: 릴리스의 파일 하나를 받고(INSTALL.md의 앱 설치와 같은 자리), 그 AI의 MCP 설정에 실행 명령을 넣는다.
  // 플러그인이 띄우는 것과 같은 명령이다(bun --no-install coworker.js).
  otherGetMac: 'mkdir -p ~/.coworker && curl -fsSL https://github.com/BrilliantTiger/ai-coworker-without-me/releases/latest/download/coworker.js -o ~/.coworker/coworker.js',
  otherGetWin: 'New-Item -ItemType Directory -Force "$HOME\\.coworker" | Out-Null; curl.exe -fsSL https://github.com/BrilliantTiger/ai-coworker-without-me/releases/latest/download/coworker.js -o "$HOME\\.coworker\\coworker.js"',
  otherJsonMac: '{\n  "mcpServers": {\n    "coworker": {\n      "command": "bun",\n      "args": ["--no-install", "/Users/me/.coworker/coworker.js"]\n    }\n  }\n}',
  otherJsonWin: '{\n  "mcpServers": {\n    "coworker": {\n      "command": "bun",\n      "args": ["--no-install", "C:\\\\Users\\\\me\\\\.coworker\\\\coworker.js"]\n    }\n  }\n}',
  // 명령을 배열로 받는 모양(`mcp` 아래 `type: local`). docs/guide.ko.md 「다른 AI: MCP 서버로 등록」의 두 번째 예시와 같다.
  otherArrMac: '{\n  "mcp": {\n    "coworker": {\n      "type": "local",\n      "command": ["bun", "--no-install", "/Users/me/.coworker/coworker.js"],\n      "enabled": true,\n      "timeout": 70000\n    }\n  }\n}',
  otherArrWin: '{\n  "mcp": {\n    "coworker": {\n      "type": "local",\n      "command": ["bun", "--no-install", "C:\\\\Users\\\\me\\\\.coworker\\\\coworker.js"],\n      "enabled": true,\n      "timeout": 70000\n    }\n  }\n}',
}
