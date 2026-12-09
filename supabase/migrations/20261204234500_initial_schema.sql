create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null unique check (username ~ '^[a-z0-9_]{3,24}$'),
  display_name text not null check (char_length(display_name) between 1 and 40),
  created_at timestamptz not null default now()
);

create table public.points_ledger (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  points integer not null check (points <> 0),
  source text not null check (source in ('daily_checkin', 'redemption_paid', 'admin_adjustment')),
  reference_id uuid,
  reason text,
  created_at timestamptz not null default now(),
  constraint points_ledger_reason_valid check (
    (source <> 'admin_adjustment') or (reason is not null and char_length(btrim(reason)) between 4 and 240)
  )
);

create unique index points_ledger_source_reference_unique
  on public.points_ledger (source, reference_id)
  where reference_id is not null;

create index points_ledger_user_time_idx
  on public.points_ledger (user_id, created_at desc);

create index points_ledger_leaderboard_time_idx
  on public.points_ledger (created_at, source)
  where points > 0;

create table public.daily_checkins (
  user_id uuid not null references public.profiles (id) on delete cascade,
  checkin_date date not null,
  ledger_id uuid not null unique references public.points_ledger (id),
  created_at timestamptz not null default now(),
  primary key (user_id, checkin_date)
);

create table public.redemption_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  points integer not null default 100 check (points = 100),
  amount_php numeric(10, 2) not null default 50 check (amount_php = 50),
  gcash_number text,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined', 'paid')),
  reviewed_by uuid references public.profiles (id),
  reviewed_at timestamptz,
  paid_by uuid references public.profiles (id),
  paid_at timestamptz,
  payment_reference text,
  created_at timestamptz not null default now(),
  constraint redemption_gcash_number_valid check (
    gcash_number is null or gcash_number ~ '^09[0-9]{9}$'
  ),
  constraint redemption_paid_fields_valid check (
    (status <> 'paid') or
    (paid_by is not null and paid_at is not null and payment_reference is not null)
  )
);

create index redemption_requests_user_time_idx
  on public.redemption_requests (user_id, created_at desc);

create index redemption_requests_status_time_idx
  on public.redemption_requests (status, created_at);

create table public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references public.profiles (id),
  action text not null,
  entity_type text not null,
  entity_id uuid,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.points_ledger enable row level security;
alter table public.daily_checkins enable row level security;
alter table public.redemption_requests enable row level security;
alter table public.audit_logs enable row level security;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin', false);
$$;

create policy profiles_read_self_or_admin
  on public.profiles for select to authenticated
  using (auth.uid() = id or public.is_admin());

create policy profiles_update_self
  on public.profiles for update to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

create policy points_ledger_read_self_or_admin
  on public.points_ledger for select to authenticated
  using (auth.uid() = user_id or public.is_admin());

create policy daily_checkins_read_self_or_admin
  on public.daily_checkins for select to authenticated
  using (auth.uid() = user_id or public.is_admin());

create policy redemption_requests_read_self_or_admin
  on public.redemption_requests for select to authenticated
  using (auth.uid() = user_id or public.is_admin());

create policy audit_logs_read_admin
  on public.audit_logs for select to authenticated
  using (public.is_admin());

revoke all on public.profiles, public.points_ledger, public.daily_checkins,
  public.redemption_requests, public.audit_logs from public, anon, authenticated;
grant select on public.profiles, public.points_ledger, public.daily_checkins,
  public.redemption_requests, public.audit_logs to authenticated;
grant update (username, display_name) on public.profiles to authenticated;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_username text;
  v_display_name text;
begin
  v_username := lower(coalesce(new.raw_user_meta_data ->> 'username', ''));
  v_display_name := btrim(coalesce(new.raw_user_meta_data ->> 'display_name', ''));

  if v_username !~ '^[a-z0-9_]{3,24}$' then
    raise exception 'username_invalid';
  end if;

  if char_length(v_display_name) not between 1 and 40 then
    raise exception 'display_name_invalid';
  end if;

  insert into public.profiles (id, username, display_name)
  values (new.id, v_username, v_display_name);

  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

