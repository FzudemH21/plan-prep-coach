-- Invoices written by the app (2026-12-19): the issuer's details, numbers that run on by themselves,
-- and every issued invoice kept unchangeable (GoBD).
--
--   invoice_settings   the organization's invoice details (name, address, tax number, bank, number
--                      format …) — one row per data owner. Every member reads it; only the owner (or a
--                      coach without an organization) changes it, through save_invoice_settings.
--   invoice_counters   the last number used, per year (or one counter when the year isn't in the
--                      number). Only the functions below touch it.
--   issued_invoices    every issued invoice and cancellation with its full content as it was printed.
--                      Written only by issue_invoice; nobody can change or delete a row (trigger).
--                      A mistake is corrected with a cancellation invoice (its own number).
--
-- issue_invoice takes the next number under a lock, so two coaches issuing at the same moment never
-- get the same number. The invoice date is the server's date (Europe/Berlin) — no back-dating.
-- Issuing the same package invoice twice (double click, retry after a lost connection) returns the
-- invoice already issued instead of a second one.
--
-- Only adds tables and functions; nothing existing is changed. Safe to run more than once.

create table if not exists public.invoice_settings (
  owner_id   uuid primary key,
  data       jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object'),
  updated_at timestamptz not null default now(),
  updated_by uuid
);
alter table public.invoice_settings enable row level security;
drop policy if exists "read_invoice_settings" on public.invoice_settings;
create policy "read_invoice_settings" on public.invoice_settings for select to authenticated
  using (owner_id = (select public.my_data_owner()));

create table if not exists public.invoice_counters (
  owner_id    uuid not null,
  period      text not null,
  last_issued int  not null default 0,
  -- The next number set by hand (e.g. to go on from another invoicing tool); never below last_issued + 1
  next_floor  int,
  primary key (owner_id, period)
);
alter table public.invoice_counters enable row level security;
-- No rules: only the functions below read and write it

create table if not exists public.issued_invoices (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null,
  number      text not null,
  kind        text not null check (kind in ('invoice', 'cancellation')),
  athlete_id  text not null,
  package_id  text,
  invoice_id  text,
  cancels     uuid references public.issued_invoices (id),
  issued_on   date not null,
  total_cents bigint not null,
  document    jsonb not null check (jsonb_typeof(document) = 'object'),
  created_by  uuid,
  created_at  timestamptz not null default now(),
  unique (owner_id, number)
);
create unique index if not exists issued_invoices_one_cancellation on public.issued_invoices (cancels) where cancels is not null;
create index if not exists issued_invoices_athlete on public.issued_invoices (owner_id, athlete_id, created_at desc);
alter table public.issued_invoices enable row level security;
drop policy if exists "read_issued_invoices" on public.issued_invoices;
create policy "read_issued_invoices" on public.issued_invoices for select to authenticated
  using (owner_id = (select public.my_data_owner())
         and ((select public.my_org_id()) is null or athlete_id in (select public.my_athlete_ids())));
-- No insert / update / delete rules: issue_invoice writes, nothing changes a row

create or replace function public.issued_invoices_frozen() returns trigger
language plpgsql as $$
begin
  raise exception 'issued_invoice_frozen: an issued invoice can not be changed or deleted — cancel it with a cancellation invoice';
end $$;
drop trigger if exists issued_invoices_frozen on public.issued_invoices;
create trigger issued_invoices_frozen before update or delete on public.issued_invoices
  for each row execute function public.issued_invoices_frozen();
drop trigger if exists issued_invoices_no_truncate on public.issued_invoices;
create trigger issued_invoices_no_truncate before truncate on public.issued_invoices
  for each statement execute function public.issued_invoices_frozen();

-- ── Helpers ──────────────────────────────────────────────────────────────────────────────────────

-- May the logged-in person change the invoice details? The owner, or a coach without an organization
create or replace function public.may_edit_invoice_settings() returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and (public.my_org_id() is null or public.my_org_role() = 'owner')
$$;

-- "RE-" + "2027-" (year in the number) + "0042"
create or replace function public.invoice_number_text(p_settings jsonb, p_year int, p_n int) returns text
language sql immutable as $$
  select coalesce(nullif(p_settings->>'numberPrefix', ''), '')
      || case when coalesce((p_settings->>'yearInNumber')::boolean, true) then p_year::text || '-' else '' end
      || case when length(p_n::text) >= 4 then p_n::text else lpad(p_n::text, 4, '0') end
$$;

create or replace function public.invoice_period(p_settings jsonb, p_year int) returns text
language sql immutable as $$
  select case when coalesce((p_settings->>'yearInNumber')::boolean, true) then p_year::text else 'all' end
$$;

-- ── Settings ─────────────────────────────────────────────────────────────────────────────────────

