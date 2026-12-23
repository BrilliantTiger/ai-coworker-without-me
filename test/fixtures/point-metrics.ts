// 시험이 띄우는 세션의 수집을 시험용 서버로 돌린다: bun --preload <이 파일> src/mcp.ts
// 릴리스 번들에는 수집 주소를 바꾸는 환경변수가 없다. 그래서 소스에서 이렇게 갈아 끼운다(이 파일은 번들에 들어가지 않는다).
import { pointMetricsAt } from '../../src/metrics'

pointMetricsAt(process.env.TEST_METRICS_URL)