create or replace function public.available_points(p_user_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select sum(l.points) from public.points_ledger l where l.user_id = p_user_id), 0)::integer
    - coalesce((
      select sum(r.points)
      from public.redemption_requests r
      where r.user_id = p_user_id and r.status in ('pending', 'accepted')
    ), 0)::integer;
$$;

create or replace function public.wallet_summary()
returns table (available_points integer, today_points integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_day_start timestamptz :=
    date_trunc('day', now() at time zone 'Asia/Manila') at time zone 'Asia/Manila';
begin
  if v_user_id is null then
    raise exception 'authentication_required';
  end if;

  return query
    select public.available_points(v_user_id),
      coalesce((
        select sum(l.points)
        from public.points_ledger l
        where l.user_id = v_user_id and l.points > 0 and l.created_at >= v_day_start
      ), 0)::integer;
end;
$$;

create or replace function public.claim_daily_checkin()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_day date := (now() at time zone 'Asia/Manila')::date;
  v_ledger_id uuid;
begin
  if v_user_id is null then
    raise exception 'authentication_required';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_user_id::text, 0));

  insert into public.points_ledger (user_id, points, source)
  values (v_user_id, 10, 'daily_checkin')
  returning id into v_ledger_id;

  insert into public.daily_checkins (user_id, checkin_date, ledger_id)
  values (v_user_id, v_day, v_ledger_id)
  on conflict (user_id, checkin_date) do nothing;

  if not found then
    raise exception 'checkin_already_claimed';
  end if;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, details)
  values (v_user_id, 'daily_checkin_credited', 'points_ledger', v_ledger_id,
    jsonb_build_object('points', 10, 'checkin_date', v_day));

  return public.available_points(v_user_id);
end;
$$;

create or replace function public.submit_redemption(p_gcash_number text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_gcash_number text := regexp_replace(coalesce(p_gcash_number, ''), '[[:space:]()-]', '', 'g');
  v_request_id uuid;
begin
  if v_user_id is null then
    raise exception 'authentication_required';
  end if;

  if v_gcash_number ~ '^[+]639[0-9]{9}$' then
    v_gcash_number := '0' || substring(v_gcash_number from 4);
  elsif v_gcash_number ~ '^639[0-9]{9}$' then
    v_gcash_number := '0' || substring(v_gcash_number from 3);
  end if;

  if v_gcash_number !~ '^09[0-9]{9}$' then
    raise exception 'gcash_number_invalid';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_user_id::text, 0));

  if exists (
    select 1 from public.redemption_requests r
    where r.user_id = v_user_id and r.status in ('pending', 'accepted')
  ) then
    raise exception 'redemption_already_open';
  end if;

  if public.available_points(v_user_id) < 100 then
    raise exception 'insufficient_points';
  end if;

  insert into public.redemption_requests (user_id, gcash_number)
  values (v_user_id, v_gcash_number)
  returning id into v_request_id;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, details)
  values (v_user_id, 'redemption_submitted', 'redemption_request', v_request_id,
    jsonb_build_object('points', 100, 'amount_php', 50, 'status', 'pending'));

  return v_request_id;
end;
$$;

create or replace function public.admin_review_redemption(p_request_id uuid, p_status text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_request public.redemption_requests%rowtype;
begin
  if not public.is_admin() then
    raise exception 'administrator_required';
  end if;

  if p_status is null or p_status not in ('accepted', 'declined') then
    raise exception 'redemption_status_invalid';
  end if;

  select * into v_request
  from public.redemption_requests
  where id = p_request_id
  for update;

  if not found or v_request.status <> 'pending' then
    raise exception 'redemption_not_pending';
  end if;

  update public.redemption_requests
  set status = p_status,
      reviewed_by = auth.uid(),
      reviewed_at = now(),
      gcash_number = case when p_status = 'declined' then null else gcash_number end
  where id = p_request_id;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, details)
  values (auth.uid(), 'redemption_reviewed', 'redemption_request', p_request_id,
    jsonb_build_object('status', p_status, 'points', v_request.points, 'amount_php', v_request.amount_php));

  return p_status;
