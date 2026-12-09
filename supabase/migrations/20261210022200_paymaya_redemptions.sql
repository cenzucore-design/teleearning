alter table public.redemption_requests
  rename column gcash_number to payment_number;

alter table public.redemption_requests
  rename constraint redemption_gcash_number_valid to redemption_payment_number_valid;

alter table public.redemption_requests
  add column payment_method text not null default 'gcash'
  check (payment_method in ('gcash', 'paymaya'));

drop function public.submit_redemption(text);

create function public.submit_redemption(p_payment_method text, p_payment_number text)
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

create function public.submit_redemption(p_gcash_number text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  return public.submit_redemption('gcash', p_gcash_number);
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
      payment_number = case when p_status = 'declined' then null else payment_number end
  where id = p_request_id;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, details)
  values (auth.uid(), 'redemption_reviewed', 'redemption_request', p_request_id,
    jsonb_build_object('status', p_status, 'points', v_request.points, 'amount_php', v_request.amount_php,
      'payment_method', v_request.payment_method));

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
      payment_number = null
  where id = p_request_id;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, details)
  values (auth.uid(), 'manual_redemption_payment_recorded', 'redemption_request', p_request_id,
    jsonb_build_object('points', v_request.points, 'amount_php', v_request.amount_php,
      'payment_method', v_request.payment_method, 'reference', v_reference));

  return 'paid';
end;
$$;

drop function public.admin_list_redemptions();

create function public.admin_list_redemptions()
returns table (
  request_id uuid,
  username text,
  points integer,
  amount_php numeric,
  payment_method text,
  payment_number text,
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
    select r.id, p.username, r.points, r.amount_php, r.payment_method, r.payment_number,
      r.status, r.created_at, r.payment_reference
    from public.redemption_requests r
    join public.profiles p on p.id = r.user_id
    order by r.created_at desc
    limit 200;
end;
$$;

revoke all on function public.submit_redemption(text) from public, anon;
revoke all on function public.submit_redemption(text, text) from public, anon;
revoke all on function public.admin_list_redemptions() from public, anon;

grant execute on function public.submit_redemption(text) to authenticated;
grant execute on function public.submit_redemption(text, text) to authenticated;
grant execute on function public.admin_list_redemptions() to authenticated;
