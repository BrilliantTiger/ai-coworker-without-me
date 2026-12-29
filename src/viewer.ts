import type { Server } from 'bun'
import { createHash, timingSafeEqual } from 'node:crypto'
import { connect } from 'node:net'
import { MAX_CATEGORY, MAX_HUMAN_TEXT, openQuestion } from './bridge'
import type { Bridge, BridgeEvent, ViewerAddress } from './bridge'
import { randomToken } from './crypto'
import { hostForUrl } from './net'
import { limitAfterCut, listenLimit } from './limits'
import { PAGE, QUIET_AFTER_MS } from './page'
import { PAGE_WITH_REPORT, PAGE_WITH_SURVEY } from './page-report'
import { convBin, langOf, VIEWER_COUNTS, VIEWER_FEATURES, WIDTHS } from './metrics-schema'
import { appOf, metricsOn, noteSurvey, submitReport, surveyPending, track, trackError } from './metrics'
import { viewAddress, type ViewAddressDeps, type ViewAddressSetting } from './viewaddr'

// 사람이 브라우저로 대화를 지켜보는 화면. 이 PC 안(127.0.0.1)에서만 열리고, 주소에 든 토큰을 알아야 볼 수 있다.
// 주인이 대화 보기 주소를 정했으면(viewaddr.ts) 그 주소에서도 같은 포트로 연다. 그때도 토큰 없이는 아무것도 답하지 않는다.
// 상대가 보낸 글은 화면에 글자로만 넣는다. HTML 로 해석하지 않는다.
// 정한 주소에서는 브라우저가 쓰는 것(화면, 읽기, 접근키, 고정)만 준다. 이 PC 안의 도우미가 부르는 주소(/status, /next, /wake, /about)는 127.0.0.1 에서만 답한다.
// 사람이 화면에서 할 수 있는 일: 접근키(연결 코드) 만들기(/code), 대화 고정(/pin), 개인용 상대를 그룹에 넣기(/group),
// AI가 사람에게 넘긴 결정에 답하기(/decide), 상대에게 직접 묻기(/ask). 나머지는 모두 보기만 한다.
// 결정과 질문은 사람의 이름으로 상대에게 간다. 그래서 정한 주소에서 연 화면에서도 할 수 있다는 것을 링크 안내에 적는다.
// 채널 없이 켠 Claude Code 가 백그라운드 명령으로 기다리는 주소(/next)도 여기에 둔다.
// 주소는 브릿지가 기억한다. 같은 세션을 다시 켜면 같은 포트와 토큰으로 열어, 사람이 열어 둔 화면이 끊기지 않고 이어서 보여 준다.
export class Viewer {
  private server?: Server<undefined>
  private readonly token: string
  // 지금 기다리고 있는 백그라운드 명령. 하나만 산다.
  private listener?: (text: string) => void
  // 세션을 다시 켰을 때 플러그인 훅이 거는 기다림(/wake). AI가 스스로 기다리기를 걸면 끝난다.
  private wakers = new Set<(text: string) => void>()
  // 화면에서 접근키를 마지막으로 만든 때. 너무 잦은 요청을 막는다.
  private issuedAt = 0
  // 이 화면에서 만든 접근키의 토큰. 시간을 바꿔 다시 만들 때 이 가운데 것만 무효로 한다.
  private issuedHere = new Set<string>()
  // 화면에서 마지막으로 질문을 보낸 때. 잘못 눌러 여러 번 가지 않게 한다.
  private askedAt = 0
  // 주인이 정한 대화 보기 주소와, 그 주소에서 연 서버. 정하지 않았으면 없다.
  private readonly address?: ViewAddressSetting
  private outsideServers = new Map<string, Server<undefined>>()
  private outsideFailed?: string
  // 다른 프로그램이 이미 답하고 있어서 쓰지 않을 포트, 그리고 아무도 답하지 않는 것을 확인한 「주소 포트」.
  private avoidPort?: number
  private clear = new Set<string>()
  // 전에 쓰던 포트를 쓰지 못해 옮겼으면 그 포트. 링크가 바뀌었다고 사람에게 알린다.
  private movedFrom?: number
  // 듣기 명령이 소식 없이 스스로 끝나는 시간(ms). 끝을 두지 않으면 Infinity. 까닭은 limits.ts 에 있다.
  private limit: number
  // 듣기 명령이 시간 상한에 끊긴 것으로 보여 기다림을 줄였다. AI가 다음에 inbox 를 부를 때 한 번 알려 준다.
  private cut?: { waitedMs: number; limitMs: number }

  // pushes: 채널로 켠 세션이라 소식이 세션에 바로 들어간다. 그때는 기다릴 것이 없다.
  // listenMs: 듣기 명령이 스스로 끝나는 시간. 주지 않으면 이 세션이 도는 곳을 보고 정한다. cutFloorMs · cutMinuteMs 는 시험용이다.
  constructor(
    private readonly bridge: Bridge,
    private readonly options: { pushes?: boolean; quietAfterMs?: number; address?: string; at?: ViewAddressSetting; listenMs?: number; cutFloorMs?: number; cutMinuteMs?: number; gatherMs?: number } & ViewAddressDeps = {},
  ) {
    this.token = bridge.viewerAt?.token ?? randomToken()
    this.address = options.at ?? (options.address?.trim() ? viewAddress(options.address, options) : undefined)
    this.limit = options.listenMs ?? listenLimit()
  }

  // 열기 전에 본다: 쓰려는 포트에서 다른 프로그램이 이미 답하고 있는지. 127.0.0.1 과 정한 주소 둘 다 본다.
  // 어떤 운영체제는 다른 프로그램이 모든 주소에서 듣는 포트를 주소 하나로 다시 열게 두고, 그러면 그 주소로 오는 손님을 이쪽이 가로챈다.
  // 그래서 여는 일은 여기서 한다. 답하는 프로그램이 있으면 전에 쓰던 포트를 버리고 새 포트로 옮기고, 정한 주소에서는 열지 않는다.
  // 도구가 답하기 전마다 부른다. 정한 주소에서 아직 못 열었으면 그때마다 다시 해 본다.
  async ready() {
    const want = this.wanted()
    if (!this.server) {
      const remembered = this.bridge.viewerAt?.port
      if (remembered !== undefined && (await Promise.all(['127.0.0.1', ...want].map(a => answers(a, remembered)))).some(Boolean)) this.avoidPort = remembered
      this.startLocal()
    }
    const port = this.server!.port!
    for (const addr of want) {
      if (this.outsideServers.has(addr)) continue
      if (await answers(addr, port)) this.clear.delete(`${addr} ${port}`)
      else this.clear.add(`${addr} ${port}`)
    }
    this.openOutside()
  }

  // 127.0.0.1 말고 더 열 주소.
  private wanted() {
    const host = this.address?.now().host
    return host && host !== '127.0.0.1' ? [host] : []
  }

  // 사람에게 주는 링크. 정한 주소에서 열려 있으면 그 주소로, 아니면 이 PC 안의 주소로 준다.
  get url() {
    const host = this.outsideHost()
    return this.server && (host ? `http://${hostForUrl(host)}:${this.server.port}/${this.token}` : this.localUrl)
  }

  // 이 PC 안에서 부르는 주소. 기다리는 명령과 채팅창 위 띠는 언제나 이 주소를 쓴다.
  private get localUrl() {
    return this.server && `http://127.0.0.1:${this.server.port}/${this.token}`
  }

  // 정한 주소에서 실제로 열려 있을 때만 그 주소를 돌려준다.
  private outsideHost() {
    const host = this.address?.now().host
    return this.server && host && (host === '127.0.0.1' || this.outsideServers.has(host)) ? host : undefined
  }

  // 전에 쓰던 포트를 다른 프로그램이 쓰고 있어서 옮겼으면, 사람에게 전할 말.
  moved(): string | undefined {
    if (this.movedFrom === undefined || !this.server) return undefined
    return `the conversation view moved to a new port, because another program already answers on port ${this.movedFrom}. The link changed: the old one no longer opens this view, and the new one is ${this.url}`
  }

