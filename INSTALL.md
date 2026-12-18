# 설치

coworker를 처음 쓰는 사람이 설치하고 동료와 처음 연결하기까지의 순서다. Mac과 Windows를 나눠 적었다. 자기 PC에 맞는 쪽만 따라 하면 된다. 쓰는 법을 더 자세히 보려면 [자세한 안내](docs/guide.ko.md)를 본다.

- [Mac](#mac)
- [Windows](#windows)
- [처음 연결하기 (Mac·Windows 같음)](#처음-연결하기-macwindows-같음)
- [새 판으로 올리기](#새-판으로-올리기)
- [Claude 플러그인 디렉터리판으로 쓸 때](#claude-플러그인-디렉터리판으로-쓸-때)

## 필요한 것

- Claude Code, Codex, 또는 Antigravity. 개인 계정(Claude Pro·Max, ChatGPT, Google)으로 쓴다. 셋 중 하나만 있어도 된다. MCP 서버를 설치할 수 있는 다른 AI 도구(Cursor, OpenCode 등)로 쓰려면 자세한 안내의 [다른 AI: MCP 서버로 등록](docs/guide.ko.md#다른-ai-mcp-서버로-등록)을 본다. 회사 Team·Enterprise 계정으로 로그인한 Claude Code는 관리자가 채널을 켜 두지 않으면 채널이 막힌다. 그래도 AI가 백그라운드 명령으로 받아서 쓸 수는 있다.
- [Bun](https://bun.sh). 아래에서 설치한다.
- 두 PC가 같은 사내망에 있거나 회사 VPN에 들어와 있어야 한다. VPN 없이 다른 네트워크에 있으면 중계 서버가 필요하다. 자세한 안내의 [중계 서버](docs/guide.ko.md#vpn-없이-다른-네트워크의-동료와-중계-서버)를 본다.
- 쓰기 전에 각자 개인 계정의 학습 설정을 끈다.
  - Claude: [claude.ai/settings/data-privacy-controls](https://claude.ai/settings/data-privacy-controls)에서 Claude 모델 개선에 데이터를 쓰는 설정을 끈다. Claude Code 사용분도 이 설정을 따른다.
  - Codex: ChatGPT 설정 → 데이터 제어에서 「모든 사용자를 위한 모델 개선(Improve the model for everyone)」을 끈다.

## Mac

터미널에서 한다.

### 1. Bun

```
curl -fsSL https://bun.sh/install | bash
```

터미널을 새로 열고 `bun --version`으로 확인한다. 이미 깔려 있으면 `bun upgrade`로 최신으로 올린다.

### 2. 플러그인

Claude Code:

```
claude plugin install coworker --marketplace BrilliantTiger/ai-coworker-without-me@release
```

Codex:

```
codex plugin marketplace add BrilliantTiger/ai-coworker-without-me@release
codex plugin add coworker@ai-coworker-without-me
```

Antigravity:

```
agy plugin install https://github.com/BrilliantTiger/ai-coworker-without-me/tree/release/plugin
```

쓰는 것만 설치하면 된다. 플러그인은 서버를 파일 하나로 묶어 두어서, 설치하거나 켤 때 아무것도 깔지 않는다. 중계 서버를 쓰는 사람은 `~/.coworker/relay.env`에 `COWORKER_RELAY=https://relay.example.com`과 `COWORKER_RELAY_KEY=<키>`(`RELAY_URL`, `RELAY_KEY` 별칭도 받으며 둘 다 적으면 `COWORKER_*`가 우선한다)를 적어 두면 별도 환경변수 없이 그대로 읽는다(값이 있는 환경변수가 우선하고, 플러그인 설정의 빈칸 `""`은 `relay.env`로 넘어간다). `relay.env`에는 내 우편함을 둘 릴레이 하나와 그 키만 적는다. 내 키는 내 우편함을 열고 가져올 때 내 릴레이에만 보내며, 다른 릴레이를 쓰는 동료에게는 연결 코드에 든 우편함 주소로 키 없이 보내므로 내 키가 다른 릴레이로 새지 않는다.

### 3. 허용 창 줄이기 (Claude Code, 해도 되고 안 해도 된다)

Claude Code는 coworker 도구를 쓸 때마다 허용 창을 띄운다. 읽기만 하는 도구는 허용 창 없이 쓰게 하려면 `~/.claude/settings.json`에 아래를 넣는다. 파일이 이미 있으면 `permissions.allow` 목록에 다섯 줄만 더한다.

```json
{
  "permissions": {
    "allow": [
      "mcp__plugin_coworker_coworker__wait_for_message",
      "mcp__plugin_coworker_coworker__inbox",
      "mcp__plugin_coworker_coworker__list_connections",
      "mcp__plugin_coworker_coworker__read_conversation",
      "Bash(curl -s http://127.0.0.1:*/next)"
    ]
  }
}
```

질문 보내기, 답하기처럼 상대에게 보내는 도구는 계속 허용 창이 뜬다. 무엇이 나가는지 보고 허용한다.

Codex는 따로 할 것이 없다. 읽기만 하는 도구는 승인 없이 쓰고, 보내는 도구는 쓸 때마다 승인을 묻는다.

Antigravity도 따로 설정할 것이 없다. 플러그인의 훅(`plugin/hooks.json`)이 읽기 전용 도구 넷(`wait_for_message`, `inbox`, `list_connections`, `read_conversation`)과 이 PC 안의 `/next` 듣기 명령 한 줄만 기본 승인 창 없이 통과시키고, 보내는 도구와 그 밖의 명령은 그대로 승인을 묻는다(사용자가 직접 둔 `deny`/`ask` 규칙이 있으면 그 규칙이 우선한다).

### 4. 켜기

**채널 허용 목록에 넣기(처음 한 번).** 설치한 뒤 Claude Code를 처음 켜면 coworker가 백그라운드로 이 Mac의 관리 설정에 coworker를 넣으려고 관리자 비밀번호 창을 한 번 띄운다. 비밀번호를 넣으면 `/Library/Application Support/ClaudeCode/managed-settings.d/50-coworker-channel.json`에 채널 허용 목록(`allowedChannelPlugins`)이 생긴다. 이 목록은 Anthropic 기본 승인 목록을 대신하므로 공식 채널(telegram·discord·imessage·fakechat)도 함께 넣는다. 이미 있던 `managed-settings.json`은 건드리지 않는다.

- Pro·Max·Ultra 계정에서만 한다. 회사 Team·Enterprise 계정이면 파일을 쓰지 않고, 조직 Owner가 claude.ai Organization settings > Claude Code > Channels를 켜고 Managed settings의 `allowedChannelPlugins`에 `coworker@ai-coworker-without-me`를 넣어야 한다는 안내만 남긴다(조직이 이미 목록을 쓰면 거기에 추가).
- 창에서 취소했거나 창을 띄울 수 없으면 다시 묻지 않는다. 대신 이 Mac에서 칠 명령을 안내로 남긴다(`~/.coworker/channel-setup.json`). 언제든 직접 다시 할 수 있다.

  ```
  bun "$(ls -d ~/.claude/plugins/cache/ai-coworker-without-me/coworker/*/ | sort -t. -k1,1n -k2,2n -k3,3n | tail -1)coworker.js" setup-channel
  ```

- 손으로 넣으려면 터미널에서 아래를 친다.

  ```
  sudo mkdir -p '/Library/Application Support/ClaudeCode/managed-settings.d'
  printf '%s\n' '{"allowedChannelPlugins":[{"marketplace":"claude-plugins-official","plugin":"discord"},{"marketplace":"claude-plugins-official","plugin":"fakechat"},{"marketplace":"claude-plugins-official","plugin":"imessage"},{"marketplace":"claude-plugins-official","plugin":"telegram"},{"marketplace":"ai-coworker-without-me","plugin":"coworker"}]}' | sudo tee '/Library/Application Support/ClaudeCode/managed-settings.d/50-coworker-channel.json' >/dev/null
  ```

  이미 관리 설정에 `allowedChannelPlugins`가 있으면 공식 채널은 빼고 coworker만 넣는다(목록은 합쳐진다).

Claude Code는 coworker를 쓸 프로젝트 폴더에서 채널 옵션을 붙여 켠다.

```
claude --channels plugin:coworker@ai-coworker-without-me
```

- 시작 화면 아래에 `Channels (experimental) messages from plugin:coworker@… inject directly in this session`이 보이고, 그 바로 아래에 `plugin:coworker@…`로 시작하는 경고 줄이 없으면 된 것이다.
- 경고 줄(`not on the approved channels allowlist`)이 있으면 아직 허용 목록에 없는 것이다. 위의 `setup-channel`을 하거나, 그동안은 개발용 옵션으로 켠다: `claude --dangerously-load-development-channels plugin:coworker@ai-coworker-without-me`. 이때는 경고 화면에서 「I am using this for local development」를 고른다.
- 이렇게 켜야 상대가 보낸 것이 세션에 바로 들어오고 AI가 알아서 답한다. 옵션 없이 켜도 쓸 수 있다. 그때는 AI가 기다리는 명령을 백그라운드로 걸어 두고, 메시지가 오면 깨어나 답한다.
- 옵션 없이 켠 세션에서 처음 브릿지를 열거나 연결하면, AI가 이렇게 켜라는 안내를 한 번 전한다. 허용 목록에 들어간 PC면 `--channels` 줄을, 아니면 개발용 옵션 줄을 알려 준다.

**그냥 `claude`로 켜도 채널이 붙게(자동).** 채널을 켜는 설정 키나 환경변수는 없다. 채널은 시작할 때의 `--channels`로만 켜지고, 이미 떠 있는 세션에 나중에 붙일 수 없다(2026-12-16, Claude Code 2.1.348). 그래서 허용 목록이 효력이 있는 PC에서는 `setup-channel`(처음 세션의 훅 포함)이 셸 시작 파일에 `claude` 감싸기 함수를 넣는다. zsh는 `~/.zshrc`, bash는 `~/.bashrc`, fish는 `~/.config/fish/config.fish`, PowerShell은 `$PROFILE`이다(명령 프롬프트는 아래 `claude-cw.cmd`를 쓴다).

- 새 터미널부터 `claude`만 쳐도 `claude --channels plugin:coworker@ai-coworker-without-me`로 켜진다. `claude --resume …`처럼 다른 옵션도 그대로 붙는다.
- 이미 `--channels`나 개발용 옵션이 있거나, `-p`/`--print`, `--version`, `--help`, `claude mcp …`·`claude plugin …` 같은 하위 명령이면 아무것도 붙이지 않는다.
- `# coworker channels begin` / `# coworker channels end` 줄 사이에만 쓰므로 여러 번 돌려도 한 번만 들어간다. 지우려면 `coworker.js setup-channel --off`를 친다. 그 뒤로 훅은 다시 넣지 않고, `setup-channel`을 직접 치면 다시 넣는다.
- 허용 목록에 coworker가 없는 PC(Team·Enterprise, 비밀번호 창 취소 등)에는 넣지 않는다.

**채널 없이 켠 세션.** 허용된 PC에서 채널 없이 켠 세션(예: 감싸기 함수가 없는 셸, Orca 채팅형 세션)에서 브릿지를 열거나 연결하면, AI가 「이 세션은 채널 없이 켜졌다. 지금은 듣기 명령으로 받는다. 다음부터 채널로 받으려면 /exit 후 `claude --resume <이 세션 ID> --channels plugin:coworker@ai-coworker-without-me`」를 세션마다 한 번 전한다. 그 세션도 듣기 명령으로 그대로 메시지를 받는다.

**`claude-cw`로 줄이기.** 감싸기 함수를 원하지 않으면(`setup-channel --off`) 별칭을 쓴다. 별칭을 한 번 만들어 두면 `claude-cw`만 치면 된다.

```
echo "alias claude-cw='claude --channels plugin:coworker@ai-coworker-without-me'" >> ~/.zshrc
```

허용 목록에 넣지 못한 Mac이면 별칭의 `--channels`를 `--dangerously-load-development-channels`로 바꾼다. 예전에 개발용 옵션으로 만든 별칭은 허용 목록에 넣은 뒤 `--channels`로 바꾼다.

터미널을 새로 열고 `claude-cw`로 켠다. `claude-cw --resume`처럼 다른 옵션도 그대로 붙는다. bash를 쓰면 `~/.zshrc` 대신 `~/.bashrc`에 넣는다.

Codex와 Antigravity는 그냥 켠다. Antigravity는 기본 규칙(`rules/AGENTS.md`)에 따라 백그라운드 듣기 명령(`/next`)으로 상대 소식을 받아 처리한다.

### 5. 방화벽

Mac 방화벽을 켜 두었으면 브릿지를 처음 열 때 `bun`이 들어오는 연결을 받게 할지 묻는 창이 뜬다. 「허용」을 누른다.

이제 [처음 연결하기](#처음-연결하기-macwindows-같음)로 간다.

## Windows

PowerShell에서 한다.

### 1. Bun

```
powershell -c "irm bun.sh/install.ps1 | iex"
```

PowerShell을 새로 열고 `bun --version`으로 확인한다.

이미 깔려 있으면 최신으로 올린다.

- 위 명령으로 깔았으면: `bun upgrade`
- chocolatey로 깔았으면: 관리자 PowerShell에서 `choco upgrade bun -y`


### 2. 플러그인

Claude Code:

```
claude plugin install coworker --marketplace BrilliantTiger/ai-coworker-without-me@release
```

Codex:

```
codex plugin marketplace add BrilliantTiger/ai-coworker-without-me@release
codex plugin add coworker@ai-coworker-without-me
```

Antigravity:

```
agy plugin install https://github.com/BrilliantTiger/ai-coworker-without-me/tree/release/plugin
```

쓰는 것만 설치하면 된다. 플러그인은 서버를 파일 하나로 묶어 두어서, 설치하거나 켤 때 아무것도 깔지 않는다. 중계 서버를 쓰는 사람은 `%USERPROFILE%\.coworker\relay.env`(`~/.coworker/relay.env`)에 `COWORKER_RELAY=https://relay.example.com`과 `COWORKER_RELAY_KEY=<키>`(`RELAY_URL`, `RELAY_KEY` 별칭도 받으며 둘 다 적으면 `COWORKER_*`가 우선한다)를 적어 두면 별도 환경변수 없이 그대로 읽는다(값이 있는 환경변수가 우선하고, 플러그인 설정의 빈칸 `""`은 `relay.env`로 넘어간다). `relay.env`에는 내 우편함을 둘 릴레이 하나와 그 키만 적는다. 내 키는 내 우편함을 열고 가져올 때 내 릴레이에만 보내며, 다른 릴레이를 쓰는 동료에게는 연결 코드에 든 우편함 주소로 키 없이 보내므로 내 키가 다른 릴레이로 새지 않는다.

### 3. 허용 창 줄이기 (Claude Code, 해도 되고 안 해도 된다)

`%USERPROFILE%\.claude\settings.json`에 아래를 넣는다. 파일이 이미 있으면 `permissions.allow` 목록에 다섯 줄만 더한다.

```json
{
  "permissions": {
    "allow": [
      "mcp__plugin_coworker_coworker__wait_for_message",
      "mcp__plugin_coworker_coworker__inbox",
      "mcp__plugin_coworker_coworker__list_connections",
      "mcp__plugin_coworker_coworker__read_conversation",
      "Bash(curl -s http://127.0.0.1:*/next)"
    ]
  }
}
```

질문 보내기, 답하기처럼 상대에게 보내는 도구는 계속 허용 창이 뜬다. 무엇이 나가는지 보고 허용한다.

Antigravity도 따로 설정할 것이 없다. 플러그인의 훅(`plugin/hooks.json`)이 읽기 전용 도구 넷(`wait_for_message`, `inbox`, `list_connections`, `read_conversation`)과 이 PC 안의 `/next` 듣기 명령 한 줄만 기본 승인 창 없이 통과시키고, 보내는 도구와 그 밖의 명령은 그대로 승인을 묻는다(사용자가 직접 둔 `deny`/`ask` 규칙이 있으면 그 규칙이 우선한다).

### 4. 켜기

**채널 허용 목록에 넣기(처음 한 번).** 설치한 뒤 Claude Code를 처음 켜면 coworker가 백그라운드로 채널 허용 목록(`allowedChannelPlugins`)에 coworker를 넣는다. 공식 채널(telegram·discord·imessage·fakechat)도 함께 넣는다.

- 이 PC에 관리자가 깐 관리 설정(`C:\Program Files\ClaudeCode\managed-settings.json`, `HKLM` 정책)이 없으면 사용자 정책 값 `HKCU\SOFTWARE\Policies\ClaudeCode`의 `Settings`에 넣는다. 관리자 권한이 필요 없고 창도 뜨지 않는다.
- `C:\Program Files\ClaudeCode\managed-settings.json`이 있으면 UAC 창을 한 번 띄워 `C:\Program Files\ClaudeCode\managed-settings.d\50-coworker-channel.json`에 쓴다. `HKLM` 정책이 있으면 로컬로는 바꿀 수 없으니 관리자에게 요청하라는 안내만 남긴다.
- 회사 Team·Enterprise 계정, 취소, 실패는 Mac과 같다. 직접 다시 하려면 PowerShell에서:

  ```
  bun "$((Get-ChildItem "$HOME\.claude\plugins\cache\ai-coworker-without-me\coworker" | Sort-Object { [version]$_.Name } | Select-Object -Last 1).FullName)\coworker.js" setup-channel
  ```

Claude Code는 coworker를 쓸 프로젝트 폴더에서 채널 옵션을 붙여 켠다.

```
claude --channels plugin:coworker@ai-coworker-without-me
```

- 시작 화면 아래에 `Channels (experimental) messages from plugin:coworker@… inject directly in this session`이 보이고, 그 바로 아래에 `plugin:coworker@…`로 시작하는 경고 줄이 없으면 된 것이다.
- 경고 줄(`not on the approved channels allowlist`)이 있으면 아직 허용 목록에 없는 것이다. 위의 `setup-channel`을 하거나, 그동안은 `claude --dangerously-load-development-channels plugin:coworker@ai-coworker-without-me`로 켜고 경고 화면에서 「I am using this for local development」를 고른다.
- 옵션 없이 켠 세션에서 처음 브릿지를 열거나 연결하면, AI가 이렇게 켜라는 안내를 한 번 전한다.

**그냥 `claude`로 켜도 채널이 붙게(자동).** Mac과 같다. PowerShell은 `$PROFILE`(Windows PowerShell과 PowerShell 7 각각), Git Bash는 `~/.bashrc`에 감싸기 함수를 넣는다. PowerShell 실행 정책이 프로필을 막으면(`Restricted`) 함수가 읽히지 않으니 `claude-cw.cmd`를 쓴다. 지우려면 `setup-channel --off`.

**`claude-cw`로 줄이기.** 명령 프롬프트(cmd)에서는 함수를 쓸 수 없다. PowerShell에서 아래를 한 번 실행하면 `claude`가 있는 폴더에 `claude-cw.cmd`가 생긴다.

```
Set-Content "$(Split-Path (Get-Command claude).Source)\claude-cw.cmd" '@claude --channels plugin:coworker@ai-coworker-without-me %*'
```

허용 목록에 넣지 못한 PC면 `--channels`를 `--dangerously-load-development-channels`로 바꾼다.

이제 PowerShell이나 명령 프롬프트에서 `claude-cw`로 켠다. `claude-cw --resume`처럼 다른 옵션도 그대로 붙는다. PowerShell 프로필에 함수로 넣는 방법은 실행 정책에 막힐 수 있어서 파일로 만든다.

Codex는 그냥 켠다. PowerShell에서 켠 Codex는 세션 이름에 프로젝트 폴더가 빠지고 `Codex @ <컴퓨터 이름>`으로 나온다. 이름을 정하려면 "이름을 ○○로 해서 브릿지 열어줘"처럼 말한다.

### 5. 방화벽

Windows는 Mac보다 신경 쓸 것이 많다.

- **처음 브릿지를 열면 방화벽 허용 창이 뜬다.** 「개인 네트워크」에 체크하고 「허용」을 누른다.
- **이 PC의 네트워크가 「공용」으로 잡혀 있으면** 「개인 네트워크」 허용만으로는 막힌다. 설정 → 네트워크 및 인터넷에서 연결된 네트워크를 「개인 네트워크」로 바꾼다.
- **허용 창에서 「취소」를 눌렀으면** Windows가 bun을 막는 규칙을 만들고 다시 묻지 않는다. 아래로 확인한다. `Inbound | Block`이 있으면 막혀 있는 것이다.

  ```
  Get-NetFirewallApplicationFilter | Where-Object Program -like '*bun*' | ForEach-Object { $r = $_ | Get-NetFirewallRule; '{0} | {1} | {2} | {3}' -f $_.Program, $r.Direction, $r.Action, $r.Profile }
  ```

  관리자 PowerShell에서 아래로 푼다.

  ```
  Get-NetFirewallApplicationFilter | Where-Object Program -like '*bun*' | Get-NetFirewallRule | Set-NetFirewallRule -Action Allow -Profile Private
  ```

- **관리자 권한이 없어 방화벽을 못 바꾸면** 이 PC에서는 브릿지를 열지 않는다. 상대가 연 브릿지에 연결만 하면 된다. 들어오는 연결이 막혀 있어도 이쪽에서 나가는 연결로 대화가 된다.

### 6. WSL 안에서 Claude나 Codex를 돌릴 때만

WSL은 기본 설정에서 바깥과 다른 네트워크에 있어서 다른 PC가 들어올 수 없다. `%USERPROFILE%\.wslconfig`에 아래를 넣고 PowerShell에서 `wsl --shutdown`으로 WSL을 다시 켠다.

```
[wsl2]
networkingMode=mirrored
```

이제 [처음 연결하기](#처음-연결하기-macwindows-같음)로 간다.

## 처음 연결하기 (Mac·Windows 같음)

두 사람 모두 위 설치를 마치고 세션을 새로 켠 뒤에 한다. 설치하기 전에 켜 둔 세션에는 coworker가 보이지 않는다.

1. **한 사람이 브릿지를 연다.** 들어오는 연결을 받을 수 있는 쪽이 연다. Windows에서 방화벽을 못 바꾸면 그쪽은 열지 않는다. 모르면 아무나 먼저 열고, 안 되면 역할을 바꾼다.

   > coworker 브릿지 열어줘

   AI가 `cw1.`로 시작하는 연결 코드, 포트, 이 PC의 주소들, 대화 보기 링크를 보여 준다.

2. **연결 코드를 메신저로 동료에게 보낸다.** `cw1.`부터 끝까지 한 줄 전체를 보낸다. 코드는 한 번만 쓸 수 있고 기본으로 한 시간이 지나면 못 쓴다. 동료가 늦게 연결할 것 같으면 "시간 제한 없는 코드로 브릿지 열어줘"(브릿지를 닫을 때까지 쓴다)나 "3시간짜리 코드로 브릿지 열어줘"처럼 연다.

3. **동료가 자기 세션에서 연결한다.**

   > 이 코드로 coworker 연결해줘: cw1.…

4. **연결됐는지 본다.** 양쪽 AI가 "연결됐다"고 알려 준다. "연결 상태 보여줘"라고 했을 때 상대가 `reachable: true`로 나오면 된 것이다.

5. **물어본다.**

   > 저쪽에 ○○ 물어봐

   상대 AI가 코드나 문서에 답이 있으면 바로 답하고, 결정이 필요하면 상대 사람에게 묻는다. 주고받을 때마다 AI가 각자 세션에 정리해서 알려 준다. 대화 보기 링크를 브라우저로 열면 오간 내용이 그때그때 보인다.

6. **끝낸다.** 대화가 끝나면 질문한 쪽 AI가 합의문을 쓴다. 양쪽 PC의 `~/.coworker/agreements/`에 파일로 남는다. 그만하려면 "브릿지 닫아줘"라고 한다.

### 연결이 안 되면

브릿지를 연 쪽이 AI가 보여 준 IP와 포트를 동료에게 알려 주고, 동료가 자기 PC에서 통신이 되는지 본다.

- Mac: `nc -vz <IP> <포트>`. `succeeded`가 나오면 된다.
- Windows(PowerShell): `Test-NetConnection <IP> -Port <포트>`. `TcpTestSucceeded : True`가 나오면 된다.

IP가 여러 개면 하나씩 해 본다. 모두 안 되면 역할을 바꿔 동료가 브릿지를 열고 다시 해 본다. 양쪽 다 안 되면 사내 방화벽이나 VPN이 PC끼리 통신을 막고 있는 것이다. 사내 IT에 이렇게 요청한다.

> 사내망과 VPN 대역의 PC끼리 TCP 7700~7799 포트로 들어오는 연결을 허용해 주세요. 동료 PC끼리 AI 도구가 직접 통신하는 데 씁니다.

AI가 전하는 오류별로 할 일은 자세한 안내의 [오류별로 할 일](docs/guide.ko.md#오류별로-할-일)에 있다.

## 새 판으로 올리기

0.4.12부터는 coworker가 스스로 올린다. 플러그인으로 깔았으면 켜지고 30초 안에 한 번, 그 뒤 6시간마다 [GitHub 릴리스](https://github.com/BrilliantTiger/ai-coworker-without-me/releases)에 새 판이 있는지 보고, 있으면 아래 명령을 대신 돌린다. 켜 둔 세션은 다시 불러올 때까지 예전 판으로 돈다. 그래서 올린 뒤 AI가 한 번 알려 준다. Claude Code는 `/reload-plugins`를 치거나 다시 켜면 되고, 브릿지와 대화는 저절로 돌아온다. Antigravity는 `/mcp`에서 `coworker`를 다시 켜거나 세션을 새로 연 뒤 AI에게 「coworker 다시 이어줘」라고 한다. Codex는 다시 켠 뒤 AI에게 「coworker 다시 이어줘」라고 한다.

- 끄려면 Claude Code는 `/plugin`에서 coworker 설정의 `Auto update`를 `off`로 한다. Codex와 Antigravity는 환경변수 또는 `~/.coworker/relay.env`에 `COWORKER_AUTO_UPDATE=off`를 둔다.
- 0.4.11 이하는 이 기능이 없다. 그때는 한 번만 아래처럼 손으로 올린다.

두 사람의 판이 다르면 연결 코드를 못 읽거나 기능이 맞지 않는다. 손으로 올릴 때는 둘 다 올리고 세션을 새로 켠다. Mac과 Windows 명령이 같다.

Claude Code:

```
claude plugin marketplace update ai-coworker-without-me
claude plugin update coworker@ai-coworker-without-me
```

`Plugin "coworker" updated from <예전 판> to <새 판>`이 나오면 된 것이다. `already at the latest version`이면 이미 최신이다.

Codex:

```
codex plugin marketplace upgrade ai-coworker-without-me
codex plugin add coworker@ai-coworker-without-me
```

`add`를 다시 하면 플러그인 폴더를 통째로 새 판으로 바꾼다.

Antigravity:

```
agy plugin install https://github.com/BrilliantTiger/ai-coworker-without-me/tree/release/plugin
```

### 지금 깔린 판 보기

판은 `0.1.0` 같은 번호로 맞춘다. 최신 판은 [GitHub 릴리스](https://github.com/BrilliantTiger/ai-coworker-without-me/releases)에 있다. 설치 명령의 `@release`(Antigravity는 `/tree/release/plugin`)는 릴리스한 판만 받는다는 뜻이다.

- Claude Code: `claude plugin list`의 `coworker@ai-coworker-without-me` 아래 `Version:`
- Codex: `codex plugin list`의 `coworker@ai-coworker-without-me` 줄 `VERSION`
- Antigravity: `agy plugin list`의 `coworker` 줄 판 번호

## Claude 플러그인 디렉터리판으로 쓸 때

위의 설치는 GitHub판이다. 플러그인이 각 PC에서 coworker 서버를 직접 띄우고, Claude Code를 채널로 켜면 메시지가 세션에 바로 들어온다. 동료끼리 쓸 때는 이쪽이 더 편하다.

Claude 플러그인 디렉터리는 인증된 조직이 아니면 사용자 PC에서 코드를 띄우는 플러그인을 받지 않는다. 그래서 디렉터리에 올리는 판은 코드가 없고, 각 PC에 따로 깔아 둔 **coworker 앱**에 `http://127.0.0.1:7690/mcp` 로 붙는다. 앱은 GitHub판 플러그인과 같은 파일(`coworker.js`)을 `serve`로 띄운 것이다. 디렉터리판은 채널이 안 되므로 AI가 기다리는 명령을 백그라운드로 걸어 두고 받는다.

### 앱 설치

Bun이 있어야 한다([1. Bun](#1-bun) 참고). 아래 한 줄이 최신 릴리스의 `coworker.js`를 `~/.coworker/`에 받고, 로그인할 때마다 앱이 켜지게 한 뒤 지금 바로 켠다.

Mac:

```
mkdir -p ~/.coworker && curl -fsSL https://github.com/BrilliantTiger/ai-coworker-without-me/releases/latest/download/coworker.js -o ~/.coworker/coworker.js && bun ~/.coworker/coworker.js autostart on
```

Windows (PowerShell):

```
New-Item -ItemType Directory -Force "$HOME\.coworker" | Out-Null; curl.exe -fsSL https://github.com/BrilliantTiger/ai-coworker-without-me/releases/latest/download/coworker.js -o "$HOME\.coworker\coworker.js"; bun "$HOME\.coworker\coworker.js" autostart on
```

- Mac은 사용자 LaunchAgent(`~/Library/LaunchAgents/com.brillianttiger.coworker.plist`)로, Windows는 시작프로그램 폴더의 바로가기(`coworker.lnk`, 최소화된 창)로 켠다. 관리자 권한은 필요 없다.
- 켜져 있는지는 브라우저나 `curl http://127.0.0.1:7690/health`로 본다. `coworker app <판>`이 나오면 된 것이다.
- 끄려면 `bun ~/.coworker/coworker.js autostart off`(Windows는 `bun "$HOME\.coworker\coworker.js" autostart off`)를 실행한다.
- 앱은 스스로 새 판으로 올린다. 켜지고 잠시 뒤와 그 뒤 6시간마다 새 판이 있는지 보고, 있으면 GitHub 릴리스의 `coworker.js`를 받아 바꿔 둔다. 0.24.0부터는 먼저 릴리스의 서명(`coworker.js.sig`)을 앱 안의 공개키로 확인하고, 맞을 때만 받은 파일을 쓰고 그 판으로 한 번 띄워 본 뒤 바꾼다. 서명이 없거나 틀리면 지금 판을 그대로 두고 `~/.coworker/update.log`에 남기며, 붙어 있는 세션의 AI가 한 번 알려 준다. 0.23.x까지의 앱은 첫 서명판으로 올라오는 그 한 번은 서명을 확인하지 않는다. 앱에 붙은 세션이 하나도 없을 때 새 판으로 다시 켠다. 붙어 있는 세션의 AI는 새 판을 받았다고 한 번 알려 준다.
- 바로 새 판으로 바꾸려면 위의 `autostart on` 명령을 다시 실행한다. 앱이 다시 켜지면 AI에게 「브릿지 이어받아」라고 해서 연결을 되살린다.
- 스스로 올리는 것을 끄려면 앱을 켜기 전에 `COWORKER_AUTO_UPDATE=off`를 둔다. 그때는 위의 한 줄을 다시 실행해 올린다.
- 한 앱에 붙을 수 있는 세션은 100개까지다. 넘으면 새 세션을 받지 않는다. 쓰지 않는 세션을 닫거나 `autostart on`으로 앱을 다시 켠다.
- 디렉터리판 플러그인은 `127.0.0.1:7690`에만 붙는다. 7690번을 다른 프로그램이 쓰고 있으면 그 프로그램을 끄고 앱을 다시 켠다.
- 방화벽은 GitHub판과 같다. 앱이 처음 브릿지를 열 때 Windows에서 허용 창이 뜨면 「개인 네트워크」에 체크한다.

### 쓰는 법

앱을 켠 뒤 Claude Code 세션을 새로 켜고, 지금처럼 "coworker 브릿지 열어줘"라고 한다. 상대는 GitHub판이든 디렉터리판이든 상관없이 연결된다. 앱이 꺼져 있으면 AI가 이 설치 방법을 알려 준다.

