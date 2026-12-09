alter table public.profiles
  add column referral_code text not null default upper(replace(gen_random_uuid()::text, '-', '')),
  add column withdrawals_unlocked_at timestamptz;

alter table public.profiles
  add constraint profiles_referral_code_key unique (referral_code),
  add constraint profiles_referral_code_valid check (referral_code ~ '^[0-9A-F]{32}$');

alter table public.points_ledger
  drop constraint points_ledger_source_check;

alter table public.points_ledger
  add constraint points_ledger_source_check
  check (source in ('daily_checkin', 'wheel_spin', 'redemption_paid', 'admin_adjustment', 'referral_bonus'));

create table public.referrals (
  id uuid primary key default gen_random_uuid(),
  referrer_id uuid not null references public.profiles (id) on delete cascade,
  referred_user_id uuid unique references public.profiles (id) on delete set null,
  status text not null default 'pending' check (status in ('pending', 'qualified')),
  created_at timestamptz not null default now(),
  qualified_at timestamptz,
  constraint referrals_not_self check (referrer_id is distinct from referred_user_id),
  constraint referrals_qualification_valid check (
    (status = 'pending' and qualified_at is null) or
    (status = 'qualified' and qualified_at is not null)
  )
);

create index referrals_referrer_status_idx
  on public.referrals (referrer_id, status);

alter table public.referrals enable row level security;
revoke all on public.referrals from public, anon, authenticated;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_username text;
  v_display_name text;
  v_referral_code text;
  v_referrer_id uuid;
begin
  v_username := lower(coalesce(new.raw_user_meta_data ->> 'username', ''));
  v_display_name := btrim(coalesce(new.raw_user_meta_data ->> 'display_name', ''));
  v_referral_code := upper(btrim(coalesce(new.raw_user_meta_data ->> 'referral_code', '')));

  if v_username !~ '^[a-z0-9_]{3,24}$' then
    raise exception 'username_invalid';
  end if;

  if char_length(v_display_name) not between 1 and 40 then
    raise exception 'display_name_invalid';
  end if;

  insert into public.profiles (id, username, display_name)
  values (new.id, v_username, v_display_name);

  if v_referral_code ~ '^[0-9A-F]{32}$' then
    select p.id into v_referrer_id
    from public.profiles p
    where p.referral_code = v_referral_code;

    if v_referrer_id is not null and v_referrer_id <> new.id then
      insert into public.referrals (referrer_id, referred_user_id)
      values (v_referrer_id, new.id);
    end if;
  end if;

  return new;
end;
$$;

create or replace function public.qualify_referral_for_user(p_referred_user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_referral public.referrals%rowtype;
  v_bonus_ledger_id uuid;
begin
  select r.* into v_referral
  from public.referrals r
  join auth.users u on u.id = r.referred_user_id
  where r.referred_user_id = p_referred_user_id
    and r.status = 'pending'
    and u.email_confirmed_at is not null
    and exists (
      select 1
      from public.points_ledger l
      where l.user_id = p_referred_user_id
        and l.points > 0
        and l.source in ('daily_checkin', 'wheel_spin')
    )
  for update of r;

  if not found then
    return;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_referral.referrer_id::text, 0));

  insert into public.points_ledger (user_id, points, source, reference_id, reason)
  values (v_referral.referrer_id, 1500, 'referral_bonus', v_referral.id, 'Verified friend referral bonus')
  returning id into v_bonus_ledger_id;

  update public.referrals
  set status = 'qualified',
      qualified_at = clock_timestamp()
  where id = v_referral.id;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, details)
  values (v_referral.referred_user_id, 'referral_bonus_credited', 'referral', v_referral.id,
    jsonb_build_object('referrer_id', v_referral.referrer_id, 'points', 1500, 'bonus_ledger_id', v_bonus_ledger_id));

  update public.profiles p
  set withdrawals_unlocked_at = clock_timestamp()
  where p.id = v_referral.referrer_id
    and p.withdrawals_unlocked_at is null
    and (
      select count(*)
      from public.referrals r
      where r.referrer_id = v_referral.referrer_id and r.status = 'qualified'
    ) >= 5;
end;
$$;

create or replace function public.handle_referral_activity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.qualify_referral_for_user(new.user_id);
  return new;
end;
$$;

create trigger referral_qualification_after_activity
  after insert on public.points_ledger
  for each row
  when (new.points > 0 and new.source in ('daily_checkin', 'wheel_spin'))
  execute function public.handle_referral_activity();

create or replace function public.handle_referral_email_confirmation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.qualify_referral_for_user(new.id);
  return new;
end;
$$;

create trigger referral_qualification_after_confirmation
  after update of email_confirmed_at on auth.users
  for each row
  when (old.email_confirmed_at is null and new.email_confirmed_at is not null)
  execute function public.handle_referral_email_confirmation();