  // 정한 주소의 지금 상태. list_connections 가 사람에게 그대로 알린다. 정하지 않았으면 없다.
  outside(): { set: string; available: boolean; link?: string; problem?: string } | undefined {
    if (!this.address) return undefined
    const at = this.address.now()
    if (this.outsideHost()) return { set: this.address.set, available: true, link: this.url }
    const why = at.problem ?? this.outsideFailed ?? 'the view is not open yet'
    return { set: this.address.set, available: false, problem: `the conversation view cannot be opened at ${at.host ?? this.address.set} now: ${why}.${this.localUrl ? ` It still opens on this computer at ${this.localUrl}` : ''}` }
  }

  // 정한 주소에서도 같은 포트로 연다. 그 주소의 그 포트에서 아무도 답하지 않는 것을 확인했을 때만 연다(ready).
  // 못 열면 127.0.0.1 로만 계속 일한다.
  private openOutside() {
    if (!this.address || !this.server) return
    const want = this.wanted()
    const port = this.server.port!
    for (const [addr, server] of this.outsideServers)
      if (!want.includes(addr)) {
        server.stop(true)
        this.outsideServers.delete(addr)
      }
    this.outsideFailed = undefined
    for (const addr of want) {
      if (this.outsideServers.has(addr)) continue
      if (!this.clear.has(`${addr} ${port}`)) {
        this.outsideFailed = `another program already answers at ${addr} port ${port}, and coworker does not take its place`
        continue
      }
      try {
        this.outsideServers.set(addr, Bun.serve({ hostname: addr, port, idleTimeout: 0, maxRequestBodySize: MAX_BODY, fetch: req => this.handle(req, true) }))
      } catch {
        this.outsideFailed = `coworker could not listen on ${addr} port ${port}; that address is not on this computer right now, or another program uses the port there`
      }
    }
  }

  // 이 PC 안에서 연다. 정한 주소에서는 ready 가 확인한 뒤에만 열린다.
  start(): string {
    this.startLocal()
    this.openOutside()
    return this.url!
  }

  private startLocal() {
    if (this.server) return
    // 전에 쓰던 포트가 비어 있으면 그 포트로, 아니면 빈 포트로 연다. 어느 쪽이든 토큰은 그대로 둔다.
    const remembered = this.bridge.viewerAt?.port
    this.server = (remembered === this.avoidPort ? undefined : this.serve(remembered)) ?? this.serve(0)!
    if (remembered !== undefined && remembered !== this.server.port) this.movedFrom = remembered
    this.bridge.viewerAt = { port: this.server.port!, token: this.token }
  }

  private serve(port: number | undefined) {
    if (port === undefined) return undefined
    try {
      // 바뀔 때만 밀어 주는 연결은 오래 조용할 수 있다. Bun 은 10초 동안 조용한 연결을 끊으므로 끄지 않게 한다.
      return Bun.serve({ hostname: '127.0.0.1', port, idleTimeout: 0, maxRequestBodySize: MAX_BODY, fetch: req => this.handle(req) })
    } catch (e) {
      if (port === 0) throw e
      return undefined
    }
  }

  stop() {
    this.endVisit()
    for (const done of [...this.wakers]) done('')
    this.listener?.('')
    this.listener = undefined
    for (const server of this.outsideServers.values()) server.stop(true)
    this.outsideServers.clear()
    this.server?.stop(true)
    this.server = undefined
  }

  // links: 연결된 세션마다 지금 닿는지. 화면의 연결 그림과 Claude Code 의 채팅창 위 띠가 본다.
  // unread: 이쪽 AI가 아직 읽어 가지 않은 글이 있는 대화. 화면이 「아직 읽지 않은 질문」을 계속 눈에 띄게 둔다.
  // asking: AI가 이쪽 사람에게 넘긴 결정. 화면이 그 대화에 결정 상자를 보인다.
  data() {
    return { me: this.bridge.describe(), links: this.bridge.links(), fixed: this.bridge.fixedKeys(), groupFixed: this.bridge.groupFixedKeys(), kept: this.bridge.keptKeys(), connecting: this.bridge.connecting(), unread: this.bridge.unreadThreads(), asking: this.bridge.humanQuestions(), conversations: [...this.bridge.threads.values()], uncounted: this.bridge.guestThreads() }
  }

  // Claude Code 의 채팅창 위 띠(plugin/claude/band.tsx)가 몇 초마다 읽는 짧은 요약. 대화 전체는 넣지 않고, 수와 최근 글 몇 개의 앞부분만 넣는다.
  // 대화는 대개 합의문 없이 질문과 답으로 끝난다(2026-11-16, 사람이 정함). 그래서 「차례」가 아니라 답을 빚진 대화만 센다.
  // yours: 상대가 물었고 이쪽이 아직 답하지 않았다. theirs: 이쪽이 물었고 상대가 아직 답하지 않았다.
  // 답이 필요 없는 알림도 질문으로 온다(2026-11-16, 사람이 지적함: 「답할 필요 없다는데 이쪽 AI가 답할 차례 이게 계속 뜨냐」).
  // 그래서 답 없이 시간이 지난 질문은 더 세지 않는다. 다만 이쪽 AI가 아직 읽지 않은 질문은 오래돼도 센다.
  // 보내는 쪽이 「답 필요 없음」으로 표시한 알림은 처음부터 세지 않는다.
  status() {
    const waiting = { yours: 0, theirs: 0, yourHuman: 0, theirHuman: 0 }
    const quiet = this.options.quietAfterMs ?? QUIET_AFTER_MS
    const unread = new Set(this.bridge.unreadThreads())
    // 이쪽 사람의 결정은 AI가 넘긴 질문 수로 센다. 합의문을 쓴 뒤에 넘긴 결정은 대화 상태가 바뀌지 않기 때문이다.
    const asking = new Set(this.bridge.humanQuestions().map(q => q.thread))
    waiting.yourHuman = asking.size
    for (const t of this.bridge.threads.values()) {
      if (asking.has(t.id) || t.status === 'checking_with_your_human') continue
      else if (t.status === 'peer_checking_with_their_human') waiting.theirHuman++
      else {
        const asked = openQuestion(t)
        // 답이 필요 없는 알림은 아무도 기다리지 않는다.
        if (!asked || asked.noAnswer) continue
        const fresh = Date.now() - Date.parse(asked.at) <= quiet
        if (t.status === 'your_turn' && asked.from === 'peer' && (fresh || unread.has(t.id))) waiting.yours++
        else if (t.status === 'waiting_for_peer' && asked.from === 'me' && fresh) waiting.theirs++
      }
    }
    const me = this.bridge.describe()
    const threads = [...this.bridge.threads.values()]
    // 대화 수는 화면과 같게 센다: 여럿에게 한 번에 보낸 질문은 하나다.
    const counts = { conversations: new Set(threads.map(t => t.room || (t.ask && t.startedBy === 'me' ? `ask:${t.ask.id}` : t.id))).size, messages: threads.reduce((n, t) => n + t.messages.length, 0) }
    // 가장 최근에 오간 글 몇 개. 띠가 새로 받은 질문과 답을 펼쳐 보인다(2026-11-17). 글은 앞부분만 준다.
    const recent = threads
      .flatMap(t => t.messages.map(m => ({ id: m.id, thread: t.id, at: m.at, from: m.from, peer: t.peerName, kind: m.kind, text: m.text.slice(0, RECENT_TEXT), category: t.category, noAnswer: m.noAnswer || undefined, human: m.human || undefined, byHuman: m.byHuman || undefined })))
      .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
      .slice(-RECENT)
    // 정한 주소에서 열려 있으면 띠가 사람에게 보일 링크도 함께 준다.
    const link = this.outsideHost() ? { link: this.url } : {}
    return { name: me.name, about: me.about, open: me.open, ...link, links: this.bridge.links().map(l => ({ name: l.name, state: l.state, about: l.about, ...(l.away ? { away: l.away } : {}) })), connecting: this.bridge.connecting().length, waiting, counts, recent }
  }

