# coworker 수집 서버와 대시보드

coworker 팀이 사용 · 불편 · 오류를 모아 보는 데 쓴다. 수집은 늘 켜져 있고(오픈소스 판에는 끄는 길이 없다), 모든 설치가 똑같이 익명으로(무작위 설치 id 로만) 보낸다. 이름을 붙이는 길은 없다. 무엇을 보내는지는 [PRIVACY.md](../PRIVACY.md)에, 보내는 칸의 목록은 [src/metrics-schema.ts](../src/metrics-schema.ts)에 있다.

| 파일 | 하는 일 |
|---|---|
| `server.ts` | 수집 서버. `POST /v1/events`(토큰 없이. 0.27.0 이 달고 오는 토큰은 보지 않는다), `GET /v1/summary`·`GET /v1/rows`·`GET /v1/changes`·`GET /v1/schema`·`POST /v1/query`(읽기 토큰), `GET /health` |
| `query.ts` | 분석 조회. 읽기만 하는 조회 한 문장인지 보고, 분석 전용 역할로 읽기 전용 트랜잭션 안에서 돌린다 |
| `builder.ts` | 고른 것(표 · 잇기 · 거르기 · 묶기 · 셈)을 조회 한 문장으로 바꾼다. 목록에 있는 이름과 매개변수만 쓴다 |
| `summary.ts` | 대시보드가 그리는 집계. 지표마다의 정의가 이 계산이다 |
| `store.ts` | PostgreSQL 저장소(와 시험용 메모리 저장소) |
| `migrations/001_init.sql`, `002_anonymous.sql`, `003_common.sql`, `grants.sql` | 스키마 `coworker_metrics`, 익명 사건을 받는 바꿈, 이름(쓰기 토큰)을 거두고 쌓인 행에서 지우는 바꿈, 두 역할의 권한 |
| `migrations/004_analysis.sql`, `grants_analysis.sql`, `role_analysis.sql` | 토큰과 이어지던 칸을 없애고 거둔 토큰의 이름을 지우는 바꿈, 분석 전용 역할의 권한과 한도 |
| `token.ts` | 읽기 토큰(대시보드용)을 내고 거두고 본다 |
| `deploy/` | systemd 유닛과 Caddy 블록 |
| `dashboard/` | 대시보드. 현황(`index.html`: 숫자 · 그래프와 원본 데이터 표)과 분석(`analysis.html`: DB 조회와 그래프), 그것을 내주는 서버(`serve.ts`), 그래프 · 편집기 부품을 묶는 `build.ts` |

## 띄우기

1. DB: 스키마 주인 역할로 `migrations/001_init.sql`, `002_anonymous.sql`, `003_common.sql`을 차례로 돌린다(`grants.sql`은 그 뒤에 돌린다). 쓰기용 · 읽기용 역할을 만들고(비밀번호는 저장소에 두지 않는다) `psql -v writer=<쓰기 역할> -v reader=<읽기 역할> -f migrations/grants.sql`을 돌린다.
2. 서버: 전용 계정으로 `bun metrics/server.ts`. 환경변수는 600 권한의 파일로 준다.
   - `METRICS_DB_WRITE_URL`, `METRICS_DB_READ_URL`: 두 역할의 접속 주소
   - `PORT`(기본 8788, 127.0.0.1에만 연다), `METRICS_ORIGIN`(대시보드 출처, 기본 `https://coworker-dash.brillianttiger.io`)
   - `METRICS_DB_CA`: DB 서버 인증서를 확인할 인증서 묶음(PEM) 경로. 없으면 암호화만 하고 확인은 하지 않는다
