-- 누가 쓰나(익명): 국가 · 지역, 언어 설정, AI 모델, effort 를 칸으로도 둔다(2026-12-29). 스키마 주인 역할로 돌린다. 더하기만 한다.
--   country · region: 수집 서버가 사건을 받을 때 보낸 쪽 주소로 찾아 붙인 것(ISO 국가 코드 두 글자, 시 · 도 수준의 이름). 주소 자체는 저장하지 않는다.
--   lang: 보낸 PC 의 언어 설정(언어-지역까지). model · effort: 그 세션의 AI 모델과 effort(코드 이름 꼴).
-- 값은 fields(JSON)에도 같은 이름으로 들어 있다. 칸은 분석에서 나누고 거르기 쉽게 둔 것이다.
-- 분석 역할은 events 표 전체에 SELECT 가 있어서(grants_analysis.sql) 새 칸도 읽는다. 이 파일을 돌리기 전에 쌓인 행은 이 칸들이 비어 있다.
set search_path = coworker_metrics;
alter table events add column if not exists country text;
alter table events add column if not exists region text;
alter table events add column if not exists lang text;
alter table events add column if not exists model text;
alter table events add column if not exists effort text;