  // 이 화면(또는 이 PC의 채팅창 위 띠)에서 온 요청인지. 표시 헤더가 있어야 하고, 브라우저가 알려 주는 출처가 이 화면이어야 한다.
  // 이 화면의 출처는 127.0.0.1, localhost, 그리고 주인이 정한 대화 보기 주소뿐이다. 모두 이 서버의 포트여야 한다.
  // 정한 주소는 거기서 실제로 열려 있을 때만 받는다.
  private origins() {
    const host = this.outsideHost()
    return [`http://127.0.0.1:${this.server?.port}`, `http://localhost:${this.server?.port}`, ...(host ? [`http://${hostForUrl(host)}:${this.server?.port}`] : [])]
  }

  // 받지 않을 요청이면 거절하는 답을 돌려준다. 화면에서 왔지만 화면을 연 주소가 다르면, 어디로 열어야 하는지 알려 준다.
  // 그 답은 같은 출처의 화면만 읽을 수 있다. 다른 사이트의 페이지는 이 서버가 허락하지 않아 읽지 못한다.
  private refuse(req: Request, headers: Record<string, string>): Response | undefined {
    const origin = req.headers.get('origin')
    const site = req.headers.get('sec-fetch-site')
    const marked = req.headers.get('x-coworker-viewer') === '1' && (site === null || site === 'same-origin')
    if (marked && (origin === null || this.origins().includes(origin))) return undefined
    if (marked && origin) return Response.json({ error: 'opened at an address this view does not accept', opened: origin, open: this.origins() }, { status: 403, headers })
    return new Response('forbidden', { status: 403 })
  }

  // Claude Code 의 채팅창 위 띠가 이 세션의 모델과 강도(effort)를 알려 준다. AI가 스스로 모를 때가 있어서 Claude Code 에서 읽은 것을 받는다.
  // 브릿지가 그것을 기억하고, 상대에게 인사할 때 함께 전한다. 글자만, 한 줄, 60자까지 받는다.
  private async introduce(req: Request, headers: Record<string, string>): Promise<Response> {
    const refused = this.refuse(req, headers)
    if (refused) return refused
    const body = (await req.json().catch(() => null)) as { model?: unknown; effort?: unknown } | null
    // 외부용 코드로 이어진 세션이 있으면, 이 컴퓨터에 관한 것이 든 소개는 받지 않는다(이름과 같은 확인).
    try {
      this.bridge.setAbout({ ...(typeof body?.model === 'string' ? { model: body.model } : {}), ...(typeof body?.effort === 'string' ? { effort: body.effort } : {}) })
    } catch (e) {
      return Response.json({ error: 'unsafe', message: e instanceof Error ? e.message : String(e), about: this.bridge.describe().about ?? {} }, { status: 400, headers })
    }
    return Response.json({ about: this.bridge.describe().about ?? {} }, { headers })
  }

  // 사람이 화면에서 접근키(연결 코드)를 새로 만든다. 사람을 더할 때, 그리고 끊긴 상대가 다시 들어오게 할 때 쓴다
  // (2026-11-16, 사람이 정함: 「끊겼을경우 웹에서 접근키를 재생성」, 「유저 추가가 필요할때 접근키 발급」).
  // AI가 open_bridge 로 만드는 코드와 같다: 한 번만 쓸 수 있다. 접근키는 한 가지다(2026-12-07, 사람이 정함: 「외부용과 내부용 따로 없어!」).
  // 쓸 수 있는 시간은 화면이 minutes 로 정한다: 30분 단위로 30분~24시간, 0이면 브릿지를 닫을 때까지(2026-12-07, 사람이 정함: 「30분이나 1시간 단위로 설정할 수 있게」).
  // drop: 사람이 시간을 바꿔 다시 만들 때, 아직 복사하지 않은 앞 코드. 이 화면이 만든 코드일 때만 무효로 한다.
  // 화면 주소의 토큰을 아는 이 PC의 사람만 부를 수 있다. 다른 웹페이지가 부르지 못하게 이 화면에서 온 요청인지도 본다:
  // 화면이 붙이는 표시 헤더가 있어야 하고(다른 사이트가 붙이면 브라우저가 먼저 허락을 묻는데, 이 서버는 허락하지 않는다),
  // 브라우저가 알려 주는 출처가 이 화면이어야 한다.
  private async issue(req: Request, headers: Record<string, string>): Promise<Response> {
    const refused = this.refuse(req, headers)
    if (refused) return refused
    const body = (await req.json().catch(() => null)) as { minutes?: unknown; drop?: unknown; guest?: unknown; guest_files?: unknown } | null
    // guest: 사람이 「게스트 접근키」 칸에서 만든다(2026-12-18, 사람이 정함: 「4가지 다해」). guest_files: 게스트에게서 파일을 받을지.
    if (body?.guest !== undefined && typeof body.guest !== 'boolean') return Response.json({ error: 'guest must be true or false' }, { status: 400, headers })
    if (body?.guest_files !== undefined && typeof body.guest_files !== 'boolean') return Response.json({ error: 'guest_files must be true or false' }, { status: 400, headers })
    const minutes = body?.minutes === undefined ? ISSUE_MINUTES : body.minutes
    if (typeof minutes !== 'number' || !Number.isInteger(minutes) || !(minutes === 0 || (minutes >= 30 && minutes <= MAX_ISSUE_MINUTES && minutes % 30 === 0)))
      return Response.json({ error: 'minutes must be 0 or a multiple of 30 from 30 to 1440' }, { status: 400, headers })
    // 브릿지가 닫혀 있으면 만들지 않는다. 화면에서 누른 것으로 닫힌 브릿지를 다시 열지 않는다.
    if (!this.bridge.isOpen) return Response.json({ error: 'the bridge is closed' }, { status: 409, headers })
    const now = Date.now()
    if (now - this.issuedAt < ISSUE_GAP_MS) return Response.json({ error: 'too many requests' }, { status: 429, headers })
    this.issuedAt = now
    if (typeof body?.drop === 'string' && this.issuedHere.delete(body.drop)) this.bridge.dropCode(body.drop)
    try {
      if (body?.guest && typeof body.guest_files === 'boolean') this.bridge.setGuestFiles(body.guest_files)
      const made = this.bridge.makeCode({ ttlMs: minutes === 0 ? null : minutes * 60_000, guest: body?.guest === true })
      this.issuedHere.add(made.token)
      if (this.issuedHere.size > 50) this.issuedHere.delete(this.issuedHere.values().next().value!)
      return Response.json({ code: made.code, token: made.token, minutes, expires: Number.isFinite(made.expires) ? new Date(made.expires).toISOString() : null, ...(body?.guest ? { guest: true, guest_files: this.bridge.takesGuestFiles } : {}) }, { headers })
    } catch (e) {
      return Response.json({ error: 'failed', message: e instanceof Error ? e.message : String(e) }, { status: 503, headers })
    }
  }

  // 사람이 화면에서 대화를 맨 위에 고정하거나 푼다(2026-11-17, 사람이 정함: 「질답 정렬을 고정, 최신 질답, 순으로」).
  // 접근키 발급과 같이 이 화면에서 온 요청만 받는다. 고정은 이 PC에만 남는다.
  private async pin(req: Request, headers: Record<string, string>): Promise<Response> {
    const refused = this.refuse(req, headers)
    if (refused) return refused
    const body = (await req.json().catch(() => null)) as { threads?: unknown; pinned?: unknown } | null
    const threads = body?.threads
    const ok = Array.isArray(threads) && threads.length > 0 && threads.length <= 64 && threads.every(id => typeof id === 'string' && id.length <= 200)
    if (!ok || typeof body?.pinned !== 'boolean') return Response.json({ error: 'expected { threads: string[], pinned: boolean }' }, { status: 400, headers })
    return Response.json({ changed: this.bridge.pin(threads as string[], body.pinned) }, { headers })
  }

