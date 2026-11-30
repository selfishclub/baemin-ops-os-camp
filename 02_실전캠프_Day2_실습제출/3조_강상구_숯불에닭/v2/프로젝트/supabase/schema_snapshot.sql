-- 개인용 "폰 보기" 장부 사본 (2026-11-30). 개인 Supabase 프로젝트의 SQL Editor 에서 한 번 실행한다.
-- 캠프 시연 DB 에는 실행하지 않는다.
--
--  - ledger_snapshot: PC 장부 전체를 압축한 한 줄(id='main'). PC가 올리고 폰이 읽는다.
--  - allowed_emails : 장부를 볼 수 있는 이메일 명단. 여기 있는 로그인 계정만 사본을 읽고 쓴다.
--    명단 자체는 앱에서 읽을 수 없다(정책 없음). 사람 추가는 SQL Editor 에서:
--      insert into allowed_emails (email) values ('someone@example.com');
--  - 새 가입은 Supabase 대시보드 Authentication > Sign In / Providers 에서 "Allow new users to sign up" 을 끈다.
--    계정은 Authentication > Users > Add user 로 직접 만든다.

create table if not exists allowed_emails (
  email text primary key check (email = lower(email)),
  added_at timestamptz not null default now()
);
alter table allowed_emails enable row level security;

create table if not exists ledger_snapshot (
  id text primary key,
  body text not null,                 -- gzip + base64 장부 JSON
  raw_chars integer not null,
  summary jsonb,                      -- 건수·월별 합계 (대조용)
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid()
);
alter table ledger_snapshot enable row level security;

-- 로그인한 사람의 이메일이 명단에 있나. 명단 표는 잠겨 있으므로 definer 권한으로 본다
create or replace function is_allowed() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from allowed_emails where email = lower(coalesce(auth.jwt() ->> 'email', '')));
$$;
revoke all on function is_allowed() from public;
grant execute on function is_allowed() to authenticated;

drop policy if exists "allowed read" on ledger_snapshot;
drop policy if exists "allowed write" on ledger_snapshot;
drop policy if exists "allowed update" on ledger_snapshot;
create policy "allowed read" on ledger_snapshot for select to authenticated using (is_allowed());
create policy "allowed write" on ledger_snapshot for insert to authenticated with check (is_allowed());
create policy "allowed update" on ledger_snapshot for update to authenticated using (is_allowed()) with check (is_allowed());
-- 지우기 정책은 두지 않는다 (앱에서 사본을 지울 수 없다)

-- 새 표 API 권한을 자동으로 주지 않게 만든 프로젝트라 직접 준다. anon(로그인 안 한 사람)은 아무것도 못 한다
revoke all on ledger_snapshot from anon;
revoke all on allowed_emails from anon, authenticated;
grant select, insert, update on ledger_snapshot to authenticated;
