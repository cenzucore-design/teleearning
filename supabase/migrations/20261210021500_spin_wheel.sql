create extension if not exists pgcrypto with schema extensions;

alter table public.points_ledger
  drop constraint points_ledger_source_check;

alter table public.points_ledger
  add constraint points_ledger_source_check
  check (source in ('daily_checkin', 'wheel_spin', 'redemption_paid', 'admin_adjustment'));

create table public.wheel_spins (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  spin_date date not null,
  spin_number integer not null check (spin_number between 1 and 5),
  points integer not null check (points in (20, 50, 1000)),
  ledger_id uuid not null unique references public.points_ledger (id),
  created_at timestamptz not null default now(),
  unique (user_id, spin_date, spin_number)
);

create index wheel_spins_user_day_idx
  on public.wheel_spins (user_id, spin_date);

alter table public.wheel_spins enable row level security;

create policy wheel_spins_read_self
  on public.wheel_spins for select to authenticated
  using (auth.uid() = user_id);

revoke all on public.wheel_spins from public, anon, authenticated;
grant select on public.wheel_spins to authenticated;

create or replace function public.wheel_status()
returns table (spins_used integer, spins_remaining integer)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_day date;
  v_spins_used integer;
begin
  if v_user_id is null then
    raise exception 'authentication_required';
  end if;

  v_day := (clock_timestamp() at time zone 'Asia/Manila')::date;
  select count(*)::integer into v_spins_used
  from public.wheel_spins
  where user_id = v_user_id and spin_date = v_day;

  return query select v_spins_used, 5 - v_spins_used;
end;
$$;

create or replace function public.spin_wheel()
returns table (prize_points integer, spins_used integer, spins_remaining integer)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_day date;
  v_spins_used integer;
  v_spin_id uuid := gen_random_uuid();
  v_ledger_id uuid;
  v_random_bytes bytea;
  v_random_value bigint;
  v_bucket integer;
  v_prize_points integer;
  v_bucket_limit constant bigint := 4294967200;
begin
  if v_user_id is null then
    raise exception 'authentication_required';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_user_id::text, 0));
  v_day := (clock_timestamp() at time zone 'Asia/Manila')::date;

  select count(*)::integer into v_spins_used
  from public.wheel_spins
  where user_id = v_user_id and spin_date = v_day;

  if v_spins_used >= 5 then
    raise exception 'daily_spin_limit_reached';
  end if;

  loop
    v_random_bytes := extensions.gen_random_bytes(4);
    v_random_value :=
      get_byte(v_random_bytes, 0)::bigint * 16777216 +
      get_byte(v_random_bytes, 1)::bigint * 65536 +
      get_byte(v_random_bytes, 2)::bigint * 256 +
      get_byte(v_random_bytes, 3)::bigint;
    exit when v_random_value < v_bucket_limit;
  end loop;

  v_bucket := (v_random_value % 200)::integer;
  v_prize_points := case
    when v_bucket = 0 then 1000
    when v_bucket < 40 then 50
    else 20
  end;

  insert into public.points_ledger (user_id, points, source, reference_id, created_at)
  values (v_user_id, v_prize_points, 'wheel_spin', v_spin_id, clock_timestamp())
  returning id into v_ledger_id;

  insert into public.wheel_spins (id, user_id, spin_date, spin_number, points, ledger_id, created_at)
  values (v_spin_id, v_user_id, v_day, v_spins_used + 1, v_prize_points, v_ledger_id, clock_timestamp());

  return query select v_prize_points, v_spins_used + 1, 4 - v_spins_used;
end;
$$;

revoke all on function public.wheel_status() from public, anon;
revoke all on function public.spin_wheel() from public, anon;
grant execute on function public.wheel_status() to authenticated;
grant execute on function public.spin_wheel() to authenticated;

create or replace function public.leaderboard(p_period text)
returns table (username text, points integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_start_date date := (now() at time zone 'Asia/Manila')::date;
  v_end_date date;
  v_today date := (now() at time zone 'Asia/Manila')::date;
begin
  if p_period is null or p_period not in ('today', 'week', 'month') then
    raise exception 'leaderboard_period_invalid';
  end if;

  if p_period = 'today' then
    v_end_date := v_start_date + 1;
  elsif p_period = 'week' then
    v_start_date := date_trunc('week', v_today::timestamp)::date;
    v_end_date := v_start_date + 7;
  else
    v_start_date := date_trunc('month', v_today::timestamp)::date;
    v_end_date := (v_start_date + interval '1 month')::date;
  end if;

  return query
    select p.username, sum(l.points)::integer
    from public.points_ledger l
    join public.profiles p on p.id = l.user_id
    where l.points > 0
      and l.source in ('daily_checkin', 'wheel_spin', 'admin_adjustment')
      and l.created_at >= (v_start_date::timestamp at time zone 'Asia/Manila')
      and l.created_at < (v_end_date::timestamp at time zone 'Asia/Manila')
    group by p.username
    order by sum(l.points) desc, p.username
    limit 10;
end;
$$;

revoke all on function public.leaderboard(text) from public;
grant execute on function public.leaderboard(text) to anon, authenticated;
