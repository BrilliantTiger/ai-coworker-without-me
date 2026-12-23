-- 분석 화면(대시보드의 「분석」)을 위한 바꿈. 스키마 주인 역할로 돌린다. 여러 번 돌려도 된다.
-- ① 이름을 가리키던 칸을 없앤다: 003 에서 모두 비웠고 이제 어디서도 쓰지 않는다. 분석 역할이 events · reports 를 통째로 읽어도 이름으로 가는 길이 없다.
-- ② 거둔 토큰에 남은 이름을 지운다(어떤 행도 그 토큰을 가리키지 않는다). 살아 있는 읽기 토큰의 이름(쓰는 곳의 이름)은 둔다.
set search_path = coworker_metrics;

alter table events drop column if exists token_id;
alter table reports drop column if exists token_id;
update tokens set name = 'revoked-' || id where revoked_at is not null and name <> 'revoked-' || id;
-- ③ 시험으로 넣은 행(test)은 분석 역할에게 기본으로 보이지 않게 한다(행 단위 정책). 분석 화면에서 「시험으로 넣은 것 보기」를 켜면
--    서버가 그 조회에만 coworker.show_test 를 켠다. 막으려는 것이 아니라 숫자에 섞이지 않게 하려는 기본값이다.
--    다른 역할(쓰기 · 읽기)은 전과 같이 모든 행을 다룬다: 아래의 허용 정책이 그것이고, 분석 역할을 좁히는 정책은 grants_analysis.sql 에 있다.
do $$
declare t text;
begin
  foreach t in array array['events', 'errors', 'reports'] loop
    execute format('alter table coworker_metrics.%I enable row level security', t);
    execute format('drop policy if exists all_rows on coworker_metrics.%I', t);
    execute format('create policy all_rows on coworker_metrics.%I for all to public using (true) with check (true)', t);
  end loop;
end $$;