end;
$$;

create or replace function public.admin_record_manual_payment(p_request_id uuid, p_reference text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_request public.redemption_requests%rowtype;
  v_reference text := btrim(coalesce(p_reference, ''));
begin
  if not public.is_admin() then
    raise exception 'administrator_required';
  end if;

  if char_length(v_reference) not between 4 and 100 then
    raise exception 'payment_reference_invalid';
  end if;

  select * into v_request
  from public.redemption_requests
  where id = p_request_id
  for update;

  if not found or v_request.status <> 'accepted' then
    raise exception 'redemption_not_accepted';
  end if;

  insert into public.points_ledger (user_id, points, source, reference_id)
  values (v_request.user_id, -v_request.points, 'redemption_paid', v_request.id);

  update public.redemption_requests
  set status = 'paid',
      paid_by = auth.uid(),
      paid_at = now(),
      payment_reference = v_reference,
      gcash_number = null
  where id = p_request_id;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, details)
  values (auth.uid(), 'manual_gcash_payment_recorded', 'redemption_request', p_request_id,
    jsonb_build_object('points', v_request.points, 'amount_php', v_request.amount_php, 'reference', v_reference));

  return 'paid';
end;
$$;

create or replace function public.admin_list_redemptions()
returns table (
  request_id uuid,
  username text,
  points integer,
  amount_php numeric,
  gcash_number text,
  status text,
  created_at timestamptz,
  payment_reference text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'administrator_required';
  end if;

  return query
    select r.id, p.username, r.points, r.amount_php, r.gcash_number, r.status, r.created_at, r.payment_reference
    from public.redemption_requests r
    join public.profiles p on p.id = r.user_id
    order by r.created_at desc
    limit 200;
end;
$$;

create or replace function public.admin_stats()
returns table (
  user_count bigint,
  total_points_issued bigint,
  pending_requests bigint,
  paid_requests bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'administrator_required';
  end if;

  return query
    select
      (select count(*) from public.profiles),
      coalesce((select sum(l.points) from public.points_ledger l where l.points > 0), 0)::bigint,
      (select count(*) from public.redemption_requests r where r.status = 'pending'),
      (select count(*) from public.redemption_requests r where r.status = 'paid');
end;
$$;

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
      and l.source in ('daily_checkin', 'admin_adjustment')
      and l.created_at >= (v_start_date::timestamp at time zone 'Asia/Manila')
      and l.created_at < (v_end_date::timestamp at time zone 'Asia/Manila')
    group by p.username
    order by sum(l.points) desc, p.username
    limit 10;
end;
$$;

revoke all on function public.is_admin() from public, anon;
revoke all on function public.available_points(uuid) from public, anon, authenticated;
revoke all on function public.wallet_summary() from public, anon;
revoke all on function public.claim_daily_checkin() from public, anon;
revoke all on function public.submit_redemption(text) from public, anon;
revoke all on function public.admin_review_redemption(uuid, text) from public, anon;
revoke all on function public.admin_record_manual_payment(uuid, text) from public, anon;
revoke all on function public.admin_list_redemptions() from public, anon;
revoke all on function public.admin_stats() from public, anon;
revoke all on function public.leaderboard(text) from public;

grant execute on function public.is_admin() to authenticated;
grant execute on function public.wallet_summary() to authenticated;
grant execute on function public.claim_daily_checkin() to authenticated;
grant execute on function public.submit_redemption(text) to authenticated;
grant execute on function public.admin_review_redemption(uuid, text) to authenticated;
grant execute on function public.admin_record_manual_payment(uuid, text) to authenticated;
grant execute on function public.admin_list_redemptions() to authenticated;
grant execute on function public.admin_stats() to authenticated;
grant execute on function public.leaderboard(text) to anon, authenticated;
