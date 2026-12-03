-- Billing (2026-12-03): price list, packages per client and the app access that follows from them.
--
-- Stored in coach_records, store 'billing' (no new table):
--   row "_prices"        the organization's price list
--   row "_a:<athlete>"   one client's packages (line items, access period, invoices) + access setting
-- The data owner already reads and writes these rows with the existing "own records" rules. These
-- rules add the organization's members: the price list for everyone, a client's row for whoever
-- reaches the athlete (owners every athlete, coaches the athletes assigned to them) — exactly like
-- athlete documents. Deleting is a deletion mark (an update), so there is no delete rule.
--
-- app_access(connection): the athlete app asks whether its access is open, ending or paused. It only
-- answers for the athlete's own connection and only returns the state — never prices or invoices.
-- Rule (the same as accessState in src/utils/billing.ts):
--   no package with a period, or before the first one starts      → open (exactly as before)
--   coach set "Always on" / "Paused"                                → that
--   14 days after the last started period ended                     → paused
--   14 days after the due date of a sent invoice that is unpaid     → paused
-- Any error → open: nobody loses access because of a mistake in the data.
--
-- Only adds rules and a function; no existing row or rule is changed. Safe to run more than once.

drop policy if exists "org_read_billing" on public.coach_records;
create policy "org_read_billing" on public.coach_records for select to authenticated
  using (store = 'billing' and coach_user_id = (select public.my_data_owner())
         and (id = '_prices' or substr(id, 4) in (select public.my_athlete_ids())));

drop policy if exists "org_add_billing" on public.coach_records;
create policy "org_add_billing" on public.coach_records for insert to authenticated
  with check (store = 'billing' and coach_user_id = (select public.my_data_owner())
              and (id = '_prices' or substr(id, 4) in (select public.my_athlete_ids())));

drop policy if exists "org_change_billing" on public.coach_records;
create policy "org_change_billing" on public.coach_records for update to authenticated
  using (store = 'billing' and coach_user_id = (select public.my_data_owner())
         and (id = '_prices' or substr(id, 4) in (select public.my_athlete_ids())))
  with check (store = 'billing' and coach_user_id = (select public.my_data_owner())
              and (id = '_prices' or substr(id, 4) in (select public.my_athlete_ids())));

create or replace function public.app_access(p_connection uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_coach   uuid;
  v_athlete text;
  v_data    jsonb;
  v_mode    text;
  v_today   date := (now() at time zone 'Europe/Berlin')::date;
  v_grace   int := 14;
  v_first   date;
  v_cover   date;
  v_due     date;
begin
  select ac.coach_user_id, ac.athlete_local_id into v_coach, v_athlete
    from athlete_connections ac
   where ac.id = p_connection and ac.athlete_auth_user_id = auth.uid();
  if v_coach is null then return null; end if;

  begin
    select r.data into v_data from coach_records r
     where r.coach_user_id = v_coach and r.store = 'billing'
       and r.id = '_a:' || v_athlete and r.deleted_at is null;
    if v_data is null then return jsonb_build_object('state', 'open'); end if;

    v_mode := coalesce(v_data->>'accessMode', 'auto');
    if v_mode = 'on' then return jsonb_build_object('state', 'on'); end if;
    if v_mode = 'paused' then return jsonb_build_object('state', 'paused', 'reason', 'coach'); end if;

    -- Packages with a period (not deleted)
    with p as (
      select (e->>'accessFrom')::date as f, (e->>'accessUntil')::date as u, e
        from jsonb_array_elements(coalesce(v_data->'packages', '[]'::jsonb)) e
       where coalesce(e->>'deletedAt', '') = ''
         and coalesce(e->>'accessFrom', '') <> '' and coalesce(e->>'accessUntil', '') <> ''
    )
    select min(f), max(u) filter (where f <= v_today) into v_first, v_cover from p;
    if v_first is null or v_today < v_first then return jsonb_build_object('state', 'open'); end if;

    -- The earliest passed due date of a sent, unpaid invoice
    select min((i->>'dueDate')::date) into v_due
      from jsonb_array_elements(coalesce(v_data->'packages', '[]'::jsonb)) e,
           jsonb_array_elements(coalesce(e->'invoices', '[]'::jsonb)) i
     where coalesce(e->>'deletedAt', '') = ''
       and coalesce(e->>'accessFrom', '') <> '' and coalesce(e->>'accessUntil', '') <> ''
       and (coalesce(i->>'number', '') <> '' or coalesce(i->>'issuedAt', '') <> '')
       and coalesce(i->>'paidAt', '') = ''
       and coalesce(i->>'dueDate', '') <> ''
       and (i->>'dueDate')::date < v_today;

    if v_today > v_cover + v_grace then
      return jsonb_build_object('state', 'paused', 'reason', 'ended');
    end if;
    if v_due is not null and v_today > v_due + v_grace then
      return jsonb_build_object('state', 'paused', 'reason', 'unpaid');
    end if;
    if v_due is not null then
      return jsonb_build_object('state', 'grace', 'reason', 'unpaid', 'until', v_cover, 'pausesOn', v_due + v_grace + 1);
    end if;
    if v_today > v_cover then
      return jsonb_build_object('state', 'grace', 'reason', 'ended', 'until', v_cover, 'pausesOn', v_cover + v_grace + 1);
    end if;
    return jsonb_build_object('state', 'active', 'until', v_cover);
  exception when others then
    return jsonb_build_object('state', 'open');
  end;
end $$;

revoke execute on function public.app_access(uuid) from public, anon;
grant execute on function public.app_access(uuid) to authenticated;

-- Check (expect billing_rules = 3, access_function = 1)
select
  (select count(*) from pg_policies
    where schemaname = 'public' and tablename = 'coach_records' and policyname like 'org\_%billing') as billing_rules,
  (select count(*) from pg_proc where proname = 'app_access') as access_function;
