-- 저장한 조회 · 보드의 권한. 스키마 주인 역할로 돌린다(005 뒤에).
--   psql -v writer=<쓰기 역할> -v reader=<읽기 역할> -f migrations/grants_saved.sql
-- 쓰기 역할이 넣고 고친다(지우기는 deleted_at 을 채우는 고치기다. 행을 지우는 권한은 없다). 읽기 역할이 읽는다. 분석 역할에는 주지 않는다.
grant select, insert, update on coworker_metrics.saved to :writer;
grant usage, select on sequence coworker_metrics.saved_id_seq to :writer;
grant select on coworker_metrics.saved to :reader;