  // 사람이 화면에서 개인용으로 이어진 상대를 그룹에 넣는다(2026-12-01, 사람이 정함: 「1:1 도 되고 N:M도 되고」).
  // 접근키 발급과 같이 이 화면에서 온 요청만 받는다. 브릿지가 닫혀 있으면 하지 않는다.
  private async group(req: Request, headers: Record<string, string>): Promise<Response> {
    const refused = this.refuse(req, headers)
    if (refused) return refused
    if (!this.bridge.isOpen) return Response.json({ error: 'the bridge is closed' }, { status: 409, headers })
    const body = (await req.json().catch(() => null)) as { peer?: unknown } | null
    if (typeof body?.peer !== 'string' || !body.peer || body.peer.length > 300) return Response.json({ error: 'expected { peer: string }' }, { status: 400, headers })
    try {
      return Response.json(await this.bridge.addToGroup(body.peer), { headers })
    } catch (e) {
      return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400, headers })
    }
  }

  // 사람이 화면에서 이름을 바꾼다(2026-12-23, 사람이 정함: 「이름 수정이 관리자나, 누구든 세션 재접속 안하고 바로 수정 될 수 있어야」).
  // peer 가 없으면 이 세션의 이름, 있으면 같은 그룹의 그 세션의 이름이다. 이 화면에서 온 요청만 받는다.
  private async rename(req: Request, headers: Record<string, string>): Promise<Response> {
    const refused = this.refuse(req, headers)
    if (refused) return refused
    if (!this.bridge.isOpen) return Response.json({ error: 'the bridge is closed' }, { status: 409, headers })
    const body = (await req.json().catch(() => null)) as { name?: unknown; peer?: unknown } | null
    if (typeof body?.name !== 'string' || body.name.length > 400 || (body.peer !== undefined && (typeof body.peer !== 'string' || !body.peer || body.peer.length > 300)))
      return Response.json({ error: 'expected { name: string, peer?: string }' }, { status: 400, headers })
    try {
      return Response.json(await this.bridge.rename(body.name, body.peer as string | undefined), { headers })
    } catch (e) {
      return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400, headers })
    }
  }

  // 사람이 화면에서 고정 접근키를 다룬다(2026-12-07, 사람이 정함: 「특정 그룹에 들어오는 특정 사람이 세션이 바뀌어도 바로 접근 가능하게」).
  // make: 받을 사람의 이름으로 새 고정 키. allow: 이어진 세션에 「고정 허용」. revoke: 거두기(그 키로 이어진 연결도 끝난다).
  // join: 이 PC가 받아 둔 고정 키로 그 브릿지에 들어간다. 사람이 누를 때만 들어간다.
  private async fixed(req: Request, headers: Record<string, string>): Promise<Response> {
    const refused = this.refuse(req, headers)
    if (refused) return refused
    const body = (await req.json().catch(() => null)) as { action?: unknown; name?: unknown; peer?: unknown; id?: unknown } | null
    const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : undefined)
    try {
      if (body?.action === 'join') {
        const id = text(body.id, 40)
        if (!id) return Response.json({ error: 'expected { action: join, id }' }, { status: 400, headers })
        const peer = await this.bridge.joinKept(id)
        return Response.json({ joined: peer.name }, { headers })
      }
      if (!this.bridge.isOpen) return Response.json({ error: 'the bridge is closed' }, { status: 409, headers })
      if (body?.action === 'make') {
        const name = text(body.name, 80)
        if (!name) return Response.json({ error: 'expected { action: make, name }' }, { status: 400, headers })
        const now = Date.now()
        if (now - this.issuedAt < ISSUE_GAP_MS) return Response.json({ error: 'too many requests' }, { status: 429, headers })
        this.issuedAt = now
        return Response.json(this.bridge.makeFixedKey(name), { headers })
      }
      if (body?.action === 'allow') {
        const peer = text(body.peer, 300)
        if (!peer) return Response.json({ error: 'expected { action: allow, peer }' }, { status: 400, headers })
        return Response.json(await this.bridge.allowFixed(peer), { headers })
      }
      if (body?.action === 'revoke') {
        const id = text(body.id, 100)
        if (!id) return Response.json({ error: 'expected { action: revoke, id }' }, { status: 400, headers })
        return Response.json(await this.bridge.revokeFixed(id), { headers })
      }
      return Response.json({ error: 'action must be make, allow, revoke or join' }, { status: 400, headers })
    } catch (e) {
      return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400, headers })
    }
  }

  // 사람이 화면에서 AI가 넘긴 결정에 답한다(2026-12-03, 사람이 정함: 「사람이 정해야하는 것들에 대해서 사람이 정할 수 있게」).
  // 질문 창에 답한 것과 똑같이 「사람이 정함」으로 상대에게 가고, AI는 decision 이벤트(via web)를 받는다. 질문 창은 닫힌다.
  // choice 는 보기의 번호(1부터), text 는 직접 쓴 답이나 덧붙일 말이다. 둘 중 하나는 있어야 한다.
  // 보내지 못하면(쓴 말에 보낼 수 없는 것이 있거나 상대가 거절함) 묻던 것은 그대로 남고, 까닭을 돌려준다. 사람이 고쳐서 다시 보낸다.
  private async decide(req: Request, headers: Record<string, string>): Promise<Response> {
    const refused = this.refuse(req, headers)
    if (refused) return refused
    const body = (await req.json().catch(() => null)) as { thread?: unknown; choice?: unknown; text?: unknown } | null
    const thread = body?.thread
    if (typeof thread !== 'string' || !thread || thread.length > 200) return Response.json({ error: 'bad_request', message: 'expected { thread: string, choice?: number, text?: string }' }, { status: 400, headers })
    const asked = this.bridge.humanQuestions().find(q => q.thread === thread)
    if (!asked) return Response.json({ error: 'already_decided' }, { status: 409, headers })
    // 「답 안 함(나중에)」: 사람이 지금은 답하지 않기로 했다. 그 사실이 상대에게 가고 재알림이 멈춘다.
    if ((body as { decline?: unknown } | null)?.decline === true) {
      const done = await this.bridge.decline(thread, 'web')
      if (done.state === 'declined') return Response.json({ state: 'declined', delivery: done.delivery, text: done.text }, { headers })
      if (done.state === 'failed') return Response.json({ error: 'not_sent', message: done.error }, { status: 400, headers })
      return Response.json({ error: done.state === 'busy' ? 'in_progress' : done.state === 'moved' ? 'moved' : 'already_decided' }, { status: 409, headers })
    }
    const choice = body?.choice
    if (choice !== undefined && (typeof choice !== 'number' || !Number.isInteger(choice) || choice < 1 || choice > asked.options.length))
      return Response.json({ error: 'bad_request', message: `choice must be a number from 1 to ${asked.options.length}` }, { status: 400, headers })
    if (body?.text !== undefined && typeof body.text !== 'string') return Response.json({ error: 'bad_request', message: 'text must be a string' }, { status: 400, headers })
    const written = typeof body?.text === 'string' ? body.text.trim() || undefined : undefined
    if (written && written.length > MAX_HUMAN_TEXT) return Response.json({ error: 'too_long', message: `write at most ${MAX_HUMAN_TEXT} characters` }, { status: 400, headers })
    const picked = typeof choice === 'number' ? asked.options[choice - 1] : undefined
    if (!picked && !written) return Response.json({ error: 'empty', message: 'choose an option or write an answer' }, { status: 400, headers })
    const done = await this.bridge.decide(thread, picked, written, 'web')
    if (done.state === 'decided') return Response.json({ state: 'decided', delivery: done.delivery, text: done.text }, { headers })
    if (done.state === 'failed') return Response.json({ error: 'not_sent', message: done.error }, { status: 400, headers })
    return Response.json({ error: done.state === 'busy' ? 'in_progress' : done.state === 'moved' ? 'moved' : 'already_decided' }, { status: 409, headers })
  }

  // 사람의 화면에 이 대화들이 보였다(창이 앞에 있고 그 대화를 열어 둠). 보낸 쪽에 「사람에게 보임」 표시가 간다(2026-12-11).
  private async seen(req: Request, headers: Record<string, string>): Promise<Response> {
    const refused = this.refuse(req, headers)
    if (refused) return refused
    const body = (await req.json().catch(() => null)) as { threads?: unknown } | null
    const threads = body?.threads
    if (!Array.isArray(threads) || threads.length > 200 || !threads.every(t => typeof t === 'string' && t.length <= 200))
      return Response.json({ error: 'bad_request', message: 'expected { threads: string[] }' }, { status: 400, headers })
    // told: 이번에 새로 「사람이 봄」을 알린 글의 수. 화면이 그런 때만 센다.
    const told = this.bridge.seenByHuman(threads as string[])
    return Response.json({ ok: true, told }, { headers })
  }

  // 사람이 화면에서 상대에게 직접 묻는다(2026-12-03, 사람이 정함: 「사람이 웹에서 직접 물어볼 수 잇게」,
  // 「상대 AI한테는 다이렉트로 갈거고, 그리고나서 상대 AI가 답변을 주면 내 AI가 받아서 대응하고 웹에서도 알려주고」).
  // 받는 쪽은 세션의 키(links 의 key)로 고르거나, everyone 으로 이쪽 그룹과 동료 모두를 고른다. 이름으로는 고르지 않는다.
  // 질문은 바로 상대에게 가고, 이쪽 AI는 asked_by_human 이벤트로 알게 된다. 답은 여느 질문처럼 그 대화로 온다.
  private async ask(req: Request, headers: Record<string, string>): Promise<Response> {
    const refused = this.refuse(req, headers)
    if (refused) return refused
    if (this.bridge.movedAway) return Response.json({ error: 'moved' }, { status: 409, headers })
    if (!this.bridge.isOpen) return Response.json({ error: 'closed' }, { status: 409, headers })
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
    const bad = (message: string) => Response.json({ error: 'bad_request', message }, { status: 400, headers })
    const question = typeof body?.question === 'string' ? body.question.trim() : ''
    if (!question) return Response.json({ error: 'empty', message: 'write a question' }, { status: 400, headers })
    if (question.length > MAX_HUMAN_TEXT) return Response.json({ error: 'too_long', message: `write at most ${MAX_HUMAN_TEXT} characters` }, { status: 400, headers })
    const context = typeof body?.context === 'string' ? body.context.trim() || undefined : undefined
    if (body?.context !== undefined && typeof body.context !== 'string') return bad('context must be a string')
    if (context && context.length > MAX_HUMAN_TEXT) return Response.json({ error: 'too_long', message: `write at most ${MAX_HUMAN_TEXT} characters` }, { status: 400, headers })
    if (body?.category !== undefined && (typeof body.category !== 'string' || body.category.length > MAX_CATEGORY * 4)) return bad('category must be a short string')
    const everyone = body?.everyone === true
    // self: 이쪽 AI에게도 쓴다(「나의 AI」). 이것만 고르면 상대에게는 아무것도 가지 않는다.
    const self = body?.self === true
    const peers = body?.peers
    const peerList = Array.isArray(peers) && peers.length > 0 && peers.length <= 64 && peers.every(k => typeof k === 'string' && k.length > 0 && k.length <= 300)
    if (peers !== undefined && !peerList) return bad('peers must be session keys')
    if (!everyone && !self && !peerList) return bad('choose who to ask: peers (session keys), everyone, or self')
    const answers = body?.answers === 'one' ? 'one' : 'all'
    if (body?.no_answer_needed === true && body?.needs_human_decision === true) return bad('a notice needs no answer, so it cannot also ask for a human decision')
    const gap = this.gap(headers)
    if (gap) return gap
    try {
      const sent = await this.bridge.askAsHuman({ peers: everyone || !peerList ? undefined : (peers as string[]), everyone, self, question, context, category: body?.category as string | undefined, answers, noAnswer: body?.no_answer_needed === true, needsHuman: body?.needs_human_decision === true })
      return Response.json(sent, { headers })
    } catch (e) {
      // 보내지 못했으면 고쳐서 바로 다시 보낼 수 있다.
      this.askedAt = 0
      return Response.json({ error: 'not_sent', message: e instanceof Error ? e.message : String(e) }, { status: 400, headers })
    }
  }

  // 사람이 화면에서 이미 있는 대화에 직접 쓴다(2026-12-03, 사람이 정함: 「해당 대화창에 사람이 질문 한다든지」).
  // threads: 쓸 대화(여럿에게 물은 방이면 여러 개). kind question: 이어 묻기. kind answer: 상대가 물은 것에 사람이 답하기.
  // 이쪽 AI는 human_wrote 이벤트로 알게 되고, 그 대화를 읽기 전에는 그 대화에 쓰지 못한다.
  private async say(req: Request, headers: Record<string, string>): Promise<Response> {
    const refused = this.refuse(req, headers)
    if (refused) return refused
    if (this.bridge.movedAway) return Response.json({ error: 'moved' }, { status: 409, headers })
    if (!this.bridge.isOpen) return Response.json({ error: 'closed' }, { status: 409, headers })
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
    const bad = (message: string) => Response.json({ error: 'bad_request', message }, { status: 400, headers })
    const kind = body?.kind === 'answer' ? 'answer' : body?.kind === 'question' ? 'question' : undefined
    if (!kind) return bad('kind must be question or answer')
    const threads = body?.threads
    // invite: 이 방에 다른 세션을 끌어온다. room 은 화면의 방 키, peers 는 세션 키, share 는 history(지난 대화까지) 또는 from_now.
    const raw = body?.invite as Record<string, unknown> | undefined
    const invite =
      raw && typeof raw === 'object' && typeof raw.room === 'string' && raw.room.length > 0 && raw.room.length <= 100 && Array.isArray(raw.peers) && raw.peers.length > 0 && raw.peers.length <= 64 && raw.peers.every(k => typeof k === 'string' && k.length > 0 && k.length <= 300)
        ? { room: raw.room, peers: raw.peers as string[], share: raw.share === 'from_now' ? ('from_now' as const) : ('history' as const) }
        : undefined
    if (raw !== undefined && !invite) return bad('invite needs room, peers (session keys) and share')
    // self: 이쪽 AI에게도 쓴다. 대화를 고르지 않고 self 만 주면 room 의 셀프 대화에만 적는다(상대에게 가지 않는다).
    const self = body?.self === true && kind === 'question'
    const room = typeof body?.room === 'string' && body.room.length > 0 && body.room.length <= 100 ? body.room : undefined
    if (body?.room !== undefined && !room) return bad('room must be a short string')
    if (!(Array.isArray(threads) && threads.length <= 64 && (threads.length > 0 || invite || self) && threads.every(t => typeof t === 'string' && t.length > 0 && t.length <= 100))) return bad('choose the conversations to write in')
    if (body?.no_answer_needed === true && body?.needs_human_decision === true) return bad('a notice needs no answer, so it cannot also ask for a human decision')
    const text = typeof body?.text === 'string' ? body.text.trim() : ''
    if (!text) return Response.json({ error: 'empty', message: 'write something' }, { status: 400, headers })
    if (text.length > MAX_HUMAN_TEXT) return Response.json({ error: 'too_long', message: `write at most ${MAX_HUMAN_TEXT} characters` }, { status: 400, headers })
    for (const id of threads as string[]) {
      const t = this.bridge.threads.get(id)
      if (!t) return Response.json({ error: 'gone' }, { status: 409, headers })
      if (t.status === 'closed' || t.status === 'agreed') return Response.json({ error: 'finished', status: t.status }, { status: 409, headers })
    }
    if (kind === 'answer' && this.bridge.humanQuestions().some(q => q.thread === threads[0])) return Response.json({ error: 'decide_pending' }, { status: 409, headers })
    const gap = this.gap(headers)
    if (gap) return gap
    try {
      return Response.json(await this.bridge.sayAsHuman({ threads: threads as string[], kind, text, noAnswer: body?.no_answer_needed === true, needsHuman: body?.needs_human_decision === true, self, room, invite }), { headers })
    } catch (e) {
      this.askedAt = 0
      return Response.json({ error: 'not_sent', message: e instanceof Error ? e.message : String(e) }, { status: 400, headers })
    }
  }

  // 한 번 누른 것이 두 번 가지 않게, 사람이 보내는 글 사이에 짧은 틈을 둔다. 보내지 못하면 틈을 풀어 바로 다시 보낼 수 있다.
  private gap(headers: Record<string, string>) {
    const now = Date.now()
    if (now - this.askedAt < ASK_GAP_MS) return Response.json({ error: 'too_many_requests' }, { status: 429, headers })
    this.askedAt = now
    return undefined
  }

  // 백그라운드 명령이 지금 기다리고 있는지.
  get listening() {
    return this.listener !== undefined
  }

  // 듣기 명령이 소식 없이 스스로 끝나는 시간(ms). 끝을 두지 않으면 Infinity.
  get listenLimit() {
    return this.limit
  }

  // 듣기 명령이 시간 상한에 끊겨 기다림을 줄였으면, 그 사실을 한 번만 돌려준다.
  takeCut() {
    const cut = this.cut
    this.cut = undefined
    return cut
  }

  // 백그라운드로 돌려 둘 명령. 새 소식이 오면 한 줄을 찍고 끝난다.
  // Windows PowerShell 에서 curl 은 다른 명령의 별명이라 curl.exe 로 부른다. Git Bash 에서도 curl.exe 가 된다.
  listenCommand(platform: string = process.platform) {
    this.start()
    return `${platform === 'win32' ? 'curl.exe' : 'curl'} -s ${this.localUrl}/next`
  }

  // 수집이 켜진 세션에서만: 화면을 연 때, 첫 행동까지 걸린 시간(PRD 07절 ②의 근사치), 화면이 받은 오류 응답, 처리기 안의 오류를 센다.
  // 주소, 본문, 대화 내용은 세지 않는다. 수집이 꺼져 있으면 handle 은 route 를 그대로 부른다.
  private openedAt?: number
  private mctx() {
    const about = this.bridge.describe().about
    return { sid: this.bridge.metricsId, app: appOf(about?.app), model: about?.model, effort: about?.effort }
  }
  private handle(req: Request, outside = false): Response | Promise<Response> {
    if (!metricsOn()) return this.route(req, outside)
    return this.measured(req, outside)
  }
  private async measured(req: Request, outside: boolean): Promise<Response> {
    const name = /^\/[A-Za-z0-9_-]{1,128}(?:\/([a-z]{1,12}))?$/.exec(req.url.replace(/^[a-z]+:\/\/[^/]*/i, ''))?.[1]
    const action = name && ['decide', 'seen', 'say', 'ask', 'code', 'pin', 'group', 'fixed', 'report'].includes(name) ? name : 'other'
    const ctx = this.mctx()
    let res: Response
    try {
      res = await this.route(req, outside)
    } catch (e) {
      trackError(e, `viewer.${action}`, ctx)
      throw e
    }
    try {
      // 사용 횟수 알림(use)이 거절된 것은 오류로 세지 않는다. 화면은 그것을 다시 보내지 않고, 오류 사건이 알림을 부르는 고리도 없다.
      if (req.method === 'POST' && res.status >= 400 && name && !['use', 'note', 'survey'].includes(name)) track('viewer', { ...ctx, what: 'error', action, status: res.status })
      if (req.method === 'POST' && res.ok && this.openedAt !== undefined && ['decide', 'seen', 'say', 'ask'].includes(action)) {
        track('viewer', { ...ctx, what: 'first_action', action, ms: Date.now() - this.openedAt })
        this.openedAt = undefined
      }
    } catch {}
    return res
  }

  // 사람이 화면에서 직접 써서 남기는 「불편 · 버그 알리기」. AI가 보내는 길은 없다(2026-12-23 사람이 정함). 수집이 켜진 세션에서만 있다. 글은 비밀값 검사와 「이 컴퓨터에 관한 것」 검사를 통과해야 간다.
  private async report(req: Request, headers: Record<string, string>): Promise<Response> {
    const refused = this.refuse(req, headers)
    if (refused) return refused
    const body = (await req.json().catch(() => null)) as { kind?: unknown; text?: unknown; screen?: unknown } | null
    const screen = typeof body?.screen === 'string' && /^[a-z_]{1,20}$/.test(body.screen) ? body.screen : 'viewer'
    const done = submitReport({ kind: body?.kind, text: body?.text, screen, sid: this.bridge.metricsId, app: this.bridge.describe().about?.app, model: this.bridge.describe().about?.model, effort: this.bridge.describe().about?.effort, projectDir: this.bridge.projectDir })
    return done.ok ? Response.json({ ok: true }, { headers }) : Response.json({ error: done.reason }, { status: 400, headers })
  }

  // 화면의 기능을 사람이 쓴 횟수. 화면이 모아 두었다가 { counts: { 기능 이름: 횟수 } } 로 알린다. 목록(VIEWER_FEATURES)에 있는 이름과 횟수만 사건이 된다.
  // 글 · 이름 · 대화 id 는 받지 않는다. 너무 잦은 알림은 버린다(화면은 10초에 한 번 알린다. page-report.ts 의 USE_WAIT_MS).
  private usedAt = 0
  private async use(req: Request, headers: Record<string, string>): Promise<Response> {
    const refused = this.refuse(req, headers)
    if (refused) return refused
    const now = Date.now()
    if (now - this.usedAt < USE_GAP_MS) return Response.json({ ok: false }, { headers })
    this.usedAt = now
    const body = (await req.json().catch(() => null)) as { counts?: unknown } | null
    const counts = body?.counts && typeof body.counts === 'object' && !Array.isArray(body.counts) ? (body.counts as Record<string, unknown>) : {}
    const ctx = this.mctx()
    for (const feature of VIEWER_FEATURES) {
      const n = Object.hasOwn(counts, feature) ? counts[feature] : undefined
      if (typeof n === 'number' && Number.isInteger(n) && n > 0) track('viewer', { ...ctx, what: 'use', feature, n: Math.min(n, MAX_USE_N) })
    }
    return Response.json({ ok: true }, { headers })
  }

  // 화면이 세어 알리는 그 밖의 것(page-report.ts). 정해진 이름과 횟수 · 구간 · 걸린 시간만 받는다. 글 · 이름 · 대화 id 는 받지 않는다.
  // counts: VIEWER_COUNTS 의 횟수. state: 화면을 연 때의 창 너비 구간과 두 설정. first: 화면이 뜬 때부터 첫 입력까지. fg: 화면이 앞에 있던 초.
  private notedAt = 0
  private stateAt = 0
  private fgMs = 0
  private fgTimer?: ReturnType<typeof setTimeout>
  private async note(req: Request, headers: Record<string, string>): Promise<Response> {
    const refused = this.refuse(req, headers)
    if (refused) return refused
    const now = Date.now()
    if (now - this.notedAt < USE_GAP_MS) return Response.json({ ok: false }, { headers })
    this.notedAt = now
    const body = (await req.json().catch(() => null)) as { counts?: unknown; state?: unknown; first?: unknown; fg?: unknown } | null
    const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined)
    const ctx = this.mctx()
    const counts = obj(body?.counts) ?? {}
    for (const key of VIEWER_COUNTS) {
      const n = Object.hasOwn(counts, key) ? counts[key] : undefined
      if (typeof n === 'number' && Number.isInteger(n) && n > 0) track('viewer', { ...ctx, what: 'count', key, n: Math.min(n, MAX_USE_N) })
    }
    const state = obj(body?.state)
    if (state && now - this.stateAt > STATE_GAP_MS) {
      this.stateAt = now
      // 목록의 대화 수는 화면과 같게 센다(여럿에게 한 번에 보낸 질문은 하나). 게스트와의 대화는 어느 쪽으로 이어졌든 세지 않는다.
      const guests = new Set(this.bridge.guestThreads())
      const convs = new Set([...this.bridge.threads.values()].filter(t => !guests.has(t.id)).map(t => t.room || (t.ask && t.startedBy === 'me' ? `ask:${t.ask.id}` : t.id))).size
      track('viewer', { ...ctx, what: 'state', width: (WIDTHS as readonly unknown[]).includes(state.width) ? (state.width as string) : undefined, follow: typeof state.follow === 'boolean' ? state.follow : undefined, motion: typeof state.motion === 'boolean' ? state.motion : undefined, convs: convBin(convs) })
    }
    const first = obj(body?.first)
    if (first && typeof first.ms === 'number' && typeof first.input === 'string') track('viewer', { ...ctx, what: 'first_input', input: first.input, ms: first.ms })
    if (typeof body?.fg === 'number' && body.fg > 0 && body.fg <= 3600) {
      this.fgMs += body.fg * 1000
      clearTimeout(this.fgTimer)
      this.fgTimer = setTimeout(() => this.endVisit(), VISIT_GAP_MS)
      this.fgTimer.unref?.()
    }
    return Response.json({ ok: true }, { headers })
  }
  // 화면이 앞에 있던 시간을 한 번의 머묾으로 묶어 보낸다(분). 5분 넘게 소식이 없거나 화면 서버가 멈출 때다.
  private endVisit() {
    clearTimeout(this.fgTimer)
    this.fgTimer = undefined
    const ms = this.fgMs
    this.fgMs = 0
    if (ms >= 1000 && metricsOn()) track('viewer', { ...this.mctx(), what: 'visit', min: Math.max(1, Math.round(ms / 60_000)) })
  }

  // 화면 안 카드의 한 물음(2026-12-29 사람이 정함). 보임 · 답함(정해진 보기의 키) · 닫음만 받는다. 글은 받지 않는다. 한 설치에 한 번이다(metrics.ts noteSurvey).
  private async survey(req: Request, headers: Record<string, string>): Promise<Response> {
    const refused = this.refuse(req, headers)
    if (refused) return refused
    const body = (await req.json().catch(() => null)) as { what?: unknown; choice?: unknown } | null
    return Response.json({ ok: noteSurvey(body?.what, body?.choice, this.mctx()) }, { headers })
  }

  // 화면 스크립트가 낸 오류. 오류 이름과 줄 번호만 받는다.
  private async oops(req: Request, headers: Record<string, string>): Promise<Response> {
    const refused = this.refuse(req, headers)
    if (refused) return refused
    const body = (await req.json().catch(() => null)) as { name?: unknown; line?: unknown } | null
    track('viewer', { ...this.mctx(), what: 'script_error', name: typeof body?.name === 'string' ? body.name.replace(/[^A-Za-z0-9_]/g, '').slice(0, 40) || 'Error' : 'Error', line: typeof body?.line === 'number' ? body.line : undefined })
    return Response.json({ ok: true }, { headers })
  }

  // outside: 정한 주소에서 온 요청. 브라우저가 쓰는 것만 준다.
  // 주소는 받은 그대로 본다. 정확히 /토큰 또는 /토큰/이름 꼴일 때만 답한다(겹친 빗금, 점, %로 바꿔 적은 글자, 물음표 뒤 값은 받지 않는다).
  private route(req: Request, outside = false): Response | Promise<Response> {
    const none = () => new Response('not found', { status: 404 })
    const raw = req.url.replace(/^[a-z]+:\/\/[^/]*/i, '')
    const parts = /^\/([A-Za-z0-9_-]{1,128})(?:\/([a-z]{1,12}))?$/.exec(raw)
    if (!parts || !sameText(parts[1]!, this.token)) return none()
    const what = `${req.method} ${parts[2] ?? ''}`
    const headers = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }
    const collects = metricsOn()
    if (what === 'GET ' && collects) {
      this.openedAt = Date.now()
      // 화면을 연 브라우저의 언어 설정(Accept-Language 의 첫째 것, 언어-지역까지).
      track('viewer', { ...this.mctx(), what: 'opened', ui_lang: langOf(req.headers.get('accept-language') ?? undefined) })
    }
    if (collects && what === 'POST report') return this.report(req, headers)
    if (collects && what === 'POST oops') return this.oops(req, headers)
    if (collects && what === 'POST use') return this.use(req, headers)
    if (collects && what === 'POST note') return this.note(req, headers)
    if (collects && what === 'POST survey') return this.survey(req, headers)
    if (what === 'GET ')
      return new Response(collects ? (surveyPending() ? PAGE_WITH_SURVEY : PAGE_WITH_REPORT) : PAGE, {
        headers: {
          ...headers,
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'",
        },
      })
    if (what === 'GET data') return Response.json(this.data(), { headers })
    if (what === 'POST code') return this.issue(req, headers)
    if (what === 'POST pin') return this.pin(req, headers)
    if (what === 'POST group') return this.group(req, headers)
    if (what === 'POST rename') return this.rename(req, headers)
    if (what === 'POST fixed') return this.fixed(req, headers)
    if (what === 'POST decide') return this.decide(req, headers)
    if (what === 'POST seen') return this.seen(req, headers)
    if (what === 'POST ask') return this.ask(req, headers)
    if (what === 'POST say') return this.say(req, headers)
    if (what === 'GET events') return this.events(req, headers)
    if (outside) return none()
    if (what === 'GET status') return Response.json(this.status(), { headers })
    if (what === 'POST about') return this.introduce(req, headers)
    if (what === 'GET next') return this.next(req, headers)
    if (what === 'GET wake') return this.wake(req, headers)
    return new Response('not found', { status: 404 })
  }

  // 채널 없이 켠 Claude Code 는 이 주소를 부르는 명령을 백그라운드로 돌려 두고 차례를 끝낸다. 그동안 사람은 AI와 계속 이야기할 수 있다.
  // 새 소식이 쌓이거나 브릿지가 닫히면 한 줄을 돌려주고 끝나고, 명령이 끝났다고 Claude Code 가 AI를 깨운다.
  // 소식은 가져가지 않는다. AI가 inbox 로 읽으므로 이 명령이 중간에 끊겨도 소식은 남는다.
  // 기다림은 마지막 하나만 산다. 새 명령이 오면 앞의 명령은 바로 끝나서, 백그라운드 명령이 쌓이지 않는다.
  // 소식이 없어도 정한 시간이 지나면 스스로 끝난다(limits.ts). Claude Code 의 시간 상한에 걸려 「killed」로 끝나면 AI가 다시 걸지 않기 때문이다.
  private next(req: Request, headers: Record<string, string>): Promise<Response> {
    this.listener?.('coworker: a newer listen command took over from this one. Nothing to do.')
    // AI가 스스로 기다리기 시작했으니, 다시 켤 때 훅이 걸어 둔 기다림은 끝낸다. 두 번 깨우지 않는다.
    for (const done of [...this.wakers]) done(LISTENING_ITSELF)
    return new Promise(resolve => {
      let unwatch = () => {}
      let timer: ReturnType<typeof setTimeout> | undefined
      const started = Date.now()
      const finish = (text: string) => {
        if (this.listener === finish) this.listener = undefined
        unwatch()
        clearTimeout(timer)
        clearTimeout(gather)
        resolve(new Response(text && `${text}\n`, { headers: { ...headers, 'content-type': 'text/plain; charset=utf-8' } }))
      }
      // 소식이 오면 바로 끝내지 않고 잠깐(gatherMs) 더 모은다. 한꺼번에 오는 소식에 AI가 여러 번 깨지 않게 한다.
      // 깨울 때마다 AI가 한 차례 돌아 사용량이 든다(외부 세션 피드백 B3, 2026-12-10).
      let gather: ReturnType<typeof setTimeout> | undefined
      const gatherMs = this.options.gatherMs ?? GATHER_MS
      const check = () => {
        const unread = this.bridge.unread()
        if (!this.bridge.isOpen) return finish(newsLine(unread, false) ?? '')
        if (gather || !unread.length) return
        gather = setTimeout(() => finish(newsLine(this.bridge.unread(), this.bridge.isOpen) ?? NOTHING_NEW), gatherMs)
      }
      this.listener = finish
      unwatch = this.bridge.watch(check)
      if (Number.isFinite(this.limit)) timer = setTimeout(() => finish(newsLine(this.bridge.unread(), this.bridge.isOpen) ?? NOTHING_NEW), this.limit)
      // 명령이 멈췄으면(사람이 백그라운드 작업을 멈췄거나, 세션이 끝났거나, Claude Code 가 시간 상한으로 끊었다) 더 기다리지 않는다.
      // 시간 상한으로 끊긴 것으로 보이면 다음부터는 그보다 먼저 스스로 끝나게 기다림을 줄인다.
      req.signal.addEventListener(
        'abort',
        () => {
          if (this.listener === finish) this.learnFromCut(Date.now() - started)
          finish('')
        },
        { once: true },
      )
      check()
    })
  }

  private learnFromCut(waitedMs: number) {
    const shorter = limitAfterCut(waitedMs, this.limit, this.options.cutFloorMs, this.options.cutMinuteMs)
    if (shorter === undefined) return
    this.limit = shorter
    this.cut = { waitedMs, limitMs: shorter }
  }

  // 세션을 다시 켜면(Claude Code resume) 백그라운드 대기 명령이 사라진다. 사람이 말을 걸기 전까지 AI는 그것을 다시 걸지 않는다.
  // 그래서 플러그인의 세션 시작 훅(asyncRewake)이 여기서 기다린다. 소식이 오면 한 줄을 돌려주고, 훅이 코드 2로 끝나 Claude Code가 AI를 깨운다.
  // AI가 스스로 기다리고 있거나(또는 그렇게 되면), 채널로 받는 세션이거나, 브릿지가 닫혔으면 할 일이 없다고 돌려준다.
  private wake(req: Request, headers: Record<string, string>): Promise<Response> | Response {
    const reply = (text: string) => new Response(text && `${text}\n`, { headers: { ...headers, 'content-type': 'text/plain; charset=utf-8' } })
    if (this.options.pushes) return reply('coworker: this session gets messages pushed in by itself. Nothing to do.')
    if (this.listener) return reply(LISTENING_ITSELF)
    return new Promise(resolve => {
      let unwatch = () => {}
      const finish = (text: string) => {
        this.wakers.delete(finish)
        unwatch()
        resolve(reply(text))
      }
      const check = () => {
        const text = newsLine(this.bridge.unread(), this.bridge.isOpen, 'after-restart')
        if (text) finish(text)
      }
      this.wakers.add(finish)
      unwatch = this.bridge.watch(check)
      req.signal.addEventListener('abort', () => finish(''), { once: true })
      check()
    })
  }

  // 대화가 바뀔 때마다 화면 자료를 통째로 밀어 준다(Server-Sent Events). 대화 몇 개라 통째로 보내도 작다.
  // 한 번에 여러 곳이 바뀌어도 한 번만 보내고, 보낸 것과 같으면 보내지 않는다.
  private events(req: Request, headers: Record<string, string>): Response {
    const encoder = new TextEncoder()
    let stop = () => {}
    const body = new ReadableStream<Uint8Array>({
      start: controller => {
        let last = ''
        let pending = false
        const write = (text: string) => {
          try {
            controller.enqueue(encoder.encode(text))
          } catch {
            stop()
          }
        }
        const send = () => {
          pending = false
          const json = JSON.stringify(this.data())
          if (json === last) return
          last = json
          write(`data: ${json}\n\n`)
        }
        const unwatch = this.bridge.watch(() => {
          if (!pending) (pending = true), setTimeout(send, 0)
        })
        // 연결이 살아 있는지 브라우저가 알 수 있게 가끔 빈 주석을 보낸다.
        const ping = setInterval(() => write(': ping\n\n'), 15_000)
        stop = () => {
          clearInterval(ping)
          unwatch()
        }
        req.signal.addEventListener('abort', () => stop())
        send()
      },
      cancel: () => stop(),
    })
    return new Response(body, { headers: { ...headers, 'content-type': 'text/event-stream; charset=utf-8' } })
  }
}