revoke all on function public.qualify_referral_for_user(uuid) from public, anon, authenticated;
revoke all on function public.handle_referral_activity() from public, anon, authenticated;
revoke all on function public.handle_referral_email_confirmation() from public, anon, authenticated;

create function public.referral_summary()
returns table (
  referral_code text,
  total_invites integer,
  valid_invites integer,
  points_earned bigint,
  withdrawals_unlocked boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    raise exception 'authentication_required';
  end if;

  return query
    select p.referral_code,
      (select count(*)::integer from public.referrals r where r.referrer_id = v_user_id),
      (select count(*)::integer from public.referrals r where r.referrer_id = v_user_id and r.status = 'qualified'),
      coalesce((
        select sum(l.points)
        from public.points_ledger l
        where l.user_id = v_user_id and l.source = 'referral_bonus' and l.points > 0
      ), 0)::bigint,
      p.withdrawals_unlocked_at is not null
    from public.profiles p
    where p.id = v_user_id;
end;
$$;

revoke all on function public.referral_summary() from public, anon;
grant execute on function public.referral_summary() to authenticated;

create or replace function public.submit_redemption(p_payment_method text, p_payment_number text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_payment_method text := lower(btrim(coalesce(p_payment_method, '')));
  v_payment_number text := regexp_replace(coalesce(p_payment_number, ''), '[[:space:]()-]', '', 'g');
  v_request_id uuid;
begin
  if v_user_id is null then
    raise exception 'authentication_required';
  end if;

  if v_payment_method not in ('gcash', 'paymaya') then
    raise exception 'payment_method_invalid';
  end if;

  if v_payment_number ~ '^[+]639[0-9]{9}$' then
    v_payment_number := '0' || substring(v_payment_number from 4);
  elsif v_payment_number ~ '^639[0-9]{9}$' then
    v_payment_number := '0' || substring(v_payment_number from 3);
  end if;

  if v_payment_number !~ '^09[0-9]{9}$' then
    raise exception 'payment_number_invalid';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_user_id::text, 0));

  if not exists (
    select 1 from public.profiles p
    where p.id = v_user_id and p.withdrawals_unlocked_at is not null
  ) then
    raise exception 'referrals_required';
  end if;

  if exists (
    select 1 from public.redemption_requests r
    where r.user_id = v_user_id and r.status in ('pending', 'accepted')
  ) then
    raise exception 'redemption_already_open';
  end if;

  if public.available_points(v_user_id) < 100 then
    raise exception 'insufficient_points';
  end if;

  insert into public.redemption_requests (user_id, payment_method, payment_number)
  values (v_user_id, v_payment_method, v_payment_number)
  returning id into v_request_id;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, details)
  values (v_user_id, 'redemption_submitted', 'redemption_request', v_request_id,
    jsonb_build_object('points', 100, 'amount_php', 50, 'status', 'pending', 'payment_method', v_payment_method));

  return v_request_id;
end;
$$;

create or replace function public.leaderboard(p_period text)
returns table (username text, points integer, tier text)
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
    with period_totals as (
      select l.user_id, sum(l.points)::integer as period_points
      from public.points_ledger l
      where l.points > 0
        and l.source in ('daily_checkin', 'wheel_spin', 'admin_adjustment', 'referral_bonus')
        and l.created_at >= (v_start_date::timestamp at time zone 'Asia/Manila')
        and l.created_at < (v_end_date::timestamp at time zone 'Asia/Manila')
      group by l.user_id
    ),
    lifetime_totals as (
      select l.user_id, sum(l.points)::bigint as earned_points
      from public.points_ledger l
      where l.points > 0
        and l.source in ('daily_checkin', 'wheel_spin', 'admin_adjustment', 'referral_bonus')
      group by l.user_id
    )
    select p.username,
      period_totals.period_points,
      case
        when coalesce(lifetime_totals.earned_points, 0) >= 100000 then 'Savage'
        when coalesce(lifetime_totals.earned_points, 0) >= 50000 then 'Honor'
        when coalesce(lifetime_totals.earned_points, 0) >= 10000 then 'Grandmaster'
        when coalesce(lifetime_totals.earned_points, 0) >= 5000 then 'Master'
        when coalesce(lifetime_totals.earned_points, 0) >= 1000 then 'Elite'
        else 'Unranked'
      end
    from period_totals
    join public.profiles p on p.id = period_totals.user_id
    left join lifetime_totals on lifetime_totals.user_id = period_totals.user_id
    order by period_totals.period_points desc, p.username
    limit 10;
end;
$$;

create or replace function public.submit_redemption(p_gcash_number text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  return public.submit_redemption('gcash', p_gcash_number);
end;
$$;

revoke all on function public.submit_redemption(text, text) from public, anon;
revoke all on function public.submit_redemption(text) from public, anon;
grant execute on function public.submit_redemption(text, text) to authenticated;
grant execute on function public.submit_redemption(text) to authenticated;
grant execute on function public.leaderboard(text) to anon, authenticated;
