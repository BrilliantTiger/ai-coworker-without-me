// 앱판 자동 업데이트가 믿는 릴리스 서명 공개키(Ed25519, SPKI DER 를 base64 로). 사람이 정함(2026-12-18): 「4가지 다해」.
// 앱은 받은 coworker.js 를 이 키 가운데 하나로 서명이 맞을 때만 쓰고 실행한다(src/release-sig.ts).
// active: 릴리스 CI 가 GitHub Actions 비밀 COWORKER_RELEASE_SIGNING_KEY 로 서명하는 키.
// recovery: 비밀키를 GitHub 에 올리지 않고 사람만 저장소 밖(~/.config/coworker-release/, 0600)에 두는 예비 키.
//   active 비밀키가 새거나 사라지면 recovery 로 서명한 판에 새 [active, recovery] 를 박아 내보낸다.
// 키 바꾸기(docs/guide.ko.md 「릴리스 서명」): 먼저 Actions 비밀을 recovery 비밀키로 바꾸고, 이 목록을 [지금 recovery, 새 recovery] 로 바꾼 판을 낸다.
// 그 판은 recovery 로 서명되므로 옛 판(지금 목록을 믿는 앱)도, 그 판 자체의 CI 확인(바뀐 목록)도 통과한다. 목록에서 뺀 키로 서명하면 CI 가 막는다.
export const RELEASE_KEYS: readonly { name: string; spki: string }[] = [
  { name: 'active-2026-12', spki: 'MCowBQYDK2VwAyEAM8swMdFEPeT9uEaXE8+OYGWG+8YJ7oXy24N1DpKWZ5g=' },
  { name: 'recovery-2026-12', spki: 'MCowBQYDK2VwAyEAqeHRwpAIfhWKXRqQyD5ou1Csk/qELkZtNZSvARFQ8q8=' },
]
