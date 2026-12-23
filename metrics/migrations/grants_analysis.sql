-- 분석 전용 역할의 권한과 한도. :analyst 자리에 역할 이름을 넣어, 역할을 고칠 수 있는 계정으로 돌린다(004 뒤에).
--   psql -v analyst=<분석 역할> -f migrations/grants_analysis.sql
-- 역할 자체(로그인, 비밀번호)는 여기서 만들지 않는다.
-- 읽을 수 있는 것은 events · errors · reports 셋뿐이다. tokens(토큰의 해시) · batches 는 못 읽는다. 다른 스키마의 권한은 건드리지 않는다.
revoke all on all tables in schema coworker_metrics from :analyst;
revoke all on all sequences in schema coworker_metrics from :analyst;
grant usage on schema coworker_metrics to :analyst;
grant select on coworker_metrics.events, coworker_metrics.errors, coworker_metrics.reports to :analyst;
-- 시험으로 넣은 행은 coworker.show_test 를 켠 조회에만 보인다(004 의 ③).
drop policy if exists analyst_no_test on coworker_metrics.events;
drop policy if exists analyst_no_test on coworker_metrics.errors;
drop policy if exists analyst_no_test on coworker_metrics.reports;
create policy analyst_no_test on coworker_metrics.events as restrictive for select to :analyst using (not test or current_setting('coworker.show_test', true) = 'on');
create policy analyst_no_test on coworker_metrics.errors as restrictive for select to :analyst using (not test or current_setting('coworker.show_test', true) = 'on');
create policy analyst_no_test on coworker_metrics.reports as restrictive for select to :analyst using (not test or current_setting('coworker.show_test', true) = 'on');
-- 한도: 동시에 여는 연결, 문장 시간, 읽기만, 쉬는 트랜잭션, 한 조회가 쓰는 메모리와 임시 파일. 무거운 조회가 수집이나 같은 서버의 다른 일을 막지 않게.
alter role :analyst connection limit 4;
alter role :analyst set statement_timeout = '8s';
alter role :analyst set default_transaction_read_only = on;
alter role :analyst set idle_in_transaction_session_timeout = '30s';
alter role :analyst set lock_timeout = '2s';
alter role :analyst set work_mem = '8MB';
alter role :analyst set temp_file_limit = '256MB';
alter role :analyst set max_parallel_workers_per_gather = 0;
alter role :analyst set search_path = coworker_metrics;