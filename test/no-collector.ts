// 시험과 CI 가 운영 수집 서버로 나가지 않게 한다(bunfig.toml 의 preload).
// 릴리스 번들에는 수집을 끄거나 주소를 바꾸는 스위치가 없다. 그래서 coworker 가 아니라 네트워크 쪽에서 막는다:
// https 요청을 아무도 듣지 않는 이 PC 의 포트로 보내게 해서, 시험 프로세스와 그것이 띄운 세션 · 지킴이(환경을 물려받는다)의
// https 요청이 모두 바로 실패한다. 시험은 이 PC 안의 http 서버만 쓰므로 영향이 없다.
const DEAD = 'http://127.0.0.1:9'
for (const key of ['HTTPS_PROXY', 'https_proxy']) process.env[key] = DEAD
for (const key of ['NO_PROXY', 'no_proxy']) delete process.env[key]
