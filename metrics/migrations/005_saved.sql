-- 팀이 분석 화면에서 이름을 붙여 저장한 조회와 보드. 스키마 주인 역할로 돌린다(004 뒤에). 여러 번 돌려도 된다.
--   kind 'query': body = { sql, tz, test, chart }      (조회와 그래프 설정. 결과는 두지 않는다: 열 때 다시 묻는다)
--   kind 'board': body = { items: [저장한 조회의 id …] }
-- 누가 저장했는지는 적지 않는다(이름이 없다). 지우면 deleted_at 만 채운다: 되살릴 수 있고, 때가 지났다고 없애지 않는다.
create table if not exists coworker_metrics.saved (
  id bigserial primary key,
  kind text not null check (kind in ('query', 'board')),
  name text not null check (char_length(name) between 1 and 80),
  body jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
