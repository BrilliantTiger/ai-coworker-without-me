-- 분석 전용 역할의 권한. :analyst 자리에 역할 이름을 넣어, 스키마 주인 역할로 돌린다(004 뒤에).
--   psql -v analyst=<분석 역할> -f migrations/grants_analysis.sql
-- 역할 자체(로그인, 비밀번호)는 여기서 만들지 않는다. 역할의 한도는 role_analysis.sql 에 있다(역할을 고칠 수 있는 계정으로 돌린다).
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
-- 이 DB 에 들어올 수 있게 한다. 임시 표를 만드는 권한은 주지 않는다.
-- (DB 가 PUBLIC 에 CONNECT · TEMPORARY 를 준 채라면 — PostgreSQL 의 기본값 — 이 줄과 상관없이 둘 다 된다. 수집 전용 DB 라면 그것을 거둬 두는 것이 좋다.)
grant connect on database :"DBNAME" to :analyst;
revoke temporary on database :"DBNAME" from :analyst;
