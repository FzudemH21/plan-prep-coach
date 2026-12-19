-- Test mode for invoices (2026-12-19). Run after 20261219_invoices.sql.
--
-- To try writing invoices without using real numbers: with "Test mode" on in Coach Profile →
-- Organization → Invoices, issued invoices get numbers TEST-0001, TEST-0002 … from their own counter,
-- their PDF says they are not valid, and they can be deleted again ("Delete test invoices").
-- Real invoices stay exactly as before: unchangeable, never deleted (the trigger only lets test rows
-- go). A test invoice is cancelled by a test cancellation, a real one by a real one, whatever the mode.
--
-- Only adds a column and changes the two invoice functions; no row is changed. Safe to run more than once.

alter table public.issued_invoices add column if not exists test boolean not null default false;

-- Issued invoices can't be changed; deleted only when they are test invoices
create or replace function public.issued_invoices_frozen() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' and old.test then return old; end if;
  raise exception 'issued_invoice_frozen: an issued invoice can not be changed or deleted — cancel it with a cancellation invoice';
end $$;

create or replace function public.issue_invoice(
  p_athlete text, p_package text, p_invoice text, p_document jsonb, p_cancels uuid default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_owner uuid := public.my_data_owner();
  v_today date := (now() at time zone 'Europe/Berlin')::date;
  v_year int := extract(year from (now() at time zone 'Europe/Berlin'))::int;
  v_settings jsonb;
  v_period text;
  v_last int;
  v_floor int;
  v_n int;
  v_number text;
  v_kind text := 'invoice';
  v_term int;
  v_due date;
  v_total bigint;
  v_orig issued_invoices%rowtype;
  v_found issued_invoices%rowtype;
  v_doc jsonb;
  v_id uuid;
  v_test boolean;
begin
  if auth.uid() is null then raise exception 'not_signed_in'; end if;
  if p_athlete is null or p_athlete = '' then raise exception 'no_athlete'; end if;
  if public.my_org_id() is not null and p_athlete not in (select public.my_athlete_ids()) then
    raise exception 'no_access';
  end if;
  if p_document is null or jsonb_typeof(p_document) <> 'object' then raise exception 'invalid_document'; end if;
  select data into v_settings from invoice_settings where owner_id = v_owner;
  if v_settings is null then raise exception 'invoice_settings_missing'; end if;

  if p_cancels is not null then
    select * into v_orig from issued_invoices
     where id = p_cancels and owner_id = v_owner and athlete_id = p_athlete;
    if not found then raise exception 'invoice_not_found'; end if;
    if v_orig.kind <> 'invoice' then raise exception 'not_an_invoice'; end if;
    v_kind := 'cancellation';
    v_total := -v_orig.total_cents;
    -- A test invoice is cancelled by a test cancellation, a real one by a real one — whatever the mode now
    v_test := v_orig.test;
  else
    begin
      v_total := (p_document->>'total')::bigint;
    exception when others then
      raise exception 'invalid_document';
    end;
    if v_total is null or v_total <= 0 then raise exception 'invalid_total'; end if;
    v_test := coalesce((v_settings->>'testMode')::boolean, false);
  end if;

  -- The counter, locked: everything below runs one at a time per organization (and year)
  v_period := case when v_test then 'test' else public.invoice_period(v_settings, v_year) end;
  insert into invoice_counters (owner_id, period) values (v_owner, v_period) on conflict do nothing;
  select last_issued, next_floor into v_last, v_floor
    from invoice_counters where owner_id = v_owner and period = v_period for update;

  if v_kind = 'cancellation' then
    if exists (select 1 from issued_invoices where cancels = p_cancels) then raise exception 'already_cancelled'; end if;
  else
    -- Issued already (and not cancelled): hand back that one
    select * into v_found from issued_invoices i
     where i.owner_id = v_owner and i.athlete_id = p_athlete and i.invoice_id = p_invoice and i.kind = 'invoice'
       and not exists (select 1 from issued_invoices c where c.cancels = i.id)
     order by i.created_at desc limit 1;
    if found then
      return jsonb_build_object('id', v_found.id, 'number', v_found.number, 'issuedOn', v_found.issued_on,
                                'dueOn', v_found.document->>'dueOn', 'existing', true, 'test', v_found.test);
    end if;
  end if;

  v_n := case when v_test then coalesce(v_last, 0) + 1 else greatest(coalesce(v_last, 0) + 1, coalesce(v_floor, 1)) end;
  loop
    v_number := case when v_test then 'TEST-' || lpad(v_n::text, 4, '0') else public.invoice_number_text(v_settings, v_year, v_n) end;
    exit when not exists (select 1 from issued_invoices where owner_id = v_owner and number = v_number);
    v_n := v_n + 1;
  end loop;

  v_term := least(greatest(coalesce((p_document->>'termDays')::int, 14), 0), 365);
  if v_kind = 'invoice' then v_due := v_today + v_term; end if;

  v_doc := p_document || jsonb_strip_nulls(jsonb_build_object(
    'kind', v_kind,
    'number', v_number,
    'issuedOn', to_char(v_today, 'YYYY-MM-DD'),
    'dueOn', case when v_due is not null then to_char(v_due, 'YYYY-MM-DD') end,
    'total', v_total,
    'test', case when v_test then true end,
    'cancelsNumber', case when v_kind = 'cancellation' then v_orig.number end,
    'cancelsIssuedOn', case when v_kind = 'cancellation' then to_char(v_orig.issued_on, 'YYYY-MM-DD') end));

  insert into issued_invoices (owner_id, number, kind, athlete_id, package_id, invoice_id, cancels,
                               issued_on, total_cents, document, created_by, test)
  values (v_owner, v_number, v_kind, p_athlete,
          coalesce(p_package, v_orig.package_id), coalesce(p_invoice, v_orig.invoice_id), p_cancels,
          v_today, v_total, v_doc, auth.uid(), v_test)
  returning id into v_id;

  update invoice_counters set last_issued = greatest(last_issued, v_n)
   where owner_id = v_owner and period = v_period;

  return jsonb_build_object('id', v_id, 'number', v_number, 'issuedOn', to_char(v_today, 'YYYY-MM-DD'),
                            'dueOn', case when v_due is not null then to_char(v_due, 'YYYY-MM-DD') end, 'test', v_test);
end $$;

-- Deletes the organization's test invoices (owner only) and starts the test numbers again at 1.
-- Returns the ids deleted — the app then sets those package invoices back to "not sent".
create or replace function public.delete_test_invoices() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_owner uuid := public.my_data_owner();
  v_ids jsonb;
begin
  if not public.may_edit_invoice_settings() then raise exception 'not_owner'; end if;
  select coalesce(jsonb_agg(id), '[]'::jsonb) into v_ids from issued_invoices where owner_id = v_owner and test;
  -- Cancellations first (they point to the invoice they cancel)
  delete from issued_invoices where owner_id = v_owner and test and cancels is not null;
  delete from issued_invoices where owner_id = v_owner and test;
  delete from invoice_counters where owner_id = v_owner and period = 'test';
  return v_ids;
end $$;

revoke execute on function public.delete_test_invoices() from public, anon;
grant execute on function public.delete_test_invoices() to authenticated;

notify pgrst, 'reload schema';

-- Check (expect test_column = 1, delete_function = 1)
select
  (select count(*) from information_schema.columns where table_schema = 'public'
    and table_name = 'issued_invoices' and column_name = 'test') as test_column,
  (select count(*) from pg_proc where proname = 'delete_test_invoices') as delete_function;
