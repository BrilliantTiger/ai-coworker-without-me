-- 토큰 없이 보내는 사건(익명)을 받는다(2026-12-23: 수집은 기본으로 켜져 있다). 001 뒤에 돌린다. 여러 번 돌려도 된다.
set search_path = coworker_metrics;

-- 익명 사건은 token_id 가 비고, 설치 id(iid, 컴퓨터마다의 무작위 값)로 묶인다. 이름 붙은(토큰) 사건에도 iid 가 함께 온다.
alter table events alter column token_id drop not null;
alter table events add column if not exists iid text;
create index if not exists events_iid on events (iid) where iid is not null;
alter table reports alter column token_id drop not null;

-- 같은 묶음을 두 번 넣지 않게 하는 표의 열쇠를 「누가」로 바꾼다: 토큰이면 t:<토큰 id>, 익명이면 i:<설치 id>.
do $$ begin
  if not exists (select from information_schema.columns where table_schema = 'coworker_metrics' and table_name = 'batches' and column_name = 'who') then
    drop table batches;
    create table batches (
      who text not null,
      hash text not null,
      received_at timestamptz not null default now(),
      primary key (who, hash)
    );
  end if;
end $$;