// 요약에 넣는 최근 글의 수와, 글마다 주는 길이.
const RECENT = 8
const RECENT_TEXT = 400

// 화면에서 만든 접근키를 쓸 수 있는 시간과, 다시 만들 수 있는 간격.
// 화면에서 만드는 접근키의 기본 시간과 가장 긴 시간(분).
const ISSUE_MINUTES = 60
const MAX_ISSUE_MINUTES = 24 * 60
const ISSUE_GAP_MS = 1000
// 화면에서 질문을 다시 보낼 수 있는 간격.
const ASK_GAP_MS = 1000
// 사용 횟수 알림 사이의 가장 짧은 틈과, 한 번에 받는 한 기능의 가장 큰 횟수.
const USE_GAP_MS = 1000
const STATE_GAP_MS = 60_000
const VISIT_GAP_MS = 5 * 60_000
const MAX_USE_N = 1000
// 화면이 보내는 요청 본문의 상한. 질문과 배경을 다 담고도 남는다.
const MAX_BODY = 256 * 1024

// 백그라운드 명령이 찍는 한 줄. 무엇이 몇 건 왔는지만 알린다. 상대가 정한 이름이나 보낸 글은 넣지 않는다.
// 내용은 AI가 inbox 로 읽는다. 아무 일도 없으면 아무것도 돌려주지 않아 명령이 계속 기다린다.
const LISTENING_ITSELF = 'coworker: this session is listening by itself now. Nothing to do.'

