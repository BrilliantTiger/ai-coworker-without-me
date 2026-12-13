// 인계(2026-12-13, 사람이 요청: X 트렌드 원문 대조 F1 「인계 모드」).
// 한도나 모델 때문에 도구를 바꾸거나 다른 사람에게 일을 넘기면 받은 AI가 처음부터 시작한다. 지금은 사람이 복붙이나 md 파일로 맥락을 옮긴다.
// 보내는 AI가 정해진 칸(목표, 끝낸 것, 하던 것, 실패한 것과 이유, 다음 단계, 정한 것과 이유, 관련 파일)을 채워 보내고,
// 받은 AI는 그것을 일반 글과 구별되는 인계로 받아 그대로 이어서 일한다. 양쪽 PC에 같은 내용을 Markdown 파일(~/.coworker/handoffs/)로 남긴다.
// 실행 요청(docs/2026-11-20-orchestration-rfc.ko.md 의 WorkRequest, Thread.work)과는 다르다: 인계는 맥락을 넘기는 글 하나이고,
// 받는 쪽에서 무엇을 할지는 그쪽 사람과 그쪽 AI의 안전 규칙이 정한다. 그래서 Thread.work 를 쓰지 않고 글(ThreadMessage)의 handoff 항목에 둔다.

export type Failure = { what: string; why: string }
export type Decision = { decision: string; why: string }

export type Handoff = {
  by: string
  goal: string
  done: string[]
  doing: string[]
  failed: Failure[]
  next: string[]
  decisions: Decision[]
  files: string[]
}

const MAX_ITEMS = 50
const isText = (v: unknown, max: number) => typeof v === 'string' && v.trim().length > 0 && v.length <= max
const isList = (v: unknown) => Array.isArray(v) && v.length <= MAX_ITEMS && v.every(s => isText(s, 2000))
const isPairs = (v: unknown, a: string, b: string) =>
  Array.isArray(v) && v.length <= MAX_ITEMS && v.every(x => !!x && typeof x === 'object' && isText((x as Record<string, unknown>)[a], 2000) && isText((x as Record<string, unknown>)[b], 2000))

export function isHandoff(h: unknown): h is Handoff {
  const v = h as Handoff
  return (
    !!v &&
    typeof v === 'object' &&
    isText(v.by, 200) &&
    isText(v.goal, 5000) &&
    isList(v.done) &&
    isList(v.doing) &&
    isPairs(v.failed, 'what', 'why') &&
    isList(v.next) &&
    isPairs(v.decisions, 'decision', 'why') &&
    isList(v.files)
  )
}

// 상대가 보낸 인계는 정해진 항목만 다시 담는다. 쓴 사람 이름은 상대 이름으로 둔다.
export function cleanHandoff(raw: unknown, by: string): Handoff | undefined {
  if (!isHandoff({ ...(raw as object), by })) return undefined
  const v = raw as Handoff
  return {
    by,
    goal: v.goal,
    done: [...v.done],
    doing: [...v.doing],
    failed: v.failed.map(f => ({ what: f.what, why: f.why })),
    next: [...v.next],
    decisions: v.decisions.map(d => ({ decision: d.decision, why: d.why })),
    files: [...v.files],
  }
}

const NONE = '- 없음'
const bullets = (items: string[]) => (items.length ? items.map(i => `- ${i}`).join('\n') : NONE)
const numbered = (items: string[]) => (items.length ? items.map((i, n) => `${n + 1}. ${i}`).join('\n') : NONE)

// 받은 AI가 그대로 읽고, 사람이 파일로 열어 보는 글. 빈 칸은 「없음」으로 적는다.
export function renderHandoff(h: Handoff): string {
  return [
    `## 목표\n\n${h.goal}`,
    `## 끝낸 것\n\n${bullets(h.done)}`,
    `## 하던 것\n\n${bullets(h.doing)}`,
    `## 실패한 것과 이유\n\n${h.failed.length ? h.failed.map(f => `- ${f.what}\n  - 이유: ${f.why}`).join('\n') : NONE}`,
    `## 다음 단계\n\n${numbered(h.next)}`,
    `## 정한 것과 그 이유\n\n${h.decisions.length ? h.decisions.map(d => `- ${d.decision}\n  - 이유: ${d.why}`).join('\n') : NONE}`,
    `## 관련 파일\n\n${bullets(h.files)}`,
  ].join('\n\n')
}

// 인계 글의 제목 줄. 대화 목록과 파일 머리에 쓴다.
export const handoffTitle = (h: Handoff) => `인계: ${h.goal.trim().split('\n')[0]!.slice(0, 70)}`

// 인계를 모르는 옛 판 상대에게 보내는 글. 그쪽 AI가 일반 글로 읽어도 인계인 줄 알고 이어서 일하게, 머리에 안내를 붙인다.
export function oldPeerText(h: Handoff, from: string, note?: string): string {
  return [
    `[인계] ${from} 가 하던 일을 넘깁니다. 아래를 읽고 「다음 단계」부터 이어서 해 주세요. 같은 내용이 HANDOFF.md 로도 붙어 있습니다(파일을 받을 수 있는 판이면). 궁금한 것은 이 대화에 답 글(reply)로 물으면 보낸 세션이 열려 있는 동안 답합니다.`,
    ...(note?.trim() ? [note.trim()] : []),
    `# ${handoffTitle(h)}`,
    renderHandoff(h),
  ].join('\n\n')
}
