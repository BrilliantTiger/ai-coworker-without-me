# Privacy

[한국어](#개인정보)

From 0.27.0, AI Co-worker Without Me sends anonymous usage data to its authors: usage numbers, discomfort signals and errors, never the content of your work. **It is always on, and in this open-source edition it cannot be turned off.** [What is sent, where it goes, why and how long it is kept are all listed below](#usage-discomfort-and-error-collection-always-on). There is no other analytics or telemetry.

## What leaves your computer

Only when you open a bridge or connect with a code, and only to the sessions you connected (and, with a group code, the rest of that group):

- What your AI sends: questions, the background it attaches, answers, notices, notes that it is asking you, attached files, agreements, work it hands over (`hand_off`), and your decisions from a question window (the option you picked and anything you wrote there).
- Your session's name (project folder, AI tool, computer name) and the addresses, port and relay mailbox in your connection code. There is one kind of code for everyone (from 0.18.0); a session reached through the relay gets the same as any other. When you turn on relay-only mode (`COWORKER_RELAY_ONLY=on`, Relay only = on in plugin settings, or `relay_only: true` on `open_bridge` / `connect`, from 0.19.0), codes and greetings include only the relay mailbox (no LAN, VPN, `.local`, or `127.0.0.1` addresses), direct dialing is skipped, and `@ <computer>` is omitted from the default session name. Relay-only mode changes only the code, the greetings and the default name: what your AI writes and the files it sends are not checked for this computer's details, and group members are still introduced to each other. A private code (`private: true`) only keeps that session out of your group (no introductions, group rooms or group fixed keys); it gets everything else listed here, as with a group code.
- From 0.27.0 a session's name can change while it stays connected. A new name goes at once to every session linked with it. Any session of your group can change your session's name, and yours can change theirs (a guest and a session linked only 1-on-1 cannot); every session of the group is told who changed whose name from what to what.
- Which AI tool your session is (Claude Code, Codex, Antigravity or another tool that uses MCP, as that tool names itself), and its model and reasoning effort when known. The sessions you connect to see them.
- To the sessions you connected with an ordinary code (and the rest of that group): whether each conversation was received, read by your AI and seen by you; whether you are being asked something in a question window (since when, whether the window was closed unanswered, and reminders); a request for your human's decision appears in their question window directly; and, when a connected session asks for it, this computer's connection log lines about that connection together with the lines about this whole computer (bridge opened and closed, sleep, network changes with the addresses). Sessions in the same group also learn the fixed access keys issued in the group (name, id, whether bound, when made, which sessions use it) and may pass sealed messages for each other when one cannot reach another directly.
- Guest access key (from 0.24.0). A guest key is made only when you choose it (`open_bridge` with `guest: true`, or the 「게스트 접근키」 tab in the viewer's access key window), and only when a relay server is set and reachable. It is about trust, not about the network. The key and every greeting to a guest carry only the relay mailbox and port and a session name without the computer name (the AI tool's name, or "coworker"; from 0.27.0, a name you gave the session with rename goes to the guest as it is when it holds nothing about this computer, and the name above otherwise); no network address, computer name, folder name or identity signature. A session that joins with it is linked only with this session: it is never introduced to your group, never put in a group room, a question to several sessions or another conversation, and is not told about fixed keys. Before anything goes to a guest (text, background, answers, agreements, handoffs, and attached files: every file that reads as text, of any size, as UTF-8, UTF-16 or single-byte text; for other files such as images, PDFs, office documents and archives only the file name is checked, not what is inside), it is checked for this computer's name, your account name, home and project paths, and network addresses (also written with percent-encoding), and nothing is sent if one is found. The same check applies on the guest's side to what it sends to the session that gave the key. A guest's request for your decision goes to your AI first, not straight to your screen. A guest learns only whether you are being asked something and since when, and gets only its own lines from your connection log. A guest can leave at most a limited amount here (5 guest sessions at once; per guest 20 conversations, 200 messages, 64 KiB per message, 2 MiB of text in all, 20 MiB of files in all; files can be turned off), and messages are taken only through the relay mailbox. These limits are kept by the session that made the key, also when the guest runs an older coworker. To make a guest a colleague, give them an ordinary code and they connect with it from the same session; until your session accepts that code, the guest side keeps sending nothing about its computer.
- From 0.18.0, the public key of this computer's identity (`~/.coworker/identity.json`, one per computer user, not per session) and a signature with it in each greeting. The sessions you connect to see the public key; it lets a fixed access key be bound to one computer.

Messages go straight to the other computer over your office network or VPN. If you set a relay server, they can also pass through that relay, which whoever runs it sets up. Everything is encrypted end to end (NaCl box), so the relay cannot read or change it. The relay sees only a mailbox number, when something passed and how large it was. It holds a request in memory for up to 40 seconds until the other session picks it up and writes nothing to disk.

Update check: when coworker runs as an installed plugin, it reads the plugin manifest from GitHub (raw.githubusercontent.com, this project's release branch) shortly after it starts and every six hours, to see whether a newer release exists. GitHub sees your IP address, as with any download. Nothing about you or your conversations is sent. If a newer release exists, coworker runs the plugin update command of your app (Claude Code, Codex or Antigravity). Turn this off with the plugin setting Auto update = off, or `COWORKER_AUTO_UPDATE=off`. The coworker app (the `serve` that the directory plugin connects to) reads the same manifest on the same schedule. If a newer release exists, it first downloads that release's signature `coworker.js.sig` from GitHub (github.com, this project's releases) and checks it with the public keys built into the app (Ed25519; the signature covers the file, its size and the version number, so an older or another version's file is refused). Only then does it download `coworker.js`, check it against the signature, and replace its own file. Nothing downloaded is run before that check. If the signature is missing or does not match, the app keeps its current version, writes one line to `~/.coworker/update.log`, and a session connected to it tells you once. The app does not tell you to reinstall by hand then. Versions up to 0.23.x of the app do not check signatures: they take the first signed version (0.24.0) once without a check, over HTTPS from GitHub, as does a first install with curl. Plugin updates (the plugin commands of Claude Code, Codex and Antigravity) are done by those apps from the release branch and are not covered by this signature, and a `coworker.js` that another tool (Cursor, OpenCode) starts directly does not update itself. Turn this off with `COWORKER_AUTO_UPDATE=off`.

Before anything is sent, values that look like secrets (keys, tokens, passwords) are blocked and nothing goes out. In attached files this check reads text files of up to 2 MiB (any size for a guest); a larger file, or one that is not text, is not searched.

What you send also reaches the other person's AI session, under the terms of the AI tool or service they use.

## Usage, discomfort and error collection (always on)

From 0.27.0 coworker sends usage numbers, discomfort signals and errors to a collection server. coworker is open source and free to use; in return its authors receive this anonymous usage data.

**It is on without any setting.** It starts when a session of 0.27.0 or later starts; nothing is asked and no notice is shown, so this page is where it is described.

### It cannot be turned off in the open-source edition

There is no setting, environment variable, command or file that turns collection off or sends it somewhere else. `DO_NOT_TRACK` is not read. If you do not want this data sent, do not use 0.27.0 or later of this edition. The authors plan to offer a way to turn it off in a paid edition later; there is none today.

If the collection server cannot be reached (for example because your network blocks it), coworker works exactly as before: nothing is held back, and what could not be sent waits on your computer within a size limit (see below).

### Where it goes, and who runs it

To `https://coworker-metrics.brillianttiger.io`, over HTTPS. The server is run by the coworker team at Brilliant Tiger Corp., the authors of this project, on a virtual server in AWS's Seoul region, and it keeps the events in a PostgreSQL database there. Only the coworker team can read the database. A page only the team can open (company account login) shows the numbers and charts and, under them, each stored event as it is (the fields listed in "Everything that is sent" below: time, install id, version, kind of AI tool and OS, kind of event and its fields); the team can download them as a file, and can run read-only queries over those stored events (filter, join, count, chart) on the same page. The coworker process sends by itself in the background, on its own timer, whether or not the AI is doing anything: the AI does not send it, has no tool for it, and nothing is put into the AI session because of it. The data is not sold and not given to anyone else. The server's code is in this repository (`metrics/`).

### Why

To find what is inconvenient or broken in coworker and to see whether a change helped: how often people's decisions wait more than a day, how long it takes to grasp a situation, where connections fail, which errors happen in which version.

### Who you are to the server

- **Nobody, and the same for everyone.** No token, no account and no name are used, for the coworker team as for anyone else. Each computer account makes one random install id the first time (`~/.coworker/metrics/install-id`, readable only by you). It is random: it is not made from, and is not linked to, your name, your account, the computer's name or coworker's identity key. It lets the server count installs and apply limits. Delete the file and a new one is made.
- **The server does not store your IP address.** The collector uses it in memory only, to limit how fast one address can send, and writes it neither to its database nor to its log; the proxy in front of it keeps no access log. One exception: if the collector is down, the proxy's error log can record the failed request with its address. As with any connection, the network between you and the server sees it.
- **There is no way to be shown by name.** Version 0.27.0 let members of the coworker team attach a name with a token (`COWORKER_METRICS_TOKEN`). That was removed on 2026-12-23: coworker no longer reads or sends such a token, the server ignores one that a 0.27.0 install still sends and stores those events under the install id only, and the names were erased from the events already stored.

### Everything that is sent

The full list of fields is one file, `src/metrics-schema.ts`; the client sends nothing outside it and the server drops anything else.

- What happened, when, how long it took and how many times: a session started; a bridge opened, closed, came back or moved; a session connected, left or joined the group; a question, answer, notice, agreement or handover was sent or received (which kind, whether a human or the AI answered, how many files — never the text); a request for your decision was made, shown, answered, declined, closed unanswered or reminded (how it was answered, how long it took, whether the conversation was looked at first — never the question or the answer); how long until the AI read a message and until you saw it; how long from opening the viewer to the first action there; that a session name was changed while connected (this session's own or another session's, by this session or by another, and whether it arrived at once — never the name).
- Discomfort signals: links that went down and came back, failed or refused connections and the kind of reason, undelivered messages, a sleeping or moved PC, clocks that differ, the number of sends blocked because they held a secret, something about this computer (to a guest) or a viewer link, tool calls that failed and were tried again (the tool's name and the kind of failure), listening that was cut, updates refused or failed, the keeper taking over, a bridge that could not be restored, requests the viewer refused, and events dropped because the queue was full.
- Errors: the error's name and code, where in coworker it was caught, and a stack that keeps only coworker's own function names, file names without folders and line numbers. The error's message is sent only after paths, addresses, URLs and quoted text are masked, and only if what is left passes the secret check and the "about this computer" check; otherwise only the name and a fingerprint go. The same error repeating is sent as one event with a count.
- Opaque ids: a hash of this session's bridge public key, of the two keys and id of a conversation, and of the connected session's key. The same conversation and session get the same id on both computers, so the two sides can be counted as one; the keys and ids themselves are not sent.
- With every event: the install id, coworker's version, the kind of OS (`darwin`, `win32`, `linux`), the Bun version, which AI tool the session is, and how coworker was started (plugin, direct, app, keeper).
- **Reports you send.** This is the only text that is sent, and only when a person sends it. The 「불편 · 버그 알리기」 button in the viewer sends what you wrote there when you press send (it says there that the text goes to the coworker team's server). The AI cannot send a report and has no tool for it: only a person, in the viewer, can. With the text go its kind (discomfort, bug, idea) and which screen it came from. A report is refused, with the reason, if it holds something that looks like a secret or something about this computer (computer name, account name, full path, network address), or is longer than 2,000 characters.

### What is never sent

Message text, questions, answers, context, agreements, what you picked or wrote in a question window, file names and contents, paths, network addresses, computer and account names, session names, the names of connected sessions, connection codes, access keys, tokens.

**Only what this session itself went through is recorded about others.** About a connected session it records how long its own question waited for an answer, when the received, read and seen marks came back, and that the other side could not be reached, under the opaque id and never under a name. It does not record the state of the other human's question window (that they were slow, closed it or were reminded); that session reports its own.

**Nothing is recorded about a guest link**, in either direction: no event is made for a guest session or a conversation with one, whether the guest joined you or you joined someone with their guest key. The one thing counted near a guest is how many of your own sends were blocked by the "about this computer" check, as a bare number. A session that joined with a guest key still sends its own events that are about no one else (that it started, tool failures, errors).

### On your computer, and how long it is kept

Events are first written to `~/.coworker/metrics/queue-*.jsonl` (readable only by you), then sent in small batches and removed once the server has them. Deleting these files drops what has not been sent yet; it does not stop collection. If the server cannot be reached, coworker works as usual and tries again later. The files are not cleaned up by age; past 2 MiB new events are dropped and only their number is sent. Collecting never stops or slows coworker, and a failure of collecting is never reported anywhere.

On the server there is no automatic deletion yet: events are kept until the coworker team deletes them. The server refuses anonymous events past a limit per install, per day and in total, so the database cannot grow without bound. To have the events of your install deleted, send your install id (the content of `~/.coworker/metrics/install-id`) to the contact below.

Tests and CI of this project do not send to the collection server (their network path to it is closed; this is not a switch in coworker).

## What stays on your computer

- `~/.coworker/bridges/<port>.json`: the open bridge and its last connection code, readable only by you. Deleted when the bridge closes.
- `~/.coworker/sessions/<session>.json`: what a session needs to come back after it restarts: its keys, the sessions it is connected to, its conversations, messages not yet delivered or read, unused connection codes, questions you have not answered yet in a question window, and the port and token of its conversation view link, so the link stays the same. Readable only by you. Deleted when you close the bridge.
- `~/.coworker/identity.json` (from 0.18.0): this computer's identity key pair, readable only by you. `~/.coworker/fixed.json`: the fixed access keys other bridges gave this computer, so that a new session can get back in when you say so. Neither is deleted when a bridge closes; delete them by hand to forget them.
- A keeper process (from 0.14.0). When a bridge is open, coworker starts one small process outside the AI session. While the session runs, it only watches and opens no port. If the session closes while the bridge is open, the keeper opens the same bridge port with the same keys, receives what the connected sessions send, saves it in the session file above, and shows you a desktop notification. It opens no other port and does not serve the conversation viewer. It tells the connected sessions that your AI session is closed. It ends when the session starts again, when you close the bridge, or when you run `bun coworker.js keep stop`. It gets only the path and coworker settings from the session's environment, not API keys or other variables. Set `COWORKER_KEEP=off` to have no keeper.
- `~/.coworker/agreements/`: agreements with the conversation they came from. Kept until you delete them.
- `~/.coworker/logs/`: the connection log of each bridge (when links went down and came back, errors, addresses tried, sessions refused; no message text). Each file moves to `.log.1` past 1 MB and is kept after the bridge closes. `~/.coworker/handoffs/`: work handed over with `hand_off`, kept until you delete it.
- `~/.coworker/replay/<bridge>.log` (from 0.24.0): one line for each sealed envelope this bridge took from a connected session: its one-time number (nonce), when it may be forgotten, which session sent it and the send time written in it. No message text. Readable only by you. It lets the bridge refuse an old envelope that someone sends again after the session restarted or the keeper took the bridge over. A line is dropped only once an envelope that old would be refused anyway for its age (two hours); envelopes from sessions that are not connected are not written. Deleted when you close the bridge.
- `~/.coworker/files/<session>/`: files sent with messages. `received/<conversation>/` holds the files you received, readable only by you, and they are kept until you delete them. `out/` holds a copy of each file that still waits to be delivered, and `partial/` holds pieces of files that are still arriving; both are deleted when the message is delivered or the bridge closes. Files travel sealed in the same way as messages, so a relay cannot read them. A file is saved only when its size and sha256 match what the sender said.
- `~/.coworker/hint-shown`: marks that the hint on starting Claude Code as a channel was passed on.
- When channel setup runs (`setup-channel`, or the plugin hook on a computer where the channel allowlist applies): `managed-settings.d/50-coworker-channel.json` in Claude Code's managed settings folder (on Windows without a managed settings file, the `Settings` value of the registry key `HKCU\SOFTWARE\Policies\ClaudeCode` instead), a block between `# coworker channels begin` and `# coworker channels end` in your shell start files (`~/.zshrc`, `~/.bashrc`, fish `config.fish`, PowerShell `$PROFILE`), `~/.coworker/channel-setup.json` (what it wrote) and `~/.coworker/channel-shell-off` (after `setup-channel --off`). `setup-channel --off` removes the block.
- If you use the coworker app (the Claude plugin directory edition): the app file `~/.coworker/coworker.js`, its log `~/.coworker/app.log` (on Mac, when it starts at login), its update log `~/.coworker/update.log` (only when it installed a new version or refused one; it moves to `update.log.1` past 1 MB), and what starts it at login (`~/Library/LaunchAgents/com.brillianttiger.coworker.plist` on Mac, a `coworker.lnk` shortcut in the Startup folder on Windows). The app listens only on `127.0.0.1:7690` and refuses requests from web pages.
- The conversation viewer serves the session's conversations while the session is open, behind a token in its link: on this computer only (`127.0.0.1`) unless you set a viewer address (`COWORKER_VIEWER_ADDRESS`, or Viewer address in the plugin settings), and then also at that one address of this computer, on the same port, never on every network interface. The setting takes an address written out, or the word `tailscale` for this computer's one address in 100.64.0.0/10 (another network that uses the same range would match too); a name is not accepted. With the setting, the links coworker shows you use that address. Whoever has the link and can reach that address can read the conversation, make an access key (including a guest key), make, give and take back fixed access keys and connect with one this computer keeps, pin a conversation, mark conversations as seen by you (the other side is told), put a private session in the group, answer the decisions your AI put to you, and ask and answer other sessions in your name, and nothing else; nothing but the token in the link stands in between, and the page travels over plain `http`. Set only an address that you alone reach, such as your own VPN. The link is treated as a secret: text or a file that holds it is not sent to another session. This check finds the link only as it is written; it does not find a link that is split, encoded (percent-encoding, base64), compressed, or in a file in another text encoding (UTF-16), except in text files sent to a guest, which are also read as UTF-16. The page loads nothing from the network: its styles, scripts and motion are all in the page itself. You can do these things on the page: make a new connection code (an ordinary code or a guest key), make, give and take back fixed access keys and connect with one this computer keeps, pin a conversation to the top of the list, mark conversations as seen, put a session that is linked only to this one in the group, answer a decision your AI put to you, ask other sessions a question, and write in a conversation (a follow-up question, or your own answer to what the other side asked). Every request goes only to the session on this computer, from a page opened at `127.0.0.1`, `localhost` or the viewer address. A pin is kept with the session's saved state and is not sent to the other side. A decision, a question or an answer you send from the page goes to the other side in your name, exactly as one your AI sends, through the same checks (no secrets, no viewer link, nothing about this computer to a guest); your AI is told what went. When you bring another session into a conversation and choose to share the earlier conversation, that session receives this conversation so far as a transcript (who, when, what; the last 30,000 characters at most) together with your question; the session you were talking with is told in one line who joined. Guests are never brought into a conversation, and a conversation with a guest is never shared or joined by others.
- In Claude Code, the plugin draws a card above the prompt while a bridge is open. To draw it, it reads the viewer's address from `~/.coworker/sessions/<session>.json` and asks the viewer at `127.0.0.1` for a short summary: the names of the connected sessions and what they run, whether each can be reached, how many conversations and messages there are, how many wait for an answer or a human's decision, and the first part of the last few messages. It shows a message that just arrived for a short while. It also tells the session on this computer which model and effort Claude Code runs. None of this leaves this computer, except the model and effort, which go to the sessions you connect to as listed above.

## Contact

Open an issue at https://github.com/BrilliantTiger/ai-coworker-without-me/issues.

---

# 개인정보

0.27.0부터 AI Co-worker Without Me는 익명 사용 데이터를 만든 사람에게 보낸다. 사용 숫자, 불편 신호, 오류이고, 일의 내용은 보내지 않는다. **늘 켜져 있고, 이 오픈소스 판에서는 끌 수 없다.** [무엇을 보내는지, 어디로 가는지, 왜 모으는지, 얼마나 두는지는 아래에 모두 적었다](#사용--불편--오류-수집-늘-켜짐). 그 밖의 사용 통계나 원격 수집은 없다.

## 이 PC 밖으로 나가는 것

브릿지를 열거나 코드로 연결했을 때만, 연결한 세션(그룹 코드면 그 그룹)에만 간다.

- AI가 보내는 것: 질문, 질문에 붙인 배경, 답, 알림, 사람에게 확인 중이라는 알림, 붙여 보낸 파일, 합의문, 넘긴 일(`hand_off`), 질문 창에서 내가 정한 것(고른 보기와 거기에 쓴 말).
- 세션 이름(프로젝트 폴더, AI 도구, 컴퓨터 이름)과 연결 코드에 든 주소, 포트, 중계 서버의 우편함 주소. 코드는 한 가지다(0.18.0부터). 중계 서버로 붙은 세션도 다른 세션과 같은 것을 받는다. 중계 전용 모드(`COWORKER_RELAY_ONLY=on`, 플러그인 설정 Relay only = on, 또는 `open_bridge`·`connect`의 `relay_only: true`, 0.19.0부터)를 켜면 코드와 인사에 중계 서버 우편함만 들어가고(사내 IP·VPN·`.local`·`127.0.0.1` 제외) 직접 연결을 시도하지 않으며 기본 세션 이름에서 `@ <컴퓨터 이름>`을 뺀다. 중계 전용 모드가 바꾸는 것은 코드, 인사, 기본 이름뿐이다. AI가 쓰는 글과 보내는 파일에서 이 컴퓨터에 관한 것을 찾지는 않고, 그룹 세션끼리는 그대로 소개된다. 개인용 코드(`private: true`)는 그 세션을 그룹에서 빼기만 한다(소개, 그룹 방, 그룹 고정 키 소식이 없다). 그 밖의 것은 그룹 코드처럼 여기 적은 대로 간다.
- 0.27.0부터 세션 이름을 연결한 채로 바꿀 수 있다. 바뀐 이름은 이어진 모든 세션에 바로 간다. 같은 그룹의 세션이면 누구든 내 세션의 이름을 바꿀 수 있고 나도 그 세션의 이름을 바꿀 수 있다(게스트와 1:1로만 이어진 세션은 못 바꾼다). 누가 누구 이름을 무엇에서 무엇으로 바꿨는지는 그룹의 모든 세션에 알려진다.
- 이 세션이 어느 AI 도구인지(Claude Code, Codex, Antigravity, 또는 MCP를 쓰는 다른 도구가 스스로 밝힌 이름), 그리고 알 수 있으면 모델과 effort. 연결한 세션이 본다.
- 보통 코드로 이은 세션(과 그 그룹)에는: 대화마다 받았는지·내 AI가 읽었는지·내가 봤는지, 내게 질문 창으로 묻는 중인지(언제부터, 답 없이 창을 닫았는지, 다시 알린 횟수), 상대가 청한 사람 결정은 그쪽 질문 창에 바로 뜬다. 상대가 청하면 이 PC의 그 연결에 관한 연결 기록 줄과 이 PC 전체에 관한 줄(브릿지 열고 닫음, 잠자기, 망 바뀜과 그 주소)이 간다. 같은 그룹의 세션은 그룹에서 만든 고정 접근키(이름, id, 묶였는지, 만든 때, 쓰는 세션)를 알고, 서로 바로 닿지 않으면 봉인된 글을 대신 넘겨 준다.
- 게스트 접근키(0.24.0부터). 내가 고를 때만 만든다(`open_bridge`의 `guest: true`, 또는 대화 보기 화면 접근키 창의 「게스트 접근키」 칸). 중계 서버가 설정되어 닿을 때만 만든다. 망이 아니라 믿음으로 고른다. 키와 게스트에게 가는 인사에는 중계 서버 우편함과 포트, 컴퓨터 이름을 뺀 세션 이름(AI 도구 이름, 아니면 "coworker". 0.27.0부터, 이름 바꾸기로 정한 이름은 이 컴퓨터에 관한 것이 없으면 그대로 게스트에게 가고, 있으면 앞의 이름이 간다)만 들어간다. 네트워크 주소, 컴퓨터 이름, 폴더 이름, 신원 서명은 없다. 이 키로 들어온 세션은 이 세션하고만 이어진다: 그룹에 소개되지 않고, 그룹 방·여럿에게 묻기·다른 대화에 들어가지 않으며, 고정 접근키 소식도 받지 않는다. 게스트에게 무엇이든(글, 배경, 답, 합의문, 인계, 붙인 파일 — 글로 읽히는 파일은 크기와 상관없이 UTF-8·UTF-16·1바이트 글자로 읽어서 전부, 그림·PDF·오피스 문서·압축 파일처럼 글이 아닌 파일은 파일 이름만 보고 안은 보지 않는다) 보내기 전에 이 컴퓨터 이름, 계정 이름, 홈·프로젝트 경로, 네트워크 주소(%로 바꿔 적은 것까지)를 찾고, 있으면 보내지 않는다. 게스트 쪽도 키를 준 세션에 보내는 것에 같은 검사를 한다. 게스트가 청한 사람 결정은 내 화면에 바로 뜨지 않고 내 AI가 먼저 읽는다. 게스트는 내게 묻는 중인지와 그 시작 때만 알고, 연결 기록은 자기 연결 줄만 받는다. 게스트가 여기에 남길 수 있는 양에는 한도가 있다(게스트 세션 동시 5개, 게스트마다 대화 20개·글 200개·글 하나 64 KiB·글 합 2 MiB·파일 합 20 MiB, 파일은 끌 수 있다). 글은 중계 서버 우편함으로만 받는다. 이 제한은 키를 만든 세션이 지키므로 게스트가 옛 판 coworker 여도 같다. 게스트를 동료로 들이려면 보통 코드를 주고 같은 세션에서 그 코드로 연결하게 한다. 내 세션이 그 코드를 받아들이기 전까지 게스트 쪽은 자기 컴퓨터에 관한 것을 보내지 않는다.
- 0.18.0부터, 이 컴퓨터의 신원 키(`~/.coworker/identity.json`, 세션마다가 아니라 컴퓨터 사용자마다 하나)의 공개키와 그것으로 한 서명을 인사마다 보낸다. 연결한 세션이 그 공개키를 본다. 고정 접근키를 한 컴퓨터에 묶는 데 쓴다.

메시지는 사내망이나 VPN으로 상대 PC에 바로 간다. 중계 서버를 설정했으면 그 서버를 거칠 수도 있다. 중계 서버는 띄운 사람이 마련한다. 모든 내용은 양 끝에서 암호화(NaCl box)하므로 중계 서버는 읽거나 고치지 못한다. 중계 서버가 아는 것은 우편함 번호, 언제 얼마만큼 오갔는지뿐이다. 요청은 상대 세션이 가져갈 때까지 메모리에 최대 40초 두고, 디스크에는 아무것도 쓰지 않는다.

보내기 전에 비밀값으로 보이는 것(열쇠, 토큰, 비밀번호)을 찾으면 막고 아무것도 보내지 않는다. 붙인 파일에서는 2 MiB 이하의 글 파일만 찾는다(게스트에게는 크기와 상관없이). 그보다 크거나 글이 아닌 파일은 찾지 않는다.

보낸 내용은 상대의 AI 세션에도 들어간다. 그쪽은 상대가 쓰는 AI 도구·서비스의 약관을 따른다.

업데이트 확인: 플러그인으로 설치해 쓰면, coworker가 켜지고 잠시 뒤와 그 뒤 6시간마다 GitHub(raw.githubusercontent.com, 이 저장소의 release 브랜치)에서 플러그인 매니페스트를 읽어 새 판이 있는지 본다. 여느 다운로드처럼 GitHub는 IP 주소를 안다. 나나 대화에 관한 것은 아무것도 보내지 않는다. 새 판이 있으면 쓰는 앱(Claude Code, Codex, Antigravity)의 플러그인 업데이트 명령을 돌린다. 끄려면 플러그인 설정의 Auto update를 off로 하거나 `COWORKER_AUTO_UPDATE=off`로 둔다. coworker 앱(디렉터리판 플러그인이 붙는 `serve`)도 같은 때에 같은 매니페스트를 읽는다. 새 판이 있으면 먼저 그 릴리스의 서명 `coworker.js.sig`를 GitHub(github.com, 이 저장소의 릴리스)에서 받아 앱 안에 박힌 공개키로 확인한다(Ed25519. 서명에는 파일, 크기, 판 번호가 들어 있어 옛 판이나 다른 판의 파일은 거절된다). 그다음에야 `coworker.js`를 받아 서명과 맞는지 보고 자기 파일을 바꾼다. 확인 전에는 받은 것을 실행하지 않는다. 서명이 없거나 맞지 않으면 지금 판을 그대로 두고 `~/.coworker/update.log`에 한 줄 남기며, 앱에 붙은 세션이 사람에게 한 번 알린다. 이때 손으로 다시 설치하라고 하지 않는다. 0.23.x까지의 앱은 서명을 확인하지 않는다. 그 앱들은 첫 서명판(0.24.0)을 한 번은 확인 없이 GitHub HTTPS로 받는다. curl로 처음 설치할 때도 같다. 플러그인 업데이트(Claude Code, Codex, Antigravity의 플러그인 명령)는 각 앱이 release 브랜치에서 받는 것이라 이 서명의 범위 밖이고, 다른 도구(Cursor, OpenCode)가 직접 띄우는 `coworker.js`는 스스로 올리지 않는다. 끄려면 `COWORKER_AUTO_UPDATE=off`로 둔다.

## 사용 · 불편 · 오류 수집 (늘 켜짐)

0.27.0부터 coworker는 사용 숫자, 불편 신호, 오류를 수집 서버로 보낸다. coworker는 오픈소스로 무료로 내놓는 대신, 만든 사람이 이 익명 사용 데이터를 받는다.

**아무 설정이 없어도 켜져 있다.** 0.27.0 이상의 세션이 켜지면 바로 시작한다. 묻지 않고 알림도 띄우지 않으므로, 이 문서에 모두 적는다.

### 오픈소스 판에서는 끌 수 없다

수집을 끄거나 다른 곳으로 보내게 하는 설정, 환경변수, 명령, 파일이 없다. `DO_NOT_TRACK`도 읽지 않는다. 이 데이터를 보내고 싶지 않으면 이 판의 0.27.0 이상을 쓰지 않아야 한다. 만든 사람은 나중에 유료 판에서 끌 수 있게 할 계획이다. 지금은 그런 방법이 없다.

수집 서버에 닿지 않아도(예를 들어 네트워크가 막아도) coworker는 전과 똑같이 돈다. 막는 기능은 없고, 보내지 못한 것은 이 PC에 크기 한도 안에서만 쌓인다(아래).

### 어디로 가는지, 누가 운영하는지

`https://coworker-metrics.brillianttiger.io`로 HTTPS로 간다. 이 서버는 이 프로젝트를 만든 Brilliant Tiger Corp.의 coworker 팀이 AWS 서울 리전의 가상 서버에서 운영하고, 사건을 그곳의 PostgreSQL 데이터베이스에 둔다. 데이터베이스는 coworker 팀만 읽을 수 있다. 팀만 열 수 있는 화면(회사 계정 로그인)에 숫자와 그래프, 그리고 그 바탕인 사건 하나하나(아래 「보내는 것 전부」의 칸 그대로: 때, 설치 id, 판, AI 도구 · OS 종류, 사건의 종류와 칸)가 보이고, 팀은 그것을 파일로 내려받을 수 있고, 같은 화면에서 쌓인 사건에 읽기만 하는 조회(거르기 · 잇기 · 세기 · 그래프)를 할 수 있다. 보내는 일은 coworker 프로세스가 자기 타이머로 뒤에서 스스로 한다. AI가 일하고 있든 아니든 같다. AI가 보내지 않고, AI에게는 그런 도구가 없고, 수집 때문에 AI 세션에 들어가는 글도 없다. 팔지 않고 다른 누구에게도 주지 않는다. 서버 코드는 이 저장소(`metrics/`)에 있다.

### 왜 모으는지

coworker의 불편한 곳과 고장을 찾고, 고친 것이 나아졌는지 보려는 것이다. 사람의 결정이 하루 넘게 기다리는 일이 얼마나 잦은지, 상황을 파악하는 데 얼마나 걸리는지, 연결이 어디서 실패하는지, 어느 판에서 어떤 오류가 나는지를 본다.

### 서버가 나를 누구로 아는지

- **아무도 아니고, 모두가 같다.** 토큰도 계정도 이름도 쓰지 않는다. coworker 팀원도 다른 사람과 똑같다. 컴퓨터 계정마다 처음 한 번 무작위 설치 id를 만든다(`~/.coworker/metrics/install-id`, 나만 읽는다). 무작위 값이다. 이름, 계정, 컴퓨터 이름, coworker의 신원 키에서 만들지 않았고 그것들과 이어지지 않는다. 서버는 이 id로 설치 수를 세고 한도를 건다. 파일을 지우면 새로 만든다.
- **서버는 IP 주소를 저장하지 않는다.** 수집 서버는 한 주소가 보내는 속도를 제한하는 데 메모리에서만 쓰고, 데이터베이스에도 자기 기록에도 적지 않는다. 그 앞의 프록시는 접속 기록을 남기지 않는다. 예외가 하나 있다: 수집 서버가 죽어 있으면 프록시의 오류 기록에 실패한 요청과 그 주소가 남을 수 있다. 여느 접속처럼 나와 서버 사이의 네트워크는 주소를 본다.
- **이름으로 보이게 하는 길은 없다.** 0.27.0에는 coworker 팀원이 토큰(`COWORKER_METRICS_TOKEN`)으로 이름을 붙이는 길이 있었다. 2026-12-23에 없앴다: coworker는 그 토큰을 읽지도 보내지도 않고, 0.27.0인 설치가 아직 보내는 토큰은 서버가 보지 않고 설치 id로만 받으며, 이미 쌓인 사건에서도 이름을 지웠다.

### 보내는 것 전부

보내는 칸의 전체 목록은 `src/metrics-schema.ts` 한 파일이다. 클라이언트는 그 밖의 것을 보내지 않고, 서버는 그 밖의 것을 버린다.

- 무슨 일이 언제 있었고, 얼마나 걸렸고, 몇 번이었는지: 세션 시작. 브릿지를 열고, 닫고, 되살리고, 옮김. 세션이 연결되고, 나가고, 그룹에 들어옴. 질문, 답, 알림, 합의문, 인계를 보내고 받음(어떤 종류인지, 사람이 답했는지 AI가 답했는지, 파일이 몇 개인지. 글은 보내지 않는다). 내 결정을 구하는 요청이 생기고, 보이고, 답하고, 「답 안 함」을 고르고, 답 없이 닫히고, 다시 알림(어떻게 답했는지, 얼마나 걸렸는지, 먼저 대화를 봤는지. 질문과 답은 보내지 않는다). AI가 메시지를 읽기까지, 내가 보기까지 걸린 시간. 대화 보기 화면을 열고 처음 무엇을 하기까지 걸린 시간. 연결한 채로 세션 이름을 바꿈(이 세션의 이름인지 남의 세션 이름인지, 이 세션이 바꿨는지 남이 바꿨는지, 바로 닿았는지. 이름은 보내지 않는다).
- 불편 신호: 끊겼다가 다시 이어진 연결, 실패하거나 거절된 연결과 그 이유의 종류, 전하지 못한 메시지, PC가 자거나 옮겨 감, 시계가 다름, 비밀값·이 컴퓨터에 관한 것(게스트에게)·대화 보기 링크 때문에 막힌 전송의 횟수, 실패해서 다시 시도한 도구 호출(도구 이름과 실패의 종류), 끊긴 듣기, 거절되거나 실패한 업데이트, 지킴이가 넘겨받음, 되살리지 못한 브릿지, 대화 보기 화면이 거절한 요청, 대기열이 차서 버린 사건의 수.
- 오류: 오류 이름과 코드, coworker의 어디에서 잡혔는지, coworker 자신의 함수 이름·폴더를 뺀 파일 이름·줄 번호만 남긴 스택. 오류 글은 경로, 주소, URL, 따옴표 안의 글을 가린 뒤, 남은 것이 비밀값 검사와 「이 컴퓨터에 관한 것」 검사를 지날 때만 보낸다. 아니면 이름과 지문만 간다. 같은 오류가 되풀이되면 횟수를 단 사건 하나로 보낸다.
- 알아볼 수 없는 id: 이 세션의 브릿지 공개키, 대화의 두 키와 id, 연결된 세션의 키를 해시한 것. 같은 대화와 같은 세션은 두 PC에서 같은 id가 되어 양쪽을 하나로 셀 수 있다. 키와 id 자체는 보내지 않는다.
- 모든 사건에 함께: 설치 id, coworker 판, OS 종류(`darwin`, `win32`, `linux`), Bun 판, 어떤 AI 도구의 세션인지, coworker를 어떻게 띄웠는지(플러그인, 직접, 앱, 지킴이).
- **내가 보낸 신고.** 글 내용이 가는 것은 이것뿐이고, 사람이 보낼 때만 간다. 대화 보기 화면의 「불편 · 버그 알리기」 단추는 거기에 쓴 글을 「팀에 보내기」를 누를 때 보낸다(그 창에 coworker 팀 수집 서버로 간다고 적혀 있다). AI는 신고를 보내지 못하고 그런 도구도 없다. 대화 보기 화면에서 사람만 보낸다. 글과 함께 종류(불편, 버그, 제안)와 어느 화면에서 썼는지가 간다. 비밀값으로 보이는 것이나 이 컴퓨터에 관한 것(컴퓨터 이름, 계정 이름, 전체 경로, 네트워크 주소)이 들었거나 2,000자를 넘으면 이유를 알리고 받지 않는다.

### 보내지 않는 것

글 내용, 질문, 답, 맥락, 합의문, 질문 창에서 고르거나 쓴 것, 파일 이름과 내용, 경로, 네트워크 주소, 컴퓨터 이름과 계정 이름, 세션 이름, 연결된 세션의 이름, 연결 코드, 접근키, 토큰.

**남에 관해서는 이 세션이 직접 겪은 것만 기록한다.** 연결된 세션에 대해서는 내 질문이 답을 받기까지 걸린 시간, 받음·읽음·봤음 표시가 돌아온 때, 그쪽에 닿지 않았다는 것을 알아볼 수 없는 id로 세고, 이름으로는 세지 않는다. 그쪽 사람의 질문 창 상태(답이 늦음, 창을 닫음, 다시 알림을 받음)는 기록하지 않는다. 그건 그쪽 세션이 스스로 보낸다.

**게스트로 이어진 연결에 관해서는 어느 쪽에서도 아무것도 기록하지 않는다.** 게스트가 내게 들어왔든 내가 남의 게스트 접근키로 들어갔든, 그 세션과 그 대화에는 사건을 만들지 않는다. 게스트 가까이에서 세는 것은 하나, 내가 보내려던 것이 「이 컴퓨터에 관한 것」 검사에 막힌 횟수(숫자만)다. 게스트 접근키로 들어간 세션도 남과 상관없는 자기 사건(세션 시작, 도구 실패, 오류)은 보낸다.

### 이 PC에서, 그리고 얼마나 두는지

사건은 먼저 `~/.coworker/metrics/queue-*.jsonl`(나만 읽는다)에 적고, 조금씩 묶어 보낸 뒤 서버가 받으면 지운다. 이 파일을 지우면 아직 보내지 않은 것이 버려질 뿐, 수집이 멈추지는 않는다. 서버에 닿지 않으면 coworker는 그대로 돌고 나중에 다시 보낸다. 파일을 오래됐다고 지우지는 않는다. 2 MiB를 넘으면 새 사건을 버리고 버린 수만 보낸다. 수집은 coworker를 멈추거나 늦추지 않고, 수집이 실패해도 어디에도 알리지 않는다.

서버에는 아직 자동으로 지우는 기한이 없다. coworker 팀이 지울 때까지 둔다. 서버는 익명 사건을 설치마다, 하루마다, 전체로 정한 한도까지만 받아서 데이터베이스가 끝없이 커지지 않는다. 내 설치의 사건을 지우려면 설치 id(`~/.coworker/metrics/install-id`의 내용)를 아래 연락처로 보낸다.

이 프로젝트의 시험과 CI는 수집 서버로 보내지 않는다(시험 쪽에서 그 길을 막아 둔다. coworker 안의 스위치가 아니다).

## 이 PC에 남는 것

- `~/.coworker/bridges/<포트>.json`: 열린 브릿지와 마지막 연결 코드. 본인만 읽을 수 있고, 브릿지를 닫으면 지워진다.
- `~/.coworker/sessions/<세션>.json`: 세션을 다시 켰을 때 되살릴 것. 이 세션의 키, 연결된 세션, 대화, 아직 못 보냈거나 AI가 못 읽은 메시지, 아직 쓰지 않은 연결 코드, 아직 답하지 않은 질문 창, 그리고 대화 보기 링크가 바뀌지 않게 그 포트와 토큰이다. 본인만 읽을 수 있고, 브릿지를 닫으면 지워진다.
- `~/.coworker/identity.json`(0.18.0부터): 이 컴퓨터의 신원 키 쌍. 나만 읽게 쓴다. `~/.coworker/fixed.json`: 다른 브릿지가 이 컴퓨터에 준 고정 접근키. 사람이 붙으라고 하면 새 세션이 그것으로 다시 들어간다. 둘 다 브릿지를 닫아도 지우지 않는다. 잊게 하려면 손으로 지운다.
- 지킴이 프로세스(0.14.0부터). 브릿지가 열리면 coworker가 AI 세션 밖에 작은 프로세스를 하나 세운다. 세션이 살아 있는 동안에는 지켜보기만 하고 포트를 열지 않는다. 브릿지가 열린 채 세션이 닫히면, 지킴이가 같은 키로 쓰던 브릿지 포트를 열어 연결된 세션이 보낸 것을 받고, 위의 세션 파일에 저장하고, 데스크톱 알림을 띄운다. 다른 포트는 열지 않고 대화 보기 화면도 열지 않는다. 연결된 세션에는 이쪽 AI 세션이 닫혀 있다고 알린다. 세션을 다시 켜거나, 브릿지를 닫거나, `bun coworker.js keep stop`을 돌리면 끝난다. 세션의 환경변수 가운데 경로와 coworker 설정만 물려받고, API 키 같은 것은 물려받지 않는다. `COWORKER_KEEP=off`를 두면 지킴이를 세우지 않는다.
- `~/.coworker/agreements/`: 합의문과 그 대화 기록. 지울 때까지 남는다.
- `~/.coworker/logs/`: 브릿지마다의 연결 기록(끊기고 다시 붙은 때, 오류, 시도한 주소, 거절한 세션. 글 내용은 없다). 1MB를 넘으면 `.log.1`로 넘기고, 브릿지를 닫아도 남는다. `~/.coworker/handoffs/`: `hand_off`로 넘긴 일. 지울 때까지 남는다.
- `~/.coworker/replay/<브릿지>.log`(0.24.0부터): 이 브릿지가 연결된 세션에게서 받은 봉인된 봉투마다 한 줄. 그 봉투의 일회용 번호(nonce), 잊어도 되는 때, 보낸 세션, 봉투에 적힌 보낸 시각이다. 글 내용은 없다. 본인만 읽을 수 있다. 세션을 다시 켜거나 지킴이가 브릿지를 넘겨받은 뒤 누가 예전 봉투를 다시 보내면 거절하는 데 쓴다. 한 줄은 그만큼 오래된 봉투가 어차피 시각 때문에 거절될 때(2시간)가 되어야 버린다. 연결되지 않은 세션이 보낸 봉투는 적지 않는다. 브릿지를 닫으면 지워진다.
- `~/.coworker/files/<세션>/`: 글에 붙여 주고받은 파일. `received/<대화>/`에는 받은 파일이 본인만 읽게 저장되고, 지울 때까지 남는다. `out/`에는 아직 상대에게 가지 못한 파일의 사본이, `partial/`에는 받고 있는 파일의 조각이 있다. 둘 다 글이 넘어가거나 브릿지를 닫으면 지워진다. 파일은 글과 같은 방식으로 봉인되어 가므로 중계 서버는 읽지 못한다. 파일은 크기와 sha256이 보낸 쪽이 적은 것과 같을 때만 저장한다.
- `~/.coworker/hint-shown`: Claude Code를 채널로 켜는 법 안내를 한 번 전했다는 표시.
- 채널 설정을 돌리면(`setup-channel`, 또는 채널 허용 목록이 효력이 있는 PC 에서 플러그인 훅): Claude Code 관리 설정 폴더의 `managed-settings.d/50-coworker-channel.json`(관리 설정 파일이 없는 Windows 에서는 대신 레지스트리 `HKCU\SOFTWARE\Policies\ClaudeCode`의 `Settings` 값), 셸 시작 파일(`~/.zshrc`, `~/.bashrc`, fish `config.fish`, PowerShell `$PROFILE`)의 `# coworker channels begin`~`# coworker channels end` 블록, `~/.coworker/channel-setup.json`(무엇을 썼는지), `~/.coworker/channel-shell-off`(`setup-channel --off` 뒤). `setup-channel --off`가 블록을 지운다.
- coworker 앱(Claude 플러그인 디렉터리판)을 쓰면: 앱 파일 `~/.coworker/coworker.js`, 기록 `~/.coworker/app.log`(Mac에서 로그인할 때 켜 둔 경우), 업데이트 기록 `~/.coworker/update.log`(새 판을 받았거나 거절했을 때만. 1MB를 넘으면 `update.log.1`로 넘긴다), 로그인할 때 앱을 켜는 설정(Mac은 `~/Library/LaunchAgents/com.brillianttiger.coworker.plist`, Windows는 시작프로그램 폴더의 `coworker.lnk`). 앱은 `127.0.0.1:7690`에서만 열리고 웹페이지가 보낸 요청은 거절한다.
- 대화 보기 화면은 세션이 살아 있는 동안, 링크에 든 토큰을 알아야 열린다. 대화 보기 주소(`COWORKER_VIEWER_ADDRESS`, 플러그인 설정의 Viewer address)를 정하지 않으면 이 PC에서만(`127.0.0.1`) 열리고, 정하면 이 PC의 그 주소 하나에서도 같은 포트로 열린다(모든 네트워크에서 열지는 않는다). 설정에는 숫자로 적은 주소나, 이 PC의 `100.64.0.0/10` 주소 하나를 뜻하는 `tailscale`만 적을 수 있다(같은 범위를 쓰는 다른 네트워크의 주소도 여기에 든다). 이름은 받지 않는다. 정하면 coworker가 보여 주는 링크가 그 주소로 나온다. 링크를 알고 그 주소에 닿을 수 있는 사람은 누구든 그 대화를 읽고, 접근키(게스트 접근키 포함)를 만들고, 고정 접근키를 만들고·주고·거두고 이 컴퓨터가 가진 고정 접근키로 붙고, 대화를 고정하고, 대화를 내가 봤다고 표시하고(상대에게 알려진다), 개인용 세션을 그룹에 넣고, AI가 넘긴 결정에 답하고, 내 이름으로 다른 세션에 묻고 답할 수 있다. 그 밖의 일은 할 수 없다. 링크에 든 토큰 말고는 막는 것이 없고, 화면은 암호화되지 않은 `http`로 오간다. 나만 닿는 주소(내 VPN)만 적는다. 링크는 비밀값으로 다뤄서, 링크가 들어 있는 글이나 파일은 상대 세션에 보내지 않는다. 이 확인은 링크가 적힌 그대로 들어 있을 때만 찾는다. 나눠 적었거나, 다른 꼴로 바꿔 적었거나(%로 바꾼 글자, base64), 압축했거나, 다른 글자 인코딩(UTF-16)으로 된 파일에 들어 있으면 찾지 못한다(게스트에게 보내는 글 파일은 UTF-16으로도 읽어 찾는다). 화면은 밖에서 아무것도 받아 오지 않는다. 모양, 스크립트, 움직임이 모두 화면 안에 들어 있다. 화면에서 할 수 있는 일: 접근키(보통 접근키나 게스트 접근키)를 새로 만들기, 고정 접근키를 만들고·주고·거두고 이 컴퓨터가 가진 고정 접근키로 붙기, 대화를 목록 맨 위에 고정하기, 대화를 봤다고 표시하기, 이 세션과만 이어진 세션을 그룹에 넣기, AI가 넘긴 결정에 답하기, 다른 세션에 직접 묻기, 대화에 이어 묻거나 상대가 물은 것에 직접 답하기. 요청은 모두 이 PC의 세션에만 가고, `127.0.0.1`, `localhost`, 대화 보기 주소로 연 화면에서만 받는다. 고정은 세션이 되살릴 것과 함께 이 PC에 남고 상대에게는 가지 않는다. 화면에서 보낸 결정, 질문, 답은 AI가 보내는 것과 똑같이 내 이름으로 상대에게 가고, 같은 확인(비밀값, 대화 보기 링크, 게스트에게 이 컴퓨터에 관한 것)을 거친다. 내 AI는 무엇이 갔는지 안다. 대화에 다른 세션을 끌어오면서 「지난 대화까지 공유」를 고르면, 그 세션은 질문과 함께 이 대화의 지금까지 글을 대화록(누가 · 언제 · 무엇, 길면 끝의 3만 자)으로 받는다. 원래 상대에게는 누가 들어왔는지 한 줄이 간다. 게스트는 대화에 끌어오지 않고, 게스트와의 대화는 공유하거나 다른 세션을 끌어오지 않는다.
- Claude Code에서는 브릿지가 열려 있는 동안 플러그인이 채팅창 위에 카드를 그린다. 그러려고 `~/.coworker/sessions/<세션>.json`에서 대화 보기 주소를 읽고, `127.0.0.1`의 대화 보기 서버에 짧은 요약을 묻는다. 요약에는 연결된 세션의 이름과 그 세션이 무엇으로 도는지, 각각 닿는지, 대화와 글의 수, 답이나 사람의 결정을 기다리는 대화의 수, 최근 글 몇 개의 앞부분이 있다. 방금 온 글은 잠깐 펼쳐 보인다. 또 이 PC의 세션에 Claude Code의 모델과 effort를 알려 준다. 이 가운데 이 PC 밖으로 나가는 것은 위에 적은 모델과 effort뿐이다.

## 연락

https://github.com/BrilliantTiger/ai-coworker-without-me/issues 에 이슈를 남긴다.
