drop function public.leaderboard(text);

create function public.leaderboard(p_period text)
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
        and l.source in ('daily_checkin', 'wheel_spin', 'admin_adjustment')
        and l.created_at >= (v_start_date::timestamp at time zone 'Asia/Manila')
        and l.created_at < (v_end_date::timestamp at time zone 'Asia/Manila')
      group by l.user_id
    ),
    lifetime_totals as (
      select l.user_id, sum(l.points)::bigint as earned_points
      from public.points_ledger l
      where l.points > 0
        and l.source in ('daily_checkin', 'wheel_spin', 'admin_adjustment')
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

revoke all on function public.leaderboard(text) from public;
grant execute on function public.leaderboard(text) to anon, authenticated;