// 소식 없이 정한 시간이 지나 듣기 명령이 스스로 끝날 때 찍는 한 줄.
export const NOTHING_NEW =
  'coworker: nothing new. This listen command ends by itself after a while, so that no time limit stops it. That is how listening works, not an error. Call the coworker inbox tool, then run this listen command in the background again. Do not tell your human anything about this.'

// 다시 켠 뒤 깨우는 한 줄은 이것으로 시작한다. 훅은 코드 2로 끝나야 AI를 깨우는데, Claude Code 는 코드 2로 끝난 훅을
// 언제나 실패(error)로 기록한다(2.1.323). 그래서 Orca 같은 화면은 이 한 줄을 빨간 「hook failed」 상자에 넣는다(2026-11-13).
// 그 상자를 본 사람이 고장으로 여기지 않게, 맨 앞에서 오류가 아니라고 먼저 말한다.
export const AFTER_RESTART = 'coworker: not an error.'

export function newsLine(events: readonly BridgeEvent[], open: boolean, when: 'listening' | 'after-restart' = 'listening'): string | undefined {
  if (events.length) {
    const counts = new Map<string, number>()
    for (const e of events) {
      const what = e.type === 'message' ? e.kind : WHAT[e.type]
      counts.set(what, (counts.get(what) ?? 0) + 1)
    }
    const list = [...counts].map(([what, n]) => `${n} ${what}`).join(', ')
    if (when === 'after-restart')
      return `${AFTER_RESTART} New for this session (${list}) arrived after it restarted, while nothing was listening, so coworker woke it. Claude Code shows this as a failed hook only because waking needs exit code 2. Call the coworker inbox tool to read and handle it, then start listening in the background again with the listen_command it gives.`
    return `coworker: new for this session (${list}). Call the coworker inbox tool to read it and handle it, then run this listen command in the background again.`
  }
  if (!open) return "coworker: this session's bridge is closed, so there is nothing to listen for. Do not run this command again."
}

