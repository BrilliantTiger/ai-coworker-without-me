// 파일 내용을 글로 읽는다. 보내는 파일에 비밀값이 들었는지 볼 때 쓴다.

// 파일 내용이 UTF-8 글이면 그 글을, 아니면 undefined 를 돌려준다. 0 바이트가 있으면 글로 보지 않는다.
// UTF-16 이나 UTF-32 로 쓴 글은 영문자와 경로 구분자마다 0 바이트가 끼므로 여기서 걸린다. 그 밖의 인코딩은 UTF-8 로 읽히지 않아 걸린다.
export function utf8Text(bytes: Uint8Array): string | undefined {
  if (bytes.includes(0)) return undefined
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return undefined
  }
}

// 파일 내용을 글로 읽을 수 있으면 그 글을 돌려준다: UTF-8, 또는 BOM 이 있는 UTF-16(Windows 의 메모장 · 엑셀 · PowerShell 이 흔히 쓴다).
// 글이 아니면 undefined.
export function fileText(bytes: Uint8Array): string | undefined {
  const le = bytes[0] === 0xff && bytes[1] === 0xfe, be = bytes[0] === 0xfe && bytes[1] === 0xff
  if ((le || be) && bytes.length % 2 === 0)
    try {
      return new TextDecoder(le ? 'utf-16le' : 'utf-16be', { fatal: true }).decode(bytes)
    } catch {
      return undefined
    }
  return utf8Text(bytes)
}

// 질문 창(AI 도구가 그리는 MCP 입력 창)에서 돌아온 「보낼 답」의 줄바꿈을 바로잡는다.
// Claude Code(2.1.356~2.1.358 에서 확인)는 여러 줄 글을 칸에 미리 채우면 줄바꿈마다 U+FFFD 한 글자로 바꿔 보여 주고, 사람이 고치지 않고 보내면 그대로 돌려준다.
// 그대로 보내면 상대는 줄바꿈이 모두 깨진 글을 받고, 「미리 채운 답안 그대로인가」도 틀리게 가려진다.
// 줄바꿈을 다르게 적는 앱도 있을 수 있어 CRLF · CR · U+2028 · U+2029 도 줄바꿈으로 맞춘다.
// U+FFFD 는 여러 줄 답안을 미리 채운 창에서 돌아온 것만 줄바꿈으로 되돌린다. 답안이 없거나 한 줄이면 창이 줄바꿈을 바꿀 일이 없으니,
// 사람이 직접 적은 U+FFFD(깨진 글자를 옮겨 적은 답)를 건드리지 않는다. 답안에 원래 U+FFFD 가 들어 있었을 때도 건드리지 않는다.
export function windowAnswer(raw: string, draft?: string): string {
  const text = raw.replace(/\r\n?|\u2028|\u2029/g, '\n')
  return draft?.includes('\n') && !draft.includes('\uFFFD') ? text.replace(/\uFFFD/g, '\n') : text
}

// 사람이 미리 채운 답안을 어떻게 했는지 가른다(수집의 task.draft_use). 글은 어디에도 남기지 않고 갈래만 돌려준다.
// 같으면 kept. 다르면 답안의 낱말(공백으로 나눈 것)이 절반 넘게 남아 있으면 edited, 아니면 rewritten.
export function draftUse(draft: string, written: string): 'kept' | 'edited' | 'rewritten' {
  const words = (s: string) => s.split(/\s+/).filter(Boolean)
  const a = words(draft), b = words(written)
  if (a.join(' ') === b.join(' ')) return 'kept'
  const left = new Map<string, number>()
  for (const w of b) left.set(w, (left.get(w) ?? 0) + 1)
  let kept = 0
  for (const w of a) {
    const n = left.get(w) ?? 0
    if (n > 0) {
      kept++
      left.set(w, n - 1)
    }
  }
  return a.length > 0 && kept * 2 > a.length ? 'edited' : 'rewritten'
}
