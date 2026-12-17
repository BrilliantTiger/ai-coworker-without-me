# AI Co-worker Without Me · 플러그인

이 폴더가 Claude Code, Codex, Antigravity에 설치되는 플러그인이다. 동료끼리 각자 쓰는 AI가 사내망이나 VPN, 또는 중계 서버에서 직접 묻고 답하게 해 준다.

```
claude plugin install coworker --marketplace BrilliantTiger/ai-coworker-without-me@release
```

Antigravity는 아래 한 줄로 설치한다.

```
agy plugin install https://github.com/BrilliantTiger/ai-coworker-without-me/tree/release/plugin
```

Codex는 `codex plugin marketplace add BrilliantTiger/ai-coworker-without-me@release` 뒤에 `codex plugin add coworker@ai-coworker-without-me`로 설치한다. 설치와 쓰는 법은 저장소의 [README](https://github.com/BrilliantTiger/ai-coworker-without-me#readme)와 [INSTALL.md](https://github.com/BrilliantTiger/ai-coworker-without-me/blob/main/INSTALL.md)에 있고, 무엇이 PC 밖으로 나가는지는 [PRIVACY.md](https://github.com/BrilliantTiger/ai-coworker-without-me/blob/main/PRIVACY.md)에 있다.

- `coworker.js`: MCP 서버. 저장소의 `src/`를 `bun run build`로 묶은 파일이다. 쓰는 패키지(@modelcontextprotocol/sdk, zod, tweetnacl)가 모두 들어 있어서 사용자 PC에서 아무것도 깔지 않는다. 고칠 때는 `src/`를 고치고 다시 묶는다.
- `.claude-plugin/plugin.json`, `.codex-plugin/plugin.json`, `.antigravity-plugin/plugin.json`: Claude Code, Codex, Antigravity가 읽는 매니페스트다. 모두 `bun --no-install`로 `coworker.js`를 띄운다. 필요한 것은 [Bun](https://bun.sh) 하나다.
- `mcp_config.json`, `rules/AGENTS.md`, `assets/icon.png`: Antigravity 네이티브 플러그인용 MCP 서버 설정, 상시 규칙(백그라운드 `/next` 듣기, 재시작 복구, 보안), 아이콘이다.

## 라이선스

MIT. 복사·수정·파생물은 저작권 줄(프로젝트 이름과 링크 포함)을 그대로 남기고, README 등에 「Based on AI Co-worker Without Me by Yeongyu Yang (https://github.com/BrilliantTiger/ai-coworker-without-me)」 로 출처를 밝혀 주기를 바란다(`LICENSE`, `NOTICE`).
