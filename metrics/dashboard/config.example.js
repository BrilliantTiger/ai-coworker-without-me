// 대시보드는 metrics/dashboard/serve.ts 가 내주고, 수집 서버도 그 서버를 거쳐 부른다(같은 출처의 api/). 읽기 토큰은 그 서버 안에만 있다.
// serve.ts 는 이 설정을 /config.js 로 스스로 준다. 다른 식으로 올릴 때만 이 파일을 config.js 로 복사한다.
window.METRICS_CONFIG = { url: 'api' }
