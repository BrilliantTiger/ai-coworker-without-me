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
