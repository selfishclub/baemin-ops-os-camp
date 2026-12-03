-- 직원용 월말 재고조사 (2026-12-03). 개인 Supabase 의 SQL Editor 에서 한 번 실행한다 (schema_snapshot.sql 다음).
-- 캠프 시연 DB 에는 실행하지 않는다. 여러 번 실행해도 자료는 안 지워진다.
--
--  직원은 로그인 없이 비밀번호로 stock_open / stock_save / stock_done 세 함수만 부른다. 표는 직접 못 본다.
--  단가·금액은 올리지 않는다. 비밀번호는 해시만 두고, 아무도 읽지 못한다.
--  틀린 비밀번호는 예외를 던지지 않고 결과값으로 알린다 — 예외면 틀린 횟수 기록까지 취소돼 잠금이 안 걸린다.

create extension if not exists pgcrypto with schema extensions;

create table if not exists stock_access (
  id text primary key check (id = 'main'),
  pw_hash text not null,
  fails integer not null default 0,
  locked_until timestamptz
);
create table if not exists stock_sheet (
  month text primary key check (month ~ '^\d{4}-\d{2}$'),
  items jsonb not null,
  status text not null default 'open' check (status in ('open', 'done', 'closed')),
  sent_at timestamptz not null default now(),
  done_by text,
  done_at timestamptz
);
create table if not exists stock_entry (
  month text not null references stock_sheet (month),
  item_id text not null,
  packs numeric check (packs >= 0 and packs <= 99999),
  units numeric check (units >= 0 and units <= 99999),
  counted_by text not null,
  updated_at timestamptz not null default now(),
  primary key (month, item_id)
);
alter table stock_access enable row level security;
alter table stock_sheet enable row level security;
alter table stock_entry enable row level security;
revoke all on stock_access, stock_sheet, stock_entry from public, anon, authenticated;
grant select on stock_sheet, stock_entry to authenticated;
drop policy if exists "owner read" on stock_sheet;
drop policy if exists "owner read" on stock_entry;
create policy "owner read" on stock_sheet for select to authenticated using (is_allowed());
create policy "owner read" on stock_entry for select to authenticated using (is_allowed());

-- 비밀번호 검사: 'ok' / 'wrong' / 'locked' / 'unset'. 줄을 잠그고 보므로 한꺼번에 여러 번 찍어도 하나씩 센다
create or replace function stock_check(pw text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare a stock_access%rowtype;
begin
  select * into a from stock_access where id = 'main' for update;
  if not found then return 'unset'; end if;
  if a.locked_until > now() then return 'locked'; end if;
  if a.pw_hash = crypt(coalesce(left(pw, 64), ''), a.pw_hash) then
    if a.fails > 0 or a.locked_until is not null then
      update stock_access set fails = 0, locked_until = null where id = 'main';
    end if;
    return 'ok';
  end if;
  if a.fails + 1 >= 10 then
    update stock_access set fails = 0, locked_until = now() + interval '10 minutes' where id = 'main';
    return 'locked';
  end if;
  update stock_access set fails = a.fails + 1, locked_until = null where id = 'main';
  return 'wrong';
end $$;

create or replace function stock_open(pw text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c text := stock_check(pw); s stock_sheet%rowtype;
begin
  if c <> 'ok' then return jsonb_build_object('state', c); end if;
  select * into s from stock_sheet where status <> 'closed' order by month desc limit 1;
  if not found then return jsonb_build_object('state', 'none'); end if;
  return jsonb_build_object('state', 'ok', 'month', s.month, 'items', s.items, 'status', s.status, 'entries',
    coalesce((select jsonb_agg(jsonb_build_object('itemId', item_id, 'packs', packs, 'units', units)) from stock_entry where month = s.month), '[]'::jsonb));
end $$;

create or replace function stock_save(pw text, p_month text, p_item text, p_packs numeric, p_units numeric, who text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c text := stock_check(pw); s stock_sheet%rowtype; w text := trim(coalesce(who, ''));
begin
  if c <> 'ok' then return jsonb_build_object('state', c); end if;
  select * into s from stock_sheet where month = p_month for share; -- 저장하는 사이 마감되지 않게
  if not found or s.status = 'closed' then return jsonb_build_object('state', 'closed'); end if;
  if length(w) not between 1 and 20
     or p_packs < 0 or p_packs > 99999 or p_units < 0 or p_units > 99999
     or not s.items @> jsonb_build_array(jsonb_build_object('id', p_item)) then
    return jsonb_build_object('state', 'invalid');
  end if;
  if p_packs is null and p_units is null then
    delete from stock_entry where month = p_month and item_id = p_item;
  else
    insert into stock_entry (month, item_id, packs, units, counted_by) values (p_month, p_item, p_packs, p_units, w)
    on conflict (month, item_id) do update set packs = excluded.packs, units = excluded.units, counted_by = excluded.counted_by, updated_at = now();
  end if;
  return jsonb_build_object('state', 'ok');
end $$;

create or replace function stock_done(pw text, p_month text, who text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c text := stock_check(pw); w text := trim(coalesce(who, ''));
begin
  if c <> 'ok' then return jsonb_build_object('state', c); end if;
  if length(w) not between 1 and 20 then return jsonb_build_object('state', 'invalid'); end if;
  update stock_sheet set status = 'done', done_by = w, done_at = now() where month = p_month and status <> 'closed';
  return jsonb_build_object('state', case when found then 'ok' else 'closed' end);
end $$;

-- 사장님 (허락한 이메일로 로그인)
create or replace function stock_set_password(pw text) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  if not is_allowed() then raise exception 'not allowed' using errcode = '42501'; end if;
  if length(coalesce(pw, '')) not between 8 and 64 then raise exception 'password length'; end if;
  insert into stock_access (id, pw_hash) values ('main', crypt(pw, gen_salt('bf', 8)))
  on conflict (id) do update set pw_hash = excluded.pw_hash, fails = 0, locked_until = null;
end $$;

-- 품목표만 바꾸고 적힌 수량은 남긴다. 마감한 달은 다시 열어야 보낼 수 있다
create or replace function stock_send(p_month text, p_items jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_allowed() then raise exception 'not allowed' using errcode = '42501'; end if;
  insert into stock_sheet (month, items) values (p_month, p_items)
  on conflict (month) do update set items = excluded.items, status = 'open', sent_at = now(), done_by = null, done_at = null
    where stock_sheet.status <> 'closed';
  if not found then raise exception 'sheet closed'; end if;
end $$;

create or replace function stock_set_status(p_month text, p_status text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_allowed() then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_status not in ('open', 'closed') then raise exception 'bad status'; end if;
  update stock_sheet set status = p_status where month = p_month;
end $$;

revoke all on function stock_check(text), stock_open(text), stock_save(text, text, text, numeric, numeric, text), stock_done(text, text, text),
  stock_set_password(text), stock_send(text, jsonb), stock_set_status(text, text) from public, anon, authenticated;
grant execute on function stock_open(text), stock_save(text, text, text, numeric, numeric, text), stock_done(text, text, text) to anon, authenticated;
grant execute on function stock_set_password(text), stock_send(text, jsonb), stock_set_status(text, text) to authenticated;
