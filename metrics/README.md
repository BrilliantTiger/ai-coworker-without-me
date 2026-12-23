# coworker 수집 서버와 대시보드

coworker 팀이 사용 · 불편 · 오류를 모아 보는 데 쓴다. 수집은 늘 켜져 있고(오픈소스 판에는 끄는 길이 없다), 모든 설치가 똑같이 익명으로(무작위 설치 id 로만) 보낸다. 이름을 붙이는 길은 없다. 무엇을 보내는지는 [PRIVACY.md](../PRIVACY.md)에, 보내는 칸의 목록은 [src/metrics-schema.ts](../src/metrics-schema.ts)에 있다.

| 파일 | 하는 일 |
|---|---|
| `server.ts` | 수집 서버. `POST /v1/events`(토큰 없이. 0.27.0 이 달고 오는 토큰은 보지 않는다), `GET /v1/summary`·`GET /v1/rows`·`GET /v1/changes`(읽기 토큰), `GET /health` |
| `summary.ts` | 대시보드가 그리는 집계. 지표마다의 정의가 이 계산이다 |
| `store.ts` | PostgreSQL 저장소(와 시험용 메모리 저장소) |
| `migrations/001_init.sql`, `002_anonymous.sql`, `003_common.sql`, `grants.sql` | 스키마 `coworker_metrics`, 익명 사건을 받는 바꿈, 이름(쓰기 토큰)을 거두고 쌓인 행에서 지우는 바꿈, 두 역할의 권한 |
| `token.ts` | 읽기 토큰(대시보드용)을 내고 거두고 본다 |
| `deploy/` | systemd 유닛과 Caddy 블록 |
| `dashboard/` | 정적 대시보드(숫자 · 그래프와 원본 데이터 표) |

## 띄우기

1. DB: 스키마 주인 역할로 `migrations/001_init.sql`, `002_anonymous.sql`, `003_common.sql`을 차례로 돌린다(`grants.sql`은 그 뒤에 돌린다). 쓰기용 · 읽기용 역할을 만들고(비밀번호는 저장소에 두지 않는다) `psql -v writer=<쓰기 역할> -v reader=<읽기 역할> -f migrations/grants.sql`을 돌린다.
2. 서버: 전용 계정으로 `bun metrics/server.ts`. 환경변수는 600 권한의 파일로 준다.
   - `METRICS_DB_WRITE_URL`, `METRICS_DB_READ_URL`: 두 역할의 접속 주소
   - `PORT`(기본 8788, 127.0.0.1에만 연다), `METRICS_ORIGIN`(대시보드 출처, 기본 `https://coworker-dash.brillianttiger.io`)
   - `METRICS_DB_CA`: DB 서버 인증서를 확인할 인증서 묶음(PEM) 경로. 없으면 암호화만 하고 확인은 하지 않는다
3. 앞에 TLS를 끝내는 프록시(`deploy/Caddyfile.block`)를 둔다. 프록시는 접속 기록을 남기지 않게 두고(IP 를 어디에도 적지 않는다), 보낸 곳의 주소를 `X-Forwarded-For`로 넘긴다. 서버는 그 주소를 익명 쓰기의 속도 제한에만 메모리에서 쓴다.
4. 토큰: `METRICS_DB_ADMIN_URL=… bun metrics/token.ts issue <이름> read --out <파일>`(대시보드가 읽는 데 쓴다. 쓰기에는 토큰이 없다). 토큰은 그 파일에 한 번만 나오고 화면에 찍히지 않는다. DB에는 해시만 들어간다. 거두기는 `revoke <이름>`, 보기는 `list`.
5. 대시보드: `dashboard/config.example.js`를 `config.js`로 복사해 읽기 토큰을 넣고 폴더째 올린다. `config.js`는 저장소에 넣지 않는다(.gitignore). 로그인한 팀만 열 수 있는 곳에 둔다(읽기 토큰이 그 파일에 있다). 다른 주소에서 쓰려면 `index.html`의 CSP `connect-src`와 `config.js`의 주소, 서버의 `METRICS_ORIGIN`을 함께 바꾼다.

## 시험으로 넣은 것

`COWORKER_METRICS_TEST=on`을 준 세션의 사건에는 `test: true`가 붙는다. 대시보드의 「시험으로 넣은 것 보기」로만 보이고 보통 숫자에 섞이지 않는다. 지울 때는 스키마 주인 역할로 `delete from coworker_metrics.events where test`(신고는 함께 지워진다)와 `delete from coworker_metrics.errors where test`.

## 쓰기의 한도

쓰기는 설치 id 가 있어야 받고, 모든 설치에 같은 한도를 건다(`server.ts`의 `ANON`): 본문 64 KiB, 한 번에 100개, IP 하나에 1분 60번, 설치 id 하나에 1분 30번과 하루 5,000개, 전체로 하루 300,000개. 쌓인 사건이 3,000,000개에 닿으면 더 받지 않는다. 넘으면 429 로 답하고, 클라이언트는 쌓아 두었다가 나중에 다시 보낸다.

## 원본 데이터

`GET /v1/rows`(읽기 토큰)는 쌓인 사건을 새것부터 준다. 칸은 PRIVACY.md 에 적은 것뿐이다(때, 설치 id, 판, AI 도구 · OS 종류, 사건의 종류와 칸). 거르기: `days` 또는 `day`(한국 날짜), `type`, `what`, `v`, `iid`, `fp`(오류 지문), `test`. 한 번에 `limit`개(기본 100, 최대 500)이고 응답의 `next`를 `before`로 주면 다음 쪽이다. 대시보드의 그래프 막대 · 점과 표의 「원본」을 누르면 그 조건의 행으로 간다. CSV · JSON 내려받기는 거른 결과를 50,000행까지 받는다..