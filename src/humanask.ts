// 사람 확인 요청(needs_human_decision, check_with_human)의 모양(2026-12-21, 사람이 정함: 「질문 내용을 보여 주지 않고 답만 고르라면 누가 답하냐」
// 「동의합니다 · 확인했습니다 같은 답이면 질문 세션이 왜 있냐」 「질문에 맞는 답변을 미리 제안해야지」).
// 사람에게는 원문 전체와 짧은 요약, 그리고 기록으로 미리 채운 구체 답안(무엇을 · 언제 · 어떻게)이 함께 가야 한다.
// 보내는 쪽 AI는 원문 뒤에 요약과 답안을 정해진 머리줄로 붙여 보낸다. 글로 붙이므로 이 모양을 모르는 옛 판의 사람도 그대로 읽는다.
// 받는 쪽 브릿지는 그 머리줄을 찾아 질문 창의 요약 줄과 「보낼 답」 칸에 넣는다.

export const SUMMARY_HEAD_KO = '[요약]'
export const SUMMARY_HEAD_EN = '[Summary]'
export const DRAFT_HEAD_KO = '[미리 채운 답안]'
export const DRAFT_HEAD_EN = '[Proposed answer]'

// 요약은 세 줄까지, 한 줄은 이 길이까지. Claude Code 의 질문 창은 글을 세 줄까지만 보이고 나머지를 「… (+N more lines)」로 접는다(2.1.353 에서 확인).
export const MAX_SUMMARY_LINES = 3
export const MAX_SUMMARY = 600
export const MAX_DRAFT = 4000

const KO = /[\u3131-\u318E\uAC00-\uD7A3]/

// 원문 뒤에 요약과 미리 채운 답안을 붙인다.
export function composeHumanAsk(text: string, summary: string, draft: string): string {
  const ko = KO.test(text + summary + draft)
  return `${text.trimEnd()}\n\n${ko ? SUMMARY_HEAD_KO : SUMMARY_HEAD_EN}\n${summary.trim()}\n\n${ko ? DRAFT_HEAD_KO : DRAFT_HEAD_EN}\n${draft.trim()}`
}

// 받은 글에서 원문, 요약, 미리 채운 답안을 가른다. 머리줄이 없으면 원문만 돌려준다.
// 머리줄은 줄 하나를 통째로 차지해야 하고, 마지막에 나온 것을 쓴다(원문 안에 같은 말이 인용돼 있어도 끝에 붙인 것이 이긴다).
export function parseHumanAsk(text: string): { body: string; summary?: string; draft?: string } {
  const lines = text.split('\n')
  const at = (heads: string[]) => {
    for (let i = lines.length - 1; i >= 0; i--) if (heads.includes(lines[i]!.trim())) return i
    return -1
  }
  const d = at([DRAFT_HEAD_KO, DRAFT_HEAD_EN])
  if (d < 0) return { body: text }
  let s = at([SUMMARY_HEAD_KO, SUMMARY_HEAD_EN])
  if (s > d) s = -1
  const draft = lines.slice(d + 1).join('\n').trim().slice(0, MAX_DRAFT) || undefined
  const summary = s >= 0 ? cleanSummary(lines.slice(s + 1, d).join('\n')) : undefined
  const body = lines.slice(0, s >= 0 ? s : d).join('\n').trimEnd()
  return { body: body || text, ...(summary ? { summary } : {}), ...(draft ? { draft } : {}) }
}

// 요약을 세 줄, 정해진 길이로 맞춘다. 빈 줄은 뺀다.
export function cleanSummary(summary: string): string | undefined {
  const lines = summary
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean)
    .slice(0, MAX_SUMMARY_LINES)
  return lines.join('\n').slice(0, MAX_SUMMARY) || undefined
}

// 한 단어짜리 맞장구(「동의합니다」 「확인했습니다」 「OK」 같은 것). 무엇을 정하는지 담지 않아서, 보기나 미리 채운 답안으로 받지 않는다.
const BARE = new RegExp(
  '^(?:' +
    [
      '동의(?:합니다|함|해요)?',
      '비?동의하지 ?않(?:습니다|음)',
      '반대(?:합니다)?',
      '확인(?:했습니다|함|했어요|합니다)?',
      '알겠습니다',
      '네|예|아니(?:요|오)|좋습니다|괜찮습니다|승인(?:합니다)?|거절(?:합니다)?',
      'ok(?:ay)?|yes|no|agree[ds]?|i (?:do not |don\'t )?agree|disagree|got it|confirmed?|approved?|rejected?|fine|sure',
    ].join('|') +
    ')[.!。]?$',
  'i',
)
export function isBareAck(text: string): boolean {
  return BARE.test(text.trim().replace(/\s+/g, ' '))
}