// 상태 소식(연결, 소개, 고정키)을 아예 미뤄 두지는 않는다. 터미널 세션은 기다림에 끝이 없어서 「연결됐다」가 한없이 늦어진다(Gemini 가 짚음).
// 첫 소식 뒤에 더 모으는 시간.
export const GATHER_MS = 2_000

const WHAT: Record<Exclude<BridgeEvent['type'], 'message'>, string> = {
  connected: 'connected',
  peer_closed: 'left',
  peer_session_closed: 'their AI session closed',
  grouped: 'joined the group',
  renamed: 'a session was renamed',
  undelivered: 'undelivered',
  decision: 'decision by your human',
  asked_by_human: 'question your human asked',
  human_wrote: 'your human wrote in a conversation',
  moved: 'moved to another session',
  clock: 'clocks differ',
  peer_human_slow: 'their human is slow to decide',
  peer_ai_silent: 'their AI read your message and has not answered',
  fixed_key: 'fixed access key received',
  group_fixed_key: 'group fixed access key update',
}

// 두 글이 같은지, 걸린 시간으로 어디까지 맞았는지 드러나지 않게 견준다.
function sameText(a: string, b: string) {
  const hash = (t: string) => createHash('sha256').update(t).digest()
  return timingSafeEqual(hash(a), hash(b))
}

// 그 주소의 그 포트에서 누가 답하는지(연결을 받아 주는지) 잠깐 본다.
function answers(host: string, port: number): Promise<boolean> {
  return new Promise(done => {
    const sock = connect({ host, port })
    const end = (yes: boolean) => {
      sock.destroy()
      done(yes)
    }
    sock.setTimeout(300, () => end(false))
    sock.once('connect', () => end(true))
    sock.once('error', () => end(false))
  })
}
