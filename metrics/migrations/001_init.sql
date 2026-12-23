-- coworker 사용 · 불편 · 오류 수집의 표. 스키마 coworker_metrics 안에만 만든다. 다른 스키마와 DB 는 건드리지 않는다.
-- 여러 번 돌려도 된다. 역할(쓰기용 · 읽기용)과 그 비밀번호는 저장소에 두지 않는다: metrics/README.md 의 순서대로 따로 만든다.
create schema if not exists coworker_metrics;
set search_path = coworker_metrics;

-- 토큰은 사람마다 하나다. 서버에는 해시만 둔다. kind: write(사건을 보낸다) / read(대시보드가 읽는다).
create table if not exists tokens (
  id serial primary key,
  name text not null,
  kind text not null check (kind in ('write', 'read')),
  hash text not null unique,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

-- 사건. fields 에는 src/metrics-schema.ts 의 목록에 있는 칸만 들어간다. test: 시험으로 넣은 것(끝나면 지운다).
create table if not exists events (
  id bigserial primary key,
  received_at timestamptz not null default now(),
  at timestamptz not null,
  token_id integer not null references tokens (id),
  type text not null,
  v text,
  app text,
  os text,
  sid text,
  n integer not null default 1,
  test boolean not null default false,
  fields jsonb not null
);
create index if not exists events_at on events (at);
create index if not exists events_type_at on events (type, at);

-- 받은 묶음의 지문. 같은 묶음이 다시 오면(클라이언트가 답을 못 받고 다시 보냄) 두 번 넣지 않는다.
create table if not exists batches (
  token_id integer not null references tokens (id),
  hash text not null,
  received_at timestamptz not null default now(),
  primary key (token_id, hash)
);

-- 오류를 지문별로 묶은 것. 처음 본 때와 판, 마지막으로 본 때와 판, 횟수.
create table if not exists errors (
  fp text not null,
  test boolean not null default false,
  name text,
  place text,
  msg text,
  stack text,
  first_seen timestamptz not null,
  last_seen timestamptz not null,
  first_v text,
  last_v text,
  count bigint not null default 0,
  primary key (fp, test)
);

-- 직접 남긴 신고.
create table if not exists reports (
  id bigserial primary key,
  event_id bigint not null references events (id) on delete cascade,
  at timestamptz not null,
  token_id integer not null references tokens (id),
  kind text not null,
  body text not null,
  screen text,
  via text,
  v text,
  test boolean not null default false
);
create index if not exists reports_at on reports (at);