3. 앞에 TLS를 끝내는 프록시(`deploy/Caddyfile.block`)를 둔다. 프록시는 접속 기록을 남기지 않게 두고(IP 를 어디에도 적지 않는다), 보낸 곳의 주소를 `X-Forwarded-For`로 넘긴다. 서버는 그 주소를 익명 쓰기의 속도 제한에만 메모리에서 쓴다.
4. 토큰: `METRICS_DB_ADMIN_URL=… bun metrics/token.ts issue <이름> read --out <파일>`(대시보드가 읽는 데 쓴다. 쓰기에는 토큰이 없다). 토큰은 그 파일에 한 번만 나오고 화면에 찍히지 않는다. DB에는 해시만 들어간다. 거두기는 `revoke <이름>`, 보기는 `list`.
5. 대시보드: `bun metrics/dashboard/build.ts`로 그래프 · 편집기 부품을 `dashboard/vendor/`에 묶고(저장소에 넣지 않는다), `METRICS_READ_TOKEN_FILE=<읽기 토큰 파일> bun metrics/dashboard/serve.ts`로 띄운다. 이 서버가 화면 파일을 주고, 화면 대신 수집 서버의 읽는 길 다섯(`summary` · `rows` · `changes` · `schema` · `query`)만 부른다. 읽기 토큰은 이 서버 안에만 있고 브라우저로 가지 않는다. 앞에는 로그인한 팀만 들이는 프록시를 둔다(이 서버는 누가 부르는지 가리지 않는다).
6. 분석 역할: 분석 전용 역할을 만들고(비밀번호는 저장소에 두지 않는다) 주인 역할로 `004_analysis.sql`과 `psql -v analyst=<분석 역할> -f migrations/grants_analysis.sql`을, 역할을 만든 계정으로 `psql -v analyst=<분석 역할> -f migrations/role_analysis.sql`을 돌린다. 서버에 `METRICS_DB_ANALYSIS_URL`을 주면 `/v1/schema` · `/v1/query`가 열린다(없으면 503).

## 시험으로 넣은 것

`COWORKER_METRICS_TEST=on`을 준 세션의 사건에는 `test: true`가 붙는다. 대시보드의 「시험으로 넣은 것 보기」로만 보이고 보통 숫자에 섞이지 않는다. 지울 때는 스키마 주인 역할로 `delete from coworker_metrics.events where test`(신고는 함께 지워진다)와 `delete from coworker_metrics.errors where test`.

## 쓰기의 한도

쓰기는 설치 id 가 있어야 받고, 모든 설치에 같은 한도를 건다(`server.ts`의 `ANON`): 본문 64 KiB, 한 번에 100개, IP 하나에 1분 60번, 설치 id 하나에 1분 30번과 하루 5,000개, 전체로 하루 300,000개. 쌓인 사건이 3,000,000개에 닿으면 더 받지 않는다. 넘으면 429 로 답하고, 클라이언트는 쌓아 두었다가 나중에 다시 보낸다.

## 원본 데이터

`GET /v1/rows`(읽기 토큰)는 쌓인 사건을 새것부터 준다. 칸은 PRIVACY.md 에 적은 것뿐이다(때, 설치 id, 판, AI 도구 · OS 종류, 사건의 종류와 칸). 거르기: `days` 또는 `day`(한국 날짜), `type`, `what`, `v`, `iid`, `fp`(오류 지문), `test`. 한 번에 `limit`개(기본 100, 최대 500)이고 응답의 `next`를 `before`로 주면 다음 쪽이다. 대시보드의 그래프 막대 · 점과 표의 「원본」을 누르면 그 조건의 행으로 간다. CSV · JSON 내려받기는 거른 결과를 50,000행까지 받는다..

## 분석 (DB 조회와 그래프)

`analysis.html`에서 팀이 쌓인 자료에 직접 묻는다. 표와 칸의 목록(뜻과 함께), SQL 편집기, 결과 표(정렬, 칸 고르기 · 순서, 쪽 나눔, CSV · JSON 내려받기), 그래프(막대 · 쌓기 · 100% · 가로 막대, 선, 영역, 산점도, 버블, 원, 도넛, 히스토그램, 상자 그림, 히트맵, 깔때기, 숫자 하나, 피벗 표)가 있다. 「주소 복사」는 조회와 그래프 설정을 주소의 `#` 뒤에 실어, 받은 팀원이 열면 그때의 DB 에 다시 묻는다(결과는 실리지 않고, `#` 뒤는 서버로 가지 않는다).

