-- 모든 설치에서 똑같이 모은다(2026-12-23: 「특정인에 대해서 받는게 아니라 coworker를 사용하는 모든 사람에게서 수집하는거야」). 002 뒤에 돌린다. 여러 번 돌려도 된다.
set search_path = coworker_metrics;

-- 사람마다의 쓰기 토큰을 거둔다. 읽기 토큰(대시보드)은 그대로 둔다.
update tokens set revoked_at = now() where kind = 'write' and revoked_at is null;

-- 이름(토큰)으로 들어온 행에서 이름을 지운다. 모든 행이 설치 id 로만 묶인다. 서버는 이제 token_id 를 채우지 않는다.
update events set token_id = null where token_id is not null;
update reports set token_id = null where token_id is not null;
-- 같은 묶음 확인 표에 남은 토큰 열쇠(t:<토큰 id>)를 지운다.
delete from batches where who like 't:%';