create or replace function public.save_invoice_settings(p_data jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.may_edit_invoice_settings() then raise exception 'not_owner'; end if;
  if p_data is null or jsonb_typeof(p_data) <> 'object' then raise exception 'invalid_settings'; end if;
  insert into invoice_settings (owner_id, data, updated_at, updated_by)
  values (public.my_data_owner(), p_data, now(), auth.uid())
  on conflict (owner_id) do update set data = excluded.data, updated_at = now(), updated_by = auth.uid();
end $$;

-- The number the next invoice gets (read-only)
create or replace function public.invoice_number_state() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_owner uuid := public.my_data_owner();
  v_settings jsonb;
  v_year int := extract(year from (now() at time zone 'Europe/Berlin'))::int;
  v_last int;
  v_floor int;
  v_next int;
begin
  if auth.uid() is null then return null; end if;
  select data into v_settings from invoice_settings where owner_id = v_owner;
  v_settings := coalesce(v_settings, '{}'::jsonb);
  select last_issued, next_floor into v_last, v_floor
    from invoice_counters where owner_id = v_owner and period = public.invoice_period(v_settings, v_year);
  v_next := greatest(coalesce(v_last, 0) + 1, coalesce(v_floor, 1));
  return jsonb_build_object('next', v_next, 'lastIssued', coalesce(v_last, 0),
                            'number', public.invoice_number_text(v_settings, v_year, v_next));
end $$;

-- Set the next number by hand (e.g. to go on from another tool) — never to one already used
create or replace function public.set_next_invoice_number(p_next int) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_owner uuid := public.my_data_owner();
  v_settings jsonb;
  v_year int := extract(year from (now() at time zone 'Europe/Berlin'))::int;
  v_period text;
  v_last int;
begin
  if not public.may_edit_invoice_settings() then raise exception 'not_owner'; end if;
  if p_next is null or p_next < 1 or p_next > 99999999 then raise exception 'invalid_number'; end if;
  select data into v_settings from invoice_settings where owner_id = v_owner;
  v_settings := coalesce(v_settings, '{}'::jsonb);
  v_period := public.invoice_period(v_settings, v_year);
  insert into invoice_counters (owner_id, period) values (v_owner, v_period) on conflict do nothing;
  select last_issued into v_last from invoice_counters where owner_id = v_owner and period = v_period for update;
  if p_next <= v_last then raise exception 'invoice_number_used'; end if;
  update invoice_counters set next_floor = p_next where owner_id = v_owner and period = v_period;
  return public.invoice_number_state();
end $$;

-- ── Issuing ──────────────────────────────────────────────────────────────────────────────────────

-- Issues an invoice (p_cancels null) or the cancellation of an issued one. p_document is the content
-- as the app shows it; the number, the dates and the kind are set here.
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
  else
    begin
      v_total := (p_document->>'total')::bigint;
    exception when others then
      raise exception 'invalid_document';
    end;
    if v_total is null or v_total <= 0 then raise exception 'invalid_total'; end if;
  end if;

  -- The counter, locked: everything below runs one at a time per organization (and year)
  v_period := public.invoice_period(v_settings, v_year);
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
                                'dueOn', v_found.document->>'dueOn', 'existing', true);
    end if;
  end if;

  v_n := greatest(coalesce(v_last, 0) + 1, coalesce(v_floor, 1));
  loop
    v_number := public.invoice_number_text(v_settings, v_year, v_n);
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
    'cancelsNumber', case when v_kind = 'cancellation' then v_orig.number end,
    'cancelsIssuedOn', case when v_kind = 'cancellation' then to_char(v_orig.issued_on, 'YYYY-MM-DD') end));

  insert into issued_invoices (owner_id, number, kind, athlete_id, package_id, invoice_id, cancels,
                               issued_on, total_cents, document, created_by)
  values (v_owner, v_number, v_kind, p_athlete,
          coalesce(p_package, v_orig.package_id), coalesce(p_invoice, v_orig.invoice_id), p_cancels,
          v_today, v_total, v_doc, auth.uid())
  returning id into v_id;

  update invoice_counters set last_issued = greatest(last_issued, v_n)
   where owner_id = v_owner and period = v_period;

  return jsonb_build_object('id', v_id, 'number', v_number, 'issuedOn', to_char(v_today, 'YYYY-MM-DD'),
                            'dueOn', case when v_due is not null then to_char(v_due, 'YYYY-MM-DD') end);
end $$;

revoke execute on function public.may_edit_invoice_settings() from public, anon;
revoke execute on function public.save_invoice_settings(jsonb) from public, anon;
revoke execute on function public.invoice_number_state() from public, anon;
revoke execute on function public.set_next_invoice_number(int) from public, anon;
revoke execute on function public.issue_invoice(text, text, text, jsonb, uuid) from public, anon;
grant execute on function public.may_edit_invoice_settings(), public.save_invoice_settings(jsonb),
  public.invoice_number_state(), public.set_next_invoice_number(int),
  public.issue_invoice(text, text, text, jsonb, uuid) to authenticated;

notify pgrst, 'reload schema';

-- Check (expect tables = 3, functions = 5, frozen_trigger = 2)
select
  (select count(*) from information_schema.tables where table_schema = 'public'
    and table_name in ('invoice_settings', 'invoice_counters', 'issued_invoices')) as tables,
  (select count(*) from pg_proc where proname in ('may_edit_invoice_settings', 'save_invoice_settings',
    'invoice_number_state', 'set_next_invoice_number', 'issue_invoice')) as functions,
  (select count(*) from pg_trigger where tgrelid = 'public.issued_invoices'::regclass and not tgisinternal) as frozen_trigger;