「고르기로 만들기」는 SQL 을 쓰지 않고 표, 잇기(안쪽 · 왼쪽. 사건끼리도), 거르기, 묶기(때는 시 · 일 · 주 · 월로), 셈(개수 · 고유 수 · 합 · 평균 · 중앙값 · 백분위 · 최소 · 최대), 정렬 · 행 수를 골라 조회를 만든다. `fields` 안의 칸도 칸처럼 고른다. SQL 은 서버가 만든다(`builder.ts`): 이름은 분석 역할이 읽을 수 있는 표 · 칸의 목록과 `src/metrics-schema.ts`의 칸 이름에서만 찾고, 넣은 값은 모두 매개변수로 넘긴다. 만든 SQL 은 편집기에 들어가서 거기서 고쳐 다시 돌릴 수 있다. 「예시에서 시작」에는 PRD ①~⑤, 불편 신호, 판 · OS 별 오류, 설치 추이, 신고 목록이 어울리는 그래프와 함께 들어 있다.

조회가 지나는 길과 막는 것:

1. 화면 → 대시보드 서버(`serve.ts`, 로그인 뒤) → 수집 서버 `POST /v1/query`(읽기 토큰) → PostgreSQL(분석 전용 역할).
2. 수집 서버(`query.ts`의 `checkSql`)는 한 문장만, `select` · `with` · `values` · `table`과 그것의 `explain`만 받는다. 값은 `$1`식 매개변수로 넘긴다.
3. 돌릴 때는 읽기 전용 트랜잭션 안에서, 결과를 바깥 `select … limit $n`으로 감싸 **준비된 문장**으로 돌린다(EXPLAIN 은 설명할 문장을 같은 꼴로 감싼다). PostgreSQL 은 준비된 문장에 문장 하나만 받으므로, 2 의 검사가 무엇을 놓치더라도 여러 문장은 DB 가 거절한다. 그래서 `commit; begin read write; …`처럼 읽기 전용 트랜잭션을 빠져나가는 길이 없다. 데이터를 바꾸는 문장은 감싼 꼴에서 문법으로도 서지 못한다.
4. 수집한 자료를 지키는 울타리는 DB 역할이다. 분석 역할은 `events` · `errors` · `reports` 세 표의 `SELECT`만 가진다. `tokens` · `batches`와 다른 스키마의 표는 읽지 못하고, 어느 표에도 쓰기 · DDL 권한이 없다. 2 · 3 이 뚫려도 이 역할로 수집 자료를 바꾸거나 토큰을 읽을 수는 없다.
   - 역할만으로 막지 못하는 것이 있다(PostgreSQL 이 모든 역할에 주는 것이고, 거두려면 이 스키마 밖의 권한을 건드려야 한다): 임시 표 만들기, 대형 객체 만들기(`lo_create`), 자기 역할의 기본 설정 바꾸기(`alter role … set`), 같은 서버의 다른 DB 에 접속하기, 시스템 카탈로그에서 역할 · DB · 표의 이름 보기. 앞의 셋은 읽기 전용 트랜잭션에서 되지 않고 3 때문에 그 트랜잭션을 나갈 수 없으니, 조회 길로는 닿지 못한다. 분석 역할의 비밀번호는 수집 서버의 600 권한 파일에만 둔다(그 비밀번호로 직접 접속하면 이 셋이 된다).
   - 조회가 세션에 남기는 것(`set_config(…, false)`로 바꾼 설정, `pg_advisory_lock`)은 접속을 돌려 쓰는 다음 조회로 넘어가지 않게, 조회마다 앞에서 `reset all`과 잠금 풀기를 한다.
5. 한도: 한 조회 8초(역할과 트랜잭션에 함께 걸고, 12초에는 서버가 끊는다), 5,000행 · 4 MiB, 동시에 2개(넘으면 429), 역할의 접속 4개. 수집이 쓰는 접속과 따로 잡는다.
6. 시험으로 넣은 행(`test`)은 보통 보이지 않는다(행 수준 보안). 「시험으로 넣은 것 보기」를 켠 조회에만 보인다.
7. 날짜를 묶는 기준은 한국 시간이고, 화면에서 UTC 로 바꿀 수 있다.
8. 서버 기록에는 조회마다 때 · 걸린 시간 · 행 수 · SQL 앞 200자가 남는다. 누가 물었는지는 남기지 않는다(이름이 없다).

묶어 넣는 부품: 그래프는 Apache ECharts(Apache-2.0, 그리기 엔진 zrender 는 BSD-3-Clause), 편집기는 CodeMirror 6(MIT). `build.ts`가 쓰는 부분만 묶어 같은 출처에서 준다. 밖의 CDN 은 쓰지 않고 CSP 는 `'self'`에서 넓히지 않았다.