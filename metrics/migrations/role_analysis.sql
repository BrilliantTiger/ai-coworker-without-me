-- 분석 전용 역할의 한도. :analyst 자리에 역할 이름을 넣어, 그 역할을 고칠 수 있는 계정(역할을 만든 계정)으로 돌린다.
--   psql -v analyst=<분석 역할> -f migrations/role_analysis.sql
-- 서버(metrics/query.ts)는 조회마다 읽기 전용 · 시간 한도를 따로 건다. 여기 것은 그 밖의 접속에도 듣는 기본값이다.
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
