// 사이트 전체가 쓰는 값. 판 번호와 GA 측정 ID는 여기 한 곳만 고친다.
export const SITE = {
  origin: 'https://brillianttigercorp.com',
  path: '/ai-coworker-without-me/',
  repo: 'https://github.com/BrilliantTiger/ai-coworker-without-me',
  company: 'https://brillianttigercorp.com/',
  version: '0.18.1',
  /** GA4 측정 ID(G-XXXXXXXXXX). 비어 있으면 방문 통계를 붙이지 않는다. */
  gaId: 'G-BKLRZLRDGW',
}

export const INSTALL = {
  claude: 'claude plugin install coworker --marketplace BrilliantTiger/ai-coworker-without-me@release',
  codex: 'codex plugin marketplace add BrilliantTiger/ai-coworker-without-me@release\ncodex plugin add coworker@ai-coworker-without-me',
  bunMac: 'curl -fsSL https://bun.sh/install | bash',
  bunWin: 'powershell -c "irm bun.sh/install.ps1 | iex"',
  aliasMac: `echo "alias claude-cw='claude --dangerously-load-development-channels plugin:coworker@ai-coworker-without-me'" >> ~/.zshrc`,
  aliasWin: `Set-Content "$(Split-Path (Get-Command claude).Source)\\claude-cw.cmd" '@claude --dangerously-load-development-channels plugin:coworker@ai-coworker-without-me %*'`,
  run: 'claude-cw',
  runCodex: 'codex',
  // 플러그인이 없는 AI: 릴리스의 파일 하나를 받고(INSTALL.md의 앱 설치와 같은 자리), 그 AI의 MCP 설정에 실행 명령을 넣는다.
  // 플러그인이 띄우는 것과 같은 명령이다(bun --no-install coworker.js).
  otherGetMac: 'mkdir -p ~/.coworker && curl -fsSL https://github.com/BrilliantTiger/ai-coworker-without-me/releases/latest/download/coworker.js -o ~/.coworker/coworker.js',
  otherGetWin: 'New-Item -ItemType Directory -Force "$HOME\\.coworker" | Out-Null; curl.exe -fsSL https://github.com/BrilliantTiger/ai-coworker-without-me/releases/latest/download/coworker.js -o "$HOME\\.coworker\\coworker.js"',
  otherJsonMac: '{\n  "mcpServers": {\n    "coworker": {\n      "command": "bun",\n      "args": ["--no-install", "/Users/me/.coworker/coworker.js"]\n    }\n  }\n}',
  otherJsonWin: '{\n  "mcpServers": {\n    "coworker": {\n      "command": "bun",\n      "args": ["--no-install", "C:\\\\Users\\\\me\\\\.coworker\\\\coworker.js"]\n    }\n  }\n}',
}
