-- 두 역할의 권한. :writer 와 :reader 자리에 역할 이름을 넣어 돌린다(psql -v writer=… -v reader=…). 역할 자체는 여기서 만들지 않는다.
-- 쓰기 역할: 사건 · 묶음 · 신고를 넣고, 오류 묶음을 넣고 고친다. 토큰을 만들거나 고치지 못하고, 아무것도 지우지 못한다.
-- 읽기 역할: 이 스키마를 읽기만 한다.
revoke all on schema coworker_metrics from public;
grant usage on schema coworker_metrics to :writer, :reader;
revoke all on all tables in schema coworker_metrics from :writer, :reader;
grant select on all tables in schema coworker_metrics to :reader;
grant insert on coworker_metrics.events, coworker_metrics.batches, coworker_metrics.reports to :writer;
-- 넣은 것을 돌려받는 데(returning) 읽기 권한이 든다. (002 가 batches 를 다시 만들므로 이 파일은 002 뒤에 돌린다.)
grant select on coworker_metrics.batches to :writer;
grant select, insert, update on coworker_metrics.errors to :writer;
grant select on coworker_metrics.events, coworker_metrics.reports to :writer;
grant usage, select on all sequences in schema coworker_metrics to :writer;
