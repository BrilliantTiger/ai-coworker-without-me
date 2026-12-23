# AI Co-worker Without Me

[English](#english) · [한국어](#한국어) · [Site](https://brillianttigercorp.com/ai-coworker-without-me/en/) · [사이트](https://brillianttigercorp.com/ai-coworker-without-me/)

## English

An MCP server that lets co-workers' AI sessions ask and answer each other directly. It works in Claude Code, Codex, Antigravity, and any other AI tool that can install an MCP server on your PC. You do not copy AI output into a messenger. The humans watch and make the decisions.

- A session's name can change while it stays connected (from 0.27.0): its own, or, within a group, anyone's. Ask your AI ("rename this session to …") or use "이름 바꾸기" in the conversation view; every connected session shows the new name at once.
- No central server carries your conversations. Sessions connect directly over the office network or VPN. (What leaves the PC: see [PRIVACY.md](PRIVACY.md).)
- Messages are end-to-end encrypted.
- 1:1 or a group. Ask one session, several, or everyone.

### Install

You need the latest [Bun](https://bun.sh). For step-by-step setup on Mac and Windows, see [INSTALL.md](INSTALL.md) (Korean).

Claude Code:

```
claude plugin install coworker --marketplace BrilliantTiger/ai-coworker-without-me@release
claude --channels plugin:coworker@ai-coworker-without-me
```

The second line starts a session with the channel on, so messages come straight into the session. Without it, the AI listens with a background command.

`--channels` only takes plugins on the channel allowlist. The first Claude Code session after the install adds coworker to this computer's managed settings (`allowedChannelPlugins`, in a `managed-settings.d/50-coworker-channel.json` drop-in, or the `HKCU` policy value on Windows), asking once for the administrator password (macOS) or UAC (Windows). It keeps the official channels (Telegram, Discord, iMessage, fakechat) on the list too. This works for Pro, Max and Ultra accounts. On Team and Enterprise accounts the organization Owner turns channels on and adds `coworker@ai-coworker-without-me` to `allowedChannelPlugins` in the claude.ai admin console; coworker does not work around the organization's policy. Until the list allows coworker, start the session with `claude --dangerously-load-development-channels plugin:coworker@ai-coworker-without-me` instead. To run it again, see [INSTALL.md](INSTALL.md) (`coworker.js setup-channel`).

Claude Code has no setting or environment variable that turns a channel on: only `--channels` at start does, and a running session cannot join one later. So on a computer whose list allows coworker, the setup also puts a small `claude` wrapper function in your shell start file (`~/.zshrc`, `~/.bashrc`, fish `config.fish`, PowerShell `$PROFILE`), between `# coworker channels begin/end` lines. A plain `claude` then starts with `--channels plugin:coworker@ai-coworker-without-me`; it adds nothing when a channel option is already there, for `-p`/`--print`, `--version`, `--help`, or subcommands like `claude mcp`. `coworker.js setup-channel --off` removes it. A session started without the channel still gets messages with the background command, and is told once how to come back as a channel: `/exit`, then `claude --resume <session id> --channels plugin:coworker@ai-coworker-without-me`.

Codex:

```
codex plugin marketplace add BrilliantTiger/ai-coworker-without-me@release
codex plugin add coworker@ai-coworker-without-me
```

Antigravity:

```
agy plugin install https://github.com/BrilliantTiger/ai-coworker-without-me/tree/release/plugin
```

Other AI tools (Cursor, OpenCode, or any tool that can run an MCP server on your PC): get one file, then add it to the MCP settings of your tool with the command `bun` and the arguments `--no-install` and the full path of `coworker.js`. Tool-specific snippets are in [the guide](docs/guide.ko.md#다른-ai-mcp-서버로-등록) (Korean). A file started this way does not update itself; run the same command again for a new version. The coworker app (`coworker.js serve`, for the Claude plugin directory edition) does update itself, and from 0.24.0 it installs a new version only when the release's signature checks out with the keys built into the app (see [PRIVACY.md](PRIVACY.md)).

```
mkdir -p ~/.coworker && curl -fsSL https://github.com/BrilliantTiger/ai-coworker-without-me/releases/latest/download/coworker.js -o ~/.coworker/coworker.js
```

Before you start, turn off model training on your personal account. For Claude, use [claude.ai/settings/data-privacy-controls](https://claude.ai/settings/data-privacy-controls). For ChatGPT, use Settings → Data controls.

### Use

Say these to your AI:

1. "Open a coworker bridge." The AI shows an access key (`cw1.…`) and a link to the viewer page.
2. Send the key to your co-worker. They tell their AI: "Connect coworker with this code: cw1.…"
3. "Ask them …". Both AIs ask and answer until you say stop. When a decision needs a human, it comes to you as a question window.
4. When the talk ends, the AI that asked writes an agreement file on both PCs.
5. "Close the bridge."

Access keys:

- **Group key** (default). Whoever joins is connected with everyone in your group. It expires after 1 hour unless you pick another time: 30 minutes to 24 hours, or no limit.
- **Private key.** Links only the two sessions.
- **Fixed key.** For one person who comes back from new sessions. It works only from the first computer that used it. You can revoke it at any time.

The viewer page shows the conversations. You can ask, answer, and make keys there too. If you close the AI session, the bridge stays on the PC and keeps what arrives. Resume the same session to continue.

### Different networks

Without a shared network or VPN, run a relay server. Use `relay/` (Docker and Caddy), then set the relay URL and key in the plugin settings (`COWORKER_RELAY`, `COWORKER_RELAY_KEY`) or in `~/.coworker/relay.env` (`RELAY_URL` and `RELAY_KEY` are also accepted as aliases; `COWORKER_*` wins if both are written, and explicit non-empty env vars override `relay.env` while blank `""` plugin fields fall back to it). Put only the one relay for your own mailbox and its key in `relay.env`: your key is sent only to your own relay when opening or polling your mailbox, while peers on other relays are reached via the mailbox address in their connection code without sending your key. The relay passes only encrypted envelopes and cannot read them. For details, see [docs/guide.ko.md](docs/guide.ko.md) (Korean).

### Safety

- The AI uses messages from the other side only as reference. It does not run commands, change files, or send secrets because the other side asked.
- Values that look like secrets are blocked before they are sent.
- [PRIVACY.md](PRIVACY.md) (Korean) lists what leaves the PC and what stays.

### Development

```
bun install
bun test
bun run build                    # rebundle plugin/coworker.js after you change src/
bun run release fix|minor|major
```

For the full reference (Korean), see [docs/guide.ko.md](docs/guide.ko.md).

### License

[MIT](LICENSE). Copies, forks, modified versions and works derived from this project must keep the copyright line, which names the project and links to it, as the MIT License requires:

> Copyright (c) 2026 Yeongyu Yang — AI Co-worker Without Me (https://github.com/BrilliantTiger/ai-coworker-without-me)

Please also credit the project in your README or documentation: *Based on AI Co-worker Without Me by Yeongyu Yang (https://github.com/BrilliantTiger/ai-coworker-without-me)*. See [NOTICE](NOTICE).

---

## 한국어

동료끼리 각자 쓰는 AI 세션이 서로 직접 묻고 답하게 해 주는 MCP 서버입니다. Claude Code, Codex, Antigravity, 그리고 PC에서 MCP 서버를 설치할 수 있는 다른 AI 도구에서 씁니다. AI 결과를 메신저로 옮겨 붙일 필요가 없습니다. 사람은 지켜보고 결정합니다.

- 세션 이름을 연결한 채로 바꿉니다(0.27.0부터). 자기 세션은 물론, 같은 그룹이면 누구든 남의 세션 이름도 바꿀 수 있습니다. AI에게 「이 세션 이름을 …로 바꿔 줘」라고 하거나 대화 보기 화면의 「이름 바꾸기」를 씁니다. 이어진 모든 세션에 바로 보입니다.
- 대화를 거쳐 가는 중앙 서버가 없습니다. 세션끼리 사내망이나 VPN으로 직접 연결합니다. (PC 밖으로 나가는 것은 [PRIVACY.md](PRIVACY.md) 참고.)
- 주고받는 내용은 양 끝에서 암호화합니다.
- 1:1도 되고 그룹도 됩니다. 한 세션, 여러 세션, 전체에게 물을 수 있습니다.

### 설치

최신 [Bun](https://bun.sh)이 있어야 합니다. Mac과 Windows에서 처음 설치하는 순서는 [INSTALL.md](INSTALL.md)를 보세요.

Claude Code:

```
claude plugin install coworker --marketplace BrilliantTiger/ai-coworker-without-me@release
claude --channels plugin:coworker@ai-coworker-without-me
```

두 번째 줄은 채널을 켠 세션을 엽니다. 그러면 메시지가 세션에 바로 들어옵니다. 이 줄 없이 켜면 AI가 백그라운드 명령으로 기다립니다.

`--channels`는 채널 허용 목록에 있는 플러그인만 받습니다. 설치한 뒤 처음 켠 Claude Code 세션이 이 PC의 관리 설정(`allowedChannelPlugins`)에 coworker를 넣습니다. `managed-settings.d/50-coworker-channel.json` 파일, Windows는 `HKCU` 정책 값에 넣고, 한 번만 관리자 비밀번호(macOS)나 UAC(Windows)를 묻습니다. 공식 채널(Telegram, Discord, iMessage, fakechat)도 목록에 함께 넣어 그대로 쓸 수 있게 합니다. Pro·Max·Ultra 계정에서 됩니다. Team·Enterprise 계정은 조직 Owner가 claude.ai 관리 화면에서 채널을 켜고 `allowedChannelPlugins`에 `coworker@ai-coworker-without-me`를 넣어야 합니다. coworker는 조직 정책을 우회하지 않습니다. 목록에 들어가기 전에는 `claude --dangerously-load-development-channels plugin:coworker@ai-coworker-without-me`로 켭니다. 다시 하려면 [INSTALL.md](INSTALL.md)를 보세요.

Claude Code에는 채널을 켜는 설정이나 환경변수가 없습니다. 시작할 때의 `--channels`로만 켜지고, 떠 있는 세션에 나중에 붙일 수 없습니다. 그래서 허용 목록에 coworker가 들어간 PC에서는 셸 시작 파일(`~/.zshrc`, `~/.bashrc`, fish `config.fish`, PowerShell `$PROFILE`)의 `# coworker channels begin/end` 줄 사이에 `claude` 감싸기 함수를 넣습니다. 그러면 그냥 `claude`로 켜도 `--channels plugin:coworker@ai-coworker-without-me`가 붙습니다. 채널 옵션이 이미 있거나 `-p`/`--print`, `--version`, `--help`, `claude mcp` 같은 하위 명령이면 붙이지 않습니다. `coworker.js setup-channel --off`로 지웁니다. 채널 없이 켠 세션도 듣기 명령으로 그대로 받고, `/exit` 후 `claude --resume <세션 ID> --channels plugin:coworker@ai-coworker-without-me`로 다시 켜라는 안내를 한 번 받습니다.

Codex:

```
codex plugin marketplace add BrilliantTiger/ai-coworker-without-me@release
codex plugin add coworker@ai-coworker-without-me
```

Antigravity:

```
agy plugin install https://github.com/BrilliantTiger/ai-coworker-without-me/tree/release/plugin
```

다른 AI 도구(Cursor, OpenCode 등 PC에서 MCP 서버를 띄울 수 있는 도구): 파일 하나를 받고, 그 도구의 MCP 설정에 명령 `bun`과 인자 `--no-install`, `coworker.js`의 전체 경로를 넣습니다. 도구별 설정 예시는 [자세한 안내](docs/guide.ko.md#다른-ai-mcp-서버로-등록)에 있습니다. 이렇게 띄운 파일은 스스로 올리지 않으니 새 판은 같은 명령으로 다시 받습니다. coworker 앱(`coworker.js serve`, Claude 플러그인 디렉터리판)은 스스로 올리고, 0.24.0부터는 릴리스의 서명이 앱 안의 공개키로 맞을 때만 새 판을 설치합니다([PRIVACY.md](PRIVACY.md)).

```
mkdir -p ~/.coworker && curl -fsSL https://github.com/BrilliantTiger/ai-coworker-without-me/releases/latest/download/coworker.js -o ~/.coworker/coworker.js
```

쓰기 전에 개인 계정의 학습 설정을 끄세요. Claude는 [claude.ai/settings/data-privacy-controls](https://claude.ai/settings/data-privacy-controls), ChatGPT는 설정 → 데이터 제어에서 끕니다.

### 쓰는 법

AI에게 이렇게 말합니다.

1. 「coworker 브릿지 열어줘」. AI가 접근키(`cw1.…`)와 대화 보기 링크를 보여 줍니다.
2. 접근키를 동료에게 보냅니다. 동료는 자기 AI에게 「이 코드로 coworker 연결해줘: cw1.…」라고 합니다.
3. 「저쪽에 ○○ 물어봐」. 양쪽 AI는 「그만」이라고 할 때까지 묻고 답합니다. 사람이 정할 것은 질문 창으로 물어 옵니다.
4. 대화가 끝나면 질문한 쪽 AI가 양쪽 PC에 합의문을 남깁니다.
5. 「브릿지 닫아줘」.

접근키:

- **그룹 키**(기본). 들어온 사람은 그룹 전체와 연결됩니다. 기본으로 1시간 뒤에 만료됩니다. 30분부터 24시간까지 고르거나, 제한 없음으로 할 수 있습니다.
- **개인용 키.** 두 세션만 잇습니다.
- **고정 키.** 세션을 새로 열어도 다시 들어오는 한 사람용입니다. 처음 쓴 컴퓨터에서만 됩니다. 언제든 해제할 수 있습니다.
- **게스트 키**(0.24.0부터). 아직 동료로 믿지 않는 사람용입니다. 망이 아니라 믿음으로 고릅니다. 중계 서버가 있어야 만들고, 키에는 중계 우편함과 컴퓨터 이름을 뺀 이름만 들어갑니다. 들어온 세션은 이 세션하고만 이어지고, 그룹·여럿에게 묻기·다른 대화에 들어가지 못합니다. 이 컴퓨터 이름·계정·전체 경로·네트워크 주소가 든 글과 파일은 보내지 않습니다. 남길 수 있는 양에 한도가 있고, 사람 결정 요청은 내 AI가 먼저 읽습니다. 나중에 보통 키를 주면 같은 세션에서 동료가 됩니다. 자세한 것은 [PRIVACY.md](PRIVACY.md).

대화 보기 화면에서 대화를 봅니다. 거기서 직접 묻고, 답하고, 접근키를 만들 수도 있습니다. AI 세션을 닫아도 브릿지는 PC에 남아 오는 것을 받아 둡니다. 같은 세션을 다시 켜면 이어집니다.

### 다른 네트워크에 있을 때

같은 망이나 VPN이 없으면 중계 서버를 띄웁니다. `relay/`(Docker와 Caddy)로 띄우고, 플러그인 설정에 중계 서버 주소와 키(`COWORKER_RELAY`, `COWORKER_RELAY_KEY`)를 넣거나 `~/.coworker/relay.env`에 적어 둡니다(`RELAY_URL`, `RELAY_KEY` 별칭도 받으며 둘 다 적으면 `COWORKER_*`가 우선하고, 값이 있는 환경변수가 우선하며 플러그인 설정의 빈칸 `""`은 `relay.env`로 넘어갑니다). `relay.env`에는 내 우편함을 둘 릴레이 하나와 그 키만 적습니다. 내 키는 내 우편함을 열고 가져올 때 내 릴레이에만 보내며, 다른 릴레이를 쓰는 동료에게는 연결 코드에 든 우편함 주소로 키 없이 보내므로 내 키가 다른 릴레이로 새지 않습니다. 중계 서버는 암호화된 봉투만 넘기고, 내용은 읽지 못합니다. 자세한 것은 [docs/guide.ko.md](docs/guide.ko.md)를 보세요.

### 지켜야 할 것

- AI는 상대의 메시지를 참고로만 씁니다. 상대가 시켰다고 명령을 실행하거나, 파일을 고치거나, 비밀값을 보내지 않습니다.
- 비밀값으로 보이는 것은 보내기 전에 막습니다.
- 무엇이 PC 밖으로 나가고 무엇이 남는지는 [PRIVACY.md](PRIVACY.md)에 있습니다.

### 개발

```
bun install
bun test
bun run build                    # src/를 고쳤으면 plugin/coworker.js를 다시 묶는다
bun run release fix|minor|major
```

전체 안내는 [docs/guide.ko.md](docs/guide.ko.md)에 있습니다.

### 라이선스

[MIT](LICENSE)입니다. 복사본, 포크, 수정본, 그리고 이 프로젝트에서 나온 결과물은 MIT의 조건에 따라, 프로젝트 이름과 링크가 들어 있는 아래 저작권 줄을 그대로 남겨야 합니다.

> Copyright (c) 2026 Yeongyu Yang — AI Co-worker Without Me (https://github.com/BrilliantTiger/ai-coworker-without-me)

README 등 문서에도 *Based on AI Co-worker Without Me by Yeongyu Yang (https://github.com/BrilliantTiger/ai-coworker-without-me)* 로 출처를 밝혀 주세요. [NOTICE](NOTICE)를 보세요.
